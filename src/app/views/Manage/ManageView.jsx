import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useBillingData } from '../../hooks/useBillingData.js';
import { useDisputes } from '../../hooks/useDisputes.js';
import { useRefundNotices } from '../../hooks/useRefundNotices.js';
import { isActionableReview } from '../../../lib/validation.js';

const TABS = [
    { to: 'members', label: 'Members' },
    { to: 'bills', label: 'Bills' },
    { to: 'invoicing', label: 'Invoicing' },
    { to: 'reviews', label: 'Review Requests' },
    { to: 'refunds', label: 'Refund Notices' }
];

/** Room kept between the active chip and the edge of the scrolling strip. */
const EDGE = 16;

/**
 * Counts for the strip. A list that is still loading or failed to load has no
 * count, and neither has an empty one: the caller draws only a positive number.
 */
function useTabCounts() {
    const { familyMembers, bills, loading, error } = useBillingData();
    const reviews = useDisputes();
    const refunds = useRefundNotices();
    const yearReady = !loading && !error;
    return {
        members: yearReady ? familyMembers?.length : 0,
        bills: yearReady ? bills?.length : 0,
        reviews: !loading && !reviews.loading && !reviews.error ? reviews.disputes.filter(isActionableReview).length : 0,
        invoicing: 0,
        refunds: !loading && !refunds.loading && !refunds.error ? refunds.activeNotReceivedCount : 0
    };
}

/**
 * ManageView — tabbed layout with sub-routes.
 * Each tab renders via nested <Outlet />.
 */
export default function ManageView() {
    const counts = useTabCounts();
    const stripRef = useRef(null);
    const { pathname } = useLocation();
    const countKey = TABS.map(tab => counts[tab.to] || 0).join(',');

    // At phone width the strip scrolls sideways: bring the active chip fully into
    // view. Only the strip scrolls, never the page (so not scrollIntoView). Runs
    // again when a count or the web font changes the chips' widths.
    useEffect(() => {
        let live = true;
        function reveal() {
            const strip = stripRef.current;
            const active = live && strip && strip.querySelector('[aria-current="page"]');
            if (!active) return;
            const view = strip.getBoundingClientRect();
            const chip = active.getBoundingClientRect();
            if (chip.right > view.right - EDGE) strip.scrollLeft += chip.right - (view.right - EDGE);
            else if (chip.left < view.left + EDGE) strip.scrollLeft -= view.left + EDGE - chip.left;
        }
        reveal();
        document.fonts?.ready.then(reveal);
        return () => { live = false; };
    }, [pathname, countKey]);

    return (
        <div>
            <div className="manage-tabs-bar">
                <nav className="manage-tabs" aria-label="Manage sections" ref={stripRef}>
                    {TABS.map(tab => (
                        <NavLink
                            key={tab.to}
                            to={tab.to}
                            className={({ isActive }) => 'manage-tab' + (isActive ? ' active' : '')}
                        >
                            {tab.label}
                            {counts[tab.to] > 0 && <>{' '}<span className="manage-tab-count">{counts[tab.to]}</span></>}
                        </NavLink>
                    ))}
                </nav>
            </div>
            <Outlet />
        </div>
    );
}
