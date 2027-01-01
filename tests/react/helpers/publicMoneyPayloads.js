/**
 * Version 1 public money payloads for #672. No writer emits the protocol yet, so these
 * put its two markers, and the four figures only it has, on what the client writer builds
 * today, as JSON would carry it. tests/public-money-vectors.cjs has the real ones (#673).
 */
import { buildPublicShareData } from '@/lib/share.js';
import { carriedMembers, carriedBills, carriedSeeds } from './carriedShareFixture.js';

export const ALL_SCOPES = ['summary:read', 'paymentMethods:read', 'usageCharges:read', 'payments:read', 'disputes:create', 'disputes:read', 'refunds:read'];

export const refundNotices = [
    { id: 'rn1', memberId: 1, amount: 68.98, method: 'Venmo', reason: 'Returned overpayment', confirmation: null, createdAt: '2026-06-01T12:00:00.000Z' }
];
export const disputes = [
    { id: 'd1', billName: 'Netflix', status: 'resolved', message: 'Is this split right?', resolutionNote: 'Corrected the split.', createdAt: '2026-05-01', userReview: { state: 'requested' } }
];

/** A full payload without the markers: every section and both kinds of history. */
export function unmarkedPayload(overrides = {}) {
    const data = buildPublicShareData(carriedMembers, carriedBills,
        [{ id: 'p1', memberId: carriedMembers[0].id, amount: 41.07, method: 'venmo', receivedAt: '2026-02-01T00:00:00.000Z' }],
        carriedMembers[0].id, ALL_SCOPES, 'owner1', { id: '2026', label: '2026' },
        { paymentMethods: [{ id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@organizer', enabled: true, qrCode: 'data:image/png;base64,AA' }] },
        [...carriedSeeds, { id: 'uc1', kind: 'usage_charge', status: 'deferred', memberId: carriedMembers[0].id, description: 'Roaming', amount: 12.34, incurredDate: '2026-03-01' }]);
    return JSON.parse(JSON.stringify({ ...data, refundNotices, disputes, ...overrides }));
}

/** The version 1 payment summary for a household with no billed charge and no refund. */
export const versionedSummary = summary => ({ ...summary, usageChargesBilled: 0, totalOwed: summary.combinedAnnualTotal,
    paymentsReceived: summary.totalPaid, refundsAndCarryForwards: 0 });

export const availablePayload = (overrides = {}) => unmarkedPayload({ moneyProjectionVersion: 1, financialState: 'available',
    paymentSummary: versionedSummary(unmarkedPayload().paymentSummary), ...overrides });

/** What ADR 0010 allows on a hold: identity, scopes and history, and no money key. */
export function unavailablePayload(overrides = {}) {
    const { memberName, memberId, billingYearId, year, ownerId, scopes } = unmarkedPayload();
    return { memberName, memberId, billingYearId, year, ownerId, scopes, refundNotices, disputes,
        moneyProjectionVersion: 1, financialState: 'unavailable', ...overrides };
}
