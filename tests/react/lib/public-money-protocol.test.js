import { describe, it, expect } from 'vitest';
import { PUBLIC_MONEY, admitPublicShare } from '@/lib/public-money-protocol.js';
import { ALL_SCOPES, availablePayload, unavailablePayload, unmarkedPayload } from '../helpers/publicMoneyPayloads.js';

const MONEY_KEYS = ['summary', 'linkedMembers', 'paymentSummary', 'serviceCredits', 'carriedItems', 'pendingCharges', 'paymentHistory', 'paymentMethods', 'paymentLinks'];
const without = (payload, key) => { const copy = structuredClone(payload); delete copy[key]; return copy; };
const edited = (edit, payload = availablePayload()) => { edit(payload); return payload; };
const expectNoMoney = data => MONEY_KEYS.forEach(key => expect(data).not.toHaveProperty(key));

describe('public money protocol (#672)', () => {
    it('never admits a payload without the markers, and keeps no amount from it', () => {
        for (const payload of [unmarkedPayload(), { memberName: 'A', paymentSummary: { totalPaid: '12' } }, {}, null, undefined, 'text', []]) {
            const { state, data } = admitPublicShare(payload);
            expect(state).toBe(PUBLIC_MONEY.LOAD_FAILURE);
            expectNoMoney(data);
        }
    });

    it('admits a payload with every section', () => {
        const payload = availablePayload();
        expect(Object.keys(payload)).toEqual(expect.arrayContaining(['summary', 'carriedItems', 'pendingCharges', 'paymentHistory', 'paymentMethods']));
        expect(admitPublicShare(payload)).toEqual({ state: PUBLIC_MONEY.AVAILABLE, data: payload });
    });

    it('does not withhold a household because a member has an empty name', () => {
        const payload = availablePayload();
        payload.linkedMembers[0].name = '';
        payload.carriedItems.items.forEach(item => { if (item.memberName) item.memberName = ''; });
        expect(admitPublicShare(payload).state).toBe(PUBLIC_MONEY.AVAILABLE);
    });

    it('requires only the sections that the scopes grant', () => {
        const narrow = unavailablePayload({ financialState: 'available', scopes: ['refunds:read'] });
        const { state, data } = admitPublicShare(narrow);
        expect(state).toBe(PUBLIC_MONEY.AVAILABLE);
        expect(data).toHaveProperty('refundNotices');
        expect(data).not.toHaveProperty('disputes');
    });

    it.each([
        ['missing version', p => { delete p.moneyProjectionVersion; }],
        ['unknown version', p => { p.moneyProjectionVersion = 2; }],
        ['version as text', p => { p.moneyProjectionVersion = '1'; }],
        ['missing state', p => { delete p.financialState; }],
        ['unknown state', p => { p.financialState = 'pending'; }],
        ['missing member name', p => { delete p.memberName; }],
        ['missing year', p => { delete p.year; }],
        ['scopes that are not a list', p => { p.scopes = 'summary:read'; }],
        ['member name that is not text', p => { p.summary.name = { text: 'A' }; }],
        ['bill name that is not text', p => { p.summary.bills[0].name = 7; }],
        ['payment date that is not plain', p => { p.paymentHistory.payments[0].date = {}; }],
        ['credit reason that is not plain', p => { p.serviceCredits = { total: 1, items: [{ amount: 1, billName: 'b', reason: {} }] }; }],
        ['missing summary', p => { delete p.summary; }],
        ['missing linked members', p => { delete p.linkedMembers; }],
        ['missing payment summary', p => { delete p.paymentSummary; }],
        ['missing pending charges', p => { delete p.pendingCharges; }],
        ['missing payment history', p => { delete p.paymentHistory; }],
        ['missing payment methods', p => { delete p.paymentMethods; }],
        ['balance as text', p => { p.paymentSummary.balanceRemaining = '12.00'; }],
        ...['usageChargesBilled', 'totalOwed', 'paymentsReceived', 'refundsAndCarryForwards'].flatMap(field => [
            ['missing ' + field, p => { delete p.paymentSummary[field]; }],
            [field + ' as text', p => { p.paymentSummary[field] = '12.00'; }],
            [field + ' as null', p => { p.paymentSummary[field] = null; }]
        ]),
        ['null payment', p => { p.paymentHistory.payments[0].amount = null; }],
        ['bill share missing', p => { delete p.summary.bills[0].annualShare; }],
        ['linked bill split by zero', p => { p.linkedMembers[0].bills[0].splitCount = 0; }],
        ['carried credit without unusedCredit', p => { delete p.carriedItems.unusedCredit; }],
        ['carried detail amount as text', p => { p.carriedItems.items.at(-1).detail[0].amount = '-4'; }],
        ['malformed service credits', p => { p.serviceCredits = { items: [{ amount: 1 }] }; }],
        ['a section its scope does not grant', p => { p.scopes = p.scopes.filter(scope => scope !== 'payments:read'); }]
    ])('fails closed on %s', (_name, edit) => {
        const { state, data } = admitPublicShare(edited(edit));
        expect(state).toBe(PUBLIC_MONEY.LOAD_FAILURE);
        expectNoMoney(data);
    });

    it('drops every money key that an unavailable payload still carries', () => {
        const { state, data } = admitPublicShare(availablePayload({ financialState: 'unavailable', holds: [{ recordId: 'secret' }] }));
        expect(state).toBe(PUBLIC_MONEY.UNAVAILABLE);
        expectNoMoney(data);
        expect(Object.keys(data).sort()).toEqual(['billingYearId', 'disputes', 'memberId', 'memberName', 'ownerId', 'refundNotices', 'scopes', 'year']);
    });

    it('keeps each kind of history under its own scope and drops rows that are not records', () => {
        const scopes = ALL_SCOPES.filter(scope => scope !== 'disputes:read');
        const { data } = admitPublicShare(unavailablePayload({ scopes, refundNotices: [null, 'x', { id: 'rn1' }] }));
        expect(data.refundNotices).toEqual([{ id: 'rn1' }]);
        expect(data).not.toHaveProperty('disputes');
    });

    it('keeps a history record but not a field the page cannot print', () => {
        const payload = unavailablePayload({
            refundNotices: [{ id: 'rn1', amount: 5, reason: { text: 'r' } }],
            disputes: [{ id: 'd1', billName: ['n'], message: 'm', evidence: [null, { name: 'f', contentType: 7 }], userReview: 'x' }]
        });
        expect(admitPublicShare(payload).data).toMatchObject({ refundNotices: [{ id: 'rn1', amount: 5 }], disputes: [{ id: 'd1', message: 'm', evidence: [{}, { name: 'f' }] }] });
        expect(admitPublicShare(payload).data.refundNotices[0]).not.toHaveProperty('reason');
        expect(admitPublicShare(payload).data.disputes[0]).not.toHaveProperty('billName');
    });

    it('keeps earlier history, and no earlier amount, when a read fails', () => {
        const previous = availablePayload();
        const failed = admitPublicShare(null, previous);
        expect(failed.state).toBe(PUBLIC_MONEY.LOAD_FAILURE);
        expectNoMoney(failed.data);
        expect(failed.data).toMatchObject({ memberName: previous.memberName, refundNotices: previous.refundNotices, disputes: previous.disputes });
    });

    it('does not carry earlier history into a compatible response that omits it', () => {
        const { data } = admitPublicShare(without(unavailablePayload(), 'refundNotices'), availablePayload());
        expect(data).not.toHaveProperty('refundNotices');
    });
});
