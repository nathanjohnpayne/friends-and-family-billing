// Share admission (#675, #676) against the Firestore emulator: the exported resolveShareToken
// handler, through the real Admin SDK transaction. Every answer also passes the page's own
// check. It lives beside the rules suite because both need the emulator; run it with
// npm run test:rules.
//
// A certificate that is not rewritten means that the visit did not project: the same
// write publishes the money and its certificate. `admit` reports that as `projected`.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, increment, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { buildPublicMoneyPayload } from '../../src/lib/household-money.js';
import { admitPublicShare } from '../../src/lib/public-money-protocol.js';
import vectors from '../public-money-vectors.cjs';

const functionsRequire = createRequire(new URL('../../functions/index.js', import.meta.url));
const { resolveShareToken } = functionsRequire('./index.js');
const { getFirestore, Timestamp, Transaction } = functionsRequire('firebase-admin/firestore');

const db = getFirestore();
const TOKEN = 'ab'.repeat(32);
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const TOKEN_PATH = `shareTokens/${HASH}`;
const CACHE_PATH = `publicShares/${HASH}`;
const CERTIFICATE_PATH = `shareCacheAdmissions/${HASH}`;
const YEAR_PATH = 'users/owner/billingYears/2026';
const MINUTE = 60 * 1000;
const NO_REFUNDS = ['summary:read', 'paymentMethods:read', 'usageCharges:read', 'payments:read', 'disputes:read'];
const MONEY_KEYS = ['summary', 'linkedMembers', 'paymentSummary', 'serviceCredits', 'carriedItems', 'pendingCharges', 'paymentHistory', 'paymentMethods'];

const pay = (id, amount, extra = {}) => ({ id, memberId: 1, amount, method: 'venmo', receivedAt: '2026-02-01T00:00:00.000Z', ...extra });
const refund = (id, amount, extra = {}) => ({ id, memberId: 1, amount, type: 'refund', status: 'recorded', ...extra });
const seedRow = (id, amount, extra = {}) => ({ id, memberId: 1, amount, kind: 'carry_opening', status: 'carried_in', ...extra });
const notReceived = (creditAdjustmentId, extra = {}) => ({ kind: 'refund_notice', memberId: 1, creditAdjustmentId, amount: 20, method: 'venmo',
    reason: 'Overpaid', confirmation: 'not_received', resolution: null, ...extra });
/** G = $100 and P = $100, with one linked member. */
const year = (overrides = {}) => ({
    label: '2026', status: 'open', rev: 1,
    familyMembers: [{ id: 1, name: 'Ada', email: 'ada@example.com', linkedMembers: [2] }, { id: 2, name: 'Kenji', linkedMembers: [] }, { id: 3, name: 'Other', linkedMembers: [] }],
    bills: [{ id: 'bill', name: 'Internet', amount: 100, billingFrequency: 'annual', members: [1] }],
    payments: [pay('p', 100)], creditAdjustments: [], owedAdjustments: [],
    settings: { paymentMethods: [{ id: 'm1', type: 'venmo', label: 'Venmo', handle: '@ada', enabled: true, qrCode: 'data:image/png;base64,AAAA' }] },
    ...overrides,
});
const HOLDS = {
    'a nonconforming bill amount': { bills: [{ id: 'bill', name: 'Internet', amount: '100', billingFrequency: 'annual', members: [1] }] },
    'an infeasible allocation': { owedAdjustments: ['A', 'B'].map(id => seedRow(id, 0.006, { items: [{ sourceId: id + '1', kind: 'charge', amount: 0.01 }] })) },
    'an unmatched reversal': { payments: [pay('p', 100), pay('undo', -5, { type: 'reversal', reversesPaymentId: 'gone' })] },
    'foreign provenance': { owedAdjustments: [seedRow('o', 5, { items: [{ sourceId: 'x', kind: 'charge', amount: 5, memberId: 3 }] })] },
    'an overflow': { bills: [{ id: 'bill', name: 'Internet', amount: 1e15, billingFrequency: 'annual', members: [1] }] },
};

let testEnv;
const guest = () => testEnv.unauthenticatedContext().firestore();
const read = async path => (await db.doc(path).get()).data();
const editYear = fields => db.doc(YEAR_PATH).update(fields);
const addRequest = (id, data) => db.doc(`${YEAR_PATH}/disputes/${id}`).set(data);

async function seedLink({ scopes = NO_REFUNDS, token = {}, source = {} } = {}) {
    await db.doc(TOKEN_PATH).set({ ownerId: 'owner', memberId: 1, memberName: 'Ada', billingYearId: '2026', scopes, revoked: false, expiresAt: null, accessCount: 7, ...token });
    await db.doc(YEAR_PATH).set(year(source));
}

/** Every document with its data and last write, except the named ones. */
async function snapshotDatabase(...except) {
    const found = {};
    const walk = async parent => {
        for (const collection of await parent.listCollections()) {
            for (const ref of await collection.listDocuments()) {
                const snap = await ref.get();
                if (snap.exists && !except.includes(ref.path)) found[ref.path] = snap.updateTime.valueOf();
                await walk(ref);
            }
        }
    };
    await walk(db);
    return found;
}

/** One request to the endpoint, as a browser receives it. */
async function post(body = {}) {
    const response = {};
    await resolveShareToken({ method: 'POST', headers: {}, body: { token: TOKEN, ...body } }, {
        set() {}, status(code) { response.status = code; return this; }, json(data) { response.body = JSON.parse(JSON.stringify(data)); return this; } });
    return response;
}
async function visitLink(body) {
    const { status, body: answer } = await post(body);
    if (status !== 200) return { ok: false, status, ...answer };
    expect(admitPublicShare(answer).state).toBe(answer.financialState); // the page accepts it
    return { ok: true, payload: answer };
}

/** One committed visit: what it returned, and whether it published a new certificate. */
async function admit(options) {
    const before = (await db.doc(CERTIFICATE_PATH).get()).updateTime?.valueOf();
    const result = await visitLink(options);
    const after = await db.doc(CERTIFICATE_PATH).get();
    return { ...result, projected: after.updateTime?.valueOf() !== before, certificate: after.data() };
}
const totalPaid = visit => visit.payload.paymentSummary.totalPaid;
const balance = visit => visit.payload.paymentSummary.balanceRemaining;
const ageCertificate = ms => db.doc(CERTIFICATE_PATH).update({ projectedAt: Timestamp.fromMillis(Date.now() - ms) });

/** What the owner's app stores (#676), written by the web SDK under the rules. */
async function clientRewrite(change = envelope => envelope) {
    const source = await read(YEAR_PATH);
    const token = await read(TOKEN_PATH);
    const payload = buildPublicMoneyPayload(source, { memberId: 1, ownerId: 'owner', year: { ...source, id: '2026' }, scopes: token.scopes, refundNotices: [],
        paymentMethods: source.settings.paymentMethods });
    const { accessCount } = (await read(CACHE_PATH)) || {};
    await assertSucceeds(setDoc(doc(testEnv.authenticatedContext('owner').firestore(), CACHE_PATH), change({ ...payload, accessCount: accessCount ?? 0,
        expiresAt: token.expiresAt ? token.expiresAt.toDate() : null, revoked: false, updatedAt: serverTimestamp() })));
}

/** Run `hook` once, after the first attempt has read everything and before it writes. */
function duringAdmission(hook) {
    const original = Transaction.prototype.get;
    let reads = 0;
    vi.spyOn(Transaction.prototype, 'get').mockImplementation(async function (...args) {
        const result = await original.apply(this, args);
        if (args[0].path === CERTIFICATE_PATH) {
            reads += 1;
            if (reads === 1) await hook();
        }
        return result;
    });
    return { attempts: () => reads };
}

/**
 * A competing transaction that holds a lock on the cached document, so that its write and
 * the admission cannot both wait: Firestore aborts one of them. `commit` is called while the
 * admission waits to commit, which makes the admission the one that retries.
 */
async function competingWrite(write) {
    let release;
    const released = new Promise(resolve => { release = resolve; });
    let ready;
    const locked = new Promise(resolve => { ready = resolve; });
    const done = db.runTransaction(async tx => {
        await Transaction.prototype.get.call(tx, db.doc(CACHE_PATH));
        ready();
        await released;
        write(tx);
    });
    await locked;
    return { done, commit: () => { setTimeout(release, 300); } };
}

beforeAll(async () => {
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    testEnv = await initializeTestEnvironment({ projectId: 'demo-ffb-rules', firestore: { host, port: Number(port),
        rules: readFileSync(fileURLToPath(new URL('../../firestore.rules', import.meta.url)), 'utf8') } });
});
afterAll(async () => { await testEnv?.cleanup(); });
beforeEach(async () => { await testEnv.clearFirestore(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('one admission', () => {
    it('reads the token, year, requests, cache and certificate, and writes only the last two', async () => {
        await seedLink();
        const before = await snapshotDatabase();
        const calls = [];
        for (const method of ['get', 'getAll', 'set', 'update', 'create', 'delete']) {
            const original = Transaction.prototype[method];
            vi.spyOn(Transaction.prototype, method).mockImplementation(function (...args) {
                calls.push(method + ' ' + args[0].path);
                return original.apply(this, args);
            });
        }
        expect((await visitLink()).ok).toBe(true);
        const reads = [TOKEN_PATH, YEAR_PATH, YEAR_PATH + '/disputes', CACHE_PATH, CERTIFICATE_PATH].map(path => 'get ' + path);
        expect(calls).toEqual([...reads, 'set ' + CACHE_PATH, 'set ' + CERTIFICATE_PATH]);
        calls.length = 0;
        expect((await visitLink()).ok).toBe(true);
        expect(calls).toEqual([...reads, 'update ' + CACHE_PATH]);
        expect(await snapshotDatabase(CACHE_PATH, CERTIFICATE_PATH)).toEqual(before);
    });

    it('keeps the certificate out of the response, the public document and every log', async () => {
        const logs = ['log', 'info', 'warn', 'error', 'debug'].map(level => vi.spyOn(console, level).mockImplementation(() => {}));
        await seedLink();
        const visits = [await admit(), await admit()];
        const { certificate } = visits[1];
        expect(Object.keys(certificate).sort()).toEqual(['billingYearId', 'memberId', 'ownerId', 'payloadDigest', 'projectedAt', 'protocol', 'sourceDigest']);
        const cached = await read(CACHE_PATH);
        for (const shown of [visits[0].payload, visits[1].payload, cached]) {
            const text = JSON.stringify(shown);
            for (const secret of [certificate.protocol, certificate.sourceDigest, certificate.payloadDigest, 'projectedAt', 'ada@example.com']) expect(text).not.toContain(secret);
        }
        expect(visits[1].payload).toEqual(visits[0].payload);
        for (const key of ['accessCount', 'lastAccessedAt', 'updatedAt', 'expiresAt', 'revoked']) expect(visits[1].payload).not.toHaveProperty(key);
        logs.forEach(log => expect(log).not.toHaveBeenCalled());
    });

    it('refuses a missing, revoked or expired link whatever its certificate says, and writes nothing', async () => {
        await seedLink();
        expect(await admit()).toMatchObject({ ok: true, projected: true });
        for (const [change, refusal] of [
            [() => db.doc(TOKEN_PATH).update({ revoked: true }), { status: 403, error: 'This link has been revoked by the account owner.', canRequestLink: true }],
            [() => db.doc(TOKEN_PATH).update({ revoked: false, expiresAt: Timestamp.fromMillis(Date.now() - 1000) }), { status: 403, error: 'This link has expired.', canRequestLink: true }],
            [() => db.doc(TOKEN_PATH).delete(), { status: 404, error: 'This link is invalid or has been removed.' }],
        ]) {
            await change();
            const before = await snapshotDatabase();
            for (const fresh of [false, true]) expect(await visitLink({ fresh })).toEqual({ ok: false, ...refusal });
            expect(await snapshotDatabase()).toEqual(before);
        }
    });

    it('refuses a link whose year or member is gone', async () => {
        await seedLink();
        await editYear({ familyMembers: [{ id: 2, name: 'Kenji', linkedMembers: [] }] });
        expect(await visitLink()).toEqual({ ok: false, status: 404, error: 'Member not found in billing data.' });
        await db.doc(YEAR_PATH).delete();
        expect(await visitLink()).toEqual({ ok: false, status: 404, error: 'Billing data not found.' });
        expect(await read(CACHE_PATH)).toBeUndefined();
    });
});

describe('client content admission (corrected condition 6)', () => {
    beforeEach(async () => {
        await seedLink({ token: { expiresAt: Timestamp.fromMillis(Date.now() + 90 * 24 * 60 * MINUTE) } });
        const first = await admit();
        expect([first.projected, totalPaid(first)]).toEqual([true, 100]);
        await ageCertificate(20 * MINUTE);
    });

    it('1: an identical rewrite is reused with its age, until the source changes', async () => {
        const { projectedAt } = await read(CERTIFICATE_PATH);
        await clientRewrite();
        const reused = await admit();
        expect([reused.projected, totalPaid(reused)]).toEqual([false, 100]);
        expect(reused.certificate.projectedAt).toEqual(projectedAt);

        await editYear({ payments: [pay('p', 200)] });
        const fresh = await admit();
        expect([fresh.projected, totalPaid(fresh), balance(fresh)]).toEqual([true, 200, -100]);
        expect(fresh.certificate.projectedAt.toMillis()).toBeGreaterThan(projectedAt.toMillis());
    });

    it('2: a client rebuild from a changed source is projected and certified by the server', async () => {
        await editYear({ payments: [pay('p', 200)] });
        await clientRewrite();
        const visit = await admit();
        expect([visit.projected, totalPaid(visit), balance(visit)]).toEqual([true, 200, -100]);
    });

    it('3: a stale client amount is never served', async () => {
        const stale = envelope => ({ ...envelope, paymentSummary: { ...envelope.paymentSummary, totalPaid: 50 } });
        await clientRewrite(stale); // the source is unchanged, so only the payload digest can catch it
        expect(totalPaid(await admit())).toBe(100);
        await editYear({ payments: [pay('p', 200)] });
        await clientRewrite(stale);
        const visit = await admit();
        expect([visit.projected, totalPaid(visit)]).toEqual([true, 200]);
        expect((await read(CACHE_PATH)).paymentSummary.totalPaid).toBe(200);
    });

    it('4: a missing or changed money version forces a projection that publishes version 1', async () => {
        for (const change of [({ moneyProjectionVersion: _omitted, ...rest }) => rest, envelope => ({ ...envelope, moneyProjectionVersion: 2 })]) {
            await clientRewrite(change);
            expect((await admit()).projected).toBe(true);
            expect((await read(CACHE_PATH)).moneyProjectionVersion).toBe(1);
        }
    });

    it('5: payment-method and metric changes neither project nor reset the age, and current methods are served', async () => {
        const { projectedAt } = await read(CERTIFICATE_PATH);
        await editYear({ 'settings.paymentMethods': [{ id: 'm2', type: 'zelle', label: 'Zelle', email: 'pay@example.com', enabled: true }, { id: 'm3', label: 'Off', enabled: false }] });
        await assertSucceeds(updateDoc(doc(guest(), CACHE_PATH), { accessCount: increment(1), lastAccessedAt: serverTimestamp() }));
        const visit = await admit();
        expect(visit.projected).toBe(false);
        expect(visit.certificate.projectedAt).toEqual(projectedAt);
        expect(visit.payload.paymentMethods.map(method => method.label)).toEqual(['Zelle']);
        const cached = await read(CACHE_PATH);
        expect(cached.paymentMethods).toEqual(visit.payload.paymentMethods);
        expect(cached.accessCount).toBe(3);
    });
});

describe('current integrity (owner comment 6771296181)', () => {
    for (const [name, change] of Object.entries(HOLDS)) {
        it(`1, 2 and 7: ${name} withholds money at the next visit, and its correction restores it without Try again`, async () => {
            await seedLink();
            await addRequest('d1', { memberId: 1, billId: 'bill', billName: 'Internet', message: 'Why?', status: 'open' });
            expect(totalPaid(await admit())).toBe(100);
            await editYear(change);
            // A cached copy that still offers money and payment controls changes nothing.
            await db.doc(CACHE_PATH).update({ paymentMethods: [{ id: 'm1', label: 'Venmo', hasQrCode: true }] });
            for (const fresh of [false, false, true]) {
                const held = await admit({ fresh });
                expect([held.projected, held.payload.financialState]).toEqual([true, 'unavailable']);
                const cached = await read(CACHE_PATH);
                for (const key of MONEY_KEYS) {
                    expect(held.payload).not.toHaveProperty(key);
                    expect(cached).not.toHaveProperty(key);
                }
                expect(held.payload.disputes).toMatchObject([{ id: 'd1', message: 'Why?' }]);
            }
            await db.doc(YEAR_PATH).set(year());
            const restored = await admit();
            expect([restored.projected, restored.payload.financialState, totalPaid(restored)]).toEqual([true, 'available', 100]);
        });
    }

    it('3: an ordinary edit is served at the next visit, and that result is then reused', async () => {
        await seedLink();
        await admit();
        await editYear({ payments: [pay('p', 200)] });
        const fresh = await admit();
        expect([fresh.projected, totalPaid(fresh)]).toEqual([true, 200]);
        const reused = await admit();
        expect([reused.projected, totalPaid(reused)]).toEqual([false, 200]);
    });

    it('4 and 5: edits outside the money source never project', async () => {
        await seedLink();
        await addRequest('n1', { ...notReceived('other'), confirmation: 'confirmed_by_member' });
        await admit();
        await ageCertificate(30 * MINUTE);
        const { projectedAt } = await read(CERTIFICATE_PATH);
        for (const edit of [
            () => clientRewrite(),
            () => editYear({ rev: 2, updatedAt: Timestamp.now(), billingEvents: [{ id: 'e' }], 'settings.emailMessage': 'Hi' }),
            () => db.doc(TOKEN_PATH).update({ lastLinkRequestedAt: Timestamp.now(), accessCount: 40 }),
            () => addRequest('n1', { ...notReceived('other'), confirmation: 'confirmed_by_member', method: 'cash', reason: 'Changed' }),
        ]) {
            await edit();
            const visit = await admit();
            expect(visit.projected).toBe(false);
            expect(visit.certificate.projectedAt).toEqual(projectedAt);
        }
    });

    it('6: an owner write during an admission waits for it, and the next visit shows it', async () => {
        await seedLink();
        await admit();
        let written;
        let finished = false;
        const { attempts } = duringAdmission(async () => {
            written = editYear({ payments: [pay('p', 200)], bills: [{ id: 'bill', name: 'Internet', amount: 300, billingFrequency: 'annual', members: [1] }] }).then(() => { finished = true; });
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(finished).toBe(false); // the year is locked until the admission commits
        });
        const during = await admit();
        await written;
        expect([attempts(), totalPaid(during), during.payload.paymentSummary.totalOwed]).toEqual([1, 100, 100]);
        vi.restoreAllMocks();
        const after = await admit();
        expect([after.projected, totalPaid(after), after.payload.paymentSummary.totalOwed]).toEqual([true, 200, 300]);
    });

    it('6: an owner write that commits first makes the admission retry on the whole new year', async () => {
        await seedLink();
        await admit();
        const competing = await competingWrite(tx => tx.update(db.doc(YEAR_PATH), { payments: [pay('p', 200)], bills: [{ id: 'bill', name: 'Internet', amount: 300, billingFrequency: 'annual', members: [1] }] }));
        const { attempts } = duringAdmission(competing.commit);
        const visit = await admit();
        await competing.done;
        expect([attempts(), visit.ok, visit.projected, totalPaid(visit), visit.payload.paymentSummary.totalOwed]).toEqual([2, true, true, 200, 300]);
        expect((await read(CACHE_PATH)).accessCount).toBe(2); // the callback ran twice, the visit counts once
    });
});

describe('refund reports', () => {
    const reported = { bills: [{ id: 'bill', name: 'Internet', amount: 100, billingFrequency: 'annual', members: [1] }], payments: [pay('p', 120)], creditAdjustments: [refund('r1', 20)] };

    it('reopens money at the next visit for a report, a resolution, a cancellation and a close, inside the hour', async () => {
        await seedLink({ source: reported });
        expect(balance(await admit())).toBe(0);
        for (const [change, expected] of [
            [() => addRequest('n1', notReceived('r1')), -20],
            [() => addRequest('n1', notReceived('r1', { resolution: { type: 'dismissed' } })), 0],
            [() => editYear({ creditAdjustments: [refund('r1', 20, { status: 'cancelled' })] }), -20],
            [() => editYear({ creditAdjustments: [refund('r1', 20)] }), 0],
            [() => addRequest('n1', notReceived('r1')), -20],
            [() => editYear({ status: 'closed' }), 0],
        ]) {
            await change();
            const visit = await admit();
            expect([visit.projected, balance(visit)]).toEqual([true, expected]);
            expect((await admit()).projected).toBe(false);
        }
    });

    it('covers a linked member, a mixed id type and a household past the 30-value query limit, and shows none of them', async () => {
        const linked = [2, '2', ...Array.from({ length: 33 }, (_, index) => 100 + index)];
        await seedLink({ source: { ...reported, familyMembers: [{ id: 1, name: 'Ada', linkedMembers: linked }, ...linked.map(id => ({ id, name: 'Member ' + typeof id + id, linkedMembers: [] }))],
            creditAdjustments: ['2', 132].map((memberId, index) => refund('r' + index, 10, { memberId })) } });
        expect(balance(await admit())).toBe(0);
        await addRequest('n0', notReceived('r0', { memberId: '2' }));
        expect(balance(await admit())).toBe(-10);
        await addRequest('n1', notReceived('r1', { memberId: 132 }));
        const visit = await admit();
        expect(balance(visit)).toBe(-20);
        expect(visit.payload.disputes).toEqual([]);
        expect(visit.payload).not.toHaveProperty('refundNotices');
    });

    it('always projects a link that shows refunds, shows its own notices only, and stores none', async () => {
        await seedLink({ scopes: [...NO_REFUNDS, 'refunds:read'], source: reported });
        await addRequest('n1', notReceived('r1'));
        await addRequest('n2', notReceived('elsewhere', { memberId: 2 }));
        for (let visits = 0; visits < 2; visits++) {
            const visit = await admit();
            expect([visit.projected, balance(visit)]).toEqual([true, -20]);
            expect(visit.payload.refundNotices).toMatchObject([{ id: 'n1', amount: 20, confirmation: 'not_received' }]);
            expect(await read(CACHE_PATH)).not.toHaveProperty('refundNotices');
        }
    });

    it('makes a report inserted during an admission wait, and serves it at the next visit', async () => {
        await seedLink({ source: reported });
        await admit();
        let inserted;
        let finished = false;
        const { attempts } = duringAdmission(async () => {
            inserted = addRequest('n1', notReceived('r1')).then(() => { finished = true; });
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(finished).toBe(false); // the query's range is locked, so the new document waits
        });
        expect(balance(await admit())).toBe(0);
        await inserted;
        expect(attempts()).toBe(1);
        vi.restoreAllMocks();
        expect(balance(await admit())).toBe(-20);
    });

    it('retries when a matching report commits during the admission, and serves it', async () => {
        await seedLink({ source: reported });
        await admit();
        const competing = await competingWrite(tx => tx.set(db.doc(`${YEAR_PATH}/disputes/n1`), notReceived('r1')));
        const { attempts } = duringAdmission(competing.commit);
        const visit = await admit();
        await competing.done;
        expect([attempts(), visit.projected, balance(visit)]).toEqual([2, true, -20]);
        expect((await read(CACHE_PATH)).accessCount).toBe(2);
    });
});

describe('Review Requests', () => {
    it('shows a reply on a reused page without projecting, and never stores a request', async () => {
        await seedLink();
        const request = { memberId: 1, billId: 'bill', billName: 'Internet', message: 'Why?', status: 'open' };
        await addRequest('d1', request);
        await addRequest('d2', { ...request, memberId: 2, message: 'Private to Kenji' });
        await addRequest('c1', { kind: 'charge_notice', memberId: 1 });
        expect((await admit()).payload.disputes).toMatchObject([{ id: 'd1', status: 'open', resolutionNote: null }]);
        await ageCertificate(5 * MINUTE);
        await addRequest('d1', { ...request, status: 'resolved', resolutionNote: 'Price went up', resolvedAt: Timestamp.now() });
        const visit = await admit();
        expect(visit.projected).toBe(false);
        expect(visit.payload.disputes).toMatchObject([{ id: 'd1', status: 'resolved', resolutionNote: 'Price went up' }]);
        expect(JSON.stringify(visit.payload)).not.toContain('Private');
        expect(await read(CACHE_PATH)).not.toHaveProperty('disputes');
    });
});

describe('when a certified page is projected again', () => {
    beforeEach(async () => { await seedLink(); await admit(); });

    it('reuses it up to one hour and projects after that, in the same response', async () => {
        await ageCertificate(59 * MINUTE);
        expect((await admit()).projected).toBe(false);
        await ageCertificate(61 * MINUTE);
        const visit = await admit();
        expect([visit.projected, totalPaid(visit)]).toEqual([true, 100]);
        expect(Date.now() - visit.certificate.projectedAt.toMillis()).toBeLessThan(MINUTE);
    });

    it('projects for Try again, and only then', async () => {
        expect((await admit({ fresh: true })).projected).toBe(true);
        expect((await admit()).projected).toBe(false);
    });

    for (const [name, change] of Object.entries({
        'no certificate': () => db.doc(CERTIFICATE_PATH).delete(),
        'an empty certificate': () => db.doc(CERTIFICATE_PATH).set({}),
        'another protocol': () => db.doc(CERTIFICATE_PATH).update({ protocol: 'share-cache-admission/v0' }),
        'another owner': () => db.doc(CERTIFICATE_PATH).update({ ownerId: 'mallory' }),
        'another year': () => db.doc(CERTIFICATE_PATH).update({ billingYearId: '2025' }),
        'another member': () => db.doc(CERTIFICATE_PATH).update({ memberId: '1' }),
        'a malformed source digest': () => db.doc(CERTIFICATE_PATH).update({ sourceDigest: null }),
        'a malformed payload digest': () => db.doc(CERTIFICATE_PATH).update({ payloadDigest: ['x'] }),
        'a time stored as text': () => db.doc(CERTIFICATE_PATH).update({ projectedAt: new Date().toISOString() }),
        'a time in the future': () => ageCertificate(-5 * MINUTE),
        'no cached document': () => db.doc(CACHE_PATH).delete(),
        'an unknown cached field': () => db.doc(CACHE_PATH).update({ paymentLinks: [] }),
        'a cached request list': () => db.doc(CACHE_PATH).update({ disputes: [] }),
        'a cached amount stored as text': () => db.doc(CACHE_PATH).update({ 'paymentSummary.totalPaid': '100' }),
        'a cached section removed': () => db.doc(CACHE_PATH).update({ paymentHistory: null }),
        'cached scopes that the token does not have': () => db.doc(CACHE_PATH).update({ scopes: [...NO_REFUNDS, 'refunds:read'] }),
        'a cached copy marked as revoked': () => db.doc(CACHE_PATH).update({ revoked: true }),
    })) {
        it(`projects for ${name}`, async () => {
            await change();
            const visit = await admit();
            expect([visit.projected, totalPaid(visit)]).toEqual([true, 100]);
            expect((await admit()).projected).toBe(false);
        });
    }

    it('replaces what an owner tab from before #676 stores, whose money ignores refunds', async () => {
        await editYear({ creditAdjustments: [refund('r1', 30)] });
        expect(totalPaid(await admit())).toBe(70);
        const { moneyProjectionVersion: _version, financialState: _state, lastAccessedAt: _last, ...old } = await read(CACHE_PATH);
        await assertSucceeds(setDoc(doc(testEnv.authenticatedContext('owner').firestore(), CACHE_PATH), { ...old, updatedAt: serverTimestamp(), paymentLinks: [],
            paymentSummary: { combinedAnnualTotal: 100, combinedMonthlyTotal: 8.33, totalPaid: 100, balanceRemaining: 0 } }));
        const visit = await admit();
        expect([visit.projected, totalPaid(visit), balance(visit)]).toEqual([true, 70, 30]);
        expect(await read(CACHE_PATH)).toMatchObject({ moneyProjectionVersion: 1, paymentSummary: { totalPaid: 70 } });
    });
});

describe('every shared vector', () => {
    const { available, unavailable } = vectors.cases;
    /** Store the vector's year and requests; false for a value that Firestore cannot hold. */
    async function store({ source, context }) {
        const { id: _id, ...fields } = context.year;
        if (!Array.isArray(context.refundNotices)) return false; // the server always reads them
        await testEnv.clearFirestore();
        await db.doc(TOKEN_PATH).set({ ownerId: 'owner1', memberId: 1, billingYearId: '2026', scopes: context.scopes, revoked: false, expiresAt: null });
        const stored = Object.fromEntries(Object.entries({ ...source, ...fields }).filter(([, value]) => value !== undefined));
        try {
            await db.doc('users/owner1/billingYears/2026').set({ ...stored, settings: { paymentMethods: context.paymentMethods } });
        } catch {
            return false;
        }
        for (const { id, ...request } of context.refundNotices) await db.doc(`users/owner1/billingYears/2026/disputes/${id}`).set(request);
        return true;
    }
    const money = ({ refundNotices: _notices, disputes: _disputes, ...rest }) => rest;

    it('answers the same amounts as the app builds, projected and then reused', async () => {
        const seen = { stored: 0, reused: 0 };
        for (const vector of available) {
            if (!await store(vector)) continue;
            const client = JSON.parse(JSON.stringify(buildPublicMoneyPayload(vector.source, vector.context)));
            const first = await admit();
            expect(money(first.payload), vector.name).toEqual(money(client));
            await db.doc(TOKEN_PATH).update({ scopes: vector.context.scopes.filter(scope => scope !== 'refunds:read') });
            await admit();
            const again = await admit(); // without refunds:read, which always projects
            expect(money(again.payload).paymentSummary, vector.name).toEqual(client.paymentSummary);
            seen.stored += 1;
            seen.reused += !again.projected;
        }
        expect(seen).toEqual({ stored: available.length, reused: available.length });
    }, 60000);

    it('withholds every key of money from the answer and the document for a source that cannot be projected', async () => {
        let stored = 0;
        for (const vector of unavailable) {
            if (!await store(vector)) continue;
            stored += 1;
            const { payload } = await admit();
            const cached = await read(CACHE_PATH);
            expect([payload.financialState, cached.financialState], vector.name).toEqual(['unavailable', 'unavailable']);
            for (const key of MONEY_KEYS) for (const shown of [payload, cached]) expect(shown, vector.name).not.toHaveProperty(key);
            expect(JSON.stringify([payload, cached]), vector.name).not.toMatch(/hold|INVALID|INFEASIBLE|UNSAFE|digest|protocol|projectedAt/i);
        }
        expect(stored).toBeGreaterThan(unavailable.length - 6);
    }, 60000);
});

describe('requests from pages of any age', () => {
    it('treats only `fresh: true` as Try again', async () => {
        await seedLink();
        await admit();
        for (const body of [{ fresh: 'true' }, { fresh: 1 }, { fresh: {} }, { fresh: null }, { refreshOnly: true }]) expect((await admit(body)).projected, JSON.stringify(body)).toBe(false);
        expect((await admit({ fresh: true })).projected).toBe(true);
    });

    it('answers an old tab’s background refresh as a counted visit, beside the count that the tab writes itself', async () => {
        await seedLink();
        await admit();
        await assertSucceeds(updateDoc(doc(guest(), CACHE_PATH), { accessCount: increment(1), lastAccessedAt: serverTimestamp() }));
        expect(totalPaid(await admit({ refreshOnly: true }))).toBe(100);
        expect((await read(CACHE_PATH)).accessCount).toBe(3);
    });

    it('shows the Review Requests of a household with a carry, whose cached page hid them (#749)', async () => {
        await seedLink({ source: { owedAdjustments: [seedRow('o', -20, { fromYear: '2025' })] } });
        await addRequest('d1', { memberId: 1, billId: 'bill', billName: 'Internet', message: 'Why?', status: 'resolved', userReview: { state: 'requested' } });
        await clientRewrite();
        for (const body of [{}, {}, { refreshOnly: true }]) {
            const visit = await admit(body);
            expect(visit.payload.carriedItems.total).toBe(-20);
            expect(visit.payload.disputes).toMatchObject([{ id: 'd1', userReview: { state: 'requested' } }]);
        }
    });

    it('leaves the token, the audit log and every other document as they were', async () => {
        await seedLink();
        const before = await snapshotDatabase();
        for (const body of [{}, {}, { fresh: true }, { refreshOnly: true }]) await admit(body);
        expect(await snapshotDatabase(CACHE_PATH, CERTIFICATE_PATH)).toEqual(before);
    });
});

describe('uploaded logos', () => {
    it('serves the page without logos when a repeated one would outgrow the document', async () => {
        await seedLink();
        const logo = 'data:image/png;base64,' + 'A'.repeat(600 * 1024);
        await editYear({ bills: [{ id: 'bill', name: 'Internet', logo, amount: 100, billingFrequency: 'annual', members: [1, 2] }] });
        const visit = await admit();
        expect([visit.ok, visit.payload.paymentSummary.combinedAnnualTotal, visit.payload.summary.bills[0].logo]).toEqual([true, 100, '']);
    });
});

describe('visit counts', () => {
    it('starts at one for a link without a cached document and never touches the token count', async () => {
        await seedLink();
        await admit();
        expect((await read(CACHE_PATH)).accessCount).toBe(1);
        expect((await read(TOKEN_PATH)).accessCount).toBe(7);
    });

    it('adds one to the stored count on every path, and replaces a malformed count', async () => {
        await seedLink();
        await db.doc(CACHE_PATH).set({ ownerId: 'owner', accessCount: 41 });
        const counts = [];
        for (const step of [{}, {}, { fresh: true }, { hold: true }, {}]) {
            if (step.hold) await editYear({ bills: [{ id: 'bill', amount: null, members: [1] }] });
            await admit(step);
            counts.push((await read(CACHE_PATH)).accessCount);
        }
        expect(counts).toEqual([42, 43, 44, 45, 46]);
        await db.doc(CACHE_PATH).update({ accessCount: 'many' });
        await admit();
        expect((await read(CACHE_PATH)).accessCount).toBe(1);
    });

    it('counts concurrent visits exactly', async () => {
        await seedLink();
        const results = await Promise.all(Array.from({ length: 4 }, () => visitLink()));
        const admitted = results.filter(result => result.ok);
        expect(admitted.length).toBeGreaterThan(0);
        admitted.forEach(result => expect(totalPaid(result)).toBe(100));
        expect((await read(CACHE_PATH)).accessCount).toBe(admitted.length);
    });
});

describe('failures', () => {
    const FAILURE = { ok: false, status: 503, error: expect.any(String), recoverable: true };
    let errors;
    beforeEach(async () => {
        errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        await seedLink();
        await visitLink();
    });
    const expectNothingCommitted = async () => {
        const before = await snapshotDatabase();
        expect(await visitLink()).toEqual(FAILURE);
        expect(await snapshotDatabase()).toEqual(before);
        expect(errors.mock.calls).toEqual([['Share admission failed.']]);
    };

    it('returns no money when the commit is refused', async () => {
        // The year holds this name once. The public document would hold it twice, over Firestore's 1 MiB limit.
        await editYear({ bills: [{ id: 'bill', name: 'A'.repeat(600 * 1024), amount: 100, billingFrequency: 'annual', members: [1, 2] }] });
        await expectNothingCommitted();
    });

    it('returns no money when a read fails', async () => {
        const original = Transaction.prototype.get;
        vi.spyOn(Transaction.prototype, 'get').mockImplementation(function (ref) {
            return ref.path.endsWith('/disputes') ? Promise.reject(Object.assign(new Error('secret cause'), { code: 7 })) : original.call(this, ref);
        });
        await expectNothingCommitted();
    });

    it('returns no money when contention outlasts the retries', async () => {
        let attempts = 0;
        vi.spyOn(Transaction.prototype, 'commit').mockImplementation(async () => { attempts += 1; throw Object.assign(new Error('secret cause'), { code: 10 }); });
        await expectNothingCommitted();
        expect(attempts).toBe(5);
    });

    it('returns no money for a source value that has no safe fingerprint', async () => {
        await editYear({ payments: [pay('p', 100, { note: Buffer.from('x') })] });
        await expectNothingCommitted();
    });
});
