/**
 * The public money protocol, consumer side (#672, ADR 0010 § Public compatibility).
 *
 * No writer emits the two markers yet: the serializer (#673) and the writers' activation
 * (#676) come later. A response without either marker is today's traffic and is never
 * validated or changed here. This checks the shape the page needs to render money safely.
 * It is not a second money authority: whether a household is held is the server's answer.
 */
export const MONEY_PROJECTION_VERSION = 1;

/** How the share page may use one response. Only `legacy` and `available` may show money. */
export const PUBLIC_MONEY = {
    LEGACY: 'legacy',
    AVAILABLE: 'available',
    /** The link is valid, but the server withholds this household's money. */
    UNAVAILABLE: 'unavailable',
    /** The response is missing, malformed or from an unknown version. */
    LOAD_FAILURE: 'load_failure'
};

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.length > 0;
const isLabel = value => isText(value) || Number.isFinite(value);
const isMoney = value => typeof value === 'number' && Number.isFinite(value);
const isRows = (value, check) => Array.isArray(value) && value.every(row => isObject(row) && check(row));
const hasMoney = (row, ...keys) => keys.every(key => isMoney(row[key]));
// The page prints these. Printing an object or a list would take the whole page down.
const isPrintable = value => value === undefined || value === null || typeof value === 'string' || Number.isFinite(value);
const canPrint = (row, ...keys) => keys.every(key => isPrintable(row[key]));

const isMemberSummary = value => isObject(value) && canPrint(value, 'name') && isLabel(value.memberId) && hasMoney(value, 'monthlyTotal', 'annualTotal')
    && isRows(value.bills, bill => hasMoney(bill, 'monthlyAmount', 'canonicalAmount', 'monthlyShare', 'annualShare') && canPrint(bill, 'name', 'logo', 'website')
        && Number.isSafeInteger(bill.splitCount) && bill.splitCount > 0);
// An item listed under a member needs the member's name; the household's own items have none.
const isCarriedItem = item => isMoney(item.amount) && canPrint(item, 'memberId', 'description', 'billName')
    && (typeof item.memberName === 'string' || (canPrint(item, 'memberName') && (item.memberId == null || item.kind === 'credit' || item.kind === 'legacy')))
    && (item.detail === undefined || isRows(item.detail, detail => isMoney(detail.amount) && canPrint(detail, 'description', 'billName', 'memberName')));

/**
 * The money and payment sections of an available payload: the scope that grants each one,
 * whether that scope makes it required, and the shape the page reads. #673's serializer
 * must satisfy this table and extends it when it adds a field the page renders.
 */
const SECTIONS = [
    { key: 'summary', scope: 'summary:read', required: true, valid: isMemberSummary },
    { key: 'linkedMembers', scope: 'summary:read', required: true, valid: value => isRows(value, isMemberSummary) },
    { key: 'paymentSummary', scope: 'summary:read', required: true,
        valid: value => isObject(value) && hasMoney(value, 'combinedAnnualTotal', 'combinedMonthlyTotal', 'totalPaid', 'balanceRemaining') },
    { key: 'serviceCredits', scope: 'summary:read', required: false,
        valid: value => isObject(value) && isMoney(value.total) && isRows(value.items, item => isMoney(item.amount) && canPrint(item, 'description')) },
    { key: 'carriedItems', scope: 'summary:read', required: false,
        valid: value => isObject(value) && hasMoney(value, 'total', 'notApplied', 'remainingCredit', 'unusedCredit') && canPrint(value, 'fromYear') && isRows(value.items, isCarriedItem) },
    { key: 'pendingCharges', scope: 'usageCharges:read', required: true,
        valid: value => isObject(value) && isMoney(value.total) && isRows(value.charges, charge => isMoney(charge.amount) && canPrint(charge, 'description', 'incurredDate')) },
    { key: 'paymentHistory', scope: 'payments:read', required: true,
        valid: value => isObject(value) && isRows(value.payments, payment => isMoney(payment.amount) && (payment.method == null || typeof payment.method === 'string') && canPrint(payment, 'receivedAt')) },
    { key: 'paymentMethods', scope: 'paymentMethods:read', alsoScope: 'paymentLinks:read', required: true,
        valid: value => isRows(value, method => typeof method.label === 'string'
            && canPrint(method, 'id', 'type', 'name', 'email', 'phone', 'address', 'handle', 'url', 'instructions', 'qrCode')) }
];

const hasIdentity = payload => isText(payload.memberName) && isLabel(payload.year) && isLabel(payload.memberId)
    && isText(payload.billingYearId) && isText(payload.ownerId)
    && Array.isArray(payload.scopes) && payload.scopes.every(isText);

function hasAvailableShape(payload) {
    return SECTIONS.every(({ key, scope, alsoScope, required, valid }) => {
        const granted = payload.scopes.includes(scope);
        if (payload[key] === undefined) return !(required && granted);
        return (granted || (alsoScope !== undefined && payload.scopes.includes(alsoScope))) && valid(payload[key]);
    });
}

/** True once either marker is present, whatever its value: a bad marker is not today's traffic. */
export function hasMoneyProtocol(payload) {
    return isObject(payload) && ('moneyProjectionVersion' in payload || 'financialState' in payload);
}

function classify(payload, requireProtocol) {
    if (!requireProtocol && !hasMoneyProtocol(payload)) return PUBLIC_MONEY.LEGACY;
    if (!isObject(payload) || payload.moneyProjectionVersion !== MONEY_PROJECTION_VERSION || !hasIdentity(payload)) return PUBLIC_MONEY.LOAD_FAILURE;
    if (payload.financialState === 'unavailable') return PUBLIC_MONEY.UNAVAILABLE;
    return payload.financialState === 'available' && hasAvailableShape(payload) ? PUBLIC_MONEY.AVAILABLE : PUBLIC_MONEY.LOAD_FAILURE;
}

/** Drop the fields of a history record that the page cannot print, and keep the record. */
function printableRecord({ evidence, userReview, ...fields }) {
    const kept = Object.fromEntries(Object.entries(fields).filter(([, value]) => isPrintable(value) || typeof value === 'boolean'));
    if (isObject(userReview)) kept.userReview = userReview;
    // Opening a file sends its position in this list, so an unreadable entry keeps its place.
    if (Array.isArray(evidence)) kept.evidence = evidence.map(file => isObject(file) ? Object.fromEntries(Object.entries(file).filter(([, value]) => typeof value === 'string')) : {});
    return kept;
}

/** Refund Notices and Review Requests, each only under its own scope. They never depend on the money state. */
function readHistory(payload, scopes) {
    const rows = (key, scope) => scopes.includes(scope) && Array.isArray(payload[key]) ? { [key]: payload[key].filter(isObject).map(printableRecord) } : {};
    return { ...rows('refundNotices', 'refunds:read'), ...rows('disputes', 'disputes:read') };
}

/**
 * Keep identity and history and nothing else. This is an allowlist, so an amount that a
 * malformed response or a merged cache still carries cannot reach the page.
 */
function withhold(payload) {
    if (!isObject(payload)) return {};
    const scopes = Array.isArray(payload.scopes) ? payload.scopes : [];
    const kept = { ...readHistory(payload, scopes) };
    if (Array.isArray(payload.scopes)) kept.scopes = scopes;
    if (isText(payload.memberName) && isLabel(payload.year)) Object.assign(kept, { memberName: payload.memberName, year: payload.year });
    ['memberId', 'billingYearId', 'ownerId'].forEach(key => { if (isLabel(payload[key])) kept[key] = payload[key]; });
    return kept;
}

/**
 * Decide what one response may show.
 * @param {*} payload  a resolver response; null when the read itself failed
 * @param {{ requireProtocol?: boolean, previous?: Object|null }} [context]
 *   requireProtocol: this view has already seen the protocol, so an unmarked response is
 *   no longer acceptable. previous: the data on screen, whose history outlives a failed read.
 * @returns {{ state: string, data: * }}  legacy data is the payload itself, untouched
 */
export function admitPublicShare(payload, { requireProtocol = false, previous = null } = {}) {
    const state = classify(payload, requireProtocol);
    if (state === PUBLIC_MONEY.LEGACY) return { state, data: payload };
    if (state === PUBLIC_MONEY.UNAVAILABLE) return { state, data: withhold(payload) };
    if (state === PUBLIC_MONEY.LOAD_FAILURE) return { state, data: { ...withhold(previous), ...withhold(payload) } };
    const { refundNotices: _notices, disputes: _disputes, ...rest } = payload;
    return { state, data: { ...rest, ...readHistory(payload, payload.scopes) } };
}
