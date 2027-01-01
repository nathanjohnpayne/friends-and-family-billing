import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Mock Firebase (needed by ReviewsTab → useDisputes)
vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {} }));
vi.mock('firebase/firestore', () => ({
    collection: vi.fn(), doc: vi.fn(), getDocs: vi.fn(() => Promise.resolve({ docs: [] })),
    setDoc: vi.fn(), serverTimestamp: vi.fn(), deleteDoc: vi.fn()
}));
vi.mock('firebase/storage', () => ({
    ref: vi.fn(), deleteObject: vi.fn()
}));

// Mock auth (needed by useDisputes). One user object, so effects do not re-run.
const mockUser = { uid: 'test-user' };
vi.mock('@/app/contexts/AuthContext.jsx', () => ({
    useAuth: vi.fn(() => ({ user: mockUser }))
}));

vi.mock('@/app/hooks/useBillingData.js', () => ({
    useBillingData: vi.fn(() => ({
        familyMembers: [{ id: 1, name: 'Alice', email: 'a@b.com', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }],
        bills: [{ id: 'b1', name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1], logo: '', website: '' }],
        payments: [],
        activeYear: { id: '2026', label: '2026', status: 'open' },
        loading: false,
        service: { addMember: vi.fn(), updateMember: vi.fn(), removeMember: vi.fn(), addBill: vi.fn(), updateBill: vi.fn(), removeBill: vi.fn(), toggleBillMember: vi.fn(), updateSettings: vi.fn(), getState: vi.fn(() => ({ settings: { emailMessage: '', paymentMethods: [] } })) },
        saveQueue: { subscribe: vi.fn(() => () => {}) }
    }))
}));

import { getDocs } from 'firebase/firestore';
import { useBillingData } from '@/app/hooks/useBillingData.js';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import ManageView from '@/app/views/Manage/ManageView.jsx';
import MembersTab from '@/app/views/Manage/MembersTab.jsx';
import BillsTab from '@/app/views/Manage/BillsTab.jsx';
import InvoicingTab from '@/app/views/Manage/InvoicingTab.jsx';
import ReviewsTab from '@/app/views/Manage/ReviewsTab.jsx';
import RefundNoticesTab from '@/app/views/Manage/RefundNoticesTab.jsx';

function renderManage(tab = 'members') {
    return render(
        <ToastProvider>
            <MemoryRouter initialEntries={['/manage/' + tab]}>
                <Routes>
                    <Route path="/manage" element={<ManageView />}>
                        <Route path="members" element={<MembersTab />} />
                        <Route path="bills" element={<BillsTab />} />
                        <Route path="invoicing" element={<InvoicingTab />} />
                        <Route path="reviews" element={<ReviewsTab />} />
                        <Route path="refunds" element={<RefundNoticesTab />} />
                    </Route>
                </Routes>
            </MemoryRouter>
        </ToastProvider>
    );
}

describe('ManageView', () => {
    it('renders all four tab links', () => {
        renderManage();
        expect(screen.getByRole('link', { name: /^Members/ })).toBeInTheDocument();
        expect(screen.getByText('Bills')).toBeInTheDocument();
        expect(screen.getByText('Invoicing')).toBeInTheDocument();
        expect(screen.getByText('Review Requests')).toBeInTheDocument();
    });

    it('renders MembersTab content when on members route', () => {
        renderManage('members');
        expect(screen.getByRole('heading', { name: 'Members' })).toBeInTheDocument();
        expect(screen.getByText(/^1 member in 1 household/)).toBeInTheDocument();
    });

    it('renders BillsTab content when on bills route', () => {
        renderManage('bills');
        expect(screen.getByRole('heading', { name: 'Bills' })).toBeInTheDocument();
        expect(screen.getByText(/^1 bill · /)).toBeInTheDocument();
    });

    it('renders InvoicingTab content', () => {
        renderManage('invoicing');
        const segControl = document.querySelector('.template-segmented-control');
        expect(segControl).toBeInTheDocument();
    });

    it('renders ReviewsTab content', () => {
        renderManage('reviews');
        expect(screen.getByText(/Review Requests/)).toBeInTheDocument();
    });

    it('marks current tab as active', () => {
        renderManage('bills');
        const billsLink = screen.getByRole('link', { name: /^Bills/ });
        expect(billsLink).toHaveAttribute('aria-current', 'page');
    });
});

describe('ManageView strip counts', () => {
    const doc = (id, data) => ({ id, data: () => ({ ...data }) });
    const REQUESTS = [
        doc('o', { status: 'open' }),
        doc('p', { status: 'pending' }), // the legacy spelling of open
        doc('i', { status: 'in_review' }),
        doc('r', { status: 'resolved' }),
        doc('x', { status: 'rejected' }),
        doc('n1', { kind: 'refund_notice', confirmation: 'not_received', amount: 5 }),
        doc('n2', { kind: 'refund_notice', confirmation: 'not_received', resolution: { type: 'resent' }, amount: 5 }),
        doc('n3', { kind: 'refund_notice', confirmation: 'confirmed_by_member', amount: 5 }),
        doc('c', { kind: 'charge_notice', status: 'open' })
    ];
    const base = useBillingData();
    const baseImpl = vi.mocked(useBillingData).getMockImplementation();

    const tabText = to => document.querySelector(`.manage-tab[href="/manage/${to}"]`).textContent;
    const badges = () => document.querySelectorAll('.manage-tab-count');
    const withYear = over => vi.mocked(useBillingData).mockImplementation(() => ({ ...base, ...over }));

    beforeEach(() => { vi.mocked(getDocs).mockImplementation(async () => ({ docs: REQUESTS })); });
    afterEach(() => {
        vi.mocked(useBillingData).mockImplementation(baseImpl);
        vi.mocked(getDocs).mockImplementation(async () => ({ docs: [] }));
    });

    it('counts members, bills, open plus in-review requests and active not-received reports', async () => {
        renderManage('invoicing');
        await act(async () => {});
        expect(tabText('members')).toBe('Members 1');
        expect(tabText('bills')).toBe('Bills 1');
        expect(tabText('reviews')).toBe('Review Requests 3');
        expect(tabText('refunds')).toBe('Refund Notices 1');
        expect(tabText('invoicing')).toBe('Invoicing');
    });

    it('draws no count, not a zero, for empty lists', async () => {
        withYear({ familyMembers: [], bills: [] });
        vi.mocked(getDocs).mockImplementation(async () => ({ docs: [] }));
        renderManage('invoicing');
        await act(async () => {});
        expect(badges()).toHaveLength(0);
        expect(tabText('members')).toBe('Members');
    });

    it('draws no count for a list that failed to load', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        withYear({ error: 'offline' });
        vi.mocked(getDocs).mockImplementation(async () => { throw new Error('denied'); });
        renderManage('invoicing');
        await act(async () => {});
        expect(badges()).toHaveLength(0);
        spy.mockRestore();
    });

    it('draws no count while loading', async () => {
        withYear({ loading: true });
        vi.mocked(getDocs).mockImplementation(() => new Promise(() => {}));
        renderManage('invoicing');
        await act(async () => {});
        expect(badges()).toHaveLength(0);
    });

    it('draws no request counts while the requests are still being read', async () => {
        vi.mocked(getDocs).mockImplementation(() => new Promise(() => {}));
        renderManage('invoicing');
        await act(async () => {});
        expect(tabText('reviews')).toBe('Review Requests');
        expect(tabText('refunds')).toBe('Refund Notices');
        expect(badges()).toHaveLength(2); // members and bills
    });

    it('follows what the tab under it reads and changes', async () => {
        renderManage('refunds');
        await act(async () => {});
        expect(tabText('refunds')).toBe('Refund Notices 1');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Re-send Refund' })); });
        expect(tabText('refunds')).toBe('Refund Notices');
    });

    it('never lets a read from before a change undo it', async () => {
        const stale = { docs: REQUESTS };
        const fresh = { docs: REQUESTS.map(d => (d.id === 'n1' ? doc('n1', { ...d.data(), resolution: { type: 'resent' } }) : d)) };
        // Mount effects run child first: the tab reads at once, and both of the strip's reads are slow.
        const slow = [];
        vi.mocked(getDocs).mockImplementationOnce(async () => stale)
            .mockImplementationOnce(() => new Promise(resolve => slow.push(resolve)))
            .mockImplementationOnce(() => new Promise(resolve => slow.push(resolve)))
            .mockImplementation(async () => fresh);
        renderManage('refunds');
        await act(async () => {});
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Re-send Refund' })); });
        expect(screen.queryByRole('button', { name: 'Re-send Refund' })).toBeNull();
        await act(async () => { slow.forEach(resolve => resolve(stale)); });
        expect(screen.queryByRole('button', { name: 'Re-send Refund' })).toBeNull();
        expect(tabText('refunds')).toBe('Refund Notices');
        expect(tabText('reviews')).toBe('Review Requests 3');
    });

    it('keeps a count that loaded when the tab under it fails to load', async () => {
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(getDocs).mockImplementationOnce(async () => { throw new Error('denied'); });
        renderManage('refunds');
        await act(async () => {});
        expect(tabText('refunds')).toBe('Refund Notices 1');
        spy.mockRestore();
    });

    it('brings the active tab into view when the strip scrolls', async () => {
        const rect = (left, right) => ({ left, right, top: 0, bottom: 0, width: right - left, height: 0 });
        const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
            if (this.classList.contains('manage-tabs')) return rect(0, 390);
            if (this.classList.contains('manage-tab')) return rect(500, 620);
            return rect(0, 0);
        });
        renderManage('refunds');
        await act(async () => {});
        // Each run moves by the same stubbed overshoot: 620 - (390 - 16).
        const left = document.querySelector('.manage-tabs').scrollLeft;
        expect(left).toBeGreaterThan(0);
        expect(left % 246).toBe(0);
        spy.mockRestore();
    });
});
