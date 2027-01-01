/**
 * ActionMenu — three-dot trigger with a dropdown of actions.
 * Port of toggleMemberActionsMenu / toggleBillActionsMenu from main.js.
 * Closes on outside click and Escape key.
 *
 * Styled by `.action-menu-*` in shell.css after the wireframe's `.ico-btn`
 * trigger and `.menu-pop` popover (plans/ffb-wireframes.html § Visual
 * system): a round Graphite ellipsis button and a 10 px Paper menu.
 *
 * The menu hangs from the trigger's right edge. When that would push it past
 * the left edge of the viewport (a trigger near the left of a 390 px phone),
 * it hangs from the trigger's left edge instead, as the wireframe's phone
 * frames draw it (#575).
 *
 * With `triggerText` the trigger is a labelled button instead (the board's
 * Send and Adjust menus, #555). That form also takes focus: the first item is
 * focused on open, the arrow keys move, choosing or Escape returns focus to the
 * trigger, and the menu opens upward when it would not fit below. `keyboard` gives
 * an icon trigger the same behavior without changing how it looks (#531).
 */
import { createContext, useContext, useState, useEffect, useLayoutEffect, useRef } from 'react';

/** What a managed menu (labelled or `keyboard`) does as one of its items is chosen; null elsewhere. */
const ChooseContext = createContext(null);

/** Minimum gap, in px, between an open menu and the viewport edge. */
export const MENU_GUTTER = 8;

/**
 * Which trigger edge the menu hangs from: 'end' (right edges aligned, the
 * default) or 'start' (left edges aligned). 'start' only when the default
 * would cross the left gutter and the flipped menu fits, or overflows less.
 * @param {{ triggerLeft: number, triggerRight: number, menuWidth: number, viewportWidth: number }} box
 * @returns {'end'|'start'}
 */
export function menuAlignment({ triggerLeft, triggerRight, menuWidth, viewportWidth }) {
    const endOverflow = Math.max(0, MENU_GUTTER - (triggerRight - menuWidth));
    if (endOverflow === 0) return 'end';
    const startOverflow = Math.max(0, triggerLeft + menuWidth - (viewportWidth - MENU_GUTTER));
    return startOverflow < endOverflow ? 'start' : 'end';
}

/**
 * Whether the menu opens below the trigger (the default) or above it: above only
 * when it would not fit below and there is more room above.
 * @param {{ triggerTop: number, triggerBottom: number, menuHeight: number, topLimit: number, bottomLimit: number }} box
 * @returns {'below'|'above'}
 */
export function menuSide({ triggerTop, triggerBottom, menuHeight, topLimit, bottomLimit }) {
    const below = bottomLimit - triggerBottom;
    if (below >= menuHeight + MENU_GUTTER) return 'below';
    return triggerTop - topLimit > below ? 'above' : 'below';
}

/** The part of the viewport not covered by the sticky header or the phone tab bar. */
function clearArea() {
    const header = document.querySelector('.nav-bar')?.getBoundingClientRect();
    const tabBar = document.querySelector('.tab-bar')?.getBoundingClientRect();
    return {
        topLimit: header ? Math.max(0, header.bottom) : 0,
        // A tab bar that is not displayed (wider screens) has no height.
        bottomLimit: tabBar?.height ? tabBar.top : document.documentElement.clientHeight
    };
}

/** Lucide "ellipsis" (ISC), inlined so the menu stays dependency-free. */
function EllipsisIcon() {
    return (
        <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
        </svg>
    );
}

/** Lucide "chevron-down" (ISC): marks a labelled trigger as opening a menu. */
function CaretIcon() {
    return (
        <svg
            className="action-menu-caret"
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="m6 9 6 6 6-6" />
        </svg>
    );
}

/**
 * @param {{ label: string, trigger?: React.ReactNode, triggerText?: string, keyboard?: boolean, children: React.ReactNode }} props
 * label — accessible name for the menu
 * trigger — optional custom trigger (defaults to an ellipsis icon button)
 * triggerText — visible text of a labelled trigger; `label` should start with it
 * keyboard — give an icon trigger the focus handling a labelled one has
 * children — menu item buttons rendered inside the dropdown
 */
export default function ActionMenu({ label, trigger, triggerText, keyboard = false, children }) {
    const [open, setOpen] = useState(false);
    const [align, setAlign] = useState('end');
    const [side, setSide] = useState('below');
    const labelled = Boolean(triggerText);
    const managed = labelled || keyboard;
    // Which item takes focus when a managed menu opens: 0, or -1 for the last.
    const focusOnOpen = useRef(0);
    const containerRef = useRef(null);
    const triggerRef = useRef(null);
    const menuRef = useRef(null);

    // Keep the open menu inside the viewport: measured before paint, and again
    // whenever the viewport resizes while the menu stays open.
    useLayoutEffect(() => {
        if (!open) return;
        function measure() {
            if (!menuRef.current || !triggerRef.current) return;
            const { left, right, top, bottom } = triggerRef.current.getBoundingClientRect();
            if (managed) {
                const next = menuSide({
                    triggerTop: top,
                    triggerBottom: bottom,
                    menuHeight: menuRef.current.offsetHeight,
                    ...clearArea()
                });
                // Set on the node too, so the focus() below scrolls to the final place.
                menuRef.current.dataset.side = next;
                setSide(next);
            }
            setAlign(menuAlignment({
                triggerLeft: left,
                triggerRight: right,
                menuWidth: menuRef.current.offsetWidth,
                viewportWidth: document.documentElement.clientWidth
            }));
        }
        measure();
        if (managed) menuItems(menuRef.current).at(focusOnOpen.current)?.focus();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [open, managed]);

    // Close on outside click
    useEffect(() => {
        if (!open) return;
        function handleClick(e) {
            if (containerRef.current && !containerRef.current.contains(e.target)) {
                setOpen(false);
            }
        }
        document.addEventListener('click', handleClick, true);
        return () => document.removeEventListener('click', handleClick, true);
    }, [open]);

    // Close on Escape
    useEffect(() => {
        if (!open) return;
        function handleKey(e) {
            if (e.key !== 'Escape') return;
            setOpen(false);
            if (managed) triggerRef.current?.focus();
        }
        document.addEventListener('keydown', handleKey);
        return () => document.removeEventListener('keydown', handleKey);
    }, [open, managed]);

    function toggle(e) {
        e.stopPropagation();
        focusOnOpen.current = 0;
        setOpen(prev => !prev);
    }

    function handleTriggerKey(e) {
        if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        e.preventDefault();
        focusOnOpen.current = e.key === 'ArrowUp' ? -1 : 0;
        setOpen(true);
    }

    function handleMenuKey(e) {
        const items = menuItems(menuRef.current);
        const at = items.indexOf(document.activeElement);
        const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        items.at(to % items.length)?.focus();
    }

    // Runs in the item's own click handler, ahead of its action: focus goes back
    // to the trigger, so a dialog the action opens returns focus there when it
    // closes. It must not move to a capture handler on the menu: React commits
    // that update before the click reaches the item, which is then gone.
    function handleChoose() {
        triggerRef.current?.focus();
        setOpen(false);
    }

    // Tabbing out closes a managed menu. A null target (a press on something
    // that takes no focus) is left to the outside-click handler.
    function handleBlur(e) {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }

    return (
        <div className="action-menu" ref={containerRef} onBlur={managed ? handleBlur : undefined}>
            <button
                ref={triggerRef}
                type="button"
                className={labelled ? 'btn btn-sm btn-secondary action-menu-button' : 'action-menu-trigger'}
                onClick={toggle}
                onKeyDown={managed ? handleTriggerKey : undefined}
                aria-label={label}
                aria-haspopup="menu"
                aria-expanded={open}
            >
                {labelled ? <>{triggerText}<CaretIcon /></> : trigger || <EllipsisIcon />}
            </button>
            {open && (
                <div
                    ref={menuRef}
                    className="action-menu-dropdown"
                    data-align={align}
                    data-side={managed ? side : undefined}
                    onKeyDown={managed ? handleMenuKey : undefined}
                    role="menu"
                    aria-label={label}
                >
                    <ChooseContext.Provider value={managed ? handleChoose : null}>
                        {children}
                    </ChooseContext.Provider>
                </div>
            )}
        </div>
    );
}

function menuItems(menu) {
    return menu ? Array.from(menu.querySelectorAll('[role="menuitem"]')) : [];
}

/** Hairline between groups of items (wireframe .menu-pop .sep). */
export function ActionMenuSeparator() {
    return <div className="action-menu-separator" role="separator" />;
}

/**
 * Single item inside an ActionMenu dropdown.
 * @param {{ onClick: () => void, danger?: boolean, title?: string, children: React.ReactNode }} props
 */
export function ActionMenuItem({ onClick, danger, title, children }) {
    const choose = useContext(ChooseContext);
    return (
        <button
            type="button"
            role="menuitem"
            className={'action-menu-item' + (danger ? ' action-menu-item--danger' : '')}
            onClick={choose ? e => { choose(); onClick(e); } : onClick}
            title={title}
        >
            {children}
        </button>
    );
}
