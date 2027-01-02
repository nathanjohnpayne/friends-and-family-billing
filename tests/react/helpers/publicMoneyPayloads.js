/**
 * Version 1 public money payloads, as JSON carries them from /resolveShareToken, from the
 * real serializer. tests/public-money-vectors.cjs has one for each money rule (#673).
 */
import { buildPublicMoneyPayload } from '@/lib/household-money.js';
import { carriedMembers, carriedBills, carriedSeeds } from './carriedShareFixture.js';

export const ALL_SCOPES = ['summary:read', 'paymentMethods:read', 'usageCharges:read', 'payments:read', 'disputes:create', 'disputes:read', 'refunds:read'];

export const refundNotices = [
    { id: 'rn1', memberId: 1, amount: 68.98, method: 'Venmo', reason: 'Returned overpayment', confirmation: null, createdAt: '2026-06-01T12:00:00.000Z' }
];
export const disputes = [
    { id: 'd1', billName: 'Netflix', status: 'resolved', message: 'Is this split right?', resolutionNote: 'Corrected the split.', createdAt: '2026-05-01', userReview: { state: 'requested' } }
];

/** Every section and both kinds of history. */
export function availablePayload(overrides = {}) {
    const memberId = carriedMembers[0].id;
    const payload = buildPublicMoneyPayload({
        familyMembers: carriedMembers, bills: carriedBills,
        payments: [{ id: 'p1', memberId, amount: 41.07, method: 'venmo', receivedAt: '2026-02-01T00:00:00.000Z' }],
        creditAdjustments: [],
        owedAdjustments: [...carriedSeeds, { id: 'uc1', kind: 'usage_charge', status: 'deferred', memberId, description: 'Roaming', amount: 12.34, incurredDate: '2026-03-01' }]
    }, {
        memberId, ownerId: 'owner1', year: { id: '2026', label: '2026', status: 'open' }, scopes: ALL_SCOPES, refundNotices: [],
        paymentMethods: [{ id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@organizer', enabled: true, qrCode: 'data:image/png;base64,AA' }],
        history: { refundNotices, disputes }
    });
    return JSON.parse(JSON.stringify({ ...payload, ...overrides }));
}

/** The same payload without its markers, as the server answered before #676. */
export function unmarkedPayload() {
    const { moneyProjectionVersion: _version, financialState: _state, ...rest } = availablePayload();
    return rest;
}

/** What ADR 0010 allows on a hold: identity, scopes and history, and no money key. */
export function unavailablePayload(overrides = {}) {
    const { memberName, memberId, billingYearId, year, ownerId, scopes } = availablePayload();
    return { memberName, memberId, billingYearId, year, ownerId, scopes, refundNotices, disputes,
        moneyProjectionVersion: 1, financialState: 'unavailable', ...overrides };
}
