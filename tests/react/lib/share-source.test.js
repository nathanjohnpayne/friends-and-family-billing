import { beforeEach, describe, expect, it } from 'vitest';
import { boundNotices, buildShareDocument, changeReadNotices, currentNotices, failNoticeRead, finishNoticeRead,
    forgetNoticeRead, startNoticeRead } from '@/lib/share-source.js';
import { buildPublicShareData, buildShareScopes } from '@/lib/share.js';
import { buildPublicMoneyPayload } from '@/lib/household-money.js';

const notReceived = { id: 'n1', kind: 'refund_notice', memberId: 1, confirmation: 'not_received', creditAdjustmentId: 'c1' };

beforeEach(() => forgetNoticeRead());

describe('the read state of a year\'s Refund Notices (#674)', () => {
    it('keeps missing, loading, failed, empty and loaded reads apart', () => {
        const missing = currentNotices('u1', '2026');
        const read = startNoticeRead('u1', '2026');
        const loading = currentNotices('u1', '2026');
        failNoticeRead(read);
        const failed = currentNotices('u1', '2026');
        finishNoticeRead(startNoticeRead('u1', '2026'), []);
        const empty = currentNotices('u1', '2026');
        finishNoticeRead(startNoticeRead('u1', '2026'), [notReceived]);
        const loaded = currentNotices('u1', '2026');

        expect([missing, loading, failed, empty, loaded].map(row => row.state)).toEqual(['missing', 'loading', 'error', 'ready', 'ready']);
        for (const unread of [missing, loading, failed]) expect(unread).not.toHaveProperty('notices');
        expect(empty.notices).toEqual([]);
        expect(loaded.notices).toEqual([notReceived]);
    });

    it('binds a read to its owner and year', () => {
        finishNoticeRead(startNoticeRead('u1', '2026'), [notReceived]);
        expect(currentNotices('u1', '2025').state).toBe('missing');
        expect(currentNotices('u2', '2026').state).toBe('missing');
        expect(currentNotices('u1', '2026').state).toBe('ready');
    });

    it('drops the result or failure of an earlier read of the same year', () => {
        const first = startNoticeRead('u1', '2026');
        finishNoticeRead(startNoticeRead('u1', '2026'), [notReceived]);
        finishNoticeRead(first, []);
        expect(currentNotices('u1', '2026').notices).toEqual([notReceived]);
        failNoticeRead(first);
        expect(currentNotices('u1', '2026').state).toBe('ready');
    });

    it('drops a read still in progress when the account changes', () => {
        const read = startNoticeRead('u1', '2026');
        forgetNoticeRead();
        finishNoticeRead(read, [notReceived]);
        expect(currentNotices('u1', '2026').state).toBe('missing');
    });

    it('applies a saved change only to a loaded list of that owner and year, and not to a source already taken', () => {
        const resolve = list => list.map(row => ({ ...row, resolution: { type: 'dismissed' } }));
        const failed = startNoticeRead('u1', '2026');
        changeReadNotices('u1', '2026', resolve);
        expect(currentNotices('u1', '2026').state).toBe('loading');
        failNoticeRead(failed);
        changeReadNotices('u1', '2026', resolve);
        expect(currentNotices('u1', '2026').state).toBe('error');

        finishNoticeRead(startNoticeRead('u1', '2026'), [notReceived]);
        const taken = currentNotices('u1', '2026');
        changeReadNotices('u1', '2025', resolve);
        expect(currentNotices('u1', '2026')).toBe(taken);
        changeReadNotices('u1', '2026', resolve);
        expect(currentNotices('u1', '2026').notices[0].resolution).toEqual({ type: 'dismissed' });
        expect(taken.notices).toEqual([notReceived]);
    });

    it('gives a writer no list for another owner or year, for none, or for a bare array', () => {
        finishNoticeRead(startNoticeRead('u1', '2026'), []);
        const taken = currentNotices('u1', '2026');
        expect(boundNotices(taken, 'u1', '2026')).toBe(taken);
        for (const [notices, owner, year] of [[taken, 'u2', '2026'], [taken, 'u1', '2025'], [undefined, 'u1', '2026'], [null, 'u1', '2026'], [[], 'u1', '2026']]) {
            expect(boundNotices(notices, owner, year)).toEqual({ state: 'missing', ownerId: owner, yearId: year });
        }
    });
});

describe('the producer seam (#674)', () => {
    const source = {
        familyMembers: [{ id: 1, name: 'Ana', linkedMembers: [] }],
        bills: [{ id: 'b1', name: 'Internet', amount: 100, billingFrequency: 'annual', members: [1] }],
        payments: [{ id: 'p1', memberId: 1, amount: 130, method: 'cash', receivedAt: '2026-02-01' }],
        creditAdjustments: [{ id: 'c1', memberId: 1, amount: 30, type: 'refund', status: 'recorded' }],
        owedAdjustments: [],
        activeYear: { id: '2026', label: '2026', status: 'open' },
        settings: { paymentMethods: [{ id: 1, type: 'venmo', label: 'Venmo', enabled: true }] }
    };
    const scopes = buildShareScopes(true, true);
    const states = {
        missing: () => {},
        loading: () => { startNoticeRead('u1', '2026'); },
        error: () => { failNoticeRead(startNoticeRead('u1', '2026')); },
        empty: () => { finishNoticeRead(startNoticeRead('u1', '2026'), []); },
        loaded: () => { finishNoticeRead(startNoticeRead('u1', '2026'), [notReceived]); }
    };

    it.each(Object.keys(states))('builds the same legacy document with %s notices', state => {
        states[state]();
        const document = buildShareDocument({ ...source, refundNotices: currentNotices('u1', '2026') },
            { ownerId: 'u1', memberId: 1, scopes, refundNotices: currentNotices('u1', '2026') });
        expect(document).toStrictEqual(buildPublicShareData(source.familyMembers, source.bills, source.payments, 1, scopes, 'u1',
            source.activeYear, source.settings, source.owedAdjustments, source.creditAdjustments));
        expect(document).not.toHaveProperty('moneyProjectionVersion');
        expect(document).not.toHaveProperty('financialState');
    });

    // The call #676 makes here: the source has to supply every argument, and unread notices withhold the money.
    it.each([['missing', undefined], ['loading', undefined], ['error', undefined], ['empty', 100], ['loaded', 130]])(
        'holds all that buildPublicMoneyPayload needs, with %s notices', (state, netPaid) => {
            states[state]();
            const { notices } = boundNotices(currentNotices('u1', '2026'), 'u1', '2026');
            const payload = buildPublicMoneyPayload(source, { memberId: 1, ownerId: 'u1', year: source.activeYear, scopes,
                refundNotices: notices, paymentMethods: source.settings.paymentMethods });
            expect(payload.financialState).toBe(netPaid === undefined ? 'unavailable' : 'available');
            expect(payload.paymentSummary?.totalPaid).toBe(netPaid);
        });
});
