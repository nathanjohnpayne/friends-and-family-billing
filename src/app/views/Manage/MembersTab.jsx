/**
 * MembersTab — one card per household, its members as equal rows (#531, RD-06).
 *
 * Households are edited as a group (Edit household), members one at a time (the
 * pencil and the row's menu). Household changes go through the service's
 * saveHousehold only; see HouseholdDialogs.jsx.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useBillingData } from '../../hooks/useBillingData.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import { isYearReadOnly } from '../../../lib/validation.js';
import { findRemovalBlock } from '../../../lib/member-removal.js';
import EmptyState from '../../components/EmptyState.jsx';
import ActionMenu, { ActionMenuItem, ActionMenuSeparator } from '../../components/ActionMenu.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import Dialog from '../../components/Dialog.jsx';
import Icon from '../../components/Icon.jsx';
import { MemberAvatar, firstNameOf } from '../../components/MemberIdentity.jsx';
import { groupHouseholds } from './householdGroups.js';
import { EditHouseholdDialog, MoveMemberDialog } from './HouseholdDialogs.jsx';

const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

const pencilId = memberId => 'edit-member-' + memberId;

export default function MembersTab() {
    const { familyMembers, bills, payments, owedAdjustments, creditAdjustments, activeYear, loading, service } = useBillingData();
    const { showToast } = useToast();
    const readOnly = isYearReadOnly(activeYear);

    const [composerOpen, setComposerOpen] = useState(false);
    // The open dialog: { type: 'edit' | 'create' | 'move' | 'add' | 'contact-first' | 'remove', memberId },
    // with `error` once the service has refused a removal.
    const [dialog, setDialog] = useState(null);

    const headingRef = useRef(null);
    const addButtonRef = useRef(null);
    const closeRef = useRef(null);
    // The member whose row takes focus once the dialog is gone. Dialog returns focus
    // to its opener, but a household change can move that row to another card (a new
    // element) or remove it.
    const focusNext = useRef(null);
    useEffect(() => {
        if (dialog || focusNext.current === null) return;
        const target = document.getElementById(pencilId(focusNext.current)) || headingRef.current;
        focusNext.current = null;
        if (!document.activeElement || document.activeElement === document.body) target?.focus();
    });

    if (loading) return <p style={{ color: 'var(--color-text-muted)' }}>Loading…</p>;

    const groups = groupHouseholds(familyMembers);
    const groupOf = memberId => groups.find(g => g.members.some(m => m.id === memberId));
    const dialogGroup = dialog && groupOf(dialog.memberId);
    const dialogMember = dialogGroup && dialogGroup.members.find(m => m.id === dialog.memberId);
    // Read from the live state, so a payment that arrives while the dialog is open counts.
    const removalBlock = dialogMember && findRemovalBlock({ familyMembers, payments, owedAdjustments, creditAdjustments, activeYear }, dialogMember.id);

    function closeDialog(focusMemberId = dialog.memberId) {
        focusNext.current = focusMemberId;
        setDialog(null);
    }

    function closeComposer() {
        setComposerOpen(false);
        addButtonRef.current?.focus();
    }

    /** Add to a household: pick one, or form the first one right away. */
    function openAdd(memberId) {
        setDialog({ type: groups.some(g => g.members.length > 1) ? 'add' : 'create', memberId });
    }

    /** A contact can't leave their household or be removed until another is chosen. */
    function unlessContact(type, memberId) {
        const group = groupOf(memberId);
        const isContact = group.members.length > 1 && group.contactId === memberId;
        setDialog({ type: isContact ? 'contact-first' : type, memberId });
    }

    function executeRemove() {
        try {
            service.removeMember(dialog.memberId);
        } catch (err) {
            setDialog({ ...dialog, error: err.message });
            return;
        }
        showToast('Member removed: ' + dialogMember.name);
        closeDialog();
    }

    const householdDialogProps = dialog && {
        memberId: dialog.memberId,
        familyMembers,
        service,
        onClose: () => closeDialog(),
        onSaved: (message, memberId) => { closeDialog(memberId); showToast(message); }
    };

    return (
        <div className="members-tab">
            <div className="tab-header members-header">
                <div>
                    <h3 ref={headingRef} tabIndex={-1}>Members</h3>
                    <p className="members-hint">
                        {familyMembers.length === 0
                            ? 'No members yet'
                            : count(familyMembers.length, 'member') + ' in ' + count(groups.length, 'household') + (activeYear ? ' · ' + activeYear.label : '')}
                    </p>
                </div>
                {!readOnly && (
                    <button
                        ref={addButtonRef}
                        type="button"
                        className={'btn ' + (composerOpen ? 'btn-secondary' : 'btn-ink')}
                        aria-expanded={composerOpen}
                        onClick={() => setComposerOpen(!composerOpen)}
                    >
                        {composerOpen ? '− Cancel' : <><Icon name="plus" />Add member</>}
                    </button>
                )}
            </div>

            {composerOpen && !readOnly && (
                <MemberComposer
                    onAdd={data => service.addMember(data)}
                    onAdded={member => { closeComposer(); showToast('Member added: ' + member.name); }}
                />
            )}

            {familyMembers.length === 0 ? (
                <EmptyState
                    title="No members yet"
                    message="Add members to start splitting bills."
                />
            ) : (
                <>
                    {!composerOpen && (
                        <p className="members-hint members-explainer">
                            <Icon name="users" />
                            <span>A household is a group of members who settle together. Every member keeps their own share and payment record.</span>
                        </p>
                    )}
                    <div className="member-list">
                        {groups.map(group => (
                            <HouseholdCard
                                key={group.members[0].id}
                                group={group}
                                readOnly={readOnly}
                                onEditHousehold={() => setDialog({ type: 'edit', memberId: group.contactId })}
                                onAdd={openAdd}
                                onMove={memberId => unlessContact('move', memberId)}
                                onRemove={memberId => unlessContact('remove', memberId)}
                                onSaveDetails={(memberId, fields) => {
                                    service.updateMember(memberId, fields);
                                    showToast('Member updated');
                                }}
                            />
                        ))}
                    </div>
                </>
            )}

            {!readOnly && dialogMember && (
                <>
                    {(dialog.type === 'edit' || dialog.type === 'create') && (
                        <EditHouseholdDialog {...householdDialogProps} creating={dialog.type === 'create'} />
                    )}
                    {(dialog.type === 'move' || dialog.type === 'add') && (
                        <MoveMemberDialog
                            {...householdDialogProps}
                            moving={dialog.type === 'move'}
                            onCreate={() => setDialog({ type: 'create', memberId: dialog.memberId })}
                        />
                    )}
                    <ConfirmDialog
                        open={dialog.type === 'contact-first'}
                        title="Pick another contact first"
                        message={<><strong>{dialogMember.name}</strong> is the household contact of {dialogGroup.phrase}. Pick another contact in Edit household; then you can {removalBlock ? 'move' : 'move or remove'} {firstNameOf(dialogMember)}.{removalBlock ? ' They can’t be removed while they have money on record.' : ''}</>}
                        confirmLabel="Edit household"
                        onConfirm={() => setDialog({ type: 'edit', memberId: dialog.memberId })}
                        onCancel={() => closeDialog()}
                    />
                    <ConfirmDialog
                        open={dialog.type === 'remove' && !removalBlock}
                        title="Remove member"
                        message={<RemoveMessage member={dialogMember} group={dialogGroup} />}
                        confirmLabel="Remove"
                        destructive
                        onConfirm={executeRemove}
                        onCancel={() => closeDialog()}
                    >
                        {dialog.error && <p className="composer-error voided-credits-note" role="alert">{dialog.error}</p>}
                        <BillChanges member={dialogMember} bills={bills || []} />
                    </ConfirmDialog>
                    <Dialog
                        open={dialog.type === 'remove' && !!removalBlock}
                        title={dialogMember.name + ' can’t be removed'}
                        className="confirmation-dialog"
                        onClose={() => closeDialog()}
                        initialFocusRef={closeRef}
                        footer={<button ref={closeRef} type="button" className="btn btn-secondary" onClick={() => closeDialog()}>Close</button>}
                    >
                        {removalBlock && <RemovalBlock block={removalBlock} member={dialogMember} year={activeYear?.label} />}
                    </Dialog>
                </>
            )}
        </div>
    );
}

/** What removeMember() does to the member and their household. */
function RemoveMessage({ member, group }) {
    const many = group.members.length > 1;
    const other = group.members.length === 2 ? group.members.find(m => m.id !== member.id) : null;
    return (
        <>
            Remove <strong>{member.name}</strong>? They will be removed from every bill{many ? ' and from ' + group.phrase : ''}.
            {other ? ' ' + other.name + ' will then be an individual.' : ''}
        </>
    );
}

/** What removing the member does to the bills they share (#764). */
function BillChanges({ member, bills }) {
    const rows = bills.filter(b => b.members.includes(member.id))
        .map(b => ({ bill: b, before: b.members.length, after: b.members.filter(id => id !== member.id).length }));
    const split = rows.filter(row => row.after > 0).length;
    const alone = rows.length - split;
    if (rows.length === 0) {
        return <p className="confirmation-message voided-credits-note">{firstNameOf(member)} is on no bills, so nobody’s share changes.</p>;
    }
    return (
        <>
            {split > 0 && (
                <p className="confirmation-message voided-credits-note">
                    {count(split, 'shared bill')} will be split between fewer people, so the others’ shares go up.
                </p>
            )}
            {alone > 0 && (
                <p className="confirmation-message voided-credits-note">
                    {alone === 1 ? '1 bill is' : alone + ' bills are'} {firstNameOf(member)}’s alone. Nobody will be left on {alone === 1 ? 'it' : 'them'}, so nobody will owe {alone === 1 ? 'it' : 'them'}.
                </p>
            )}
            {/* Focusable, so the keyboard can scroll a long list. */}
            <ul className="voided-credits" aria-label="Bills that change" tabIndex={0}>
                {rows.map(({ bill, before, after }) => (
                    <li key={bill.id}>
                        <span className="voided-credits-member">{bill.name}</span>
                        <span className="voided-credits-amount">{after === 0 ? 'Nobody left' : after + (after === 1 ? ' person' : ' people') + ', not ' + before}</span>
                    </li>
                ))}
            </ul>
        </>
    );
}

/** Why the member stays: what is on record for them, and what can be done about it (#764). */
function RemovalBlock({ block, member, year }) {
    return (
        <>
            <p className="confirmation-message">{firstNameOf(member)} has money on record{year ? ' for ' + year : ''}:</p>
            <ul className="voided-credits" aria-label="On record" tabIndex={0}>
                {block.records.map(record => (
                    <li key={record.label}>
                        <span className="voided-credits-member">{record.label}</span>
                        <span className="voided-credits-amount">{record.amount}</span>
                    </li>
                ))}
            </ul>
            <p className="confirmation-message voided-credits-note">{block.nextStep}</p>
        </>
    );
}

/** Error text for a field, tied to it; the service names the phone field in its message. */
function fieldErrorProps(field, error, errorId) {
    const owner = /^Invalid phone/.test(error) ? 'phone' : 'name';
    return error && owner === field ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
}

function MemberComposer({ onAdd, onAdded }) {
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [phone, setPhone] = useState('');
    const [error, setError] = useState('');
    const errorId = useId();

    function submit(e) {
        e.preventDefault();
        setError('');
        let member;
        try {
            member = onAdd({ name, email, phone });
        } catch (err) {
            setError(err.message);
            return;
        }
        onAdded(member);
    }

    return (
        <form className="composer-card member-composer" aria-label="Add member" onSubmit={submit}>
            <div className="member-fields">
                <input
                    className="composer-input"
                    placeholder="Name *"
                    aria-label="Name (required)"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    autoFocus
                    {...fieldErrorProps('name', error, errorId)}
                />
                <input
                    className="composer-input"
                    placeholder="Email"
                    aria-label="Email"
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                />
                <input
                    className="composer-input"
                    placeholder="Phone (E.164, e.g. +14155551212)"
                    aria-label="Phone (E.164, e.g. +14155551212)"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    {...fieldErrorProps('phone', error, errorId)}
                />
            </div>
            {error && <p className="composer-error" id={errorId} role="alert">{error}</p>}
            <div className="member-form-foot">
                <p className="members-hint">Name is required. Email and phone unlock invoices and share links.</p>
                <button type="submit" className="btn btn-sm btn-ink">Add member</button>
            </div>
        </form>
    );
}

function HouseholdCard({ group, readOnly, onEditHousehold, onAdd, onMove, onRemove, onSaveDetails }) {
    const { members, contactId, title } = group;
    const many = members.length > 1;
    const titleId = useId();
    return (
        <section className="member-card" aria-labelledby={titleId}>
            <div className="member-card-head">
                <div className="settlement-avatars" aria-hidden="true">
                    {members.map(m => <div key={m.id} className="settlement-avatar"><MemberAvatar member={m} /></div>)}
                </div>
                <div className="settlement-card-info">
                    <h4 className="settlement-card-title" id={titleId}>{title}</h4>
                    <span className="settlement-card-meta">
                        {many ? members.length + ' members · settle together as one household' : 'Individual · settles alone'}
                    </span>
                </div>
                {/* Keyed apart: a button that held focus must not turn into the other action. */}
                {!readOnly && (many ? (
                    <button key="edit" type="button" className="btn btn-sm btn-secondary" aria-label={'Edit household: ' + title} onClick={onEditHousehold}>
                        <Icon name="pencil" />Edit household
                    </button>
                ) : (
                    <button key="add" type="button" className="btn btn-sm btn-secondary" aria-label={'Add to a household: ' + title} onClick={() => onAdd(members[0].id)}>
                        <Icon name="plus" />Add to a household
                    </button>
                ))}
            </div>
            <ul className="member-rows">
                {members.map(m => (
                    <MemberRow
                        key={m.id}
                        member={m}
                        inHousehold={many}
                        isContact={many && m.id === contactId}
                        readOnly={readOnly}
                        onAdd={() => onAdd(m.id)}
                        onMove={() => onMove(m.id)}
                        onRemove={() => onRemove(m.id)}
                        onSaveDetails={fields => onSaveDetails(m.id, fields)}
                    />
                ))}
            </ul>
        </section>
    );
}

/** One member. Every member gets this same row, whoever the contact is. */
function MemberRow({ member, inHousehold, isContact, readOnly, onAdd, onMove, onRemove, onSaveDetails }) {
    const [editing, setEditing] = useState(false);
    const pencilRef = useRef(null);
    const wasEditing = useRef(false);
    useEffect(() => {
        if (wasEditing.current && !editing) pencilRef.current?.focus();
        wasEditing.current = editing;
    }, [editing]);

    return (
        <li className="member-row">
            <div className="settlement-avatar" aria-hidden="true"><MemberAvatar member={member} /></div>
            {editing && !readOnly ? (
                <MemberDetailsForm member={member} onSave={onSaveDetails} onDone={() => setEditing(false)} />
            ) : (
                <>
                    <div className="member-info">
                        <div className="settlement-member-name">
                            <strong>{member.name}</strong>
                            {isContact && <span className="household-contact-tag">Contact</span>}
                        </div>
                        <div className="member-contact-line">
                            <span>{member.email || 'Email not provided'}</span>{' · '}<span>{member.phone || 'Phone not provided'}</span>
                        </div>
                    </div>
                    {!readOnly && (
                        <div className="member-row-actions">
                            <button
                                ref={pencilRef}
                                id={pencilId(member.id)}
                                type="button"
                                className="icon-btn"
                                aria-label={'Edit details for ' + member.name}
                                title="Edit details"
                                onClick={() => setEditing(true)}
                            >
                                <Icon name="pencil" />
                            </button>
                            <ActionMenu label={'Actions for ' + member.name} keyboard>
                                <ActionMenuItem onClick={() => setEditing(true)}><Icon name="pencil" />Edit details</ActionMenuItem>
                                {inHousehold
                                    ? <ActionMenuItem onClick={onMove}><Icon name="users" />Move to another household…</ActionMenuItem>
                                    : <ActionMenuItem onClick={onAdd}><Icon name="users" />Add to a household…</ActionMenuItem>}
                                <ActionMenuSeparator />
                                <ActionMenuItem onClick={onRemove} danger><Icon name="trash" />Remove member…</ActionMenuItem>
                                {isContact && (
                                    <div className="action-menu-note" role="presentation">
                                        {firstNameOf(member)} is the household contact. Pick another contact before moving or removing them.
                                    </div>
                                )}
                            </ActionMenu>
                        </div>
                    )}
                </>
            )}
        </li>
    );
}

/** Inline edit of a member's name, email and phone. Only what changed is saved. */
function MemberDetailsForm({ member, onSave, onDone }) {
    const [values, setValues] = useState({ name: member.name || '', email: member.email || '', phone: member.phone || '' });
    const [error, setError] = useState('');
    const errorId = useId();

    function submit(e) {
        e.preventDefault();
        const changed = Object.fromEntries(Object.entries(values)
            .map(([field, value]) => [field, value.trim()])
            .filter(([field, value]) => value !== (member[field] || '')));
        try {
            if (Object.keys(changed).length > 0) onSave(changed);
        } catch (err) {
            setError(err.message);
            return;
        }
        onDone();
    }

    const field = (key, label) => (
        <label className="member-field">
            <span>{label}</span>
            <input
                className="composer-input"
                inputMode={key === 'email' ? 'email' : key === 'phone' ? 'tel' : undefined}
                value={values[key]}
                onChange={e => setValues({ ...values, [key]: e.target.value })}
                autoFocus={key === 'name'}
                {...fieldErrorProps(key, error, errorId)}
            />
        </label>
    );

    return (
        <form
            className="member-edit"
            aria-label={'Edit details for ' + member.name}
            onSubmit={submit}
            onKeyDown={e => { if (e.key === 'Escape') onDone(); }}
        >
            <div className="member-fields">
                {field('name', 'Name')}
                {field('email', 'Email')}
                {field('phone', 'Phone')}
            </div>
            {error && <p className="composer-error" id={errorId} role="alert">{error}</p>}
            <div className="member-form-foot">
                <button type="button" className="btn btn-sm btn-tertiary" onClick={onDone}>Cancel</button>
                <button type="submit" className="btn btn-sm btn-ink">Save</button>
            </div>
        </form>
    );
}
