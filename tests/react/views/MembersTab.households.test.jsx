/**
 * The Members tab over the real useBillingData and BillingYearService (#531): what each household
 * action leaves in the service's state, and what the screen says when a save fails.
 * Only the year write and the share rebuild are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {}, auth: {} }));
vi.mock('firebase/firestore', () => ({}));
vi.mock('firebase/storage', () => ({}));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: (_auth, cb) => { cb({ uid: 'test-uid', email: 'test@test.com' }); return () => {}; },
    signOut: vi.fn()
}));

// The hook's own instance. Injected state puts it in the mode that never loads or writes.
import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import { BillingYearService } from '@/lib/BillingYearService.js';
import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import MembersTab from '@/app/views/Manage/MembersTab.jsx';

const ADA = 1, TOBI = 2, ZARA = 3, ERIK = 4, MAJA = 5, ROSA = 6, SAM = 7;
const m = (id, name, linkedMembers = [], extra = {}) => ({
    id, name, email: '', phone: '', avatar: '', paymentReceived: 0, linkedMembers, ...extra
});
const MEMBERS = [
    m(ADA, 'Ada Okafor', [TOBI, ZARA], { email: 'ada@example.com' }), m(TOBI, 'Tobi Okafor'), m(ZARA, 'Zara Okafor'),
    m(ERIK, 'Erik Lindqvist', [MAJA], { householdName: 'Lake House' }), m(MAJA, 'Maja Lindqvist'),
    m(ROSA, 'Rosa Delgado'), m(SAM, 'Sam Whitfield')
];

function renderTab({ status = 'open', ...state } = {}) {
    // The hook's service is shared by every test: start each from a fresh one's fields,
    // so a save left pending by a failed test can't hold up the next.
    Object.assign(service, new BillingYearService());
    service._injectTestState({
        familyMembers: MEMBERS, bills: [], payments: [], billingEvents: [], settings: {},
        creditAdjustments: [], owedAdjustments: [],
        activeYear: { id: '2026', label: '2026', status }, ...state
    });
    vi.spyOn(service, 'saveHousehold');
    vi.spyOn(service, 'updateMember');
    vi.spyOn(service, 'removeMember');
    return render(<AuthProvider><ToastProvider><MembersTab /></ToastProvider></AuthProvider>);
}

/** Make the nth household write (1-based) fail. */
function failWrite(nth, message = 'network down') {
    let n = 0;
    vi.spyOn(service, '_saveConfirmed').mockImplementation(async () => { if (++n === nth) throw new Error(message); });
}

const stored = id => service.getState().familyMembers.find(x => x.id === id);
const card = name => screen.getByRole('region', { name });
const button = name => screen.getByRole('button', { name });
const names = region => within(region).getAllByRole('listitem').map(li => li.querySelector('strong').textContent);

async function choose(user, member, item) {
    await user.click(button('Actions for ' + member));
    await user.click(screen.getByRole('menuitem', { name: item }));
}
const editHousehold = (user, title) => user.click(button('Edit household: ' + title));
const save = user => user.click(button('Save household'));

let user;
beforeEach(() => { user = userEvent.setup(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('grouping', () => {
    it('shows one card per household and per individual, every member once', () => {
        renderTab();
        expect(screen.getByText('7 members in 4 households · 2026')).toBeInTheDocument();
        expect(screen.getAllByRole('region').map(r => r.getAttribute('aria-labelledby') && within(r).getByRole('heading').textContent))
            .toEqual(['Okafor household', 'Lake House household', 'Rosa Delgado', 'Sam Whitfield']);
        expect(names(card('Okafor household'))).toEqual(['Ada Okafor', 'Tobi Okafor', 'Zara Okafor']);
        expect(names(card('Lake House household'))).toEqual(['Erik Lindqvist', 'Maja Lindqvist']);
        expect(within(card('Rosa Delgado')).getByText('Individual · settles alone')).toBeInTheDocument();
    });

    it('keeps member-list order when the contact is not the first member', () => {
        renderTab({ familyMembers: [m(1, 'Ann Lee'), m(2, 'Bo Lee', [1])] });
        expect(names(card('Lee household'))).toEqual(['Ann Lee', 'Bo Lee']);
        expect(within(within(card('Lee household')).getAllByRole('listitem')[1]).getByText('Contact')).toBeInTheDocument();
    });

    it('uses no hierarchy wording', () => {
        const { container } = renderTab();
        expect(container.textContent).not.toMatch(/primary|linked|parent|child|family member/i);
    });
});

describe('member menu', () => {
    it('lists the same actions for every household member, removal last', async () => {
        renderTab();
        for (const who of ['Ada Okafor', 'Maja Lindqvist']) {
            await user.click(button('Actions for ' + who));
            expect(screen.getAllByRole('menuitem').map(i => i.textContent))
                .toEqual(['Edit details', 'Move to another household…', 'Remove member…']);
            await user.keyboard('{Escape}');
            expect(button('Actions for ' + who)).toHaveFocus();
        }
    });

    it('offers Add to a household to an individual', async () => {
        renderTab();
        await user.click(button('Actions for Sam Whitfield'));
        expect(screen.getAllByRole('menuitem').map(i => i.textContent))
            .toEqual(['Edit details', 'Add to a household…', 'Remove member…']);
        await user.click(screen.getByRole('menuitem', { name: 'Add to a household…' }));
        expect(screen.getByRole('dialog', { name: 'Add Sam Whitfield to a household' })).toBeInTheDocument();
    });

    it('works from the keyboard', async () => {
        renderTab();
        button('Actions for Tobi Okafor').focus();
        await user.keyboard('{Enter}');
        expect(screen.getByRole('menuitem', { name: 'Edit details' })).toHaveFocus();
        await user.keyboard('{ArrowDown}{Enter}');
        expect(screen.getByRole('dialog', { name: 'Move Tobi Okafor to another household' })).toBeInTheDocument();
        await user.keyboard('{Escape}');
        expect(button('Actions for Tobi Okafor')).toHaveFocus();
    });
});

describe('inline edit', () => {
    it('opens from a named button, saves only what changed, and returns focus', async () => {
        renderTab();
        await user.click(button('Edit details for Ada Okafor'));
        expect(screen.getByLabelText('Name')).toHaveFocus();
        await user.clear(screen.getByLabelText('Email'));
        await user.type(screen.getByLabelText('Email'), 'new@example.com{Enter}');
        expect(service.updateMember).toHaveBeenCalledWith(ADA, { email: 'new@example.com' });
        expect(stored(ADA).linkedMembers).toEqual([TOBI, ZARA]);
        expect(screen.getByText('new@example.com')).toBeInTheDocument();
        expect(button('Edit details for Ada Okafor')).toHaveFocus();
    });

    it('opens from Edit details in the menu, and Escape cancels', async () => {
        renderTab();
        await choose(user, 'Ada Okafor', 'Edit details');
        await user.type(screen.getByLabelText('Name'), 'x');
        await user.keyboard('{Escape}');
        expect(service.updateMember).not.toHaveBeenCalled();
        expect(screen.getByText('Ada Okafor')).toBeInTheDocument();
        expect(button('Edit details for Ada Okafor')).toHaveFocus();
    });

    it('keeps the form open with the service error on the field', async () => {
        renderTab();
        await user.click(button('Edit details for Sam Whitfield'));
        await user.type(screen.getByLabelText('Phone'), '555{Enter}');
        expect(screen.getByRole('alert')).toHaveTextContent('Invalid phone number');
        expect(screen.getByLabelText('Phone')).toBeInvalid();
        expect(screen.getByLabelText('Name')).toBeValid();
        expect(screen.getByLabelText('Phone')).toHaveValue('555');
    });

    it('does not start when the text is clicked', async () => {
        renderTab();
        await user.click(screen.getByText('ada@example.com'));
        expect(screen.queryByRole('textbox')).toBeNull();
    });
});

describe('composer', () => {
    it('shows a duplicate name inline and keeps what was typed', async () => {
        renderTab();
        await user.click(button('Add member'));
        await user.type(screen.getByLabelText('Name (required)'), 'Ada Okafor');
        await user.click(button('Add member'));
        expect(screen.getByRole('alert')).toHaveTextContent('A member named "Ada Okafor" already exists.');
        expect(screen.getByLabelText('Name (required)')).toBeInvalid();
        expect(screen.getByLabelText('Name (required)')).toHaveValue('Ada Okafor');
        expect(service.getState().familyMembers).toHaveLength(7);
    });

    it('returns focus to Add member after adding', async () => {
        renderTab();
        await user.click(button('Add member'));
        await user.type(screen.getByLabelText('Name (required)'), 'Priya Natarajan{Enter}');
        expect(card('Priya Natarajan')).toBeInTheDocument();
        expect(button('Add member')).toHaveFocus();
    });
});

describe('Edit household dialog', () => {
    it('locks the contact until another is chosen', async () => {
        renderTab();
        await editHousehold(user, 'Okafor household');
        const ada = screen.getByRole('checkbox', { name: 'Ada Okafor' });
        expect(ada).toBeChecked();
        expect(ada).toBeDisabled();
        expect(ada).toHaveAccessibleDescription(/To remove the contact, pick another contact first/);
        await user.click(screen.getByRole('radio', { name: 'Contact: Tobi Okafor' }));
        expect(ada).toBeEnabled();
        expect(screen.getByRole('checkbox', { name: 'Tobi Okafor' })).toBeDisabled();
        await user.click(ada);
        expect(screen.getByRole('radio', { name: 'Contact: Ada Okafor' })).toBeDisabled();
        await save(user);
        await waitFor(() => expect(screen.getByText('Tobi Okafor is now the household contact')).toBeInTheDocument());
        expect(stored(TOBI).linkedMembers).toEqual([ZARA]);
        expect(stored(ADA).linkedMembers).toEqual([]);
        expect(names(card('Ada Okafor'))).toEqual(['Ada Okafor']);
        // The button that opened the dialog is gone; focus stays with the household.
        expect(button('Edit details for Tobi Okafor')).toHaveFocus();
    });

    it('adds and removes members in one save', async () => {
        renderTab();
        await editHousehold(user, 'Okafor household');
        await user.click(screen.getByRole('checkbox', { name: 'Zara Okafor' }));
        await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
        await save(user);
        expect(service.saveHousehold).toHaveBeenCalledExactlyOnceWith({ contactId: ADA, memberIds: [ADA, TOBI, SAM] });
        await waitFor(() => expect(names(card('Okafor household'))).toEqual(['Ada Okafor', 'Tobi Okafor', 'Sam Whitfield']));
        expect(card('Zara Okafor')).toBeInTheDocument();
        expect(screen.getByText('Household updated')).toBeInTheDocument();
        expect(button('Edit household: Okafor household')).toHaveFocus();
    });

    it('renames without storing the word household, and a blank name clears it', async () => {
        renderTab();
        await editHousehold(user, 'Lake House household');
        const field = screen.getByLabelText('Household name');
        expect(field).toHaveValue('Lake House');
        await user.clear(field);
        expect(field).toHaveAccessibleDescription('Optional. Shown as “Lindqvist household”.');
        await user.type(field, 'Island household');
        expect(field).toHaveAccessibleDescription('Optional. Shown as “Island household”.');
        await save(user);
        await waitFor(() => expect(card('Island household')).toBeInTheDocument());
        expect(stored(ERIK).householdName).toBe('Island');

        await editHousehold(user, 'Island household');
        await user.clear(screen.getByLabelText('Household name'));
        await save(user);
        await waitFor(() => expect(card('Lindqvist household')).toBeInTheDocument());
        expect(stored(ERIK)).not.toHaveProperty('householdName');
    });

    it('does not store the default name when it was not edited', async () => {
        renderTab();
        await editHousehold(user, 'Okafor household');
        expect(screen.getByLabelText('Household name')).toHaveValue('Okafor');
        await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
        await save(user);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(stored(ADA)).not.toHaveProperty('householdName');
    });

    it('writes nothing when nothing changed', async () => {
        renderTab();
        await editHousehold(user, 'Okafor household');
        await save(user);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(service.saveHousehold).not.toHaveBeenCalled();
    });

    it('dissolves a household, says so first, and both read as individuals after', async () => {
        renderTab();
        await editHousehold(user, 'Lake House household');
        await user.click(screen.getByRole('checkbox', { name: 'Maja Lindqvist' }));
        expect(screen.getByText(/Saving ends this household/)).toBeInTheDocument();
        await save(user);
        await waitFor(() => expect(card('Erik Lindqvist')).toBeInTheDocument());
        expect(within(card('Erik Lindqvist')).queryByText('Contact')).toBeNull();
        expect(within(card('Maja Lindqvist')).getByText('Individual · settles alone')).toBeInTheDocument();
        expect(screen.queryByText(/Lake House/)).toBeNull();
        expect(stored(ERIK)).not.toHaveProperty('householdName');
    });

    it('creates a household from individuals with the chosen contact and name', async () => {
        renderTab({ familyMembers: [m(ROSA, 'Rosa Delgado'), m(SAM, 'Sam Whitfield')] });
        await user.click(button('Add to a household: Rosa Delgado'));
        expect(screen.getByRole('dialog', { name: 'New household' })).toBeInTheDocument();
        await save(user);
        expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one more member.');
        await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
        await user.click(screen.getByRole('radio', { name: 'Contact: Sam Whitfield' }));
        await user.clear(screen.getByLabelText('Household name'));
        await user.type(screen.getByLabelText('Household name'), 'Elm Street');
        await save(user);
        await waitFor(() => expect(names(card('Elm Street household'))).toEqual(['Rosa Delgado', 'Sam Whitfield']));
        expect(stored(SAM)).toMatchObject({ linkedMembers: [ROSA], householdName: 'Elm Street' });
    });

    it('keeps the dialog and its entries when the save fails, and can be retried', async () => {
        renderTab();
        failWrite(1);
        await editHousehold(user, 'Okafor household');
        await user.click(screen.getByRole('checkbox', { name: 'Zara Okafor' }));
        await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
        await save(user);
        expect(await screen.findByRole('alert')).toHaveTextContent('The household change could not be saved: network down');
        expect(screen.getByRole('checkbox', { name: 'Zara Okafor' })).not.toBeChecked();
        expect(screen.getByRole('checkbox', { name: /Sam Whitfield/ })).toBeChecked();
        expect(stored(ADA).linkedMembers).toEqual([TOBI, ZARA]);
        await save(user);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(stored(ADA).linkedMembers).toEqual([TOBI, SAM]);
    });

    it('shows the service error for a name that is too long', async () => {
        renderTab();
        await editHousehold(user, 'Okafor household');
        await user.clear(screen.getByLabelText('Household name'));
        await user.type(screen.getByLabelText('Household name'), 'x'.repeat(61));
        await save(user);
        expect(await screen.findByRole('alert')).toHaveTextContent('Household name must be 60 characters or fewer.');
    });

    it('ignores a second submit and cannot be dismissed while a save is pending', async () => {
        renderTab();
        let finish;
        vi.spyOn(service, '_saveConfirmed').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        await editHousehold(user, 'Okafor household');
        await user.click(screen.getByRole('checkbox', { name: 'Zara Okafor' }));
        await user.dblClick(button('Save household'));
        await user.click(button('Saving…'));
        await user.keyboard('{Escape}');
        expect(service.saveHousehold).toHaveBeenCalledOnce();
        // The list stays as it was entered although the service has applied the edit.
        expect(screen.getByRole('checkbox', { name: 'Zara Okafor' })).not.toBeChecked();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        await act(async () => finish());
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('takes no further changes while a save is pending, and takes them again if it fails', async () => {
        renderTab();
        let fail;
        vi.spyOn(service, '_saveConfirmed').mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
        await editHousehold(user, 'Okafor household');
        const name = screen.getByRole('textbox', { name: 'Household name' });
        await user.type(name, 's');
        await save(user);
        const change = async () => {
            await user.type(name, '!');
            await user.click(screen.getByRole('checkbox', { name: 'Zara Okafor' }));
            await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
            await user.click(screen.getByRole('radio', { name: 'Contact: Tobi Okafor' }));
        };
        const shown = () => [name.value, ...['Zara Okafor', /Sam Whitfield/].map(x => screen.getByRole('checkbox', { name: x }).checked),
            screen.getByRole('radio', { name: 'Contact: Tobi Okafor' }).checked];
        await change();
        expect(shown()).toEqual(['Okafors', true, false, false]);
        await act(async () => fail(new Error('network down')));
        await screen.findByRole('alert');
        await change();
        expect(shown()).toEqual(['Okafors!', false, true, true]);
    });

    it('says when share links refresh later', async () => {
        renderTab();
        vi.spyOn(service, '_rebuildShareDocs').mockResolvedValue(null);
        await editHousehold(user, 'Okafor household');
        await user.click(screen.getByRole('radio', { name: 'Contact: Tobi Okafor' }));
        await save(user);
        expect(await screen.findByText('Tobi Okafor is now the household contact. Share links will refresh within the hour.')).toBeInTheDocument();
    });

    it('reports a failure as a toast when the page was left while saving', async () => {
        renderTab();
        let fail;
        vi.spyOn(service, '_saveConfirmed').mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
        const { rerender } = render(<AuthProvider><ToastProvider key="page"><MembersTab /></ToastProvider></AuthProvider>);
        const page = within(document.body.children[1]);
        await user.click(page.getByRole('button', { name: 'Edit household: Okafor household' }));
        await user.click(screen.getByRole('checkbox', { name: 'Zara Okafor' }));
        await save(user);
        rerender(<AuthProvider><ToastProvider key="page"><p>Elsewhere</p></ToastProvider></AuthProvider>);
        await act(async () => fail(new Error('network down')));
        expect(await screen.findByRole('alert')).toHaveTextContent('The household change could not be saved: network down');
    });
});

describe('moving a member', () => {
    const openMove = () => choose(user, 'Maja Lindqvist', 'Move to another household…');

    it('leaves the old household, then joins the new one', async () => {
        renderTab();
        await openMove();
        expect(screen.getAllByRole('radio').map(r => r.closest('label').textContent))
            .toEqual(['Okafor householdAda, Tobi & Zara', 'Rosa Delgadoindividual', 'Sam Whitfieldindividual']);
        expect(screen.getByText('Erik Lindqvist will then be an individual, and the Lake House household ends.')).toBeInTheDocument();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        expect(await screen.findByText('Maja Lindqvist is now in the Okafor household')).toBeInTheDocument();
        expect(service.saveHousehold.mock.calls).toEqual([
            [{ contactId: ERIK, memberIds: [ERIK] }],
            [{ contactId: ADA, memberIds: [ADA, TOBI, ZARA, MAJA] }]
        ]);
        expect(service.updateMember).not.toHaveBeenCalled();
        expect(names(card('Okafor household'))).toContain('Maja Lindqvist');
        expect(within(card('Erik Lindqvist')).getByText('Individual · settles alone')).toBeInTheDocument();
        // The row is a new element in another card; focus follows the member.
        expect(button('Edit details for Maja Lindqvist')).toHaveFocus();
    });

    it('starts a household when the destination is an individual', async () => {
        renderTab();
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Sam Whitfield/ }));
        expect(screen.getByText('This starts a household, with Sam Whitfield as its contact.')).toBeInTheDocument();
        await user.click(button('Move member'));
        await waitFor(() => expect(names(card('Whitfield household'))).toEqual(['Maja Lindqvist', 'Sam Whitfield']));
        expect(stored(SAM).linkedMembers).toEqual([MAJA]);
    });

    it('changes nothing when the first save fails', async () => {
        renderTab();
        failWrite(1);
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('The household change could not be saved: network down');
        expect(alert).not.toHaveTextContent('individual');
        expect(service.saveHousehold).toHaveBeenCalledOnce();
        expect(stored(ERIK)).toMatchObject({ linkedMembers: [MAJA], householdName: 'Lake House' });
    });

    it('says the member is an individual when the second save fails, and retries only the join', async () => {
        renderTab();
        failWrite(2);
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Maja Lindqvist left the Lake House household but was not added to the new one, and is now an individual. '
            + 'To finish, choose Move member again, or use Add to a household on their card later. '
            + '(The household change could not be saved: network down)');
        expect(stored(ERIK).linkedMembers).toEqual([]);
        expect(stored(ADA).linkedMembers).toEqual([TOBI, ZARA]);
        expect(screen.getByRole('radio', { name: /Okafor household/ })).toBeChecked();

        service.saveHousehold.mockClear();
        await user.click(button('Move member'));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(service.saveHousehold).toHaveBeenCalledExactlyOnceWith({ contactId: ADA, memberIds: [ADA, TOBI, ZARA, MAJA] });
    });

    it('joins the household as it is after the first save, not as it was opened', async () => {
        renderTab();
        let release;
        vi.spyOn(service, '_saveConfirmed').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        // Zara has left the Okafor household by the time the first save lands.
        act(() => service._setState({
            familyMembers: service.getState().familyMembers.map(x => x.id === ADA ? { ...x, linkedMembers: [TOBI] } : x)
        }));
        await act(async () => release());
        await waitFor(() => expect(stored(ADA).linkedMembers).toEqual([TOBI, MAJA]));
    });

    it('keeps the chosen household while the move is pending', async () => {
        renderTab();
        let release;
        vi.spyOn(service, '_saveConfirmed').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        await user.click(screen.getByRole('radio', { name: /Rosa Delgado/ }));
        expect(screen.getByRole('radio', { name: /Okafor household/ })).toBeChecked();
        await act(async () => release());
        await waitFor(() => expect(stored(ADA).linkedMembers).toEqual([TOBI, ZARA, MAJA]));
    });

    it('does not join a household of another year', async () => {
        renderTab();
        let release;
        vi.spyOn(service, '_saveConfirmed').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        await openMove();
        await user.click(screen.getByRole('radio', { name: /Okafor household/ }));
        await user.click(button('Move member'));
        act(() => service._setState({ activeYear: { id: '2027', label: '2027', status: 'open' } }));
        await act(async () => release());
        expect(await screen.findByRole('alert')).toHaveTextContent('is now an individual');
        expect(service.saveHousehold).toHaveBeenCalledOnce();
    });

    it('says a contact must be replaced before moving, and leads to Edit household', async () => {
        renderTab();
        await user.click(button('Actions for Erik Lindqvist'));
        expect(screen.getByText('Erik is the household contact. Pick another contact before moving or removing them.')).toBeInTheDocument();
        await user.click(screen.getByRole('menuitem', { name: 'Move to another household…' }));
        expect(screen.getByRole('dialog', { name: 'Pick another contact first' })).toBeInTheDocument();
        await user.click(button('Edit household'));
        expect(screen.getByRole('radio', { name: 'Contact: Erik Lindqvist' })).toBeChecked();
        await user.click(button('Cancel'));
        expect(button('Edit details for Erik Lindqvist')).toHaveFocus();
        expect(service.saveHousehold).not.toHaveBeenCalled();
    });
});

describe('adding an individual to a household', () => {
    it('joins an existing household in one save', async () => {
        renderTab();
        await user.click(button('Add to a household: Rosa Delgado'));
        await user.click(button('Add to household'));
        expect(screen.getByRole('alert')).toHaveTextContent('Choose a household.');
        await user.click(screen.getByRole('radio', { name: /Lake House household/ }));
        await user.click(button('Add to household'));
        await waitFor(() => expect(names(card('Lake House household'))).toContain('Rosa Delgado'));
        expect(service.saveHousehold).toHaveBeenCalledExactlyOnceWith({ contactId: ERIK, memberIds: [ERIK, MAJA, ROSA] });
        expect(stored(ERIK).householdName).toBe('Lake House');
    });

    it('can start a new household instead', async () => {
        renderTab();
        await user.click(button('Add to a household: Rosa Delgado'));
        await user.click(screen.getByRole('radio', { name: /A new household/ }));
        await user.click(button('Continue'));
        expect(screen.getByRole('dialog', { name: 'New household' })).toBeInTheDocument();
        await user.click(screen.getByRole('checkbox', { name: /Sam Whitfield/ }));
        await save(user);
        await waitFor(() => expect(names(card('Delgado household'))).toEqual(['Rosa Delgado', 'Sam Whitfield']));
    });
});

describe('removing a member', () => {
    const pay = (id, memberId, extra = {}) => ({ id, memberId, amount: 20, method: 'cash', type: 'payment', ...extra });
    const openRemove = async who => {
        await choose(user, who, 'Remove member…');
        return screen.getByRole('dialog', { name: 'Remove member' });
    };

    it('says what happens, and does it without touching a payment', async () => {
        const payments = [pay('b', MAJA, { reversed: true }), pay('c', MAJA, { type: 'reversal', amount: -20, reversesPaymentId: 'b' }), pay('d', ERIK)];
        renderTab({ payments });
        const dialog = await openRemove('Maja Lindqvist');
        expect(dialog).toHaveTextContent('Remove Maja Lindqvist? They will be removed from every bill and from the Lake House household. '
            + 'Erik Lindqvist will then be an individual.Maja is on no bills, so nobody’s share changes.');
        await user.click(button('Remove'));
        expect(service.getState().payments).toEqual(payments);
        expect(screen.queryByText('Maja Lindqvist')).toBeNull();
        expect(within(card('Erik Lindqvist')).getByText('Individual · settles alone')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Members' })).toHaveFocus();
    });

    it('offers no removal while a payment is on record (#764)', async () => {
        renderTab({ payments: [pay('a', MAJA)] });
        await choose(user, 'Maja Lindqvist', 'Remove member…');
        expect(screen.getByRole('dialog', { name: 'Maja Lindqvist can’t be removed' })).toHaveTextContent('1 payment$20.00');
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    });

    it('says nothing about payments when the member has none', async () => {
        renderTab();
        expect(await openRemove('Sam Whitfield')).toHaveTextContent('They will be removed from every bill.Sam is on no bills, so nobody’s share changes.');
    });

    it('stops a contact before the confirmation', async () => {
        renderTab();
        await choose(user, 'Ada Okafor', 'Remove member…');
        expect(screen.queryByRole('dialog', { name: 'Remove member' })).toBeNull();
        expect(screen.getByRole('dialog', { name: 'Pick another contact first' })).toHaveTextContent('Ada Okafor is the household contact of the Okafor household.');
        await user.click(button('Cancel'));
        expect(service.removeMember).not.toHaveBeenCalled();
        expect(button('Actions for Ada Okafor')).toHaveFocus();
    });
});

describe('read-only years', () => {
    it.each(['closed', 'archived'])('a %s year shows the households and no controls', status => {
        renderTab({ status });
        expect(names(card('Okafor household'))).toHaveLength(3);
        expect(screen.queryAllByRole('button')).toEqual([]);
    });
});

describe('avatars', () => {
    it('tries the photo of a changed email after the old one failed', async () => {
        renderTab({ familyMembers: [m(ROSA, 'Rosa Delgado', [], { email: 'old@example.com' })] });
        const photos = () => [...card('Rosa Delgado').querySelectorAll('img')];
        expect(photos()).toHaveLength(2);
        photos().forEach(img => fireEvent.error(img));
        expect(photos()).toHaveLength(0);
        act(() => service.updateMember(ROSA, { email: 'new@example.com' }));
        expect(photos()).toHaveLength(2);
    });
});
