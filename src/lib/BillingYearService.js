import { assertYearFinanciallyAvailable, requireFinancialAvailability, getHouseholdFinancialAvailability, FINANCIAL_UNAVAILABLE } from './financial-availability.js';
/**
 * BillingYearService — manages billing year lifecycle (list, load, switch,
 * create, archive) against Firestore.
 *
 * Owns the canonical mutable billing state. React subscribes to state changes
 * via the subscribe() API rather than owning state in components.
 *
 * Depends on: Firestore (modular SDK), SaveQueue, extracted pure helpers.
 */
import {
    collection, doc, getDocs, getDoc, setDoc, serverTimestamp, runTransaction
} from 'firebase/firestore';
import { db } from './firebase.js';
import { normalizeYearData, buildSavePayload, buildInitialYearData, fingerprintStoredYear, plainYearPayload, loadedYearPayload } from './persistence.js';
import { classifyYearWrite, newWriteId, isUncertainWriteError, isBlockingWriteError, isOfflineWriteError, YearWriteError, YEAR_WRITE_OUTCOMES } from './year-write.js';
import { summarizeUnsavedChanges, persistUnsavedRecord, clearUnsavedRecord } from './unsaved-changes.js';
import { plainTextToDoc } from './template-doc.js';
import { buildNewYearData, isYearLabelDuplicate, buildCarryForwardSummary, applyCarryForwardToPriorYear, isReviewedRollover, buildReviewedRollover } from './billing-year.js';
import { generateEventId, generateUniqueId, generateUniqueBillId, generateUniquePaymentId, generateUniqueAdjustmentId, generateCreditAdjustmentId, generateChargeNoticeId, localDateString, isYearReadOnly, isValidE164 } from './validation.js';
import { isLinkedToAnyone, calculateAnnualSummary, getHouseholdFinancials } from './calculations.js';
import { selectBillableCharges, summarizeChargePreview } from './chargeNotice.js';
import { findRemovalBlock } from './member-removal.js';
import { planHouseholdEdit, findHouseholdContactId, getHouseholdMemberIds, revertHouseholdFields } from './household.js';
import { createAndPruneShareLink, rebuildMemberShareDocs } from './ShareLinkService.js';
import { currentNotices, forgetNoticeRead } from './share-source.js';
import { SaveQueue } from './SaveQueue.js';
import { splitCents, computeSourceFingerprint, computePayloadFingerprint, relevantCredits } from './year-end-review.js';
import { RolloverError, ROLLOVER_OUTCOMES, ROLLOVER_RESOLUTIONS, OFFLINE_MESSAGE, classifyCommitFailure, classifyRolloverCompletion, rolloverEventIds } from './rollover-commit.js';

/** Default settings for a new billing year. */
const DEFAULT_SETTINGS = {
    emailMessage: 'Hello %first_name%,\n\nYour annual billing summary for %billing_year% is ready. Your annual amount due is %household_total%. Thank you for your prompt payment via any of the payment methods below.',
    emailSubject: '',
    paymentLinks: [],
    paymentMethods: []
};

/** Token rename pairs for idempotent migration. */
const TOKEN_RENAMES = [
    ['%member_first%', '%first_name%'],
    ['%member_last%', '%last_name%'],
    ['%member_name%', '%full_name%'],
    ['%annual_total%', '%household_total%'],
];

/**
 * Current migration version for emailMessageDocument.
 * Bump this when plainTextToDoc is fixed and existing documents need re-deriving.
 *   v1: initial TipTap migration (no markdown mark parsing)
 *   v2: added bold/italic/link markdown parsing in plainTextToDoc
 */
const TEMPLATE_DOC_VERSION = 2;

/**
 * Idempotent migration: rename legacy token names in email templates.
 * Also re-derives emailMessageDocument from emailMessage when the document
 * was created by an older version of plainTextToDoc.
 * Mutates settings in place. Does not persist (caller saves).
 */
function migrateTemplateTokens(settings) {
    if (!settings) return;

    // Phase 1: rename legacy token names in plaintext fields
    if (!settings._templateMigrated) {
        for (const [oldToken, newToken] of TOKEN_RENAMES) {
            if (settings.emailMessage) {
                settings.emailMessage = settings.emailMessage.split(oldToken).join(newToken);
            }
            if (settings.emailSubject) {
                settings.emailSubject = settings.emailSubject.split(oldToken).join(newToken);
            }
        }
        settings._templateMigrated = true;
    }

    // Phase 2: re-derive TipTap document if it was created by an older migration.
    // This re-runs plainTextToDoc (now with markdown parsing) on the plaintext
    // fallback, replacing documents that have raw **bold** or [link](url) text.
    if (settings.emailMessageDocument && (settings._templateDocVersion || 0) < TEMPLATE_DOC_VERSION) {
        if (settings.emailMessage) {
            settings.emailMessageDocument = plainTextToDoc(settings.emailMessage);
        }
        settings._templateDocVersion = TEMPLATE_DOC_VERSION;
    }
}

/** Key of a (year, load generation) pair. */
function genKey(yearId, gen) {
    return String(yearId) + '#' + gen;
}

/** A save payload with the write's server timestamps (createdAt only when absent). */
function withWriteTimestamps(payload) {
    const next = { ...payload };
    if (!next.createdAt) next.createdAt = serverTimestamp();
    next.updatedAt = serverTimestamp();
    return next;
}

/**
 * A transaction read's year data that normalizeYearData may fill in place: the
 * member, bill and settings records it edits are copied, every other value (stored
 * Timestamps included) is kept as read, so the snapshot itself is never mutated.
 */
function detachedYearSnapshot(stored) {
    const data = { ...(stored || {}) };
    if (Array.isArray(data.familyMembers)) data.familyMembers = data.familyMembers.map(member => ({ ...member }));
    if (Array.isArray(data.bills)) data.bills = data.bills.map(bill => ({ ...bill }));
    if (data.settings && typeof data.settings === 'object') data.settings = { ...data.settings };
    return data;
}

export class BillingYearService {
    constructor() {
        /**
         * The Year-End Review page's release precondition (#607, #609): true because the
         * reviewed createYear commits only through the guarded transaction (destination
         * and source read before any write, the destination never overwritten, the fixed
         * reviewed source fingerprint re-checked on every attempt) and reports the
         * outcomes of rollover-commit.js.
         */
        this.reviewedCommitGuard = true;

        /** @type {import('firebase/auth').User|null} */
        this._user = null;

        /** Current state — the service owns this, React reads it. */
        this._state = {
            billingYears: [],
            activeYear: null,
            familyMembers: [],
            bills: [],
            payments: [],
            creditAdjustments: [],
            owedAdjustments: [],
            billingEvents: [],
            settings: null,
            loading: true,
            error: null,
            /** Outcome of the latest year-document write: null, or { state: 'not_saved', message, at }. */
            saveStatus: null,
            /** The read-only Reload required state (#614), or null. */
            writeBlock: null
        };

        this._saveQueue = new SaveQueue();
        /**
         * @private Per year id, what this tab knows about the stored document (#614):
         * { uid, rev (integer, 0 when known absent, undefined when unversioned),
         *   fingerprint (of the loaded snapshot, for an unversioned document),
         *   pending ([{ nextRev, writeId }] of attempts whose outcome is unknown, since
         *   the last write this tab saw commit),
         *   baseline ({ payload, at, kind: 'loaded' | 'saved' }, the last committed state) }.
         * The rev advances only when a transaction resolves.
         */
        this._yearVersions = new Map();
        /** @private Per year id, bumped by every load: a write whose data predates a reload is refused. */
        this._yearLoadGen = new Map();
        /** @private Last committed baseline per `<yearId>#<load generation>`, for recovery records. */
        this._genBaselines = new Map();
        /** @private Latest queued snapshot per `<yearId>#<load generation>`, for recovery records. */
        this._snapshotsByGen = new Map();
        /** @private Bumped by every year load; only the latest load records its version and publishes its state. */
        this._loadSeq = 0;
        /** @private Year loads in progress; mutations wait for them (no edit is made to a state being replaced). */
        this._loadingYears = 0;
        /** @private Bumped whenever the signed-in account changes; a write from an earlier epoch is ignored. */
        this._writeEpoch = 0;
        /** @private Serializes household operations (save + share rebuild, #528) and share-link creation (#643). */
        this._householdChain = Promise.resolve();
        /** @private Household operations requested and not yet settled. */
        this._householdPending = 0;
        this._yearOpPending = 0;
        /** @private Latest year-document snapshot enqueued, per year id, with a sequence number. */
        this._queuedYearSnapshots = new Map();
        this._yearSnapshotSeq = 0;

        /** @type {Set<() => void>} */
        this._listeners = new Set();
    }

    // ────────── E2E test support ──────────

    /**
     * Inject test state directly, bypassing Firestore.
     * Only used by E2E tests via window.__E2E_DATA__.
     */
    _injectTestState(data) {
        this._e2eMode = true;
        this._setState({ ...data, loading: false, error: null });
    }

    // ────────── Public read API ──────────

    /** Get a snapshot of current state (immutable from the consumer's perspective). */
    getState() {
        return this._state;
    }

    /** Get the save queue instance (for save status subscriptions). */
    getSaveQueue() {
        return this._saveQueue;
    }

    // ────────── Subscription API ──────────

    /**
     * Subscribe to state changes. Compatible with React's useSyncExternalStore
     * or a simple useEffect pattern.
     * @param {() => void} fn - called whenever state changes
     * @returns {() => void} unsubscribe
     */
    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    /** @private Notify all subscribers and replace state reference for React compat. */
    _setState(partial) {
        this._state = { ...this._state, ...partial };
        this._listeners.forEach(fn => {
            try { fn(); } catch (e) { console.error('BillingYearService listener error:', e); }
        });
    }

    // ────────── Auth binding ──────────

    /** Call when auth state changes. Loads data for the user or resets. */
    async setUser(user) {
        // E2E mode: state is injected, skip Firestore loading
        if (this._e2eMode) return;
        // Skip reload if the same user is already bound
        if (user?.uid && user.uid === this._user?.uid) return;

        // A different account (or sign-out) never inherits this one's write versions,
        // stopped years or Reload required state (#614).
        if (this._user && this._user.uid !== (user && user.uid)) {
            this._resetWriteState();
            forgetNoticeRead();
        }
        this._user = user;
        if (!user) {
            this._setState({
                billingYears: [], activeYear: null, familyMembers: [],
                bills: [], payments: [], creditAdjustments: [], owedAdjustments: [], billingEvents: [],
                settings: null, loading: false, error: null
            });
            return;
        }
        await this._loadData();
    }

    // ────────── Data loading ──────────

    /** @private */
    async _loadData() {
        if (!this._user) return;
        this._setState({ loading: true, error: null });

        try {
            const userDocRef = doc(db, 'users', this._user.uid);
            const userDoc = await getDoc(userDocRef);
            let activeYearId;

            if (userDoc.exists()) {
                const userData = userDoc.data();
                activeYearId = userData.activeBillingYear || String(new Date().getFullYear());
            } else {
                // Brand-new user — create default year. The pointer document is not
                // versioned (last writer wins is acceptable for a pointer); the year
                // document is created through the version-checked write, and when another
                // tab created it first this tab loads that document instead (#614).
                activeYearId = String(new Date().getFullYear());
                await setDoc(userDocRef, { activeBillingYear: activeYearId });
                await this._createFirstYear(activeYearId);
            }

            await this._loadYearsList();
            await this._loadYearData(activeYearId);
            this._setState({ loading: false });
        } catch (error) {
            console.error('BillingYearService: loadData failed', error);
            this._setState({ loading: false, error: error.message });
        }
    }

    /**
     * @private A queued write runs only for the account that enqueued it: a write
     * still waiting in the queue when the account changed is dropped unwritten, before
     * it reads any of the new account's version or recovery state (#614).
     */
    _assertWriteEpoch(epoch) {
        if (epoch !== this._writeEpoch) {
            throw new Error('The signed-in account changed before this save ran; it was not written.');
        }
    }

    /** @private Forget the account-scoped write state (versions, queue stops, Reload required). */
    _resetWriteState() {
        this._writeEpoch += 1;
        this._yearVersions.clear();
        this._yearLoadGen.clear();
        this._genBaselines.clear();
        this._snapshotsByGen.clear();
        this._queuedYearSnapshots.clear();
        this._saveQueue.clearStops();
        if (this._state.writeBlock || this._state.saveStatus) this._setState({ writeBlock: null, saveStatus: null });
    }

    /**
     * @private First-run creation of the default year, version-checked and queued
     * (#614): created at `rev: 1` only when absent. When another tab created it first,
     * nothing is written and the caller loads the stored document instead.
     */
    async _createFirstYear(yearId) {
        const ref = doc(db, 'users', this._user.uid, 'billingYears', yearId);
        await this._enqueueConfirmed([yearId], () => this._commitYearWrite({
            ref, yearId, expectedRev: 0, fingerprintIfUnversioned: null, ifExists: 'skip',
            buildPayload: () => withWriteTimestamps(buildInitialYearData(yearId, DEFAULT_SETTINGS))
        }));
    }

    /**
     * @private Record what this tab loaded for a year document: its rev (0 when
     * absent, undefined when unversioned), the fingerprint of an unversioned
     * snapshot, and the first baseline. The load replaces the in-memory state, so its
     * rev always becomes the expectation (even one older than a write this tab
     * committed meanwhile: the next write is then refused as stale rather than
     * writing the older state over it); an unsettled lost response is settled by it.
     */
    _trackLoadedYear(yearId, rawData) {
        const uid = this._user ? this._user.uid : null;
        const exists = rawData != null;
        const rev = exists ? rawData.rev : 0;
        const gen = (this._yearLoadGen.get(yearId) || 0) + 1;
        this._yearLoadGen.set(yearId, gen);
        const baseline = { payload: exists ? loadedYearPayload(rawData, yearId) : null, at: new Date().toISOString(), kind: 'loaded' };
        this._genBaselines.set(genKey(yearId, gen), baseline);
        this._pruneGenerations(yearId, gen);
        this._yearVersions.set(yearId, {
            uid,
            rev,
            fingerprint: exists && rev === undefined ? fingerprintStoredYear(rawData, yearId) : null,
            pending: null,
            baseline
        });
    }

    /** @private The load generation of a year (0 when this tab never loaded it). */
    _loadGen(yearId) {
        return this._yearLoadGen.get(yearId) || 0;
    }

    /**
     * @private Record the snapshot a queued write carries (a save, or a status change)
     * as the year's latest unsaved data for its load generation. Returns its sequence
     * number, used to mark it committed.
     */
    _registerSnapshot(yearId, kind, args) {
        this._yearSnapshotSeq += 1;
        const snapshot = {
            seq: this._yearSnapshotSeq,
            uid: this._user ? this._user.uid : null,
            gen: this._loadGen(yearId),
            kind,
            committed: false,
            args,
            // Only a status change can be withdrawn (see _withdrawSnapshot), so only it
            // links to the snapshot it replaces; the links are dropped once it settles.
            // A save keeps no history: only the latest snapshot per year and load is held.
            previousOfYear: kind === 'status' ? (this._queuedYearSnapshots.get(yearId) || null) : null,
            previousOfGen: kind === 'status' ? (this._snapshotsByGen.get(genKey(yearId, this._loadGen(yearId))) || null) : null
        };
        this._queuedYearSnapshots.set(yearId, snapshot);
        this._snapshotsByGen.set(genKey(yearId, snapshot.gen), snapshot);
        return snapshot.seq;
    }

    /**
     * @private A status change that failed is not unsaved data (it did not happen, and
     * the administrator was told): withdraw its snapshot, so later edits to the live
     * state are what a recovery record keeps.
     */
    _withdrawSnapshot(yearId, seq) {
        const ofYear = this._queuedYearSnapshots.get(yearId);
        if (ofYear && ofYear.seq === seq) {
            if (ofYear.previousOfYear) this._queuedYearSnapshots.set(yearId, ofYear.previousOfYear);
            else this._queuedYearSnapshots.delete(yearId);
        }
        for (const [key, snapshot] of this._snapshotsByGen) {
            if (snapshot.seq !== seq) continue;
            if (snapshot.previousOfGen) this._snapshotsByGen.set(key, snapshot.previousOfGen);
            else this._snapshotsByGen.delete(key);
        }
        if (ofYear && ofYear.seq === seq) {
            ofYear.previousOfYear = null;
            ofYear.previousOfGen = null;
        }
    }

    /**
     * @private After a load of a year, keep recovery data only for the new load and
     * the one before it, and for the one before only while its latest snapshot has
     * not committed (a write from it can still be refused). Older loads are dropped.
     */
    _pruneGenerations(yearId, gen) {
        for (const map of [this._snapshotsByGen, this._genBaselines]) {
            for (const key of [...map.keys()]) {
                const cut = key.lastIndexOf('#');
                if (key.slice(0, cut) !== String(yearId)) continue;
                const keyGen = Number(key.slice(cut + 1));
                if (keyGen >= gen) continue;
                const previousPending = keyGen === gen - 1
                    && this._snapshotsByGen.get(genKey(yearId, keyGen))
                    && !this._snapshotsByGen.get(genKey(yearId, keyGen)).committed;
                if (!previousPending) map.delete(key);
            }
        }
    }

    /**
     * @private A rollover committed its source (the legacy one from the year's whole
     * in-memory state; the reviewed one from a fresh read, after any uncommitted save
     * was retried): every snapshot of that year queued before it is superseded, so
     * none is retried over it later (#614, #607).
     */
    _retireYearSnapshots(yearId) {
        const prefix = String(yearId) + '#';
        const snapshots = [this._queuedYearSnapshots.get(yearId),
            ...[...this._snapshotsByGen.entries()].filter(([key]) => key.startsWith(prefix)).map(([, snapshot]) => snapshot)];
        for (const snapshot of snapshots) {
            if (!snapshot) continue;
            snapshot.committed = true;
            snapshot.previousOfYear = null;
            snapshot.previousOfGen = null;
        }
    }

    /** @private Mark a snapshot committed when it is still the latest of its year or generation. */
    _markSnapshotCommitted(yearId, seq) {
        for (const snapshot of [this._queuedYearSnapshots.get(yearId), ...this._snapshotsByGen.values()]) {
            if (snapshot && snapshot.seq === seq) {
                snapshot.committed = true;
                snapshot.previousOfYear = null;
                snapshot.previousOfGen = null;
            }
        }
    }

    /**
     * @private The version-check inputs for a write of this year, read when the
     * queued write runs (after every earlier write has resolved). A year this tab
     * never read (state injected without a load) has no fingerprint: only an absent
     * document can then be created, and a present unversioned one is stale.
     */
    _yearWriteExpectation(yearId) {
        const known = this._yearVersions.get(yearId);
        const uid = this._user ? this._user.uid : null;
        if (known && known.uid === uid) {
            return { expectedRev: known.rev, fingerprintIfUnversioned: known.fingerprint, pending: known.pending };
        }
        const active = this._state.activeYear;
        const rev = active && active.id === yearId && Number.isInteger(active.rev) ? active.rev : undefined;
        return { expectedRev: rev, fingerprintIfUnversioned: null, pending: null };
    }

    /**
     * @private The one write primitive for `users/<uid>/billingYears/<yearId>`
     * (#614 / #668, spec § Versioned year-document writes). Every writer of the year
     * document calls it from inside the SaveQueue: save(), setYearStatus(), both
     * createYear paths, the first-run creation and the household compensation.
     *
     * Runs `runTransaction`: reads every document first, compares each stored `rev`
     * with `expectedRev` (or, for an unversioned document, its fingerprint with the
     * loaded snapshot's) through classifyYearWrite, then sets each document with the
     * next `rev` and this attempt's `writeId` as `lastWriteId`. Several specs commit
     * atomically (createYear's two documents). The callback has no side effects: it
     * allocates no ids and mutates no service state, because the SDK may replay it.
     * The in-memory rev and the last-committed baseline advance only after the
     * promise resolves; a mismatch is STALE_DOCUMENT with nothing written.
     *
     * Every spec whose payload comes from the in-memory state carries `loadGen`, the
     * load generation that state came from. If the year was reloaded since, the write
     * is refused as STALE_DOCUMENT before any read, so data from before a reload is
     * never written at the reloaded rev (one check for every writer). A reload while
     * the transaction is in flight leaves the version untouched, so the next write is
     * refused rather than writing the reloaded state over this commit.
     *
     * @param {Object|Object[]} input  { ref, yearId, buildPayload(storedData|null, prepared) =>
     *   payload|null (null: nothing to write), loadGen?, adoptable?, expectedRev?,
     *   fingerprintIfUnversioned?, ifExists?, asRead?, pending? }. expectedRev, the
     *   fingerprint and the pending attempts default to what this tab knows.
     * @param {{ prepare?: (reads: Array<{ exists: boolean, stored: Object|null }>) => any,
     *   observe?: { commitSent: boolean } }} [options]  `prepare` runs inside the callback
     *   after every read and version check, before any payload is built, and its result
     *   is every buildPayload's second argument (the reviewed rollover builds both
     *   documents from one read of the source, #607); it must be as free of side effects
     *   as the callback. `observe.commitSent` is true while the callback's latest run
     *   completed, i.e. the SDK went on to send its commit.
     * @returns {Promise<Array<{ write: boolean, nextRev?: number, existing?: boolean }>>}
     */
    async _commitYearWrite(input, options = {}) {
        const uid = this._user.uid;
        const epoch = this._writeEpoch;
        const { prepare, observe } = options;
        // One write identity per attempt, shared by every document it writes.
        const writeId = newWriteId();
        const attempt = (Array.isArray(input) ? input : [input]).map(spec => {
            const known = this._yearWriteExpectation(spec.yearId);
            return {
                ...spec,
                expectedRev: 'expectedRev' in spec ? spec.expectedRev : known.expectedRev,
                fingerprintIfUnversioned: 'fingerprintIfUnversioned' in spec ? spec.fingerprintIfUnversioned : known.fingerprintIfUnversioned,
                pending: 'pending' in spec ? spec.pending : known.pending,
                writeId,
                genAtStart: this._loadGen(spec.yearId)
            };
        });
        const reloaded = attempt.find(spec => spec.loadGen !== undefined && spec.loadGen !== spec.genAtStart);
        if (reloaded) {
            const err = new YearWriteError(YEAR_WRITE_OUTCOMES.STALE_DOCUMENT,
                'Billing year "' + reloaded.yearId + '" was reloaded before this change was saved. Nothing was saved; reload to continue.',
                { yearId: reloaded.yearId, reason: 'reloaded-before-save' });
            this._enterWriteBlock(attempt, err);
            throw err;
        }
        let decisions;
        // The plan of the callback's latest run (the SDK commits the last run): local to
        // this attempt, so an uncertain outcome can be settled by the next read.
        let lastPlan = null;
        try {
            decisions = await runTransaction(db, async (tx) => {
                if (observe) observe.commitSent = false;
                const snaps = [];
                for (const spec of attempt) snaps.push(await tx.get(spec.ref));
                const reads = attempt.map((spec, i) => {
                    const exists = snaps[i].exists();
                    const stored = exists ? (snaps[i].data() || {}) : null;
                    const decision = classifyYearWrite({
                        yearId: spec.yearId, exists, stored, expectedRev: spec.expectedRev,
                        fingerprintIfUnversioned: spec.fingerprintIfUnversioned, pending: spec.pending, ifExists: spec.ifExists,
                        asRead: spec.asRead === true
                    });
                    return { exists, stored, decision };
                });
                const prepared = prepare ? prepare(reads.map(({ exists, stored }) => ({ exists, stored }))) : undefined;
                const planned = attempt.map((spec, i) => {
                    const { exists, stored, decision } = reads[i];
                    if (!decision.write) return decision;
                    const built = spec.buildPayload(stored, prepared);
                    if (built == null) return { ...decision, write: false, unchanged: true };
                    const payload = { ...built };
                    // An update keeps the stored createdAt (the migration rule's anchor).
                    if (exists && stored.createdAt != null) payload.createdAt = stored.createdAt;
                    payload.rev = decision.nextRev;
                    payload.lastWriteId = spec.writeId;
                    return { ...decision, payload };
                });
                planned.forEach((decision, i) => { if (decision.write) tx.set(attempt[i].ref, decision.payload); });
                lastPlan = planned;
                if (observe) observe.commitSent = true;
                return planned;
            });
        } catch (err) {
            // A write of an account that has since signed out touches none of this
            // account's versions, queue stops or recovery state.
            if (epoch === this._writeEpoch) this._noteYearWriteFailure(attempt, err, lastPlan);
            throw err;
        }
        if (epoch !== this._writeEpoch) return decisions;
        const at = new Date().toISOString();
        decisions.forEach((decision, i) => {
            const spec = attempt[i];
            const known = this._yearVersions.get(spec.yearId);
            if (decision.write) {
                const baseline = { payload: plainYearPayload(decision.payload), at, kind: 'saved' };
                this._genBaselines.set(genKey(spec.yearId, spec.genAtStart), baseline);
                // Reloaded while in flight: the load set the version from what it read
                // (maybe from before this commit). Leave it, so the next write is checked
                // against the reload and refused if the reloaded state lacks this commit.
                if (this._loadGen(spec.yearId) !== spec.genAtStart) return;
                this._yearVersions.set(spec.yearId, { uid, rev: decision.nextRev, fingerprint: null, pending: null, baseline });
            } else if (this._loadGen(spec.yearId) !== spec.genAtStart) {
                return;
            } else if (decision.existing) {
                // Nothing written over a document that exists: the next load records it.
                this._yearVersions.delete(spec.yearId);
            } else if (known && known.uid === uid) {
                // Nothing to write; a lost earlier attempt it adopted is settled.
                const rev = decision.adoptedPending ? decision.storedRev : known.rev;
                this._yearVersions.set(spec.yearId, { ...known, rev, fingerprint: rev === undefined ? known.fingerprint : null, pending: null });
            }
        });
        if (this._state.writeBlock) {
            decisions.forEach((decision, i) => { if (decision.write) this._settleRecordAfterCommit(attempt[i].yearId); });
        } else if (this._state.saveStatus) {
            this._setState({ saveStatus: null });
        }
        return decisions;
    }

    /**
     * @private A write did not commit. After a lost response or offline the expectation
     * is unchanged, and every attempt that may have committed is remembered by the rev
     * it planned and its write identity, so the next transaction's read settles it
     * (including a chain of retries whose responses were all lost). A stale document
     * or a refused write enters the Reload required state; every failure is reported
     * as Not saved, never as a success.
     */
    _noteYearWriteFailure(attempt, err, plan) {
        const uid = this._user ? this._user.uid : null;
        if (isUncertainWriteError(err)) {
            attempt.forEach((spec, i) => {
                // A reload since the attempt started already replaced what the tab knows.
                if (spec.genAtStart !== undefined && this._loadGen(spec.yearId) !== spec.genAtStart) return;
                const known = this._yearVersions.get(spec.yearId);
                const base = known && known.uid === uid ? known
                    : { uid, rev: spec.expectedRev, fingerprint: spec.fingerprintIfUnversioned, pending: null, baseline: null };
                // Only a save's payload is a snapshot of the in-memory state; any other
                // write (status change, rollover, first-run, compensation) wrote data this
                // tab does not hold, so if it landed the tab must reload, not write over it.
                const planned = plan && plan[i] && plan[i].write
                    ? [{ nextRev: plan[i].nextRev, writeId: spec.writeId, adoptable: spec.adoptable === true }] : [];
                this._yearVersions.set(spec.yearId, { ...base, pending: [...(base.pending || []), ...planned] });
            });
        }
        if (isBlockingWriteError(err)) {
            this._enterWriteBlock(attempt, err);
            return;
        }
        // A creation that found its year already there, and a reviewed rollover's own
        // refusal (a stale preview, a payload that no longer validates), are
        // createYear's own outcomes, reported by the Year-End Review page (#607).
        if (err instanceof YearWriteError && err.code === YEAR_WRITE_OUTCOMES.YEAR_EXISTS) return;
        if (err instanceof RolloverError || attempt.some(spec => spec.ownOutcome === true)) return;
        const message = isOfflineWriteError(err)
            ? 'You\u2019re offline, so nothing was written. It is retried with your next change.'
            : 'The save failed (' + (err && err.message ? err.message : 'unknown error') + '). It is retried with your next change.';
        this._setState({ saveStatus: { state: 'not_saved', message, at: new Date().toISOString() } });
    }

    /**
     * @private Enter the read-only Reload required state (#614 / #669, RD-34). The
     * queue stops accepting writes for every year the refused write touched (later
     * enqueues reject with the same outcome), the unsaved changes are computed from
     * the unsaved payload against the last successful save and kept on this device
     * when it can, and mutations are refused until the tab reloads. Nothing is merged
     * and no fresh rev is applied to the stale data.
     */
    _enterWriteBlock(attempt, err) {
        const yearIds = attempt.map(spec => spec.yearId);
        for (const yearId of yearIds) this._saveQueue.stop(yearId, err);
        const existing = this._state.writeBlock;
        const at = new Date().toISOString();
        const reason = err instanceof YearWriteError ? 'stale' : 'permission-denied';
        const { activeYear } = this._state;
        const detailYear = err instanceof YearWriteError && err.details && err.details.yearId != null ? String(err.details.yearId) : null;
        const yearId = detailYear || (activeYear && yearIds.includes(activeYear.id) ? activeYear.id : yearIds[0]);
        const spec = attempt.find(item => item.yearId === yearId) || attempt[0];
        const gen = spec && spec.loadGen !== undefined ? spec.loadGen : this._loadGen(yearId);
        // A second refusal for a year already held in the Reload required state keeps the
        // record the dialog shows: the device copy is not rewritten with a later one, so
        // the after-reload notice and Copy details never disagree with the dialog.
        if (existing && (existing.yearId === yearId || (existing.otherRecords || []).some(r => r.yearId === yearId))) return;
        const record = this._buildUnsavedRecord(yearId, spec, reason, at, gen);
        const kept = persistUnsavedRecord(record);
        if (existing) {
            // Another year refused while the tab was already read-only (saves for two
            // years were queued): keep its record too, and Reload waits on every record.
            this._setState({
                writeBlock: {
                    ...existing,
                    yearIds: [...new Set([...existing.yearIds, ...yearIds])],
                    otherRecords: [...(existing.otherRecords || []), record],
                    keptOnDevice: existing.keptOnDevice && kept.kept,
                    storageError: existing.storageError || (kept.kept ? null : kept.error)
                }
            });
            return;
        }
        // Other years whose latest queued save has not committed yet: stop them too and
        // keep their snapshots now, so Reload never waits on a save still in flight. A
        // record whose save does commit afterwards is settled by _settleRecordAfterCommit.
        const otherRecords = [];
        let allKept = kept.kept;
        let storageError = kept.kept ? null : kept.error;
        for (const [otherYearId, snapshot] of this._queuedYearSnapshots) {
            if (otherYearId === yearId || snapshot.committed || !this._user || snapshot.uid !== this._user.uid) continue;
            this._saveQueue.stop(otherYearId, err);
            const otherRecord = this._buildUnsavedRecord(otherYearId, null, reason, at, snapshot.gen);
            const otherKept = persistUnsavedRecord(otherRecord);
            allKept = allKept && otherKept.kept;
            storageError = storageError || (otherKept.kept ? null : otherKept.error);
            otherRecords.push(otherRecord);
        }
        this._setState({
            writeBlock: { ...record, yearIds: [...new Set([...yearIds, ...otherRecords.map(r => r.yearId)])], otherRecords, keptOnDevice: allKept, storageError },
            saveStatus: { state: 'not_saved', message: 'This tab is read-only until it reloads.', at }
        });
    }

    /**
     * @private An unsaved record for a year: its latest unsaved data of the given load
     * generation, against the last baseline committed in that generation.
     */
    _buildUnsavedRecord(yearId, spec, reason, at, gen) {
        const { activeYear } = this._state;
        const known = this._yearVersions.get(yearId);
        const baseline = this._genBaselines.get(genKey(yearId, gen))
            || (gen === this._loadGen(yearId) && known && known.baseline ? known.baseline : null);
        const payload = this._unsavedPayload(yearId, spec, gen);
        return {
            version: 1,
            uid: this._user ? this._user.uid : null,
            yearId,
            yearLabel: activeYear && activeYear.id === yearId ? (activeYear.label || yearId) : yearId,
            reason,
            detectedAt: at,
            baselineAt: baseline ? baseline.at : null,
            baselineKind: baseline ? baseline.kind : 'loaded',
            changes: summarizeUnsavedChanges(baseline ? baseline.payload : null, payload),
            payload
        };
    }

    /**
     * @private A save for a year already kept in the Reload required state committed
     * after all (it was in flight when another year was refused): recompute its record
     * against the new baseline, and drop it when nothing is left unsaved.
     */
    _settleRecordAfterCommit(yearId) {
        const block = this._state.writeBlock;
        if (!block || !(block.otherRecords || []).some(r => r.yearId === yearId)) return;
        const known = this._yearVersions.get(yearId);
        const otherRecords = [];
        for (const record of block.otherRecords) {
            if (record.yearId !== yearId) { otherRecords.push(record); continue; }
            const changes = summarizeUnsavedChanges(known && known.baseline ? known.baseline.payload : null, record.payload);
            if (changes.length === 0) {
                clearUnsavedRecord(record.uid, yearId);
                continue;
            }
            const updated = { ...record, changes, baselineAt: known.baseline.at, baselineKind: known.baseline.kind };
            persistUnsavedRecord(updated);
            otherRecords.push(updated);
        }
        this._setState({ writeBlock: { ...block, otherRecords } });
    }

    /**
     * @private The unsaved data of a year in a load generation. For the active year's
     * current generation it is the live state, unless an uncommitted status change is
     * the latest snapshot (mutations are refused while it is pending, so it holds the
     * live state plus the change). For an earlier generation (the year was reloaded
     * before its queued writes ran) or another year, it is the latest snapshot queued
     * in that generation by this account. Else the refused write's own payload.
     */
    _unsavedPayload(yearId, spec, gen = this._loadGen(yearId)) {
        const { activeYear, familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents, settings } = this._state;
        const fromSnapshot = snapshot => {
            const [year, members, yearBills, yearPayments, events, yearSettings, credits, owed] = snapshot.args;
            return plainYearPayload(buildSavePayload(year, members, yearBills, yearPayments, events, yearSettings, credits, owed));
        };
        try {
            const snapshot = this._snapshotsByGen.get(genKey(yearId, gen));
            const ownSnapshot = snapshot && this._user && snapshot.uid === this._user.uid ? snapshot : null;
            if (gen === this._loadGen(yearId) && activeYear && activeYear.id === yearId) {
                if (ownSnapshot && ownSnapshot.kind === 'status' && !ownSnapshot.committed) return fromSnapshot(ownSnapshot);
                return plainYearPayload(buildSavePayload(activeYear, familyMembers || [], bills || [], payments || [], billingEvents || [], settings,
                    creditAdjustments || [], owedAdjustments || []));
            }
            if (ownSnapshot) return fromSnapshot(ownSnapshot);
            return spec ? plainYearPayload(spec.buildPayload(null)) : null;
        } catch (_) {
            return null;
        }
    }

    /** @private */
    async _loadYearsList() {
        if (!this._user) return;
        const yearsRef = collection(db, 'users', this._user.uid, 'billingYears');
        const snapshot = await getDocs(yearsRef);
        const years = [];
        snapshot.docs.forEach(d => {
            const data = d.data();
            years.push({ id: d.id, label: data.label || d.id, status: data.status || 'open' });
        });
        years.sort((a, b) => b.label.localeCompare(a.label));
        this._setState({ billingYears: years });
    }

    /**
     * @private Load a year. It first waits for every queued write to settle, so a
     * write never runs after the state it was taken from has been replaced, and edits
     * are refused while the load is in progress (#614).
     */
    async _loadYearData(yearId) {
        if (!this._user) return;
        this._loadingYears += 1;
        try {
            await this._saveQueue.idle();
            // A load replaces the in-memory state of the year it loads and of the year
            // being left: a save of either that has not committed (it failed, e.g.
            // offline) is retried first, and the load is refused while it still fails.
            const leaving = this._state.activeYear ? this._state.activeYear.id : null;
            await this._retryUncommittedSaves([...new Set([yearId, leaving].filter(id => id != null))]);
            await this._loadYearDataNow(yearId);
        } finally {
            this._loadingYears -= 1;
        }
    }

    /**
     * @private Retry the latest save of each year that did not commit, before a load
     * replaces the state it was taken from. Throws (and reports Not saved) when it
     * still fails, so the caller keeps the current state instead of discarding it.
     */
    async _retryUncommittedSaves(yearIds) {
        const uid = this._user ? this._user.uid : null;
        for (const yearId of yearIds) {
            const snapshot = this._queuedYearSnapshots.get(yearId);
            if (!snapshot || snapshot.committed || snapshot.uid !== uid || snapshot.kind !== 'save') continue;
            if (snapshot.gen !== this._loadGen(yearId)) continue; // from an earlier load: already refused as stale
            try {
                await this._enqueueConfirmed([yearId], this._yearDocWrite(...snapshot.args));
            } catch (err) {
                const label = snapshot.args[0] && (snapshot.args[0].label || snapshot.args[0].id);
                // The next step depends on the cause: a refusal (a stale document or
                // permission-denied) has entered Reload required, where retrying cannot help.
                const next = this._state.writeBlock || isBlockingWriteError(err)
                    ? 'This tab is read-only until it reloads; reload to continue.'
                    : isOfflineWriteError(err)
                        ? 'Try again when you are back online.'
                        : 'Try again.';
                const message = 'Changes to ' + label + ' are not saved yet (' + (err && err.message ? err.message : 'unknown error')
                    + '). They are kept in this tab and the year was not reloaded. ' + next;
                if (!this._state.writeBlock) this._setState({ saveStatus: { state: 'not_saved', message, at: new Date().toISOString() } });
                throw new Error(message);
            }
        }
    }

    /** @private _loadYearData's body, after the queue has settled. */
    async _loadYearDataNow(yearId) {
        if (!this._user) return;
        // A load's version and its state are published together, synchronously, and
        // only by the latest load (#607 review). With overlapping loads an older read
        // can finish last, and a newer load can fail: either way the in-memory state
        // and the recorded rev always come from the same read, so a full-document write
        // can never carry one read's state at another read's rev. A superseded load
        // records and installs nothing.
        this._loadSeq = (this._loadSeq || 0) + 1;
        const loadSeq = this._loadSeq;
        const yearDocRef = doc(db, 'users', this._user.uid, 'billingYears', yearId);
        const yearDoc = await getDoc(yearDocRef);
        const loadedRaw = yearDoc.exists() ? (yearDoc.data() || {}) : null;
        if (yearDoc.exists()) {
            const normalized = normalizeYearData(yearDoc.data(), yearId);
            // The template and QR migrations below edit settings; edit a copy, never
            // the loaded snapshot.
            if (normalized.settings) {
                normalized.settings = { ...normalized.settings };
                if (Array.isArray(normalized.settings.paymentMethods)) {
                    normalized.settings.paymentMethods = normalized.settings.paymentMethods.map(m => ({ ...m }));
                }
            }

            // Migrate legacy token names in email templates
            migrateTemplateTokens(normalized.settings);

            // Restore QR codes from publicQrCodes for methods that have hasQrCode flag
            if (normalized.settings && normalized.settings.paymentMethods) {
                const methodsWithQrFlag = normalized.settings.paymentMethods.filter(m => m.hasQrCode && !m.qrCode);
                if (methodsWithQrFlag.length > 0) {
                    await Promise.all(methodsWithQrFlag.map(async m => {
                        const qrDocId = this._user.uid + '_' + m.id;
                        try {
                            const qrDoc = await getDoc(doc(db, 'publicQrCodes', qrDocId));
                            if (qrDoc.exists() && qrDoc.data().qrCode) {
                                m.qrCode = qrDoc.data().qrCode;
                            }
                        } catch (_) { /* QR doc may not exist */ }
                    }));
                }
            }
            if (loadSeq !== this._loadSeq) return;
            this._trackLoadedYear(yearId, loadedRaw);

            this._setState({
                activeYear: normalized.year,
                familyMembers: normalized.members,
                bills: normalized.bills,
                payments: normalized.payments,
                creditAdjustments: normalized.creditAdjustments,
                owedAdjustments: normalized.owedAdjustments,
                billingEvents: normalized.billingEvents,
                settings: normalized.settings
            });
        } else {
            if (loadSeq !== this._loadSeq) return;
            this._trackLoadedYear(yearId, null);
            this._setState({
                activeYear: { id: yearId, label: yearId, status: 'open', createdAt: null, archivedAt: null },
                familyMembers: [], bills: [], payments: [],
                creditAdjustments: [], owedAdjustments: [], billingEvents: [], settings: null
            });
        }
    }

    // ────────── Mutations ──────────

    /** Switch to a different billing year. */
    async switchYear(yearId) {
        if (!this._user) return;
        this._setState({ loading: true });
        try {
            const userDocRef = doc(db, 'users', this._user.uid);
            await setDoc(userDocRef, { activeBillingYear: yearId }, { merge: true });
            await this._loadYearData(yearId);
            this._setState({ loading: false });
        } catch (error) {
            console.error('switchYear failed:', error);
            this._setState({ loading: false, error: error.message });
        }
    }

    /**
     * Save the current state to Firestore via the SaveQueue.
     * Callers mutate state through the service, then call save().
     */
    save() {
        // E2E mode: no-op, don't write to Firestore
        if (this._e2eMode) return Promise.resolve();
        const { activeYear, familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents, settings } = this._state;
        if (!this._user || !activeYear) return Promise.resolve();
        if (activeYear.status === 'closed' || activeYear.status === 'archived') {
            console.warn('Cannot save: year is ' + activeYear.status);
            return Promise.resolve();
        }

        // A year stopped by a stale write rejects; save() keeps resolving (its callers
        // fire and forget), and the Reload required state reports it.
        return this._saveQueue.enqueue(this._yearDocWrite(activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments),
            { keys: [activeYear.id] }).catch(() => {});
    }

    /** @private The write function save() enqueues, over a snapshot of the state. */
    _yearDocWrite(activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments) {
        const uid = this._user.uid;
        const seq = this._registerSnapshot(activeYear.id, 'save',
            [activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments]);
        const epoch = this._writeEpoch;
        // The load this snapshot was taken from; the primitive refuses it after a reload.
        const loadGen = this._loadGen(activeYear.id);
        return async () => {
            this._assertWriteEpoch(epoch);
            const yearDocRef = doc(db, 'users', uid, 'billingYears', activeYear.id);
            const payload = buildSavePayload(activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments);
            await this._commitYearWrite({ ref: yearDocRef, yearId: activeYear.id, loadGen, adoptable: true, buildPayload: () => withWriteTimestamps(payload) });
            this._markSnapshotCommitted(activeYear.id, seq);
        };
    }

    /**
     * @private Like save(), but rejects when this write fails. The SaveQueue keeps its
     * chain alive by swallowing write errors (after logging them and notifying
     * subscribers), so a caller that must not continue after a failed write — one
     * that then publishes share documents from the new state — observes the outcome
     * here. Resolves without writing in the same cases save() does (E2E, no user or
     * year, closed or archived year).
     */
    async _saveConfirmed() {
        const { activeYear, familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents, settings } = this._state;
        if (this._e2eMode || !this._user || !activeYear) return;
        if (activeYear.status === 'closed' || activeYear.status === 'archived') return;
        await this._enqueueConfirmed([activeYear.id], this._yearDocWrite(activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments));
    }

    /** @private Enqueue a write and reject when that write fails (see _saveConfirmed). */
    async _enqueueConfirmed(yearIds, write) {
        let failure = null;
        const epoch = this._writeEpoch;
        await this._saveQueue.enqueue(async () => {
            try {
                // Checked synchronously before the write starts, so the write captures
                // the same account epoch it was enqueued under.
                this._assertWriteEpoch(epoch);
                await write();
            } catch (err) {
                failure = err;
                throw err; // the queue still logs it and notifies save:error subscribers
            }
        }, { keys: yearIds });
        if (failure) throw failure;
    }

    /**
     * Transition the active year to a new status.
     * Port of setBillingYearStatus() from main.js.
     * @param {string} newStatus - 'open' | 'settling' | 'closed' | 'archived'
     */
    async setYearStatus(newStatus) {
        if (!this._user) return;
        // Its write carries the in-memory billing events, and closing the year would
        // stop a failed household change's compensating save (#528).
        this._guardHouseholdGraph();
        this._guardYearLoad();
        return this._runYearOperation(() => this._setYearStatusNow(newStatus));
    }

    /**
     * @private A year-level operation writes a full snapshot of the in-memory year. While
     * a year load is in progress, the version this tab records and the state it installs
     * can belong to different reads (overlapping switches), so a snapshot taken then
     * could carry an older state at a newer rev. Refused like an ordinary mutation.
     */
    _guardYearLoad() {
        if (this._loadingYears > 0) {
            throw new Error('The billing year is loading. Try again in a moment.');
        }
    }

    /** @private setYearStatus's body; always called through _runYearOperation. */
    async _setYearStatusNow(newStatus) {
        const { activeYear, billingYears, billingEvents } = this._state;
        if (!activeYear || activeYear.status === newStatus) return;
        if (newStatus === 'closed') assertYearFinanciallyAvailable(this._state);

        // Emit YEAR_STATUS_CHANGED event (mirrors legacy main.js:386)
        const previousStatus = activeYear.status;
        const event = {
            id: generateEventId(),
            timestamp: new Date().toISOString(),
            actor: { type: 'admin', userId: this._user.uid },
            eventType: 'YEAR_STATUS_CHANGED',
            payload: { previousStatus, newStatus, yearLabel: activeYear.label },
            note: '',
            source: 'ui'
        };
        const updatedEvents = [...(billingEvents || []), event];

        // A full-document write of the same state through the queue (#614): it waits
        // behind any pending save and lands with the next rev; no direct merge write.
        const { familyMembers, bills, payments, creditAdjustments, owedAdjustments, settings } = this._state;
        const statusYear = { ...activeYear, status: newStatus };
        if (newStatus === 'closed') statusYear.closedAt = serverTimestamp();
        if (newStatus === 'archived') statusYear.archivedAt = serverTimestamp();
        const payload = buildSavePayload(statusYear, familyMembers || [], bills || [], payments || [], updatedEvents, settings,
            creditAdjustments || [], owedAdjustments || []);
        // Bound to the load its data came from (refused after a reload), and kept as the
        // year's latest unsaved data until it commits.
        const loadGen = this._loadGen(activeYear.id);
        const seq = this._registerSnapshot(activeYear.id, 'status',
            [{ ...activeYear, status: newStatus }, familyMembers || [], bills || [], payments || [], updatedEvents, settings,
                creditAdjustments || [], owedAdjustments || []]);

        try {
            const yearDocRef = doc(db, 'users', this._user.uid, 'billingYears', activeYear.id);
            await this._enqueueConfirmed([activeYear.id], () => this._commitYearWrite({
                ref: yearDocRef, yearId: activeYear.id, loadGen, buildPayload: () => withWriteTimestamps(payload)
            }));
            this._markSnapshotCommitted(activeYear.id, seq);
            // The year's state was replaced meanwhile (switched away): leave it.
            if (!this._state.activeYear || this._state.activeYear.id !== activeYear.id || this._loadGen(activeYear.id) !== loadGen) return;

            // Update local state
            const updatedYear = { ...activeYear, status: newStatus };
            if (newStatus === 'closed') updatedYear.closedAt = new Date();
            if (newStatus === 'archived') updatedYear.archivedAt = new Date();

            const updatedYears = billingYears.map(y =>
                y.id === activeYear.id ? { ...y, status: newStatus } : y
            );

            this._setState({
                activeYear: updatedYear,
                billingYears: updatedYears,
                billingEvents: updatedEvents
            });
        } catch (error) {
            this._withdrawSnapshot(activeYear.id, seq);
            console.error('setYearStatus failed:', error);
            throw error;
        }
    }

    /**
     * Create a new billing year cloned from the current one.
     *
     * Carry-forward seam (#322, ADR 0005/0006/0007). HIGH-RISK: new-year
     * construction + the append-only marking of the prior year. Before building
     * the new year, computes the prior (current) year's UNDISPOSED items —
     * household credits and still-deferred Usage Charges — nets them per
     * household, and:
     *   1. seeds the new year with one `carry_opening` opening-balance record per
     *      carrying household (via buildNewYearData), so the carried balance lands
     *      in the new year's owed/annual total and first invoice; and
     *   2. marks the prior year APPEND-ONLY — a `carry_forward` credit record per
     *      carried credit (disposing it, so the old year's gate no longer sees it)
     *      and an in-place `deferred` → `carried_forward` status transition on each
     *      carried Usage Charge (preserved, never deleted) — then persists the
     *      prior-year doc as a full document (round-trips through the full-document save).
     *
     * If nothing is undisposed, behaves exactly as before (no seeds, no prior-year
     * write). The prior-year credit is materialized lazily here (ADR 0004/0007):
     * if no next year ever existed, the credit stayed live; creating the next year
     * is what carries it.
     *
     * #319 reconciliation (ADR 0003/0006): a credit re-opened by an active
     * `not_received` is owed back THIS year and must not carry. Refund notices
     * live in the `disputes` subcollection the service does not load, so the
     * caller (which has `useRefundNotices`) passes the re-opened id set via
     * `options.reopenedAdjustmentIds`; it threads into the carry computation so a
     * resurfaced credit is held back. Defaults to empty.
     *
     * Year-End Review (ADR 0009 § 3): `'reconciliation' in options` (a defined value,
     * even `{}`) selects the review path, which appends the review's True-ups, Service
     * Credits and member charges to this year, carries over that updated state with
     * an itemized carry, seeds the new year with the derived bills and writes events on
     * both documents (see buildReviewedRollover). An omitted reconciliation is the
     * legacy call, whose business outcome is unchanged.
     *
     * @param {string} yearId
     * @param {{ reopenedAdjustmentIds?: Set, reconciliation?: Object }} [options]
     */
    async createYear(yearId, options = {}) {
        if (!this._user) return;
        // The rollover snapshots the household into the new year and the prior year's
        // carry marking; a household change still being saved could be rolled back
        // after that snapshot (#528).
        this._guardHouseholdGraph();
        this._guardYearLoad();
        return this._runYearOperation(() => this._createYearNow(yearId, options));
    }

    /**
     * Read-only check of a reviewed rollover (#609): reads the destination and the active
     * (source) year and classifies them by the three-way rule, writing nothing. The
     * Year-End Review page uses it to settle an unresolved attempt whose payload it cannot
     * re-send as its own (another tab's entries). Same contract as createYear's reviewed
     * path: resolves `{ outcome: 'already_completed', yearId }` (and enters the year) when
     * the destination is this reconciliation with this payload fingerprint; rejects
     * NEXT_YEAR_EXISTS ('diverged' | 'elsewhere'), COMMIT_UNCERTAIN with resolution
     * 'not_committed' when the destination is absent, or COMMIT_UNCERTAIN without a
     * resolution when the documents cannot be read.
     *
     * @param {string} yearId
     * @param {{ reconciliationId: string, payloadFingerprint: string }} attempt
     * @returns {Promise<{ outcome: 'already_completed', yearId: string }>}
     */
    async checkReviewedRollover(yearId, { reconciliationId, payloadFingerprint }) {
        if (!this._user) return;
        return this._runYearOperation(async () => {
            const { activeYear } = this._state;
            if (!activeYear) throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_UNCERTAIN, 'There is no source year to check against.', { yearId });
            const uid = this._user.uid;
            const sourceId = activeYear.id;
            const readBack = await this._readRolloverBack(doc(db, 'users', uid, 'billingYears', yearId), doc(db, 'users', uid, 'billingYears', sourceId));
            if (!readBack) {
                throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_UNCERTAIN, 'It could not be checked whether ' + yearId + ' was created. Your draft is kept; check again.', { yearId });
            }
            const verdict = classifyRolloverCompletion({ destination: readBack.destination, source: readBack.source, yearId, reconciliationId, payloadFingerprint });
            if (verdict.resolution === ROLLOVER_RESOLUTIONS.COMPLETED) return this._enterRolledOverYear(yearId, sourceId, 'already_completed');
            if (verdict.resolution === ROLLOVER_RESOLUTIONS.NOT_COMMITTED) {
                throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_UNCERTAIN, 'It was checked: ' + yearId + ' was not created. Nothing was saved.',
                    { yearId, resolution: verdict.resolution });
            }
            throw new RolloverError(ROLLOVER_OUTCOMES.NEXT_YEAR_EXISTS, verdict.resolution === ROLLOVER_RESOLUTIONS.DIVERGED
                ? 'Billing year "' + yearId + '" was already started from this review on another tab, with different entries. Nothing was saved here.'
                : 'Billing year "' + yearId + '" already exists. Nothing was saved.', { yearId, resolution: verdict.resolution, existing: verdict.existing });
        });
    }

    /**
     * @private While a year-level operation (Start New Year including its switch into
     * the new year, or a status change) is running, household operations are refused
     * (#528): they would snapshot a year whose status, events or carry markings are
     * about to change, and their write could overwrite the operation's.
     */
    async _runYearOperation(operation) {
        this._yearOpPending += 1;
        try {
            return await operation();
        } finally {
            this._yearOpPending -= 1;
        }
    }

    /** @private createYear's body; always called through _runYearOperation. */
    async _createYearNow(yearId, options) {
        // The review path never trusts the in-memory years list: its transaction reads
        // the destination and classifies an existing one by its completion event (#607).
        if (isReviewedRollover(options)) return this._createReviewedYearNow(yearId, options);
        assertYearFinanciallyAvailable(this._state);
        const { activeYear, billingYears, familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents, settings } = this._state;

        if (isYearLabelDuplicate(billingYears, yearId)) {
            throw new Error('Billing year "' + yearId + '" already exists.');
        }

        // Compute what carries from the prior (current) year. A credit re-opened by
        // an active not_received (#319, ADR 0003) is held back from the carry.
        const priorLabel = activeYear ? (activeYear.label || activeYear.id) : 'prev';
        const creditDispositionIds = new Map(familyMembers.filter(member => !isLinkedToAnyone(familyMembers, member.id))
            .map(member => [member.id, generateCreditAdjustmentId()]));
        const carry = buildCarryForwardSummary(familyMembers, bills, payments || [], creditAdjustments || [], owedAdjustments || [],
            { reopenedAdjustmentIds: options.reopenedAdjustmentIds || new Set(), fromYearLabel: priorLabel,
                nextYearLabel: yearId, creditDispositionIds, now: new Date().toISOString() });
        requireFinancialAvailability(carry);

        // 1. Build the new-year seed (netted opening balances) — do NOT write inline.
        const newYearRef = doc(db, 'users', this._user.uid, 'billingYears', yearId);
        const newData = buildNewYearData(familyMembers, bills, settings || {}, yearId, carry, priorLabel);
        newData.createdAt = serverTimestamp();
        newData.updatedAt = serverTimestamp();
        delete newData.rev; // the write primitive sets rev and lastWriteId

        // 2. Build the prior-year append-only marking payload (only if something carried
        //    and we have a prior year to write back to) — again, do NOT write inline.
        let priorWrite = null;
        if (activeYear && carry.memberCount > 0) {
            const marked = applyCarryForwardToPriorYear(
                creditAdjustments || [], owedAdjustments || [], carry,
                { nextYearLabel: yearId, userId: this._user.uid }
            );
            const priorEvent = {
                id: generateEventId(),
                timestamp: new Date().toISOString(),
                actor: { type: 'admin', userId: this._user.uid },
                eventType: 'YEAR_CARRIED_FORWARD',
                payload: {
                    toYear: yearId,
                    memberCount: carry.memberCount,
                    totalOpeningBalance: carry.totalOpeningBalance
                },
                note: '',
                source: 'ui'
            };
            const priorEvents = [...(billingEvents || []), priorEvent];
            const priorRef = doc(db, 'users', this._user.uid, 'billingYears', activeYear.id);
            const priorPayload = buildSavePayload(
                activeYear, familyMembers, bills, payments || [], priorEvents, settings,
                marked.creditAdjustments, marked.owedAdjustments
            );
            if (!priorPayload.createdAt) priorPayload.createdAt = serverTimestamp();
            priorPayload.updatedAt = serverTimestamp();
            priorWrite = { ref: priorRef, yearId: activeYear.id, payload: priorPayload, loadGen: this._loadGen(activeYear.id) };
        }

        await this._commitRollover(yearId, activeYear, this._rolloverSpecs(newYearRef, yearId, newData, priorWrite));
    }

    /**
     * @private The Year-End Review path of createYear (#606/#607, ADR 0009 § 3,
     * specs/year-end-review.md § Rollover and § Commit guard and recovery). HIGH-RISK.
     *
     * One version-checked transaction inside the SaveQueue (behind any pending save of
     * the source) reads the destination and then the source before any write. An
     * existing destination is never overwritten (NEXT_YEAR_EXISTS, then classified by
     * its YEAR_CREATED_FROM_REVIEW event). The source fingerprint is recomputed from the
     * transaction's own read on every run and compared with the FIXED reviewed
     * `reconciliation.sourceFingerprint`; a difference is STALE_SOURCE (a new fingerprint
     * is never accepted). Only then does buildReviewedRollover build both documents from
     * that fresh read (never from in-memory state), and both are set: the destination at
     * `rev: 1`, the source at the rev the transaction read + 1.
     *
     * The callback is free of side effects: the clock, the payload fingerprint and the
     * deterministic event ids are fixed outside it (record ids derive from the
     * reconciliation id), it reads and writes nothing but its two documents and it
     * mutates no service state, so an SDK replay or a retry of the same draft is one
     * logical rollover. State, the queue and the UI change only after it settles.
     *
     * What this guarantees: the reviewed commit never overwrites an existing next year
     * and never commits over a source that changed after the preview, against any
     * writer. What it does not, on its own: later full-document writers of the source
     * from a pre-rollover state (a stale save(), setYearStatus() or legacy createYear);
     * those are refused by their own version checks and, for every build, by the
     * stage-2 rules (#616).
     *
     * @returns {Promise<{ outcome: 'completed' | 'already_completed', yearId: string }>}
     * @throws {RolloverError} NEXT_YEAR_EXISTS, STALE_SOURCE, COMMIT_FAILED or COMMIT_UNCERTAIN
     */
    async _createReviewedYearNow(yearId, options) {
        const { reconciliation } = options;
        const { activeYear } = this._state;
        const uid = this._user.uid;
        let payloadFingerprint;
        try {
            assertYearFinanciallyAvailable(this._state);
            if (!reconciliation || typeof reconciliation !== 'object' || Array.isArray(reconciliation)) throw new Error('The review payload is invalid.');
            if (reconciliation.reconciliationId == null || reconciliation.reconciliationId === '') throw new Error('The review payload needs its reconciliation id.');
            if (!activeYear) throw new Error('The Year-End Review needs a source billing year.');
            if (String(reconciliation.sourceYearId) !== String(activeYear.id)) throw new Error('The review payload belongs to another billing year.');
            if (typeof reconciliation.sourceFingerprint !== 'string' || !reconciliation.sourceFingerprint) {
                throw new Error('The review payload needs the reviewed source fingerprint.');
            }
            payloadFingerprint = computePayloadFingerprint(reconciliation, yearId);
        } catch (error) {
            throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_FAILED, error.message, { yearId, cause: error });
        }

        const sourceId = activeYear.id;
        const sourceLabel = activeYear.label || sourceId;
        const reviewedFingerprint = reconciliation.sourceFingerprint;
        const destinationRef = doc(db, 'users', uid, 'billingYears', yearId);
        const sourceRef = doc(db, 'users', uid, 'billingYears', sourceId);
        const ctx = { now: new Date().toISOString(), userId: uid, reopenedAdjustmentIds: options.reopenedAdjustmentIds || new Set() };

        // Runs inside the callback after both reads and version checks: the guard, then
        // both payloads from the fresh read of the source.
        const prepare = reads => {
            const source = normalizeYearData(detachedYearSnapshot(reads[1].stored), sourceId);
            const currentFingerprint = computeSourceFingerprint(source);
            if (currentFingerprint !== reviewedFingerprint) {
                throw new RolloverError(ROLLOVER_OUTCOMES.STALE_SOURCE, 'The ' + sourceLabel + ' billing year changed after the preview. '
                    + 'Nothing was saved; review the updated figures and start again.', { yearId, reviewedFingerprint, currentFingerprint });
            }
            let prepared;
            try {
                prepared = buildReviewedRollover({ activeYear: source.year, familyMembers: source.members, bills: source.bills,
                    payments: source.payments, creditAdjustments: source.creditAdjustments, owedAdjustments: source.owedAdjustments,
                    billingEvents: source.billingEvents, settings: source.settings }, yearId, reconciliation,
                { ...ctx, eventId: rolloverEventIds(reconciliation.reconciliationId) });
            } catch (error) {
                throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_FAILED, error.message, { yearId, cause: error });
            }
            const destination = { ...prepared.newYearData, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
            const sourcePayload = withWriteTimestamps(buildSavePayload(source.year, source.members, source.bills, source.payments,
                prepared.priorYear.billingEvents, source.settings, prepared.priorYear.creditAdjustments, prepared.priorYear.owedAdjustments));
            // The primitive sets rev and lastWriteId (and keeps the stored createdAt).
            for (const payload of [destination, sourcePayload]) { delete payload.rev; delete payload.lastWriteId; }
            return { destination, source: sourcePayload };
        };
        const specs = [
            { ref: destinationRef, yearId, expectedRev: 0, fingerprintIfUnversioned: null, ifExists: 'exists', pending: null,
                ownOutcome: true, buildPayload: (_stored, prepared) => ({ ...prepared.destination }) },
            { ref: sourceRef, yearId: sourceId, asRead: true, pending: null,
                ownOutcome: true, buildPayload: (_stored, prepared) => ({ ...prepared.source }) }
        ];

        // What this tab knew of both documents when the attempt started: taken when the
        // queued write runs (after every earlier save of the source resolved, each of
        // which advances the source's rev), restored when nothing of this attempt landed.
        let versionsBefore = null;
        const restoreVersions = () => {
            for (const [id, known] of versionsBefore || []) {
                if (known === undefined) this._yearVersions.delete(id);
                else this._yearVersions.set(id, known);
            }
        };
        // A save of the source that did not commit (it failed, e.g. offline) is retried
        // first, as before a load: the rollover then commits over a source that holds
        // it, and afterwards no snapshot of the old state is left to be retried over
        // the rollover. While it still fails, nothing is started.
        try {
            await this._retryUncommittedSaves([sourceId]);
        } catch (error) {
            throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_FAILED, error.message, { yearId, cause: error });
        }
        const observe = { commitSent: false };
        try {
            await this._enqueueConfirmed([yearId, sourceId], () => {
                versionsBefore = new Map([yearId, sourceId].map(id => [id, this._yearVersions.get(id)]));
                return this._commitYearWrite(specs, { prepare, observe });
            });
        } catch (error) {
            return this._recoverReviewedCommit(error, { yearId, sourceId, destinationRef, sourceRef, reconciliation,
                payloadFingerprint, commitSent: observe.commitSent, restoreVersions });
        }
        return this._enterRolledOverYear(yearId, sourceId, 'completed');
    }

    /**
     * @private A reviewed rollover is committed (now, or by an earlier attempt or tab of
     * the same draft): forget what this tab knew of both documents (its in-memory
     * source predates the rollover, so a write from it must be refused, not written at
     * the next rev), reload the years list and switch into the new year.
     */
    async _enterRolledOverYear(yearId, sourceId, outcome) {
        // Like the legacy rollover: no snapshot of the pre-rollover source is ever
        // retried over it (#614 d12c6cc).
        this._retireYearSnapshots(sourceId);
        this._yearVersions.delete(sourceId);
        this._yearVersions.delete(yearId);
        await this._loadYearsList();
        await this.switchYear(yearId);
        return { outcome, yearId };
    }

    /** @private Read both rollover documents back (outside a transaction); null when the read fails. */
    async _readRolloverBack(destinationRef, sourceRef) {
        try {
            const [destination, source] = await Promise.all([getDoc(destinationRef), getDoc(sourceRef)]);
            return {
                destination: destination.exists() ? (destination.data() || {}) : null,
                source: source.exists() ? (source.data() || {}) : null
            };
        } catch (_) {
            return null;
        }
    }

    /**
     * @private Classify a reviewed commit that did not resolve (spec § Outcomes):
     * NEXT_YEAR_EXISTS is classified by the destination's completion event (completed →
     * switch to it, no second commit; same draft with other entries → diverged; else
     * created elsewhere); a definite failure is COMMIT_FAILED (offline when the commit
     * was never sent); a lost response is read back before any retry and classified the
     * same way, or as not committed (Retry with the same draft is safe).
     */
    async _recoverReviewedCommit(error, { yearId, sourceId, destinationRef, sourceRef, reconciliation, payloadFingerprint, commitSent, restoreVersions }) {
        const classify = readBack => classifyRolloverCompletion({ destination: readBack.destination, source: readBack.source,
            yearId, reconciliationId: reconciliation.reconciliationId, payloadFingerprint });
        const existsMessage = resolution => (resolution === ROLLOVER_RESOLUTIONS.DIVERGED
            ? 'Billing year "' + yearId + '" was already started from this review on another tab, with different entries. Nothing was saved here.'
            : 'Billing year "' + yearId + '" already exists. Nothing was saved.');

        if (error instanceof RolloverError) {
            restoreVersions();
            throw error;
        }
        if (error instanceof YearWriteError && error.code === YEAR_WRITE_OUTCOMES.YEAR_EXISTS) {
            restoreVersions();
            const readBack = await this._readRolloverBack(destinationRef, sourceRef);
            const verdict = readBack && readBack.destination ? classify(readBack) : null;
            if (verdict && verdict.resolution === ROLLOVER_RESOLUTIONS.COMPLETED) return this._enterRolledOverYear(yearId, sourceId, 'already_completed');
            throw new RolloverError(ROLLOVER_OUTCOMES.NEXT_YEAR_EXISTS, existsMessage(verdict && verdict.resolution),
                { yearId, resolution: verdict ? verdict.resolution : undefined, existing: verdict ? verdict.existing : null, cause: error });
        }
        const failure = classifyCommitFailure(error, commitSent);
        if (failure.kind === 'failed') {
            restoreVersions();
            throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_FAILED,
                failure.offline ? OFFLINE_MESSAGE : ((error && error.message) || 'The commit failed. Nothing was saved.'),
                { yearId, offline: failure.offline || undefined, cause: error });
        }
        // The commit was sent and its outcome is unknown: read both documents back first.
        const readBack = await this._readRolloverBack(destinationRef, sourceRef);
        if (!readBack) {
            // Unsettled: the attempt stays recorded as pending, so a later write of either
            // year is checked against it; a retry re-runs the guard and the transaction.
            throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_UNCERTAIN, 'The connection dropped while starting ' + yearId
                + ', and it could not be checked whether it was saved. Your draft is kept; check again before retrying.', { yearId, cause: error });
        }
        const verdict = classify(readBack);
        if (verdict.resolution === ROLLOVER_RESOLUTIONS.COMPLETED) return this._enterRolledOverYear(yearId, sourceId, 'completed');
        restoreVersions();
        throw new RolloverError(ROLLOVER_OUTCOMES.COMMIT_UNCERTAIN, verdict.resolution === ROLLOVER_RESOLUTIONS.NOT_COMMITTED
            ? 'The connection dropped while starting ' + yearId + '. It was checked: nothing was saved, and Retry is safe.'
            : existsMessage(verdict.resolution), { yearId, resolution: verdict.resolution, existing: verdict.existing, cause: error });
    }

    /**
     * @private Commit a rollover's prepared documents, then switch into the new year.
     *
     * 3. Commit BOTH writes atomically INSIDE the SaveQueue through the one
     *    version-checked transaction (#330 P1, #614). The queue SERIALIZES the
     *    rollover behind any pending full-document save of the prior/active year (so
     *    a queued pre-carry save lands first and the carry-marked write then
     *    supersedes it — no lost carry_forward records), and the transaction makes
     *    the new-year seed + prior-year marking ATOMIC (if the prior write fails, the
     *    new year is never created). The destination is created at `rev: 1` only
     *    when absent (never overwritten); the source must still be at the rev this
     *    tab last loaded or saved. A failure is re-thrown after the queue settles to
     *    fail createYear loudly and skip the switch into a non-existent year.
     */
    async _commitRollover(yearId, activeYear, specs) {
        await this._enqueueConfirmed([yearId, activeYear ? activeYear.id : yearId], () => this._commitYearWrite(specs));
        // The source write carried the whole in-memory state (edits are refused while
        // the rollover runs), so an earlier save that failed is now superseded and must
        // never be retried over the carry markings.
        const source = specs.find(spec => spec.yearId !== yearId);
        if (source) this._retireYearSnapshots(source.yearId);

        await this._loadYearsList();
        await this.switchYear(yearId);
    }

    /**
     * @private The legacy createYear's write specs: create the destination (absent
     * only), and update the source when something carried.
     *
     * The reviewed rollover (#606/#607) builds its own specs beside these in
     * _createReviewedYearNow (the destination with `ifExists: 'exists'`; the source
     * `asRead`, its payload built from the transaction's fresh read after the reviewed
     * fingerprint check) and commits them through the same `_commitYearWrite`, so both
     * paths carry `rev` on both documents.
     */
    _rolloverSpecs(newYearRef, yearId, newData, priorWrite) {
        const specs = [{ ref: newYearRef, yearId, expectedRev: 0, fingerprintIfUnversioned: null, ifExists: 'exists', buildPayload: () => ({ ...newData }) }];
        if (priorWrite) specs.push({ ref: priorWrite.ref, yearId: priorWrite.yearId, loadGen: priorWrite.loadGen, buildPayload: () => ({ ...priorWrite.payload }) });
        return specs;
    }

    // ────────── Entity CRUD ──────────

    /** @private Guard: throws if year is read-only. */
    _guardReadOnly() {
        const { activeYear, writeBlock } = this._state;
        if (writeBlock) {
            throw new Error('This tab is read-only until it reloads: the billing year was changed in another tab or device.');
        }
        // A status change or Start New Year writes a snapshot of the year; an edit made
        // while it is queued would be written from a state without it, or be lost (#614).
        if (this._yearOpPending > 0) {
            throw new Error('The billing year is being updated. Try again in a moment.');
        }
        if (this._loadingYears > 0) {
            throw new Error('The billing year is loading. Try again in a moment.');
        }
        if (!activeYear || isYearReadOnly(activeYear)) {
            throw new Error(
                activeYear
                    ? 'This billing year is ' + activeYear.status + ' and read-only.'
                    : 'No active billing year.'
            );
        }
    }

    /** @private Emit a billing event and return the updated events array. */
    _emitEvent(eventType, payload) {
        const event = {
            id: generateEventId(),
            timestamp: new Date().toISOString(),
            actor: { type: 'admin', userId: this._user ? this._user.uid : null },
            eventType,
            payload: payload || {},
            note: '',
            source: 'ui'
        };
        const events = [...(this._state.billingEvents || []), event];
        return events;
    }

    // ── Members ──

    /**
     * Add a family member.
     * @param {{ name: string, email?: string, phone?: string }} data
     * @returns {Object} the new member
     */
    addMember(data) {
        this._guardReadOnly();
        const { familyMembers } = this._state;

        if (!data.name || !data.name.trim()) throw new Error('Name is required.');
        const trimmed = data.name.trim();
        if (familyMembers.some(m => m.name === trimmed)) {
            throw new Error('A member named "' + trimmed + '" already exists.');
        }

        const phone = (data.phone || '').trim();
        if (phone && !isValidE164(phone)) {
            throw new Error('Invalid phone number. Use E.164 format (e.g. +14155551212) or leave blank.');
        }

        const member = {
            id: generateUniqueId(familyMembers.map(m => m.id)),
            name: trimmed,
            email: (data.email || '').trim(),
            phone,
            avatar: '',
            paymentReceived: 0,
            linkedMembers: []
        };

        this._setState({ familyMembers: [...familyMembers, member] });
        this.save();
        return member;
    }

    /**
     * Update fields on an existing member.
     * @param {number} memberId
     * @param {Object} fields — partial update (name, email, phone, avatar, linkedMembers)
     */
    updateMember(memberId, fields) {
        this._guardReadOnly();
        const { familyMembers } = this._state;
        const idx = familyMembers.findIndex(m => m.id === memberId);
        if (idx === -1) throw new Error('Member not found.');

        // Duplicate name check
        if (fields.name !== undefined) {
            const trimmed = fields.name.trim();
            if (!trimmed) throw new Error('Name is required.');
            if (familyMembers.some(m => m.name === trimmed && m.id !== memberId)) {
                throw new Error('A member named "' + trimmed + '" already exists.');
            }
            fields = { ...fields, name: trimmed };
        }

        // E.164 phone validation (mirrors main.js:986)
        if (fields.phone !== undefined) {
            const phone = fields.phone.trim();
            if (phone && !isValidE164(phone)) {
                throw new Error('Invalid phone number. Use E.164 format (e.g. +14155551212) or leave blank.');
            }
            fields = { ...fields, phone };
        }

        // One-household invariant (mirrors main.js:1028–1031): a member belongs to at
        // most one household, and only a household contact (the stored primary) lists
        // members. Copy is neutral — households are peers (#528, ADR 0011).
        if (fields.linkedMembers !== undefined) {
            this._guardHouseholdGraph();
            const member = familyMembers[idx];
            for (const otherId of fields.linkedMembers) {
                if (otherId === memberId) {
                    throw new Error('A member cannot be added to their own household twice.');
                }
                const other = familyMembers.find(m => m.id === otherId);
                if (!other) {
                    throw new Error('Household member not found.');
                }
                // The member must not be the contact of a household of their own
                if (other.linkedMembers && other.linkedMembers.length > 0) {
                    throw new Error(other.name + ' already has a household of their own.');
                }
                // The member must not already be in a DIFFERENT household
                const existingContact = familyMembers.find(m =>
                    m.id !== memberId && m.linkedMembers.includes(otherId)
                );
                if (existingContact) {
                    throw new Error(other.name + ' is already in ' + existingContact.name + '\u2019s household.');
                }
            }
            // The member being updated must not already be in someone else's household
            if (fields.linkedMembers.length > 0 && isLinkedToAnyone(familyMembers, memberId)) {
                throw new Error(member.name + ' is already in another household.');
            }
        }

        const updated = [...familyMembers];
        updated[idx] = { ...updated[idx], ...fields };
        // A dissolved household keeps no name (the name lives on the contact's record).
        if (fields.linkedMembers !== undefined && fields.linkedMembers.length === 0) {
            delete updated[idx].householdName;
        }
        this._setState({ familyMembers: updated });
        this.save();
    }

    /**
     * Remove a family member from the year, its bills and their household. Refused while
     * the member has money on record (#764); the ledger is never changed, so reversed
     * payments and voided charges stay as history.
     * Port of removeFamilyMember() from main.js:1067.
     * @param {number} memberId
     */
    removeMember(memberId) {
        this._guardReadOnly();
        this._guardHouseholdGraph();
        const { familyMembers, bills, activeYear } = this._state;

        // The household contact cannot leave a household without a replacement
        // (#528): choose a new contact first, then remove the member.
        const target = familyMembers.find(m => m.id === memberId);
        if (target && (target.linkedMembers || []).length > 0) {
            throw new Error('Choose a new household contact for ' + target.name + '\u2019s household before removing them.');
        }
        const block = target && findRemovalBlock(this._state, memberId);
        if (block) {
            throw new Error(target.name + ' can\u2019t be removed. On record for ' + (activeYear.label || 'this year') + ': '
                + block.records.map(r => r.label + (r.amount && ' (' + r.amount + ')')).join(', ') + '. ' + block.nextStep);
        }

        // Unlink from other members
        const updatedMembers = familyMembers
            .filter(m => m.id !== memberId)
            .map(m => {
                const linkedMembers = m.linkedMembers.filter(id => id !== memberId);
                const next = { ...m, linkedMembers };
                // A dissolved household keeps no name (ADR 0011).
                if (linkedMembers.length === 0) delete next.householdName;
                return next;
            });

        // Remove from all bills
        const updatedBills = bills.map(b => ({
            ...b,
            members: b.members.filter(id => id !== memberId)
        }));

        this._setState({ familyMembers: updatedMembers, bills: updatedBills });
        this.save();
    }

    /**
     * Create, edit or dissolve a household, and choose its contact (#528, ADR 0011).
     *
     * The contact becomes the stored primary and every other member becomes its
     * linked member. Members may come from the household being edited or be
     * individuals; members left out become individuals. Every payment, charge and
     * credit stays on the member it was recorded for, and household figures sum the
     * whole member set, so the household's totals are unchanged by a contact change.
     * The optional household name is stored on the contact's record.
     *
     * After saving, the cached share documents of the previous and the new contact
     * are rebuilt so both members' links show their current shape.
     *
     * @param {{ contactId: *, memberIds: Array, householdName?: string }} edit
     *   memberIds: every member of the household, contact included.
     *   householdName: a string sets it ('' clears it); omit to keep the current name.
     * @returns {Promise<{ contactId: *, previousContactId: *, memberIds: Array,
     *   released: Array, householdName: string, shareDocsRebuilt: number|null }>}
     *   shareDocsRebuilt is null when the share rebuild failed (the household change
     *   itself is saved either way).
     * @throws when the billing-year write fails; the change is then rolled back and no
     *   share document is rebuilt.
     */
    saveHousehold(edit) {
        return this._serializeHousehold(() => this._saveHouseholdNow(edit));
    }

    /**
     * @private While a household operation is pending, other edits to the household
     * link graph are refused (#528): a failed operation rolls back its own links, and
     * that is only safe when nothing else changed the graph meanwhile. Mutations that
     * read the household to decide who a ledger row belongs to (a Refund, a payment
     * distributed across a household, billing a household's deferred charges) are refused too, so no row is built from a
     * household that is then rolled back, and so are year-level operations that
     * snapshot the year (Start New Year, a status change).
     */
    _guardHouseholdGraph() {
        if (this._householdPending > 0) {
            throw new Error('A household change is still being saved. Try again in a moment.');
        }
        // Start New Year snapshots the household and a status change rewrites the
        // year; a link edit landing meanwhile would be lost or would overwrite them.
        if (this._yearOpPending > 0) {
            throw new Error('The billing year is being updated. Try again in a moment.');
        }
    }

    /** @private The (user, year) a household operation was requested in. */
    _householdContext() {
        return {
            uid: this._user ? this._user.uid : null,
            yearId: this._state.activeYear ? this._state.activeYear.id : null
        };
    }

    /**
     * @private Run household operations one at a time. Each operation's save AND
     * share rebuild finish before the next one plans against the then-current state,
     * so an older rebuild can never overwrite the cache a newer edit wrote. A failed
     * operation does not block the next.
     */
    _serializeHousehold(operation) {
        if (this._yearOpPending > 0) {
            return Promise.reject(new Error('The billing year is being updated. Try the household change again in a moment.'));
        }
        // Bind the operation to the user and year it was requested in. If either has
        // changed by the time its turn comes (e.g. the administrator switched years
        // while an earlier operation was running), it is rejected rather than applied
        // to another year's household — member ids survive Start New Year.
        const requested = this._householdContext();
        const guarded = () => {
            const now = this._householdContext();
            if (now.uid !== requested.uid || now.yearId !== requested.yearId) {
                throw new Error('The billing year changed before the household change ran; it was not applied.');
            }
            return operation();
        };
        this._householdPending += 1;
        const run = this._householdChain.then(guarded, guarded);
        const settle = () => { this._householdPending -= 1; };
        run.then(settle, settle);
        this._householdChain = run.catch(() => {});
        return run;
    }

    /**
     * Run a share-link creation in turn with household operations (#643).
     *
     * A link's cached document is a snapshot of the household, and a contact change
     * rebuilds only the links it can find. Taking turns closes the window between the
     * two: a contact change waits for a link already being created and then rebuilds
     * it, and a link requested during a contact change is built from the household
     * that change left behind. `create` therefore receives the state read at its turn
     * and must build the link from that, never from data captured earlier. It must
     * finish every write before it resolves, and must not start a household operation
     * or another link (that would wait for itself).
     *
     * A failed creation does not block what is queued behind it. Unlike a household
     * operation, a creation does not make other mutations refuse. The turns are per
     * tab: another tab or device is not serialized with this one.
     *
     * @param {string} billingYearId  the year the link is for
     * @param {(inputs: Object) => Promise<*>} create  see _shareRebuildInputs
     * @returns {Promise<*>} create's result
     * @throws when the user or year changed before its turn; nothing is created.
     */
    runShareLinkCreation(billingYearId, create) {
        const { uid } = this._householdContext();
        const run = this._householdChain.then(() => {
            const now = this._householdContext();
            if (now.uid !== uid || now.yearId !== billingYearId) {
                throw new Error('The billing year changed before the share link was created. Try again.');
            }
            return create(this._shareRebuildInputs());
        });
        this._householdChain = run.catch(() => {});
        return run;
    }

    /**
     * Create a share link for a member of the active year, in turn with household
     * operations. Takes createAndPruneShareLink's options; the billing data in them is
     * replaced by the state at the link's turn, and a household that is on a financial
     * hold by then gets no link.
     * @param {Object} opts  see createAndPruneShareLink
     * @returns {Promise<{ url: string, tokenHash: string, rawToken: string }>}
     */
    createShareLink(opts) {
        return this.runShareLinkCreation(opts.billingYearId, inputs => {
            if (!getHouseholdFinancialAvailability(inputs, opts.memberId).available) throw new Error(FINANCIAL_UNAVAILABLE);
            return createAndPruneShareLink({ ...opts, ...inputs, userId: opts.userId });
        });
    }

    /** @private saveHousehold's body; always called through _serializeHousehold. */
    async _saveHouseholdNow(edit) {
        this._guardReadOnly();
        const editedYearId = this._state.activeYear ? this._state.activeYear.id : null;
        const editedLoadGen = this._loadGen(editedYearId);
        const plan = planHouseholdEdit(this._state.familyMembers, edit || {});

        let billingEvents = this._state.billingEvents || [];
        let addedEventId = null;
        if (plan.previousContactId !== plan.contactId) {
            const byId = new Map(this._state.familyMembers.map(m => [m.id, m]));
            billingEvents = this._emitEvent('HOUSEHOLD_CONTACT_CHANGED', {
                previousContactId: plan.previousContactId,
                previousContactName: byId.get(plan.previousContactId)?.name || '',
                contactId: plan.contactId,
                contactName: byId.get(plan.contactId)?.name || '',
                memberIds: plan.memberIds
            });
            addedEventId = billingEvents[billingEvents.length - 1].id;
        }

        const previousMembers = this._state.familyMembers;
        this._setState({ familyMembers: plan.familyMembers, billingEvents });
        // Bind the share rebuild to the year being edited: capture its inputs now,
        // before awaiting persistence, so a year switch while the write is pending
        // cannot point the rebuild at another year's links.
        const shareInputs = this._shareRebuildInputs();
        // _saveConfirmed builds its write synchronously, so the snapshot sequence read
        // right after the call is this edit's own write.
        const confirmed = this._saveConfirmed();
        const ownSeq = this._yearSnapshotSeq;
        try {
            await confirmed;
        } catch (err) {
            // Do not publish share documents for a household that was not persisted.
            // Undo only this edit, in two places, then report the failure:
            //
            // 1. Local state, if it is still the edited year: put back the household
            //    fields this edit changed (all of them or none, see
            //    revertHouseholdFields) and remove only the event it appended. A
            //    mutation that landed meanwhile — a member's name or email edit, a
            //    payment and its PAYMENT_RECORDED event — is kept. After a year switch
            //    the state belongs to another year (member ids survive Start New Year)
            //    and is left alone; after a reload it no longer holds the edit.
            //
            // 2. The stored year document: a write enqueued behind ours (e.g.
            //    recordPayment's save) holds the rejected household and will persist
            //    it. _compensateQueuedYearWrite waits for it and then reverts only the
            //    household fields and the event in the stored document, leaving
            //    everything else (including another client's changes) as stored.
            const message = 'The household change could not be saved: ' + (err && err.message ? err.message : 'unknown error');
            const currentYearId = this._state.activeYear ? this._state.activeYear.id : null;
            let localConflict = false;
            if (currentYearId === editedYearId) {
                const rollback = {};
                try {
                    const restoredMembers = revertHouseholdFields(this._state.familyMembers, plan.familyMembers, previousMembers);
                    if (restoredMembers) rollback.familyMembers = restoredMembers;
                } catch (revertErr) {
                    if (revertErr.code !== 'household-revert-conflict') throw revertErr;
                    localConflict = true;
                }
                const events = this._state.billingEvents || [];
                if (addedEventId && events.some(e => e.id === addedEventId)) {
                    rollback.billingEvents = events.filter(e => e.id !== addedEventId);
                }
                if (rollback.familyMembers || rollback.billingEvents) this._setState(rollback);
            }
            try {
                await this._compensateOrReport(message, () =>
                    this._compensateQueuedYearWrite(editedYearId, ownSeq, plan.familyMembers, previousMembers, addedEventId, editedLoadGen));
            } finally {
                this._replaceRejectedHouseholdSnapshot(editedYearId, ownSeq, editedLoadGen, localConflict);
            }
            if (localConflict) {
                throw new Error(message + '. The household could not be restored here because it changed meanwhile; reload before making further changes.');
            }
            throw new Error(message);
        }
        const shareDocsRebuilt = await this._rebuildShareDocs(plan.affectedContactIds, shareInputs);

        return {
            contactId: plan.contactId,
            previousContactId: plan.previousContactId,
            memberIds: plan.memberIds,
            released: plan.released,
            householdName: plan.householdName,
            shareDocsRebuilt
        };
    }

    /**
     * @private A household change failed and was undone in this tab: its own save
     * snapshot, or a later one queued behind it, still holds the rejected household
     * and must never be retried before a load (it would persist a change the
     * administrator saw undone). When the edited year is still the active load, the
     * year's latest snapshot is taken again from the live state, which keeps every
     * other unsaved edit and drops only the household; otherwise, or when the local
     * undo conflicted, the snapshot is withdrawn, as a failed status change's is.
     */
    _replaceRejectedHouseholdSnapshot(yearId, ownSeq, loadGen, localConflict) {
        const latest = this._queuedYearSnapshots.get(yearId);
        if (!latest || latest.committed || latest.seq < ownSeq || !this._user || latest.uid !== this._user.uid) return;
        const { activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments } = this._state;
        if (!localConflict && activeYear && activeYear.id === yearId && this._loadGen(yearId) === loadGen) {
            this._registerSnapshot(yearId, 'save', [activeYear, familyMembers, bills, payments, billingEvents, settings, creditAdjustments, owedAdjustments]);
            return;
        }
        this._withdrawSnapshot(yearId, latest.seq);
    }

    /**
     * @private Run a failed household change's compensating write and wait for it.
     * If it fails too, a write queued meanwhile may have persisted the rejected
     * household, so the reported error says so and asks for a reload.
     */
    async _compensateOrReport(message, compensate) {
        try {
            await compensate();
        } catch (err) {
            throw new Error(message + '. Restoring the saved household also failed ('
                + (err && err.message ? err.message : 'unknown error')
                + '); reload before making further changes.');
        }
    }

    /**
     * @private After a failed household write that the local state can no longer
     * undo (the year was switched or reloaded meanwhile, or is now read-only): if a
     * later write for the edited year was enqueued behind it, that write holds the
     * rejected household. Once it has landed (this runs in the SaveQueue behind it),
     * read the stored year document in a transaction and revert only this edit's
     * household fields and event there. Every other field — status, lifecycle
     * events, ledger rows, including changes another client made meanwhile — is left
     * exactly as stored, and the current (other) year's state is never written.
     */
    async _compensateQueuedYearWrite(yearId, ownSeq, plannedMembers, previousMembers, addedEventId, loadGen) {
        const latest = this._queuedYearSnapshots.get(yearId);
        if (!latest || latest.seq <= ownSeq || !this._user || latest.uid !== this._user.uid) return;
        const yearDocRef = doc(db, 'users', latest.uid, 'billingYears', yearId);
        // Through the one version primitive (#614): the stored document must still be
        // at the rev this tab last committed. If another tab or device wrote it since,
        // reverting its household here is unsafe, and the write is refused as
        // STALE_DOCUMENT (the Reload required state) instead of a second CAS. The
        // reverted document is built from the transaction's fresh read: only this
        // edit's household fields and event change; every other stored field
        // (including what the queued writes behind ours persisted) is kept. When
        // nothing needs reverting the transaction writes nothing.
        await this._enqueueConfirmed([yearId], () => this._commitYearWrite({
            ref: yearDocRef,
            yearId,
            loadGen,
            buildPayload: (stored) => {
                const current = stored || {};
                const restoredMembers = revertHouseholdFields(current.familyMembers || [], plannedMembers, previousMembers);
                const events = current.billingEvents || [];
                const restoredEvents = addedEventId && events.some(e => e.id === addedEventId)
                    ? events.filter(e => e.id !== addedEventId)
                    : null;
                if (!restoredMembers && !restoredEvents) return null;
                const next = { ...current, updatedAt: serverTimestamp() };
                if (restoredMembers) next.familyMembers = restoredMembers;
                if (restoredEvents) next.billingEvents = restoredEvents;
                return next;
            }
        }));
    }

    /**
     * Make a member the contact of the household they are in (#528). Membership and
     * the household name are unchanged.
     * @param {*} memberId  the new household contact
     * @returns {Promise<Object>} saveHousehold's result
     */
    changeHouseholdContact(memberId) {
        // The household is read when the operation runs (after any pending household
        // operation), not when it is requested.
        return this._serializeHousehold(() => {
            this._guardReadOnly();
            const { familyMembers } = this._state;
            const currentContactId = findHouseholdContactId(familyMembers, memberId);
            if (currentContactId === null) throw new Error('Member not found.');
            const currentContact = familyMembers.find(m => m.id === currentContactId);
            if ((currentContact.linkedMembers || []).length === 0) {
                throw new Error(currentContact.name + ' is not in a household.');
            }
            return this._saveHouseholdNow({
                contactId: memberId,
                memberIds: getHouseholdMemberIds(currentContact)
            });
        });
    }

    /**
     * @private The source a share rebuild or a new link is built from (share-source.js):
     * the active year's state and its Refund Notices, read in one synchronous step. A
     * mutation replaces the state's arrays and records and never edits them, so later
     * ones do not reach a source already taken.
     */
    _shareRebuildInputs() {
        const { activeYear, familyMembers, bills, payments, creditAdjustments, owedAdjustments, settings } = this._state;
        const userId = this._user ? this._user.uid : null;
        return Object.freeze({
            userId,
            activeYear,
            familyMembers,
            bills,
            payments,
            owedAdjustments: owedAdjustments || [],
            creditAdjustments: creditAdjustments || [],
            settings: settings || {},
            refundNotices: currentNotices(userId, activeYear ? activeYear.id : null)
        });
    }

    /**
     * @private Rebuild the cached share documents for these members' active links,
     * from the given snapshot (see _shareRebuildInputs). Returns the number
     * rewritten, or null when the rebuild failed.
     */
    async _rebuildShareDocs(memberIds, inputs) {
        if (this._e2eMode || !inputs || !inputs.userId || !inputs.activeYear) return 0;
        try {
            return await rebuildMemberShareDocs({
                userId: inputs.userId,
                billingYearId: inputs.activeYear.id,
                memberIds,
                familyMembers: inputs.familyMembers,
                bills: inputs.bills,
                payments: inputs.payments,
                owedAdjustments: inputs.owedAdjustments,
                creditAdjustments: inputs.creditAdjustments,
                activeYear: inputs.activeYear,
                settings: inputs.settings,
                refundNotices: inputs.refundNotices
            });
        } catch (err) {
            console.error('Error rebuilding share documents after a household change:', err);
            return null;
        }
    }

    // ── Bills ──

    /**
     * Add a new bill.
     * @param {{ name: string, amount: number, billingFrequency?: string, website?: string }} data
     * @returns {Object} the new bill
     */
    addBill(data) {
        this._guardReadOnly();
        const { bills } = this._state;

        if (!data.name || !data.name.trim()) throw new Error('Bill name is required.');
        const amount = parseFloat(data.amount);
        if (!amount || amount <= 0) throw new Error('Amount must be greater than zero.');

        const website = (data.website || '').trim();
        if (website && !/^https?:\/\//i.test(website)) {
            throw new Error('Website URL must start with http:// or https://.');
        }

        const bill = {
            id: generateUniqueBillId(bills.map(b => b.id)),
            name: data.name.trim(),
            amount,
            billingFrequency: data.billingFrequency || 'monthly',
            logo: '',
            website,
            members: []
        };

        const events = this._emitEvent('BILL_CREATED', {
            billId: bill.id, billName: bill.name, amount: bill.amount,
            billingFrequency: bill.billingFrequency, website: bill.website
        });

        this._setState({ bills: [...bills, bill], billingEvents: events });
        this.save();
        return bill;
    }

    /**
     * Update fields on an existing bill.
     * @param {number} billId
     * @param {Object} fields
     */
    updateBill(billId, fields) {
        this._guardReadOnly();
        const { bills } = this._state;
        const idx = bills.findIndex(b => b.id === billId);
        if (idx === -1) throw new Error('Bill not found.');

        // Amount validation (mirrors main.js:1387)
        if (fields.amount !== undefined) {
            const amount = parseFloat(fields.amount);
            if (isNaN(amount) || amount <= 0) {
                throw new Error('Amount must be greater than zero.');
            }
            fields = { ...fields, amount };
        }

        // Website validation (mirrors main.js:1456)
        if (fields.website !== undefined) {
            const website = fields.website.trim();
            if (website && !/^https?:\/\//i.test(website)) {
                throw new Error('Website URL must start with http:// or https://.');
            }
            fields = { ...fields, website };
        }

        const prev = bills[idx];
        const updated = [...bills];
        updated[idx] = { ...prev, ...fields };

        // Emit update events for tracked fields
        let events = this._state.billingEvents;
        for (const field of ['name', 'amount', 'billingFrequency', 'website']) {
            if (fields[field] !== undefined && fields[field] !== prev[field]) {
                events = [...events, {
                    id: generateEventId(),
                    timestamp: new Date().toISOString(),
                    actor: { type: 'admin', userId: this._user ? this._user.uid : null },
                    eventType: 'BILL_UPDATED',
                    payload: {
                        billId, billName: updated[idx].name, field,
                        previousValue: prev[field], newValue: fields[field]
                    },
                    note: '', source: 'ui'
                }];
            }
        }

        this._setState({ bills: updated, billingEvents: events });
        this.save();
    }

    /**
     * Remove a bill and void its active Service Credits with it (#765), in one state
     * update and one save. Nothing leaves the ledger: each credit keeps its row with
     * `status: 'voided'`, and the BILL_DELETED event lists the rows it voided.
     * @param {number} billId
     */
    removeBill(billId) {
        this._guardReadOnly();
        const { bills, owedAdjustments } = this._state;
        const bill = bills.find(b => b.id === billId);
        const voided = relevantCredits(owedAdjustments, billId);

        const events = this._emitEvent('BILL_DELETED', {
            billId,
            billName: bill ? bill.name : '',
            amount: bill ? bill.amount : 0,
            billingFrequency: bill ? bill.billingFrequency : 'monthly',
            memberCount: bill ? bill.members.length : 0,
            // null, never undefined: Firestore refuses a document that holds undefined.
            ...(voided.length > 0 && { voidedServiceCredits: voided.map(row => ({
                adjustmentId: row.id ?? null, memberId: row.memberId ?? null, amount: row.amount ?? null
            })) })
        });

        this._setState({
            bills: bills.filter(b => b.id !== billId),
            ...(voided.length > 0 && { owedAdjustments: owedAdjustments.map(row =>
                voided.includes(row) ? { ...row, status: 'voided' } : row) }),
            billingEvents: events
        });
        this.save();
    }

    /**
     * Toggle a member's assignment to a bill.
     * Port of toggleMember() from main.js:1578.
     * @param {number} billId
     * @param {number} memberId
     */
    toggleBillMember(billId, memberId) {
        this._guardReadOnly();
        const { bills, familyMembers } = this._state;
        const idx = bills.findIndex(b => b.id === billId);
        if (idx === -1) throw new Error('Bill not found.');

        const bill = bills[idx];
        const memberObj = familyMembers.find(m => m.id === memberId);
        const isMember = bill.members.includes(memberId);

        const newMembers = isMember
            ? bill.members.filter(id => id !== memberId)
            : [...bill.members, memberId];

        const events = this._emitEvent(
            isMember ? 'MEMBER_REMOVED_FROM_BILL' : 'MEMBER_ADDED_TO_BILL',
            {
                billId, billName: bill.name,
                memberId, memberName: memberObj ? memberObj.name : '',
                newMemberCount: newMembers.length
            }
        );

        const updated = [...bills];
        updated[idx] = { ...bill, members: newMembers };
        this._setState({ bills: updated, billingEvents: events });
        this.save();
    }

    // ── Payments ──

    /**
     * Record a payment for a member.
     * When `distribute` is true and the member has linked household members,
     * the payment is split proportionally across the household based on each
     * member's share of the combined annual total (mirrors main.js:2282).
     * @param {{ memberId: number, amount: number, method?: string, note?: string, distribute?: boolean }} data
     */
    recordPayment(data) {
        this._guardReadOnly();
        const { payments, familyMembers, bills } = this._state;
        const member = familyMembers.find(m => m.id === data.memberId);
        if (!member) throw new Error('Member not found.');

        const amount = Math.max(0, parseFloat(data.amount) || 0);
        if (amount <= 0) throw new Error('Amount must be greater than zero.');

        const now = new Date().toISOString();
        const method = data.method || 'other';
        const note = data.note || '';
        const newPayments = [];
        const newEvents = [];

        function makeEvent(user, eventType, payload) {
            return {
                id: generateEventId(),
                timestamp: new Date().toISOString(),
                actor: { type: 'admin', userId: user ? user.uid : null },
                eventType,
                payload: payload || {},
                note: '',
                source: 'ui'
            };
        }

        // Guard every distribution request: a pending contact change may have cleared
        // this member's links, which would record the payment unsplit.
        if (data.distribute) this._guardHouseholdGraph();
        if (data.distribute && member.linkedMembers && member.linkedMembers.length > 0) {
            const summary = calculateAnnualSummary(familyMembers, bills);
            let combinedTotal = summary[data.memberId] ? summary[data.memberId].total : 0;
            member.linkedMembers.forEach(id => {
                if (summary[id]) combinedTotal += summary[id].total;
            });

            // Parent share
            const parentTotal = summary[data.memberId] ? summary[data.memberId].total : 0;
            const parentShare = combinedTotal > 0
                ? Math.round(amount * parentTotal / combinedTotal * 100) / 100
                : amount;

            const parentEntry = {
                id: generateUniquePaymentId(),
                memberId: data.memberId,
                amount: parentShare,
                receivedAt: now,
                note: note || 'Distributed payment',
                method
            };
            newPayments.push(parentEntry);
            newEvents.push(makeEvent(this._user, 'PAYMENT_RECORDED', {
                paymentId: parentEntry.id,
                memberId: data.memberId,
                memberName: member.name,
                amount: parentShare,
                method,
                distributed: true
            }));

            // Linked member shares
            let distributed = parentShare;
            const linked = member.linkedMembers.slice();
            linked.forEach((linkedId, i) => {
                const linkedTotal = summary[linkedId] ? summary[linkedId].total : 0;
                let childShare;
                if (i === linked.length - 1) {
                    // Last child gets remainder to avoid rounding drift
                    childShare = Math.round((amount - distributed) * 100) / 100;
                } else {
                    childShare = combinedTotal > 0
                        ? Math.round(amount * linkedTotal / combinedTotal * 100) / 100
                        : 0;
                    distributed += childShare;
                }
                if (childShare > 0) {
                    const childMember = familyMembers.find(m => m.id === linkedId);
                    const childEntry = {
                        id: generateUniquePaymentId(),
                        memberId: linkedId,
                        amount: childShare,
                        receivedAt: now,
                        note: note || 'Distributed from ' + member.name,
                        method
                    };
                    newPayments.push(childEntry);
                    newEvents.push(makeEvent(this._user, 'PAYMENT_RECORDED', {
                        paymentId: childEntry.id,
                        memberId: linkedId,
                        memberName: childMember ? childMember.name : '',
                        amount: childShare,
                        method,
                        distributed: true,
                        distributedFrom: data.memberId
                    }));
                }
            });
        } else {
            const entry = {
                id: generateUniquePaymentId(),
                memberId: data.memberId,
                amount,
                receivedAt: now,
                note,
                method
            };
            newPayments.push(entry);
            newEvents.push(makeEvent(this._user, 'PAYMENT_RECORDED', {
                paymentId: entry.id,
                memberId: data.memberId,
                memberName: member.name,
                amount,
                method,
                distributed: false
            }));
        }

        this._setState({
            payments: [...payments, ...newPayments],
            billingEvents: [...(this._state.billingEvents || []), ...newEvents]
        });
        this.save();
        return newPayments.length === 1 ? newPayments[0] : newPayments;
    }

    /**
     * Reverse a payment by creating a reversal entry (mirrors main.js:5374).
     * Does not delete the original — marks it reversed and creates an audit trail entry.
     * @param {string} paymentId — ID of the payment to reverse
     * @returns {{ original: Object, reversal: Object }}
     */
    reversePayment(paymentId) {
        this._guardReadOnly();
        const { payments, familyMembers } = this._state;
        const original = payments.find(p => p.id === paymentId);
        if (!original) throw new Error('Payment not found.');
        if (original.reversed) throw new Error('Payment already reversed.');
        if (original.type === 'reversal') throw new Error('Cannot reverse a reversal entry.');

        const member = familyMembers.find(m => m.id === original.memberId);
        const now = new Date().toISOString();

        const reversalEntry = {
            id: generateUniquePaymentId(),
            memberId: original.memberId,
            amount: -Math.abs(original.amount),
            receivedAt: now,
            note: 'Reversal of payment ' + paymentId,
            method: original.method,
            type: 'reversal',
            reversesPaymentId: paymentId
        };

        const updatedPayments = payments.map(p =>
            p.id === paymentId ? { ...p, reversed: true } : p
        );
        updatedPayments.push(reversalEntry);

        const events = this._emitEvent('PAYMENT_REVERSED', {
            paymentId: reversalEntry.id,
            reversedPaymentId: paymentId,
            memberId: original.memberId,
            memberName: member ? member.name : '',
            amount: original.amount
        });

        this._setState({ payments: updatedPayments, billingEvents: events });
        this.save();
        return { original: { ...original, reversed: true }, reversal: reversalEntry };
    }

    /**
     * Update a payment's editable fields (method, note).
     * Preserves append-only integrity — the original payment is updated in place
     * but a PAYMENT_UPDATED audit event records the before/after values.
     * @param {string} paymentId
     * @param {{ method?: string, note?: string }} fields
     */
    updatePayment(paymentId, fields) {
        this._guardReadOnly();
        const { payments, familyMembers } = this._state;
        const original = payments.find(p => p.id === paymentId);
        if (!original) throw new Error('Payment not found.');
        if (original.reversed) throw new Error('Cannot edit a reversed payment.');
        if (original.type === 'reversal') throw new Error('Cannot edit a reversal entry.');

        // Normalize stored values to match dialog defaults so legacy payments
        // without explicit method/note don't produce bogus diffs on no-op saves.
        const currentMethod = original.method || 'other';
        const currentNote = original.note || '';

        const changes = {};
        if (fields.method !== undefined && fields.method !== currentMethod) {
            changes.previousMethod = currentMethod;
            changes.newMethod = fields.method;
        }
        if (fields.note !== undefined && fields.note !== currentNote) {
            changes.previousNote = currentNote;
            changes.newNote = fields.note;
        }

        if (Object.keys(changes).length === 0) return original;

        const updated = { ...original };
        if (changes.newMethod !== undefined) updated.method = changes.newMethod;
        if (changes.newNote !== undefined) updated.note = changes.newNote;

        const updatedPayments = payments.map(p =>
            p.id === paymentId ? updated : p
        );

        const member = familyMembers.find(m => m.id === original.memberId);
        const events = this._emitEvent('PAYMENT_UPDATED', {
            paymentId,
            memberId: original.memberId,
            memberName: member ? member.name : '',
            amount: original.amount,
            ...changes
        });

        this._setState({ payments: updatedPayments, billingEvents: events });
        this.save();
        return updated;
    }

    // ── Usage Charges (owedAdjustments, #317) ──

    /**
     * Record a per-member Usage Charge — a `+owed` ad-hoc debit (e.g. a roaming
     * overage). Appends to owedAdjustments[] defaulting to status `deferred`:
     * recorded and visible to the member, but NOT yet billed, so it does NOT
     * affect current-year settlement (it is not added to owed). The financial
     * source of truth lives on the adjustment record.
     *
     * Append-only: a charge is voided via a later status change, NEVER deleted
     * (mirrors the payments-ledger immutability discipline). Emits a
     * USAGE_CHARGE_RECORDED billing event following the PAYMENT_RECORDED pattern.
     *
     * This is a NEW mutation; it deliberately does not touch recordPayment /
     * reversePayment or the payments[] ledger.
     *
     * @param {{ memberId: *, amount: number, description: string, incurredDate?: string }} data
     * @returns {Object} the new owedAdjustments[] record
     */
    recordUsageCharge(data) {
        this._guardReadOnly();
        const { owedAdjustments, familyMembers } = this._state;

        const member = familyMembers.find(m => m.id === data.memberId);
        if (!member) throw new Error('Member not found.');

        const parsedAmount = Number.parseFloat(data.amount);
        const cents = Number.isFinite(parsedAmount)
            ? Math.round((parsedAmount + Number.EPSILON) * 100)
            : 0;
        if (cents <= 0) throw new Error('Amount must be greater than zero.');
        const amount = cents / 100;

        const description = (data.description || '').trim();
        if (!description) throw new Error('A description is required.');

        const charge = {
            id: generateUniqueAdjustmentId(),
            memberId: data.memberId,
            kind: 'usage_charge',
            amount,
            description,
            incurredDate: data.incurredDate || localDateString(),
            status: 'deferred',
            createdAt: new Date().toISOString()
        };

        const events = this._emitEvent('USAGE_CHARGE_RECORDED', {
            adjustmentId: charge.id,
            memberId: charge.memberId,
            memberName: member.name,
            amount: charge.amount,
            description: charge.description,
            incurredDate: charge.incurredDate,
            status: charge.status
        });

        this._setState({
            owedAdjustments: [...(owedAdjustments || []), charge],
            billingEvents: events
        });
        this.save();
        return charge;
    }

    // ── Service Credits (owedAdjustments, #321) ──

    /**
     * Record a Service Credit — a `−owed`, bill-level reduction for a service that
     * was canceled, reduced, discounted, or had an issue (#321, ADR 0005). It is
     * the negative mirror of a Usage Charge: appended to owedAdjustments[] with
     * `kind: 'service_credit'` and `status: 'active'`, the financial source of truth
     * on the record. It does NOT edit the bill (Option B): the bill's `amount` and
     * history are untouched, so the bill's record stays honest.
     *
     * Bill-level by default: the amount is split among the bill's current members
     * (last member absorbs the rounding remainder so the per-member records sum
     * exactly to the gross amount, mirroring distributed payments). Pass a
     * `memberId` for the per-member variant (a one-person issue); that member must
     * be assigned to the bill.
     *
     * The reduction LOWERS the affected members' owed (getHouseholdFinancials, #321).
     * When a member has already paid, the surplus surfaces as a household Credit on
     * the EXISTING refund/carry pipeline (#316) — no new disposition path.
     *
     * Append-only: a credit is voided via a later status change, NEVER deleted
     * (mirrors recordUsageCharge / the payments-ledger discipline). Emits a
     * SERVICE_CREDIT_RECORDED billing event. Zero split shares create no records;
     * the event retains every target share, including zeros. Does not touch
     * recordPayment / reversePayment, the payments[] ledger, or the bill.
     *
     * @param {{ billId: *, amount: number, reason: string, memberId?: *, incurredDate?: string }} data
     * @returns {Array<Object>} the new owedAdjustments[] records (one per positive-share target)
     */
    recordServiceCredit(data) {
        this._guardReadOnly();
        const { owedAdjustments, bills } = this._state;

        const bill = bills.find(b => b.id === data.billId);
        if (!bill) throw new Error('Bill not found.');

        const billMembers = bill.members || [];
        if (billMembers.length === 0) {
            throw new Error('This bill has no members to credit.');
        }

        const parsedAmount = Number.parseFloat(data.amount);
        const totalCents = Number.isFinite(parsedAmount)
            ? Math.round((parsedAmount + Number.EPSILON) * 100)
            : 0;
        if (totalCents <= 0) throw new Error('Amount must be greater than zero.');

        const reason = (data.reason || '').trim();
        if (!reason) throw new Error('A reason is required.');

        // Determine the target members and each one's share in cents.
        let targetIds;
        if (data.memberId !== undefined && data.memberId !== null) {
            // Per-member variant: the whole amount lands on one member, who must be on the bill.
            if (!billMembers.includes(data.memberId)) {
                throw new Error('That member is not on this bill.');
            }
            targetIds = [data.memberId];
        } else {
            // Bill-level: split evenly across the bill's members.
            targetIds = billMembers.slice();
        }

        const incurredDate = data.incurredDate || localDateString();
        const createdAt = new Date().toISOString();

        const shares = splitCents(totalCents, targetIds);
        const records = [];
        shares.forEach(({ memberId, cents: shareCents }) => {
            if (shareCents === 0) return;
            records.push({
                id: generateUniqueAdjustmentId(),
                memberId,
                billId: bill.id,
                kind: 'service_credit',
                amount: shareCents / 100,
                reason,
                incurredDate,
                status: 'active',
                createdAt
            });
        });

        const events = this._emitEvent('SERVICE_CREDIT_RECORDED', {
            billId: bill.id,
            billName: bill.name,
            amount: totalCents / 100,
            reason,
            incurredDate,
            memberId: data.memberId !== undefined && data.memberId !== null ? data.memberId : null,
            memberCount: targetIds.length,
            shares: shares.map(({ memberId, cents }) => ({ memberId, amount: cents / 100 }))
        });

        this._setState({
            owedAdjustments: [...(owedAdjustments || []), ...records],
            billingEvents: events
        });
        this.save();
        return records;
    }

    // ── Off-cycle billing: Charge Notice (owedAdjustments, #320) ──

    /**
     * Off-cycle-bill a member's deferred Usage Charges via a Charge Notice (#320).
     * Flips the selected `owedAdjustments[]` records from `deferred` to `billed`
     * (append-only: status change, NEVER deleted — mirrors the payments-ledger
     * immutability discipline) and stamps each with the new `chargeNoticeId` and a
     * `billedAt` timestamp. A billed charge is present-tense money: it raises the
     * household's owed (via getBilledUsageChargeTotalForMember in calculations.js),
     * so unpaid → Outstanding → blocks close (ADR 0006). Settlement is through the
     * existing payments ledger; this mutation does NOT touch recordPayment /
     * reversePayment / recordUsageCharge or the payments[] array.
     *
     * Selection defaults to ALL of the member's deferred charges; an optional
     * incurred-date range (the "this month" preset) or an explicit chargeIds list
     * narrows it. The outbound Charge Notice document + member email are created by
     * ChargeNoticeService.issueChargeNotice using this mutation's result.
     *
     * HIGH-RISK: settlement/owed boundary. Emits a CHARGES_BILLED billing event
     * (mirroring USAGE_CHARGE_RECORDED / REFUND_ISSUED).
     *
     * @param {{ memberId: *, range?: { from?: string, to?: string }, chargeIds?: Array }} data
     * @returns {{ chargeNoticeId: string, memberId: *, amount: number, chargeIds: Array, charges: Array }}
     */
    billDeferredCharges(data) {
        this._guardReadOnly();
        // Selects charges at the household grain from the contact's links (#528).
        this._guardHouseholdGraph();
        const { owedAdjustments, familyMembers } = this._state;

        const member = familyMembers.find(m => m.id === data.memberId);
        if (!member) throw new Error('Member not found.');

        // Select the deferred charges to bill at the household grain (ADR 0001):
        // the primary plus their linked members. Default: all of the household's.
        const householdIds = [member.id, ...(member.linkedMembers || [])];
        let selected = selectBillableCharges(owedAdjustments, householdIds, data.range || {});
        if (Array.isArray(data.chargeIds)) {
            const wanted = new Set(data.chargeIds);
            selected = selected.filter(c => wanted.has(c.id));
        }
        if (selected.length === 0) {
            throw new Error('No deferred charges to bill for this member in the selected period.');
        }

        requireFinancialAvailability(getHouseholdFinancials(member, this._state));
        const preview = summarizeChargePreview(selected);
        requireFinancialAvailability(preview);
        if (!preview.issuable) throw new Error('A Charge Notice must total at least one cent.');

        const chargeNoticeId = generateChargeNoticeId();
        const billedAt = new Date().toISOString();
        const billedIds = new Set(selected.map(c => c.id));
        const amount = preview.total;

        // Append-only flip: replace each selected record with a billed copy; all
        // other records pass through untouched.
        const updatedAdjustments = (owedAdjustments || []).map(a =>
            billedIds.has(a.id)
                ? { ...a, status: 'billed', chargeNoticeId, billedAt }
                : a
        );

        // B may overflow only after the selected deferred rows enter it. Validate
        // the actual finalized status/id candidate before any event/state/save effect.
        requireFinancialAvailability(getHouseholdFinancials(member, { ...this._state, owedAdjustments: updatedAdjustments }));

        const events = this._emitEvent('CHARGES_BILLED', {
            chargeNoticeId,
            memberId: member.id,
            memberName: member.name,
            amount,
            chargeIds: Array.from(billedIds),
            count: selected.length
        });

        this._setState({ owedAdjustments: updatedAdjustments, billingEvents: events });
        this.save();

        return {
            chargeNoticeId,
            memberId: member.id,
            amount,
            chargeIds: selected.map(c => c.id),
            charges: selected
        };
    }

    // ── Credit dispositions (#318) ──

    /**
     * Issue a Refund for a household that carries a Credit. Recording the refund
     * (Model B, ADR 0003) clears the credit immediately — no member confirmation
     * required — by appending to creditAdjustments[] (append-only; void via status,
     * never deleted). The refund lives OUTSIDE the payments ledger and reduces the
     * household's Net Contribution so it reads Settled. The amount is capped at the
     * household's current credit. HIGH-RISK: settlement/ledger boundary.
     * @param {{ memberId: number, amount: number, method?: string, reason: string }} data
     * @returns {Object} the recorded creditAdjustment
     */
    issueRefund(data) {
        this._guardReadOnly();
        this._guardHouseholdGraph();
        const { familyMembers, bills, payments, creditAdjustments, owedAdjustments } = this._state;
        const member = familyMembers.find(m => m.id === data.memberId);
        if (!member) throw new Error('Member not found.');
        // A Refund is a household disposition (ADR 0001) — issued to the primary member.
        if (isLinkedToAnyone(familyMembers, member.id)) {
            throw new Error('Refunds are issued to the household contact.');
        }

        const amount = Math.round((parseFloat(data.amount) || 0) * 100) / 100;
        if (amount <= 0) throw new Error('Refund amount must be greater than zero.');

        const reason = (data.reason || '').trim();
        if (!reason) throw new Error('A reason is required.');

        // Cap at the household's current credit (Net Contribution − owed). The reopen
        // set is null (5th arg): the cap must NOT re-open a not_received refund (#319),
        // because doing so would inflate the credit and permit a double-refund. owedAdjustments
        // is passed as the 6th arg so a credit produced by a Service Credit (#321, reduced
        // owed) is still refundable through this same pipeline — no separate disposition path.
        // Read raw source under the service's null reopening context. Validate the
        // entire candidate R component with the actual new id before any append.
        const source = { familyMembers, bills, payments, creditAdjustments, owedAdjustments };
        const before = requireFinancialAvailability(getHouseholdFinancials(member, source));
        if (before.cents.credit <= 0) throw new Error('This household has no credit to refund.');
        const entry = {
            id: generateCreditAdjustmentId(),
            memberId: member.id,
            type: 'refund',
            amount,
            method: data.method || 'other',
            reason,
            status: 'recorded',
            createdAt: new Date().toISOString()
        };
        const candidate = requireFinancialAvailability(getHouseholdFinancials(member,
            { ...source, creditAdjustments: [...(creditAdjustments || []), entry] }));
        if (candidate.cents.balance > 0) {
            throw new Error('Refund cannot exceed the household credit of ' + before.credit.toFixed(2) + '.');
        }
        const event = {
            id: generateEventId(),
            timestamp: new Date().toISOString(),
            actor: { type: 'admin', userId: this._user ? this._user.uid : null },
            eventType: 'REFUND_ISSUED',
            payload: {
                adjustmentId: entry.id,
                memberId: member.id,
                memberName: member.name,
                amount,
                method: entry.method
            },
            note: '',
            source: 'ui'
        };

        this._setState({
            creditAdjustments: [...(creditAdjustments || []), entry],
            billingEvents: [...(this._state.billingEvents || []), event]
        });
        this.save();
        return entry;
    }

    // ── Settings ──

    /**
     * Update billing year settings (email template, payment methods, payment links).
     * @param {Object} fields — partial settings update
     */
    updateSettings(fields) {
        this._guardReadOnly();
        const { settings } = this._state;
        this._setState({ settings: { ...(settings || {}), ...fields } });
        this.save();
    }
}
