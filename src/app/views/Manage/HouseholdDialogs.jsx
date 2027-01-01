/**
 * The Members tab's household dialogs (#531, ADR 0011): edit or create a household,
 * and move a member to another one (or add an individual to one).
 *
 * Both save only through BillingYearService.saveHousehold, and both build the edit
 * from the service's state at the moment of saving, never from the list they were
 * opened with. A failure keeps the dialog open with what was entered.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useToast } from '../../contexts/ToastContext.jsx';
import { defaultHouseholdName, normalizeHouseholdName } from '../../../lib/household.js';
import Dialog from '../../components/Dialog.jsx';
import { MemberAvatar, joinFirstNames } from '../../components/MemberIdentity.jsx';
import { groupHouseholds, householdOf } from './householdGroups.js';

const ONE_HOUSEHOLD = 'Members in a household settle together as one unit. A member belongs to one household.';

/** The refresh note when a saved change could not rebuild the share links (ADR 0011). */
function withShareNote(message, ...results) {
    return results.some(result => result?.shareDocsRebuilt === null)
        ? message + '. Share links will refresh within the hour.'
        : message;
}

/**
 * Runs one save at a time. `list` is the member list to draw: while a save is
 * pending it stays as it was, because the service applies the edit before the
 * write is confirmed. The fields do not change either while it is pending, since the
 * save would not include it. A failure after the dialog has gone (the administrator left
 * the page) is shown as a toast, so it is never lost.
 */
function useSave(familyMembers) {
    const { showToast } = useToast();
    const [frozen, setFrozen] = useState(null);
    const [error, setError] = useState('');
    const busy = useRef(false);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    async function run(save) {
        if (busy.current) return;
        busy.current = true;
        setError('');
        setFrozen(familyMembers);
        try {
            await save();
        } catch (err) {
            if (mounted.current) setError(err.message);
            else showToast(err.message, { kind: 'failure' });
        } finally {
            busy.current = false;
            setFrozen(null);
        }
    }

    return { run, pending: frozen !== null, error, list: frozen || familyMembers };
}

/** The dialog shell both share: it cannot be dismissed while a save is pending. */
function SaveDialog({ title, saveLabel, canSave = true, pending, error, onSave, onClose, children }) {
    const errorRef = useRef(null);
    useEffect(() => { errorRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [error]);
    return (
        <Dialog
            onClose={onClose}
            title={title}
            closeOnEscape={!pending}
            closeOnOverlayClick={!pending}
            onSubmit={e => { e.preventDefault(); onSave(); }}
            footer={(
                <>
                    <button type="button" className="btn btn-tertiary" onClick={onClose} disabled={pending}>Cancel</button>
                    {/* aria-disabled, not disabled: a disabled button would drop the focus it holds. */}
                    {canSave && (
                        <button type="submit" className="btn btn-ink" aria-disabled={pending}>
                            {pending ? 'Saving…' : saveLabel}
                        </button>
                    )}
                </>
            )}
        >
            {children}
            {error && <p className="composer-error" role="alert" ref={errorRef}>{error}</p>}
        </Dialog>
    );
}

/** One member in the Edit household list; `radio` is the contact choice, when offered. */
function MemberOption({ member, checked, locked, pending, describedBy, individual, onToggle, radio }) {
    return (
        <div className="household-option">
            <label className="household-option-who">
                <input type="checkbox" checked={checked} disabled={locked} aria-disabled={pending} aria-describedby={describedBy} onChange={onToggle} />
                <span className="settlement-avatar" aria-hidden="true"><MemberAvatar member={member} /></span>
                <span>{member.name}</span>
                {individual && <span className="household-option-note">individual</span>}
            </label>
            {radio && (
                <label className="household-option-contact">
                    <input type="radio" aria-label={'Contact: ' + member.name} aria-disabled={pending} {...radio} />
                    Contact
                </label>
            )}
        </div>
    );
}

/**
 * Edit household: name, members, contact. With `creating`, the member it is opened
 * for is an individual and the household is formed on save.
 *
 * The dialog holds only what the administrator changed (who was added or removed,
 * the chosen contact, the typed name); everything else is the current household.
 */
export function EditHouseholdDialog({ memberId, creating = false, familyMembers, service, onClose, onSaved }) {
    const { run, pending, error, list } = useSave(familyMembers);
    const [added, setAdded] = useState([]);
    const [removed, setRemoved] = useState([]);
    const [chosenContactId, setChosenContactId] = useState(null);
    const [typedName, setTypedName] = useState(null);
    const ids = { name: useId(), nameHint: useId(), rule: useId(), contact: useId() };

    const groups = groupHouseholds(list);
    const household = groups.find(g => g.members.some(m => m.id === memberId));
    if (!household) return null;
    const contactId = chosenContactId ?? household.contactId;
    const available = groups.filter(g => g !== household && g.members.length === 1).map(g => g.members[0]);

    const isChecked = m => household.members.includes(m) ? !removed.includes(m.id) : added.includes(m.id);
    const checked = [...household.members, ...available].filter(isChecked)
        .sort((a, b) => (b.id === contactId) - (a.id === contactId));
    const storedName = normalizeHouseholdName(list.find(m => m.id === household.contactId)?.householdName);
    const fallbackName = defaultHouseholdName(checked);
    const finalName = typedName === null ? storedName : cleanName(typedName);
    const shownAs = finalName || fallbackName ? (finalName || fallbackName) + ' household' : joinFirstNames(checked);

    function toggle(member) {
        if (pending) return;
        const flip = list => list.includes(member.id) ? list.filter(id => id !== member.id) : [...list, member.id];
        if (household.members.includes(member)) setRemoved(flip);
        else setAdded(flip);
    }

    function option(member, individual) {
        const on = isChecked(member);
        const isContact = member.id === contactId;
        // A member who is only now being added can't be made the contact of an existing
        // household in the same save: the service reads the household from its contact.
        const radio = (!individual || (creating && on))
            ? { name: ids.contact, checked: isContact, disabled: !on, onChange: () => { if (!pending) setChosenContactId(member.id); } }
            : null;
        return (
            <MemberOption
                key={member.id}
                member={member}
                checked={on}
                pending={pending}
                locked={isContact || (creating && member.id === memberId)}
                describedBy={isContact ? ids.rule : undefined}
                individual={individual}
                onToggle={() => toggle(member)}
                radio={radio}
            />
        );
    }

    const save = () => run(async () => {
        const now = householdOf(service.getState().familyMembers, memberId);
        const nextContactId = chosenContactId ?? now.contactId;
        const memberIds = [
            ...now.memberIds.filter(id => !removed.includes(id)),
            ...added.filter(id => !now.memberIds.includes(id))
        ];
        if (creating && memberIds.length < 2) throw new Error('Choose at least one more member.');
        const contactChanged = nextContactId !== now.contactId;
        const renamed = finalName !== storedName;
        if (!contactChanged && !renamed && added.length === 0 && removed.length === 0) { onClose(); return; }

        const edit = { contactId: nextContactId, memberIds };
        if (renamed) edit.householdName = finalName;
        const result = await service.saveHousehold(edit);
        const contactName = list.find(m => m.id === nextContactId)?.name;
        onSaved(withShareNote(
            creating ? 'Household created'
                : contactChanged && memberIds.length > 1 ? contactName + ' is now the household contact'
                    : 'Household updated',
            result
        ), nextContactId);
    });

    return (
        <SaveDialog
            title={creating ? 'New household' : 'Edit household'}
            saveLabel="Save household"
            pending={pending}
            error={error}
            onSave={save}
            onClose={onClose}
        >
            <p className="household-hint">{ONE_HOUSEHOLD}</p>

            <div className="household-field">
                <label className="household-label" htmlFor={ids.name}>Household name</label>
                <input
                    id={ids.name}
                    type="text"
                    value={typedName ?? (storedName || fallbackName)}
                    onChange={e => setTypedName(e.target.value)}
                    readOnly={pending}
                    aria-describedby={ids.nameHint}
                />
                <p className="household-hint" id={ids.nameHint}>
                    {checked.length > 1 ? <>Optional. Shown as “{shownAs}”.</> : 'Optional.'}
                </p>
            </div>

            <fieldset className="household-fieldset">
                <legend className="household-label">Members · pick the household contact</legend>
                <p className="household-hint" id={ids.rule}>
                    The contact receives invoices, share links and Refund Notices. To remove the contact, pick another contact first.
                </p>
                {household.members.map(m => option(m, false))}
            </fieldset>

            <fieldset className="household-fieldset household-fieldset--available">
                <legend className="household-label">Available to add</legend>
                {available.length === 0
                    ? <p className="household-hint">No one else is available. A member belongs to one household.</p>
                    : available.map(m => option(m, true))}
            </fieldset>

            {!creating && checked.length === 1 && (
                <p className="household-hint household-consequence">
                    Saving ends this household: everyone in it becomes an individual, and its name is removed.
                </p>
            )}
            {!creating && added.length > 0 && (
                <p className="household-hint household-consequence">To make a member you are adding the contact, save first, then edit the household again.</p>
            )}
            <p className="household-hint">
                Members of another household are not listed—move them from that household first. Changing the contact moves the household to them; every member’s recorded payments stay where they are.
            </p>
        </SaveDialog>
    );
}

/** The app adds the word "household" after the name, so a typed one is not stored. */
function cleanName(name) {
    return normalizeHouseholdName(name).replace(/\s+household$/i, '');
}

const NEW_HOUSEHOLD = 'new';

/**
 * Move a household member to another household, or (`moving` false) add an
 * individual to one.
 *
 * A move is two saves, because a member can't be taken straight from another
 * household: first they leave, then they join. The household they join is read
 * after the first save. If the second save fails they are an individual, and the
 * dialog says so and offers the join again.
 */
export function MoveMemberDialog({ memberId, moving, familyMembers, service, onClose, onSaved, onCreate }) {
    const { run, pending, error, list } = useSave(familyMembers);
    const [choice, setChoice] = useState(null);
    const name = useId();

    const groups = groupHouseholds(list);
    const own = groups.find(g => g.members.some(m => m.id === memberId));
    if (!own) return null;
    const member = own.members.find(m => m.id === memberId);
    const others = groups.filter(g => g !== own);
    const options = others.filter(g => moving || g.members.length > 1);
    const canCreate = !moving && others.some(g => g.members.length === 1);
    const target = options.find(g => g.contactId === choice);
    const leftBehind = own.members.length === 2 ? own.members.find(m => m.id !== memberId) : null;

    const choose = value => { if (!pending) setChoice(value); };

    const save = () => run(async () => {
        if (choice === NEW_HOUSEHOLD) { onCreate(); return; }
        if (!target) throw new Error('Choose a household.');

        const yearId = service.getState().activeYear?.id;
        const from = householdOf(service.getState().familyMembers, memberId);
        let left = null;
        if (from.memberIds.length > 1) {
            left = await service.saveHousehold({
                contactId: from.contactId,
                memberIds: from.memberIds.filter(id => id !== memberId)
            });
        }
        let joined;
        try {
            if (service.getState().activeYear?.id !== yearId) throw new Error('The billing year changed.');
            const to = householdOf(service.getState().familyMembers, target.contactId);
            joined = await service.saveHousehold({ contactId: to.contactId, memberIds: [...to.memberIds, memberId] });
        } catch (err) {
            const now = service.getState();
            const alone = now.activeYear?.id !== yearId || householdOf(now.familyMembers, memberId).memberIds.length === 1;
            if (!left || !alone) throw err;
            throw new Error(member.name + ' left ' + own.phrase + ' but was not added to the new one, and is now an individual. '
                + 'To finish, choose Move member again, or use Add to a household on their card later. (' + err.message + ')');
        }
        onSaved(withShareNote(
            member.name + (target.members.length > 1 ? ' is now in ' + target.phrase : ' and ' + target.title + ' are now a household'),
            left, joined
        ), memberId);
    });

    return (
        <SaveDialog
            title={moving ? 'Move ' + member.name + ' to another household' : 'Add ' + member.name + ' to a household'}
            saveLabel={moving ? 'Move member' : choice === NEW_HOUSEHOLD ? 'Continue' : 'Add to household'}
            canSave={options.length > 0 || canCreate}
            pending={pending}
            error={error}
            onSave={save}
            onClose={onClose}
        >
            <p className="household-hint">{ONE_HOUSEHOLD}</p>
            <fieldset className="household-fieldset">
                <legend className="household-label">Household</legend>
                {options.length === 0 && !canCreate && <p className="household-hint">There is no other household to choose.</p>}
                {options.map(g => (
                    <label key={g.contactId} className="household-option household-option-who">
                        <input type="radio" name={name} checked={choice === g.contactId} aria-disabled={pending} onChange={() => choose(g.contactId)} />
                        <span>{g.title}</span>
                        <span className="household-option-note">{g.members.length > 1 ? joinFirstNames(g.members) : 'individual'}</span>
                    </label>
                ))}
                {canCreate && (
                    <label className="household-option household-option-who">
                        <input type="radio" name={name} checked={choice === NEW_HOUSEHOLD} aria-disabled={pending} onChange={() => choose(NEW_HOUSEHOLD)} />
                        <span>A new household</span>
                        <span className="household-option-note">with other individuals</span>
                    </label>
                )}
            </fieldset>
            {leftBehind && (
                <p className="household-hint household-consequence">
                    {leftBehind.name} will then be an individual, and {own.phrase} ends.
                </p>
            )}
            {target && target.members.length === 1 && (
                <p className="household-hint household-consequence">
                    This starts a household, with {target.title} as its contact.
                </p>
            )}
            <p className="household-hint">Every member keeps their own share and payment record.</p>
        </SaveDialog>
    );
}
