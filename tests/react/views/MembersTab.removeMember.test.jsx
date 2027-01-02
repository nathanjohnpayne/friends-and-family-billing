/**
 * A member with money on record stays in the year (#764). The Members tab, the real
 * useBillingData hook and the real BillingYearService, loading from and saving to a
 * Firestore mocked at the SDK boundary, so every assertion can read the stored document.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const db = vi.hoisted(() => ({ store: {}, commits: [] }));

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {}, auth: {} }));
vi.mock('firebase/storage', () => ({}));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: (_auth, cb) => { cb({ uid: 'user-1', email: 'admin@example.com' }); return () => {}; },
    signOut: vi.fn()
}));
vi.mock('firebase/firestore', () => ({
    doc: (_db, ...segments) => ({ path: segments.join('/') }),
    collection: (_db, ...segments) => ({ path: segments.join('/') }),
    query: ref => ref,
    where: () => null,
    orderBy: () => null,
    getDoc: async ref => ({ exists: () => !!db.store[ref.path], data: () => structuredClone(db.store[ref.path]) }),
    getDocs: async ref => ({ docs: Object.keys(db.store)
        .filter(key => key.startsWith(ref.path + '/') && !key.slice(ref.path.length + 1).includes('/'))
        .map(key => ({ id: key.slice(ref.path.length + 1), data: () => structuredClone(db.store[key]) })) }),
    setDoc: async (ref, data) => { db.store[ref.path] = { ...db.store[ref.path], ...data }; },
    runTransaction: async (_db, fn) => {
        const writes = [];
        const result = await fn({
            get: async ref => ({ exists: () => !!db.store[ref.path], data: () => structuredClone(db.store[ref.path]) }),
            set: (ref, data) => writes.push([ref.path, data])
        });
        for (const [path, data] of writes) { db.store[path] = structuredClone(data); db.commits.push(structuredClone(data)); }
        return result;
    },
    serverTimestamp: () => 'server-time'
}));

import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import { BillingYearService } from '@/lib/BillingYearService.js';
import { buildCarryForward, calculateSettlementMetrics, getHouseholdFinancials } from '@/lib/calculations.js';
import { getYearFinancialAvailability } from '@/lib/financial-availability.js';
import { findRemovalBlock } from '@/lib/member-removal.js';
import { buildInvoiceBody, getInvoiceSummaryContext } from '@/lib/invoice.js';
import { buildPublicShareData } from '@/lib/share.js';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import MembersTab from '@/app/views/Manage/MembersTab.jsx';
import DashboardView from '@/app/views/Dashboard/DashboardView.jsx';

const YEAR = 'users/user-1/billingYears/2026';
const ADA = 1, TOBI = 2, SAM = 3, ROSA = 4;
const member = (id, name, linkedMembers = []) => ({ id, name, email: '', phone: '', avatar: '', linkedMembers, paymentReceived: 0 });
const MEMBERS = [member(ADA, 'Ada Okafor', [TOBI]), member(TOBI, 'Tobi Okafor'), member(SAM, 'Sam Whitfield'), member(ROSA, 'Rosa Delgado')];
const bill = (id, name, amount, members) => ({ id, name, amount, billingFrequency: 'annual', members, logo: '', website: '' });
const BILLS = [bill(101, 'Northline Mobile', 120, [ADA, TOBI, SAM, ROSA]), bill(102, 'Harbor Storage', 60, [SAM]), bill(103, 'Alder Music', 90, [ADA, ROSA])];
const payment = (id, memberId, amount, extra = {}) => ({ id, memberId, amount, method: 'cash', note: '', receivedAt: '2026-02-01T00:00:00.000Z', ...extra });
const reversedPair = (id, memberId, amount) => [payment(id, memberId, amount, { reversed: true }),
    payment(id + '-r', memberId, -amount, { type: 'reversal', reversesPaymentId: id })];
const charge = (status, amount = 12, memberId = SAM) => ({ id: 'u-' + status + memberId, memberId, kind: 'usage_charge', amount, description: 'Roaming', status });
const credit = (status, amount = 5, memberId = SAM) => ({ id: 'c-' + status + memberId, memberId, billId: 101, kind: 'service_credit', amount, reason: 'Outage', status });
const refund = (status, memberId = SAM) => ({ id: 'r-' + status, memberId, type: 'refund', amount: 20, method: 'cash', reason: 'Overpaid', status });
const opening = (memberId, amount, extra = {}) => ({ id: 'coadj_2025_' + memberId, memberId, kind: 'carry_opening', status: 'carried_in', fromYear: '2025', amount, ...extra });
/** Ada's household balance from a reviewed rollover: one line is Tobi's. */
const householdOpening = opening(ADA, 15, { items: [
    { sourceId: 'x1', kind: 'usage_charge', memberId: ADA, amount: 5, description: 'Setup' },
    { sourceId: 'x2', kind: 'usage_charge', memberId: TOBI, amount: 10, description: 'Roaming' }
] });

let user;
async function open(year = {}) {
    db.store = {
        'users/user-1': { activeBillingYear: '2026' },
        [YEAR]: { label: '2026', status: 'open', createdAt: 'created', rev: 1, lastWriteId: 'w-1', payments: [], creditAdjustments: [], owedAdjustments: [],
            billingEvents: [], settings: { emailMessage: '', paymentLinks: [], paymentMethods: [] }, familyMembers: MEMBERS, bills: BILLS, ...structuredClone(year) }
    };
    db.commits = [];
    Object.assign(service, new BillingYearService());
    const view = render(<AuthProvider><ToastProvider><MembersTab /></ToastProvider></AuthProvider>);
    await screen.findByText(/2026/);
    return view;
}
async function ask(name) {
    await user.click(screen.getByRole('button', { name: 'Actions for ' + name }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove member…' }));
    return screen.getByRole('dialog');
}
const press = name => user.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const rows = list => within(screen.getByRole('list', { name: list })).getAllByRole('listitem').map(li => li.textContent);
const stored = () => db.store[YEAR];
const saved = () => waitFor(() => expect(db.commits).toHaveLength(1));
const STAYS_ONE = 'The app can’t undo this record on its own, so Sam stays in 2026.';
const STAYS_MANY = 'The app can’t undo all of these records on their own, so Sam stays in 2026.';
const REVERSE = 'If the money did arrive, keep Sam in 2026. If it was recorded by mistake, open Sam’s card on the Dashboard, choose Payment history and reverse every payment. Sam can be removed after that.';

beforeEach(() => { user = userEvent.setup(); });
afterEach(() => vi.restoreAllMocks());

describe('a member with money on record is kept', () => {
    it.each([
        ['a payment', { payments: [payment('p', SAM, 20)] }, ['1 payment$20.00'], REVERSE],
        ['a payment and a reversed one', { payments: [...reversedPair('q', SAM, 9), payment('p', SAM, 1000.5), payment('p2', SAM, 1)] }, ['2 payments$1,001.50'], REVERSE],
        ['a zero payment', { payments: [payment('p', SAM, 0)] }, ['1 payment$0.00'], REVERSE],
        ['a deferred Usage Charge', { owedAdjustments: [charge('deferred')] }, ['1 usage charge$12.00'], STAYS_ONE],
        ['a billed Usage Charge', { owedAdjustments: [charge('billed')] }, ['1 usage charge$12.00'], STAYS_ONE],
        ['a charge already carried to the next year', { owedAdjustments: [charge('carried_forward')] }, ['1 usage charge$12.00'], STAYS_ONE],
        ['an active Service Credit', { owedAdjustments: [credit('active')] }, ['1 service credit$5.00'], STAYS_ONE],
        ['a refund', { creditAdjustments: [refund('recorded')] }, ['1 refund$20.00'], STAYS_ONE],
        ['a credit carried to the next year', { creditAdjustments: [{ ...refund('recorded'), type: 'carry_forward' }] }, ['1 credit carried to the next year$20.00'], STAYS_ONE],
        ['an opening credit', { owedAdjustments: [opening(SAM, -30)] }, ['1 balance carried in from the year before$30.00 credit'], STAYS_ONE],
        ['an opening charge', { owedAdjustments: [opening(SAM, 30)] }, ['1 balance carried in from the year before$30.00 owed'], STAYS_ONE],
        ['a row of an unknown kind', { owedAdjustments: [{ ...charge('deferred'), kind: 'constructor' }] }, ['1 other record$12.00'], STAYS_ONE],
        ['a voided row of an unknown kind', { owedAdjustments: [{ ...charge('voided'), kind: 'future_charge' }] }, ['1 other record$12.00'], STAYS_ONE],
        ['a cancelled credit of an unknown type', { creditAdjustments: [{ ...refund('cancelled'), type: 'future_credit' }] }, ['1 other record$20.00'], STAYS_ONE],
        ['a charge row with a payment’s kind', { owedAdjustments: [{ ...charge('deferred'), kind: 'payment' }] }, ['1 other record$12.00'], STAYS_ONE],
        ['a charge of an unknown status', { owedAdjustments: [charge('paused')] }, ['1 usage charge$12.00'], STAYS_ONE],
        ['a charge whose amount is missing', { owedAdjustments: [charge('deferred', undefined)].map(({ amount: _amount, ...row }) => row) }, ['1 usage chargeamount unreadable'], STAYS_ONE],
        ['a payment marked reversed without its reversal', { payments: [payment('p', SAM, 20, { reversed: true })] }, ['Payment records that do not match up'], STAYS_MANY],
        ['a reversal of another amount', { payments: [reversedPair('p', SAM, 20)[0], { ...reversedPair('p', SAM, 20)[1], amount: -19 }] }, ['Payment records that do not match up'], STAYS_MANY],
        ['several kinds', { payments: [payment('p', SAM, 20)], owedAdjustments: [charge('deferred'), charge('billed'), credit('active')], creditAdjustments: [refund('recorded')] },
            ['1 payment$20.00', '2 usage charges$24.00', '1 service credit$5.00', '1 refund$20.00'], STAYS_MANY]
    ])('%s', async (_name, year, listed, nextStep) => {
        await open(year);
        const dialog = await ask('Sam Whitfield');
        expect(dialog).toHaveAccessibleName('Sam Whitfield can’t be removed');
        expect(rows('On record')).toEqual(listed);
        expect(dialog).toHaveTextContent(nextStep);
        expect(within(dialog).getAllByRole('button').map(b => b.textContent)).toEqual(['Close']);

        const before = service.getState();
        expect(() => service.removeMember(SAM)).toThrow('Sam Whitfield can’t be removed. On record for 2026: ');
        expect(() => service.removeMember(SAM)).toThrow(nextStep);
        expect(service.getState()).toBe(before);
        await press('Close');
        expect(screen.getByRole('button', { name: 'Actions for Sam Whitfield' })).toHaveFocus();
        expect(db.commits).toEqual([]);
    });

    it('keeps a member whose line is in the household’s carried balance, which sits on the contact', async () => {
        const year = { familyMembers: MEMBERS, bills: BILLS, payments: [], creditAdjustments: [], owedAdjustments: [householdOpening] };
        // Why: without Tobi the authority refuses the whole household's money.
        const without = { ...year, familyMembers: [{ ...MEMBERS[0], linkedMembers: [] }, ...MEMBERS.slice(2)] };
        expect(getHouseholdFinancials(year.familyMembers[0], year).ok).toBe(true);
        expect(getHouseholdFinancials(without.familyMembers[0], without).ok).toBe(false);

        await open(year);
        await ask('Tobi Okafor');
        expect(rows('On record')).toEqual(['1 balance carried in from the year before$10.00 owed']);
        expect(() => service.removeMember(TOBI)).toThrow('Tobi stays in 2026');
    });

    it('finds the member in the detail of a carried credit', () => {
        const seed = opening(ADA, -8, { items: [{ sourceId: 'k', kind: 'credit', memberId: ADA, amount: -8,
            detail: [{ sourceId: 'd1', memberId: TOBI, amount: -3 }, { kind: 'remainder', amount: -5 }] }] });
        expect(findRemovalBlock({ familyMembers: MEMBERS, owedAdjustments: [seed] }, TOBI).records)
            .toEqual([{ label: '1 balance carried in from the year before', amount: '$3.00 credit' }]);
        expect(findRemovalBlock({ familyMembers: MEMBERS, owedAdjustments: [{ ...seed, status: 'voided' }] }, TOBI)).toBeNull();

        // A line of their own counts too, and its own details are not added to it.
        const both = { ...seed, amount: -3, items: [...seed.items,
            { sourceId: 'x2', kind: 'usage_charge', memberId: TOBI, amount: 5, detail: [{ sourceId: 'd2', memberId: TOBI, amount: 5 }] }] };
        expect(findRemovalBlock({ familyMembers: MEMBERS, owedAdjustments: [both] }, TOBI).records)
            .toEqual([{ label: '1 balance carried in from the year before', amount: '$2.00 owed' }]);
    });
});

describe('the contact', () => {
    it.each([[[], 'then you can move or remove Ada.'],
        [[payment('p', ADA, 20)], 'then you can move Ada. They can’t be removed while they have money on record.']
    ])('is sent to pick another contact first', async (payments, text) => {
        await open({ payments });
        const dialog = await ask('Ada Okafor');
        expect(dialog).toHaveAccessibleName('Pick another contact first');
        expect(dialog).toHaveTextContent(text);
        expect(() => service.removeMember(ADA)).toThrow('Choose a new household contact for Ada Okafor’s household before removing them.');
    });
});

describe.each(['closed', 'archived'])('a %s year', status => {
    it('offers no removal, and the service refuses it', async () => {
        await open({ status });
        expect(screen.queryByRole('button', { name: 'Actions for Sam Whitfield' })).toBeNull();
        expect(() => service.removeMember(SAM)).toThrow('read-only');
        expect(db.commits).toEqual([]);
    });
});

describe('a member with nothing on record', () => {
    it('is removed, after the confirmation names the bills that change', async () => {
        await open({ payments: [payment('other', ROSA, 7)] });
        const dialog = await ask('Sam Whitfield');
        expect(dialog).toHaveAccessibleName('Remove member');
        expect(dialog).toHaveTextContent('1 shared bill will be split between fewer people, so the others’ shares go up.');
        expect(dialog).toHaveTextContent('1 bill is Sam’s alone. Nobody will be left on it, so nobody will owe it.');
        expect(rows('Bills that change')).toEqual(['Northline Mobile3 people, not 4', 'Harbor StorageNobody left']);
        await press('Remove');
        await saved();
        expect(stored().familyMembers.map(m => m.id)).toEqual([ADA, TOBI, ROSA]);
        expect(stored().bills.map(b => b.members)).toEqual([[ADA, TOBI, ROSA], [], [ADA, ROSA]]);
        expect(stored().payments).toEqual([payment('other', ROSA, 7)]);
        expect(screen.getByText('Member removed: Sam Whitfield')).toBeInTheDocument();
    });

    it('counts several bills of each kind, and one person left', async () => {
        await open({ bills: [bill(1, 'A', 10, [SAM, ROSA]), bill(2, 'B', 10, [SAM, ROSA, ADA]), bill(3, 'C', 10, [SAM]), bill(4, 'D', 10, [SAM])] });
        const dialog = await ask('Sam Whitfield');
        expect(dialog).toHaveTextContent('2 shared bills will be split');
        expect(dialog).toHaveTextContent('2 bills are Sam’s alone. Nobody will be left on them, so nobody will owe them.');
        expect(rows('Bills that change')).toEqual(['A1 person, not 2', 'B2 people, not 3', 'CNobody left', 'DNobody left']);
    });

    it('may have a reversed payment, voided rows and a cancelled refund, which stay in the records', async () => {
        const year = { payments: reversedPair('p', SAM, 20), owedAdjustments: [credit('voided'), charge('voided'), opening(SAM, 9, { status: 'voided' })],
            creditAdjustments: [refund('cancelled')] };
        await open(year);
        await ask('Sam Whitfield');
        await press('Remove');
        await saved();
        expect(stored()).toMatchObject(year);
    });
});

describe('while the dialog is open', () => {
    it('a payment that arrives takes the Remove button away', async () => {
        await open();
        await ask('Sam Whitfield');
        act(() => { service.recordPayment({ memberId: SAM, amount: 20 }); });
        expect(screen.getByRole('dialog')).toHaveAccessibleName('Sam Whitfield can’t be removed');
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
        await press('Close');
        expect(screen.getByRole('button', { name: 'Edit details for Sam Whitfield' })).toHaveFocus();
        expect(service.getState().familyMembers).toHaveLength(4);
    });

    it('a refusal from the service stays in the dialog, which can be tried again', async () => {
        await open();
        await ask('Sam Whitfield');
        const real = service.removeMember.bind(service);
        vi.spyOn(service, 'removeMember').mockImplementationOnce(() => {
            // The payment lands between the last render and the click.
            service._state = { ...service._state, payments: [payment('late', SAM, 20)] };
            try { real(SAM); } finally { service._state = { ...service._state, payments: [] }; }
        });
        await press('Remove');
        expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('Sam Whitfield can’t be removed. On record for 2026: 1 payment ($20.00).');
        expect(screen.queryByText(/^Member removed/)).toBeNull();
        await press('Cancel');
        expect(within(await ask('Sam Whitfield')).queryByRole('alert')).toBeNull();
        await press('Remove');
        await saved();
        expect(stored().familyMembers).toHaveLength(3);
    });
});

it('the steps the refusal gives for a household member’s payment work', async () => {
    const view = await open({ payments: [payment('p', TOBI, 20)] });
    expect(await ask('Tobi Okafor')).toHaveTextContent('take Tobi out of the household in Edit household, then open Tobi’s card on the Dashboard, choose Payment history and reverse every payment.');
    await press('Close');
    await user.click(screen.getByRole('button', { name: /^Edit household/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Tobi Okafor' }));
    await user.click(screen.getByRole('button', { name: 'Save household' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    view.unmount();

    const board = render(<MemoryRouter><AuthProvider><ToastProvider><DashboardView /></ToastProvider></AuthProvider></MemoryRouter>);
    const card = await screen.findByRole('region', { name: /Tobi/ });
    await user.click(within(card).getByRole('button', { name: /^Details for / }));
    await user.click(within(card).getByRole('button', { name: 'Payment history' }));
    await user.click(screen.getByTitle('Reverse this payment'));
    await user.click(screen.getByRole('button', { name: 'Reverse' }));
    board.unmount();

    render(<AuthProvider><ToastProvider><MembersTab /></ToastProvider></AuthProvider>);
    await screen.findByText(/2026/);
    await ask('Tobi Okafor');
    await press('Remove');
    await waitFor(() => expect(stored().familyMembers.map(m => m.id)).toEqual([ADA, SAM, ROSA]));
    expect(stored().payments).toHaveLength(2);
});

describe('random years', () => {
    /** mulberry32: the same years on every run. */
    const random = seed => () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const FAMILY = [member(1, 'A', [2, 3]), member(2, 'B'), member(3, 'C'), member(4, 'D'), member(5, 'E')];
    function randomYear(next) {
        const pick = list => list[Math.floor(next() * list.length)];
        const cents = max => (1 + Math.floor(next() * max)) / 100;
        const who = () => pick([1, 2, 3, 4, 5]);
        const some = (max, make) => Array.from({ length: Math.floor(next() * max) }, (_, i) => make(i));
        const payments = some(4, i => pick([() => [payment('p' + i, who(), cents(40000))], () => reversedPair('p' + i, who(), cents(40000)),
            () => reversedPair('p' + i, who(), cents(40000))])()).flat();
        const owedAdjustments = some(5, i => pick([
            () => ({ ...credit(pick(['active', 'voided', 'voided']), cents(3000), who()), id: 'c' + i }),
            () => ({ ...charge(pick(['deferred', 'billed', 'carried_forward', 'voided', 'voided']), cents(3000), who()), id: 'u' + i }),
            () => ({ ...opening(pick([4, 5]), cents(20000) - 100, { status: pick(['carried_in', 'voided']) }), id: 'o' + i })
        ])());
        if (next() < 0.4) {
            const items = some(4, i => ({ sourceId: 'line' + i, kind: 'usage_charge', memberId: pick([1, 2, 3]), amount: cents(2000) }));
            owedAdjustments.push(opening(1, items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100, { items }));
        }
        return { familyMembers: FAMILY, payments, owedAdjustments,
            creditAdjustments: some(3, i => ({ ...refund(pick(['recorded', 'cancelled']), pick([1, 4, 5])), id: 'r' + i, type: pick(['refund', 'carry_forward']) })),
            bills: [101, 102].map(id => bill(id, 'Bill ' + id, cents(50000), [1, 2, 3, 4, 5].filter(() => next() < 0.7))) };
    }
    const active = { id: '2026', label: '2026', status: 'open' };
    const settings = { emailMessage: '', paymentLinks: [], paymentMethods: [] };
    const contacts = year => year.familyMembers.filter(m => !year.familyMembers.some(x => x.linkedMembers.includes(m.id)));
    /** Every ledger component of a household, apart from the bill split. */
    const ledger = (year, m) => { const { S, O, P, R, B, deferredCents } = getHouseholdFinancials(m, year).cents; return { S, O, P, R, B, deferredCents }; };

    it('when removal is allowed, no ledger row or ledger total changes and every reader still agrees', () => {
        const next = random(764);
        let allowed = 0, withHistory = 0, refused = 0;
        for (let i = 0; i < 1500; i++) {
            const year = randomYear(next);
            const id = 2 + Math.floor(next() * 4);
            expect(getYearFinancialAvailability(year).available).toBe(true);
            const live = new BillingYearService();
            live._injectTestState({ ...structuredClone(year), billingEvents: [], settings, activeYear: active });
            if (findRemovalBlock(year, id)) {
                refused++;
                expect(() => live.removeMember(id)).toThrow('can’t be removed');
                continue;
            }
            live.removeMember(id);
            const after = live.getState();
            allowed++;
            for (const field of ['payments', 'owedAdjustments', 'creditAdjustments']) expect(after[field]).toEqual(year[field]);
            if ([...year.payments, ...year.owedAdjustments].some(row => row.memberId === id)) withHistory++;

            // The same year with the member's leftover rows deleted: no reader may tell the two apart.
            const clean = { ...after, ...Object.fromEntries(['payments', 'owedAdjustments', 'creditAdjustments'].map(field => [field, after[field].filter(row => row.memberId !== id)])) };
            expect(getYearFinancialAvailability(after).available).toBe(true);
            const totals = y => [calculateSettlementMetrics(y.familyMembers, y.bills, y.payments, y.creditAdjustments, null, y.owedAdjustments),
                buildCarryForward(y.familyMembers, y.bills, y.payments, y.creditAdjustments, y.owedAdjustments).households];
            expect(totals(after)).toEqual(totals(clean));
            for (const m of contacts(after)) {
                expect(ledger(after, m)).toEqual(ledger(year, year.familyMembers.find(x => x.id === m.id)));
                const pages = y => [buildInvoiceBody(getInvoiceSummaryContext(y.familyMembers, y.bills, y.payments, m.id, active, settings, y.owedAdjustments, y.creditAdjustments), 'full', '', 'email').value,
                    buildPublicShareData(y.familyMembers, y.bills, y.payments, m.id, ['summary:read', 'payments:read', 'usageCharges:read'], 'user-1', active, settings, y.owedAdjustments, y.creditAdjustments)];
                expect(pages(after)).toEqual(pages(clean));
            }
        }
        expect(Math.min(allowed, refused, withHistory)).toBeGreaterThan(100);
    });
});
