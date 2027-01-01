/**
 * BillsTab — full CRUD for bills with member split toggles (#532, RD-07).
 * Port of renderBills() from main.js:1608.
 *
 * Nothing edits on a click on its text: the pencil edits a bill's name and
 * amount, Edit split its members, and the menu holds the rarer actions.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useBillingData } from '../../hooks/useBillingData.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import { isYearReadOnly } from '../../../lib/validation.js';
import { getBillAnnualAmount, getBillMonthlyAmount } from '../../../lib/calculations.js';
import { relevantCredits } from '../../../lib/year-end-review.js';
import EmptyState from '../../components/EmptyState.jsx';
import ActionMenu, { ActionMenuItem, ActionMenuSeparator } from '../../components/ActionMenu.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import BillAuditHistoryDialog from '../../components/BillAuditHistoryDialog.jsx';
import ServiceCreditDialog from '../../components/ServiceCreditDialog.jsx';
import CompanyLogo from '../../components/CompanyLogo.jsx';
import Dialog from '../../components/Dialog.jsx';
import Icon from '../../components/Icon.jsx';
import { MemberAvatar } from '../../components/MemberIdentity.jsx';

/** Avatars shown on a bill's split row before "+N". */
const STACK_SIZE = 4;

/** toFixed(2), so the figure is the one the calculations give, with thousands separators. */
const money = value => '$' + value.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',');
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

/** The host of a bill's website, as the card shows it; a value that is no URL is shown as stored. */
function siteName(website) {
    if (!website) return '';
    try {
        return new URL(website).hostname.replace(/^www\./, '') || website;
    } catch (_) {
        return website;
    }
}

export default function BillsTab() {
    const { bills, familyMembers, activeYear, loading, service, billingEvents, owedAdjustments } = useBillingData();
    const { showToast } = useToast();
    const readOnly = isYearReadOnly(activeYear);

    const [composerOpen, setComposerOpen] = useState(false);

    // Split expand
    const [expandedSplits, setExpandedSplits] = useState(new Set());

    // Delete confirmation
    const [deleteTarget, setDeleteTarget] = useState(null);

    // Frequency conversion dialog
    const [freqTarget, setFreqTarget] = useState(null);

    // Website edit dialog
    const [websiteTarget, setWebsiteTarget] = useState(null);
    const [websiteValue, setWebsiteValue] = useState('');
    const [websiteError, setWebsiteError] = useState('');

    // Audit history dialog
    const [historyTarget, setHistoryTarget] = useState(null);

    // Service Credit dialog (#321) — the bill being credited.
    const [creditTarget, setCreditTarget] = useState(null);

    const headingRef = useRef(null);
    const addButtonRef = useRef(null);
    // A removed bill takes the button that had focus with it.
    const focusHeading = useRef(false);
    useEffect(() => {
        if (deleteTarget || !focusHeading.current) return;
        focusHeading.current = false;
        if (!document.activeElement || document.activeElement === document.body) headingRef.current?.focus();
    });

    if (loading) return <p style={{ color: 'var(--color-text-muted)' }}>Loading…</p>;

    function closeComposer() {
        setComposerOpen(false);
        addButtonRef.current?.focus();
    }

    function onAdded(bill, frequency) {
        closeComposer();
        const freqLabel = frequency === 'annual' ? ' / year' : ' / month';
        showToast('Bill added: ' + bill.name + ' ($' + bill.amount.toFixed(2) + freqLabel + ')');
    }

    function toggleSplit(billId) {
        setExpandedSplits(prev => {
            const next = new Set(prev);
            if (next.has(billId)) next.delete(billId);
            else next.add(billId);
            return next;
        });
    }

    function handleToggleMember(billId, memberId) {
        service.toggleBillMember(billId, memberId);
    }

    function confirmDelete(bill) {
        setDeleteTarget(bill);
    }

    function executeDelete() {
        if (!deleteTarget) return;
        service.removeBill(deleteTarget.id);
        focusHeading.current = true;
        showToast('Bill removed: ' + deleteTarget.name);
        setDeleteTarget(null);
    }

    function openFrequencyConvert(bill) {
        setFreqTarget(bill);
    }

    function executeFrequencyConvert() {
        if (!freqTarget) return;
        const currentFreq = freqTarget.billingFrequency || 'monthly';
        const targetFreq = currentFreq === 'annual' ? 'monthly' : 'annual';
        const newAmount = currentFreq === 'annual'
            ? Math.round((freqTarget.amount / 12) * 100) / 100
            : Math.round((freqTarget.amount * 12) * 100) / 100;
        try {
            service.updateBill(freqTarget.id, { billingFrequency: targetFreq, amount: newAmount });
            showToast('Bill updated: ' + freqTarget.name + ' now $' + newAmount.toFixed(2) + (targetFreq === 'annual' ? ' / year' : ' / month'));
        } catch (err) {
            showToast(err.message, { kind: 'failure' });
        }
        setFreqTarget(null);
    }

    function openWebsiteEdit(bill) {
        setWebsiteTarget(bill);
        setWebsiteValue(bill.website || '');
        setWebsiteError('');
    }

    function saveWebsite() {
        if (!websiteTarget) return;
        const trimmed = websiteValue.trim();
        if (trimmed && !/^https?:\/\//i.test(trimmed)) {
            setWebsiteError('URL must start with http:// or https://');
            return;
        }
        try {
            service.updateBill(websiteTarget.id, { website: trimmed });
            showToast('Website updated for ' + websiteTarget.name);
        } catch (err) {
            setWebsiteError(err.message);
            return;
        }
        setWebsiteTarget(null);
        setWebsiteValue('');
        setWebsiteError('');
    }

    // What the listed bills cost a year, and how many members are on at least one.
    const annualTotal = bills.reduce((sum, bill) => sum + getBillAnnualAmount(bill), 0);
    const onABill = familyMembers.filter(m => bills.some(bill => bill.members.includes(m.id))).length;

    return (
        <div className="bills-tab">
            <div className="tab-header members-header">
                <div>
                    <h3 ref={headingRef} tabIndex={-1}>Bills</h3>
                    <p className="members-hint">
                        {bills.length === 0
                            ? 'No bills yet'
                            : count(bills.length, 'bill') + ' · ' + money(annualTotal) + ' a year'
                                + (onABill ? ' across ' + count(onABill, 'member') : '')
                                + (activeYear ? ' · ' + activeYear.label : '')}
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
                        {composerOpen ? '− Cancel' : <><Icon name="plus" />Add bill</>}
                    </button>
                )}
            </div>

            {composerOpen && !readOnly && (
                <BillComposer onAdd={data => service.addBill(data)} onAdded={onAdded} />
            )}

            {bills.length === 0 ? (
                <EmptyState
                    title="No bills yet"
                    message="Add bills and assign members to split costs."
                />
            ) : (
                <div className="bill-list">
                    {bills.map(bill => (
                        <BillCard
                            key={bill.id}
                            bill={bill}
                            familyMembers={familyMembers}
                            readOnly={readOnly}
                            onSave={fields => {
                                service.updateBill(bill.id, fields);
                                showToast('Bill updated');
                            }}
                            splitExpanded={expandedSplits.has(bill.id)}
                            onToggleSplit={() => toggleSplit(bill.id)}
                            onToggleMember={handleToggleMember}
                            onDelete={confirmDelete}
                            onConvertFrequency={openFrequencyConvert}
                            onEditWebsite={openWebsiteEdit}
                            onViewHistory={setHistoryTarget}
                            onIssueServiceCredit={setCreditTarget}
                            onUploadLogo={(billId, base64) => {
                                service.updateBill(billId, { logo: base64 });
                                showToast('Logo updated');
                            }}
                            onRemoveLogo={billId => {
                                service.updateBill(billId, { logo: '' });
                                showToast('Logo removed');
                            }}
                        />
                    ))}
                </div>
            )}

            <ConfirmDialog
                open={deleteTarget !== null}
                title="Remove bill"
                message={deleteTarget ? 'Remove ' + deleteTarget.name + '?' : ''}
                confirmLabel="Remove"
                destructive
                onConfirm={executeDelete}
                onCancel={() => setDeleteTarget(null)}
            >
                {deleteTarget && (
                    <VoidedCredits credits={relevantCredits(owedAdjustments, deleteTarget.id)} familyMembers={familyMembers} />
                )}
            </ConfirmDialog>

            {freqTarget && (() => {
                const currentFreq = freqTarget.billingFrequency || 'monthly';
                const targetFreq = currentFreq === 'annual' ? 'monthly' : 'annual';
                const newAmount = currentFreq === 'annual'
                    ? Math.round((freqTarget.amount / 12) * 100) / 100
                    : Math.round((freqTarget.amount * 12) * 100) / 100;
                return (
                    <ConfirmDialog
                        open={true}
                        title="Convert Billing Frequency"
                        message={
                            'Convert ' + freqTarget.name + ' from ' + currentFreq + ' to ' + targetFreq + ' billing. '
                            + 'The stored amount will change from $' + freqTarget.amount.toFixed(2) + ' to $' + newAmount.toFixed(2) + '. '
                            + 'All totals will be recalculated.'
                        }
                        confirmLabel={'Convert to ' + targetFreq}
                        onConfirm={executeFrequencyConvert}
                        onCancel={() => setFreqTarget(null)}
                    />
                );
            })()}

            {websiteTarget && (
                <Dialog
                    onClose={() => { setWebsiteTarget(null); setWebsiteError(''); }}
                    title={<>Edit Website for {websiteTarget.name}</>}
                    footer={(
                        <>
                            <button className="btn btn-sm btn-header-secondary" onClick={() => { setWebsiteTarget(null); setWebsiteError(''); }}>Cancel</button>
                            <button className="btn btn-sm btn-ink" onClick={saveWebsite}>Save Website</button>
                        </>
                    )}
                >
                    <div className="payment-dialog-fields">
                        <div className="payment-field-group">
                            <label htmlFor={'website-edit-' + websiteTarget.id}>Website URL</label>
                            <input
                                id={'website-edit-' + websiteTarget.id}
                                className="composer-input"
                                type="url"
                                placeholder="https://example.com"
                                value={websiteValue}
                                onChange={e => setWebsiteValue(e.target.value)}
                                autoFocus
                            />
                        </div>
                    </div>
                    {websiteError && <p className="composer-error">{websiteError}</p>}
                </Dialog>
            )}

            {historyTarget && (
                <BillAuditHistoryDialog
                    open
                    billId={historyTarget.id}
                    billName={historyTarget.name}
                    billingEvents={billingEvents || []}
                    onClose={() => setHistoryTarget(null)}
                />
            )}

            {creditTarget && (
                <ServiceCreditDialog
                    open
                    bill={creditTarget}
                    billMembers={familyMembers.filter(m => (creditTarget.members || []).includes(m.id))}
                    onSubmit={data => {
                        // Let errors propagate so the dialog shows the inline error and
                        // stays open; the success toast runs only when the record succeeded.
                        service.recordServiceCredit({ billId: creditTarget.id, ...data });
                        showToast('Service credit recorded for ' + creditTarget.name + '.');
                    }}
                    onClose={() => setCreditTarget(null)}
                />
            )}
        </div>
    );
}

/**
 * The Service Credits that removing the bill voids (#765), one row each; nothing when it has none.
 * Read from the live state on every render, by the selector `service.removeBill` voids by.
 */
function VoidedCredits({ credits, familyMembers }) {
    if (credits.length === 0) return null;
    const total = money(credits.reduce((sum, credit) => sum + (Number(credit.amount) || 0), 0));
    return (
        <>
            <p className="confirmation-message voided-credits-note">
                {credits.length === 1
                    ? 'Its active service credit of ' + total + ' will be voided.'
                    : 'Its ' + credits.length + ' active service credits, ' + total + ' in total, will be voided.'}
                {' What members owe may go up.'}
            </p>
            {/* Focusable, so the keyboard can scroll a long list. */}
            <ul className="voided-credits" aria-label="Service credits to be voided" tabIndex={0}>
                {credits.map(credit => (
                    <li key={credit.id}>
                        <span className="voided-credits-member">
                            {familyMembers.find(m => m.id === credit.memberId)?.name || 'Unknown member'}
                        </span>
                        <span className="voided-credits-amount">{money(Number(credit.amount) || 0)}</span>
                        {credit.reason && <span className="voided-credits-reason">{credit.reason}</span>}
                    </li>
                ))}
            </ul>
        </>
    );
}

/** Ties the service's refusal to the field it names; one about the year marks no field. */
const FIELD_ERRORS = { name: /^Bill name/, amount: /^Amount/, website: /^Website/ };
function fieldErrorProps(field, error, errorId) {
    return FIELD_ERRORS[field].test(error) ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
}

function BillComposer({ onAdd, onAdded }) {
    const [name, setName] = useState('');
    const [amount, setAmount] = useState('');
    const [frequency, setFrequency] = useState('monthly');
    const [website, setWebsite] = useState('');
    const [error, setError] = useState('');
    const errorId = useId();

    function submit(e) {
        e.preventDefault();
        setError('');
        let bill;
        try {
            bill = onAdd({ name, amount: parseFloat(amount), billingFrequency: frequency, website });
        } catch (err) {
            setError(err.message);
            return;
        }
        onAdded(bill, frequency);
    }

    const segment = (value, label) => (
        <button
            type="button"
            className={'frequency-option' + (frequency === value ? ' active' : '')}
            aria-pressed={frequency === value}
            onClick={() => setFrequency(value)}
        >{label}</button>
    );

    return (
        <form className="composer-card bill-composer" aria-label="Add bill" onSubmit={submit}>
            <div className="bill-composer-fields">
                <input
                    className="composer-input"
                    placeholder="Bill name"
                    aria-label="Bill name (required)"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    autoFocus
                    {...fieldErrorProps('name', error, errorId)}
                />
                <input
                    className="composer-input"
                    placeholder="Amount"
                    aria-label="Amount (required)"
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={amount}
                    onChange={e => setAmount(e.target.value)}
                    {...fieldErrorProps('amount', error, errorId)}
                />
                <div className="frequency-toggle" role="group" aria-label="Billing frequency">
                    {segment('monthly', 'Monthly')}
                    {segment('annual', 'Annual')}
                </div>
                <input
                    className="composer-input bill-composer-website"
                    placeholder="Website (optional)—https://…"
                    aria-label="Website (optional)"
                    value={website}
                    onChange={e => setWebsite(e.target.value)}
                    {...fieldErrorProps('website', error, errorId)}
                />
            </div>
            {error && <p className="composer-error" id={errorId} role="alert">{error}</p>}
            <div className="member-form-foot">
                <p className="members-hint">Name and amount are required. Assign members after adding.</p>
                <button type="submit" className="btn btn-sm btn-ink">Add bill</button>
            </div>
        </form>
    );
}

/** Inline edit of a bill's name and amount. Only what changed is saved, in one call. */
function BillDetailsForm({ bill, onSave, onDone }) {
    // What the form opened with: a field nobody touched is never sent.
    const [opened] = useState({ name: bill.name, amount: bill.amount });
    const [name, setName] = useState(String(opened.name || ''));
    const [amount, setAmount] = useState(String(opened.amount || ''));
    const [error, setError] = useState('');
    const errorId = useId();

    function submit(e) {
        e.preventDefault();
        setError('');
        const changed = {};
        if (name !== opened.name) changed.name = name;
        const parsed = parseFloat(amount);
        if (parsed !== opened.amount) changed.amount = parsed;
        try {
            if (Object.keys(changed).length > 0) onSave(changed);
        } catch (err) {
            setError(err.message);
            return;
        }
        onDone();
    }

    return (
        // noValidate: the service decides which amounts are accepted, not the step attribute.
        <form
            className="bill-edit"
            aria-label={'Edit ' + bill.name}
            onSubmit={submit}
            onKeyDown={e => { if (e.key === 'Escape') onDone(); }}
            noValidate
        >
            <div className="bill-edit-fields">
                <label className="member-field">
                    <span>Name</span>
                    <input
                        className="composer-input"
                        value={name}
                        onChange={e => setName(e.target.value)}
                        autoFocus
                        {...fieldErrorProps('name', error, errorId)}
                    />
                </label>
                <label className="member-field">
                    <span>{bill.billingFrequency === 'annual' ? 'Amount per year ($)' : 'Amount per month ($)'}</span>
                    <input
                        className="composer-input"
                        type="number"
                        step="0.01"
                        value={amount}
                        onChange={e => setAmount(e.target.value)}
                        {...fieldErrorProps('amount', error, errorId)}
                    />
                </label>
            </div>
            {error && <p className="composer-error" id={errorId} role="alert">{error}</p>}
            <div className="member-form-foot bill-edit-foot">
                <button type="button" className="btn btn-sm btn-tertiary" onClick={onDone}>Cancel</button>
                <button type="submit" className="btn btn-sm btn-ink">Save</button>
            </div>
        </form>
    );
}

function BillCard({
    bill, familyMembers, readOnly, onSave,
    splitExpanded, onToggleSplit, onToggleMember,
    onDelete, onConvertFrequency, onEditWebsite, onViewHistory, onIssueServiceCredit,
    onUploadLogo, onRemoveLogo
}) {
    const titleId = useId();
    const logoInputRef = useRef(null);
    const pencilRef = useRef(null);
    const [editing, setEditing] = useState(false);
    const wasEditing = useRef(false);
    useEffect(() => {
        if (wasEditing.current && !editing) pencilRef.current?.focus();
        wasEditing.current = editing;
    }, [editing]);

    const annualAmount = getBillAnnualAmount(bill);
    const isAnnual = bill.billingFrequency === 'annual';
    const memberCount = bill.members.length;
    const onBill = familyMembers.filter(m => bill.members.includes(m.id));
    const stack = onBill.slice(0, STACK_SIZE);
    const showForm = editing && !readOnly;

    const perPerson = memberCount > 0
        ? (isAnnual
            ? money(annualAmount / memberCount) + ' per person annually'
            : money(annualAmount / memberCount / 12) + ' per person monthly')
        : '';
    const splitSummary = memberCount > 0
        ? count(memberCount, 'member') + ' · ' + perPerson
        : 'No members assigned yet';
    const cadence = isAnnual
        ? 'Billed annually · monthly equivalent ≈ ' + money(getBillMonthlyAmount(bill))
        : 'Billed monthly · annualized ≈ ' + money(annualAmount);
    const site = siteName(bill.website);

    function handleLogoUpload(e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            // Compress and rasterize (handles SVG→PNG conversion too)
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                const maxSize = 200;
                let w = img.width, h = img.height;
                if (w > h) { if (w > maxSize) { h *= maxSize / w; w = maxSize; } }
                else { if (h > maxSize) { w *= maxSize / h; h = maxSize; } }
                canvas.width = w;
                canvas.height = h;
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                if (onUploadLogo) onUploadLogo(bill.id, canvas.toDataURL('image/png'));
            };
            img.src = event.target.result;
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    }

    const logo = <CompanyLogo logo={bill.logo} website={bill.website} name={bill.name} size={40} />;

    return (
        <section className="bill-card" aria-labelledby={titleId}>
            <div className={showForm ? 'bill-head bill-head--editing' : 'bill-head'}>
                <div className="bill-logo-cell" aria-hidden="true">{logo}</div>
                {showForm ? (
                    <>
                        <h4 className="visually-hidden" id={titleId}>{bill.name}</h4>
                        <BillDetailsForm bill={bill} onSave={onSave} onDone={() => setEditing(false)} />
                    </>
                ) : (
                    <>
                        <div className="bill-info">
                            <h4 className="bill-name" id={titleId}>{bill.name}</h4>
                            <div className="bill-meta">{site ? site + ' · ' + cadence : cadence}</div>
                        </div>
                        <div className="bill-amount">
                            {money(bill.amount)} <span>{isAnnual ? '/ year' : '/ month'}</span>
                        </div>
                        <div className="bill-card-actions">
                            {!readOnly && (
                                <button
                                    ref={pencilRef}
                                    type="button"
                                    className="icon-btn"
                                    aria-label={'Edit name or amount of ' + bill.name}
                                    title="Edit name or amount"
                                    onClick={() => setEditing(true)}
                                >
                                    <Icon name="pencil" />
                                </button>
                            )}
                            <ActionMenu label={'Actions for ' + bill.name} keyboard>
                                <ActionMenuItem onClick={() => onViewHistory(bill)}>
                                    <Icon name="history" />View history
                                </ActionMenuItem>
                                {!readOnly && onIssueServiceCredit && memberCount > 0 && (
                                    <ActionMenuItem onClick={() => onIssueServiceCredit(bill)}>
                                        <Icon name="receipt" />Issue service credit…
                                    </ActionMenuItem>
                                )}
                                {!readOnly && (
                                    <ActionMenuItem onClick={() => onConvertFrequency(bill)}>
                                        <Icon name="refresh" />{isAnnual ? 'Convert to monthly' : 'Convert to annual'}
                                    </ActionMenuItem>
                                )}
                                {!readOnly && (
                                    <ActionMenuItem onClick={() => onEditWebsite(bill)}>
                                        <Icon name="link" />{bill.website ? 'Edit website' : 'Add website'}
                                    </ActionMenuItem>
                                )}
                                {bill.website && /^https?:\/\//i.test(bill.website) && (
                                    <ActionMenuItem onClick={() => window.open(bill.website, '_blank', 'noopener,noreferrer')}>
                                        <Icon name="externalLink" />Open website
                                    </ActionMenuItem>
                                )}
                                {!readOnly && (
                                    <ActionMenuItem onClick={() => logoInputRef.current && logoInputRef.current.click()}>
                                        <Icon name="upload" />{bill.logo ? 'Replace logo' : 'Upload logo'}
                                    </ActionMenuItem>
                                )}
                                {!readOnly && bill.logo && (
                                    <ActionMenuItem onClick={() => onRemoveLogo && onRemoveLogo(bill.id)}>
                                        <Icon name="x" />Remove logo
                                    </ActionMenuItem>
                                )}
                                {!readOnly && <ActionMenuSeparator />}
                                {!readOnly && (
                                    <ActionMenuItem onClick={() => onDelete(bill)} danger>
                                        <Icon name="trash" />Remove bill…
                                    </ActionMenuItem>
                                )}
                            </ActionMenu>
                        </div>
                    </>
                )}
            </div>

            <div className="bill-split">
                {splitExpanded ? (
                    <strong className="bill-split-title">Split with</strong>
                ) : (
                    <>
                        {stack.length > 0 && (
                            <span className="bill-split-avatars" aria-hidden="true">
                                <span className="bill-avatar-stack">
                                    {stack.map(m => <span key={m.id} className="settlement-avatar"><MemberAvatar member={m} /></span>)}
                                </span>
                                {onBill.length > stack.length && <span className="bill-avatar-more">+{onBill.length - stack.length}</span>}
                            </span>
                        )}
                        <span className="bill-split-text">{splitSummary}</span>
                    </>
                )}
                {/* One button for both states, so focus stays on it. A year that closes
                    while the grid is open keeps the way to close it. */}
                {(!readOnly || splitExpanded) && (
                    <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        aria-expanded={splitExpanded}
                        aria-label={(splitExpanded ? 'Done editing the split of ' : 'Edit split of ') + bill.name}
                        onClick={onToggleSplit}
                    >
                        {splitExpanded ? 'Done' : 'Edit split'}
                    </button>
                )}
                {splitExpanded && (
                    <div className="bill-split-grid" role="group" aria-label={'Split ' + bill.name + ' with'}>
                        {familyMembers.map(member => (
                            <div key={member.id} className="checkbox-item">
                                <input
                                    type="checkbox"
                                    id={'bill-' + bill.id + '-' + member.id}
                                    checked={bill.members.includes(member.id)}
                                    disabled={readOnly}
                                    onChange={() => onToggleMember(bill.id, member.id)}
                                />
                                <label htmlFor={'bill-' + bill.id + '-' + member.id}>{member.name}</label>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/svg+xml"
                aria-label={'Logo file for ' + bill.name}
                style={{ display: 'none' }}
                onChange={handleLogoUpload}
            />
        </section>
    );
}
