// Public money payload vectors (#673), shared verbatim by frontend ESM and Node 24 CJS.
// `cases` is also what the page's check and the real ShareView are tested against.
const ALL = ['summary:read', 'paymentMethods:read', 'usageCharges:read', 'payments:read', 'disputes:create', 'disputes:read', 'refunds:read'];
const MONEY_KEYS = ['summary', 'linkedMembers', 'paymentSummary', 'serviceCredits', 'carriedItems', 'pendingCharges', 'paymentHistory', 'paymentMethods'];
const people = (linked = []) => [{ id: 1, name: 'Ada Moreau', linkedMembers: linked }, { id: 2, name: 'Kenji Moreau', linkedMembers: [] }, { id: 3, name: 'Other Person', linkedMembers: [] }];
const state = overrides => ({ familyMembers: people(), bills: [], payments: [], creditAdjustments: [], owedAdjustments: [], ...overrides });
const bill = (amount, members = [1], id = 'bill', billingFrequency = 'annual') => ({ id, name: 'Bill ' + id, amount, members, billingFrequency });
const owed = (id, amount, kind = 'carry_opening', status = 'carried_in', extra = {}) => ({ id, amount, kind, status, memberId: 1, ...extra });
const billed = (id, amount, extra) => owed(id, amount, 'usage_charge', 'billed', extra);
const deferred = (id, amount, extra) => owed(id, amount, 'usage_charge', 'deferred', { description: 'Charge ' + id, incurredDate: '2026-03-01', ...extra });
const sc = (id, amount, reason = id) => owed(id, amount, 'service_credit', 'active', { billId: 'bill', reason });
const pay = (id, amount, extra = {}) => ({ id, memberId: 1, amount, method: 'venmo', receivedAt: '2026-02-01T00:00:00.000Z', ...extra });
const refund = (id, amount, extra = {}) => ({ id, memberId: 1, amount, type: 'refund', status: 'recorded', ...extra });
const notice = (creditAdjustmentId, extra = {}) => ({ id: 'n-' + creditAdjustmentId, kind: 'refund_notice', memberId: 1, creditAdjustmentId, confirmation: 'not_received', resolution: null, ...extra });
const context = overrides => ({ memberId: 1, ownerId: 'owner1', year: { id: '2026', label: '2026', status: 'open' }, scopes: ALL, refundNotices: [], paymentMethods: [], ...overrides });

const P120 = { bills: [bill(100)], payments: [pay('p', 120)] };
const reversed = [pay('p', 120), pay('bad', 20, { reversed: true }), pay('undo', -20, { type: 'reversal', reversesPaymentId: 'bad' })];
// name, source, [I, B, T, P, R, N, balance] in dollars, context
const available = [
    ['annual $1.15 split two ways', { bills: [bill(1.15, [1, 2])] }, [0.58, 0, 0.58, 0, 0, 0, 0.58]],
    ['the same with +$0.01 opening', { bills: [bill(1.15, [1, 2])], owedAdjustments: [owed('o', 0.01)] }, [0.59, 0, 0.59, 0, 0, 0, 0.59]],
    ['the same with −$0.01 opening', { bills: [bill(1.15, [1, 2])], owedAdjustments: [owed('o', -0.01)] }, [0.57, 0, 0.57, 0, 0, 0, 0.57]],
    ['the same paid to the cent', { bills: [bill(1.15, [1, 2])], payments: [pay('p', 0.58)] }, [0.58, 0, 0.58, 0.58, 0, 0.58, 0]],
    ['the same paid one cent short', { bills: [bill(1.15, [1, 2])], payments: [pay('p', 0.57)] }, [0.58, 0, 0.58, 0.57, 0, 0.57, 0.01]],
    ['annual $1.13 split two ways', { bills: [bill(1.13, [1, 2])] }, [0.57, 0, 0.57, 0, 0, 0, 0.57]],
    ['two bills aggregated before rounding', { bills: [bill(0.01, [1, 2], 'a'), bill(1.14, [1, 2], 'b')] }, [0.58, 0, 0.58, 0, 0, 0, 0.58]],
    ['monthly $0.01 split eight ways', { bills: [bill(0.01, [1, 2, 3, 4, 5, 6, 7, 8], 'm', 'monthly')], owedAdjustments: [owed('o', 0.01)] }, [0.03, 0, 0.03, 0, 0, 0, 0.03]],
    ['$100 in thirds, −$100 opening', { familyMembers: people([2]), bills: [bill(100, [1, 2, 3])], owedAdjustments: [owed('o', -100)] }, [0, 0, 0, 0, 0, 0, -33.33]],
    ['$100 in thirds, −$20 opening', { familyMembers: people([2]), bills: [bill(100, [1, 2, 3])], owedAdjustments: [owed('o', -20)] }, [46.67, 0, 46.67, 0, 0, 0, 46.67]],
    ['unused carried credit', { bills: [bill(60)], owedAdjustments: [owed('o', -132)] }, [0, 0, 0, 0, 0, 0, -72]],
    ['unused carried credit, refunded', { bills: [bill(60)], owedAdjustments: [owed('o', -132)], creditAdjustments: [refund('r', 72)] }, [0, 0, 0, 0, 72, -72, 0]],
    ['unused carried credit pays a $50 charge', { bills: [bill(60)], owedAdjustments: [owed('o', -132), billed('b', 50)] }, [0, 50, 50, 0, 0, 0, -22]],
    ['unused carried credit against a $100 charge', { bills: [bill(60)], owedAdjustments: [owed('o', -132), billed('b', 100)] }, [0, 100, 100, 0, 0, 0, 28]],
    ['seed stamped by a pre-#688 rollover', { bills: [bill(60)], owedAdjustments: [owed('o', -132, 'carry_opening', 'carried_in', { carriedForwardTo: '2027' })] }, [0, 0, 0, 0, 0, 0, 0]],
    ['#620 sub-cent components', { familyMembers: people([2]), bills: [bill(100, [1, 2, 3])], payments: [pay('p', 0.002)], owedAdjustments: [owed('o', 0.001), sc('s', 0.004)] }, [66.67, 0, 66.67, 0, 0, 0, 66.67]],
    ['two half-cent Service Credits', { bills: [bill(1)], owedAdjustments: [sc('b', 0.005), sc('a', 0.005)] }, [0.99, 0, 0.99, 0, 0, 0, 0.99]],
    ['Service Credit excess over a net-zero opening', { bills: [bill(100)], owedAdjustments: [sc('s', 200), owed('a', 10), owed('b', -10)] }, [0, 0, 0, 0, 0, 0, 0]],
    ['Service Credit excess and carried credit', { bills: [bill(100)], owedAdjustments: [sc('s', 200), owed('o', -20)] }, [0, 0, 0, 0, 0, 0, -20]],
    ['A: billed charge beside a paid bill', { bills: [bill(100)], payments: [pay('p', 100)], owedAdjustments: [billed('b', 40)] }, [100, 40, 140, 100, 0, 100, 40]],
    ['A: bills floored before the billed charge', { bills: [bill(100)], owedAdjustments: [sc('s', 200), billed('b', 40)] }, [0, 40, 40, 0, 0, 0, 40]],
    ['B: refund equal to the credit', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 20, 100, 0]],
    ['B: refund above the credit', { ...P120, creditAdjustments: [refund('r', 30)] }, [100, 0, 100, 120, 30, 90, 10]],
    ['B: no refund', P120, [100, 0, 100, 120, 0, 120, -20]],
    ['B: carried forward', { ...P120, creditAdjustments: [refund('r', 20, { type: 'carry_forward' })] }, [100, 0, 100, 120, 20, 100, 0]],
    ['B: carried forward with a billed charge', { ...P120, creditAdjustments: [refund('r', 20, { type: 'carry_forward' })], owedAdjustments: [billed('b', 40)] }, [100, 40, 140, 120, 20, 100, 40]],
    ['B: reversal and refund each once', { bills: [bill(100)], payments: [pay('a', 120, { reversed: true }), pay('undo', -120, { type: 'reversal', reversesPaymentId: 'a' }), pay('p', 100)], creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 100, 20, 80, 20]],
    ['B: unresolved report in an open year', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 0, 120, -20], { refundNotices: [notice('r')] }],
    ['B: unresolved report in a settling year', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 0, 120, -20], { refundNotices: [notice('r')], year: { id: '2026', status: 'settling' } }],
    ['B: the same report after close', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 20, 100, 0], { refundNotices: [notice('r')], year: { id: '2026', status: 'closed' } }],
    ['B: the same report after archive', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 20, 100, 0], { refundNotices: [notice('r')], year: { id: '2026', status: 'archived' } }],
    ['B: resolved report', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 20, 100, 0], { refundNotices: [notice('r', { resolution: { type: 'dismissed' } })] }],
    ['B: cancelled disposition', { ...P120, creditAdjustments: [refund('r', 20, { status: 'cancelled' })] }, [100, 0, 100, 120, 0, 120, -20]],
    ['B: one refund reported, one confirmed', { bills: [bill(100)], payments: [pay('p', 130)], creditAdjustments: [refund('r', 20), refund('s', 10)] }, [100, 0, 100, 130, 10, 120, -20],
        { refundNotices: [notice('r'), notice('s', { confirmation: 'confirmed_by_member' })] }],
    ['a live payment beside a reversed pair', { bills: [bill(100)], payments: reversed }, [100, 0, 100, 120, 0, 120, -20]],
    ['signed half cents', { owedAdjustments: [owed('o', -0.005)], payments: [pay('p', 0.005)], creditAdjustments: [refund('r', 0.005)] }, [0, 0, 0, 0.01, 0.01, 0, -0.01]],
    ['exponent-form and negative-zero sources', { bills: [bill(1e-7)], payments: [pay('p', -0)], owedAdjustments: [owed('o', -0)] }, [0, 0, 0, 0, 0, 0, 0]],
    ['no records at all', {}, [0, 0, 0, 0, 0, 0, 0]],
    // An older year may never have stored a list or a status: the app loads them as empty and open (#676).
    ['no bills stored', { bills: undefined, payments: [pay('p', 5)] }, [0, 0, 0, 5, 0, 5, -5]],
    ['no payments stored', { bills: [bill(100)], payments: undefined }, [100, 0, 100, 0, 0, 0, 100]],
    ['no refunds stored', { ...P120, creditAdjustments: undefined }, [100, 0, 100, 120, 0, 120, -20]],
    ['no owed adjustments stored', { bills: [bill(100)], owedAdjustments: undefined }, [100, 0, 100, 0, 0, 0, 100]],
    ['no year status stored, which reopens a credit as an open year does', { ...P120, creditAdjustments: [refund('r', 20)] }, [100, 0, 100, 120, 0, 120, -20], { refundNotices: [notice('r')], year: { id: '2026' } }]
].map(([name, source, money, extra]) => ({ name, source: state(source), context: context(extra), money }));

const bad = value => ({ payments: [pay('p', value)] });
const tooBig = 60000000000000;
// Every way a complete projection can fail, with no money and no reason in the result.
const unavailable = [
    ...['1', NaN, Infinity, null, undefined, true].map(value => ['a payment of ' + String(value) + ' (' + typeof value + ')', bad(value)]),
    ['a bill amount that is text', { bills: [bill('100')] }],
    ['a refund amount that is text', { creditAdjustments: [refund('r', '5')] }],
    ['a non-positive billed charge', { owedAdjustments: [billed('b', 0)] }],
    ['an invalid deferred charge', { owedAdjustments: [deferred('d', '5')] }],
    ['an unmatched reversal', { payments: [pay('undo', -5, { type: 'reversal', reversesPaymentId: 'gone' })] }],
    ['a duplicate payment id', { payments: [pay('p', 1), pay('p', 1)] }],
    ['a seed that disagrees with its items', { owedAdjustments: [owed('o', 5, 'carry_opening', 'carried_in', { items: [{ sourceId: 'x', kind: 'usage_charge', amount: 4 }] })] }],
    ['an infeasible allocation', { owedAdjustments: ['A', 'B'].map(id => owed(id, 0.006, 'carry_opening', 'carried_in', { items: [{ sourceId: id, kind: 'usage_charge', amount: 0.01 }] })) }],
    ['an unsafe total', { bills: [bill(tooBig)], owedAdjustments: [owed('o', tooBig)] }],
    ['cents that dollars cannot state', { payments: [pay('p', 90071992547409.9), pay('q', 0.01)] }],
    // Present but not a list is malformed, unlike an absent field.
    ...['bills', 'payments', 'creditAdjustments', 'owedAdjustments'].flatMap(field => [null, {}, '', 0, false]
        .map(value => [field + ' stored as ' + JSON.stringify(value), { [field]: value }])),
    ...['familyMembers', 'bills', 'payments', 'creditAdjustments', 'owedAdjustments'].map(field => ['an empty record in ' + field, { [field]: [...state()[field], null] }]),
    // The authority would skip these, and the page would show amounts without them.
    ...['familyMembers', 'bills', 'payments', 'creditAdjustments', 'owedAdjustments'].map(field => ['a date as a record in ' + field, { [field]: [...state()[field], new Date(0)] }]),
    ['bill members that are not a list', { bills: [{ ...bill(100), members: '1' }] }],
    ['linked members that are not a list', { familyMembers: people({ 0: 2 }) }],
    ['notices that are not loaded', {}, { refundNotices: undefined }],
    ['notices that failed', {}, { refundNotices: null }],
    ['notices missing in a closed year', {}, { refundNotices: undefined, year: { id: '2026', status: 'closed' } }],
    ...['reopened', '', null, 0].map(status => ['the year status ' + JSON.stringify(status), {}, { year: { id: '2026', status } }])
].map(([name, source, extra]) => ({ name, source: state({ bills: [bill(100)], ...source }), context: context(extra) }));

// Every private field carries the word PRIVATE; every list has more than one shape of row.
const full = {
    name: 'every section',
    source: state({
        familyMembers: [{ id: 1, name: 'Ada Moreau', linkedMembers: [2], email: 'PRIVATE', phone: 'PRIVATE', avatar: 'PRIVATE', householdName: 'PRIVATE' },
            { id: 2, name: 'Kenji Moreau', linkedMembers: [], email: 'PRIVATE' }, { id: 3, name: 'PRIVATE', linkedMembers: [] }],
        bills: [{ ...bill(100.01, [1, 2, 3], 'net', 'monthly'), logo: 'https://PRIVATE.example/x.png', website: 'https://net.example', notes: 'PRIVATE', priceHistory: [{ amount: 'PRIVATE' }] },
            { ...bill(20, [2], 'tv'), logo: 'data:image/png;base64,AAAA', name: { nested: 'PRIVATE' } }, bill('PRIVATE', [3], 'PRIVATE')],
        payments: [pay('p1', 41.005, { note: 'PRIVATE' }), pay('p2', 41.005, { memberId: 2, receivedAt: '2026-05-01T00:00:00.000Z', method: { PRIVATE: 1 } }),
            pay('PRIVATE-original', 9, { reversed: true }), pay('PRIVATE-reversal', -9, { type: 'reversal', reversesPaymentId: 'PRIVATE-original' }), pay('PRIVATE-other', 1, { memberId: 3 })],
        creditAdjustments: [refund('PRIVATE-refund', 3, { reason: 'PRIVATE', method: 'PRIVATE' })],
        owedAdjustments: [
            { ...sc('PRIVATE-sc1', 1.005, 'Outage'), billId: 'net', basis: 'PRIVATE', calc: { from: 'PRIVATE' } },
            { ...sc('PRIVATE-sc2', 1.005, 'Outage'), billId: 'net', memberId: 2 }, { ...sc('PRIVATE-sc3', 2, { PRIVATE: 1 }), billId: 'gone' },
            owed('PRIVATE-seed', 7, 'carry_opening', 'carried_in', { fromYear: '2025', createdAt: 'PRIVATE', items: [
                { sourceId: 'PRIVATE-i1', kind: 'true_up', basis: 'price_change', memberId: 2, billName: 'Net', description: 'Price went up', amount: 11, calc: { PRIVATE: 1 }, trueUpId: 'PRIVATE' },
                { sourceId: 'PRIVATE-i2', kind: 'credit', basis: 'credit', memberId: 1, billName: null, description: 'Household credit', amount: -4, detail: [
                    { sourceId: 'PRIVATE-d1', memberId: 2, billName: 'Old', description: 'Ended early', amount: -3 }, { kind: 'unused', description: 'Unused 2024 credit', amount: -1 }] }] }),
            owed('PRIVATE-opaque', -2, 'carry_opening', 'carried_in', { memberId: 2, fromYear: '2025' }),
            billed('PRIVATE-billed', 12.5, { description: 'PRIVATE', chargeNoticeId: 'PRIVATE' }),
            deferred('d2', 0.005, { incurredDate: '2026-04-01', calc: { PRIVATE: 1 } }), deferred('d1', 3, { description: { PRIVATE: 1 } }), deferred('PRIVATE-linked', 0.005, { memberId: 2 })]
    }),
    context: context({
        refundNotices: [notice('PRIVATE-none', { memberName: 'PRIVATE' })],
        paymentMethods: [{ id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@ada', enabled: true, preferred: true, qrCode: 'data:PRIVATE', account: { PRIVATE: 1 } },
            { id: 'pm2', type: 'zelle', label: { PRIVATE: 1 }, email: 'pay@example.com', enabled: true, hasQrCode: true }, { id: 'PRIVATE', label: 'PRIVATE', enabled: false }],
        history: { refundNotices: [{ id: 'rn1', memberId: 1, amount: 3, method: 'Venmo', reason: 'Overpaid', confirmation: null }], disputes: [{ id: 'dq1', billName: 'Net', status: 'open', message: 'Why?' }] }
    })
};

const freeze = value => {
    if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
};
/** Every [path, value] of a payload, containers included. */
const walk = (value, path = '') => [[path, value], ...(value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => walk(child, path + (Array.isArray(value) ? '[]' : '.' + key))) : [])];

module.exports = function publicMoneyVectors(api, { describe, it, assert }) {
    const { buildPublicMoneyPayload: build, publicMoneyDigestInput: digest, projectHouseholdMoney, toExactCents: cents } = api;
    const serialize = ({ source, context }) => build(freeze(source), freeze(context));
    const withholds = (payload, context) => {
        const granted = scope => context.scopes.includes(scope);
        assert.deepEqual(payload, { memberName: 'Ada Moreau', memberId: 1, billingYearId: '2026', year: '2026', ownerId: 'owner1', scopes: context.scopes,
            moneyProjectionVersion: 1, financialState: 'unavailable',
            ...(context.history && granted('refunds:read') ? { refundNotices: context.history.refundNotices } : {}),
            ...(context.history && granted('disputes:read') ? { disputes: context.history.disputes } : {}) });
    };

    describe('public money payload (#673)', () => {
        for (const vector of available) {
            it('states ' + vector.name, () => {
                const payload = serialize(vector);
                assert.equal(payload.financialState, 'available');
                const { combinedAnnualTotal: I, usageChargesBilled: B, totalOwed: T, paymentsReceived: P, refundsAndCarryForwards: R, totalPaid: N, balanceRemaining: balance } = payload.paymentSummary;
                assert.deepEqual([I, B, T, P, R, N, balance], vector.money);
                // What the page can add up, with the unused carried credit as its own term.
                const U = payload.carriedItems ? payload.carriedItems.unusedCredit : 0;
                assert.equal(cents(T), cents(I) + cents(B));
                assert.equal(cents(N), cents(P) - cents(R));
                assert.equal(cents(balance), cents(T) - cents(N) - cents(U));
                walk(payload).forEach(([path, value]) => assert.equal(Object.is(value, -0) && !path.endsWith('canonicalAmount'), false, path));
            });
        }

        it('leaves a billed charge out of the monthly figure', () => {
            const payload = build(state({ bills: [bill(100)], owedAdjustments: [billed('b', 40)] }), context());
            assert.equal(payload.paymentSummary.combinedMonthlyTotal, 8.33);
        });

        for (const vector of unavailable) {
            it('withholds everything for ' + vector.name, () => {
                const history = { refundNotices: [{ id: 'rn1', amount: 5 }], disputes: [{ id: 'd1' }] };
                withholds(serialize({ ...vector, context: { ...vector.context, history } }), { ...vector.context, history });
                withholds(serialize({ ...vector, context: { ...vector.context, scopes: ['summary:read'], history } }), { ...vector.context, scopes: ['summary:read'], history });
            });
        }

        it('has no payload without the member or without members', () => {
            assert.equal(build(state(), context({ memberId: 99 })), null);
            assert.equal(build(state({ familyMembers: undefined }), context()), null);
            assert.equal(build(null, context()), null);
        });

        it('withholds one household only', () => {
            const source = state({ bills: [bill(100), bill(50, [3], 'other')], payments: [pay('p', 'bad')] });
            assert.equal(build(source, context()).financialState, 'unavailable');
            assert.equal(build(source, context({ memberId: 3 })).paymentSummary.totalOwed, 50);
        });

        it('states every row of a full household from allocated cents', () => {
            const payload = serialize(full);
            // G = 100.01 × 12 × 2/3 + 20 = 820.08, S = 4.01, O = 5.00, P = 82.01, R = 3.00, B = 12.50
            assert.deepEqual(payload.paymentSummary, { combinedAnnualTotal: 821.07, combinedMonthlyTotal: 68.42, usageChargesBilled: 12.5, totalOwed: 833.57,
                paymentsReceived: 82.01, refundsAndCarryForwards: 3, totalPaid: 79.01, balanceRemaining: 754.56 });
            const net = { billId: 'net', name: 'Bill net', logo: '', website: 'https://net.example', monthlyAmount: 100.01, billingFrequency: 'monthly', canonicalAmount: 100.01, splitCount: 3, monthlyShare: 33.34, annualShare: 400.04 };
            assert.deepEqual(payload.summary, { name: 'Ada Moreau', memberId: 1, monthlyTotal: 33.34, annualTotal: 400.04, bills: [net] });
            assert.deepEqual(payload.linkedMembers, [{ name: 'Kenji Moreau', memberId: 2, monthlyTotal: 35, annualTotal: 420.04, bills: [net,
                { billId: 'tv', name: '', logo: 'data:image/png;base64,AAAA', website: '', monthlyAmount: 1.67, billingFrequency: 'annual', canonicalAmount: 20, splitCount: 1, monthlyShare: 1.67, annualShare: 20 }] }]);
            assert.deepEqual(payload.serviceCredits, { total: 4.01, items: [{ reason: 'Outage', billName: 'Bill net', amount: 2.01 }, { reason: '', billName: '', amount: 2 }] });
            assert.deepEqual(payload.carriedItems, { fromYear: '2025', notApplied: 0, remainingCredit: 0, unusedCredit: 0, total: 5, items: [
                { memberId: 2, memberName: 'Kenji Moreau', kind: 'true_up', basis: 'price_change', billName: 'Net', description: 'Price went up', amount: 11, detail: [] },
                { memberId: 1, memberName: 'Ada Moreau', kind: 'credit', basis: 'credit', billName: null, description: 'Household credit', amount: -4, detail: [
                    { memberId: 2, memberName: 'Kenji Moreau', kind: 'service_credit', basis: null, billName: 'Old', description: 'Ended early', amount: -3 },
                    { memberId: null, memberName: null, kind: 'unused', basis: null, billName: null, description: 'Unused 2024 credit', amount: -1 }] },
                { kind: 'legacy', description: 'Carried from 2025', amount: -2 }] });
            // The household's 3.01 of deferred cents is allocated before this member's rows are picked.
            assert.deepEqual(payload.pendingCharges, { count: 2, total: 3, charges: [
                { id: 'd1', description: '', amount: 3, incurredDate: '2026-03-01', runningTotal: 3 }, { id: 'd2', description: 'Charge d2', amount: 0, incurredDate: '2026-04-01', runningTotal: 3 }] });
            assert.deepEqual(payload.paymentHistory, { count: 2, payments: [
                { id: 'p2', date: '2026-05-01T00:00:00.000Z', amount: 41, method: 'other' }, { id: 'p1', date: '2026-02-01T00:00:00.000Z', amount: 41.01, method: 'venmo' }] });
            const empty = { name: '', email: '', phone: '', address: '', handle: '', url: '', instructions: '' };
            assert.deepEqual(payload.paymentMethods, [{ ...empty, id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@ada', enabled: true, preferred: true, hasQrCode: true },
                { ...empty, id: 'pm2', type: 'zelle', label: '', email: 'pay@example.com', enabled: true, preferred: false, hasQrCode: true }]);
        });

        it('gives tied half cents to the lowest id whatever the record order', () => {
            const rows = [sc('b', 0.005), sc('a', 0.005)];
            for (const owedAdjustments of [rows, [...rows].reverse()]) {
                const { items } = build(state({ bills: [bill(1)], owedAdjustments }), context()).serviceCredits;
                assert.deepEqual(Object.fromEntries(items.map(item => [item.reason, item.amount])), { a: 0.01, b: 0 });
            }
        });

        it('keeps the floor remainder and the unused credit apart', () => {
            const { carriedItems } = build(state({ bills: [bill(100)], owedAdjustments: [sc('s', 200), owed('o', -20)] }), context());
            assert.deepEqual([carriedItems.notApplied, carriedItems.unusedCredit, carriedItems.remainingCredit], [120, 20, 20]);
            const paysCharge = build(state({ bills: [bill(60)], owedAdjustments: [owed('o', -132), billed('b', 50)] }), context()).carriedItems;
            assert.deepEqual([paysCharge.notApplied, paysCharge.unusedCredit, paysCharge.remainingCredit], [72, 72, 22]);
        });

        it('keeps a carry whose items cancel out', () => {
            const items = [{ sourceId: 'x', kind: 'usage_charge', amount: 10 }, { sourceId: 'y', kind: 'true_up', amount: -10 }];
            const { carriedItems } = build(state({ bills: [bill(100)], owedAdjustments: [owed('o', 0, 'carry_opening', 'carried_in', { items })] }), context());
            assert.equal(carriedItems.total, 0);
            assert.deepEqual(carriedItems.items.map(item => item.amount), [10, -10]);
        });

        it('counts repeated, unknown and text assignments as the authority does', () => {
            for (const members of [[1, 1, 99], ['1', 2], [1, 2, 3]]) {
                const source = state({ familyMembers: people([2, 77]), bills: [bill(100, members)] });
                const payload = build(source, context());
                const lines = [payload.summary, ...payload.linkedMembers].flatMap(member => member.bills);
                const share = lines.reduce((total, line) => total + line.canonicalAmount / line.splitCount, 0);
                assert.equal(cents(Number(share.toFixed(6))), projectHouseholdMoney(source, source.familyMembers[0]).G);
            }
        });

        it('grants each section by its own scope', () => {
            const sections = { 'summary:read': ['summary', 'linkedMembers', 'paymentSummary', 'serviceCredits', 'carriedItems'], 'paymentMethods:read': ['paymentMethods'],
                'paymentLinks:read': ['paymentMethods'], 'usageCharges:read': ['pendingCharges'], 'payments:read': ['paymentHistory'], 'refunds:read': ['refundNotices'], 'disputes:read': ['disputes'], 'disputes:create': [] };
            const keys = [...MONEY_KEYS, 'refundNotices', 'disputes'];
            for (const [scope, expected] of Object.entries(sections)) {
                const payload = build(full.source, { ...full.context, scopes: [scope] });
                assert.equal(payload.financialState, 'available');
                assert.deepEqual(keys.filter(key => key in payload).sort(), [...expected].sort(), scope);
            }
            const none = build(full.source, { ...full.context, scopes: undefined });
            assert.deepEqual(keys.filter(key => key in none), []);
        });

        it('reads the household notices without disclosing them', () => {
            const source = state({ ...P120, creditAdjustments: [refund('r', 20)] });
            const payload = build(source, context({ refundNotices: [notice('r')], scopes: ['summary:read'] }));
            assert.equal(payload.paymentSummary.balanceRemaining, -20);
            assert.equal('refundNotices' in payload, false);
        });

        it('lets nothing private out, in any state', () => {
            const held = { ...full, source: { ...full.source, payments: [...full.source.payments, pay('PRIVATE-bad', 'PRIVATE')] } };
            const fields = new Set();
            for (const vector of [full, held]) {
                for (const [path, value] of walk(serialize(vector))) {
                    assert.doesNotMatch(path, /PRIVATE|digest|hold|cause|source|provenance|tieKey|cents|projectedAt|protocol|calc|note$/i);
                    if (typeof value === 'string') assert.doesNotMatch(value, /PRIVATE|INVALID|share-cache-admission/, path);
                    assert.equal(['string', 'number', 'boolean', 'object'].includes(typeof value), true, path);
                    fields.add(path.replace(/\[\]/g, ''));
                }
            }
            // A new public field must be added here on purpose.
            const rows = (prefix, list) => list.split(' ').map(field => prefix + '.' + field);
            const summary = prefix => [...rows(prefix, 'name memberId monthlyTotal annualTotal bills'),
                ...rows(prefix + '.bills', 'billId name logo website monthlyAmount billingFrequency canonicalAmount splitCount monthlyShare annualShare')];
            assert.deepEqual([...fields].sort(), ['', ...rows('', 'memberName memberId billingYearId year ownerId scopes moneyProjectionVersion financialState'), ...MONEY_KEYS.map(key => '.' + key),
                ...summary('.summary'), ...summary('.linkedMembers'),
                ...rows('.paymentSummary', 'combinedAnnualTotal combinedMonthlyTotal usageChargesBilled totalOwed paymentsReceived refundsAndCarryForwards totalPaid balanceRemaining'),
                ...rows('.serviceCredits', 'total items'), ...rows('.serviceCredits.items', 'reason billName amount'),
                ...rows('.carriedItems', 'fromYear notApplied remainingCredit unusedCredit total items'),
                ...rows('.carriedItems.items', 'memberId memberName kind basis billName description amount detail'), ...rows('.carriedItems.items.detail', 'memberId memberName kind basis billName description amount'),
                ...rows('.pendingCharges', 'charges total count'), ...rows('.pendingCharges.charges', 'id description amount incurredDate runningTotal'),
                ...rows('.paymentHistory', 'payments count'), ...rows('.paymentHistory.payments', 'id date amount method'),
                ...rows('.paymentMethods', 'id enabled preferred hasQrCode type label name email phone address handle url instructions'),
                '.refundNotices', ...rows('.refundNotices', 'id memberId amount method reason confirmation'), '.disputes', ...rows('.disputes', 'id billName status message')].sort());
        });
    });

    describe('public payload digest input (#673)', () => {
        const envelope = (extra = {}) => ({ ...structuredClone(serialize(full)), expiresAt: null, revoked: false, ...extra });
        const held = () => ({ ...envelope(), ...Object.fromEntries(MONEY_KEYS.map(key => [key, undefined])) });
        const dropUndefined = value => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
        const reorder = value => Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).reverse().map(([key, field]) => [key, reorder(field)])) : value;
        const at = (root, path) => path.reduce((node, key) => node[key], root);
        const places = (value, path = []) => value && typeof value === 'object'
            ? Object.keys(value).flatMap(key => [[...path, key], ...places(value[key], [...path, key])]) : [];
        const excluded = ['paymentMethods', 'accessCount', 'lastAccessedAt', 'updatedAt'];

        it('has one exact canonical form', () => {
            const minimal = { memberName: 'Ada "A"', memberId: 1, billingYearId: '2026', year: '2026', ownerId: 'o', scopes: ['b', 'a'], moneyProjectionVersion: 1,
                financialState: 'available', pendingCharges: { total: 0.1, count: 0, charges: [] }, expiresAt: new Date(1500), revoked: false };
            assert.equal(digest(minimal), ['share-cache-admission/v1', 'billingYearId="2026"', 'carriedItems=absent', 'disputes=absent', 'expiresAt=time(1,500000000)',
                'financialState="available"', 'linkedMembers=absent', 'memberId=1', 'memberName="Ada \\"A\\""', 'moneyProjectionVersion=1', 'ownerId="o"', 'paymentHistory=absent',
                'paymentSummary=absent', 'pendingCharges={"charges":[],"count":0,"total":0.1}', 'refundNotices=absent', 'revoked=false', 'scopes=["a","b"]', 'serviceCredits=absent',
                'summary=absent', 'year="2026"'].join('\n'));
        });

        it('ignores key order and scope order, but not row order', () => {
            const original = envelope();
            assert.equal(digest(reorder(original)), digest(original));
            assert.equal(digest({ ...original, scopes: [...original.scopes].reverse() }), digest(original));
            for (const path of places(original).filter(path => Array.isArray(at(original, path)) && at(original, path).length > 1 && !['scopes', 'paymentMethods'].includes(path[0]))) {
                const moved = envelope();
                at(moved, path).reverse();
                assert.notEqual(digest(moved), digest(original), path.join('.'));
            }
        });

        it('changes with every value and with every absence', () => {
            const original = envelope();
            const base = digest(original);
            const seen = new Map([[base, 'original']]);
            const bound = places(original).filter(path => !excluded.includes(path[0]));
            assert.ok(bound.length > 120, String(bound.length));
            for (const path of bound) {
                const value = at(original, path);
                const changes = [typeof value === 'number' ? value + 0.01 : typeof value === 'boolean' ? !value : typeof value === 'string' ? value + ' ' : { changed: true }];
                for (const other of [null, '', 0]) if (value !== other) changes.push(other);
                for (const change of [...changes, 'remove']) {
                    const edited = envelope();
                    const parent = at(edited, path.slice(0, -1));
                    if (change !== 'remove') parent[path.at(-1)] = change;
                    else if (Array.isArray(parent)) parent.splice(Number(path.at(-1)), 1);
                    else delete parent[path.at(-1)];
                    assert.notEqual(digest(edited), base, path.join('.') + ' -> ' + JSON.stringify(change));
                }
            }
            // Absent, null, empty and zero are four different things.
            for (const key of ['carriedItems', 'serviceCredits']) {
                const variants = ['absent', null, '', 0, [], {}].map(value => { const edited = envelope(); if (value === 'absent') delete edited[key]; else edited[key] = value; return digest(edited); });
                variants.forEach(text => { assert.equal(seen.has(text), false, key); seen.set(text, key); });
            }
        });

        it('excludes exactly four fields', () => {
            const original = envelope();
            for (const key of excluded) {
                const edited = { ...original, [key]: { any: ['value', undefined, NaN] } };
                assert.equal(digest(edited), digest(original), key);
                delete edited[key];
                assert.equal(digest(edited), digest(original), key);
            }
            for (const key of ['holds', 'sourceDigest', 'projectedAt', 'hasQrCode', 'paymentLinks']) assert.throws(() => digest({ ...original, [key]: null }), { code: 'INVALID_ENVELOPE' });
        });

        it('separates a hold from available money, and refuses what it cannot state', () => {
            const unavailableEnvelope = { ...dropUndefined(held()), financialState: 'unavailable' };
            assert.notEqual(digest(unavailableEnvelope), digest(envelope()));
            assert.match(digest(unavailableEnvelope), /^summary=absent$/m);
            for (const value of [undefined, NaN, Infinity, 1n, () => 1, Symbol('x'), new Map(), new Date(NaN), { toDate() {} }, [undefined], { deep: undefined }]) {
                assert.throws(() => digest(envelope({ summary: value })), { code: 'INVALID_ENVELOPE' }, String(typeof value));
            }
        });

        it('reads an expiry the same as a Date and as a Firestore Timestamp, to the nanosecond', () => {
            class Timestamp { constructor(seconds, nanoseconds) { Object.assign(this, { seconds, nanoseconds }); } toDate() { return new Date(this.seconds * 1000 + this.nanoseconds / 1e6); } }
            const date = digest(envelope({ expiresAt: new Date(1798761600123) }));
            assert.equal(digest(envelope({ expiresAt: new Timestamp(1798761600, 123000000) })), date);
            assert.notEqual(digest(envelope({ expiresAt: new Timestamp(1798761600, 123000001) })), date);
            assert.notEqual(digest(envelope({ expiresAt: null })), date);
        });

        it('keeps numbers as they are', () => {
            const total = value => digest(envelope({ pendingCharges: { total: value, count: 0, charges: [] } }));
            assert.notEqual(total(0.30000000000000004), total(0.3));
            assert.match(total(0.30000000000000004), /"total":0\.30000000000000004/);
        });
    });
};
module.exports.cases = { available: [...available, full], unavailable };
