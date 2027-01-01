/**
 * The bound source of a public share (#674): what every link is minted, rebuilt or
 * previewed from, and the one place its public document is built.
 *
 * A source is the snapshot of BillingYearService._shareRebuildInputs(): the five raw
 * arrays, the year (id, label, status), the settings and the owner, all read in one
 * synchronous step, plus that owner and year's Refund Notices. The notices come from the
 * reads useRefundNotices already makes (the Dashboard and every Manage tab mount it), so
 * creating a link reads nothing more.
 *
 * Notices are always one of these, and only `ready` has a `notices` key:
 *   { state: 'missing', ownerId, yearId }              no read was started for them
 *   { state: 'loading' | 'error', ownerId, yearId, generation }
 *   { state: 'ready', ownerId, yearId, generation, notices }
 * An unread or failed list is never given as [] or null: it could hide a report that a
 * refund never arrived. No state blocks a link.
 */
import { buildPublicShareData } from './share.js';

let generation = 0;
/** The latest read of a year's Refund Notices, whichever useRefundNotices instance made it. */
let latest = null;

/** Record that a read has started. Returns its generation, which its result must carry. */
export function startNoticeRead(ownerId, yearId) {
    generation += 1;
    latest = Object.freeze({ state: 'loading', ownerId, yearId, generation });
    return generation;
}

/** @private Settle the latest read. The result of any earlier read is dropped. */
function settleNoticeRead(readGeneration, result) {
    if (!latest || latest.generation !== readGeneration) return;
    const { ownerId, yearId } = latest;
    latest = Object.freeze({ ownerId, yearId, generation: readGeneration, ...result });
}

/** @param {Array} notices  every Refund Notice of the year, from a read that succeeded */
export function finishNoticeRead(readGeneration, notices) {
    settleNoticeRead(readGeneration, { state: 'ready', notices: Object.freeze([...notices]) });
}

export function failNoticeRead(readGeneration) {
    settleNoticeRead(readGeneration, { state: 'error' });
}

/** Apply a saved change, `notices => next`, to a loaded list. A read in progress repeats itself (hookPeers). */
export function changeReadNotices(ownerId, yearId, update) {
    const current = boundNotices(latest, ownerId, yearId);
    if (current.state === 'ready') finishNoticeRead(current.generation, update(current.notices));
}

/** Drop the notices when the signed-in account changes. A read still in progress is dropped too. */
export function forgetNoticeRead() {
    latest = null;
}

/** The notices as they are now for this owner and year. */
export function currentNotices(ownerId, yearId) {
    return boundNotices(latest, ownerId, yearId);
}

/**
 * A source's notices, if they belong to the owner and year of the link being written.
 * Writers check this where they build a document, which is after their awaits. Anything
 * else, a bare array included, is `missing`.
 */
export function boundNotices(notices, ownerId, yearId) {
    return notices && notices.ownerId === ownerId && notices.yearId === yearId ? notices : { state: 'missing', ownerId, yearId };
}

/**
 * Build the public document for one link. This is the producer seam: the output is still
 * the legacy, unmarked document, and `refundNotices` is not read until #676 returns
 *   buildPublicMoneyPayload(source, { memberId, ownerId, year: source.activeYear, scopes,
 *       refundNotices: refundNotices.notices, paymentMethods: source.settings.paymentMethods })
 * here, where notices that are not ready give the unavailable payload.
 *
 * @param {Object} source  see above
 * @param {Object} link
 * @param {string} link.ownerId
 * @param {*} link.memberId
 * @param {string[]} link.scopes
 * @param {Object} link.refundNotices  from boundNotices
 * @returns {Object|null}
 */
export function buildShareDocument(source, { ownerId, memberId, scopes }) {
    return buildPublicShareData(source.familyMembers, source.bills, source.payments, memberId, scopes, ownerId,
        source.activeYear, source.settings, source.owedAdjustments, source.creditAdjustments);
}
