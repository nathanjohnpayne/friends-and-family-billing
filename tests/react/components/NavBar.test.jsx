import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/lib/firebase.js', () => ({ auth: {}, db: {}, storage: {}, analytics: null }));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: vi.fn((auth, cb) => {
        cb({ uid: 'u1', email: 'alice@test.com' });
        return () => {};
    }),
    signOut: vi.fn()
}));

let mockActiveYear = null;
vi.mock('@/app/hooks/useBillingData.js', () => ({
    useBillingData: vi.fn(() => ({ activeYear: mockActiveYear }))
}));

import NavBar, { TabBar } from '@/app/components/NavBar.jsx';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';

function renderNavBar(route = '/') {
    return render(
        <AuthProvider>
            <MemoryRouter initialEntries={[route]}>
                <NavBar />
                <TabBar />
            </MemoryRouter>
        </AuthProvider>
    );
}

/** The top bar's links; the phone tab bar repeats them in its own landmark. */
const topNav = () => within(screen.getByRole('navigation', { name: 'Main' }));
const tabBar = () => within(screen.getByRole('navigation', { name: 'Main tab bar' }));

describe('NavBar', () => {
    beforeEach(() => { mockActiveYear = null; });

    it('renders brand, nav links, and user menu', () => {
        renderNavBar();
        expect(screen.getByRole('link', { name: /^Friends & Family Billing/ })).toBeInTheDocument();
        expect(topNav().getByText('Dashboard')).toBeInTheDocument();
        expect(topNav().getByText('Manage')).toBeInTheDocument();
        expect(topNav().getByText('Settings')).toBeInTheDocument();
        // User menu shows display name (falls back to email username)
        expect(screen.getByText('alice')).toBeInTheDocument();
        // Sign Out is inside a dropdown, not visible until menu is opened
        expect(screen.getByRole('button', { name: /alice/i })).toBeInTheDocument();
    });

    it('names the brand link by the full wordmark and keeps the visible FFB label in the name', () => {
        renderNavBar();
        // jsdom applies no shell.css, so both wordmark spans render: the name
        // then reads as the phone-width link does, full name plus the visible
        // "FFB" (WCAG 2.5.3 label in name). At wider widths "FFB" is
        // display: none and drops out. The logo mark stays decorative.
        const brand = screen.getByRole('link', { name: 'Friends & Family Billing FFB' });
        expect(brand).toHaveAttribute('href', '/');
        expect(screen.getByText('FFB')).not.toHaveAttribute('aria-hidden');
        expect(brand.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    });

    it('renders Dashboard link at /dashboard', () => {
        renderNavBar('/dashboard');
        expect(topNav().getByText('Dashboard')).toBeInTheDocument();
        // The link has aria-current="page" when active
        const link = topNav().getByText('Dashboard').closest('a');
        expect(link).toHaveAttribute('aria-current', 'page');
    });

    it('renders Manage link at /manage', () => {
        renderNavBar('/manage');
        const link = topNav().getByText('Manage').closest('a');
        expect(link).toHaveAttribute('aria-current', 'page');
    });

    it.each([
        ['/dashboard', 'Dashboard'], ['/manage/bills', 'Manage'], ['/settings', 'Settings']
    ])('marks only %s in both landmarks with aria-current', (route, current) => {
        renderNavBar(route);
        for (const bar of [topNav(), tabBar()]) {
            const links = bar.getAllByRole('link');
            expect(links.map(l => l.textContent)).toEqual(['Dashboard', 'Manage', 'Settings']);
            expect(links.filter(l => l.getAttribute('aria-current') === 'page').map(l => l.textContent)).toEqual([current]);
        }
    });

    it('signs out from the menu button, which is named without its visible label', () => {
        renderNavBar();
        fireEvent.click(screen.getByRole('button', { name: 'Account menu for alice' }));
        expect(screen.getByRole('button', { name: 'Sign Out' })).toBeInTheDocument();
    });

    it.each([
        ['open', 'Open'], ['settling', 'Settling'], ['closed', 'Closed'], ['archived', 'Archived']
    ])('shows the active year and its %s status in the year pill', (status, label) => {
        mockActiveYear = { id: '2026', label: '2026', status };
        renderNavBar();
        const pill = document.querySelector('.year-pill');
        expect(pill).toHaveTextContent('Billing year 2026·' + label);
        expect(pill).toHaveClass('year-pill--' + status);
    });

    it('follows a status change, and treats a year without a status as Open', () => {
        mockActiveYear = { id: '2026', label: '2026' };
        const { rerender } = renderNavBar();
        expect(document.querySelector('.year-pill')).toHaveTextContent('Open');
        mockActiveYear = { id: '2026', label: '2026', status: 'settling' };
        rerender(
            <AuthProvider>
                <MemoryRouter>
                    <NavBar />
                </MemoryRouter>
            </AuthProvider>
        );
        expect(document.querySelector('.year-pill')).toHaveTextContent('Settling');
    });

    it('shows no year pill before a year has loaded', () => {
        renderNavBar();
        expect(document.querySelector('.year-pill')).toBeNull();
    });
});
