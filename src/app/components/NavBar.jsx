import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useBillingData } from '../hooks/useBillingData.js';
import { getBillingYearStatusLabel } from '../../lib/formatting.js';
import BrandMark from './BrandMark.jsx';

/** Lucide layout-dashboard, users and settings-2, as the wireframe's tab bar draws them. */
const NAV_ITEMS = [
    {
        to: '/dashboard', label: 'Dashboard',
        icon: <><rect width="7" height="9" x="3" y="3" rx="1" /><rect width="7" height="5" x="14" y="3" rx="1" /><rect width="7" height="9" x="14" y="12" rx="1" /><rect width="7" height="5" x="3" y="16" rx="1" /></>
    },
    {
        to: '/manage', label: 'Manage',
        icon: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><path d="M16 3.128a4 4 0 0 1 0 7.744" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><circle cx="9" cy="7" r="4" /></>
    },
    {
        to: '/settings', label: 'Settings',
        icon: <><path d="M14 17H5" /><path d="M19 7h-9" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></>
    }
];

/**
 * YearPill — the active billing year and its lifecycle status. The status is
 * always written out; the dot's colour only repeats it.
 */
function YearPill() {
    const { activeYear } = useBillingData();
    if (!activeYear) return null;
    const status = activeYear.status || 'open';
    return (
        <span className={'year-pill year-pill--' + status}>
            <span className="year-pill-dot" aria-hidden="true" />
            <span className="visually-hidden">Billing year </span>
            <span className="year-pill-year">{activeYear.label || activeYear.id}</span>
            <span aria-hidden="true">·</span>
            <span>{getBillingYearStatusLabel(status)}</span>
        </span>
    );
}

/**
 * TabBar — the phone's bottom navigation. AppShell renders it after <main> so
 * the focus order follows the screen; shell.css shows it at 600px and below,
 * where the top bar's links are hidden.
 */
export function TabBar() {
    return (
        <nav className="tab-bar" aria-label="Main tab bar">
            {NAV_ITEMS.map(item => (
                <NavLink key={item.to} to={item.to} className={({ isActive }) => 'tab-bar-link' + (isActive ? ' active' : '')}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {item.icon}
                    </svg>
                    {item.label}
                </NavLink>
            ))}
        </nav>
    );
}

/**
 * NavBar — persistent top bar.
 * Brand link, Dashboard/Manage/Settings links (desktop and tablet), the year
 * pill and the user menu (a menu button at phone width).
 */
export default function NavBar() {
    const { user, signOut } = useAuth();
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef(null);

    useEffect(() => {
        if (!menuOpen) return;
        const handleClick = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
        };
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, [menuOpen]);

    const displayName = user?.displayName || user?.email?.split('@')[0] || 'User';

    return (
        <header className="nav-bar">
            <div className="nav-bar-inner">
                <NavLink to="/" className="nav-brand">
                    <BrandMark />
                    {/* The full name is in the accessible name at every width
                        (visually hidden at phone width). "FFB", the phone-width
                        wordmark (shell.css, max-width 700px), joins the name
                        only where it is shown, so voice control can activate the
                        link by the label it sees (WCAG 2.5.3); elsewhere it is
                        display: none and drops out of the name. */}
                    <span className="nav-brand-long">Friends &amp; Family Billing</span>
                    {' '}
                    <span className="nav-brand-short">FFB</span>
                </NavLink>

                <nav className="nav-links" aria-label="Main">
                    {NAV_ITEMS.map(item => (
                        <NavLink key={item.to} to={item.to} className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}>
                            {item.label}
                        </NavLink>
                    ))}
                </nav>

                <div className="nav-right">
                    <YearPill />
                    <div className="nav-user-menu" ref={menuRef}>
                        <button
                            className="nav-user-trigger"
                            onClick={() => setMenuOpen((v) => !v)}
                            aria-expanded={menuOpen}
                            aria-haspopup="true"
                            aria-label={'Account menu for ' + displayName}
                        >
                            <svg className="nav-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M4 5h16" /><path d="M4 12h16" /><path d="M4 19h16" />
                            </svg>
                            <svg className="nav-user-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                                <circle cx="12" cy="7" r="4" />
                            </svg>
                            <span className="nav-user-name">{displayName}</span>
                            <svg className="nav-user-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.168l3.71-3.938a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06z" clipRule="evenodd" />
                            </svg>
                        </button>
                        {menuOpen && (
                            <div className="nav-user-dropdown">
                                <button
                                    className="nav-user-dropdown-item"
                                    onClick={() => { setMenuOpen(false); signOut(); }}
                                >
                                    Sign Out
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </header>
    );
}
