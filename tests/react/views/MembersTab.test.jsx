import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockService = {
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn(),
    saveHousehold: vi.fn(async () => ({ shareDocsRebuilt: 1 })),
    getState: vi.fn()
};

const mockState = {
    familyMembers: [
        { id: 1, name: 'Alice', email: 'a@b.com', phone: '+14155551212', avatar: '', linkedMembers: [2], paymentReceived: 0 },
        { id: 2, name: 'Bob', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
    ],
    bills: [],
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
import MembersTab from '@/app/views/Manage/MembersTab.jsx';

const individuals = (...names) => names.map((name, i) => (
    { id: i + 1, name, email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
));

function renderTab(overrides = {}) {
    const state = { ...mockState, ...overrides };
    useBillingData.mockReturnValue(state);
    mockService.getState.mockReturnValue(state);
    return render(<ToastProvider><MembersTab /></ToastProvider>);
}

describe('MembersTab', () => {
    let user;
    beforeEach(() => {
        user = userEvent.setup();
        vi.clearAllMocks();
        useBillingData.mockReturnValue(mockState);
    });

    it('renders member count in header', () => {
        renderTab();
        expect(screen.getByRole('heading', { name: 'Members' })).toBeInTheDocument();
        expect(screen.getByText('2 members in 1 household · 2026')).toBeInTheDocument();
    });

    it('renders member cards with names', () => {
        renderTab();
        expect(screen.getByText('Alice')).toBeInTheDocument();
        expect(screen.getByText('Bob')).toBeInTheDocument();
    });

    it('shows email and phone for members', () => {
        renderTab();
        expect(screen.getByText('a@b.com')).toBeInTheDocument();
        expect(screen.getByText('+14155551212')).toBeInTheDocument();
    });

    it('lists a household\u2019s members as rows of one card and tags the contact', () => {
        renderTab();
        // Neither has a surname, so the card is called by their first names.
        const card = screen.getByRole('region', { name: 'Alice & Bob' });
        const rows = within(card).getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(within(rows[0]).getByText('Alice')).toBeInTheDocument();
        expect(within(rows[0]).getByText('Contact')).toBeInTheDocument();
        expect(within(rows[1]).getByText('Bob')).toBeInTheDocument();
        expect(within(rows[1]).queryByText('Contact')).toBeNull();
    });

    it('lets a household member become the household contact', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Edit household: Alice & Bob' }));
        await user.click(screen.getByRole('radio', { name: 'Contact: Bob' }));
        await user.click(screen.getByRole('button', { name: 'Save household' }));
        expect(mockService.saveHousehold).toHaveBeenCalledWith({ contactId: 2, memberIds: [1, 2] });
        await waitFor(() => expect(screen.getByText('Bob is now the household contact')).toBeInTheDocument());
    });

    it('offers the contact choice only to members of a household', async () => {
        renderTab({
            familyMembers: [
                ...mockState.familyMembers,
                { id: 3, name: 'Carol', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
            ]
        });
        await user.click(screen.getByRole('button', { name: 'Edit household: Alice & Bob' }));
        expect(screen.getAllByRole('radio')).toHaveLength(2);
        await user.click(screen.getByRole('checkbox', { name: /Carol/ }));
        expect(screen.queryByRole('radio', { name: 'Contact: Carol' })).toBeNull();
    });

    it('shows the service error when a removal is refused', async () => {
        mockService.removeMember.mockImplementationOnce(() => {
            throw new Error('A household change is still being saved. Try again in a moment.');
        });
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Actions for Bob' }));
        await user.click(screen.getByRole('menuitem', { name: 'Remove member\u2026' }));
        await user.click(screen.getByRole('button', { name: 'Remove' }));
        expect(screen.getByText(/A household change is still being saved/)).toBeInTheDocument();
    });

    it('shows placeholder text for missing email', () => {
        renderTab();
        // Bob has no email
        expect(screen.getAllByText('Email not provided').length).toBeGreaterThanOrEqual(1);
    });

    it('shows Add member button when year is open', () => {
        renderTab();
        expect(screen.getByRole('button', { name: 'Add member' })).toBeInTheDocument();
    });

    it('hides Add member button when year is read-only', () => {
        renderTab({ activeYear: { id: '2024', label: '2024', status: 'closed' } });
        expect(screen.queryByRole('button', { name: 'Add member' })).toBeNull();
    });

    it('opens composer on Add member click', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add member' }));
        expect(screen.getByPlaceholderText('Name *')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
    });

    it('calls service.addMember on form submit', async () => {
        mockService.addMember.mockReturnValue({ id: 99, name: 'Carol' });
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add member' }));
        await user.type(screen.getByPlaceholderText('Name *'), 'Carol');
        await user.click(screen.getByRole('button', { name: 'Add member' }));
        expect(mockService.addMember).toHaveBeenCalledWith({ name: 'Carol', email: '', phone: '' });
    });

    it('shows error when addMember throws', async () => {
        mockService.addMember.mockImplementation(() => { throw new Error('already exists'); });
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Add member' }));
        await user.type(screen.getByPlaceholderText('Name *'), 'Alice');
        await user.click(screen.getByRole('button', { name: 'Add member' }));
        expect(screen.getByText('already exists')).toBeInTheDocument();
    });

    it('shows the remove confirmation with the member\u2019s name', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Actions for Bob' }));
        await user.click(screen.getByRole('menuitem', { name: 'Remove member\u2026' }));
        expect(screen.getByRole('dialog', { name: 'Remove member' }))
            .toHaveTextContent('Remove Bob? They will be removed from every bill and from the Alice & Bob household.');
    });

    it('calls service.removeMember on confirm', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Actions for Bob' }));
        await user.click(screen.getByRole('menuitem', { name: 'Remove member\u2026' }));
        await user.click(screen.getByRole('button', { name: 'Remove' }));
        expect(mockService.removeMember).toHaveBeenCalledWith(2);
    });

    it('shows empty state when no members', () => {
        renderTab({ familyMembers: [] });
        expect(screen.getByRole('heading', { name: 'No members yet' })).toBeInTheDocument();
    });

    it('shows loading state', () => {
        renderTab({ loading: true });
        expect(screen.getByText('Loading…')).toBeInTheDocument();
    });

    it('offers Edit household on a household\u2019s card', () => {
        renderTab();
        expect(screen.getByRole('button', { name: 'Edit household: Alice & Bob' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Add to a household/ })).toBeNull();
    });

    it('offers Add to a household on an individual\u2019s card', () => {
        renderTab({ familyMembers: individuals('Alice', 'Bob') });
        expect(screen.getByRole('button', { name: 'Add to a household: Alice' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Edit household/ })).toBeNull();
    });

    it('opens the Edit household dialog', async () => {
        renderTab();
        await user.click(screen.getByRole('button', { name: 'Edit household: Alice & Bob' }));
        expect(screen.getByRole('dialog', { name: 'Edit household' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save household' })).toBeInTheDocument();
    });

    it('creates a household through service.saveHousehold, never updateMember', async () => {
        renderTab({ familyMembers: individuals('Alice', 'Bob', 'Carol') });
        await user.click(screen.getByRole('button', { name: 'Add to a household: Alice' }));
        await user.click(screen.getByRole('checkbox', { name: /Bob/ }));
        await user.click(screen.getByRole('button', { name: 'Save household' }));
        expect(mockService.saveHousehold).toHaveBeenCalledWith({ contactId: 1, memberIds: [1, 2] });
        expect(mockService.updateMember).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Household created')).toBeInTheDocument());
    });
});
