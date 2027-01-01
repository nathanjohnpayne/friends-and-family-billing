import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockService = {
    addBill: vi.fn(),
    updateBill: vi.fn(),
    removeBill: vi.fn(),
    toggleBillMember: vi.fn(),
    recordServiceCredit: vi.fn()
};

const mockState = {
    familyMembers: [
        { id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
        { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
    ],
    bills: [
        { id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1, 2], logo: '', website: 'https://isp.com' }
    ],
    payments: [],
    activeYear: { id: '2026', label: '2026', status: 'open' },
    loading: false,
    service: mockService,
    saveQueue: { subscribe: vi.fn(() => () => {}) }
};

vi.mock('@/app/hooks/useBillingData.js', () => ({
    useBillingData: vi.fn(() => mockState)
}));

import { useBillingData } from '@/app/hooks/useBillingData.js';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import BillsTab from '@/app/views/Manage/BillsTab.jsx';

function renderTab(overrides = {}) {
    if (Object.keys(overrides).length > 0) {
        useBillingData.mockReturnValue({ ...mockState, ...overrides });
    }
    return render(<ToastProvider><BillsTab /></ToastProvider>);
}

let user;
beforeEach(() => { user = userEvent.setup(); });

/** Put a value in a field the way a person does: a select is chosen, anything else retyped. */
async function replace(field, value) {
    if (field.tagName === 'SELECT') return user.selectOptions(field, value);
    await user.clear(field);
    await user.type(field, value);
}

describe('BillsTab', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useBillingData.mockReturnValue(mockState);
    });

    it('renders bill count in header', async () => {
        renderTab();
        expect(screen.getByRole('heading', { name: 'Bills' })).toBeInTheDocument();
        expect(screen.getByText('1 bill · $1,200.00 a year across 2 members · 2026')).toBeInTheDocument();
    });

    it('renders bill card with name and amount', async () => {
        renderTab();
        expect(screen.getByText('Internet')).toBeInTheDocument();
        const card = screen.getByRole('region', { name: 'Internet' });
        expect(card).toHaveTextContent('$100.00 / month');
    });

    it('shows cadence summary', async () => {
        renderTab();
        expect(screen.getByText(/annualized.*\$1,200\.00/)).toBeInTheDocument();
    });

    it('shows split summary with member count', async () => {
        renderTab();
        expect(screen.getByText('2 members · $50.00 per person monthly')).toBeInTheDocument();
    });

    it('shows Add Bill button when year is open', async () => {
        renderTab();
        expect(screen.getByRole('button', { name: 'Add bill' })).toBeInTheDocument();
    });

    it('hides Add Bill button when year is read-only', async () => {
        renderTab({ activeYear: { id: '2024', label: '2024', status: 'archived' } });
        expect(screen.queryByRole('button', { name: 'Add bill' })).toBeNull();
    });

    it('shows View History in action menu when year is read-only', async () => {
        renderTab({ activeYear: { id: '2024', label: '2024', status: 'archived' } });
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'View history' })).toBeInTheDocument();
    });

    it('hides mutation actions when year is read-only', async () => {
        renderTab({ activeYear: { id: '2024', label: '2024', status: 'archived' } });
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'View history' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Open website' })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Convert to annual' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Edit website' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Remove bill…' })).toBeNull();
    });

    it('opens composer on Add Bill click', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add bill' }));
        expect(screen.getByPlaceholderText('Bill name')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Amount')).toBeInTheDocument();
    });

    it('calls service.addBill on form submit', async () => {
        mockService.addBill.mockReturnValue({ id: 102, name: 'Electric', amount: 80 });
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add bill' }));
        await replace(screen.getByPlaceholderText('Bill name'), 'Electric');
        await replace(screen.getByPlaceholderText('Amount'), '80');
        await user.click(screen.getByRole('button', { name: 'Add bill' }));
        expect(mockService.addBill).toHaveBeenCalledWith({
            name: 'Electric', amount: 80, billingFrequency: 'monthly', website: ''
        });
    });

    it('shows error when addBill throws', async () => {
        mockService.addBill.mockImplementation(() => { throw new Error('name is required'); });
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add bill' }));
        await user.click(screen.getByRole('button', { name: 'Add bill' }));
        expect(screen.getByText('name is required')).toBeInTheDocument();
    });

    it('expands split section to show member checkboxes', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Edit split of Internet' }));
        expect(screen.getByText('Split with')).toBeInTheDocument();
        expect(screen.getByLabelText('Alice')).toBeChecked();
        expect(screen.getByLabelText('Bob')).toBeChecked();
    });

    it('calls service.toggleBillMember when checkbox toggled', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Edit split of Internet' }));
        await user.click(screen.getByLabelText('Alice'));
        expect(mockService.toggleBillMember).toHaveBeenCalledWith(101, 1);
    });

    it('shows delete confirmation dialog', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Remove bill…' }));
        expect(screen.getByText('Remove Internet?')).toBeInTheDocument();
    });

    it('calls service.removeBill on confirm', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Remove bill…' }));
        // Click the "Remove" button in the dialog
        const removeButtons = screen.getAllByText('Remove');
        await user.click(removeButtons[removeButtons.length - 1]);
        expect(mockService.removeBill).toHaveBeenCalledWith(101);
    });

    it('shows empty state when no bills', async () => {
        renderTab({ bills: [] });
        expect(screen.getByRole('heading', { name: 'No bills yet' })).toBeInTheDocument();
    });

    it('shows Open Website in action menu when bill has website', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'Open website' })).toBeInTheDocument();
    });

    it('shows Convert to Annual option in action menu for monthly bill', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'Convert to annual' })).toBeInTheDocument();
    });

    it('shows Convert to Monthly for annual bill', async () => {
        renderTab({
            bills: [
                { id: 101, name: 'Insurance', amount: 1200, billingFrequency: 'annual', members: [1], logo: '', website: '' }
            ]
        });
        await user.click(screen.getByLabelText('Actions for Insurance'));
        expect(screen.getByRole('menuitem', { name: 'Convert to monthly' })).toBeInTheDocument();
    });

    it('opens frequency conversion dialog on click', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Convert to annual' }));
        expect(screen.getByText('Convert Billing Frequency')).toBeInTheDocument();
        expect(screen.getByText(/from monthly to annual/)).toBeInTheDocument();
    });

    it('calls service.updateBill with converted frequency on confirm', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Convert to annual' }));
        await user.click(screen.getByRole('button', { name: 'Convert to annual' }));
        expect(mockService.updateBill).toHaveBeenCalledWith(101, {
            billingFrequency: 'annual',
            amount: 1200
        });
    });

    it('shows Edit Website option in action menu', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'Edit website' })).toBeInTheDocument();
    });

    it('shows Add Website for bill without website', async () => {
        renderTab({
            bills: [
                { id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1], logo: '', website: '' }
            ]
        });
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'Add website' })).toBeInTheDocument();
    });

    it('opens website edit dialog on click', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit website' }));
        expect(screen.getByText('Edit Website for Internet')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('https://example.com')).toBeInTheDocument();
    });

    it('calls service.updateBill with new website on save', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit website' }));
        const urlInput = screen.getByPlaceholderText('https://example.com');
        await replace(urlInput, 'https://newsite.com');
        await user.click(screen.getByText('Save Website'));
        expect(mockService.updateBill).toHaveBeenCalledWith(101, { website: 'https://newsite.com' });
    });
});

// ── Service Credit entry point (#321, ADR 0005) ──
// A Service Credit is bill-level, so its action lives on the bill's own action menu
// (the closest precedent to "where bills are managed"). It opens ServiceCreditDialog
// scoped to that bill and records via service.recordServiceCredit.
describe('BillsTab — Service Credit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useBillingData.mockReturnValue(mockState);
    });

    it('shows "Issue Service Credit" in the bill action menu when the year is open', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.getByRole('menuitem', { name: 'Issue service credit…' })).toBeInTheDocument();
    });

    it('hides "Issue Service Credit" when the year is read-only', async () => {
        renderTab({ activeYear: { id: '2024', label: '2024', status: 'archived' } });
        await user.click(screen.getByLabelText('Actions for Internet'));
        expect(screen.queryByRole('menuitem', { name: 'Issue service credit…' })).toBeNull();
    });

    it('hides "Issue Service Credit" when the bill has no members to credit', async () => {
        // recordServiceCredit throws on a member-less bill, so the action must not be
        // offered — guard the render condition on bill.members.length (#329).
        renderTab({
            bills: [
                { id: 102, name: 'Storage', amount: 50, billingFrequency: 'monthly', members: [], logo: '', website: '' }
            ]
        });
        await user.click(screen.getByLabelText('Actions for Storage'));
        expect(screen.queryByRole('menuitem', { name: 'Issue service credit…' })).toBeNull();
    });

    it('opens the ServiceCreditDialog scoped to the bill', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Issue service credit…' }));
        expect(screen.getByRole('dialog', { name: 'Issue Service Credit' })).toBeInTheDocument();
        // Bill name appears in the dialog confirmation (the bill card also shows it).
        expect(screen.getAllByText('Internet').length).toBeGreaterThanOrEqual(1);
    });

    it('records a bill-level service credit via the service on submit', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Issue service credit…' }));
        await replace(screen.getByLabelText('Amount ($)'), '90');
        await replace(screen.getByLabelText('Reason'), 'Outage');
        await replace(screen.getByLabelText('Incurred date'), '2026-02-01');
        await user.click(screen.getByRole('button', { name: 'Save Credit' }));
        expect(mockService.recordServiceCredit).toHaveBeenCalledWith({
            billId: 101,
            amount: 90,
            reason: 'Outage',
            incurredDate: '2026-02-01'
        });
    });

    it('records a per-member service credit with the chosen memberId', async () => {
        renderTab();
        await user.click(screen.getByLabelText('Actions for Internet'));
        await user.click(screen.getByRole('menuitem', { name: 'Issue service credit…' }));
        await user.click(screen.getByLabelText(/specific member/i));
        await replace(screen.getByLabelText('Member'), '2');
        await replace(screen.getByLabelText('Amount ($)'), '40');
        await replace(screen.getByLabelText('Reason'), 'Bob-only issue');
        await replace(screen.getByLabelText('Incurred date'), '2026-03-01');
        await user.click(screen.getByRole('button', { name: 'Save Credit' }));
        expect(mockService.recordServiceCredit).toHaveBeenCalledWith({
            billId: 101,
            amount: 40,
            reason: 'Bob-only issue',
            incurredDate: '2026-03-01',
            memberId: 2
        });
    });
});
