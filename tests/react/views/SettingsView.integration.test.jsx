import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Settings (#536, RD-11, RD-12) over the real useBillingData hook and
// BillingYearService: the two year cards by lifecycle status, and the
// payment-method rows and dialog. The same manager is checked inside
// Invoicing's dialog. Firestore is mocked; the year writes are stubbed.

const fs = vi.hoisted(() => ({
    getDocs: vi.fn(() => Promise.resolve({ docs: [{ id: 'hash', data: () => ({}) }] })),
    updateDoc: vi.fn(() => Promise.resolve()),
    setDoc: vi.fn(() => Promise.resolve()),
    deleteDoc: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {}, auth: {} }));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: vi.fn((_auth, cb) => { cb({ uid: 'owner-uid', email: 'owner@example.com' }); return () => {}; }),
    signOut: vi.fn()
}));
vi.mock('firebase/firestore', () => ({
    doc: vi.fn((_db, col, id) => ({ path: col + '/' + id })),
    collection: vi.fn(), query: vi.fn(), where: vi.fn(),
    getDoc: vi.fn(() => Promise.resolve({ exists: () => false, data: () => ({}) })),
    getDocs: (...a) => fs.getDocs(...a),
    setDoc: (...a) => fs.setDoc(...a),
    updateDoc: (...a) => fs.updateDoc(...a),
    deleteDoc: (...a) => fs.deleteDoc(...a),
    serverTimestamp: vi.fn(() => 'SERVER_TS')
}));
vi.mock('firebase/storage', () => ({ ref: vi.fn(), deleteObject: vi.fn() }));
vi.mock('@/lib/mail.js', () => ({ queueEmail: vi.fn() }));

// The hook's own instance. Injected state puts it in the mode that never loads or writes.
import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import { BillingYearService } from '@/lib/BillingYearService.js';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import SettingsView from '@/app/views/Settings/SettingsView.jsx';
import InvoicingTab from '@/app/views/Manage/InvoicingTab.jsx';

const QR = 'data:image/png;base64,AAAA';
const METHODS = [
    { id: 'v', type: 'venmo', label: 'Venmo', enabled: true, preferred: true, handle: '@owner', qrCode: QR, hasQrCode: true },
    { id: 'z', type: 'zelle', label: 'Zelle', enabled: true, preferred: false, email: 'pay@example.com' },
    { id: 'c', type: 'cashapp', label: 'Cash App', enabled: false, preferred: false, handle: '$owner' }
];

function seed({ status = 'open', methods = METHODS, years, billingEvents = [] } = {}) {
    // The hook's service is shared by every test: start each from a fresh one's fields.
    Object.assign(service, new BillingYearService());
    const activeYear = { id: '2026', label: '2026', status };
    service._injectTestState({
        activeYear,
        billingYears: years || [activeYear],
        billingEvents,
        bills: [], payments: [], creditAdjustments: [], owedAdjustments: [],
        settings: { paymentMethods: methods, emailMessage: 'Hi %first_name%\n%payment_methods%' },
        familyMembers: [{ id: 1, name: 'Ada Example', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }]
    });
    vi.spyOn(service, 'updateSettings');
    vi.spyOn(service, 'setYearStatus').mockResolvedValue();
    vi.spyOn(service, 'switchYear').mockResolvedValue();
}

const renderApp = ui => render(
    <AuthProvider><MemoryRouter><ToastProvider>{ui}</ToastProvider></MemoryRouter></AuthProvider>
);
const button = name => screen.getByRole('button', { name });
const card = name => screen.getByRole('region', { name });
const row = name => screen.getByText(name, { selector: 'strong' }).closest('li');
const savedMethods = () => service.updateSettings.mock.calls.at(-1)[0].paymentMethods;

beforeEach(() => { Object.values(fs).forEach(fn => fn.mockClear()); });
afterEach(() => { vi.restoreAllMocks(); });

describe('Settings year cards by status', () => {
    it.each([
        ['open', false, false, true, 'Available when the active year is settling or closed. 2026 is open—nothing to correct.'],
        ['settling', true, false, true, '2026 is settling, so it can go back to open. Reopening to settling applies to a closed year.'],
        ['closed', false, true, true, '2026 is closed, so it can be reopened to settling.'],
        ['archived', false, false, false, 'Available when the active year is settling or closed. 2026 is archived and cannot be reopened here.']
    ])('%s year', (status, back, reopen, review, note) => {
        seed({ status });
        renderApp(<SettingsView />);

        const correction = within(card('Correct a closed year'));
        const backButton = correction.getByRole('button', { name: 'Back to Open' });
        const reopenButton = correction.getByRole('button', { name: 'Reopen to Settling' });
        expect(backButton.disabled).toBe(!back);
        expect(reopenButton.disabled).toBe(!reopen);
        expect(backButton).toHaveAccessibleDescription(note);
        expect(reopenButton).toHaveAccessibleDescription(note);

        const billing = within(card('Billing year'));
        expect(billing.getByLabelText('Active year')).toHaveValue('2026');
        expect(billing.queryByRole('button', { name: 'Back to Open' })).not.toBeInTheDocument();
        expect(billing.queryByRole('button', { name: 'Review & start 2027' }) !== null).toBe(review);
    });

    it('says reopening leaves an existing next year alone, and keeps the review disabled', () => {
        seed({ status: 'closed', years: [{ id: '2027', label: '2027', status: 'open' }, { id: '2026', label: '2026', status: 'closed' }] });
        renderApp(<SettingsView />);
        expect(button('Reopen to Settling')).toHaveAccessibleDescription('2026 is closed; reopening it does not change 2027.');
        expect(button('Review & start 2027')).toBeDisabled();
        expect(screen.getByText('2027 already exists.')).toBeInTheDocument();
    });

    it.each([
        ['settling', 'Back to Open', 'open', /Move 2026 back to Open\?\s+This allows further edits to members, bills, and payments\./],
        ['closed', 'Reopen to Settling', 'settling', /Reopen 2026 to Settling\?\s+This allows recording more payments\./]
    ])('confirms before leaving %s, and Cancel changes nothing', async (status, name, target, text) => {
        const user = userEvent.setup();
        seed({ status });
        renderApp(<SettingsView />);

        await user.click(button(name));
        const dialog = screen.getByRole('dialog', { name: 'Confirm Action' });
        expect(dialog).toHaveTextContent(text);
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(service.setYearStatus).not.toHaveBeenCalled();
        expect(button(name)).toHaveFocus();

        await user.click(button(name));
        await user.click(screen.getByRole('button', { name: 'Confirm' }));
        expect(service.setYearStatus).toHaveBeenCalledTimes(1);
        expect(service.setYearStatus).toHaveBeenCalledWith(target);
    });

    it('stays busy while the change is saving, then reports a failure', async () => {
        const user = userEvent.setup();
        let fail;
        seed({ status: 'settling' });
        service.setYearStatus.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
        renderApp(<SettingsView />);

        await user.click(button('Back to Open'));
        await user.click(button('Confirm'));
        expect(button('Back to Open')).toBeDisabled();
        expect(button('Review & start 2027')).toBeDisabled();
        expect(screen.getByLabelText('Active year')).toBeDisabled();

        await act(async () => fail(new Error('no network')));
        expect(await screen.findByText('Error: no network')).toBeInTheDocument();
        expect(button('Back to Open')).toBeEnabled();
    });

    it('switches the active year', async () => {
        const user = userEvent.setup();
        seed({ years: [{ id: '2026', label: '2026', status: 'open' }, { id: '2025', label: '2025', status: 'archived' }] });
        renderApp(<SettingsView />);
        await user.selectOptions(screen.getByLabelText('Active year'), '2025');
        expect(service.switchYear).toHaveBeenCalledWith('2025');
    });
});

describe('Settings payment-method rows', () => {
    it('reads every state in words', () => {
        seed();
        renderApp(<SettingsView />);

        expect(row('Venmo')).toHaveTextContent('Preferred');
        expect(row('Venmo')).toHaveTextContent('QR code');
        expect(row('Venmo')).toHaveTextContent('Shown');
        expect(within(row('Venmo')).queryByRole('button', { name: /Set preferred/ })).not.toBeInTheDocument();
        expect(within(row('Zelle')).getByRole('button', { name: 'Set preferred: Zelle' })).toHaveTextContent('Set preferred');
        expect(row('Zelle')).not.toHaveTextContent('QR code');
        expect(row('Cash App')).toHaveTextContent('Hidden');
        expect(screen.queryByText(/[★☆]/)).not.toBeInTheDocument();
    });

    it('names a stored-flag-only QR code and a preferred method that is hidden', () => {
        seed({ methods: [{ id: 'z', type: 'zelle', label: 'Zelle', enabled: false, preferred: true, hasQrCode: true }] });
        renderApp(<SettingsView />);
        expect(row('Zelle')).toHaveTextContent('Preferred');
        expect(row('Zelle')).toHaveTextContent('QR code');
        expect(row('Zelle')).toHaveTextContent('Hidden');
    });

    it.each(['closed', 'archived'])('keeps the states readable and offers no change on a %s year', status => {
        seed({ status });
        renderApp(<SettingsView />);
        expect(row('Venmo')).toHaveTextContent(/Preferred.*QR code.*Shown/);
        expect(row('Cash App')).toHaveTextContent('Hidden');
        expect(screen.queryByRole('switch')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Set preferred|Actions for|Add Payment Method/ })).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Payment method type')).not.toBeInTheDocument();
    });

    it('covers no methods and every type configured', () => {
        seed({ methods: [] });
        const first = renderApp(<SettingsView />);
        expect(screen.getByText('No payment methods configured yet.')).toBeInTheDocument();
        expect(screen.getByText(/are also available\./)).toBeInTheDocument();
        first.unmount();

        const types = ['venmo', 'zelle', 'cashapp', 'paypal', 'apple_cash', 'check', 'other'];
        seed({ methods: types.map(type => ({ id: type, type, label: type, enabled: true })) });
        renderApp(<SettingsView />);
        expect(screen.getByText('All payment methods configured.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Add Payment Method' })).not.toBeInTheDocument();
    });

    it.each([
        ['show or hide', async user => user.click(screen.getByRole('switch', { name: 'Cash App' })),
            [METHODS[0], METHODS[1], { ...METHODS[2], enabled: true }]],
        ['set preferred', async user => user.click(button('Set preferred: Zelle')),
            METHODS.map(m => ({ ...m, preferred: m.id === 'z' }))],
        ['remove', async user => {
            await user.click(button('Actions for Zelle'));
            await user.click(screen.getByRole('menuitem', { name: 'Remove' }));
            await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
        }, [METHODS[0], METHODS[2]]],
        ['edit', async user => {
            await user.click(button('Actions for Zelle'));
            await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
            await user.clear(screen.getByLabelText('Display label'));
            await user.type(screen.getByLabelText('Display label'), ' Bank ');
            await user.click(button('Save'));
        }, [METHODS[0], { ...METHODS[1], label: 'Bank', phone: '', url: '' }, METHODS[2]]]
    ])('%s saves once and syncs the same list', async (_name, act, expected) => {
        const user = userEvent.setup();
        seed();
        renderApp(<SettingsView />);
        await act(user);

        expect(service.updateSettings).toHaveBeenCalledTimes(1);
        expect(service.getState().settings.paymentMethods).toEqual(expected);
        expect(savedMethods()).toEqual(expected);
        expect(await screen.findByText('Payment methods updated')).toBeInTheDocument();
        await waitFor(() => expect(fs.updateDoc).toHaveBeenCalledTimes(1));
        expect(fs.updateDoc.mock.calls[0][1].paymentMethods.map(m => m.id))
            .toEqual(expected.filter(m => m.enabled).map(m => m.id));
        const withQr = expected.filter(m => m.qrCode).map(m => 'publicQrCodes/owner-uid_' + m.id);
        expect(fs.setDoc.mock.calls.map(c => c[0].path)).toEqual(withQr);
    });

    it('adds a method of the chosen type', async () => {
        const user = userEvent.setup();
        seed();
        renderApp(<SettingsView />);
        await user.selectOptions(screen.getByLabelText('Payment method type'), 'paypal');
        await user.click(button('Add Payment Method'));
        expect(savedMethods().at(-1)).toEqual({
            id: expect.stringMatching(/^pm_/), type: 'paypal', label: 'PayPal', enabled: true, preferred: false,
            email: '', phone: '', handle: '', url: '', instructions: '', name: '', address: ''
        });
        expect(row('PayPal')).toHaveTextContent('Shown');
    });

    it('uploads, replaces and removes a QR image', async () => {
        const user = userEvent.setup();
        seed();
        renderApp(<SettingsView />);
        const open = async name => {
            await user.click(button('Actions for ' + name));
            await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
        };
        const upload = async bytes => {
            await user.upload(screen.getByLabelText('QR code (optional)'), new File([bytes], 'qr.png', { type: 'image/png' }));
            await waitFor(() => expect(screen.getByRole('img', { name: 'QR code preview' }).getAttribute('src')).toContain(btoa(bytes)));
        };

        await open('Zelle');
        await upload('one');
        await user.click(button('Save'));
        expect(savedMethods()[1]).toMatchObject({ hasQrCode: true, qrCode: 'data:image/png;base64,' + btoa('one') });

        await open('Zelle');
        expect(button('Replace')).toBeInTheDocument();
        await upload('two');
        await user.click(button('Save'));
        expect(savedMethods()[1].qrCode).toBe('data:image/png;base64,' + btoa('two'));

        await open('Zelle');
        await user.click(button('Remove'));
        await user.click(button('Save'));
        expect(savedMethods()[1]).toMatchObject({ hasQrCode: false, qrCode: '' });
        await waitFor(() => expect(fs.deleteDoc).toHaveBeenCalledWith({ path: 'publicQrCodes/owner-uid_z' }));
    });

    it.each([
        ['check', 'Mailing Address', '   ', 'Mailing address is required for check payments'],
        ['zelle', 'Phone', '555', 'Phone must be in E.164 format (e.g., +14155551212)'],
        ['venmo', 'URL / Link', 'ftp://example.com', 'URL must start with http:// or https://']
    ])('ties the %s error to its field and focuses it', async (type, label, value, message) => {
        const user = userEvent.setup();
        seed({ methods: [{ id: 'm', type, label: 'Method', enabled: true }] });
        renderApp(<SettingsView />);
        await user.click(button('Actions for Method'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
        const field = screen.getByLabelText(label);
        await user.type(field, value);
        await user.click(button('Save'));

        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(field).toHaveFocus();
        expect(field).toHaveAttribute('aria-invalid', 'true');
        expect(field).toHaveAccessibleDescription(message);
        const others = within(screen.getByRole('dialog')).getAllByRole('textbox').filter(el => el !== field);
        others.forEach(el => expect(el).not.toHaveAttribute('aria-invalid'));
        expect(service.updateSettings).not.toHaveBeenCalled();

        await user.type(field, 'x');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(field).not.toHaveAttribute('aria-invalid');
    });

    it('still reports a stored value that the type has no field for', async () => {
        const user = userEvent.setup();
        seed({ methods: [{ id: 'm', type: 'venmo', label: 'Method', enabled: true, phone: '555' }] });
        renderApp(<SettingsView />);
        await user.click(button('Actions for Method'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
        await user.click(button('Save'));
        expect(screen.getByRole('alert')).toHaveTextContent('Phone must be in E.164 format');
        expect(service.updateSettings).not.toHaveBeenCalled();
    });

    it('keeps focus on the row after Set preferred, and in the dialog after removing a QR image', async () => {
        const user = userEvent.setup();
        seed();
        renderApp(<SettingsView />);
        await user.click(button('Set preferred: Zelle'));
        expect(screen.getByRole('switch', { name: 'Zelle' })).toHaveFocus();

        await user.click(button('Actions for Venmo'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
        await user.click(button('Remove'));
        expect(button('Upload QR Code')).toHaveFocus();
    });

    it('returns focus to the row menu when the dialog is cancelled', async () => {
        const user = userEvent.setup();
        seed();
        renderApp(<SettingsView />);
        await user.click(button('Actions for Zelle'));
        await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
        await user.click(button('Cancel'));
        expect(button('Actions for Zelle')).toHaveFocus();
    });
});

describe('the manager inside Invoicing’s Configure dialog', () => {
    it('has one Payment Methods title and the same rows', async () => {
        const user = userEvent.setup();
        seed();
        renderApp(<InvoicingTab />);
        await user.click(await screen.findByRole('button', { name: 'Configure' }));
        const dialog = screen.getByRole('dialog', { name: 'Payment Methods' });

        expect(within(dialog).getAllByRole('heading').map(h => h.textContent)).toEqual(['Payment Methods']);
        expect(within(dialog).getByRole('switch', { name: 'Venmo' })).toBeChecked();
        await user.click(within(dialog).getByRole('button', { name: 'Set preferred: Zelle' }));
        expect(savedMethods().find(m => m.id === 'z').preferred).toBe(true);
        await waitFor(() => expect(fs.updateDoc).toHaveBeenCalledTimes(1));
    });
});
