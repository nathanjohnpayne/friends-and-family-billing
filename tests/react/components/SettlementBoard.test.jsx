import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SettlementBoard from '@/app/components/SettlementBoard.jsx';
import { calculateAnnualSummary, calculateSettlementMetrics, getDeferredUsageChargeTotalForMember, getHouseholdDeferredCharges, getHouseholdFinancials, getPaymentTotalForMember, getServiceCreditTotalForMember, getBilledUsageChargeTotalForMember } from '@/lib/calculations.js';
import { projectHouseholdDisplay } from '@/lib/financial-display.js';
import { planHouseholdEdit } from '@/lib/household.js';
import { formatAnnualSummaryCurrency as money } from '@/lib/formatting.js';

const members = [
    { id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [3], paymentReceived: 0 },
    { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    { id: 3, name: 'Carol', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
];

const bills = [
    { id: 101, name: 'Internet', amount: 120, billingFrequency: 'monthly', members: [1, 2, 3] }
];

/** The card of the household that has a member called `name`, or undefined */
function cardOf(name) {
    return screen.queryAllByRole('region').find(r => new RegExp('\\b' + name + '\\b').test(
        r.getAttribute('aria-label') + ' ' + r.querySelector('.settlement-card-meta').textContent));
}

/** Expand a household's card with its Details button */
function expandCard(name) {
    fireEvent.click(within(cardOf(name)).getByRole('button', { name: /^Details for / }));
}

/** "Credit" text on the board itself, excluding the filter bar's always-present Credit chip */
function creditOnBoard() {
    return screen.queryAllByText('Credit').filter(n => !n.closest('.settlement-filters'));
}

/** Open the Send or Adjust menu of the only expanded card and return it */
function openMenu(name) {
    const trigger = screen.getByRole('button', { name: new RegExp(name === 'Send' ? '^Send to ' : '^Adjust ') });
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
    return screen.getByRole('menu');
}

/** An item of that menu, or null */
const menuItem = (menu, name) => within(openMenu(menu)).queryByRole('menuitem', { name });

/** A member's row in an expanded card */
function memberRow(name) {
    return screen.getByRole('button', { name: new RegExp('breakdown for ' + name + '$') }).closest('li');
}

/** Toggle one member's bill breakdown */
function toggleMember(name) {
    fireEvent.click(within(memberRow(name)).getByRole('button'));
}

/** [Owed, Paid, Balance or Credit] as printed in a card header or a member row */
function figuresIn(element) {
    return [...element.querySelectorAll('.settlement-summary-box')].map(box => box.lastElementChild.textContent);
}

/** Members with different bill sets: Alice on Internet only, Carol on Streaming only */
const differentBillMembers = [
    { id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [3], paymentReceived: 0 },
    { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    { id: 3, name: 'Carol', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
];

const differentBills = [
    { id: 101, name: 'Internet', amount: 120, billingFrequency: 'monthly', members: [1, 2] },
    { id: 102, name: 'Streaming', amount: 24, billingFrequency: 'monthly', members: [2, 3] }
];

/** Household with two linked members for independence testing */
const twoLinkedMembers = [
    { id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [3, 4], paymentReceived: 0 },
    { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    { id: 3, name: 'Carol', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    { id: 4, name: 'Dave', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
];

const twoLinkedBills = [
    { id: 101, name: 'Internet', amount: 120, billingFrequency: 'monthly', members: [1, 2, 3, 4] }
];

describe('SettlementBoard', () => {
    it('renders nothing when no members', () => {
        const { container } = render(
            <SettlementBoard familyMembers={[]} bills={[]} payments={[]} readOnly={false} />
        );
        expect(container.innerHTML).toBe('');
    });

    it('renders settlement header and filter chips', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Settlement Board')).toBeInTheDocument();
        const filterButtons = screen.getAllByRole('button');
        const chipLabels = filterButtons.map(b => b.textContent);
        expect(chipLabels.some(t => t.includes('All'))).toBe(true);
        expect(chipLabels.some(t => t.includes('Outstanding'))).toBe(true);
        expect(chipLabels.some(t => t.includes('Settled'))).toBe(true);
    });

    it('shows one top-level card per household or individual', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getAllByRole('region').map(r => r.getAttribute('aria-label')))
            .toEqual(['Settlement for Alice & Carol', 'Settlement for Bob']);
    });

    it('shows outstanding status when unpaid', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        const badges = screen.getAllByText('Outstanding');
        expect(badges.length).toBeGreaterThanOrEqual(1);
    });

    it('shows settled status when fully paid', () => {
        const payments = [
            { id: 'source-1', memberId: 1, amount: 480, method: 'cash' },
            { id: 'source-2', memberId: 2, amount: 480, method: 'cash' },
            { id: 'source-3', memberId: 3, amount: 480, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        const badges = screen.getAllByText('Settled');
        expect(badges.length).toBeGreaterThanOrEqual(1);
    });

    it('expands card to show bill breakdown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getByText('Contact')).toBeInTheDocument();
        expect(screen.queryByText('Internet')).toBeNull();
        toggleMember('Alice');
        expect(within(memberRow('Alice')).getByText('Internet')).toBeInTheDocument();
    });

    it('shows every member as a row in the expanded view', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const rows = within(screen.getByRole('list', { name: 'Members of Alice & Carol' })).getAllByRole('listitem');
        expect(rows.map(r => r.querySelector('strong').textContent)).toEqual(['Alice', 'Carol']);
    });

    it('filters by status', () => {
        const payments = [
            { id: 'source-4', memberId: 1, amount: 480, method: 'cash' },
            { id: 'source-5', memberId: 3, amount: 480, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        const filterButtons = screen.getAllByRole('button');
        const settledChip = filterButtons.find(b => b.textContent.includes('Settled'));
        fireEvent.click(settledChip);
        expect(cardOf('Alice')).toBeInTheDocument();
        expect(screen.queryByText('Bob')).toBeNull();
    });

    it('counts Settled and Credit apart, together equal to the Settled KPI (#553)', () => {
        const payments = [
            { id: 'kpi-1', memberId: 1, amount: 960, method: 'cash' }, // Alice + Carol owe 960 → Settled
            { id: 'kpi-2', memberId: 2, amount: 600, method: 'cash' }  // Bob owes 480 → Credit
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expect(calculateSettlementMetrics(members, bills, payments).paidCount).toBe(2);
        for (const name of ['All 2', 'Outstanding 0', 'Partial 0', 'Settled 1', 'Credit 1']) {
            expect(screen.getByRole('button', { name })).toBeInTheDocument();
        }
    });

    it('counts and filters households holding a Credit', () => {
        const payments = [{ id: 'source-6', memberId: 2, amount: 600, method: 'cash' }]; // Bob owes 480 → Credit
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        const creditChip = screen.getAllByRole('button').find(b => b.classList.contains('settlement-filter-chip') && b.textContent.startsWith('Credit'));
        expect(within(creditChip).getByText('1')).toBeInTheDocument();
        fireEvent.click(creditChip);
        expect(cardOf('Bob')).toBeInTheDocument();
        expect(cardOf('Alice')).toBeUndefined();
    });

    it('shows "no households" message when filter has no matches', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        const filterButtons = screen.getAllByRole('button');
        const settledChip = filterButtons.find(b => b.textContent.includes('Settled'));
        fireEvent.click(settledChip);
        expect(screen.getByText('No households match this filter.')).toBeInTheDocument();
    });

    it('titles a household without a surname by its members, with the member count', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(within(cardOf('Alice')).getByText('Alice & Carol')).toBeInTheDocument();
        expect(within(cardOf('Alice')).getByText('2 members')).toBeInTheDocument();
    });

    it('names the household from its stored name or shared surname', () => {
        const named = [
            { id: 1, name: 'Erik Lindqvist', email: '', phone: '', avatar: '', linkedMembers: [3], paymentReceived: 0 },
            { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
            { id: 3, name: 'Anna Lindqvist', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
        ];
        const { rerender } = render(<SettlementBoard familyMembers={named} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Lindqvist household')).toBeInTheDocument();
        expect(screen.getByText('Erik & Anna · 2 members')).toBeInTheDocument();
        const stored = named.map(m => m.id === 1 ? { ...m, householdName: 'Lake House' } : m);
        rerender(<SettlementBoard familyMembers={stored} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Lake House household')).toBeInTheDocument();
        expect(screen.getByText('Erik & Anna · 2 members')).toBeInTheDocument();
    });

    it('shows Individual label for standalone members', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Individual')).toBeInTheDocument();
    });

    it('shows one avatar per member in the header, and no +N badge', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(cardOf('Alice').querySelectorAll('.settlement-avatars > .settlement-avatar')).toHaveLength(2);
        expect(cardOf('Bob').querySelectorAll('.settlement-avatars > .settlement-avatar')).toHaveLength(1);
        expect(screen.queryByText(/^\+\d/)).toBeNull();
    });

    it('shows the Owed, Paid and Balance figures on every card', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getAllByText('Owed')).toHaveLength(2);
        expect(screen.getAllByText('Paid').length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText('Balance').length).toBeGreaterThanOrEqual(1);
    });

    it('shows Details/Hide details toggle text', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getAllByText(/Details/).length).toBeGreaterThanOrEqual(1);
        expandCard('Alice');
        expect(screen.getByText(/Hide details/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Hide details for Alice & Carol' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('shows Record Payment in expanded detail for outstanding members', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        expect(payButtons.length).toBeGreaterThanOrEqual(1);
    });

    it('hides Record Payment button when readOnly', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={true} />);
        expandCard('Alice');
        expect(screen.queryByText('Record Payment')).toBeNull();
    });

    it('opens payment dialog on Record Payment click', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        fireEvent.click(payButtons[0]);
        expect(screen.getByText(/For:/)).toBeInTheDocument();
        expect(screen.getByText('Save Payment')).toBeInTheDocument();
    });

    it('calls onRecordPayment when payment is submitted', () => {
        const onRecordPayment = vi.fn();
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} onRecordPayment={onRecordPayment} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        fireEvent.click(payButtons[0]);
        const amountInput = screen.getByPlaceholderText('0.00');
        fireEvent.change(amountInput, { target: { value: '100' } });
        fireEvent.click(screen.getByText('Save Payment'));
        expect(onRecordPayment).toHaveBeenCalledWith(expect.objectContaining({ memberId: 1,
            amount: 100,
            method: 'cash',
            note: ''
        }));
    });

    it('shows payment error for invalid amount', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        fireEvent.click(payButtons[0]);
        fireEvent.click(screen.getByText('Save Payment'));
        expect(screen.getByText('Enter a valid amount.')).toBeInTheDocument();
    });

    it('hides Record Payment when member is fully settled', () => {
        const payments = [
            { id: 'source-8', memberId: 1, amount: 10000, method: 'cash' },
            { id: 'source-9', memberId: 2, amount: 10000, method: 'cash' },
            { id: 'source-10', memberId: 3, amount: 10000, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expandCard('Alice');
        expect(screen.queryByText('Record Payment')).toBeNull();
    });

    it('shows distribute checkbox for household members in payment dialog', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        fireEvent.click(payButtons[0]);
        expect(screen.getByLabelText(/Distribute across household/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Distribute across household/)).toBeChecked();
    });

    it('passes distribute=true to onRecordPayment for household members', () => {
        const onRecordPayment = vi.fn();
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} onRecordPayment={onRecordPayment} />);
        expandCard('Alice');
        const payButtons = screen.getAllByText('Record Payment');
        fireEvent.click(payButtons[0]);
        fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '200' } });
        fireEvent.click(screen.getByText('Save Payment'));
        expect(onRecordPayment).toHaveBeenCalledWith(expect.objectContaining({ memberId: 1,
            amount: 200,
            distribute: true
        }));
    });

    it('shows Email invoice in the Send menu', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        fireEvent.click(screen.getByRole('button', { name: 'Send to Alice & Carol' }));
        expect(screen.getByRole('menuitem', { name: 'Email invoice…' })).toBeInTheDocument();
    });

    it('shows Payment history and share actions in expanded detail', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        fireEvent.click(screen.getByRole('button', { name: 'Send to Alice & Carol' }));
        expect(screen.getByRole('menuitem', { name: 'New share link…' })).toBeInTheDocument();
        // Payment history appears in detail actions
        const historyButtons = screen.getAllByText('Payment history');
        expect(historyButtons.length).toBeGreaterThanOrEqual(1);
    });

    it('shows Payment history in expanded detail when settled', () => {
        const payments = [
            { id: 'source-12', memberId: 1, amount: 10000, method: 'cash' },
            { id: 'source-13', memberId: 2, amount: 10000, method: 'cash' },
            { id: 'source-14', memberId: 3, amount: 10000, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expandCard('Alice');
        expect(screen.queryByText('Record Payment')).toBeNull();
        const historyButtons = screen.getAllByText('Payment history');
        expect(historyButtons.length).toBeGreaterThanOrEqual(1);
    });

    it('shows breakdown total and household grand total', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Alice');
        expect(screen.getByText(/Total \(Alice\)/)).toBeInTheDocument();
        expect(screen.getByText('Household total · 2 members')).toBeInTheDocument();
    });

    it('shows formula in bill breakdown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Alice');
        // Internet: $120/month × 12 ÷ 3 members = $480.00
        expect(screen.getByText(/\$120\.00 \/ month × 12 ÷ 3 members = \$480\.00/)).toBeInTheDocument();
    });

    it('labels the household contact without hierarchy wording', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getAllByText('Contact')).toHaveLength(1);
        expect(within(memberRow('Alice')).getByText('Contact')).toBeInTheDocument();
        expect(screen.queryByText(/Primary|Linked|Other Household|parent|child|head of|owner|payer/i)).toBeNull();
    });

    it('draws every member row with the same structure, whoever the contact is', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const shape = row => [...row.querySelectorAll('*')].filter(n => !n.matches('.household-contact-tag'))
            .map(n => n.tagName + '.' + (n.getAttribute('class') || ''));
        expect(shape(memberRow('Carol'))).toEqual(shape(memberRow('Alice')));
        expect(memberRow('Carol').parentElement).toBe(memberRow('Alice').parentElement);
    });

    it('the household total comes once, after the member rows', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const total = screen.getByText(/^Household total/);
        for (const name of ['Alice', 'Carol']) {
            expect(memberRow(name).compareDocumentPosition(total) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    });

    it('a member row says whether its breakdown is shown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getByRole('button', { name: /^1 bill · show breakdown.* for Carol$/ })).toHaveAttribute('aria-expanded', 'false');
        toggleMember('Carol');
        expect(screen.getByRole('button', { name: /^1 bill · hide breakdown.* for Carol$/ })).toHaveAttribute('aria-expanded', 'true');
    });

    it('every member breakdown in a household defaults to collapsed', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.queryByText(/^Total \(/)).toBeNull();
    });

    it('a member toggle expands that member’s bill breakdown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Carol');
        expect(within(memberRow('Carol')).getByText('Total (Carol)')).toBeInTheDocument();
    });

    it('lists a member’s own bills even when another member has the same ones', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Carol');
        expect(within(memberRow('Carol')).getByText('Internet')).toBeInTheDocument();
        expect(screen.queryByText(/Same bills as/)).toBeNull();
    });

    it('shows individual formulas when bill sets differ', () => {
        render(<SettlementBoard familyMembers={differentBillMembers} bills={differentBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Carol');
        expect(within(memberRow('Carol')).getByText('Streaming')).toBeInTheDocument();
        expect(within(memberRow('Carol')).queryByText('Internet')).toBeNull();
    });

    it('a member’s breakdown total matches their Owed figure', () => {
        render(<SettlementBoard familyMembers={differentBillMembers} bills={differentBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Carol');
        // Carol's Streaming: $24/month × 12 ÷ 2 members = $144.00
        const totalRow = screen.getByText(/Total \(Carol\)/).closest('.settlement-breakdown-total');
        expect(totalRow).not.toBeNull();
        expect(totalRow.textContent).toContain('$144.00');
        expect(figuresIn(memberRow('Carol'))[0]).toBe('$144.00');
    });

    it('member expand/collapse is independent per member', () => {
        render(<SettlementBoard familyMembers={twoLinkedMembers} bills={twoLinkedBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleMember('Carol');
        // Carol expanded, Alice and Dave still collapsed
        expect(screen.getAllByText(/^Total \(/).map(n => n.textContent)).toEqual(['Total (Carol)']);
    });

    it('a household of one opens straight to its breakdown, with no contact tag or repeated total', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expandCard('Bob');
        expect(screen.getAllByText(/^Total \(/).map(n => n.textContent)).toEqual(['Total (Bob)']);
        const bob = within(cardOf('Bob'));
        expect(bob.queryByText('Contact')).toBeNull();
        expect(bob.queryByText(/^Household total|^Total$/)).toBeNull();
        toggleMember('Bob');
        expect(screen.queryByText('Total (Bob)')).toBeNull();
    });

    it('shows Owed, Paid and Balance on every member row', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        for (const name of ['Alice', 'Carol']) {
            for (const label of ['Owed', 'Paid', 'Balance']) expect(within(memberRow(name)).getByText(label)).toBeInTheDocument();
        }
    });

    it('shows the Households count', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText(/Households 1/)).toBeInTheDocument();
    });
});

// ──────────────── Household credit display (#316) ────────────────
//
// Each household here owes $480/yr on Internet ($120/mo × 12 ÷ 3 members).
// Bob is an independent member; Alice + Carol form a household.

describe('SettlementBoard — household credit', () => {
    it('shows a Credit box with the overpaid amount for an overpaid household', () => {
        const payments = [{ id: 'source-15', memberId: 2, amount: 548.98, method: 'cash' }]; // owed 480 → credit 68.98
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        // Both the summary box label and the status badge read "Credit" (RD-09).
        const bobCard = screen.getByText('Bob').closest('.settlement-card');
        expect(within(bobCard).getAllByText('Credit')).toHaveLength(2);
        expect(within(bobCard).getByText('$68.98')).toBeInTheDocument();
    });

    it('shows a Credit badge (never Overpaid) for a household carrying an unresolved credit', () => {
        const payments = [{ id: 'source-16', memberId: 2, amount: 600, method: 'cash' }];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expect(creditOnBoard().length).toBeGreaterThanOrEqual(1);
        expect(screen.queryByText(/overpaid/i)).toBeNull();
    });

    it('reads Settled (not Credit) when a recorded refund brings Net Contribution down to owed', () => {
        // Bob paid 600 (owed 480) but a recorded refund of 120 nets his contribution back to 480.
        const payments = [{ id: 'source-17', memberId: 2, amount: 600, method: 'cash' }];
        const creditAdjustments = [{ id: 'c1', memberId: 2, type: 'refund', amount: 120, status: 'recorded' }];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={payments}
                creditAdjustments={creditAdjustments}
                readOnly={false}
            />
        );
        expect(screen.getAllByText('Settled').length).toBeGreaterThanOrEqual(1);
        expect(creditOnBoard()).toHaveLength(0); // credit resolved → no Credit box, no Credit badge
    });

    it('nets internal household imbalance out — primary overpaid + linked underpaid shows no household credit', () => {
        // Alice (primary) + Carol (linked) each owe 480. Alice overpays 80, Carol underpays 80.
        // Household Net Contribution (960) equals owed (960): no household-level credit (ADR 0001).
        const payments = [
            { id: 'source-18', memberId: 1, amount: 560, method: 'cash' },
            { id: 'source-19', memberId: 3, amount: 400, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expect(creditOnBoard()).toHaveLength(0);
    });

    it('labels a linked member who overpaid their own share Settled, never Credit', () => {
        // Carol (linked) pays 560 of her 480; Alice (primary) pays 400 of hers. The household
        // nets to owed, so no household Credit exists and Carol's member badge must not invent one.
        const payments = [
            { id: 'source-20', memberId: 1, amount: 400, method: 'cash' },
            { id: 'source-21', memberId: 3, amount: 560, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expandCard('Alice');
        expect(within(memberRow('Carol')).getByText('Settled')).toBeInTheDocument();
        expect(creditOnBoard()).toHaveLength(0);
    });

    it('shows a collectable Balance and Record Payment when Net Contribution falls below owed', () => {
        // Bob owes 480, paid 600, but a recorded carry-forward of 200 nets him to 400 —
        // below owed (an over-disposition later slices must prevent). The board must stay
        // internally consistent: a real Balance and the Record Payment action, never "Paid".
        const payments = [{ id: 'source-22', memberId: 2, amount: 600, method: 'cash' }];
        const creditAdjustments = [{ id: 'c1', memberId: 2, type: 'carry_forward', amount: 200, status: 'recorded' }];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={payments}
                creditAdjustments={creditAdjustments}
                readOnly={false}
            />
        );
        expect(creditOnBoard()).toHaveLength(0);         // net is below owed, not a credit
        expect(screen.getByText('$80.00')).toBeInTheDocument();   // Balance = owed 480 − net 400
        expandCard('Bob');
        expect(screen.getAllByText('Record Payment').length).toBeGreaterThanOrEqual(1);
    });
});

// ──────────────── Deferred usage charges (#317) ────────────────
//
// A deferred Usage Charge is recorded + visible but NOT yet billed: it must not
// change Annual/Paid/Balance, but the board surfaces a per-household pending
// count + running total and an "Add Charge" entry point.

describe('SettlementBoard — deferred usage charges', () => {
    it('shows a per-household pending charges total and count', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 2, kind: 'usage_charge', amount: 12.5, status: 'deferred', description: 'Roaming', incurredDate: '2025-02-01' },
            { id: 'o2', memberId: 2, kind: 'usage_charge', amount: 7.5, status: 'deferred', description: 'Add-on', incurredDate: '2025-03-01' }
        ];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={owedAdjustments}
                readOnly={false}
            />
        );
        // "Pending charges: $20.00" surfaced on Bob's card
        expect(screen.getByText(/Pending charges:\s*\$20\.00/)).toBeInTheDocument();
        expect(screen.getByText(/\(2 charges\)/)).toBeInTheDocument();
    });

    it('aggregates pending charges at the household grain (primary + linked)', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'usage_charge', amount: 10, status: 'deferred', description: 'Alice charge', incurredDate: '2025-02-01' },
            { id: 'o2', memberId: 3, kind: 'usage_charge', amount: 5, status: 'deferred', description: 'Carol charge', incurredDate: '2025-03-01' }
        ];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={owedAdjustments}
                readOnly={false}
            />
        );
        expect(screen.getByText(/Pending charges:\s*\$15\.00/)).toBeInTheDocument();
    });

    it('does not show a pending charges line for a household with no deferred charges', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} owedAdjustments={[]} readOnly={false} />);
        expect(screen.queryByText(/Pending charges:/)).toBeNull();
    });

    it('does NOT change the Annual/Balance figures (a deferred charge is not yet owed)', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 2, kind: 'usage_charge', amount: 999, status: 'deferred', description: 'Huge', incurredDate: '2025-02-01' }
        ];
        const payments = [{ id: 'source-23', memberId: 2, amount: 480, method: 'cash' }]; // Bob fully settled on bills
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={payments}
                owedAdjustments={owedAdjustments}
                readOnly={false}
            />
        );
        // Bob still reads Settled despite the large deferred charge
        const bobCard = screen.getByText('Bob').closest('.settlement-card');
        expect(bobCard).not.toBeNull();
        expect(within(bobCard).getByText('Settled')).toBeInTheDocument();
    });

    it('a BILLED usage charge raises owed so the household card no longer reads Settled (#320 P1)', () => {
        // Contrast with the deferred case above: a BILLED Charge Notice is present-tense money,
        // so it raises Bob's owed. The card must thread owedAdjustments into getHouseholdFinancials
        // and reflect it (not "Settled"), matching the dashboard Outstanding KPI — not just the
        // gross bill split.
        const owedAdjustments = [
            { id: 'o1', memberId: 2, kind: 'usage_charge', amount: 40, status: 'billed', description: 'Roaming', incurredDate: '2025-02-01' }
        ];
        const payments = [{ id: 'source-24', memberId: 2, amount: 480, method: 'cash' }]; // settled on bills, not the billed charge
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={payments}
                owedAdjustments={owedAdjustments}
                readOnly={false}
            />
        );
        const bobCard = screen.getByText('Bob').closest('.settlement-card');
        expect(bobCard).not.toBeNull();
        expect(within(bobCard).queryByText('Settled')).toBeNull();
        expect(within(bobCard).getByText(/Partial|Outstanding/)).toBeInTheDocument();
    });

    it('offers Add usage charge in the Adjust menu and fires onAddCharge', () => {
        const onAddCharge = vi.fn();
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={[]}
                readOnly={false}
                onAddCharge={onAddCharge}
            />
        );
        expandCard('Bob');
        const addBtn = menuItem('Adjust', 'Add usage charge…');
        fireEvent.click(addBtn);
        expect(onAddCharge).toHaveBeenCalledWith(2);
    });

    it('hides the Add usage charge action when readOnly', () => {
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={[]}
                readOnly={true}
                onAddCharge={vi.fn()}
            />
        );
        expandCard('Bob');
        expect(screen.queryByRole('button', { name: /^Adjust / })).toBeNull();
        expect(screen.queryByText('Add usage charge…')).toBeNull();
    });
});

// ──────────────── Bill Charges action (Charge Notice, #320) ────────────────
//
// When a household carries deferred charges, the admin can off-cycle-bill them via a
// Charge Notice. The action appears in the expanded card and fires onBillCharges.

describe('SettlementBoard — Bill Charges (#320)', () => {
    it('shows a Bill Charges action when the household has deferred charges and fires onBillCharges', () => {
        const onBillCharges = vi.fn();
        const owedAdjustments = [
            { id: 'o1', memberId: 2, kind: 'usage_charge', amount: 12.5, status: 'deferred', description: 'Roaming', incurredDate: '2026-02-01' }
        ];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={owedAdjustments}
                readOnly={false}
                onBillCharges={onBillCharges}
            />
        );
        expandCard('Bob');
        const btn = menuItem('Adjust', 'Bill charges · $12.50');
        fireEvent.click(btn);
        expect(onBillCharges).toHaveBeenCalledWith(2);
    });

    it('does NOT show Bill Charges when the household has no deferred charges', () => {
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={[]}
                readOnly={false}
                onAddCharge={vi.fn()}
                onBillCharges={vi.fn()}
            />
        );
        expandCard('Bob');
        expect(menuItem('Adjust', /^Bill charges/)).toBeNull();
    });

    it('hides Bill Charges when readOnly', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 2, kind: 'usage_charge', amount: 12.5, status: 'deferred', description: 'Roaming', incurredDate: '2026-02-01' }
        ];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={owedAdjustments}
                readOnly={true}
                onBillCharges={vi.fn()}
            />
        );
        expandCard('Bob');
        expect(screen.queryByRole('button', { name: /^Adjust / })).toBeNull();
        expect(screen.queryByText(/^Bill charges/)).toBeNull();
    });

    it('aggregates deferred charges across the household for the Bill Charges gate (ADR 0001)', () => {
        // Alice (primary) has no deferred charge but her linked member Carol does →
        // the household still offers Bill Charges, keyed to the primary.
        const onBillCharges = vi.fn();
        const owedAdjustments = [
            { id: 'o1', memberId: 3, kind: 'usage_charge', amount: 9, status: 'deferred', description: 'Carol roaming', incurredDate: '2026-02-01' }
        ];
        render(
            <SettlementBoard
                familyMembers={members}
                bills={bills}
                payments={[]}
                owedAdjustments={owedAdjustments}
                readOnly={false}
                onBillCharges={onBillCharges}
            />
        );
        expandCard('Alice');
        fireEvent.click(menuItem('Adjust', /^Bill charges/));
        expect(onBillCharges).toHaveBeenCalledWith(1); // primary member id
    });
});

// ──────────────── Issue Refund action (#318) ────────────────
//
// Bob (independent) owes $480/yr; paying $548.98 leaves a $68.98 household credit.

describe('SettlementBoard — Issue Refund', () => {
    const overpaid = [{ id: 'source-25', memberId: 2, amount: 548.98, method: 'cash' }];

    it('shows Issue Refund in the expanded card for a household with a credit', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={false} onIssueRefund={() => {}} />);
        expandCard('Bob');
        expect(screen.getAllByText('Issue Refund').length).toBeGreaterThanOrEqual(1);
    });

    it('does not show Issue Refund for a household with no credit', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} onIssueRefund={() => {}} />);
        expandCard('Bob');
        expect(screen.queryByText('Issue Refund')).toBeNull();
    });

    it('hides Issue Refund when readOnly', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={true} onIssueRefund={() => {}} />);
        expandCard('Bob');
        expect(screen.queryByText('Issue Refund')).toBeNull();
    });

    it('opens a refund dialog defaulting the amount to the household credit', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={false} onIssueRefund={() => {}} />);
        expandCard('Bob');
        fireEvent.click(screen.getByText('Issue Refund'));
        expect(screen.getByText('Save Refund')).toBeInTheDocument();
        expect(screen.getByLabelText(/Refund amount/).value).toBe('68.98');
    });

    it('calls onIssueRefund with memberId, amount, method, and reason', () => {
        const onIssueRefund = vi.fn();
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={false} onIssueRefund={onIssueRefund} />);
        expandCard('Bob');
        fireEvent.click(screen.getByText('Issue Refund'));
        fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Overpaid Q1' } });
        fireEvent.click(screen.getByText('Save Refund'));
        expect(onIssueRefund).toHaveBeenCalledWith(expect.objectContaining({ memberId: 2, amount: 68.98, method: 'venmo', reason: 'Overpaid Q1'
        }));
    });

    it('requires a reason before submitting', () => {
        const onIssueRefund = vi.fn();
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={false} onIssueRefund={onIssueRefund} />);
        expandCard('Bob');
        fireEvent.click(screen.getByText('Issue Refund'));
        fireEvent.click(screen.getByText('Save Refund'));
        expect(onIssueRefund).not.toHaveBeenCalled();
        expect(screen.getByText(/reason is required/i)).toBeInTheDocument();
    });

    it('surfaces a refund failure as an inline error and keeps the dialog open', () => {
        // A throwing callback (e.g. the service rejecting an over-cap amount) must
        // not close the dialog — the error shows inline and input is preserved.
        const onIssueRefund = vi.fn(() => { throw new Error('Refund cannot exceed the credit.'); });
        render(<SettlementBoard familyMembers={members} bills={bills} payments={overpaid} readOnly={false} onIssueRefund={onIssueRefund} />);
        expandCard('Bob');
        fireEvent.click(screen.getByText('Issue Refund'));
        fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Overpaid' } });
        fireEvent.click(screen.getByText('Save Refund'));
        expect(onIssueRefund).toHaveBeenCalled();
        expect(screen.getByText(/cannot exceed/i)).toBeInTheDocument(); // inline error
        expect(screen.getByText('Save Refund')).toBeInTheDocument();    // dialog still open
    });
});

describe('SettlementBoard — carried opening balance (#322)', () => {
    // Each member owes $480/yr ($120/mo ÷ 3). Bob is solo.
    it('a carried credit lowers the household Owed total and settles at the reduced amount', () => {
        // Bob carries a −180 credit → effective owed 300. Pay 250 (< reduced owed)
        // so the Owed (300) and Paid (250) figures differ and the Owed is checkable.
        const owedAdjustments = [
            { id: 's1', memberId: 2, kind: 'carry_opening', amount: -180, status: 'carried_in', fromYear: '2025' }
        ];
        const payments = [{ id: 'source-27', memberId: 2, amount: 250, method: 'cash' }];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} owedAdjustments={owedAdjustments} readOnly={false} />);
        const card = screen.getByText('Bob').closest('.settlement-card');
        // Owed shows the reduced 300 (not the full 480); Balance is the 50 shortfall.
        const owedBox = within(card).getByText('Owed').closest('.settlement-summary-box');
        expect(within(owedBox).getByText('$300.00')).toBeInTheDocument();
        const balanceBox = within(card).getByText('Balance').closest('.settlement-summary-box');
        expect(within(balanceBox).getByText('$50.00')).toBeInTheDocument(); // 300 owed − 250 paid
    });

    it('a carried charge raises the household Owed total and surfaces a collectable balance', () => {
        // Bob carries a +120 charge → effective owed 600; pays 480 → owes 120.
        const owedAdjustments = [
            { id: 's1', memberId: 2, kind: 'carry_opening', amount: 120, status: 'carried_in', fromYear: '2025' }
        ];
        const payments = [{ id: 'source-28', memberId: 2, amount: 480, method: 'cash' }];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} owedAdjustments={owedAdjustments} readOnly={false} />);
        const card = screen.getByText('Bob').closest('.settlement-card');
        const owedBox = within(card).getByText('Owed').closest('.settlement-summary-box');
        expect(within(owedBox).getByText('$600.00')).toBeInTheDocument();   // raised Owed
        const balanceBox = within(card).getByText('Balance').closest('.settlement-summary-box');
        expect(within(balanceBox).getByText('$120.00')).toBeInTheDocument();  // collectable Balance
    });
});

describe('SettlementBoard — status glyphs on the filter chips (#575 F15)', () => {
    it('puts a decorative glyph before each status chip label without changing its name', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        for (const name of ['Outstanding 2', 'Partial 0', 'Settled 0', 'Credit 0', 'Open review 0']) {
            const chip = screen.getByRole('button', { name });
            const glyph = chip.firstElementChild;
            expect(glyph.tagName.toLowerCase()).toBe('svg');
            expect(glyph).toHaveAttribute('aria-hidden', 'true');
        }
    });

    it('leaves the All chip without a glyph', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        const all = screen.getByRole('button', { name: 'All 2' });
        expect(all.firstElementChild.tagName.toLowerCase()).not.toBe('svg');
    });

    it('titles the board with a heading', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByRole('heading', { name: 'Settlement Board' })).toBeInTheDocument();
    });
});

describe('SettlementBoard — open Review Requests (RD-03)', () => {
    // Alice (1) heads a household with Carol (3) linked; Bob (2) is independent.
    const reviewOnCarol = [
        { id: 'd1', memberId: 3, status: 'open' },
        { id: 'd2', memberId: 2, status: 'resolved' },
        { id: 'd3', memberId: 2, status: 'rejected' }
    ];

    it('counts households with an open or in-review request, including via a linked member', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={reviewOnCarol} readOnly={false} />);
        expect(screen.getByRole('button', { name: 'Open review 1' })).toBeInTheDocument();
    });

    it('counts an in-review request too, once per household', () => {
        const disputes = [
            { id: 'd1', memberId: 1, status: 'open' },
            { id: 'd2', memberId: 3, status: 'in_review' },
            { id: 'd3', memberId: 2, status: 'in_review' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={disputes} readOnly={false} />);
        expect(screen.getByRole('button', { name: 'Open review 2' })).toBeInTheDocument();
    });

    it('is cross-cutting: it does not change All or the status partition', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={reviewOnCarol} readOnly={false} />);
        expect(screen.getByRole('button', { name: 'All 2' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Outstanding 2' })).toBeInTheDocument();
    });

    it('filters the board to households with an open request', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={reviewOnCarol} readOnly={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open review 1' }));
        expect(cardOf('Alice')).toBeInTheDocument();
        expect(screen.queryByText('Bob')).toBeNull();
    });

    it('shows "no households" when no request is open', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={[{ id: 'd2', memberId: 2, status: 'resolved' }]} readOnly={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open review 0' }));
        expect(screen.getByText('No households match this filter.')).toBeInTheDocument();
    });

    it('marks the household card with a Review request badge beside its settlement badge', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={reviewOnCarol} readOnly={false} />);
        const alice = cardOf('Alice');
        expect(within(alice).getByText('Review request')).toBeInTheDocument();
        expect(within(alice).getByText('Outstanding')).toBeInTheDocument();
        const bob = screen.getByText('Bob').closest('.settlement-card');
        expect(within(bob).queryByText('Review request')).toBeNull();
    });

    it('shows no Review request badge when no disputes are passed', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.queryByText('Review request')).toBeNull();
        expect(screen.getByRole('button', { name: 'Open review 0' })).toBeInTheDocument();
    });
});


describe('activated household cent decisions', () => {
    const solo = [{ id: 1, name: 'Exact', linkedMembers: [] }];
    const annual = amount => [{ id: 'annual', amount, billingFrequency: 'annual', members: [1] }];
    it('rejects a nominal two-cent refund when the complete signed R candidate crosses a cent', async () => {
        const user = userEvent.setup();
        const onIssueRefund = vi.fn();
        render(<SettlementBoard familyMembers={solo} bills={annual(600)} payments={[{ id: 'p', memberId: 1, amount: 600.01 }]}
            creditAdjustments={[{ id: 'r', memberId: 1, amount: -0.005, type: 'refund', status: 'recorded' }]}
            readOnly={false} onIssueRefund={onIssueRefund} />);
        await user.click(screen.getByText('Exact'));
        await user.click(screen.getByText('Issue Refund'));
        await user.clear(screen.getByRole('spinbutton'));
        await user.type(screen.getByRole('spinbutton'), '0.02');
        await user.type(screen.getByLabelText(/Reason/), 'Candidate cap');
        await user.click(screen.getByText('Save Refund'));
        expect(onIssueRefund).not.toHaveBeenCalled();
        expect(screen.getByText(/Refund cannot exceed/)).toBeInTheDocument();
    });

    it('offers payment for a one-cent shortfall and permits a positive overpayment', async () => {
        const user = userEvent.setup();
        const onRecordPayment = vi.fn();
        render(<SettlementBoard familyMembers={solo} bills={annual(0.01)} payments={[]} readOnly={false} onRecordPayment={onRecordPayment} />);
        await user.click(screen.getByText('Exact'));
        await user.click(screen.getByText('Record Payment'));
        await user.clear(screen.getByPlaceholderText('0.00'));
        await user.type(screen.getByPlaceholderText('0.00'), '100');
        await user.click(screen.getByText('Save Payment'));
        expect(onRecordPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 100, memberId: 1 }));
    });

    it('keeps zero-owed positive balance outstanding and zero-owed negative balance in credit', () => {
        const props = { familyMembers: solo, bills: [], payments: [], readOnly: false };
        const { rerender } = render(<SettlementBoard {...props} creditAdjustments={[{ id: 'r', memberId: 1, amount: 0.01, type: 'refund', status: 'recorded' }]} />);
        const card = within(screen.getByRole('region', { name: 'Settlement for Exact' }));
        expect(card.getByText('Outstanding')).toBeInTheDocument();
        expect(card.queryByText('Settled')).not.toBeInTheDocument();
        rerender(<SettlementBoard {...props} payments={[{ id: 'p', memberId: 1, amount: 0.01 }]} />);
        expect(card.getAllByText('Credit').length).toBeGreaterThan(0);
    });

    it.each([1n, Symbol('invalid')])('renders a non-coercible source hold without running legacy display sums', amount => {
        render(<SettlementBoard familyMembers={solo} bills={annual(1)} payments={[{ id: 'bad', memberId: 1, amount }]} readOnly={false} />);
        expect(screen.getByText('Financial data unavailable')).toBeInTheDocument();
    });

    it('withholds real malformed-source money while retaining a valid sibling action', async () => {
        const user = userEvent.setup();
        render(<SettlementBoard familyMembers={[...solo, { id: 2, name: 'Sibling', linkedMembers: [] }]} bills={annual(1)}
            payments={[{ id: 'bad', memberId: 1, amount: '1' }]} readOnly={false} />);
        await user.click(screen.getByText('Exact'));
        const card = within(screen.getByRole('region', { name: 'Settlement for Exact' }));
        expect(card.getByText('Financial data unavailable')).toBeInTheDocument();
        expect(card.queryByText(/\$/)).not.toBeInTheDocument();
        expect(card.queryByText('Paid')).not.toBeInTheDocument();
        expect(card.queryByText('Record Payment')).not.toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'Settlement for Sibling' })).toBeInTheDocument();
    });
});


describe('canonical household display with preserved member lines', () => {
    it('shows .58 Owed beside .57 Paid and .01 due in the actual card and payment dialog', async () => {
        const user = userEvent.setup();
        render(<SettlementBoard familyMembers={[{ ...members[0], linkedMembers: [] }, members[1]]}
            bills={[{ ...bills[0], amount: 1.15, billingFrequency: 'annual', members: [1, 2] }]}
            payments={[{ id: 'p', memberId: 1, amount: .57 }]} readOnly={false} />);
        const alice = within(screen.getByRole('region', { name: 'Settlement for Alice' }));
        expect(alice.getByText('$0.58')).toBeInTheDocument();
        expect(alice.getByText('$0.57')).toBeInTheDocument();
        expect(alice.getByText('$0.01')).toBeInTheDocument();
        await user.click(alice.getByText('Alice'));
        await user.click(alice.getByRole('button', { name: 'Record Payment' }));
        expect(screen.getByRole('dialog')).toHaveTextContent('$0.01');
    });

    it('shows linked household 46.67 after -20 opening while keeping independent 33.33 member lines', async () => {
        const user = userEvent.setup();
        render(<SettlementBoard familyMembers={members} bills={[{ ...bills[0], amount: 100, billingFrequency: 'annual' }]}
            payments={[]} owedAdjustments={[{ id: 'seed', memberId: 1, kind: 'carry_opening', status: 'carried_in', amount: -20 }]}
            readOnly={false} />);
        const alice = within(screen.getByRole('region', { name: 'Settlement for Alice & Carol' }));
        expect(alice.getAllByText('$46.67').length).toBeGreaterThan(0);
        await user.click(alice.getByText('Alice & Carol'));
        expect(alice.getAllByText('$33.33').length).toBeGreaterThan(0);
        expect(alice.getByText('Household total · 2 members')).toBeInTheDocument();
        expect(alice.queryByText('$46.66')).not.toBeInTheDocument();
    });
});

// ──────────────── Households of peers (#554) ────────────────
//
// Expected figures are read from the calculation functions, never typed in, so a
// card or row that drifts from the settlement authority fails here.

const person = (id, name, linkedMembers = []) => ({ id, name, email: '', phone: '', avatar: '', linkedMembers });
const cents = text => Math.round(Number(text.replace(/[^\d.]/g, '')) * 100);

describe('SettlementBoard — households of peers (#554)', () => {
    const user = () => userEvent.setup();
    // Roster order is Ada, Tobi, Sam, Zara; Tobi is the contact of the Okafor household.
    const roster = [person(1, 'Ada Okafor'), person(2, 'Tobi Okafor', [4, 1]), person(3, 'Sam Whitfield'), person(4, 'Zara Okafor')];
    const contact = roster[1];
    const source = {
        familyMembers: roster,
        bills: [
            { id: 'mobile', name: 'Mobile', amount: 180, billingFrequency: 'monthly', members: [1, 2, 3, 4] },
            { id: 'cloud', name: 'Cloud', amount: 120, billingFrequency: 'annual', members: [1, 3] }
        ],
        payments: [
            { id: 'p1', memberId: 1, amount: 600, method: 'cash' },
            { id: 'p2', memberId: 2, amount: 100.25, method: 'cash' },
            { id: 'p3', memberId: 3, amount: 615, method: 'cash' }
        ],
        creditAdjustments: [],
        owedAdjustments: [
            { id: 's1', memberId: 1, billId: 'mobile', kind: 'service_credit', status: 'active', amount: 12.5, reason: 'Outage' },
            { id: 's2', memberId: 4, billId: 'mobile', kind: 'service_credit', status: 'active', amount: 12.5, reason: 'Outage' },
            { id: 'u1', memberId: 4, kind: 'usage_charge', status: 'billed', amount: 31.4 },
            { id: 'u2', memberId: 1, kind: 'usage_charge', status: 'deferred', amount: 20 },
            { id: 'u3', memberId: 4, kind: 'usage_charge', status: 'deferred', amount: 30.5 },
            { id: 'seed', memberId: 2, kind: 'carry_opening', status: 'carried_in', fromYear: '2025', amount: -75 }
        ]
    };
    const board = (overrides = {}, props = {}) => render(<SettlementBoard {...source} {...overrides} readOnly={false}
        onIssueRefund={() => {}} onRecordPayment={() => {}} {...props} />);
    const header = name => figuresIn(cardOf(name).querySelector('.settlement-card-main'));

    it('lists members in roster order with the Contact tag on the contact, even when not first', () => {
        board();
        expandCard('Tobi');
        const rows = within(screen.getByRole('list', { name: 'Members of Okafor household' })).getAllByRole('listitem');
        expect(rows.map(r => r.querySelector('strong').textContent)).toEqual(['Ada Okafor', 'Tobi Okafor', 'Zara Okafor']);
        expect(rows.map(r => !!within(r).queryByText('Contact'))).toEqual([false, true, false]);
        expect(within(cardOf('Tobi')).getByText('Ada, Tobi & Zara · 3 members')).toBeInTheDocument();
    });

    it('prints the household figures of getHouseholdFinancials on the header and at the foot', () => {
        board();
        const expected = getHouseholdFinancials(contact, source);
        expect(expected.balance).toBeGreaterThan(0);
        const printed = [expected.owed, expected.grossPaid, expected.balance].map(money);
        expect(header('Tobi')).toEqual(printed);
        expandCard('Tobi');
        expect(screen.getByText('Household total · 3 members').nextElementSibling.textContent)
            .toBe(printed[0] + ' owed · ' + printed[1] + ' paid · ' + printed[2] + ' balance');
    });

    it('gives each member their own bills, payments, Service Credits and billed charges', () => {
        board();
        expandCard('Tobi');
        const summary = calculateAnnualSummary(roster, source.bills);
        for (const member of [roster[0], roster[1], roster[3]]) {
            const owed = summary[member.id].total - getServiceCreditTotalForMember(source.owedAdjustments, member.id)
                + getBilledUsageChargeTotalForMember(source.owedAdjustments, member.id);
            const paid = getPaymentTotalForMember(source.payments, member.id);
            expect(figuresIn(memberRow(member.name))).toEqual([money(owed), money(paid), owed > paid ? money(owed - paid) : 'Paid']);
        }
        toggleMember('Zara Okafor');
        const zara = within(memberRow('Zara Okafor'));
        expect(zara.getByText('Service credits').nextElementSibling).toHaveTextContent('−' + money(getServiceCreditTotalForMember(source.owedAdjustments, 4)));
        expect(zara.getByText('Usage charges billed').nextElementSibling).toHaveTextContent(money(getBilledUsageChargeTotalForMember(source.owedAdjustments, 4)));
        expect(zara.getByText('Owed (Zara Okafor)').nextElementSibling.textContent).toBe(figuresIn(memberRow('Zara Okafor'))[0]);
    });

    it('gives every member row a status, Settled when Service Credits leave them owing nothing', () => {
        const ada = calculateAnnualSummary(roster, source.bills)[roster[0].id].total;
        for (const payments of [[], [{ id: 'pa', memberId: roster[0].id, amount: 10 }]]) {
            board({ payments, owedAdjustments: [{ id: 'sc9', memberId: roster[0].id, kind: 'service_credit', status: 'active', amount: ada }] });
            expandCard('Tobi');
            expect(figuresIn(memberRow('Ada Okafor'))[0]).toBe(money(0));
            expect(within(memberRow('Ada Okafor')).getByText('Settled')).toBeInTheDocument();
            expect(within(memberRow('Tobi Okafor')).getByText('Outstanding')).toBeInTheDocument();
            cleanup();
        }
    });

    it('adds up: member rows and the household’s carried line make the household total', () => {
        board();
        expandCard('Tobi');
        const rows = ['Ada Okafor', 'Tobi Okafor', 'Zara Okafor'].map(name => figuresIn(memberRow(name)).map(cents));
        const display = projectHouseholdDisplay(source, contact);
        // The seed is stored on Tobi, but it is the household's: not in Tobi's row, listed once.
        const carried = screen.getAllByText(/^Credit carried from last year/);
        expect(carried).toHaveLength(1);
        expect(carried[0].nextElementSibling.textContent).toBe('−' + money(-display.O));
        const sum = column => rows.reduce((total, row) => total + row[column], 0);
        expect(sum(0) + display.cents.O).toBe(cents(header('Tobi')[0]));
        expect(sum(1)).toBe(cents(header('Tobi')[1]));
    });

    it('keeps pending charges out of every owed figure and shows them on the card and on their member', () => {
        board();
        const pending = getHouseholdDeferredCharges(contact, source.owedAdjustments);
        const card = within(cardOf('Tobi'));
        expect(card.getByText(/Pending charges:/)).toHaveTextContent('Pending charges: ' + money(pending.total) + ' (' + pending.count + ' charges)');
        const withPending = header('Tobi');
        expandCard('Tobi');
        toggleMember('Ada Okafor');
        toggleMember('Zara Okafor');
        const lines = screen.getAllByText('Pending usage charges, not yet billed').map(n => n.nextElementSibling.textContent);
        expect(lines).toEqual([1, 4].map(id => money(getDeferredUsageChargeTotalForMember(source.owedAdjustments, id))));
        expect(lines.reduce((total, text) => total + cents(text), 0)).toBe(Math.round(pending.total * 100));
        cleanup();
        board({ owedAdjustments: source.owedAdjustments.filter(row => row.status !== 'deferred') });
        expect(header('Tobi')).toEqual(withPending);
    });

    it('prints a member\'s pending charges at the same cents as the household header', () => {
        board({ owedAdjustments: [{ id: 'd1', memberId: 3, kind: 'usage_charge', status: 'deferred', amount: 0.015 }] });
        expect(within(cardOf('Sam')).getByText(/Pending charges: \$0\.02/)).toBeInTheDocument();
        expandCard('Sam');
        expect(within(cardOf('Sam')).getByText('Pending usage charges, not yet billed').nextElementSibling).toHaveTextContent('$0.02');
    });

    it('changing the contact moves only the tag', () => {
        const snapshot = () => ({ header: header('Tobi'), rows: ['Ada Okafor', 'Tobi Okafor', 'Zara Okafor'].map(name => figuresIn(memberRow(name))),
            tags: screen.getAllByText('Contact').map(n => n.closest('li').querySelector('strong').textContent) });
        board();
        expandCard('Tobi');
        const before = snapshot();
        cleanup();
        board({ familyMembers: planHouseholdEdit(roster, { contactId: 1, memberIds: [1, 2, 4] }).familyMembers });
        expandCard('Tobi');
        const after = snapshot();
        expect(before.tags).toEqual(['Tobi Okafor']);
        expect(after).toEqual({ ...before, tags: ['Ada Okafor'] });
    });

    it('lists a refund once for the household, never on the contact’s row', () => {
        const overpaid = { ...source, owedAdjustments: [], payments: [{ id: 'p', memberId: 2, amount: 2000 }] };
        const refunded = { ...overpaid, creditAdjustments: [{ id: 'r', memberId: 2, type: 'refund', status: 'recorded',
            amount: getHouseholdFinancials(contact, overpaid).credit }] };
        board(refunded);
        const expected = getHouseholdFinancials(contact, refunded);
        expect(expected.credit).toBe(0);
        expandCard('Tobi');
        expect(figuresIn(memberRow('Tobi Okafor'))).toEqual([money(calculateAnnualSummary(roster, source.bills)[2].total), money(2000), 'Paid']);
        expect(screen.getByText(/^Refunded or carried forward/).nextElementSibling.textContent).toBe(money(expected.creditAdjustmentTotal));
        expect(screen.getByText('Household total · 3 members').nextElementSibling).toHaveTextContent(money(expected.owed) + ' owed · ' + money(2000) + ' paid · settled');
    });

    it('explains a one-person card whose carried credit makes its total differ from its bills', () => {
        const carried = { ...source, owedAdjustments: [{ id: 'seed', memberId: 3, kind: 'carry_opening', status: 'carried_in', amount: -40 }] };
        board(carried);
        const expected = getHouseholdFinancials(roster[2], carried);
        expect(header('Sam')).toEqual([money(expected.owed), money(expected.grossPaid), money(expected.credit)]);
        expandCard('Sam');
        expect(screen.getByText(/^Credit carried from last year/)).toBeInTheDocument();
        expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(money(expected.owed) + ' owed · ' + money(expected.grossPaid) + ' paid · ' + money(expected.credit) + ' credit');
    });

    it('a household of one shows the same figures and status on its row as on its card', () => {
        const row = () => memberRow('Sam Whitfield');
        for (const [payments, label] of [[[], 'Outstanding'], [[{ id: 'p', memberId: 3, amount: 900 }], 'Credit']]) {
            board({ payments });
            expandCard('Sam');
            expect(figuresIn(row())).toEqual(header('Sam'));
            expect(row().querySelector('.settlement-member-status')).toHaveTextContent(label);
            cleanup();
        }
    });

    describe('refund reported not received (ADR 0003)', () => {
        const refundRow = { id: 'r1', memberId: 3, type: 'refund', status: 'recorded', amount: 15 };
        const paid = { owedAdjustments: [], creditAdjustments: [refundRow], payments: [{ id: 'p3', memberId: 3, amount: 675 }] };
        const reopened = { reopenedAdjustmentIds: new Set(['r1']) };

        it('shows the pill and withholds Issue Refund with a written explanation', () => {
            board(paid, reopened);
            const credit = getHouseholdFinancials(roster[2], { ...source, ...paid }, reopened).credit;
            expect(credit).toBeGreaterThan(0);
            const sam = within(cardOf('Sam'));
            expect(header('Sam')[2]).toBe(money(credit));
            expect(sam.getByText(money(refundRow.amount) + ' refund reported not received')).toBeInTheDocument();
            expandCard('Sam');
            expect(sam.queryByRole('button', { name: 'Issue Refund' })).toBeNull();
            expect(sam.getByText(/Issue Refund is not available while this household’s refund is reported not received/)).toBeInTheDocument();
            expect(sam.getByRole('button', { name: 'Payment history' })).toBeInTheDocument();
        });

        it('prints a reported refund at the cents the credit calculation uses', () => {
            const odd = { ...paid, payments: [{ id: 'p3', memberId: 3, amount: 660 }], creditAdjustments: [{ ...refundRow, amount: 0.015 }] };
            board(odd, reopened);
            const before = getHouseholdFinancials(roster[2], { ...source, ...odd });
            const after = getHouseholdFinancials(roster[2], { ...source, ...odd }, reopened);
            expect(after.cents.balance).toBe(before.cents.balance - 2);
            expect(within(cardOf('Sam')).getByText('$0.02 refund reported not received')).toBeInTheDocument();
        });

        it('gives no amount when the reported refund has an unusable stored amount', () => {
            board({ ...paid, creditAdjustments: [{ ...refundRow, amount: '25' }] }, reopened);
            const sam = within(cardOf('Sam'));
            expect(sam.getByText('Refund reported not received')).toBeInTheDocument();
            expect(sam.queryByText(/\$0\.00 refund reported/)).not.toBeInTheDocument();
            expandCard('Sam');
            expect(within(cardOf('Sam')).queryByRole('button', { name: 'Issue Refund' })).not.toBeInTheDocument();
        });

        it('withholds it even when the household holds more credit than the reported refund', () => {
            board({ ...paid, payments: [{ id: 'p3', memberId: 3, amount: 900 }] }, reopened);
            expandCard('Sam');
            expect(screen.queryByRole('button', { name: 'Issue Refund' })).toBeNull();
        });

        it('offers Issue Refund again once the report is resolved and credit remains', () => {
            board({ ...paid, payments: [{ id: 'p3', memberId: 3, amount: 900 }] }, { reopenedAdjustmentIds: new Set() });
            expandCard('Sam');
            expect(screen.getByRole('button', { name: 'Issue Refund' })).toBeInTheDocument();
            expect(screen.queryByText(/not received/)).toBeNull();
        });

        it('closes an open refund dialog when a report arrives', () => {
            const props = { ...source, ...paid, payments: [{ id: 'p3', memberId: 3, amount: 900 }], readOnly: false };
            const view = render(<SettlementBoard {...props} />);
            expandCard('Sam');
            fireEvent.click(screen.getByRole('button', { name: 'Issue Refund' }));
            expect(screen.getByRole('dialog', { name: 'Issue Refund' })).toBeInTheDocument();
            view.rerender(<SettlementBoard {...props} {...reopened} />);
            expect(screen.queryByRole('dialog')).toBeNull();
            // Resolving the report offers the action again; it does not reopen the form.
            view.rerender(<SettlementBoard {...props} />);
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(screen.getByRole('button', { name: 'Issue Refund' })).toBeInTheDocument();
        });

        it('still says where to resolve the report when a billed charge has used up the credit', () => {
            board({ ...paid, owedAdjustments: [{ id: 'u9', memberId: 3, kind: 'usage_charge', status: 'billed', amount: 500 }] }, reopened);
            expandCard('Sam');
            const sam = within(cardOf('Sam'));
            expect(header('Sam')[2]).not.toBe('Paid');
            expect(sam.getByText(/refund reported not received$/)).toBeInTheDocument();
            expect(sam.getByText(/Resolve the report in Manage, under Refund Notices/)).toBeInTheDocument();
        });

        it('does not touch another household, nor a refund that was cancelled', () => {
            board({ ...paid, creditAdjustments: [{ ...refundRow, status: 'cancelled' }] }, reopened);
            expect(screen.queryByText(/reported not received/)).toBeNull();
            expandCard('Sam');
            expect(screen.getByRole('button', { name: 'Issue Refund' })).toBeInTheDocument();
        });
    });

    it('reaches details, a breakdown and every action by keyboard alone', async () => {
        const u = user();
        const calls = vi.fn();
        const withPhone = roster.map(m => (m.id === 2 ? { ...m, phone: '+14155550101' } : m));
        board({ familyMembers: withPhone }, { onViewHistory: id => calls('history', id), onAddCharge: id => calls('add', id),
            onBillCharges: id => calls('bill', id), onTextInvoice: id => calls('text', id), onEmailInvoice: id => calls('email', id),
            onGenerateShareLink: id => calls('share', id), onManageShareLinks: id => calls('manage', id) });
        const tabTo = async name => {
            for (let i = 0; i < 40; i++) {
                if (document.activeElement === screen.queryByRole('button', { name })) return;
                await u.tab();
            }
            throw new Error('not reachable by Tab: ' + name);
        };
        await tabTo('Details for Okafor household');
        await u.keyboard('{Enter}');
        await tabTo(/show breakdown.* for Ada Okafor$/);
        await u.keyboard(' ');
        expect(screen.getByText('Total (Ada Okafor)')).toBeInTheDocument();
        await tabTo('Payment history');
        await u.keyboard('{Enter}');
        for (const [trigger, items] of [
            ['Adjust Okafor household', ['Add usage charge…', /^Bill charges/]],
            ['Send to Okafor household', ['Text invoice…', 'Email invoice…', 'New share link…', 'Manage share links…']]
        ]) {
            for (const item of items) {
                screen.getByRole('button', { name: trigger }).focus();
                await u.keyboard('{Enter}');
                const wanted = screen.getByRole('menuitem', { name: item });
                for (let i = 0; i < 10 && document.activeElement !== wanted; i++) await u.keyboard('{ArrowDown}');
                expect(wanted).toHaveFocus();
                await u.keyboard('{Enter}');
                expect(screen.queryByRole('menu')).toBeNull();
                expect(screen.getByRole('button', { name: trigger })).toHaveFocus();
            }
        }
        // Household actions still go to the contact.
        expect(calls.mock.calls).toEqual(['history', 'add', 'bill', 'text', 'email', 'share', 'manage'].map(name => [name, 2]));
        screen.getByRole('button', { name: 'Details for Sam Whitfield' });
        screen.getByRole('button', { name: 'Record Payment' }).focus();
        await u.keyboard('{Enter}');
        expect(screen.getByRole('dialog', { name: 'Record Payment' })).toHaveTextContent('For: Okafor household');
    });
});

// ──────────────── Every action stays reachable (#555) ────────────────
//
// The board offered these before the Send and Adjust menus: Record Payment,
// Issue Refund, Payment History, Add Charge, Bill Charges, Text Invoice, Email
// Invoice, Generate Share Link and Manage Share Links. Each state lists exactly
// which of them it offers, and each one listed is used.

describe('SettlementBoard — every action stays reachable (#555)', () => {
    const solo = { id: 7, name: 'Dana Reyes', email: 'dana@example.com', phone: '+14155550101', linkedMembers: [] };
    const plan = [{ id: 'net', name: 'Internet', amount: 10, billingFrequency: 'monthly', members: [7] }];
    const paidUp = amount => [{ id: 'p', memberId: 7, amount, method: 'cash' }];
    const pending = [{ id: 'u', memberId: 7, kind: 'usage_charge', status: 'deferred', amount: 12.5 }];
    const refund = { id: 'r', memberId: 7, type: 'refund', status: 'recorded', amount: 15 };

    const PRIMARY = { pay: 'Record Payment', refund: 'Issue Refund' };
    const SEND = { email: 'Email invoice…', text: 'Text invoice…', share: 'New share link…', manage: 'Manage share links…' };
    const ADJUST = { add: 'Add usage charge…', bill: 'Bill charges · $12.50' };

    const everything = ['pay', 'history', 'email', 'text', 'share', 'manage', 'add'];
    it.each([
        ['owing', {}, everything],
        ['settled', { payments: paidUp(120) }, ['history', 'email', 'text', 'share', 'manage', 'add']],
        ['holding a credit', { payments: paidUp(150) }, ['refund', 'history', 'email', 'text', 'share', 'manage', 'add']],
        ['a reported refund', { payments: paidUp(150), creditAdjustments: [refund], reopenedAdjustmentIds: new Set(['r']) },
            ['history', 'email', 'text', 'share', 'manage', 'add']],
        ['pending charges', { owedAdjustments: pending }, [...everything, 'bill']],
        ['no phone number', { familyMembers: [{ ...solo, phone: '' }] }, ['pay', 'history', 'email', 'share', 'manage', 'add']],
        ['unavailable figures', { payments: paidUp('100'), owedAdjustments: pending }, ['history', 'manage', 'add']],
        ['a closed year', { readOnly: true, owedAdjustments: pending }, ['history', 'email', 'text', 'share', 'manage']],
        ['a closed year with a credit', { readOnly: true, payments: paidUp(150) }, ['history', 'email', 'text', 'share', 'manage']]
    ])('%s', (_state, overrides, expected) => {
        const calls = [];
        const record = action => (...args) => calls.push([action, ...args]);
        const settled = overrides.payments !== undefined && expected.includes('email');
        const view = render(<SettlementBoard familyMembers={[solo]} bills={plan} payments={[]} readOnly={false}
            onViewHistory={record('history')} onEmailInvoice={record('email')} onTextInvoice={record('text')}
            onGenerateShareLink={record('share')} onManageShareLinks={record('manage')} onAddCharge={record('add')}
            onBillCharges={record('bill')} onRecordPayment={() => {}} onIssueRefund={() => {}} {...overrides} />);
        expandCard('Dana');
        const actions = view.container.querySelector('.settlement-detail-actions');
        const buttonNames = () => [...actions.querySelectorAll(':scope > button')].map(b => b.textContent);
        const offered = Object.keys(PRIMARY).filter(key => buttonNames().includes(PRIMARY[key]));
        if (buttonNames().includes('Payment history')) offered.push('history');
        for (const [menu, items] of [['Send', SEND], ['Adjust', ADJUST]]) {
            if (!within(actions).queryByRole('button', { name: new RegExp('^' + menu + ' ') })) continue;
            const names = within(openMenu(menu)).getAllByRole('menuitem').map(item => item.textContent);
            names.forEach(name => offered.push(Object.keys(items).find(key => items[key] === name) ?? name));
        }
        expect(offered.sort()).toEqual([...expected].sort());

        for (const action of expected) {
            if (action in PRIMARY) {
                fireEvent.click(screen.getByRole('button', { name: PRIMARY[action] }));
                fireEvent.click(within(screen.getByRole('dialog', { name: PRIMARY[action] })).getByRole('button', { name: 'Cancel' }));
            } else if (action === 'history') {
                fireEvent.click(screen.getByRole('button', { name: 'Payment history' }));
            } else {
                fireEvent.click(menuItem(action in SEND ? 'Send' : 'Adjust', (SEND[action] ?? ADJUST[action])));
            }
        }
        // Email also says whether the household has nothing left to pay.
        expect(calls).toEqual(expected.filter(action => !(action in PRIMARY))
            .map(action => action === 'email' ? [action, 7, settled] : [action, 7]));
    });

    it('shows Email invoice and Text invoice together in the open Send menu', () => {
        render(<SettlementBoard familyMembers={[solo]} bills={plan} payments={[]} readOnly={false} />);
        expandCard('Dana');
        const menu = within(openMenu('Send'));
        expect(menu.getByRole('menuitem', { name: 'Email invoice…' })).toBeVisible();
        expect(menu.getByRole('menuitem', { name: 'Text invoice…' })).toBeVisible();
    });

    it('leaves the Adjust menu out when it would have no items', () => {
        render(<SettlementBoard familyMembers={[solo]} bills={plan} payments={[]} readOnly={false} />);
        expandCard('Dana');
        expect(screen.getByRole('button', { name: 'Send to Dana Reyes' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Adjust / })).toBeNull();
    });
});
