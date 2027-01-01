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
import EmptyState from '../../components/EmptyState.jsx';
import ActionMenu, { ActionMenuItem, ActionMenuSeparator } from '../../components/ActionMenu.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import { MemberAvatar, firstNameOf } from '../../components/MemberIdentity.jsx';
import { groupHouseholds } from './householdGroups.js';
import { EditHouseholdDialog, MoveMemberDialog } from './HouseholdDialogs.jsx';

/** Lucide icons (ISC), inlined like the other icons. */
const ICONS = {
    pencil: <><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /><path d="m15 5 4 4" /></>,
    plus: <path d="M5 12h14M12 5v14" />,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    trash: <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />
};

function Icon({ name }) {
    return (
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="14" height="14" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {ICONS[name]}
        </svg>
    );
}

const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

const pencilId = memberId => 'edit-member-' + memberId;

export default function MembersTab() {
    const { familyMembers, payments, activeYear, loading, service } = useBillingData();
    const { showToast } = useToast();
    const readOnly = isYearReadOnly(activeYear);

    const [composerOpen, setComposerOpen] = useState(false);
    // The open dialog: { type: 'edit' | 'create' | 'move' | 'add' | 'contact-first' | 'remove', memberId }.
    const [dialog, setDialog] = useState(null);

    const headingRef = useRef(null);
    const addButtonRef = useRef(null);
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
            showToast('Member removed: ' + dialogMember.name);
        } catch (err) {
            showToast(err.message, { kind: 'failure' });
        }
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
                        message={<><strong>{dialogMember.name}</strong> is the household contact of {dialogGroup.phrase}. Pick another contact in Edit household; then you can move or remove {firstNameOf(dialogMember)}.</>}
                        confirmLabel="Edit household"
                        onConfirm={() => setDialog({ type: 'edit', memberId: dialog.memberId })}
                        onCancel={() => closeDialog()}
                    />
                    <ConfirmDialog
                        open={dialog.type === 'remove'}
                        title="Remove member"
                        message={<RemoveMessage member={dialogMember} group={dialogGroup} payments={payments || []} year={activeYear?.label} />}
                        confirmLabel="Remove"
                        destructive
                        onConfirm={executeRemove}
                        onCancel={() => closeDialog()}
                    />
                </>
            )}
        </div>
    );
}

/** What removeMember() does, in the wireframe's words (RD-09), with this member's own count. */
function RemoveMessage({ member, group, payments, year }) {
    const many = group.members.length > 1;
    const other = group.members.length === 2 ? group.members.find(m => m.id !== member.id) : null;
    const recorded = payments.filter(p => p.memberId === member.id && p.type !== 'reversal');
    const reversed = recorded.filter(p => p.reversed).length;
    const reversedNote = reversed === 0 ? '' : reversed === recorded.length ? ' (reversed)' : ' (' + reversed + ' reversed)';
    return (
        <>
            Remove <strong>{member.name}</strong>? They will be removed from every bill{many ? ' and from ' + group.phrase : ''}.
            {other ? ' ' + other.name + ' will then be an individual.' : ''}
            {' '}Removing a member also deletes any payments recorded against them—{firstNameOf(member)} has {recorded.length || 'none'} for {year}{reversedNote}.
            {' '}A member who has recorded payments should be kept (or the payments reversed first) rather than removed.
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
