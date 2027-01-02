/**
 * What keeps a member in the billing year (#764). `service.removeMember` refuses by
 * this, and the Members tab shows it, so the two cannot disagree.
 *
 * A row blocks when a total can still read it: a voided charge, credit or carried
 * balance, a cancelled refund and a fully reversed payment do not. Anything the app
 * does not recognise blocks.
 */
import { projectHouseholdMoney } from './household-money.js';

const KINDS = {
    payment: ['payment', 'payments'],
    usage_charge: ['usage charge', 'usage charges'],
    service_credit: ['service credit', 'service credits'],
    carry_opening: ['balance carried in from the year before', 'balances carried in from the year before'],
    refund: ['refund', 'refunds'],
    carry_forward: ['credit carried to the next year', 'credits carried to the next year'],
    other: ['other record', 'other records']
};

/** The lines of a household's carried balance that name this member; their details only when no line does. */
function linesNaming(seed, memberId) {
    const named = rows => (Array.isArray(rows) ? rows : []).filter(row => row && row.memberId === memberId);
    const lines = named(seed.items);
    return lines.length > 0 ? lines : (Array.isArray(seed.items) ? seed.items : []).flatMap(item => named(item?.detail));
}

const total = rows => rows.reduce((sum, row) => sum + (typeof row.amount === 'number' ? row.amount : NaN), 0);

function amountText(kind, amount) {
    if (!Number.isFinite(amount)) return 'amount unreadable';
    const text = '$' + Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return kind === 'carry_opening' ? text + (amount < 0 ? ' credit' : ' owed') : text;
}

/**
 * @param {{ familyMembers: Array, payments?: Array, owedAdjustments?: Array, creditAdjustments?: Array, activeYear?: Object }} state
 * @param {*} memberId
 * @returns {{ records: Array<{ label: string, amount: string }>, nextStep: string }|null} null when nothing blocks
 */
export function findRemovalBlock({ familyMembers, payments, owedAdjustments, creditAdjustments, activeYear }, memberId) {
    const mine = row => row && row.memberId === memberId;
    const found = new Map();
    const add = (kind, amount) => {
        const key = Object.hasOwn(KINDS, kind) ? kind : 'other';
        found.set(key, [...(found.get(key) || []), { amount }]);
    };

    const paymentRows = (payments || []).filter(mine);
    paymentRows.filter(row => row.type !== 'reversal' && !row.reversed).forEach(row => add('payment', row.amount));
    for (const row of owedAdjustments || []) {
        if (!row || row.status === 'voided') continue;
        if (mine(row)) { add(row.kind, row.amount); continue; }
        // The household's carried balance sits on its contact, but names each member's
        // lines; without that member the whole household's money is held.
        const lines = row.kind === 'carry_opening' ? linesNaming(row, memberId) : [];
        if (lines.length > 0) add('carry_opening', total(lines));
    }
    (creditAdjustments || []).filter(row => mine(row) && row.status !== 'cancelled').forEach(row => add(row.type, row.amount));

    const records = Object.keys(KINDS).filter(kind => found.has(kind)).map(kind => {
        const rows = found.get(kind);
        return { label: rows.length + ' ' + KINDS[kind][rows.length === 1 ? 0 : 1], amount: amountText(kind, total(rows)) };
    });
    // The money authority decides whether each reversal matches its payment.
    const matched = projectHouseholdMoney({ payments: paymentRows }, { id: memberId }).ok;
    if (!matched) records.push({ label: 'Payment records that do not match up', amount: '' });
    if (records.length === 0) return null;

    const member = (familyMembers || []).find(m => m.id === memberId);
    const first = String(member?.name || 'This member').trim().split(/\s+/)[0];
    const year = activeYear?.label || 'this year';
    if (!matched || [...found.keys()].some(kind => kind !== 'payment')) {
        const one = records.length === 1 && [...found.values()].flat().length === 1;
        return { records, nextStep: 'The app can’t undo ' + (one ? 'this record on its own' : 'all of these records on their own')
            + ', so ' + first + ' stays in ' + year + '.' };
    }
    // Payment history opens for an individual or a household's contact only.
    const linked = familyMembers.some(m => (m.linkedMembers || []).includes(memberId));
    return { records, nextStep: 'If the money did arrive, keep ' + first + ' in ' + year + '. If it was recorded by mistake, '
        + (linked ? 'take ' + first + ' out of the household in Edit household, then ' : '')
        + 'open ' + first + '’s card on the Dashboard, choose Payment history and reverse every payment. '
        + first + ' can be removed after that.' };
}
