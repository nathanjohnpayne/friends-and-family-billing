/**
 * Removing a bill voids its active Service Credits (#765). The Bills tab, the real
 * useBillingData hook and the real BillingYearService, loading from and saving to a
 * Firestore mocked at the SDK boundary, so every assertion can read the stored document.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const db = vi.hoisted(() => ({ store: {}, commits: [], failNext: null }));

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
        if (db.failNext) { const err = db.failNext; db.failNext = null; throw err; }
        for (const [path, data] of writes) { db.store[path] = structuredClone(data); db.commits.push(structuredClone(data)); }
        return result;
    },
    serverTimestamp: () => 'server-time'
}));

import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import { BillingYearService } from '@/lib/BillingYearService.js';
import { calculateSettlementMetrics, getHouseholdFinancials, isLinkedToAnyone } from '@/lib/calculations.js';
import { applyCarryForwardToPriorYear, buildCarryForwardSummary } from '@/lib/billing-year.js';
import { buildInvoiceBody, getInvoiceSummaryContext } from '@/lib/invoice.js';
import { buildPublicMoneyPayload } from '@/lib/household-money.js';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import BillsTab from '@/app/views/Manage/BillsTab.jsx';
import DashboardView from '@/app/views/Dashboard/DashboardView.jsx';
import { computeHouseholdBillTotal, buildServiceCreditsForShare, getServiceCreditTotalForMember } from '../../../functions/billing.js';
import { projectHouseholdMoney } from '../../../functions/household-money.mjs';

const YEAR = 'users/user-1/billingYears/2026';
const MOBILE = 101, STORAGE = 102;
const member = (id, name, linkedMembers = []) => ({ id, name, email: '', phone: '', avatar: '', linkedMembers, paymentReceived: 0 });
const ADA = member(1, 'Ada Okafor');
const MEMBERS = [member(1, 'Ada Okafor', [2]), member(2, 'Tobi Okafor'), member(3, 'Erik Lindqvist')];
const bill = (id, name, amount, members) => ({ id, name, amount, billingFrequency: 'annual', members, logo: '', website: '' });
const credit = (id, memberId, amount, extra = {}) => ({ id, memberId, billId: MOBILE, kind: 'service_credit', amount, reason: 'Outage',
    incurredDate: '2026-03-01', status: 'active', createdAt: '2026-03-01T00:00:00.000Z', ...extra });
/** The worked example of #765: one member on two annual bills of $120 and $60. */
const example = (owedAdjustments = []) => ({ familyMembers: [ADA], owedAdjustments,
    bills: [bill(MOBILE, 'Northline Mobile', 120, [1]), bill(STORAGE, 'Harbor Storage', 60, [1])] });

let user;
function seed(year) {
    db.store = {
        'users/user-1': { activeBillingYear: '2026' },
        [YEAR]: { label: '2026', status: 'open', createdAt: 'created', rev: 1, lastWriteId: 'w-1', payments: [], creditAdjustments: [],
            owedAdjustments: [], billingEvents: [], settings: { emailMessage: '', paymentLinks: [], paymentMethods: [] }, ...structuredClone(year) }
    };
    db.commits = [];
    db.failNext = null;
}
async function open(year) {
    seed(year);
    Object.assign(service, new BillingYearService());
    const view = render(<AuthProvider><ToastProvider><BillsTab /></ToastProvider></AuthProvider>);
    await screen.findByRole('heading', { name: 'Bills' });
    return view;
}
async function ask(name = 'Northline Mobile') {
    await user.click(screen.getByRole('button', { name: 'Actions for ' + name }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove bill…' }));
    return screen.getByRole('dialog', { name: 'Remove bill' });
}
const press = name => user.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const listed = () => within(screen.getByRole('list', { name: 'Service credits to be voided' })).getAllByRole('listitem').map(li => li.textContent);
const stored = () => db.store[YEAR];
const saved = () => waitFor(() => expect(db.commits).toHaveLength(1));
const owed = (source, id = 1) => getHouseholdFinancials(source.familyMembers.find(m => m.id === id), source).owed;

beforeEach(() => { user = userEvent.setup(); });
afterEach(() => vi.restoreAllMocks());

describe('the confirmation', () => {
    it.each([
        ['no Service Credit', []],
        ['only a voided one', [credit('old', 1, 30, { status: 'voided' })]],
        ['one on another bill', [credit('other', 1, 30, { billId: STORAGE })]]
    ])('reads as before for a bill with %s, and the removal leaves the ledger alone', async (_name, rows) => {
        await open(example(rows));
        const dialog = await ask();
        expect(dialog.textContent).toBe('Remove billRemove Northline Mobile?CancelRemove');
        await press('Remove');
        await saved();
        expect(stored().bills.map(b => b.id)).toEqual([STORAGE]);
        expect(stored().owedAdjustments).toEqual(rows);
        expect(stored().billingEvents).toHaveLength(1);
        expect(stored().billingEvents[0]).toMatchObject({ eventType: 'BILL_DELETED' });
        expect(stored().billingEvents[0].payload).toEqual({
            billId: MOBILE, billName: 'Northline Mobile', amount: 120, billingFrequency: 'annual', memberCount: 1
        });
    });

    it('names the one credit and voids it with the bill, so the member owes $60 (the example of #765)', async () => {
        await open(example([credit('c1', 1, 100)]));
        expect(owed(service.getState())).toBe(80);
        const dialog = await ask();
        expect(dialog).toHaveTextContent('Remove Northline Mobile?Its active service credit of $100.00 will be voided. What members owe may go up.');
        expect(listed()).toEqual(['Ada Okafor$100.00Outage']);
        await press('Remove');
        await saved();
        expect(owed(stored())).toBe(60);
        expect(stored().owedAdjustments).toEqual([credit('c1', 1, 100, { status: 'voided' })]);
        expect(stored().billingEvents).toHaveLength(1);
        expect(stored().billingEvents[0].payload).toEqual({
            billId: MOBILE, billName: 'Northline Mobile', amount: 120, billingFrequency: 'annual', memberCount: 1,
            voidedServiceCredits: [{ adjustmentId: 'c1', memberId: 1, amount: 100 }]
        });
        expect(screen.getByRole('heading', { name: 'Bills' })).toHaveFocus();
    });

    it('lists credits across members and households, and touches no other row', async () => {
        const kept = [
            credit('voided', 1, 5, { status: 'voided' }),
            credit('elsewhere', 1, 7, { billId: STORAGE }),
            { id: 'true-up', memberId: 1, billId: MOBILE, kind: 'usage_charge', basis: 'price_change', amount: 4, status: 'carried_forward', carriedForwardTo: '2027' },
            { id: 'roaming', memberId: 3, kind: 'usage_charge', amount: 9, status: 'billed' }
        ];
        const active = [credit('a', 1, 1000.5), credit('b', 2, 20, { reason: '' }), credit('c', 3, 20), credit('gone', 9, 1)];
        await open({ familyMembers: MEMBERS, owedAdjustments: [active[0], ...kept, ...active.slice(1)],
            bills: [bill(MOBILE, 'Northline Mobile', 1200, [1, 2, 3]), bill(STORAGE, 'Harbor Storage', 90, [1, 2, 3])] });
        const dialog = await ask();
        expect(dialog).toHaveTextContent('Its 4 active service credits, $1,041.50 in total, will be voided.');
        expect(listed()).toEqual(['Ada Okafor$1,000.50Outage', 'Tobi Okafor$20.00', 'Erik Lindqvist$20.00Outage', 'Unknown member$1.00Outage']);
        await press('Remove');
        await saved();
        const voided = active.map(row => ({ ...row, status: 'voided' }));
        expect(stored().owedAdjustments).toEqual([voided[0], ...kept, ...voided.slice(1)]);
        expect(stored().billingEvents[0].payload.voidedServiceCredits.map(row => row.adjustmentId)).toEqual(['a', 'b', 'c', 'gone']);
    });

    it('lists what is there when it is confirmed, not when it opened', async () => {
        await open(example([credit('c1', 1, 100)]));
        await ask();
        act(() => service._setState({ owedAdjustments: [credit('c1', 1, 100, { status: 'voided' }), credit('c2', 1, 15), credit('c3', 1, 25)] }));
        expect(listed()).toEqual(['Ada Okafor$15.00Outage', 'Ada Okafor$25.00Outage']);
        expect(screen.getByRole('dialog')).toHaveTextContent('Its 2 active service credits, $40.00 in total, will be voided.');
        act(() => service._setState({ owedAdjustments: [credit('c2', 1, 15)] }));
        expect(listed()).toEqual(['Ada Okafor$15.00Outage']);
        await press('Remove');
        await saved();
        expect(stored().billingEvents[0].payload.voidedServiceCredits).toEqual([{ adjustmentId: 'c2', memberId: 1, amount: 15 }]);
    });

    it('changes and saves nothing on Cancel', async () => {
        await open(example([credit('c1', 1, 100)]));
        const before = service.getState();
        await ask();
        await press('Cancel');
        expect(service.getState()).toBe(before);
        expect(db.commits).toEqual([]);
        expect(screen.getByRole('button', { name: 'Actions for Northline Mobile' })).toHaveFocus();
    });
});

describe('the change', () => {
    it('is one state update and one save', async () => {
        await open(example([credit('c1', 1, 100)]));
        const seen = [];
        service.subscribe(() => seen.push([service.getState().bills.length, service.getState().owedAdjustments[0].status, service.getState().billingEvents.length]));
        act(() => service.removeBill(MOBILE));
        expect(seen.length).toBeGreaterThan(0);
        seen.forEach(state => expect(state).toEqual([1, 'voided', 1]));
        await act(() => service.getSaveQueue().enqueue(async () => {}));
        expect(db.commits).toHaveLength(1);
        expect(db.commits[0]).toMatchObject({ bills: [{ id: STORAGE }], owedAdjustments: [{ status: 'voided' }] });
    });

    it('stores neither half when the save fails, and keeps both on screen', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await open(example([credit('c1', 1, 100)]));
        const before = structuredClone(stored());
        db.failNext = Object.assign(new Error('offline'), { code: 'unavailable' });
        await ask();
        await press('Remove');
        await waitFor(() => expect(db.failNext).toBeNull());
        expect(stored()).toEqual(before);
        expect(service.getState().bills).toHaveLength(1);
        expect(service.getState().owedAdjustments[0].status).toBe('voided');
    });

    it.each(['closed', 'archived'])('is refused in a %s year', async status => {
        await open({ ...example([credit('c1', 1, 100)]), status });
        const before = service.getState();
        expect(() => service.removeBill(MOBILE)).toThrow('read-only');
        expect(service.getState()).toBe(before);
        expect(db.commits).toEqual([]);
        await user.click(screen.getByRole('button', { name: 'Actions for Northline Mobile' }));
        expect(screen.queryByRole('menuitem', { name: 'Remove bill…' })).toBeNull();
    });

    it('saves a malformed credit’s missing fields as null, and lifts the hold it caused', async () => {
        const { amount: _amount, ...bad } = credit('bad', 1, 0);
        await open(example([bad]));
        expect(getHouseholdFinancials(ADA, service.getState()).ok).toBe(false);
        await ask();
        expect(listed()).toEqual(['Ada Okafor$0.00Outage']);
        await press('Remove');
        await saved();
        expect(stored().billingEvents[0].payload.voidedServiceCredits).toEqual([{ adjustmentId: 'bad', memberId: 1, amount: null }]);
        expect(owed(stored())).toBe(60);
    });
});

describe('every total after the removal', () => {
    /** The stored document as each reader of a Service Credit totals it, for the contact's household. */
    function totals(year, contact) {
        const active = { id: '2026', label: '2026', status: year.status };
        const { familyMembers, bills, payments, owedAdjustments, creditAdjustments } = year;
        const linked = contact.linkedMembers;
        const invoice = getInvoiceSummaryContext(familyMembers, bills, payments, contact.id, active, year.settings, owedAdjustments, creditAdjustments);
        const share = buildPublicMoneyPayload(year, { memberId: contact.id, ownerId: 'user-1', year: active, scopes: ['summary:read'], refundNotices: [], paymentMethods: [] });
        const serverCredits = [contact.id, ...linked].reduce((sum, id) => sum + getServiceCreditTotalForMember(owedAdjustments, id), 0);
        return {
            invoiceText: buildInvoiceBody(invoice, 'full', '', 'email').value,
            lines: [share.serviceCredits?.items ?? [], buildServiceCreditsForShare(bills, owedAdjustments, contact.id, linked).items],
            owed: [getHouseholdFinancials(contact, year).owed, invoice.combinedTotal, share.paymentSummary.combinedAnnualTotal,
                projectHouseholdMoney(year, contact).invoice / 100,
                Math.max(0, computeHouseholdBillTotal(familyMembers, bills, contact.id, linked) - serverCredits)]
        };
    }

    it('agrees on the dashboard, board, invoice, share page and Functions copy', async () => {
        const view = await open({ familyMembers: MEMBERS, owedAdjustments: [credit('a', 1, 30), credit('b', 2, 20), credit('c', 3, 250), credit('d', 2, 6, { billId: STORAGE, reason: 'Late setup' })],
            bills: [bill(MOBILE, 'Northline Mobile', 360, [1, 2, 3]), bill(STORAGE, 'Harbor Storage', 90, [1, 2, 3])] });
        // Before: Ada and Tobi 300 − 56; Erik 150 − 250, held at zero.
        expect(totals(stored(), MEMBERS[0]).owed).toEqual([244, 244, 244, 244, 244]);
        expect(totals(stored(), MEMBERS[2]).owed).toEqual([0, 0, 0, 0, 0]);
        expect(totals(stored(), MEMBERS[2]).invoiceText).toMatch(/Combined Annual Total: +\$0\.00/);
        await ask();
        await press('Remove');
        await saved();

        // After: 60 − 6 and 30.
        const line = { reason: 'Late setup', billName: 'Harbor Storage', amount: 6 };
        const ada = totals(stored(), MEMBERS[0]), erik = totals(stored(), MEMBERS[2]);
        expect(ada.owed).toEqual([54, 54, 54, 54, 54]);
        expect(ada.lines).toEqual([[line], [line]]);
        expect(erik.owed).toEqual([30, 30, 30, 30, 30]);
        expect(erik.lines).toEqual([[], []]);
        expect(erik.invoiceText).toMatch(/Combined Annual Total: +\$30\.00/);
        const metrics = calculateSettlementMetrics(stored().familyMembers, stored().bills, [], [], null, stored().owedAdjustments);
        expect(metrics.totalOutstanding).toBe(84);

        view.unmount();
        render(<MemoryRouter><AuthProvider><ToastProvider><DashboardView /></ToastProvider></AuthProvider></MemoryRouter>);
        const boardCard = await screen.findByRole('region', { name: /Okafor/ });
        expect(boardCard).toHaveTextContent('$54.00');
        expect(screen.getByRole('region', { name: /Lindqvist/ })).toHaveTextContent('$30.00');
        expect(document.body).toHaveTextContent('$84.00');
        await user.click(within(screen.getByRole('region', { name: /Lindqvist/ })).getByRole('button', { name: /^Details for / }));
        expect(screen.getByRole('region', { name: /Lindqvist/ })).not.toHaveTextContent('Service credits');
    });

    it('leaves a credit already carried to the next year where it went, and the two years still net out', () => {
        seed({ ...example([credit('c1', 1, 100)]), payments: [{ id: 'p1', memberId: 1, amount: 180 }] });
        const year = stored();
        const carry = buildCarryForwardSummary(year.familyMembers, year.bills, year.payments, [], year.owedAdjustments,
            { fromYearLabel: '2026', nextYearLabel: '2027', creditDispositionIds: new Map([[1, 'carried']]), now: '2026-12-31T00:00:00.000Z' });
        const marked = applyCarryForwardToPriorYear([], year.owedAdjustments, carry, { nextYearLabel: '2027', userId: 'user-1' });
        const seeds = structuredClone(carry.seeds);
        expect(seeds.map(row => row.amount)).toEqual([-100]);
        const live = new BillingYearService();
        live._injectTestState({ ...year, ...marked, activeYear: { id: '2026', label: '2026', status: 'open' } });
        live.removeBill(MOBILE);
        // Paid 180 for the $60 bill that is left: 100 went to 2027, 20 is still a Credit here.
        expect(getHouseholdFinancials(ADA, live.getState())).toMatchObject({ ok: true, owed: 60, credit: 20 });
        expect(carry.seeds).toEqual(seeds);
    });
});

describe('random years', () => {
    /** mulberry32: the same years on every run. */
    const random = seedValue => () => {
        seedValue = (seedValue + 0x6D2B79F5) | 0;
        let t = Math.imul(seedValue ^ (seedValue >>> 15), 1 | seedValue);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const FAMILY = [member(1, 'A', [2]), member(2, 'B'), member(3, 'C'), member(4, 'D', [5]), member(5, 'E')];
    function randomYear(next) {
        const pick = list => list[Math.floor(next() * list.length)];
        const cents = max => (1 + Math.floor(next() * max)) / 100;
        const bills = [101, 102, 103].map(id => ({ ...bill(id, 'Bill ' + id, cents(50000), FAMILY.map(m => m.id).filter(() => next() < 0.7)),
            billingFrequency: pick(['annual', 'monthly']) }));
        const rows = Array.from({ length: Math.floor(next() * 9) }, (_, i) => pick([
            () => credit('c' + i, pick([1, 2, 3, 4, 5]), cents(30000), { billId: pick([101, 101, 102, 103]), status: pick(['active', 'active', 'voided']) }),
            () => ({ id: 'u' + i, memberId: pick([1, 2, 3, 4, 5]), billId: 101, kind: 'usage_charge', amount: cents(9000), status: pick(['deferred', 'billed', 'carried_forward', 'voided']) }),
            () => ({ id: 'o' + i, memberId: pick([1, 3, 4]), kind: 'carry_opening', amount: cents(20000) - 100, status: 'carried_in' })
        ])());
        const payments = Array.from({ length: Math.floor(next() * 4) }, (_, i) => ({ id: 'p' + i, memberId: pick([1, 2, 3, 4, 5]), amount: cents(60000) }));
        return { familyMembers: FAMILY, bills, payments, creditAdjustments: [], owedAdjustments: rows };
    }
    const onBill = row => row.kind === 'service_credit' && row.status === 'active' && row.billId === 101;
    /** What removing a bill stored before #765. */
    const removedBefore = (year, event) => ({ ...year, bills: year.bills.filter(b => b.id !== 101), billingEvents: [{ ...event,
        payload: { billId: 101, billName: 'Bill 101', amount: year.bills[0].amount, billingFrequency: year.bills[0].billingFrequency, memberCount: year.bills[0].members.length } }] });
    function remove(year) {
        const live = new BillingYearService();
        live._injectTestState({ ...structuredClone(year), billingEvents: [], activeYear: { id: '2026', label: '2026', status: 'open' } });
        live.removeBill(101);
        const { familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents } = live.getState();
        return { familyMembers, bills, payments, creditAdjustments, owedAdjustments, billingEvents };
    }
    const figures = year => FAMILY.flatMap(m => [
        ...(isLinkedToAnyone(FAMILY, m.id) ? [] : [getHouseholdFinancials(m, year).cents]),
        getHouseholdFinancials({ ...m, linkedMembers: [] }, year).cents
    ]);

    it('change nothing else without an active credit, and owe with one as if it was never recorded', () => {
        const next = random(765);
        let without = 0, withCredit = 0;
        for (let i = 0; i < 400; i++) {
            const year = randomYear(next);
            const after = remove(year);
            if (!year.owedAdjustments.some(onBill)) {
                without++;
                expect(JSON.stringify(after)).toBe(JSON.stringify(removedBefore(year, after.billingEvents[0])));
                continue;
            }
            withCredit++;
            const never = { ...year, owedAdjustments: year.owedAdjustments.filter(row => !onBill(row)), bills: year.bills.filter(b => b.id !== 101) };
            const money = figures(after);
            expect(money.every(Boolean)).toBe(true);
            expect(money).toEqual(figures(never));
            expect(after.owedAdjustments).toEqual(year.owedAdjustments.map(row => onBill(row) ? { ...row, status: 'voided' } : row));
        }
        expect(Math.min(without, withCredit)).toBeGreaterThan(80);
    });
});
