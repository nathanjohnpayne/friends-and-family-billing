/**
 * The Bills tab over the real useBillingData and BillingYearService (#532): every action,
 * with the service arguments and what it leaves in the state, in open and read-only years.
 * Only the year write is never reached: injected state puts the service in test mode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {}, auth: {} }));
vi.mock('firebase/firestore', () => ({}));
vi.mock('firebase/storage', () => ({}));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: (_auth, cb) => { cb({ uid: 'test-uid', email: 'test@test.com' }); return () => {}; },
    signOut: vi.fn()
}));

// The hook's own instance.
import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import { BillingYearService } from '@/lib/BillingYearService.js';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import BillsTab from '@/app/views/Manage/BillsTab.jsx';

const MEMBERS = ['Ada Okafor', 'Tobi Okafor', 'Zara Okafor', 'Erik Lindqvist', 'Maja Lindqvist', 'Rosa Delgado']
    .map((name, i) => ({ id: i + 1, name, email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }));
const bill = (id, name, amount, members, extra = {}) =>
    ({ id, name, amount, billingFrequency: 'monthly', members, logo: '', website: '', ...extra });
const MOBILE = 101, STORAGE = 102, MUSIC = 103;
const BILLS = [
    bill(MOBILE, 'Northline Mobile', 180, [1, 2, 3, 4, 5, 6], { website: 'https://www.northline.example/plans' }),
    bill(STORAGE, 'Harbor Storage', 1200, [1, 2, 3, 4], { billingFrequency: 'annual' }),
    bill(MUSIC, 'Meridian Music', 18, [])
];

const SPIED = ['addBill', 'updateBill', 'removeBill', 'toggleBillMember', 'recordServiceCredit'];

function renderTab({ status = 'open', ...state } = {}) {
    // The hook's service is shared by every test: start each from a fresh one's fields.
    Object.assign(service, new BillingYearService());
    service._injectTestState({
        familyMembers: MEMBERS, bills: BILLS, payments: [], billingEvents: [], settings: {},
        creditAdjustments: [], owedAdjustments: [],
        activeYear: { id: '2026', label: '2026', status }, ...state
    });
    SPIED.forEach(method => vi.spyOn(service, method));
    return render(<AuthProvider><ToastProvider><BillsTab /></ToastProvider></AuthProvider>);
}

const stored = id => service.getState().bills.find(b => b.id === id);
const events = () => service.getState().billingEvents;
const card = name => screen.getByRole('region', { name });
const button = name => screen.getByRole('button', { name });
const query = name => screen.queryByRole('button', { name });
const pencil = name => button('Edit name or amount of ' + name);
const trigger = name => button('Actions for ' + name);
const field = label => screen.getByRole('textbox', { name: label });
const amountField = () => screen.getByRole('spinbutton', { name: /^Amount per/ });
const items = () => screen.getAllByRole('menuitem').map(i => i.textContent);

let user;
async function choose(name, item) {
    await user.click(trigger(name));
    await user.click(screen.getByRole('menuitem', { name: item }));
}
async function retype(input, value) {
    await user.clear(input);
    if (value !== '') await user.type(input, value);
}

beforeEach(() => { user = userEvent.setup(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('bill cards', () => {
    it('shows each bill’s site, cadence and amount with the calculations unchanged', () => {
        renderTab();
        expect(card('Northline Mobile')).toHaveTextContent('northline.example · Billed monthly · annualized ≈ $2,160.00');
        expect(card('Northline Mobile')).toHaveTextContent('$180.00 / month');
        expect(card('Northline Mobile')).toHaveTextContent('6 members · $30.00 per person monthly');
        expect(card('Harbor Storage')).toHaveTextContent('Billed annually · monthly equivalent ≈ $100.00');
        expect(card('Harbor Storage')).toHaveTextContent('$1,200.00 / year');
        expect(card('Harbor Storage')).toHaveTextContent('4 members · $300.00 per person annually');
        // 2,160 + 1,200 + 216, across the six members who are on a bill.
        expect(screen.getByText('3 bills · $3,576.00 a year across 6 members · 2026')).toBeInTheDocument();
    });

    it('stacks four avatars and counts the rest', () => {
        // Members' initials (no photos here); a bill's own initials logo never matches these.
        const avatars = name => within(card(name)).queryAllByText(/^(AO|TO|ZO|EL|ML|RD)$/);
        renderTab({ bills: [
            ...BILLS,
            bill(104, 'Solo', 10, [6]),
            bill(105, 'Five', 10, [1, 2, 3, 4, 5])
        ] });
        expect(avatars('Northline Mobile').map(a => a.textContent)).toEqual(['AO', 'TO', 'ZO', 'EL']);
        expect(card('Northline Mobile')).toHaveTextContent('+2');
        expect(card('Five')).toHaveTextContent('+1');
        expect(avatars('Harbor Storage')).toHaveLength(4);
        expect(card('Harbor Storage')).not.toHaveTextContent('+');
        expect(avatars('Solo')).toHaveLength(1);
        expect(card('Solo')).toHaveTextContent('1 member · $10.00 per person monthly');
        expect(avatars('Meridian Music')).toHaveLength(0);
        expect(card('Meridian Music')).toHaveTextContent('No members assigned yet');
        expect(card('Meridian Music')).not.toHaveTextContent('+');
    });

    it('edits nothing on a click on a bill’s text', async () => {
        renderTab();
        const scope = within(card('Northline Mobile'));
        await user.click(scope.getByRole('heading', { name: 'Northline Mobile' }));
        await user.click(scope.getByText('$180.00'));
        await user.click(scope.getByText(/annualized/));
        await user.click(scope.getByText(/per person/));
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('spinbutton')).toBeNull();
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(service.updateBill).not.toHaveBeenCalled();
    });

    it('says there are no bills, and counts no members when no bill has any', () => {
        renderTab({ bills: [] });
        expect(screen.getByRole('heading', { name: 'No bills yet' })).toBeInTheDocument();
        expect(screen.getByText('Add bills and assign members to split costs.')).toBeInTheDocument();
    });

    it('leaves the member count out when nobody is on a bill', () => {
        renderTab({ bills: [BILLS[2]] });
        expect(screen.getByText('1 bill · $216.00 a year · 2026')).toBeInTheDocument();
    });
});

describe('edit form', () => {
    it('opens from the pencil with the name focused and saves a name alone', async () => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        expect(field('Name')).toHaveFocus();
        expect(amountField()).toHaveValue(180);
        await retype(field('Name'), 'Northline{Enter}');
        expect(service.updateBill).toHaveBeenCalledTimes(1);
        expect(service.updateBill).toHaveBeenCalledWith(MOBILE, { name: 'Northline' });
        expect(events().map(e => e.payload.field)).toEqual(['name']);
        expect(screen.getByText('Bill updated')).toBeInTheDocument();
        expect(pencil('Northline')).toHaveFocus();
    });

    it('saves an amount alone', async () => {
        renderTab();
        await user.click(pencil('Harbor Storage'));
        expect(screen.getByRole('spinbutton', { name: 'Amount per year ($)' })).toHaveValue(1200);
        await retype(amountField(), '1320');
        await user.click(button('Save'));
        expect(service.updateBill).toHaveBeenCalledWith(STORAGE, { amount: 1320 });
        expect(events().map(e => e.payload.field)).toEqual(['amount']);
        expect(card('Harbor Storage')).toHaveTextContent('$1,320.00 / year');
        expect(pencil('Harbor Storage')).toHaveFocus();
    });

    it('saves both fields in one call', async () => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(field('Name'), 'Northline');
        await retype(amountField(), '198');
        await user.click(button('Save'));
        expect(service.updateBill.mock.calls).toEqual([[MOBILE, { name: 'Northline', amount: 198 }]]);
        expect(events().map(e => e.payload.field)).toEqual(['name', 'amount']);
    });

    it('saves nothing when nothing changed, however the amount is written', async () => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(amountField(), '180.00');
        await user.click(button('Save'));
        expect(service.updateBill).not.toHaveBeenCalled();
        expect(screen.queryByText('Bill updated')).toBeNull();
        expect(pencil('Northline Mobile')).toHaveFocus();
    });

    it.each(['0', '-5', ''])('refuses the amount "%s" beside the form and keeps what was typed', async typed => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(field('Name'), 'Northline');
        await retype(amountField(), typed);
        await user.click(button('Save'));
        expect(screen.getByRole('alert')).toHaveTextContent('Amount must be greater than zero.');
        expect(amountField()).toHaveAttribute('aria-invalid', 'true');
        expect(amountField()).toHaveAccessibleDescription('Amount must be greater than zero.');
        expect(field('Name')).toHaveValue('Northline');
        expect(amountField()).toHaveValue(typed === '' ? null : Number(typed));
        expect(stored(MOBILE)).toMatchObject({ name: 'Northline Mobile', amount: 180 });
        expect(events()).toEqual([]);
        expect(screen.queryByText('Bill updated')).toBeNull();
    });

    it('accepts an amount finer than a cent, as the service does', async () => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(amountField(), '12.345');
        await user.click(button('Save'));
        expect(service.updateBill).toHaveBeenCalledWith(MOBILE, { amount: 12.345 });
    });

    it('shows the service’s refusal of a blocked year beside the form', async () => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(field('Name'), 'Northline');
        service.updateBill.mockImplementationOnce(() => { throw new Error('The billing year is loading. Try again in a moment.'); });
        await user.click(button('Save'));
        expect(screen.getByRole('alert')).toHaveTextContent('The billing year is loading.');
        expect(field('Name')).toHaveValue('Northline');
        expect(field('Name')).not.toHaveAttribute('aria-invalid');
        expect(amountField()).not.toHaveAttribute('aria-invalid');
    });

    it.each(['Cancel', 'Escape'])('discards the edit on %s and returns focus to the pencil', async how => {
        renderTab();
        await user.click(pencil('Northline Mobile'));
        await retype(field('Name'), 'Northline');
        if (how === 'Cancel') await user.click(button('Cancel'));
        else fireEvent.keyDown(field('Name'), { key: 'Escape' });
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(service.updateBill).not.toHaveBeenCalled();
        expect(pencil('Northline Mobile')).toHaveFocus();
    });
});

describe('split', () => {
    it('saves each tick at once and keeps focus on the one button', async () => {
        renderTab();
        const edit = button('Edit split of Meridian Music');
        await user.click(edit);
        expect(edit).toHaveFocus();
        expect(edit).toHaveTextContent('Done');
        expect(edit).toHaveAttribute('aria-expanded', 'true');
        const grid = screen.getByRole('group', { name: 'Split Meridian Music with' });
        await user.click(within(grid).getByRole('checkbox', { name: 'Tobi Okafor' }));
        expect(service.toggleBillMember).toHaveBeenLastCalledWith(MUSIC, 2);
        expect(stored(MUSIC).members).toEqual([2]);
        await user.click(within(grid).getByRole('checkbox', { name: 'Ada Okafor' }));
        await user.click(within(grid).getByRole('checkbox', { name: 'Tobi Okafor' }));
        expect(service.toggleBillMember).toHaveBeenCalledTimes(3);
        expect(stored(MUSIC).members).toEqual([1]);
        await user.click(edit);
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(edit).toHaveFocus();
        expect(card('Meridian Music')).toHaveTextContent('1 member · $18.00 per person monthly');
    });

    it('locks an open grid, and keeps Done, when the year closes under it', async () => {
        renderTab();
        await user.click(button('Edit split of Harbor Storage'));
        act(() => service._setState({ activeYear: { id: '2026', label: '2026', status: 'closed' } }));
        screen.getAllByRole('checkbox').forEach(box => expect(box).toBeDisabled());
        await user.click(button('Done editing the split of Harbor Storage'));
        expect(query('Edit split of Harbor Storage')).toBeNull();
    });
});

describe('menu', () => {
    it('lists every action of an open year, removal last after a separator', async () => {
        renderTab({ bills: [{ ...BILLS[0], logo: 'data:image/png;base64,AAAA' }, BILLS[2]] });
        await user.click(trigger('Northline Mobile'));
        expect(items()).toEqual([
            'View history', 'Issue service credit…', 'Convert to annual', 'Edit website', 'Open website',
            'Replace logo', 'Remove logo', 'Remove bill…'
        ]);
        const menu = screen.getByRole('menu');
        expect(within(menu).getByRole('separator').nextElementSibling).toHaveTextContent('Remove bill…');
        await user.keyboard('{Escape}');
        expect(trigger('Northline Mobile')).toHaveFocus();
        await user.click(trigger('Meridian Music'));
        expect(items()).toEqual(['View history', 'Convert to annual', 'Add website', 'Upload logo', 'Remove bill…']);
    });

    it('opens the history and returns focus', async () => {
        renderTab();
        await choose('Northline Mobile', 'View history');
        expect(screen.getByRole('dialog', { name: 'History: Northline Mobile' })).toBeInTheDocument();
        await user.click(button('Close'));
        expect(trigger('Northline Mobile')).toHaveFocus();
    });

    it('records a service credit on the bill and returns focus', async () => {
        renderTab();
        await choose('Harbor Storage', 'Issue service credit…');
        await user.type(screen.getByLabelText('Amount ($)'), '20');
        await user.type(screen.getByLabelText('Reason'), 'Outage');
        fireEvent.change(screen.getByLabelText('Incurred date'), { target: { value: '2026-09-30' } });
        await user.click(button('Save Credit'));
        expect(service.recordServiceCredit).toHaveBeenCalledWith({ billId: STORAGE, amount: 20, reason: 'Outage', incurredDate: '2026-09-30' });
        expect(service.getState().owedAdjustments).toHaveLength(4);
        expect(screen.getByText('Service credit recorded for Harbor Storage.')).toBeInTheDocument();
        expect(trigger('Harbor Storage')).toHaveFocus();
    });

    it.each([
        ['Northline Mobile', MOBILE, 'Convert to annual', 'Convert to annual', { billingFrequency: 'annual', amount: 2160 }],
        ['Harbor Storage', STORAGE, 'Convert to monthly', 'Convert to monthly', { billingFrequency: 'monthly', amount: 100 }]
    ])('converts %s after a confirmation', async (name, id, item, confirm, fields) => {
        renderTab();
        await choose(name, item);
        await user.click(button('Cancel'));
        expect(service.updateBill).not.toHaveBeenCalled();
        expect(trigger(name)).toHaveFocus();
        await choose(name, item);
        await user.click(button(confirm));
        expect(service.updateBill).toHaveBeenCalledWith(id, fields);
        expect(trigger(name)).toHaveFocus();
    });

    it('saves a website from its dialog', async () => {
        renderTab();
        await choose('Meridian Music', 'Add website');
        await user.type(screen.getByLabelText('Website URL'), 'https://meridian.example');
        await user.click(button('Save Website'));
        expect(service.updateBill).toHaveBeenCalledWith(MUSIC, { website: 'https://meridian.example' });
        expect(card('Meridian Music')).toHaveTextContent('meridian.example · Billed monthly');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(trigger('Meridian Music')).toHaveFocus();
    });

    it('keeps the website dialog open with the error and the typed value', async () => {
        renderTab();
        await choose('Meridian Music', 'Add website');
        await user.type(screen.getByLabelText('Website URL'), 'meridian.example');
        await user.click(button('Save Website'));
        expect(screen.getByText('URL must start with http:// or https://')).toBeInTheDocument();
        expect(service.updateBill).not.toHaveBeenCalled();

        await retype(screen.getByLabelText('Website URL'), 'https://meridian.example');
        service.updateBill.mockImplementationOnce(() => { throw new Error('The billing year is loading. Try again in a moment.'); });
        await user.click(button('Save Website'));
        expect(screen.getByRole('dialog')).toHaveTextContent('The billing year is loading.');
        expect(screen.getByLabelText('Website URL')).toHaveValue('https://meridian.example');
        expect(screen.queryByText('Website updated for Meridian Music')).toBeNull();
    });

    it('opens the website in a new tab', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null);
        renderTab();
        await choose('Northline Mobile', 'Open website');
        expect(open).toHaveBeenCalledWith('https://www.northline.example/plans', '_blank', 'noopener,noreferrer');
    });

    it('uploads a logo through the file picker', async () => {
        vi.stubGlobal('Image', class {
            set src(_) { this.width = 400; this.height = 200; this.onload(); }
        });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() });
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,LOGO');
        renderTab();
        const input = screen.getByLabelText('Logo file for Meridian Music');
        const click = vi.spyOn(input, 'click');
        await choose('Meridian Music', 'Upload logo');
        expect(click).toHaveBeenCalled();
        fireEvent.change(input, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
        await waitFor(() => expect(service.updateBill).toHaveBeenCalledWith(MUSIC, { logo: 'data:image/png;base64,LOGO' }));
        expect(await screen.findByText('Logo updated')).toBeInTheDocument();
    });

    it('removes a logo', async () => {
        renderTab({ bills: [{ ...BILLS[0], logo: 'data:image/png;base64,AAAA' }] });
        await choose('Northline Mobile', 'Remove logo');
        expect(service.updateBill).toHaveBeenCalledWith(MOBILE, { logo: '' });
        expect(screen.getByText('Logo removed')).toBeInTheDocument();
        expect(trigger('Northline Mobile')).toHaveFocus();
    });

    it('removes a bill only once confirmed, then focuses the heading', async () => {
        renderTab();
        await choose('Meridian Music', 'Remove bill…');
        expect(screen.getByRole('dialog', { name: 'Remove bill' })).toHaveTextContent('Remove Meridian Music?');
        await user.click(button('Cancel'));
        expect(service.removeBill).not.toHaveBeenCalled();
        expect(trigger('Meridian Music')).toHaveFocus();

        await choose('Meridian Music', 'Remove bill…');
        await user.click(button('Remove'));
        expect(service.removeBill).toHaveBeenCalledWith(MUSIC);
        expect(screen.queryByRole('region', { name: 'Meridian Music' })).toBeNull();
        expect(screen.getByRole('heading', { name: 'Bills' })).toHaveFocus();
    });
});

describe('add a bill', () => {
    const open = () => user.click(button('Add bill'));
    const submit = () => user.click(within(screen.getByRole('form', { name: 'Add bill' })).getByRole('button', { name: 'Add bill' }));

    it('adds an annual bill and returns focus to Add bill', async () => {
        renderTab({ bills: [] });
        await open();
        const name = screen.getByRole('textbox', { name: 'Bill name (required)' });
        expect(name).toHaveFocus();
        await user.type(name, 'Pinecone Vault');
        await user.type(screen.getByRole('spinbutton', { name: 'Amount (required)' }), '60');
        await user.click(button('Annual'));
        expect(button('Annual')).toHaveAttribute('aria-pressed', 'true');
        await user.type(field('Website (optional)'), 'https://vault.example');
        await submit();
        expect(service.addBill).toHaveBeenCalledWith({ name: 'Pinecone Vault', amount: 60, billingFrequency: 'annual', website: 'https://vault.example' });
        expect(screen.getByText('Bill added: Pinecone Vault ($60.00 / year)')).toBeInTheDocument();
        expect(screen.queryByRole('form')).toBeNull();
        expect(button('Add bill')).toHaveFocus();
    });

    it.each([
        ['', '5', '', 'Bill name (required)', 'Bill name is required.'],
        ['Vault', '', '', 'Amount (required)', 'Amount must be greater than zero.'],
        ['Vault', '5', 'vault.example', 'Website (optional)', 'Website URL must start with http:// or https://.']
    ])('ties the refusal to its field and keeps the input (%s, %s, %s)', async (name, amount, website, invalid, message) => {
        renderTab();
        await open();
        if (name) await user.type(screen.getByLabelText('Bill name (required)'), name);
        if (amount) await user.type(screen.getByLabelText('Amount (required)'), amount);
        if (website) await user.type(screen.getByLabelText('Website (optional)'), website);
        await submit();
        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(screen.getByLabelText(invalid)).toHaveAccessibleDescription(message);
        expect(screen.getByLabelText('Bill name (required)')).toHaveValue(name);
        expect(screen.getByLabelText('Website (optional)')).toHaveValue(website);
        expect(service.getState().bills).toHaveLength(3);
    });

    it('marks no field when the year refuses the bill', async () => {
        renderTab();
        await open();
        await user.type(screen.getByLabelText('Bill name (required)'), 'Vault');
        await user.type(screen.getByLabelText('Amount (required)'), '5');
        service.addBill.mockImplementationOnce(() => { throw new Error('The billing year is loading. Try again in a moment.'); });
        await submit();
        expect(screen.getByRole('alert')).toHaveTextContent('The billing year is loading.');
        expect(screen.getByRole('form').querySelector('[aria-invalid]')).toBeNull();
        expect(screen.getByLabelText('Bill name (required)')).toHaveValue('Vault');
    });

    it('returns focus to Add bill on Cancel', async () => {
        renderTab();
        await open();
        await user.click(button('− Cancel'));
        expect(screen.queryByRole('form')).toBeNull();
        expect(button('Add bill')).toHaveFocus();
    });
});

describe.each(['closed', 'archived'])('a %s year', status => {
    it('offers history and the website link, and no way to change a bill', async () => {
        renderTab({ status, bills: [{ ...BILLS[0], logo: 'data:image/png;base64,AAAA' }, BILLS[2]] });
        expect(query('Add bill')).toBeNull();
        expect(screen.queryAllByRole('button', { name: /^Edit/ })).toEqual([]);
        await user.click(trigger('Northline Mobile'));
        expect(items()).toEqual(['View history', 'Open website']);
        expect(screen.queryByRole('separator')).toBeNull();
        await user.click(screen.getByRole('menuitem', { name: 'View history' }));
        expect(screen.getByRole('dialog', { name: 'History: Northline Mobile' })).toBeInTheDocument();
        await user.click(button('Close'));
        await user.click(trigger('Meridian Music'));
        expect(items()).toEqual(['View history']);
    });
});

it('drops an open edit form when the year closes under it', async () => {
    renderTab();
    await user.click(pencil('Northline Mobile'));
    act(() => service._setState({ activeYear: { id: '2026', label: '2026', status: 'closed' } }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(card('Northline Mobile')).toHaveTextContent('$180.00 / month');
});
