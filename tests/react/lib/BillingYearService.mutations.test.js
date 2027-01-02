import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Firestore mock ──────────────────────────────────────────────────────
const mockStore = {};
const setDocCalls = [];

vi.mock('@/lib/firebase.js', () => ({ db: {} }));

vi.mock('firebase/firestore', () => ({
    doc: vi.fn((_db, ...segments) => ({ path: segments.join('/') })),
    collection: vi.fn((_db, ...segments) => ({ path: segments.join('/') })),
    getDoc: vi.fn(async (ref) => {
        const data = mockStore[ref.path];
        return { exists: () => !!data, data: () => data || null };
    }),
    getDocs: vi.fn(async (ref) => {
        const prefix = ref.path + '/';
        const docs = [];
        for (const [key, val] of Object.entries(mockStore)) {
            if (key.startsWith(prefix) && key.replace(prefix, '').indexOf('/') === -1) {
                const id = key.split('/').pop();
                docs.push({ id, data: () => val });
            }
        }
        return { docs };
    }),
    setDoc: vi.fn(async (ref, data, options) => {
        setDocCalls.push({ path: ref.path, data, options });
        mockStore[ref.path] = options?.merge
            ? { ...(mockStore[ref.path] || {}), ...data }
            : data;
    }),
    serverTimestamp: vi.fn(() => '__SERVER_TIMESTAMP__')
}));

import { BillingYearService } from '@/lib/BillingYearService.js';
import { getHouseholdFinancials } from '@/lib/calculations.js';
import { getHouseholdFinancialAvailability } from '@/lib/financial-availability.js';

function clearStore() {
    for (const key of Object.keys(mockStore)) delete mockStore[key];
    setDocCalls.length = 0;
}

const TEST_USER = { uid: 'user-1' };

function createService() {
    const svc = new BillingYearService();
    svc._user = TEST_USER;
    svc._setState({
        activeYear: { id: '2026', label: '2026', status: 'open' },
        billingYears: [{ id: '2026', label: '2026', status: 'open' }],
        familyMembers: [
            { id: 1, name: 'Alice', email: 'a@b.com', phone: '', avatar: '', paymentReceived: 0, linkedMembers: [] },
            { id: 2, name: 'Bob', email: '', phone: '', avatar: '', paymentReceived: 0, linkedMembers: [3] },
            { id: 3, name: 'Carol', email: '', phone: '', avatar: '', paymentReceived: 0, linkedMembers: [] }
        ],
        bills: [
            { id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', logo: '', website: '', members: [1, 2] }
        ],
        payments: [
            { id: 'pay_1', memberId: 1, amount: 50, receivedAt: '2026-01-01', note: '', method: 'cash' }
        ],
        billingEvents: [],
        settings: { emailMessage: 'test', paymentLinks: [], paymentMethods: [] }
    });
    return svc;
}

describe('BillingYearService — CRUD mutations', () => {
    beforeEach(() => clearStore());

    it('writes no zero-share Service Credits and audits every target without holding a valid household', () => {
        const svc = createService();
        svc._setState({ bills: [{ ...svc.getState().bills[0], members: [1, 2, 3] }] });
        const records = svc.recordServiceCredit({ billId: 101, amount: 0.01, reason: 'One cent' });
        expect(records.map(record => ({ memberId: record.memberId, amount: record.amount }))).toEqual([
            { memberId: 3, amount: 0.01 }
        ]);
        expect(svc.getState().owedAdjustments).toEqual(records);
        expect(svc.getState().billingEvents.at(-1).payload).toMatchObject({ amount: 0.01, memberCount: 3,
            shares: [{ memberId: 1, amount: 0 }, { memberId: 2, amount: 0 }, { memberId: 3, amount: 0.01 }] });
        for (const memberId of [1, 2, 3]) expect(getHouseholdFinancialAvailability(svc.getState(), memberId).available).toBe(true);
    });

    it.each([
        ['ordinary bill split', { amount: 10 }, [{ memberId: 1, amount: 3.33 }, { memberId: 2, amount: 3.33 }, { memberId: 3, amount: 3.34 }]],
        ['per-member credit', { amount: 0.01, memberId: 2 }, [{ memberId: 2, amount: 0.01 }]]
    ])('retains allocation and availability for %s', (_name, input, expected) => {
        const svc = createService();
        svc._setState({ bills: [{ ...svc.getState().bills[0], members: [1, 2, 3] }] });
        const records = svc.recordServiceCredit({ billId: 101, reason: 'Documented allocation', ...input });
        expect(records.map(record => ({ memberId: record.memberId, amount: record.amount }))).toEqual(expected);
        expect(svc.getState().billingEvents.at(-1).payload).toMatchObject({ amount: input.amount, shares: expected, memberCount: expected.length });
        for (const memberId of [1, 2, 3]) expect(getHouseholdFinancialAvailability(svc.getState(), memberId).available).toBe(true);
    });

    it('preserves all existing raw rows and holds a historical zero credit without correction or migration', () => {
        const svc = createService();
        const existing = Object.freeze([
            Object.freeze({ id: 'historical-zero', memberId: 1, billId: 101, kind: 'service_credit', status: 'active', amount: 0 }),
            null,
            Object.freeze({ id: 'positive', memberId: 2, billId: 101, kind: 'service_credit', status: 'active', amount: 0.02 })
        ]);
        const before = structuredClone(existing);
        svc._setState({ owedAdjustments: existing, bills: [{ ...svc.getState().bills[0], members: [1, 2, 3] }] });
        const appended = svc.recordServiceCredit({ billId: 101, amount: 0.01, reason: 'Future write only' });
        expect(svc.getState().owedAdjustments).toEqual([...before, ...appended]);
        expect(existing).toEqual(before);
        expect(appended.map(row => row.amount)).toEqual([0.01]);
        expect(getHouseholdFinancialAvailability(svc.getState(), 1).available).toBe(false);
        expect(getHouseholdFinancialAvailability(svc.getState(), 2).available).toBe(true);
    });

    it('preserves legacy Service Credit allocation for duplicate loaded bill members', () => {
        const svc = createService();
        svc._setState({ bills: [{ ...svc.getState().bills[0], members: [1, 1, 2] }] });
        const records = svc.recordServiceCredit({ billId: 101, amount: 10, reason: 'Legacy members' });
        expect(records.map(record => ({ memberId: record.memberId, amount: record.amount }))).toEqual([
            { memberId: 1, amount: 3.33 }, { memberId: 1, amount: 3.33 }, { memberId: 2, amount: 3.34 }
        ]);
        expect(svc.getState().billingEvents.at(-1).payload).toMatchObject({ amount: 10, memberCount: 3 });
    });

    // ── Members ──

    describe('addMember', () => {
        it('adds a new member and triggers save', () => {
            const svc = createService();
            const member = svc.addMember({ name: 'Dave', email: 'd@e.com' });
            expect(member.name).toBe('Dave');
            expect(member.email).toBe('d@e.com');
            expect(member.id).toBeGreaterThan(0);
            expect(svc.getState().familyMembers).toHaveLength(4);
        });

        it('trims name whitespace', () => {
            const svc = createService();
            const member = svc.addMember({ name: '  Eve  ' });
            expect(member.name).toBe('Eve');
        });

        it('rejects empty name', () => {
            const svc = createService();
            expect(() => svc.addMember({ name: '' })).toThrow('Name is required');
        });

        it('rejects duplicate name', () => {
            const svc = createService();
            expect(() => svc.addMember({ name: 'Alice' })).toThrow('already exists');
        });

        it('throws when year is read-only', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2024', status: 'closed' } });
            expect(() => svc.addMember({ name: 'New' })).toThrow('read-only');
        });

        it('rejects invalid E.164 phone', () => {
            const svc = createService();
            expect(() => svc.addMember({ name: 'Dave', phone: '555-1234' })).toThrow('E.164');
        });

        it('accepts valid E.164 phone', () => {
            const svc = createService();
            const member = svc.addMember({ name: 'Dave', phone: '+14155551212' });
            expect(member.phone).toBe('+14155551212');
        });

        it('accepts empty phone', () => {
            const svc = createService();
            const member = svc.addMember({ name: 'Dave', phone: '' });
            expect(member.phone).toBe('');
        });
    });

    describe('updateMember', () => {
        it('updates member fields', () => {
            const svc = createService();
            svc.updateMember(1, { email: 'new@test.com' });
            expect(svc.getState().familyMembers.find(m => m.id === 1).email).toBe('new@test.com');
        });

        it('rejects renaming to duplicate name', () => {
            const svc = createService();
            expect(() => svc.updateMember(1, { name: 'Bob' })).toThrow('already exists');
        });

        it('throws for non-existent member', () => {
            const svc = createService();
            expect(() => svc.updateMember(999, { email: 'x' })).toThrow('not found');
        });

        it('rejects invalid E.164 phone on update', () => {
            const svc = createService();
            expect(() => svc.updateMember(1, { phone: 'bad' })).toThrow('E.164');
        });

        it('accepts valid E.164 phone on update', () => {
            const svc = createService();
            svc.updateMember(1, { phone: '+442071234567' });
            expect(svc.getState().familyMembers.find(m => m.id === 1).phone).toBe('+442071234567');
        });

        // ── Linked members one-parent invariant ──

        it('allows linking unlinked non-parent members', () => {
            const svc = createService();
            // Alice (1) is not linked to anyone and has no children — can link to Bob (2)
            // But Bob already has Carol linked. Let's use Alice linking to a fresh member.
            svc.addMember({ name: 'Dave' });
            const dave = svc.getState().familyMembers.find(m => m.name === 'Dave');
            svc.updateMember(1, { linkedMembers: [dave.id] });
            expect(svc.getState().familyMembers.find(m => m.id === 1).linkedMembers).toContain(dave.id);
        });

        it('rejects adding a member to their own household', () => {
            const svc = createService();
            expect(() => svc.updateMember(1, { linkedMembers: [1] })).toThrow('cannot be added to their own household');
        });

        it('rejects adding a household contact (member with a household) to another household', () => {
            const svc = createService();
            // Bob (2) has linkedMembers: [3] — he's a parent
            expect(() => svc.updateMember(1, { linkedMembers: [2] })).toThrow('already has a household of their own');
        });

        it('rejects adding a member who is already in another household', () => {
            const svc = createService();
            // Carol (3) is linked to Bob (2). Alice (1) can't also claim Carol.
            expect(() => svc.updateMember(1, { linkedMembers: [3] })).toThrow(/is already in .*household/);
        });

        it('rejects giving a household member a household of their own', () => {
            const svc = createService();
            // Carol (3) is linked to Bob (2) — she's a child
            expect(() => svc.updateMember(3, { linkedMembers: [1] })).toThrow('is already in another household');
        });

        it('allows a household contact to update their household members', () => {
            const svc = createService();
            // Bob (2) currently has Carol (3). Add a new member and re-link.
            svc.addMember({ name: 'Dave' });
            const dave = svc.getState().familyMembers.find(m => m.name === 'Dave');
            svc.updateMember(2, { linkedMembers: [3, dave.id] });
            expect(svc.getState().familyMembers.find(m => m.id === 2).linkedMembers).toEqual([3, dave.id]);
        });

        it('allows clearing linked members', () => {
            const svc = createService();
            svc.updateMember(2, { linkedMembers: [] });
            expect(svc.getState().familyMembers.find(m => m.id === 2).linkedMembers).toEqual([]);
        });
    });

    describe('removeMember', () => {
        it('removes member and cleans up bill membership', () => {
            const svc = createService();
            svc.reversePayment('pay_1');
            svc.removeMember(1);
            const state = svc.getState();
            expect(state.familyMembers.find(m => m.id === 1)).toBeUndefined();
            // Alice was in the Internet bill — should be removed
            expect(state.bills[0].members).not.toContain(1);
        });

        it('never removes a payment: a live one refuses the removal, a reversed one stays as history (#764)', () => {
            const svc = createService();
            const before = svc.getState();
            expect(() => svc.removeMember(1)).toThrow('Alice can\u2019t be removed. On record for 2026: 1 payment ($50.00).');
            expect(svc.getState()).toBe(before);
            svc.reversePayment('pay_1');
            const { payments } = svc.getState();
            svc.removeMember(1);
            expect(svc.getState().payments).toBe(payments);
            expect(payments).toHaveLength(2);
        });

        it('unlinks from parent member', () => {
            const svc = createService();
            // Bob has Carol (id:3) linked
            svc.removeMember(3);
            const bob = svc.getState().familyMembers.find(m => m.id === 2);
            expect(bob.linkedMembers).not.toContain(3);
        });

        it('throws when year is archived', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2024', status: 'archived' } });
            expect(() => svc.removeMember(1)).toThrow('read-only');
        });
    });

    // ── Bills ──

    describe('addBill', () => {
        it('adds a bill and emits BILL_CREATED event', () => {
            const svc = createService();
            const bill = svc.addBill({ name: 'Electric', amount: 80 });
            expect(bill.name).toBe('Electric');
            expect(bill.amount).toBe(80);
            expect(bill.billingFrequency).toBe('monthly');
            expect(svc.getState().bills).toHaveLength(2);
            const events = svc.getState().billingEvents;
            expect(events.length).toBe(1);
            expect(events[0].eventType).toBe('BILL_CREATED');
        });

        it('rejects empty name', () => {
            const svc = createService();
            expect(() => svc.addBill({ name: '', amount: 50 })).toThrow('name is required');
        });

        it('rejects zero amount', () => {
            const svc = createService();
            expect(() => svc.addBill({ name: 'X', amount: 0 })).toThrow('greater than zero');
        });

        it('accepts annual frequency', () => {
            const svc = createService();
            const bill = svc.addBill({ name: 'Insurance', amount: 1200, billingFrequency: 'annual' });
            expect(bill.billingFrequency).toBe('annual');
        });

        it('rejects non-http(s) website URL', () => {
            const svc = createService();
            expect(() => svc.addBill({ name: 'Cable', amount: 50, website: 'ftp://bad.com' }))
                .toThrow('http:// or https://');
        });

        it('accepts valid http website', () => {
            const svc = createService();
            const bill = svc.addBill({ name: 'Cable', amount: 50, website: 'https://cable.com' });
            expect(bill.website).toBe('https://cable.com');
        });

        it('accepts empty website', () => {
            const svc = createService();
            const bill = svc.addBill({ name: 'Cable', amount: 50, website: '' });
            expect(bill.website).toBe('');
        });
    });

    describe('updateBill', () => {
        it('updates bill fields and emits BILL_UPDATED events', () => {
            const svc = createService();
            svc.updateBill(101, { name: 'Fiber Internet', amount: 120 });
            const bill = svc.getState().bills.find(b => b.id === 101);
            expect(bill.name).toBe('Fiber Internet');
            expect(bill.amount).toBe(120);
            // Two field changes → two events
            const events = svc.getState().billingEvents.filter(e => e.eventType === 'BILL_UPDATED');
            expect(events.length).toBe(2);
        });

        it('throws for non-existent bill', () => {
            const svc = createService();
            expect(() => svc.updateBill(999, { name: 'X' })).toThrow('not found');
        });

        it('does not emit events for unchanged fields', () => {
            const svc = createService();
            svc.updateBill(101, { name: 'Internet' }); // same name
            expect(svc.getState().billingEvents).toHaveLength(0);
        });

        it('rejects invalid amount on update', () => {
            const svc = createService();
            expect(() => svc.updateBill(101, { amount: -5 })).toThrow('greater than zero');
        });

        it('rejects NaN amount on update', () => {
            const svc = createService();
            expect(() => svc.updateBill(101, { amount: 'abc' })).toThrow('greater than zero');
        });

        it('coerces string amount to number', () => {
            const svc = createService();
            svc.updateBill(101, { amount: '150' });
            expect(svc.getState().bills.find(b => b.id === 101).amount).toBe(150);
        });

        it('rejects non-http(s) website on update', () => {
            const svc = createService();
            expect(() => svc.updateBill(101, { website: 'ftp://bad.com' }))
                .toThrow('http:// or https://');
        });

        it('accepts valid website on update', () => {
            const svc = createService();
            svc.updateBill(101, { website: 'https://isp.com' });
            expect(svc.getState().bills.find(b => b.id === 101).website).toBe('https://isp.com');
        });

        it('accepts clearing website to empty string', () => {
            const svc = createService();
            svc.updateBill(101, { website: '' });
            expect(svc.getState().bills.find(b => b.id === 101).website).toBe('');
        });
    });

    describe('removeBill', () => {
        it('removes bill and emits BILL_DELETED event', () => {
            const svc = createService();
            svc.removeBill(101);
            expect(svc.getState().bills).toHaveLength(0);
            const events = svc.getState().billingEvents;
            expect(events.length).toBe(1);
            expect(events[0].eventType).toBe('BILL_DELETED');
            expect(events[0].payload.billName).toBe('Internet');
        });
    });

    describe('toggleBillMember', () => {
        it('adds a member to a bill', () => {
            const svc = createService();
            svc.toggleBillMember(101, 3); // Carol not in Internet
            expect(svc.getState().bills[0].members).toContain(3);
            const event = svc.getState().billingEvents.find(e => e.eventType === 'MEMBER_ADDED_TO_BILL');
            expect(event).toBeDefined();
            expect(event.payload.memberName).toBe('Carol');
        });

        it('removes a member from a bill', () => {
            const svc = createService();
            svc.toggleBillMember(101, 1); // Alice is in Internet
            expect(svc.getState().bills[0].members).not.toContain(1);
            const event = svc.getState().billingEvents.find(e => e.eventType === 'MEMBER_REMOVED_FROM_BILL');
            expect(event).toBeDefined();
        });

        it('throws for non-existent bill', () => {
            const svc = createService();
            expect(() => svc.toggleBillMember(999, 1)).toThrow('not found');
        });
    });

    // ── Payments ──

    describe('recordPayment', () => {
        it('records a payment and emits event', () => {
            const svc = createService();
            const entry = svc.recordPayment({ memberId: 2, amount: 100, method: 'venmo', note: 'Thanks' });
            expect(entry.amount).toBe(100);
            expect(entry.method).toBe('venmo');
            expect(svc.getState().payments).toHaveLength(2);
            const event = svc.getState().billingEvents.find(e => e.eventType === 'PAYMENT_RECORDED');
            expect(event).toBeDefined();
            expect(event.payload.memberName).toBe('Bob');
        });

        it('rejects zero amount', () => {
            const svc = createService();
            expect(() => svc.recordPayment({ memberId: 1, amount: 0 })).toThrow('greater than zero');
        });

        it('rejects unknown member', () => {
            const svc = createService();
            expect(() => svc.recordPayment({ memberId: 999, amount: 50 })).toThrow('not found');
        });

        it('defaults method to other', () => {
            const svc = createService();
            const entry = svc.recordPayment({ memberId: 1, amount: 10 });
            expect(entry.method).toBe('other');
        });

        it('distributes payment proportionally across household when distribute=true', () => {
            // Bob (id:2) has Carol (id:3) linked. Add Carol to the bill so she has a share.
            const svc = createService();
            svc._setState({
                ...svc.getState(),
                bills: [
                    { id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', logo: '', website: '', members: [1, 2, 3] }
                ]
            });
            const result = svc.recordPayment({ memberId: 2, amount: 120, method: 'venmo', distribute: true });
            // Should create multiple payment entries
            expect(Array.isArray(result)).toBe(true);
            expect(result.length).toBe(2); // Bob + Carol
            // Total should equal original amount
            const total = result.reduce((s, e) => s + e.amount, 0);
            expect(total).toBeCloseTo(120, 2);
            // Both Bob and Carol should have payments
            expect(result.some(e => e.memberId === 2)).toBe(true);
            expect(result.some(e => e.memberId === 3)).toBe(true);
            // Events emitted with distributed: true
            const events = svc.getState().billingEvents.filter(e => e.eventType === 'PAYMENT_RECORDED' && e.payload.distributed);
            expect(events.length).toBe(2);
        });

        it('records single payment when distribute=false for household member', () => {
            const svc = createService();
            const entry = svc.recordPayment({ memberId: 2, amount: 100, distribute: false });
            expect(Array.isArray(entry)).toBe(false);
            expect(entry.memberId).toBe(2);
            expect(entry.amount).toBe(100);
        });

        it('records single payment when distribute=true but member has no linked members', () => {
            const svc = createService();
            const entry = svc.recordPayment({ memberId: 1, amount: 50, distribute: true });
            expect(Array.isArray(entry)).toBe(false);
            expect(entry.memberId).toBe(1);
        });
    });

    // ── Payment Reversal ──

    describe('reversePayment', () => {
        it('creates a reversal entry and marks original as reversed', () => {
            const svc = createService();
            const result = svc.reversePayment('pay_1');
            expect(result.original.reversed).toBe(true);
            expect(result.reversal.type).toBe('reversal');
            expect(result.reversal.amount).toBe(-50);
            expect(result.reversal.reversesPaymentId).toBe('pay_1');
        });

        it('emits PAYMENT_REVERSED event', () => {
            const svc = createService();
            svc.reversePayment('pay_1');
            const event = svc.getState().billingEvents.find(e => e.eventType === 'PAYMENT_REVERSED');
            expect(event).toBeDefined();
            expect(event.payload.reversedPaymentId).toBe('pay_1');
        });

        it('rejects unknown payment', () => {
            const svc = createService();
            expect(() => svc.reversePayment('pay_999')).toThrow('not found');
        });

        it('rejects already-reversed payment', () => {
            const svc = createService();
            svc.reversePayment('pay_1');
            expect(() => svc.reversePayment('pay_1')).toThrow('already reversed');
        });

        it('rejects reversing a reversal entry', () => {
            const svc = createService();
            const result = svc.reversePayment('pay_1');
            expect(() => svc.reversePayment(result.reversal.id)).toThrow('Cannot reverse a reversal');
        });
    });

    describe('updatePayment', () => {
        it('updates payment method and note', () => {
            const svc = createService();
            const updated = svc.updatePayment('pay_1', { method: 'zelle', note: 'Updated note' });
            expect(updated.method).toBe('zelle');
            expect(updated.note).toBe('Updated note');
            const payment = svc.getState().payments.find(p => p.id === 'pay_1');
            expect(payment.method).toBe('zelle');
        });

        it('emits PAYMENT_UPDATED event with before/after values', () => {
            const svc = createService();
            svc.updatePayment('pay_1', { method: 'zelle' });
            const event = svc.getState().billingEvents.find(e => e.eventType === 'PAYMENT_UPDATED');
            expect(event).toBeDefined();
            expect(event.payload.paymentId).toBe('pay_1');
            expect(event.payload.previousMethod).toBe('cash');
            expect(event.payload.newMethod).toBe('zelle');
        });

        it('returns original unchanged when no fields differ', () => {
            const svc = createService();
            const original = svc.getState().payments.find(p => p.id === 'pay_1');
            const result = svc.updatePayment('pay_1', { method: original.method });
            expect(result).toEqual(original);
            // No event emitted
            const events = svc.getState().billingEvents.filter(e => e.eventType === 'PAYMENT_UPDATED');
            expect(events.length).toBe(0);
        });

        it('rejects unknown payment', () => {
            const svc = createService();
            expect(() => svc.updatePayment('pay_999', { method: 'zelle' })).toThrow('not found');
        });

        it('rejects editing a reversed payment', () => {
            const svc = createService();
            svc.reversePayment('pay_1');
            expect(() => svc.updatePayment('pay_1', { method: 'zelle' })).toThrow('reversed');
        });

        it('rejects editing a reversal entry', () => {
            const svc = createService();
            const result = svc.reversePayment('pay_1');
            expect(() => svc.updatePayment(result.reversal.id, { method: 'zelle' })).toThrow('reversal');
        });

        it('no-ops on legacy payment with missing method/note when dialog defaults are sent', () => {
            // Legacy payments may lack method and note fields entirely.
            // The edit dialog defaults to method='other' and note='', so saving
            // without changes sends those defaults — should not produce a diff.
            const svc = createService();
            // Inject a legacy payment with no method or note
            const state = svc.getState();
            const legacyPayment = { id: 'pay_legacy', memberId: 1, amount: 25, receivedAt: '2025-06-01' };
            svc._setState({ payments: [...state.payments, legacyPayment] });

            const result = svc.updatePayment('pay_legacy', { method: 'other', note: '' });
            expect(result).toEqual(legacyPayment);
            const events = svc.getState().billingEvents.filter(e => e.eventType === 'PAYMENT_UPDATED');
            expect(events.length).toBe(0);
        });
    });

    // ── Settings ──

    describe('issueRefund', () => {
        // Alice (id 1, solo) owes 600 on Internet; overpay so the household carries a credit.
        function withCredit(amount = 700) {
            const svc = createService();
            svc._setState({ payments: [{ id: 'pay_1', memberId: 1, amount, receivedAt: '2026-01-01', note: '', method: 'cash' }] });
            return svc;
        }

        function householdCredit(svc, memberId) {
            const { familyMembers, bills, payments, creditAdjustments, owedAdjustments } = svc.getState();

            return getHouseholdFinancials(familyMembers.find(m => m.id === memberId), { familyMembers, bills, payments, creditAdjustments, owedAdjustments }, { reopenedAdjustmentIds: null });
        }

        it('records a refund to creditAdjustments and triggers save', () => {
            const svc = withCredit();
            const entry = svc.issueRefund({ memberId: 1, amount: 100, method: 'venmo', reason: 'Overpaid' });
            expect(entry.type).toBe('refund');
            expect(entry.status).toBe('recorded');
            expect(entry.amount).toBe(100);
            expect(entry.memberId).toBe(1);
            expect(svc.getState().creditAdjustments).toHaveLength(1);
        });

        it('clears the household credit so Net Contribution nets to owed (Model B, no confirmation)', () => {
            const svc = withCredit(); // credit 100
            svc.issueRefund({ memberId: 1, amount: 100, method: 'venmo', reason: 'Overpaid' });
            const f = householdCredit(svc, 1);
            expect(f.credit).toBe(0);
            expect(f.netContribution).toBeCloseTo(600, 5); // == owed
        });

        it('caps the refund at the household credit (rejects an amount over it)', () => {
            const svc = withCredit(); // credit 100
            expect(() => svc.issueRefund({ memberId: 1, amount: 150, reason: 'x' })).toThrow(/exceed|credit/i);
        });

        // #688: Alice owes $600 (half of Internet, $100/mo); a $900 credit carried in from 2025
        // leaves $300 unused. No payment backs it, and it is refundable like any Credit.
        function withUnusedCarriedCredit(extra = []) {
            const svc = createService();
            svc._setState({ payments: [], owedAdjustments: [
                { id: 'coadj_2025_1', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2025', amount: -900 }, ...extra] });
            return svc;
        }

        it('offers and caps the refund on a Credit that includes an unused carried-in credit, and leaves the household Settled (#688)', () => {
            const svc = withUnusedCarriedCredit();
            expect(householdCredit(svc, 1).cents).toMatchObject({ U: 30000, credit: 30000, balance: -30000 });
            expect(() => svc.issueRefund({ memberId: 1, amount: 300.01, reason: 'x' })).toThrow(/Refund cannot exceed the household credit of 300\.00/);
            expect(svc.getState().creditAdjustments || []).toHaveLength(0);
            svc.issueRefund({ memberId: 1, amount: 300, method: 'venmo', reason: 'Unused 2025 credit' });
            // Settled, not Outstanding by the refunded amount.
            expect(householdCredit(svc, 1).cents).toMatchObject({ credit: 0, balance: 0, N: -30000 });
            expect(() => svc.issueRefund({ memberId: 1, amount: 0.01, reason: 'x' })).toThrow(/no credit/i);
        });

        it('lets the leftover carried credit pay a billed Usage Charge before any of it is refundable (#688, fixture 10h)', () => {
            const svc = withUnusedCarriedCredit([{ id: 'oadj_billed', memberId: 1, kind: 'usage_charge', status: 'billed', amount: 50, description: 'Roaming' }]);
            expect(householdCredit(svc, 1).cents).toMatchObject({ B: 5000, U: 30000, credit: 25000 });
            expect(() => svc.issueRefund({ memberId: 1, amount: 250.01, reason: 'x' })).toThrow(/exceed/);
            svc.issueRefund({ memberId: 1, amount: 250, reason: 'Unused 2025 credit' });
            expect(householdCredit(svc, 1).cents).toMatchObject({ credit: 0, balance: 0 });
        });

        it('rejects a household with no credit', () => {
            const svc = createService(); // Alice paid 50 → underpaid, no credit
            expect(() => svc.issueRefund({ memberId: 1, amount: 10, reason: 'x' })).toThrow(/no credit/i);
        });

        it('rejects zero or negative amounts', () => {
            const svc = withCredit();
            expect(() => svc.issueRefund({ memberId: 1, amount: 0, reason: 'x' })).toThrow(/greater than zero/i);
        });

        it('requires a reason', () => {
            const svc = withCredit();
            expect(() => svc.issueRefund({ memberId: 1, amount: 50, reason: '   ' })).toThrow(/reason/i);
        });

        it('rejects an unknown member', () => {
            const svc = withCredit();
            expect(() => svc.issueRefund({ memberId: 999, amount: 50, reason: 'x' })).toThrow(/not found/i);
        });

        it('must target the household primary (rejects a linked member)', () => {
            const svc = createService(); // Carol (3) is linked to Bob (2)
            expect(() => svc.issueRefund({ memberId: 3, amount: 10, reason: 'x' })).toThrow(/primary|household/i);
        });

        it('emits a REFUND_ISSUED billing event', () => {
            const svc = withCredit();
            svc.issueRefund({ memberId: 1, amount: 100, method: 'venmo', reason: 'Overpaid' });
            expect(svc.getState().billingEvents.some(e => e.eventType === 'REFUND_ISSUED')).toBe(true);
        });

        it('is append-only — a partial refund leaves a residual credit', () => {
            const svc = withCredit(); // credit 100
            svc.issueRefund({ memberId: 1, amount: 60, method: 'venmo', reason: 'Partial' });
            expect(svc.getState().creditAdjustments).toHaveLength(1);
            expect(householdCredit(svc, 1).credit).toBeCloseTo(40, 5); // 100 − 60
        });

        it('caps the complete proposed R component instead of a rounded requested delta', () => {
            const svc = withCredit(600.01);
            svc._setState({ creditAdjustments: [{ id: 'past', memberId: 1, type: 'refund', status: 'recorded', amount: 0.004 }] });
            // q(0.004 + 0.01) is 1 cent: the request is safe in the full candidate.
            svc.issueRefund({ memberId: 1, amount: 0.01, reason: 'All available credit' });
            expect(householdCredit(svc, 1).cents.balance).toBe(0);
            const rejected = withCredit(600.01);
            rejected._setState({ creditAdjustments: [{ id: 'past', memberId: 1, type: 'refund', status: 'recorded', amount: -0.005 }] });
            // Before R=-1 cent => credit=2 cents; q(-0.005 + 0.02)=2 cents
            // would over-dispose by a cent, so nominal credit is not a safe cap.
            const before = structuredClone(rejected.getState());
            expect(() => rejected.issueRefund({ memberId: 1, amount: 0.02, reason: 'Too much' })).toThrow(/exceed/);
            expect(rejected.getState()).toEqual(before);
        });

        it('throws on a read-only year', () => {
            const svc = withCredit();
            svc._setState({ activeYear: { id: '2024', status: 'closed' } });
            expect(() => svc.issueRefund({ memberId: 1, amount: 50, reason: 'x' })).toThrow(/read-only/i);
        });
    });

    describe('updateSettings', () => {
        it('merges settings', () => {
            const svc = createService();
            svc.updateSettings({ emailMessage: 'New template' });
            expect(svc.getState().settings.emailMessage).toBe('New template');
            // Other settings preserved
            expect(svc.getState().settings.paymentLinks).toEqual([]);
        });

        it('throws when year is read-only', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2024', status: 'closed' } });
            expect(() => svc.updateSettings({ emailMessage: 'x' })).toThrow('read-only');
        });
    });

    // ── _guardReadOnly ──

    describe('_guardReadOnly', () => {
        it('throws for closed year', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2024', status: 'closed' } });
            expect(() => svc._guardReadOnly()).toThrow('read-only');
        });

        it('throws for archived year', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2024', status: 'archived' } });
            expect(() => svc._guardReadOnly()).toThrow('read-only');
        });

        it('throws when no active year', () => {
            const svc = createService();
            svc._setState({ activeYear: null });
            expect(() => svc._guardReadOnly()).toThrow('No active billing year');
        });

        it('passes for open year', () => {
            const svc = createService();
            expect(() => svc._guardReadOnly()).not.toThrow();
        });

        it('passes for settling year', () => {
            const svc = createService();
            svc._setState({ activeYear: { id: '2026', status: 'settling' } });
            expect(() => svc._guardReadOnly()).not.toThrow();
        });
    });
});
