import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ActionMenu, { ActionMenuItem, ActionMenuSeparator, MENU_GUTTER, menuAlignment, menuSide } from '@/app/components/ActionMenu.jsx';

function renderMenu(props = {}) {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    return {
        onEdit, onDelete,
        ...render(
            <ActionMenu label="Actions" {...props}>
                <ActionMenuItem onClick={onEdit}>Edit</ActionMenuItem>
                <ActionMenuItem onClick={onDelete} danger>Delete</ActionMenuItem>
            </ActionMenu>
        )
    };
}

describe('ActionMenu', () => {
    it('renders trigger button but not dropdown initially', () => {
        renderMenu();
        expect(screen.getByLabelText('Actions')).toBeInTheDocument();
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('opens dropdown on trigger click', () => {
        renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(screen.getByText('Edit')).toBeInTheDocument();
        expect(screen.getByText('Delete')).toBeInTheDocument();
    });

    it('closes dropdown on second trigger click', () => {
        renderMenu();
        const trigger = screen.getByLabelText('Actions');
        fireEvent.click(trigger);
        expect(screen.getByRole('menu')).toBeInTheDocument();
        fireEvent.click(trigger);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('closes on Escape key', () => {
        renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        expect(screen.getByRole('menu')).toBeInTheDocument();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('closes on outside click', () => {
        renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        expect(screen.getByRole('menu')).toBeInTheDocument();
        fireEvent.click(document.body);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('calls item onClick handler', () => {
        const { onEdit } = renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        fireEvent.click(screen.getByText('Edit'));
        expect(onEdit).toHaveBeenCalledOnce();
    });

    it('renders danger items as menu items', () => {
        renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        expect(screen.getByText('Delete')).toBeInTheDocument();
    });

    it('exposes the default trigger as a named menu button with a hidden icon', () => {
        renderMenu();
        const trigger = screen.getByRole('button', { name: 'Actions' });
        expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
        // The ellipsis is decorative; the accessible name comes from the label alone.
        expect(trigger).toHaveTextContent('');
    });

    it('renders a separator between item groups', () => {
        render(
            <ActionMenu label="More">
                <ActionMenuItem onClick={() => {}}>One</ActionMenuItem>
                <ActionMenuSeparator />
                <ActionMenuItem onClick={() => {}}>Two</ActionMenuItem>
            </ActionMenu>
        );
        fireEvent.click(screen.getByLabelText('More'));
        expect(screen.getByRole('separator')).toBeInTheDocument();
    });

    it('sets aria-expanded on trigger', () => {
        renderMenu();
        const trigger = screen.getByLabelText('Actions');
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(trigger);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
    });

    describe('viewport collision (#575)', () => {
        // jsdom does no layout, so the trigger's box and the menu's width are stubbed.
        function openAt(triggerLeft, viewportWidth = 390, menuWidth = 190) {
            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
                left: triggerLeft, right: triggerLeft + 30, top: 0, bottom: 30, width: 30, height: 30, x: triggerLeft, y: 0
            });
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(menuWidth);
            vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(viewportWidth);
            renderMenu();
            fireEvent.click(screen.getByLabelText('Actions'));
            return screen.getByRole('menu');
        }

        afterEach(() => vi.restoreAllMocks());

        it('hangs from the trigger’s right edge when the menu fits to its left', () => {
            expect(openAt(300)).toHaveAttribute('data-align', 'end');
        });

        it('hangs from the trigger’s left edge when the right edge would push it off a phone screen', () => {
            // A trigger at x=140 on a 390 px phone: a 190 px right-aligned menu would start at -20.
            expect(openAt(140)).toHaveAttribute('data-align', 'start');
        });

        it('re-measures on a viewport resize while the menu stays open', () => {
            const menu = openAt(300, 1280);
            expect(menu).toHaveAttribute('data-align', 'end');
            // The window narrows and the trigger reflows to x=140 on a 390 px phone.
            HTMLElement.prototype.getBoundingClientRect.mockReturnValue({
                left: 140, right: 170, top: 0, bottom: 30, width: 30, height: 30, x: 140, y: 0
            });
            vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
            act(() => { window.dispatchEvent(new Event('resize')); });
            expect(screen.getByRole('menu')).toHaveAttribute('data-align', 'start');
        });

        it('stops listening for resizes once the menu closes', () => {
            const remove = vi.spyOn(window, 'removeEventListener');
            openAt(300);
            fireEvent.keyDown(document, { key: 'Escape' });
            expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
        });
    });

    describe('menuAlignment', () => {
        const box = (triggerLeft, viewportWidth = 390, menuWidth = 190) =>
            menuAlignment({ triggerLeft, triggerRight: triggerLeft + 30, menuWidth, viewportWidth });

        it('keeps the default end alignment while the menu clears the left gutter', () => {
            expect(box(MENU_GUTTER + 190 - 30)).toBe('end');
            expect(box(1000, 1280)).toBe('end');
        });

        it('flips to start alignment when end alignment would cross the left gutter', () => {
            expect(box(MENU_GUTTER + 190 - 31)).toBe('start');
            expect(box(16)).toBe('start');
        });

        it('stays at the end when flipping would overflow the right side more', () => {
            // 200 px viewport, 190 px menu: neither fits; the end overflow (8 + 190 - 130 = 68)
            // is smaller than the start overflow (100 + 190 - 192 = 98).
            expect(box(100, 200)).toBe('end');
        });
    });
});

describe('ActionMenu with a labelled trigger (#555)', () => {
    afterEach(() => vi.restoreAllMocks());

    function renderLabelled(onOne = vi.fn()) {
        render(
            <>
                <ActionMenu label="Send to Reyes" triggerText="Send">
                    <ActionMenuItem onClick={onOne}>One</ActionMenuItem>
                    <ActionMenuItem onClick={() => {}}>Two</ActionMenuItem>
                </ActionMenu>
                <button type="button">After</button>
            </>
        );
        return { onOne, trigger: screen.getByRole('button', { name: 'Send to Reyes' }), u: userEvent.setup() };
    }
    const item = name => screen.getByRole('menuitem', { name });

    it('shows its text and focuses the first item on open', async () => {
        const { trigger, u } = renderLabelled();
        expect(trigger).toHaveTextContent('Send');
        await u.click(trigger);
        expect(item('One')).toHaveFocus();
    });

    it('moves with the arrow keys, Home and End, wrapping at both ends', async () => {
        const { trigger, u } = renderLabelled();
        trigger.focus();
        await u.keyboard('{ArrowUp}');
        expect(item('Two')).toHaveFocus();
        await u.keyboard('{ArrowDown}');
        expect(item('One')).toHaveFocus();
        await u.keyboard('{ArrowUp}');
        expect(item('Two')).toHaveFocus();
        await u.keyboard('{Home}');
        expect(item('One')).toHaveFocus();
        await u.keyboard('{End}');
        expect(item('Two')).toHaveFocus();
    });

    it('returns focus to the trigger on Escape', async () => {
        const { trigger, u } = renderLabelled();
        trigger.focus();
        await u.keyboard('{ArrowDown}');
        await u.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(trigger).toHaveFocus();
    });

    it('closes and focuses the trigger before the chosen item’s handler runs', async () => {
        let focused;
        const { trigger, u } = renderLabelled(vi.fn(() => { focused = document.activeElement; }));
        await u.click(trigger);
        await u.keyboard('{Enter}');
        expect(focused).toBe(trigger);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('closes when Tab leaves it', async () => {
        const { trigger, u } = renderLabelled();
        await u.click(trigger);
        await u.tab();
        expect(item('Two')).toHaveFocus();
        await u.tab();
        expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('opens above the trigger when it would not fit below', () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 20, right: 100, top: 760, bottom: 790 });
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
        const { trigger } = renderLabelled();
        fireEvent.click(trigger);
        expect(screen.getByRole('menu')).toHaveAttribute('data-side', 'above');
    });

    it('chooses the side by the room left between the header and the tab bar', () => {
        const side = (triggerTop, menuHeight = 160) => menuSide({
            triggerTop, triggerBottom: triggerTop + 30, menuHeight, topLimit: 56, bottomLimit: 788
        });
        expect(side(400)).toBe('below');
        expect(side(788 - 30 - 160 - MENU_GUTTER)).toBe('below');
        expect(side(788 - 30 - 160 - MENU_GUTTER + 1)).toBe('above');
        // Neither side fits: take the larger one.
        expect(side(100, 900)).toBe('below');
        expect(side(600, 900)).toBe('above');
    });

    it('leaves an icon menu alone: no focus move and no side', () => {
        renderMenu();
        fireEvent.click(screen.getByLabelText('Actions'));
        expect(screen.getByRole('menuitem', { name: 'Edit' })).not.toHaveFocus();
        expect(screen.getByRole('menu')).not.toHaveAttribute('data-side');
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
        expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('gives an icon menu the same keyboard behavior when asked (#531)', async () => {
        const u = userEvent.setup();
        render(
            <ActionMenu label="Actions for Ada" keyboard>
                <ActionMenuItem onClick={() => {}}>One</ActionMenuItem>
                <ActionMenuItem onClick={() => {}}>Two</ActionMenuItem>
            </ActionMenu>
        );
        const trigger = screen.getByRole('button', { name: 'Actions for Ada' });
        expect(trigger).toHaveClass('action-menu-trigger');
        trigger.focus();
        await u.keyboard('{Enter}');
        expect(item('One')).toHaveFocus();
        await u.keyboard('{ArrowDown}');
        expect(item('Two')).toHaveFocus();
        await u.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(trigger).toHaveFocus();
    });
});
