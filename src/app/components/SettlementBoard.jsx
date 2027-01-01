/**
 * SettlementBoard — one card per household, its members listed as equal rows (#554).
 * Port of updateSummary() from main.js:1914.
 */
import { useState } from 'react';
import { calculateAnnualSummary, getHouseholdFinancials, getHouseholdRecordedRefund, isLinkedToAnyone } from '../../lib/calculations.js';
import { isActionableReview } from '../../lib/validation.js';
import { getInitials, getGravatarUrl, formatAnnualSummaryCurrency } from '../../lib/formatting.js';
import StatusBadge, { StatusGlyph } from './StatusBadge.jsx';
import ActionMenu, { ActionMenuItem, ActionMenuSeparator } from './ActionMenu.jsx';
import CompanyLogo from './CompanyLogo.jsx';
import { getHouseholdMemberIds, getHouseholdName } from '../../lib/household.js';
import Dialog from './Dialog.jsx';
import FinancialUnavailable from './FinancialUnavailable.jsx';
import { getHouseholdFinancialAvailability, FINANCIAL_UNAVAILABLE } from '../../lib/financial-availability.js';
import { useFinancialAccess } from '../hooks/useFinancialAccess.js';
import { projectHouseholdDisplay } from '../../lib/financial-display.js';

/** Avatar with Gravatar fallback: manual upload → Gravatar → initials. */
function MemberAvatar({ member }) {
    const [gravatarFailed, setGravatarFailed] = useState(false);
    if (member.avatar) {
        return <img src={member.avatar} alt={member.name} className="settlement-avatar-img" />;
    }
    const gravatarUrl = getGravatarUrl(member.email);
    if (gravatarUrl && !gravatarFailed) {
        return <img src={gravatarUrl} alt={member.name} className="settlement-avatar-img" onError={() => setGravatarFailed(true)} />;
    }
    return <span className="settlement-avatar-initials">{getInitials(member.name)}</span>;
}

/** First names as a phrase: "Ada", "Ada & Tobi", "Ada, Tobi & Zara". */
function joinFirstNames(members) {
    const names = members.map(m => String(m.name || '').trim().split(/\s+/)[0]);
    return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
}

/**
 * One member's own figures, read from the same authority as the household's.
 * Bill shares, payments, Service Credits and billed Usage Charges are recorded
 * per member, so they belong to the member's row. The carried opening balance
 * and Refunds / carry-forwards are household records that are merely stored
 * under the contact's id (ADR 0001, 0005), so they are left out here and listed
 * once for the household; on the contact's row they would read as that person's.
 */
function getMemberFinancials(member, source) {
    return getHouseholdFinancials({ ...member, linkedMembers: [] }, {
        ...source,
        creditAdjustments: [],
        owedAdjustments: source.owedAdjustments.filter(row => row?.kind !== 'carry_opening')
    });
}

/** Payment method options matching legacy main.js:5173 */
const PAYMENT_METHODS = [
    { value: 'cash', label: 'Cash' },
    { value: 'check', label: 'Check' },
    { value: 'venmo', label: 'Venmo' },
    { value: 'zelle', label: 'Zelle' },
    { value: 'paypal', label: 'PayPal' },
    { value: 'cashapp', label: 'Cash App' },
    { value: 'apple_cash', label: 'Apple Cash' },
    { value: 'bank_transfer', label: 'Bank Transfer' },
    { value: 'other', label: 'Other' }
];

/**
 * `disputes` is the dashboard's useDisputes() result: Review Requests only
 * (Refund Notices and Charge Notices are excluded by the hook). A household with
 * an open or in-review request on any of its members is marked on its card and
 * counted under the cross-cutting "Open review" filter (RD-03).
 *
 * @param {{ familyMembers: Array, bills: Array, payments: Array, disputes?: Array, readOnly: boolean, onRecordPayment?: function, onTextInvoice?: function, onEmailInvoice?: function, onGenerateShareLink?: function, onViewHistory?: function }} props
 */
export default function SettlementBoard({ familyMembers, bills, payments, creditAdjustments = [], reopenedAdjustmentIds = null, owedAdjustments = [], disputes = [], readOnly, onRecordPayment, onIssueRefund, onTextInvoice, onEmailInvoice, onGenerateShareLink, onManageShareLinks, onViewHistory, onAddCharge, onBillCharges, getFinancialAvailability, getFinancialSource }) {
    const [filter, setFilter] = useState('all');

    if (familyMembers.length === 0) return null;

    const summary = calculateAnnualSummary(familyMembers, bills.filter(bill => bill.members?.length && typeof bill.amount === 'number' && Number.isFinite(bill.amount)));
    const source = { familyMembers, bills, payments, creditAdjustments, owedAdjustments };

    // One card per household, keyed by its contact; an individual is a household of one.
    const mainMembers = familyMembers.filter(m => !isLinkedToAnyone(familyMembers, m.id));

    // Members with an open or in-review Review Request; a household is marked
    // when any of its members has one.
    const reviewMemberIds = new Set((disputes || []).filter(isActionableReview).map(d => String(d.memberId)));

    const rows = mainMembers.map(member => {
        const data = summary[member.id];
        if (!data) return null;

        const financials = getHouseholdFinancials(member, source, { reopenedAdjustmentIds });
        const display = projectHouseholdDisplay(source, member, { reopenedAdjustmentIds });
        const available = financials.ok !== false && display.ok;
        const payment = available ? display.P : undefined;

        // Members are listed in the order of the member list, not contact first, so
        // the order carries no rank.
        const memberIds = getHouseholdMemberIds(member);
        const householdMembers = familyMembers.filter(m => memberIds.includes(m.id) && summary[m.id]).map(m => ({
            member: m,
            bills: summary[m.id].bills,
            figures: available ? getMemberFinancials(m, source) : null
        }));

        // Household-grain credit (ADR 0001): Net Contribution = gross paid minus
        // recorded refunds/carry-forwards. Status, the collectable balance, and the
        // Record-Payment gate all derive from Net Contribution, so a refunded
        // household (net == owed) reads Settled, and a household pushed net-underpaid
        // shows an honest collectable balance instead of "Paid". The "Paid" box keeps
        // showing gross money received.
        //
        // ADR 0003 (#319): a refund whose member reported an active, unresolved
        // not_received is re-opened (its disposition excluded), so Net Contribution
        // rises back and the household's credit is owed again while the year is open.
        //
        // `owed` here is the fully-composed owed from getHouseholdFinancials: an active
        // service_credit (#321) LOWERS it, a billed Usage Charge / Charge Notice (#320)
        // RAISES it, and the carried opening balance (#322) adjusts it (credit −, charge
        // +). The card balance, status, credit, and Record-Payment gate all derive from
        // this adjusted figure (matching the dashboard Outstanding KPI), not just the
        // gross bill split. Deferred charges (#317) are excluded — they never raise owed.
        // It is also the "Owed" figure on the card, so owed, paid and balance agree; the
        // bill breakdown keeps each bill's own amount (Option B).
        const { owed, credit } = financials;
        const balance = financials.balance;
        const status = available ? statusOf(financials.cents) : 'unavailable';

        // Deferred Usage Charges (#317) — household-grain pending count/total.
        // These are NOT-YET-DUE and deliberately excluded from balance/status above.
        const pendingCount = owedAdjustments.filter(row => row && row.kind === 'usage_charge' && row.status === 'deferred'
            && memberIds.includes(row.memberId)).length;
        const pendingCharges = available ? { count: pendingCount, total: display.deferredCents } : { count: pendingCount };

        // Refunds of this household with an active not-received report (ADR 0003). The
        // caller's reopened set decides; a closed year passes none.
        // The amount is projected like every other figure here, so the pill agrees with
        // the credit the report re-opens. A malformed stored amount fails that projection
        // and leaves no total, so the pill then states the report without an amount.
        const reopenedRows = creditAdjustments.filter(row => row && reopenedAdjustmentIds?.has(row.id));
        const reopenedRefund = {
            has: getHouseholdRecordedRefund(member, reopenedRows).has,
            total: getHouseholdFinancials(member, { ...source, creditAdjustments: reopenedRows }).creditAdjustmentTotal
        };

        // Recorded for the household, not for one member; listed above the total.
        const adjustments = available ? { opening: display.O, disposed: display.R } : null;

        const openReview = memberIds.some(id => reviewMemberIds.has(String(id)));

        const many = householdMembers.length > 1;
        const firstNames = joinFirstNames(householdMembers.map(m => m.member));
        const householdName = many ? getHouseholdName(member, familyMembers) : '';
        const title = !many ? member.name : householdName ? householdName + ' household' : firstNames;
        const subtitle = !many ? 'Individual' : (householdName ? firstNames + ' \u00b7 ' : '') + householdMembers.length + ' members';
        const shared = { member, available, householdMembers, status, openReview, title, subtitle };
        return available
            ? { ...shared, owed, payment, balance, credit, pendingCharges, reopenedRefund, adjustments }
            : { ...shared, pendingCharges: { count: pendingCharges.count } };
    }).filter(Boolean);

    // Sort: outstanding → partial → settled → credit (mirrors main.js:1964)
    const sortOrder = { outstanding: 0, partial: 1, settled: 2, credit: 3 };
    rows.sort((a, b) => (sortOrder[a.status] || 0) - (sortOrder[b.status] || 0));

    // Filter counts
    // The four status chips partition All: a household holding a Credit is counted
    // and filterable like any other status (plans/ffb-wireframes.html, dashboard).
    // "Open review" is cross-cutting: it overlaps the status chips and is not part
    // of that partition (RD-03).
    const counts = { all: rows.length, outstanding: 0, partial: 0, settled: 0, credit: 0, review: 0 };
    rows.forEach(r => { if (counts[r.status] !== undefined) counts[r.status]++; });
    counts.review = rows.filter(r => r.openReview).length;

    // Count households of more than one member
    const linkedGroupCount = rows.filter(r => r.householdMembers.length > 1).length;
    const needsCorrectionCount = rows.filter(r => !r.available).length;

    const filtered = filter === 'all' ? rows
        : filter === 'review' ? rows.filter(r => r.openReview)
        : rows.filter(r => r.status === filter);

    // `glyph` names the StatusBadge glyph the chip carries before its label.
    const filters = [
        { key: 'all', label: 'All' },
        { key: 'outstanding', label: 'Outstanding', glyph: 'outstanding' },
        { key: 'partial', label: 'Partial', glyph: 'partial' },
        { key: 'settled', label: 'Settled', glyph: 'settled' },
        { key: 'credit', label: 'Credit', glyph: 'credit' },
        { key: 'review', label: 'Open review', glyph: 'review' }
    ];

    return (
        <div className="settlement-board">
            <div className="settlement-header">
                <h3 className="type-display">Settlement Board</h3>
                <div className="settlement-filters">
                    {filters.map(f => (
                        <button
                            key={f.key}
                            className={'settlement-filter-chip' + (filter === f.key ? ' active' : '')}
                            onClick={() => setFilter(f.key)}
                        >
                            {f.glyph && <StatusGlyph status={f.glyph} />}
                            {f.label} <span className="settlement-filter-count">{counts[f.key] ?? 0}</span>
                        </button>
                    ))}
                    {needsCorrectionCount > 0 && <span className="settlement-filter-info">Needs correction {needsCorrectionCount}</span>}
                    {linkedGroupCount > 0 && (
                        <span className="settlement-filter-info">Households {linkedGroupCount}</span>
                    )}
                </div>
            </div>

            <div className="settlement-rows">
                {filtered.length === 0 ? (
                    <p className="settlement-empty">No households match this filter.</p>
                ) : (
                    filtered.map(row => (
                        <HouseholdCard
                            key={row.member.id}
                            row={row}
                            getSource={() => getFinancialSource ? getFinancialSource() : source}
                            reopenedAdjustmentIds={reopenedAdjustmentIds}
                            getAvailability={() => getFinancialAvailability
                                ? getFinancialAvailability(row.member.id)
                                : getHouseholdFinancialAvailability({ familyMembers, bills, payments, creditAdjustments, owedAdjustments }, row.member.id, { reopenedAdjustmentIds })}
                            readOnly={readOnly}
                            onRecordPayment={onRecordPayment}
                            onTextInvoice={onTextInvoice}
                            onEmailInvoice={onEmailInvoice}
                            onGenerateShareLink={onGenerateShareLink}
                            onManageShareLinks={onManageShareLinks}
                            onViewHistory={onViewHistory}
                            onAddCharge={onAddCharge}
                            onBillCharges={onBillCharges}
                            onIssueRefund={onIssueRefund}
                        />
                    ))
                )}
            </div>
        </div>
    );
}

/**
 * Build a formula string showing how a bill split is calculated.
 * e.g. "$300.00 / month × 12 ÷ 8 members = $450.00" or "$1,200.00 / year ÷ 3 members = $400.00"
 */
function formatBillFormula(bill, annualShare) {
    const memberCount = bill.members.length;
    const divisorLabel = memberCount + ' ' + (memberCount === 1 ? 'member' : 'members');
    if (bill.billingFrequency === 'annual') {
        return formatAnnualSummaryCurrency(bill.amount) + ' / year \u00F7 ' + divisorLabel + ' = ' + formatAnnualSummaryCurrency(annualShare);
    }
    return formatAnnualSummaryCurrency(bill.amount) + ' / month \u00D7 12 \u00F7 ' + divisorLabel + ' = ' + formatAnnualSummaryCurrency(annualShare);
}

function formatBillFormulaShort(bill, annualShare) {
    const n = bill.members.length;
    const mem = n + ' mem';
    if (bill.billingFrequency === 'annual') {
        return formatAnnualSummaryCurrency(bill.amount) + '/yr \u00F7 ' + mem + ' = ' + formatAnnualSummaryCurrency(annualShare);
    }
    return formatAnnualSummaryCurrency(bill.amount) + '/mo \u00D7 12 \u00F7 ' + mem + ' = ' + formatAnnualSummaryCurrency(annualShare);
}

/** Bill breakdown row with responsive name/formula. */
function BillBreakdownRow({ bill, annualShare }) {
    return (
        <div className="settlement-breakdown-row">
            <span className="settlement-bill-name">
                <CompanyLogo logo={bill.logo} website={bill.website} name={bill.name} size={16} className="settlement-bill-logo" />
                <span className="settlement-bill-text">{bill.name}</span>
            </span>
            <span className="settlement-breakdown-formula settlement-formula-full">
                {formatBillFormula(bill, annualShare)}
            </span>
            <span className="settlement-breakdown-formula settlement-formula-short">
                {formatBillFormulaShort(bill, annualShare)}
            </span>
        </div>
    );
}

/** A labelled amount; the household header and the member rows use the same one. */
function Figure({ label, value, tone }) {
    return (
        <div className="settlement-summary-box">
            <span className="settlement-summary-label">{label}</span>
            <span className={'settlement-summary-value' + (tone ? ' settlement-summary-' + tone : '')}>{value}</span>
        </div>
    );
}

/** Payment status from checked cents, for a household and for a member alike. */
function statusOf({ balance, N }) {
    return balance > 0 ? (N > 0 ? 'partial' : 'outstanding') : balance < 0 ? 'credit' : 'settled';
}

/** Owed / Paid / Balance. `credit` is passed for a household only: a member never holds one (ADR 0001). */
function Figures({ owed, paid, balance, credit = 0 }) {
    return (
        <div className="settlement-summary-boxes">
            <Figure label="Owed" value={formatAnnualSummaryCurrency(owed)} />
            <Figure label="Paid" value={formatAnnualSummaryCurrency(paid)} />
            {credit > 0
                ? <Figure label="Credit" value={formatAnnualSummaryCurrency(credit)} tone="credit" />
                : <Figure label="Balance" value={balance > 0 ? formatAnnualSummaryCurrency(balance) : 'Paid'} tone={balance > 0 ? 'balance' : 'paid'} />}
        </div>
    );
}

/** A label and an amount, in a member's breakdown or at the foot of the card. */
function AmountLine({ label, value, className = '' }) {
    return (
        <div className={'settlement-breakdown-row' + (className ? ' ' + className : '')}>
            <span>{label}</span>
            <span className="settlement-amount">{value}</span>
        </div>
    );
}

/**
 * One member of a household. Every member gets this same row, whoever the contact is.
 * `solo` carries the card's own figures for a household of one, so its row can never
 * contradict its header (a Credit, a carried balance or a refund is that person's).
 */
function MemberRow({ row, solo, isContact, open, onToggle }) {
    const { member, bills, figures } = row;
    const shown = figures && figures.ok !== false;
    // Checked cents, like the household's pill, so the two can't round apart.
    const pending = shown ? figures.cents.deferredCents / 100 : 0;
    // A Credit is owned by the household (CONTEXT.md): a member who paid past their
    // own share reads Settled, never Credit.
    const rawStatus = shown ? statusOf(figures.cents) : null;
    const status = solo ? solo.status : rawStatus === 'credit' ? 'settled' : rawStatus;
    const billCount = bills.length + (bills.length === 1 ? ' bill' : ' bills');
    const adjusted = shown && (figures.serviceCreditTotal > 0 || figures.billedChargeTotal > 0);
    return (
        <li className="settlement-member-row">
            <div className="settlement-member-who">
                <div className="settlement-avatar" aria-hidden="true">
                    <MemberAvatar member={member} />
                </div>
                <div className="settlement-card-info">
                    <div className="settlement-member-name">
                        <strong>{member.name}</strong>
                        {isContact && <span className="household-contact-tag">Contact</span>}
                    </div>
                    {shown ? (
                        <button type="button" className="settlement-member-toggle" aria-expanded={open} onClick={onToggle}>
                            {billCount} {'\u00b7'} {open ? 'hide breakdown' : 'show breakdown'}
                            {' '}
                            <span className="visually-hidden">for {member.name}</span>
                            <span aria-hidden="true">{open ? ' \u25B4' : ' \u25BE'}</span>
                        </button>
                    ) : <span className="settlement-card-meta">{billCount}</span>}
                </div>
            </div>
            {shown && (solo
                ? <Figures owed={solo.owed} paid={solo.payment} balance={solo.balance} credit={solo.credit} />
                : <Figures owed={figures.owed} paid={figures.grossPaid} balance={figures.balance} />)}
            {figures && !shown && <span className="settlement-card-meta">{FINANCIAL_UNAVAILABLE}</span>}
            {shown && status && <div className="settlement-member-status"><StatusBadge status={status} /></div>}
            {shown && open && (
                <div className="settlement-breakdown">
                    {bills.length === 0
                        ? <p className="settlement-breakdown-empty">No bills assigned</p>
                        : bills.map(b => <BillBreakdownRow key={b.bill.id} bill={b.bill} annualShare={b.annualShare} />)}
                    <AmountLine className="settlement-breakdown-total" label={'Total (' + member.name + ')'} value={formatAnnualSummaryCurrency(figures.grossOwed)} />
                    {figures.serviceCreditTotal > 0 && <AmountLine label="Service credits" value={'\u2212' + formatAnnualSummaryCurrency(figures.serviceCreditTotal)} />}
                    {figures.billedChargeTotal > 0 && <AmountLine label="Usage charges billed" value={formatAnnualSummaryCurrency(figures.billedChargeTotal)} />}
                    {adjusted && <AmountLine className="settlement-breakdown-total" label={'Owed (' + member.name + ')'} value={formatAnnualSummaryCurrency(figures.owed)} />}
                    {pending > 0 && <AmountLine label="Pending usage charges, not yet billed" value={formatAnnualSummaryCurrency(pending)} />}
                </div>
            )}
        </li>
    );
}

/** Lucide "history" (ISC), inlined like the other icons. */
function HistoryIcon() {
    return (
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="14" height="14" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5M12 7v5l4 2" />
        </svg>
    );
}

/** Keep held household context visible while withholding money and financial entry points. */
function HouseholdCard({ row, getSource, reopenedAdjustmentIds, getAvailability, readOnly, onRecordPayment, onIssueRefund, onTextInvoice, onEmailInvoice, onGenerateShareLink, onManageShareLinks, onViewHistory, onAddCharge, onBillCharges }) {
    const [expanded, setExpanded] = useState(false);
    const [openBreakdowns, setOpenBreakdowns] = useState({});
    const [paymentOpen, setPaymentOpen] = useState(false);
    const [paymentAmount, setPaymentAmount] = useState('');
    const [paymentMethod, setPaymentMethod] = useState('cash');
    const [paymentNote, setPaymentNote] = useState('');
    const [paymentError, setPaymentError] = useState('');
    const [distribute, setDistribute] = useState(true);
    const [refundOpen, setRefundOpen] = useState(false);
    const [refundAmount, setRefundAmount] = useState('');
    const [refundMethod, setRefundMethod] = useState('venmo');
    const [refundReason, setRefundReason] = useState('');
    const [refundError, setRefundError] = useState('');

    const { member, available, householdMembers, owed, payment, balance, credit, status, pendingCharges, reopenedRefund, adjustments, openReview, title, subtitle } = row;
    const access = useFinancialAccess(getAvailability, member.id);
    const many = householdMembers.length > 1;
    const hasPendingCharges = pendingCharges && pendingCharges.count > 0;
    // The checked dollar alias is positive exactly when canonical balance cents
    // are positive; every outstanding cent offers the existing payment action.
    const showPaymentAction = !readOnly && available && balance > 0;
    // A household with a Credit can be refunded (#318), to its contact. While a refund
    // is reported not received the credit is that same money, so another refund waits
    // until the report is resolved (ADR 0003). The service's own cap only leaves the
    // reported amount out; it would still refund any other credit the household holds.
    const refundWithheld = available && reopenedRefund.has;
    const showRefundAction = !readOnly && available && credit > 0 && !refundWithheld;
    // The Adjust menu is left out when neither of its items applies.
    const showAddCharge = !readOnly && onAddCharge;
    const showBillCharges = available && !readOnly && onBillCharges && hasPendingCharges;

    // A household of one opens straight to its breakdown: its row repeats the header.
    const isBreakdownOpen = id => openBreakdowns[id] ?? !many;

    /** Prefill the existing credit; submission still rechecks live household availability. */
    function openRefund() {
        setRefundAmount(credit.toFixed(2));
        setRefundMethod('venmo');
        setRefundReason('');
        setRefundError('');
        setRefundOpen(true);
    }

    function cancelRefund() {
        setRefundOpen(false);
        setRefundAmount('');
        setRefundReason('');
        setRefundError('');
    }

    // A report that arrives while the form is open closes it for good, so resolving
    // the report cannot bring back an old amount and reason.
    if (refundOpen && refundWithheld) cancelRefund();

    /** Guard the existing refund parser/cap without changing its amount or eligibility rules. */
    function handleIssueRefund(e) {
        e.preventDefault();
        if (access.begin() === null || refundWithheld) return;
        setRefundError('');
        const amt = Math.round((parseFloat(refundAmount) || 0) * 100) / 100;
        if (!amt || amt <= 0) {
            setRefundError('Enter a valid amount.');
            return;
        }
        const source = getSource();
        const current = source.familyMembers.find(row => row.id === member.id);
        if (!current || isLinkedToAnyone(source.familyMembers, current.id)) { setRefundError(FINANCIAL_UNAVAILABLE); return; }
        const before = getHouseholdFinancials(current, source, { reopenedAdjustmentIds });
        // A prospective UI record is never persisted. Choose a fresh private id;
        // the service independently validates its actual finalized ledger entry.
        let id = 'refund-preview';
        while ((source.creditAdjustments || []).some(row => row && String(row.id) === id)) id += '_';
        const candidate = getHouseholdFinancials(current, { ...source,
            creditAdjustments: [...(source.creditAdjustments || []), { id, memberId: member.id, amount: amt, type: 'refund', status: 'recorded' }] }, { reopenedAdjustmentIds });
        if (!before.ok || !candidate.ok) { setRefundError(FINANCIAL_UNAVAILABLE); return; }
        if (before.cents.credit <= 0 || candidate.cents.balance > 0) {
            setRefundError('Refund cannot exceed the credit of ' + formatAnnualSummaryCurrency(before.credit) + '.');
            return;
        }
        if (!refundReason.trim()) {
            setRefundError('A reason is required.');
            return;
        }
        try {
            if (onIssueRefund) {
                onIssueRefund({ memberId: member.id, amount: amt, method: refundMethod, reason: refundReason.trim() });
            }
            cancelRefund();
        } catch (err) {
            setRefundError(err.message);
        }
    }

    /** Guard payment entry while preserving positive amounts and permitted overpayment. */
    function handleRecordPayment(e) {
        e.preventDefault();
        if (access.begin() === null) return;
        setPaymentError('');
        const amt = parseFloat(paymentAmount);
        if (!amt || amt <= 0) {
            setPaymentError('Enter a valid amount.');
            return;
        }
        try {
            if (onRecordPayment) {
                onRecordPayment({
                    memberId: member.id,
                    amount: amt,
                    method: paymentMethod,
                    note: paymentNote,
                    distribute: many && distribute
                });
            }
            setPaymentOpen(false);
            setPaymentAmount('');
            setPaymentMethod('cash');
            setPaymentNote('');
            setDistribute(true);
        } catch (err) {
            setPaymentError(err.message);
        }
    }

    function cancelPayment() {
        setPaymentOpen(false);
        setPaymentAmount('');
        setPaymentMethod('cash');
        setPaymentNote('');
        setPaymentError('');
        setDistribute(true);
    }

    return (
        <div role="region" aria-label={'Settlement for ' + title} className={'settlement-card settlement-card--' + status}>
            {/* The whole header toggles for a pointer; the button inside it is the
                keyboard and screen-reader control, and its click bubbles to this handler. */}
            <div className="settlement-card-main" onClick={() => setExpanded(!expanded)}>
                <div className="settlement-card-left">
                    <div className="settlement-avatars" aria-hidden="true">
                        {householdMembers.map(m => (
                            <div key={m.member.id} className="settlement-avatar"><MemberAvatar member={m.member} /></div>
                        ))}
                    </div>
                    <div className="settlement-card-info">
                        <strong className="settlement-card-title">{title}</strong>
                        <span className="settlement-card-meta">{subtitle}</span>
                        {available && hasPendingCharges && (
                            <span className="settlement-card-pill settlement-card-pill--pending" title="Deferred usage charges — not yet billed">
                                Pending charges: {formatAnnualSummaryCurrency(pendingCharges.total)}
                                {' '}
                                <span className="settlement-pending-count">
                                    ({pendingCharges.count} {pendingCharges.count === 1 ? 'charge' : 'charges'})
                                </span>
                            </span>
                        )}
                        {refundWithheld && (
                            <span className="settlement-card-pill settlement-card-pill--reopened">
                                <StatusGlyph status="credit" />
                                {reopenedRefund.total === undefined ? 'Refund' : formatAnnualSummaryCurrency(reopenedRefund.total) + ' refund'} reported not received
                            </span>
                        )}
                    </div>
                </div>
                <div className="settlement-card-figures">
                    {available ? <Figures owed={owed} paid={payment} balance={balance} credit={credit} /> : <FinancialUnavailable />}
                </div>
                <div className="settlement-card-status">
                    {available && <StatusBadge status={status} />}
                    {openReview && <StatusBadge status="review" />}
                </div>
                <button type="button" className="settlement-expand-toggle" aria-expanded={expanded}
                    aria-label={(expanded ? 'Hide details for ' : 'Details for ') + title}>
                    {expanded ? 'Hide details \u25B2' : 'Details \u25BC'}
                </button>
            </div>

            {/* ── Expanded Detail ─────────────────────────────── */}
            {expanded && (
                <div className="settlement-card-detail">
                    <ul className="settlement-member-list" aria-label={'Members of ' + title}>
                        {householdMembers.map(m => (
                            <MemberRow key={m.member.id} row={m} solo={many ? null : row} isContact={many && m.member.id === member.id}
                                open={isBreakdownOpen(m.member.id)}
                                onToggle={() => setOpenBreakdowns(prev => ({ ...prev, [m.member.id]: !isBreakdownOpen(m.member.id) }))} />
                        ))}
                    </ul>

                    {/* What belongs to the household rather than to a member, then the total */}
                    {available && adjustments.opening < 0 && (
                        <AmountLine label="Credit carried from last year, off what is owed" value={'\u2212' + formatAnnualSummaryCurrency(-adjustments.opening)} />
                    )}
                    {available && adjustments.opening > 0 && (
                        <AmountLine label="Balance carried from last year, added to what is owed" value={formatAnnualSummaryCurrency(adjustments.opening)} />
                    )}
                    {available && adjustments.disposed !== 0 && (
                        <AmountLine label="Refunded or carried forward, out of what was paid" value={formatAnnualSummaryCurrency(adjustments.disposed)} />
                    )}
                    {available && (many || adjustments.opening !== 0 || adjustments.disposed !== 0) && (
                        <AmountLine className="settlement-breakdown-grand-total"
                            label={many ? 'Household total \u00b7 ' + householdMembers.length + ' members' : 'Total'}
                            value={formatAnnualSummaryCurrency(owed) + ' owed \u00b7 ' + formatAnnualSummaryCurrency(payment) + ' paid \u00b7 '
                                + (credit > 0 ? formatAnnualSummaryCurrency(credit) + ' credit'
                                    : balance > 0 ? formatAnnualSummaryCurrency(balance) + ' balance' : 'settled')} />
                    )}

                    {!readOnly && refundWithheld && (
                        <p className="settlement-refund-withheld">
                            Issue Refund is not available while this household’s refund is reported not received. Resolve the report in Manage, under Refund Notices.
                        </p>
                    )}

                    {/* Actions — the state's primary, the Send and Adjust menus, then history */}
                    <div className="settlement-detail-actions">
                        {showPaymentAction && (
                            <button
                                className="btn btn-primary btn-sm"
                                onClick={() => setPaymentOpen(true)}
                            >
                                Record Payment
                            </button>
                        )}
                        {showRefundAction && (
                            <button
                                className="btn btn-primary btn-sm"
                                onClick={openRefund}
                            >
                                Issue Refund
                            </button>
                        )}
                        <ActionMenu label={'Send to ' + title} triggerText="Send">
                            {available && <ActionMenuItem onClick={() => onEmailInvoice && onEmailInvoice(member.id, balance <= 0)}>
                                Email invoice…
                            </ActionMenuItem>}
                            {available && member.phone && <ActionMenuItem onClick={() => onTextInvoice && onTextInvoice(member.id)}>
                                Text invoice…
                            </ActionMenuItem>}
                            {available && <ActionMenuSeparator />}
                            {available && <ActionMenuItem onClick={() => onGenerateShareLink && onGenerateShareLink(member.id)}>
                                New share link…
                            </ActionMenuItem>}
                            <ActionMenuItem onClick={() => onManageShareLinks && onManageShareLinks(member.id)}>
                                Manage share links…
                            </ActionMenuItem>
                        </ActionMenu>
                        {(showAddCharge || showBillCharges) && (
                            <ActionMenu label={'Adjust ' + title} triggerText="Adjust">
                                {showAddCharge && <ActionMenuItem onClick={() => onAddCharge(member.id)}>
                                    Add usage charge…
                                </ActionMenuItem>}
                                {showBillCharges && <ActionMenuItem onClick={() => onBillCharges(member.id)}
                                    title="Off-cycle-bill this household's deferred charges as a single Charge Notice">
                                    Bill charges · {formatAnnualSummaryCurrency(pendingCharges.total)}
                                </ActionMenuItem>}
                                <ActionMenuSeparator />
                                <div className="action-menu-note" role="presentation">Service credits are issued from the bill (Manage → Bills).</div>
                            </ActionMenu>
                        )}
                        <button
                            className="btn btn-tertiary btn-sm"
                            onClick={() => onViewHistory && onViewHistory(member.id)}
                        >
                            <HistoryIcon />
                            Payment history
                        </button>
                    </div>
                </div>
            )}

            {paymentOpen && available && (
                <Dialog
                    onClose={cancelPayment}
                    title="Record Payment"
                    onSubmit={handleRecordPayment}
                    footer={(
                        <>
                            <button type="button" className="btn btn-sm btn-header-secondary" onClick={cancelPayment}>Cancel</button>
                            <button type="submit" className="btn btn-sm btn-ink">Save Payment</button>
                        </>
                    )}
                >
                    <p className="payment-dialog-for">
                        For: <strong>{title}</strong>
                        {balance > 0 && (
                            <span className="payment-dialog-balance">
                                {' '}(Balance: {formatAnnualSummaryCurrency(balance)})
                            </span>
                        )}
                    </p>
                    <div className="payment-dialog-fields">
                        <div className="payment-field-group">
                            <label htmlFor={'pay-amount-' + member.id}>Amount ($)</label>
                            <input
                                id={'pay-amount-' + member.id}
                                className="composer-input"
                                type="number"
                                step="0.01"
                                min="0.01"
                                placeholder="0.00"
                                value={paymentAmount}
                                onChange={e => setPaymentAmount(e.target.value)}
                                autoFocus
                            />
                        </div>
                        <div className="payment-field-group">
                            <label htmlFor={'pay-method-' + member.id}>Method</label>
                            <select
                                id={'pay-method-' + member.id}
                                className="composer-input"
                                value={paymentMethod}
                                onChange={e => setPaymentMethod(e.target.value)}
                            >
                                {PAYMENT_METHODS.map(m => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                        </div>
                        <div className="payment-field-group">
                            <label htmlFor={'pay-note-' + member.id}>Note (optional)</label>
                            <input
                                id={'pay-note-' + member.id}
                                className="composer-input"
                                type="text"
                                placeholder="e.g., Q1 payment"
                                value={paymentNote}
                                onChange={e => setPaymentNote(e.target.value)}
                            />
                        </div>
                    </div>
                    {many && (
                        <div className="checkbox-item payment-distribute-option">
                            <input
                                type="checkbox"
                                id={'pay-distribute-' + member.id}
                                checked={distribute}
                                onChange={e => setDistribute(e.target.checked)}
                            />
                            <label htmlFor={'pay-distribute-' + member.id}>
                                Distribute across household proportionally
                            </label>
                        </div>
                    )}
                    {paymentError && <p className="composer-error">{paymentError}</p>}
                </Dialog>
            )}

            {refundOpen && available && (
                <Dialog
                    onClose={cancelRefund}
                    title="Issue Refund"
                    onSubmit={handleIssueRefund}
                    footer={(
                        <>
                            <button type="button" className="btn btn-sm btn-header-secondary" onClick={cancelRefund}>Cancel</button>
                            <button type="submit" className="btn btn-sm btn-ink">Save Refund</button>
                        </>
                    )}
                >
                    <p className="payment-dialog-for">
                        For: <strong>{title}</strong>
                        <span className="payment-dialog-balance">
                            {' '}(Credit: {formatAnnualSummaryCurrency(credit)})
                        </span>
                    </p>
                    <div className="payment-dialog-fields">
                        <div className="payment-field-group">
                            <label htmlFor={'refund-amount-' + member.id}>Refund amount ($)</label>
                            <input
                                id={'refund-amount-' + member.id}
                                className="composer-input"
                                type="number"
                                step="0.01"
                                min="0.01"
                                max={credit.toFixed(2)}
                                placeholder="0.00"
                                value={refundAmount}
                                onChange={e => setRefundAmount(e.target.value)}
                                autoFocus
                            />
                        </div>
                        <div className="payment-field-group">
                            <label htmlFor={'refund-method-' + member.id}>Method</label>
                            <select
                                id={'refund-method-' + member.id}
                                className="composer-input"
                                value={refundMethod}
                                onChange={e => setRefundMethod(e.target.value)}
                            >
                                {PAYMENT_METHODS.map(m => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                        </div>
                        <div className="payment-field-group">
                            <label htmlFor={'refund-reason-' + member.id}>Reason</label>
                            <input
                                id={'refund-reason-' + member.id}
                                className="composer-input"
                                type="text"
                                placeholder="e.g., Returned Q1 overpayment"
                                value={refundReason}
                                onChange={e => setRefundReason(e.target.value)}
                            />
                        </div>
                    </div>
                    {refundError && <p className="composer-error">{refundError}</p>}
                </Dialog>
            )}
        </div>
    );
}
