import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SettlementBoard from '@/app/components/SettlementBoard.jsx';
import { calculateSettlementMetrics } from '@/lib/calculations.js';

const members = [
    { id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [3], paymentReceived: 0 },
    { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    { id: 3, name: 'Carol', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
];

const bills = [
    { id: 101, name: 'Internet', amount: 120, billingFrequency: 'monthly', members: [1, 2, 3] }
];

/** Expand a card by clicking its header row */
function expandCard(name) {
    const card = screen.getByText(name).closest('.settlement-card-main');
    fireEvent.click(card);
}

/** "Credit" text on the board itself, excluding the filter bar's always-present Credit chip */
function creditOnBoard() {
    return screen.queryAllByText('Credit').filter(n => !n.closest('.settlement-filters'));
}

/** Toggle a linked member's bill breakdown by clicking their row */
function toggleLinkedMember(name) {
    const all = screen.getAllByText(name);
    const el = all.map(n => n.closest('.settlement-linked-member')).find(Boolean);
    fireEvent.click(el);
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
        const cards = screen.getAllByText(/^Individual$|· contact /);
        expect(cards.length).toBe(2);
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
        // The household contact's breakdown is labelled with their name and a neutral tag
        expect(screen.getByText('Bill Breakdown for Alice')).toBeInTheDocument();
        expect(screen.getByText('Household contact')).toBeInTheDocument();
        expect(screen.getByText('Internet')).toBeInTheDocument();
    });

    it('shows linked member details in expanded view', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const carolElements = screen.getAllByText('Carol');
        expect(carolElements.length).toBeGreaterThanOrEqual(1);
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
        expect(screen.getByText('Alice')).toBeInTheDocument();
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
        expect(screen.getByText('Bob')).toBeInTheDocument();
        expect(screen.queryByText('Alice')).toBeNull();
    });

    it('shows "no households" message when filter has no matches', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        const filterButtons = screen.getAllByRole('button');
        const settledChip = filterButtons.find(b => b.textContent.includes('Settled'));
        fireEvent.click(settledChip);
        expect(screen.getByText('No households match this filter.')).toBeInTheDocument();
    });

    it('shows the household label with its member count and contact', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Household · 2 members · contact Alice')).toBeInTheDocument();
    });

    it('names the household from its stored name or shared surname', () => {
        const named = [
            { id: 1, name: 'Erik Lindqvist', email: '', phone: '', avatar: '', linkedMembers: [3], paymentReceived: 0 },
            { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
            { id: 3, name: 'Anna Lindqvist', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
        ];
        const { rerender } = render(<SettlementBoard familyMembers={named} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Lindqvist household · 2 members · contact Erik Lindqvist')).toBeInTheDocument();
        const stored = named.map(m => m.id === 1 ? { ...m, householdName: 'Lake House' } : m);
        rerender(<SettlementBoard familyMembers={stored} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Lake House household · 2 members · contact Erik Lindqvist')).toBeInTheDocument();
    });

    it('shows Individual label for standalone members', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('Individual')).toBeInTheDocument();
    });

    it('shows +N badge for linked members', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getByText('+1')).toBeInTheDocument();
    });

    it('shows summary boxes (Annual, Paid, Balance) including when settled', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getAllByText('Annual').length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText('Paid').length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText('Balance').length).toBeGreaterThanOrEqual(1);
    });

    it('shows Details/Hide details toggle text', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expect(screen.getAllByText(/Details/).length).toBeGreaterThanOrEqual(1);
        expandCard('Alice');
        expect(screen.getByText(/Hide details/)).toBeInTheDocument();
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

    it('shows Email Invoice in overflow menu', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        // Open the overflow menu
        const menuTrigger = screen.getByLabelText('More actions for Alice');
        fireEvent.click(menuTrigger);
        expect(screen.getByText('Email Invoice')).toBeInTheDocument();
    });

    it('shows Payment History and share actions in expanded detail', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        // Open overflow menu for share links
        const menuTrigger = screen.getByLabelText('More actions for Alice');
        fireEvent.click(menuTrigger);
        expect(screen.getByText('Generate Share Link')).toBeInTheDocument();
        // Payment History appears in detail actions
        const historyButtons = screen.getAllByText('Payment History');
        expect(historyButtons.length).toBeGreaterThanOrEqual(1);
    });

    it('shows Payment History in expanded detail when settled', () => {
        const payments = [
            { id: 'source-12', memberId: 1, amount: 10000, method: 'cash' },
            { id: 'source-13', memberId: 2, amount: 10000, method: 'cash' },
            { id: 'source-14', memberId: 3, amount: 10000, method: 'cash' }
        ];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} readOnly={false} />);
        expandCard('Alice');
        expect(screen.queryByText('Record Payment')).toBeNull();
        const historyButtons = screen.getAllByText('Payment History');
        expect(historyButtons.length).toBeGreaterThanOrEqual(1);
    });

    it('shows breakdown total and household grand total', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getByText(/Total \(Alice\)/)).toBeInTheDocument();
        expect(screen.getByText('Household Total')).toBeInTheDocument();
    });

    it('shows formula in bill breakdown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        // Internet: $120/month × 12 ÷ 3 members = $480.00
        expect(screen.getByText(/\$120\.00 \/ month × 12 ÷ 3 members = \$480\.00/)).toBeInTheDocument();
    });

    it('labels the household contact without hierarchy wording', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getByText('Household contact')).toBeInTheDocument();
        expect(screen.queryByText(/Primary Member|Linked Members|parent|child/i)).toBeNull();
    });

    it('shows the "Other Household Members" section label for households', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(screen.getByText('Other Household Members')).toBeInTheDocument();
    });

    it('sections appear in order: contact breakdown, Other Household Members, Household Total', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const detail = document.querySelector('.settlement-card-detail');
        const html = detail.innerHTML;
        const primaryIdx = html.indexOf('Bill Breakdown for Alice');
        const linkedIdx = html.indexOf('Other Household Members');
        const totalIdx = html.indexOf('Household Total');
        expect(primaryIdx).toBeGreaterThan(-1);
        expect(linkedIdx).toBeGreaterThan(-1);
        expect(totalIdx).toBeGreaterThan(-1);
        expect(primaryIdx).toBeLessThan(linkedIdx);
        expect(linkedIdx).toBeLessThan(totalIdx);
    });

    it('linked member row shows expand/collapse toggle indicator', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        const hint = document.querySelector('.settlement-linked-toggle-hint');
        expect(hint).not.toBeNull();
    });

    it('linked member breakdown defaults to collapsed', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expect(document.querySelector('.settlement-linked-breakdown')).toBeNull();
    });

    it('clicking linked member row expands their bill breakdown', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleLinkedMember('Carol');
        expect(document.querySelector('.settlement-linked-breakdown')).not.toBeNull();
    });

    it('shows "Same bills as [primary]" when bill sets match', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleLinkedMember('Carol');
        expect(screen.getByText('Same bills as Alice')).toBeInTheDocument();
    });

    it('shows individual formulas when bill sets differ', () => {
        render(<SettlementBoard familyMembers={differentBillMembers} bills={differentBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleLinkedMember('Carol');
        expect(screen.getByText('Streaming')).toBeInTheDocument();
        expect(screen.queryByText(/Same bills as/)).toBeNull();
    });

    it('linked member breakdown total matches Annual figure', () => {
        render(<SettlementBoard familyMembers={differentBillMembers} bills={differentBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleLinkedMember('Carol');
        // Carol's Streaming: $24/month × 12 ÷ 2 members = $144.00
        const totalRow = screen.getByText(/Total \(Carol\)/).closest('.settlement-breakdown-total');
        expect(totalRow).not.toBeNull();
        expect(totalRow.textContent).toContain('$144.00');
    });

    it('linked member expand/collapse is independent per member', () => {
        render(<SettlementBoard familyMembers={twoLinkedMembers} bills={twoLinkedBills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        toggleLinkedMember('Carol');
        // Carol expanded, Dave still collapsed
        const breakdowns = document.querySelectorAll('.settlement-linked-breakdown');
        expect(breakdowns.length).toBe(1);
    });

    it('all linked breakdowns default to collapsed across cards', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        expandCard('Bob');
        expect(document.querySelectorAll('.settlement-linked-breakdown').length).toBe(0);
    });

    it('shows Annual/Paid/Balance boxes on linked member rows', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} readOnly={false} />);
        expandCard('Alice');
        // Linked member (Carol) should have the same box layout
        const annualLabels = screen.getAllByText('Annual');
        // At least 2: one in header, one for linked member Carol
        expect(annualLabels.length).toBeGreaterThanOrEqual(2);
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
        const carolRow = screen.getAllByText('Carol')
            .map(n => n.closest('.settlement-linked-member'))
            .find(Boolean);
        expect(within(carolRow).getByText('Settled')).toBeInTheDocument();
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

    it('renders an Add Charge action in the expanded card and fires onAddCharge', () => {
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
        const addBtn = screen.getByText('Add Charge');
        fireEvent.click(addBtn);
        expect(onAddCharge).toHaveBeenCalledWith(2);
    });

    it('hides the Add Charge action when readOnly', () => {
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
        expect(screen.queryByText('Add Charge')).toBeNull();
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
        const btn = screen.getByText('Bill Charges');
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
                onBillCharges={vi.fn()}
            />
        );
        expandCard('Bob');
        expect(screen.queryByText('Bill Charges')).toBeNull();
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
        expect(screen.queryByText('Bill Charges')).toBeNull();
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
        fireEvent.click(screen.getByText('Bill Charges'));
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
    it('a carried credit lowers the household Annual total and settles at the reduced amount', () => {
        // Bob carries a −180 credit → effective owed 300. Pay 250 (< reduced owed)
        // so the Annual box (300) and Paid box (250) differ and the Annual is checkable.
        const owedAdjustments = [
            { id: 's1', memberId: 2, kind: 'carry_opening', amount: -180, status: 'carried_in', fromYear: '2025' }
        ];
        const payments = [{ id: 'source-27', memberId: 2, amount: 250, method: 'cash' }];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} owedAdjustments={owedAdjustments} readOnly={false} />);
        const card = screen.getByText('Bob').closest('.settlement-card');
        // Annual box shows the reduced 300 (not the full 480); Balance is the 50 shortfall.
        const annualBox = within(card).getByText('Annual').closest('.settlement-summary-box');
        expect(within(annualBox).getByText('$300.00')).toBeInTheDocument();
        const balanceBox = within(card).getByText('Balance').closest('.settlement-summary-box');
        expect(within(balanceBox).getByText('$50.00')).toBeInTheDocument(); // 300 owed − 250 paid
    });

    it('a carried charge raises the household Annual total and surfaces a collectable balance', () => {
        // Bob carries a +120 charge → effective owed 600; pays 480 → owes 120.
        const owedAdjustments = [
            { id: 's1', memberId: 2, kind: 'carry_opening', amount: 120, status: 'carried_in', fromYear: '2025' }
        ];
        const payments = [{ id: 'source-28', memberId: 2, amount: 480, method: 'cash' }];
        render(<SettlementBoard familyMembers={members} bills={bills} payments={payments} owedAdjustments={owedAdjustments} readOnly={false} />);
        const card = screen.getByText('Bob').closest('.settlement-card');
        const annualBox = within(card).getByText('Annual').closest('.settlement-summary-box');
        expect(within(annualBox).getByText('$600.00')).toBeInTheDocument();   // raised Annual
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
        expect(screen.getByText('Alice')).toBeInTheDocument();
        expect(screen.queryByText('Bob')).toBeNull();
    });

    it('shows "no households" when no request is open', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={[{ id: 'd2', memberId: 2, status: 'resolved' }]} readOnly={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Open review 0' }));
        expect(screen.getByText('No households match this filter.')).toBeInTheDocument();
    });

    it('marks the household card with a Review request badge beside its settlement badge', () => {
        render(<SettlementBoard familyMembers={members} bills={bills} payments={[]} disputes={reviewOnCarol} readOnly={false} />);
        const alice = screen.getByText('Alice').closest('.settlement-card');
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
    it('shows .58 Annual beside .57 Paid and .01 due in the actual card and payment dialog', async () => {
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
        const alice = within(screen.getByRole('region', { name: 'Settlement for Alice' }));
        expect(alice.getAllByText('$46.67').length).toBeGreaterThan(0);
        await user.click(alice.getByText('Alice'));
        expect(alice.getAllByText('$33.33').length).toBeGreaterThan(0);
        expect(alice.getByText('Household Total')).toBeInTheDocument();
        expect(alice.queryByText('$46.66')).not.toBeInTheDocument();
    });
});
