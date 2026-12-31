/**
 * ChargeNoticeService — side-effectful Charge Notice issuance (#320).
 *
 * The non-blocking follow-up to BillingYearService.billDeferredCharges(): that
 * mutation is the authoritative state change (deferred → billed, raising owed); this
 * service mints a member share link, writes the outbound Charge Notice document to
 * the shared `disputes` subcollection (ADR 0002), and emails the member. The notice
 * is presentational — the financial source of truth lives on the owedAdjustments[]
 * records. The member pays via the normal payments ledger or contests via a Review
 * Request; there is no acknowledgment Cloud Function (ADR 0005).
 *
 * Collaborators (share-link creation, email queue) are injectable so the
 * orchestration is testable without Firestore; they default to the real impls.
 */
import { collection, doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase.js';
import { createAndPruneShareLink } from './ShareLinkService.js';
import { queueEmail } from './mail.js';
import { buildShareScopes } from './share.js';
import { buildChargeNoticeDoc, buildChargeNoticeEmail } from './chargeNotice.js';
import { getHouseholdFinancialAvailability, FINANCIAL_UNAVAILABLE } from './financial-availability.js';

/**
 * Issue a Charge Notice for a set of just-billed charges.
 *
 * @param {Object} opts
 * @param {string}   opts.userId
 * @param {string}   opts.billingYearId
 * @param {string}   [opts.yearLabel]
 * @param {*}        opts.memberId         the household primary that was billed
 * @param {string}   opts.memberName
 * @param {string}   [opts.memberEmail]
 * @param {string}   opts.chargeNoticeId   from billDeferredCharges()
 * @param {Array}    opts.charges          the billed charges (line items)
 * @param {Array}    opts.familyMembers
 * @param {Array}    opts.bills
 * @param {Array}    opts.payments
 * @param {Array}    [opts.owedAdjustments]
 * @param {Object}   opts.activeYear
 * @param {Array}    opts.creditAdjustments
 * @param {Object}   opts.settings
 * @param {Object}   [deps]  injectable collaborators (tests)
 * @param {Function} [deps.createShareLink]  the app passes BillingYearService.createShareLink,
 *   which takes turns with household changes and builds the link from current state (#643)
 * @param {Function} [deps.queueEmailFn]
 * @returns {Promise<{ tokenHash: string|null, shareUrl: string|null, emailError: string|null }>}
 *   emailError is set when the member email could not be queued/sent (the notice
 *   is still recorded); callers surface it instead of claiming the notice was sent.
 */
export async function issueChargeNotice(opts, deps = {}) {
    const createShareLink = deps.createShareLink || createAndPruneShareLink;
    const queueEmailFn = deps.queueEmailFn || queueEmail;

    const {
        userId, billingYearId, yearLabel, memberId, memberName, memberEmail,
        chargeNoticeId, charges, familyMembers, bills, payments, creditAdjustments, owedAdjustments,
        activeYear, settings,
    } = opts;

    // Guard the id first, before any side effect: an absent/blank chargeNoticeId would
    // otherwise stringify to a shared key like "undefined" and silently overwrite an
    // unrelated dispute doc (CodeRabbit #369). Validate up front so invalid input fails
    // fast — before we mint (and prune) the member's share links or build the doc — and
    // reuse the validated noticeId at the setDoc call site below.
    const noticeId = String(chargeNoticeId ?? '').trim();
    if (!noticeId || noticeId === 'undefined' || noticeId === 'null') {
        throw new Error('issueChargeNotice requires a valid chargeNoticeId to key the notice doc.');
    }

    // The caller supplies one fresh post-billing snapshot. Validate all raw
    // collections synchronously, then copy presentation before any transport await.
    // This queued-write boundary is not durable confirmation or recovery (#651).
    const source = { familyMembers, bills, payments, creditAdjustments, owedAdjustments };
    if (!billingYearId || !activeYear || activeYear.id !== billingYearId
        || !getHouseholdFinancialAvailability(source, memberId).available) throw new Error(FINANCIAL_UNAVAILABLE);
    const noticeDoc = buildChargeNoticeDoc({ memberId, memberName, chargeNoticeId, charges });
    const frozenYearLabel = yearLabel || activeYear.label || activeYear.id;
    const shareInputs = structuredClone({ userId, memberId, memberName, billingYearId,
        familyMembers, bills, payments, owedAdjustments, creditAdjustments, activeYear, settings });

    // 1. Best-effort: mint a member share link carrying usageCharges:read so the
    //    member can review the charge on their share page. If it fails, the notice
    //    is still recorded and emailed (the member can use an existing link).
    let tokenHash = null;
    let shareUrl = null;
    try {
        const scopes = buildShareScopes(true, false); // include disputes:create so they can request a review
        const link = await createShareLink({
            ...shareInputs,
            scopes,
        });
        if (link) {
            tokenHash = link.tokenHash || null;
            shareUrl = link.url || null;
        }
    } catch (err) {
        console.error('issueChargeNotice: share link creation failed:', err);
    }

    // 2. Write the outbound Charge Notice document to the disputes subcollection.
    if (tokenHash) noticeDoc.tokenHash = tokenHash;
    // Deterministic id keyed to the chargeNoticeId (validated above) so a retry
    // overwrites the same dispute doc instead of appending a duplicate (and
    // re-triggering the member notification) — PR #328 review r3447513514.
    // billDeferredCharges() stamps a unique chargeNoticeId per Charge Notice, so one
    // notice maps to exactly one doc.
    const col = collection(db, 'users', userId, 'billingYears', billingYearId, 'disputes');
    await setDoc(doc(col, noticeId), { ...noticeDoc, createdAt: serverTimestamp() });

    // 3. Email the member. Non-fatal — never block the primary action — but a
    //    delivery failure is returned so the caller can report it truthfully.
    let emailError = null;
    if (memberEmail) {
        try {
            const { subject, body } = buildChargeNoticeEmail({
                memberName,
                amount: noticeDoc.amount,
                charges: noticeDoc.charges,
                yearLabel: frozenYearLabel,
                shareUrl,
            });
            await queueEmailFn({ to: memberEmail, subject, body, uid: userId });
        } catch (err) {
            console.error('issueChargeNotice: member email failed:', err);
            emailError = (err && err.message) || 'Email delivery failed.';
        }
    }

    return { tokenHash, shareUrl, emailError };
}
