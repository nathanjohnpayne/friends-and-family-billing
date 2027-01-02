/**
 * ADR 0010 source-domain authority. No IO or source mutation.
 * All monetary output is safe integer cents. A held household returns diagnostics
 * and no money; sibling households can still be assessed. Source records are never
 * changed. Artifact admission and coherent caller activation are separate gates.
 */
import { MoneyIntegrityError, rational, exactNumber, multiplyExact, divideExact,
    sumExact, quantizeDollarsToCents, allocateCents } from './money.mjs';

const hundred = rational(100n);
const exact = exactNumber;
const sum = sumExact;
const q = quantizeDollarsToCents;
/** Detach nested snapshot metadata without sharing mutable source objects. */
const clone = value => structuredClone(value);
/** Retain the primary/linked id order used by existing household calculations. */
const idsFor = member => [member.id, ...(member.linkedMembers || [])];
/** Describe a private source type without copying the source money value. */
const observedType = value => value === null ? 'null' : typeof value;

/** Throw source-bound integrity evidence; never retain a raw money value. */
function fail(code, recordId, component, field, value, message) {
    const error = new MoneyIntegrityError(code, message);
    error.source = { recordId, component, field, observedType: observedType(value) };
    throw error;
}

/** Canonicalize an immutable source id, preserving case; reject missing ids. */
function key(value, component, field = 'id') {
    if (!((typeof value === 'string' && value.trim()) || Number.isSafeInteger(value))) {
        fail('INVALID_ID', value, component, field, value, 'Missing or ambiguous source id');
    }
    return String(value);
}

/** Integer arithmetic also fails closed if composition exceeds safe cents. */
function integerSum(...values) {
    return q(rational(values.reduce((total, value) => total + BigInt(value), 0n), 100n));
}

/** Sum integer cents as bigint and floor at zero before safe Number conversion. */
function nonnegativeSum(...values) {
    const total = values.reduce((value, next) => value + BigInt(next), 0n);
    return q(rational(total < 0n ? 0n : total, 100n));
}

/** Convert assigned cents to stored Number dollars only when cents round-trip. */
export function snapshotDollars(cents, recordId) {
    const value = cents / 100;
    if (toExactCents(value) !== cents) {
        fail('UNSAFE_CENTS', recordId, 'carry', 'amount', value,
            'Dollar snapshot cannot preserve the assigned integer cents');
    }
    return value === 0 ? 0 : value;
}

/** Exact replacement for the legacy review toCents edge; no epsilon or coercion. */
export function toExactCents(value) { return q(exact(value)); }

/** Same review binding fields; monetary comparison uses the exact edge. */
export function snapshotExactCredit(record) {
    return { memberId: record.memberId, amountCents: toExactCents(record.amount),
        incurredDate: record.incurredDate ?? null, reason: record.reason ?? null,
        createdAt: record.createdAt ?? null, status: record.status };
}

/**
 * Select raw source records under the existing household/status/reopening rules.
 * Retains private record references and bill assignment counts, without validating
 * or converting amounts. Each component is later validated before arithmetic.
 */
function admit(source, member, reopened) {
    const ids = idsFor(member);
    const belongs = row => row && ids.includes(row.memberId);
    // calculateAnnualSummary admits through object keys, then getHouseholdFinancials
    // iterates primary/linked ids. Preserve both repeated bill assignments and the
    // full assigned-member denominator, including ids absent from familyMembers.
    const present = new Set((source.familyMembers || []).map(row => String(row.id)));
    const bills = (source.bills || []).flatMap(bill => {
        if (!bill.members?.length) return [];
        const count = bill.members.reduce((total, id) => total + (present.has(String(id))
            ? ids.filter(householdId => String(householdId) === String(id)).length : 0), 0);
        return count ? [{ record: bill, count }] : [];
    });
    const owed = (source.owedAdjustments || []).filter(belongs);
    return { bills,
        S: owed.filter(row => row.kind === 'service_credit' && row.status === 'active'),
        O: owed.filter(row => row.kind === 'carry_opening' && row.status !== 'voided'),
        P: (source.payments || []).filter(belongs),
        R: (source.creditAdjustments || []).filter(row => belongs(row)
            && row.status !== 'cancelled' && !reopened?.has(row.id)),
        B: owed.filter(row => row.kind === 'usage_charge' && row.status === 'billed'),
        deferred: owed.filter(row => row.kind === 'usage_charge' && row.status === 'deferred') };
}

/**
 * Collect all invalid admitted money fields and S/B domain guards before money
 * projection. Nested O diagnostics retain both the earlier source id and the
 * containing seed/path, allowing correction without publishing raw money values.
 * @returns {Array<Object>} Private causes; no partial component authority.
 */
function sourceHolds(rows, householdId) {
    const holds = [];
    /** Append one invalid-field cause, retaining only type and source provenance. */
    const check = (row, component, field = 'amount', recordId = row?.id, positive = false, provenance = {}) => {
        const value = row?.[field];
        const finite = typeof value === 'number' && Number.isFinite(value);
        if (!finite || (positive && value <= 0)) holds.push({ householdId, recordId, ...provenance,
            component, field, observedType: observedType(value),
            code: finite ? 'INVALID_DOMAIN' : 'INVALID_NUMBER',
            message: finite ? 'Non-positive source was silently dropped by the legacy guard'
                : 'Admitted money field must be an actual finite Number' });
    };
    rows.bills.forEach(({ record }) => check(record, 'G'));
    for (const component of ['S', 'O', 'P', 'R', 'B', 'deferred']) {
        rows[component].forEach(row => {
            check(row, component, 'amount', row.id, component === 'S' || component === 'B');
            if (component !== 'O') return;
            Array.from(Array.isArray(row.items) ? row.items : []).forEach((item, index) => {
                const itemId = item?.sourceId ?? String(row.id) + '.items[' + index + ']';
                const itemPath = 'items[' + index + ']';
                check(item, 'O', 'amount', itemId, false, { parentRecordId: row.id,
                    sourcePath: itemPath + '.amount',
                    ...(typeof item?.kind === 'string' ? { sourceKind: item.kind } : {}) });
                Array.from(Array.isArray(item?.detail) ? item.detail : []).forEach((detail, detailIndex) =>
                    check(detail, 'O', 'amount', detail?.sourceId ?? itemId + '.detail[' + detailIndex + ']', false,
                        { parentRecordId: row.id, parentItemSourceId: itemId,
                            sourcePath: itemPath + '.detail[' + detailIndex + '].amount',
                            ...(typeof detail?.kind === 'string' ? { sourceKind: detail.kind } : {}) }));
            });
        });
    }
    return holds;
}

/**
 * Allocate rows of exact rational dollars to an inherited integer-cent target.
 * Keep private metadata, never mutate source rows, and attach component/id evidence
 * when the generic cent allocator rejects identities or feasibility.
 */
function allocate(rows, target, component) {
    try {
        const assigned = allocateCents(rows.map(row => ({ id: row.tieKey ?? row.id,
            exactCents: multiplyExact(row.value, hundred) })), target);
        return rows.map((row, index) => ({ ...row, cents: assigned[index].cents }));
    } catch (error) {
        if (!(error instanceof MoneyIntegrityError)) throw error;
        error.source = { recordId: rows.map(row => row.id), component, field: 'id/amount',
            observedType: 'projection', ...error.source };
        throw error;
    }
}

/** Wrap admitted records as canonical ids and exact dollars, retaining provenance. */
function rawRows(records, component, idField = 'id') {
    return records.map(record => ({ id: key(record[idField], component, idField),
        value: exact(record.amount), record }));
}

/** Reject canonical-id collisions within one declared component or parent. */
function uniqueRows(rows, component) {
    const seen = new Set();
    rows.forEach(row => {
        if (seen.has(row.id)) fail('DUPLICATE_ID', row.id, component, 'id', row.id, 'Ambiguous source id');
        seen.add(row.id);
    });
}

/** Sum exact record dollars, quantize the component once, then allocate its cents. */
function projectRecords(records, component) {
    const rows = rawRows(records, component);
    const cents = q(sum(rows.map(row => row.value)));
    return { cents, rows: allocate(rows, cents, component) };
}

/**
 * Group a complete disjoint cover of validated child ids under a cent target.
 * Derive exact dollars, JSON identity and minimum-id ties from children; validate
 * both group and inherited child feasibility without inventing stored group data.
 */
function groupRows(rows, groups, target, component) {
    uniqueRows(rows, component);
    const byId = new Map(rows.map(row => [row.id, row]));
    const used = new Set();
    const parents = groups.map(ids => {
        if (!Array.isArray(ids) || !ids.length) {
            fail('INVALID_PROVENANCE', ids, component, 'groups', ids, 'Groups must be nonempty id lists');
        }
        const children = ids.map(id => {
            const canonical = key(id, component, 'sourceId');
            if (!byId.has(canonical) || used.has(canonical)) {
                fail('INVALID_PROVENANCE', id, component, 'groups', id, 'Duplicate or foreign constituent id');
            }
            used.add(canonical);
            return byId.get(canonical);
        });
        const sortedIds = children.map(row => row.id).sort();
        return { id: JSON.stringify(sortedIds), tieKey: sortedIds[0], sourceIds: sortedIds,
            value: sum(children.map(row => row.value)), children };
    });
    if (used.size !== rows.length) {
        fail('INVALID_PROVENANCE', rows.filter(row => !used.has(row.id)).map(row => row.id),
            component, 'groups', groups, 'Groups must cover the entire declared parent');
    }
    return allocate(parents, target, component).map(parent => ({ ...parent,
        children: allocate(parent.children, parent.cents, component) }));
}

/** Preserve the existing bill/reason Service Credit groups and allocate S cents. */
function projectGroups(records) {
    const rows = rawRows(records, 'S');
    const groups = new Map();
    rows.forEach(row => {
        const group = String(row.record.billId) + '|' + (row.record.reason || '');
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(row.id);
    });
    const cents = q(sum(rows.map(row => row.value)));
    return { cents, rows: groupRows(rows, [...groups.values()], cents, 'S') };
}

/**
 * Validate claimed reversals by source link and exact opposite dollar amounts.
 * Preserve each pair's opposite projected cents before allocating remaining P;
 * public visibility retains the legacy predicate after malformed-claim checks.
 */
function projectPayments(records) {
    const rows = rawRows(records, 'P');
    const cents = q(sum(rows.map(row => row.value)));
    // Validate all ids before resolving links, including canonical string collisions.
    uniqueRows(rows, 'P');
    const byId = new Map(rows.map(row => [row.id, row]));
    const pairs = new Map();
    const invalid = (row, field = 'reversesPaymentId') => fail('INVALID_REVERSAL', row.record.id, 'P',
        field, row.record[field], 'Malformed or unmatched reversal');
    rows.forEach(row => {
        const record = row.record;
        // Legacy public writers treat truthy markers as a reversal claim. A
        // non-boolean truthy marker cannot silently hide an unpaired payment.
        if (record.reversed && record.reversed !== true) invalid(row, 'reversed');
        if (record.type !== 'reversal' && record.reversesPaymentId === undefined) return;
        if (record.type !== 'reversal') invalid(row);
        let originalId;
        try { originalId = key(record.reversesPaymentId, 'P', 'reversesPaymentId'); }
        catch (error) {
            if (!(error instanceof MoneyIntegrityError)) throw error;
            invalid(row);
        }
        const original = byId.get(originalId);
        if (!original || original === row || original.record.type === 'reversal'
            || original.record.reversed !== true || original.record.memberId !== record.memberId
            || pairs.has(original.id) || sum([original.value, row.value]).numerator !== 0n) invalid(row);
        pairs.set(original.id, row);
    });
    rows.forEach(row => { if (row.record.reversed === true && !pairs.has(row.id)) invalid(row, 'reversed'); });
    const paired = new Map();
    pairs.forEach((reversal, originalId) => {
        const original = byId.get(originalId);
        paired.set(originalId, q(original.value));
        paired.set(reversal.id, -q(original.value) || 0);
    });
    const remaining = allocate(rows.filter(row => !paired.has(row.id)), cents, 'P');
    const assigned = new Map(remaining.map(row => [row.id, row.cents]));
    return { cents, rows: rows.map(row => ({ ...row,
        cents: paired.has(row.id) ? paired.get(row.id) : assigned.get(row.id),
        publicVisible: row.record.type !== 'reversal' && !row.record.reversed })) };
}

/**
 * Validate and allocate O through seed -> item -> non-additive credit detail.
 * Require canonical-cent conservation, exact inherited-target feasibility and
 * household provenance; legacy seeds without items stay opaque. The same checks
 * validate finalized generated seeds before any carry snapshot can be returned.
 */
function projectOpening(records, householdIds, detailGroups) {
    const seeds = rawRows(records, 'O');
    const cents = q(sum(seeds.map(row => row.value)));
    /** Compare canonical cents, permitting legacy raw rational parent residue. */
    const ensureParent = (parent, children) => {
        if (q(sum(children.map(row => row.value))) !== q(parent.value)) {
            fail('PARENT_MISMATCH', parent.id, 'O', 'amount', parent.record.amount,
                'Canonical-cent parent/child totals disagree');
        }
    };
    /** Keep an attributed opening line within its declared household. */
    const attribution = (record, fallback) => {
        const id = record.memberId ?? fallback;
        if (id !== null && !householdIds.includes(id)) {
            fail('INVALID_PROVENANCE', record.sourceId, 'O', 'memberId', id,
                'Opening line belongs to another household');
        }
    };
    const usedGroups = new Set();
    const rows = allocate(seeds, cents, 'O').map(seed => {
        if (seed.record.items === undefined) return { ...seed, opaque: true };
        if (!Array.isArray(seed.record.items)) {
            fail('INVALID_PROVENANCE', seed.id, 'O', 'items', seed.record.items, 'Items must be an array');
        }
        const items = rawRows(seed.record.items, 'O', 'sourceId');
        ensureParent(seed, items);
        return { ...seed, items: allocate(items, seed.cents, 'O').map(item => {
            attribution(item.record, seed.record.memberId);
            if (item.record.kind !== 'credit') return item;
            if (!Array.isArray(item.record.detail)) {
                fail('INVALID_PROVENANCE', item.id, 'O', 'detail', item.record.detail, 'Credit detail must be an array');
            }
            const detail = item.record.detail.map(record => {
                attribution(record, null);
                let id = record.sourceId;
                if (id === undefined && ['unused', 'remainder', 'applied'].includes(record.kind)) {
                    id = JSON.stringify([seed.id, item.id, record.kind]);
                }
                return { id: key(id, 'O', 'sourceId'), value: exact(record.amount), record };
            });
            ensureParent(item, detail);
            const options = detailGroups.filter(group => String(group.seedId) === seed.id
                && String(group.itemSourceId) === item.id);
            if (options.length > 1) {
                fail('INVALID_PROVENANCE', item.id, 'O', 'groups', options, 'Duplicate parent group declaration');
            }
            if (options.length) usedGroups.add(options[0]);
            return { ...item, detail: options.length
                ? groupRows(detail, options[0].groups, item.cents, 'O')
                : allocate(detail, item.cents, 'O') };
        }) };
    });
    if (usedGroups.size !== detailGroups.length) {
        fail('INVALID_PROVENANCE', detailGroups.filter(group => !usedGroups.has(group)).map(group => group.itemSourceId),
            'O', 'groups', detailGroups, 'Unknown declared credit-detail parent');
    }
    return { cents, rows };
}

/**
 * Project a complete current OR proposed post-mutation raw snapshot. Candidate
 * caps compare this result, never q(request) or old component + rounded request.
 * This function imposes no payment request amount ceiling and performs no writes.
 */
export function projectHouseholdMoney(source, member, { reopenedAdjustmentIds = null, detailGroups = [] } = {}) {
    const householdId = member.id;
    try {
        const admitted = admit(source, member, reopenedAdjustmentIds);
        const holds = sourceHolds(admitted, householdId);
        if (holds.length) return { ok: false, householdId, holds };
        const bills = admitted.bills.map(({ record, count }) => ({ id: key(record.id, 'G'), record,
            value: divideExact(multiplyExact(exact(record.amount), rational(BigInt(count)
                * (record.billingFrequency === 'annual' ? 1n : 12n))), rational(BigInt(record.members.length))) }));
        const G = q(sum(bills.map(row => row.value)));
        const service = projectGroups(admitted.S);
        const opening = projectOpening(admitted.O, idsFor(member), detailGroups);
        const payment = projectPayments(admitted.P);
        const disposition = projectRecords(admitted.R, 'R');
        const billed = projectRecords(admitted.B, 'B');
        const deferred = projectRecords(admitted.deferred, 'deferred');
        const S = service.cents, O = opening.cents, P = payment.cents, R = disposition.cents, B = billed.cents;
        const N = integerSum(P, -R);
        // #688: a carried-in credit I is money in the year it arrives. Charges are
        // A + B and contributed money is N + I, so balance = A + B − N − I. The
        // displayed owed keeps the applied part min(I, A) on the bills side
        // (invoice = A − min(I, A)); the unused part U sits with the money.
        const I = Math.max(0, -O), Q = Math.max(0, O);
        const A = nonnegativeSum(G, -S, Q);
        // A seed stamped by a pre-#688 reviewed rollover already sent its unused
        // remainder to the next year without a disposition record: never count it again.
        const legacyCarried = admitted.O.some(row => row.carriedForwardTo != null);
        const U = legacyCarried ? 0 : nonnegativeSum(I, -A);
        const invoice = nonnegativeSum(G, -S, O);
        const owed = integerSum(invoice, B);
        const charges = integerSum(A, B);
        const contributed = integerSum(N, I, legacyCarried ? -nonnegativeSum(I, -A) : 0);
        const balance = integerSum(charges, -contributed);
        const credit = Math.max(0, -balance);
        // Rationals and record references are private and never escape this edge.
        /** Strip exact rationals/raw references while retaining private keys/cents. */
        const clean = row => ({ id: row.id, cents: row.cents,
            ...(row.sourceIds ? { sourceIds: [...row.sourceIds] } : {}),
            ...(row.publicVisible !== undefined ? { publicVisible: row.publicVisible } : {}),
            ...(row.opaque ? { opaque: true } : {}),
            ...Object.fromEntries(['items', 'detail', 'children'].filter(field => row[field])
                .map(field => [field, row[field].map(clean)])) });
        return { ok: true, householdId, G, S, O, P, R, B, N, invoice, owed, charges, contributed, balance, credit, I, Q, A, U,
            deferredCents: deferred.cents, rows: { bills: allocate(bills, G, 'G').map(clean),
                service: service.rows.map(clean), opening: opening.rows.map(clean),
                payments: payment.rows.map(clean), dispositions: disposition.rows.map(clean),
                billed: billed.rows.map(clean), deferred: deferred.rows.map(clean) } };
    } catch (error) {
        if (!(error instanceof MoneyIntegrityError)) throw error;
        return { ok: false, householdId, holds: [{ householdId, code: error.code,
            recordId: member.id, component: 'composition', field: 'amount', observedType: 'number',
            ...error.source, message: error.message }] };
    }
}

/** Make private declaration evidence without copying group data or money values. */
function declarationHold(declaration, householdId, index, message) {
    return { householdId, code: 'INVALID_PROVENANCE', component: 'O', field: 'detailGroups',
        recordId: declaration?.seedId, declaredSeedId: declaration?.seedId,
        declaredItemSourceId: declaration?.itemSourceId, declarationIndex: index,
        observedType: observedType(declaration), message };
}

/**
 * Independently assess real primary households, in source order. Route private
 * detail declarations by eligible seed ownership; ambiguous owners alone hold.
 * Unowned/malformed declarations append kind:'declaration_error' results with
 * householdId:null and no money. Consumers must withhold aggregate authority on
 * these configuration errors, but must not count them as extra households.
 */
export function projectHouseholdsMoney(source, options = {}) {
    const members = (source.familyMembers || []).filter(member => !(source.familyMembers || [])
        .some(other => (other.linkedMembers || []).includes(member.id)));
    const owners = new Map();
    const assigned = members.map(() => []);
    const ownershipHolds = members.map(() => []);
    const errors = [];
    members.forEach((member, index) => {
        admit(source, member, null).O.forEach(seed => {
            let id;
            try { id = key(seed.id, 'O'); }
            catch (error) {
                if (!(error instanceof MoneyIntegrityError)) throw error;
                return; // Its actual household projection reports the bad source id.
            }
            if (!owners.has(id)) owners.set(id, new Set());
            owners.get(id).add(index);
        });
    });
    const input = options.detailGroups === undefined ? [] : options.detailGroups;
    const declarations = Array.isArray(input) ? Array.from(input) : [input];
    declarations.forEach((declaration, index) => {
        let seedId;
        let valid = !!declaration && typeof declaration === 'object' && !Array.isArray(declaration)
            && Array.isArray(declaration.groups);
        try {
            seedId = key(declaration?.seedId, 'O');
            key(declaration?.itemSourceId, 'O', 'sourceId');
        } catch (error) {
            if (!(error instanceof MoneyIntegrityError)) throw error;
            valid = false;
        }
        const candidates = owners.get(seedId) || new Set();
        if (candidates.size === 1 && valid) {
            assigned[[...candidates][0]].push(declaration);
            return;
        }
        const message = !valid ? 'Malformed private detail-group declaration'
            : candidates.size ? 'Ambiguous eligible seed ownership' : 'No eligible seed owns this declaration';
        if (!candidates.size) errors.push({ ok: false, kind: 'declaration_error', householdId: null,
            holds: [declarationHold(declaration, null, index, message)] });
        else candidates.forEach(owner => ownershipHolds[owner].push(
            declarationHold(declaration, members[owner].id, index, message)));
    });
    const households = members.map((member, index) => {
        const result = projectHouseholdMoney(source, member, { ...options, detailGroups: assigned[index] });
        return ownershipHolds[index].length ? { ok: false, householdId: member.id,
            holds: [...(result.holds || []), ...ownershipHolds[index]] } : result;
    });
    return [...households, ...errors];
}

/**
 * Reproject the complete detached source ledger under the existing carry record
 * and status-marking model. Half-away quantization is not translation-invariant
 * across zero: an integer-cent disposition must actually leave the old balance
 * max(0, prior balance). Existing open debt and active reopened refunds stay live.
 * No source mutation, clock, alternative amount or additional disposition exists.
 */
function validateCarrySource(source, member, projection, admitted, nextYearLabel, reopenedAdjustmentIds, carryId) {
    const creditAdjustments = [...(source.creditAdjustments || [])];
    if (projection.credit > 0) {
        if (creditAdjustments.some(row => row && row.id === carryId)) {
            fail('DUPLICATE_ID', carryId, 'carry', 'id', carryId, 'Carry disposition id already exists in source ledger');
        }
        creditAdjustments.push({ id: carryId, memberId: member.id, type: 'carry_forward', status: 'recorded',
            amount: snapshotDollars(projection.credit, carryId), toYear: nextYearLabel,
            reason: 'Carried forward to ' + (nextYearLabel || 'next year') });
    }
    const deferred = new Set(admitted.deferred);
    const proposed = { ...source, creditAdjustments,
        owedAdjustments: (source.owedAdjustments || []).map(row => deferred.has(row)
            ? { ...row, status: 'carried_forward', carriedForwardTo: nextYearLabel } : row) };
    const after = projectHouseholdMoney(proposed, member);
    if (!after.ok) return after;
    if (after.balance !== Math.max(0, projection.balance) || after.credit !== 0) {
        fail('CARRY_INVARIANT', carryId, 'carry', 'creditAdjustments', creditAdjustments,
            'Proposed carry disposition does not preserve source-year settlement');
    }
    if (reopenedAdjustmentIds?.size) {
        const beforeActive = projectHouseholdMoney(source, member, { reopenedAdjustmentIds });
        if (!beforeActive.ok) return beforeActive;
        const afterActive = projectHouseholdMoney(proposed, member, { reopenedAdjustmentIds });
        if (!afterActive.ok) return afterActive;
        if (afterActive.balance > Math.max(0, beforeActive.balance)) {
            fail('CARRY_INVARIANT', carryId, 'carry', 'creditAdjustments', creditAdjustments,
                'Proposed carry creates or increases an active source-year shortfall');
        }
    }
    return null;
}

/**
 * Detached carry snapshots and marking ids only. The whole household Credit,
 * including an unused carried-in credit (#688), is disposed by one carry_forward
 * record. Null reopening controls amount; supplied reopening controls marking
 * eligibility. No clock, ids, source status, ledger or year is mutated.
 */
export function buildCarryMoneySnapshot(source, { fromYearLabel, nextYearLabel,
    reopenedAdjustmentIds = null, reviewServiceCredits = [],
    creditDispositionIds = null, itemized = false, now = null } = {}) {
    const households = projectHouseholdsMoney(source).map(projection => {
        if (!projection.ok) return projection;
        try {
            const member = source.familyMembers.find(row => row.id === projection.householdId);
            const ids = idsFor(member);
            const carryId = creditDispositionIds === null ? 'cadj_carry_' + nextYearLabel + '_' + member.id
                : creditDispositionIds.get(member.id);
            if (projection.credit > 0) key(carryId, 'carry');
            const admitted = admit(source, member, null);
            // Component ids are unique within the already-validated household;
            // unrelated households/kinds must never supply snapshot metadata.
            const deferredById = new Map(admitted.deferred.map(record => [String(record.id), record]));
            const serviceById = new Map(admitted.S.map(record => [String(record.id), record]));
            // The part of the Credit that is carried-in money this year did not use.
            const unused = Math.min(projection.U, projection.credit);
            // ADR 0010 preserves the carry seam's positive aggregate feed gate.
            // A zero monetary contribution is not a malformed-source exclusion.
            if (!(projection.credit > 0 || projection.deferredCents > 0)) {
                return { ...projection, creditAdjustmentIds: [], deferredChargeIds: [], openingBalanceCents: 0, seed: null };
            }
            const openingBalanceCents = integerSum(projection.deferredCents, -projection.credit);
            const billName = row => row.billName ?? source.bills?.find(bill => bill.id === row.billId)?.name ?? null;
            const items = projection.rows.deferred.map(row => {
                const record = deferredById.get(row.id);
                return { sourceId: record.id, kind: 'usage_charge', basis: record.basis || 'member',
                    memberId: record.memberId, billName: billName(record), description: record.description || '',
                    amount: snapshotDollars(row.cents, record.id), incurredDate: record.incurredDate || null,
                    ...(record.calc ? { calc: clone(record.calc) } : {}) };
            });
            const totalCredit = projection.credit;
            if (totalCredit > 0) {
                const reviewIds = new Set(reviewServiceCredits.filter(row => row && row.kind === 'service_credit'
                    && row.status === 'active' && ids.includes(row.memberId)).map(row => String(row.id)));
                // Reuse allocated S rows; don't independently round detail records.
                const serviceRows = projection.rows.service.flatMap(group => group.children);
                if ([...reviewIds].some(id => !serviceRows.some(row => row.id === id))) {
                    fail('INVALID_PROVENANCE', [...reviewIds], 'carry', 'reviewServiceCredits', reviewServiceCredits,
                        'Review credit must belong to the admitted source snapshot');
                }
                const detail = serviceRows.filter(row => reviewIds.has(row.id)).map(row => {
                    const record = serviceById.get(row.id);
                    return { sourceId: record.id, basis: record.basis ?? null, memberId: record.memberId,
                        billName: billName(record), description: record.reason || '', amount: snapshotDollars(-row.cents, record.id) };
                });
                if (unused > 0) detail.push({ kind: 'unused', description: 'Unused ' + fromYearLabel + ' credit', amount: snapshotDollars(-unused, member.id) });
                const remainder = integerSum(-projection.credit, ...detail.map(row => -toExactCents(row.amount)));
                if (remainder !== 0) detail.push({ kind: remainder < 0 ? 'remainder' : 'applied',
                    description: remainder < 0 ? 'Other ' + fromYearLabel + ' overpayment'
                        : 'Part applied to your ' + fromYearLabel + ' balance', amount: snapshotDollars(remainder, member.id) });
                items.push({ sourceId: carryId,
                    kind: 'credit', basis: 'credit', memberId: member.id, billName: null,
                    description: "Your household's " + fromYearLabel + ' credit',
                    amount: snapshotDollars(-totalCredit, member.id), detail });
            }
            const seed = items.length ? { id: 'coadj_' + fromYearLabel + '_' + member.id,
                memberId: member.id, kind: 'carry_opening', status: 'carried_in', fromYear: fromYearLabel,
                amount: snapshotDollars(openingBalanceCents, member.id), items } : null;
            // Generated provenance must satisfy the same contract as a source
            // seed. Deterministic credit ids may collide with legacy source ids;
            // hold instead of renaming them or publishing an invalid snapshot.
            if (seed) projectOpening([seed], ids, []);
            const sourceHold = validateCarrySource(source, member, projection, admitted, nextYearLabel, reopenedAdjustmentIds, carryId);
            if (sourceHold) return sourceHold;
            const creditAdjustmentIds = admitted.R.filter(row => !reopenedAdjustmentIds?.has(row.id)).map(row => row.id);
            return { ...projection, creditAdjustmentIds,
                deferredChargeIds: projection.rows.deferred.map(row => deferredById.get(row.id).id),
                openingBalanceCents, seed, creditDispositionId: projection.credit > 0 ? carryId : null };
        } catch (error) {
            if (!(error instanceof MoneyIntegrityError)) throw error;
            return { ok: false, householdId: projection.householdId, holds: [{ code: error.code,
                householdId: projection.householdId, component: 'carry', recordId: projection.householdId,
                field: 'amount', observedType: 'number', ...error.source, message: error.message }] };
        }
    });
    const ok = households.every(row => row.ok);
    if (!ok) return { ok, households };
    try {
        const carried = households.filter(row => row.seed);
        const newCredits = carried.filter(row => row.credit > 0).map(row => ({
            id: row.creditDispositionId, memberId: row.householdId, type: 'carry_forward',
            amount: snapshotDollars(row.credit, row.householdId), status: 'recorded',
            reason: 'Carried forward to ' + (nextYearLabel || 'next year'), toYear: nextYearLabel || null,
            ...(now ? { createdAt: now } : {})
        }));
        // Validate the whole-year namespaces used by downstream id lookups. A
        // cancelled/ineligible row still occupies its id; never rename a collision.
        const registry = records => {
            const result = new Map();
            for (const row of records) {
                if (!row) continue;
                const id = String(row.id);
                result.set(id, [...(result.get(id) || []), row]);
            }
            return result;
        };
        const credits = registry([...(source.creditAdjustments || []), ...newCredits]);
        for (const row of newCredits) {
            if (credits.get(key(row.id, 'carry')).length !== 1) {
                fail('DUPLICATE_ID', row.id, 'carry', 'id', row.id, 'Final carry disposition id is ambiguous in the year ledger');
            }
        }
        const owed = registry(source.owedAdjustments || []);
        const chargeIds = new Set(carried.flatMap(row => row.deferredChargeIds).map(String));
        for (const id of chargeIds) {
            if (owed.get(id)?.length !== 1) fail('DUPLICATE_ID', id, 'carry', 'id', id, 'Carry marking id is ambiguous in the year ledger');
        }
        const seeds = carried.map(row => row.seed);
        if (registry(seeds).size !== seeds.length) fail('DUPLICATE_ID', seeds.map(row => row.id), 'carry', 'id', seeds, 'Final opening seed ids are ambiguous');
        const priorYear = {
            creditAdjustments: [...clone(source.creditAdjustments || []), ...newCredits],
            owedAdjustments: (source.owedAdjustments || []).map(row => row && chargeIds.has(String(row.id))
                ? { ...clone(row), status: 'carried_forward', carriedForwardTo: nextYearLabel } : clone(row))
        };
        // Reproject the combined candidate, never per-household stand-in ids.
        for (const before of households) {
            const member = source.familyMembers.find(row => row.id === before.householdId);
            const after = projectHouseholdMoney({ ...source, ...priorYear }, member);
            if (!after.ok) return { ok: false, households, holds: after.holds };
            if (after.balance !== Math.max(0, before.balance)) {
                fail('CARRY_INVARIANT', member.id, 'carry', 'amount', after.balance, 'Final whole-year candidate changes source settlement');
            }
            if (reopenedAdjustmentIds?.size) {
                const activeBefore = projectHouseholdMoney(source, member, { reopenedAdjustmentIds });
                const activeAfter = projectHouseholdMoney({ ...source, ...priorYear }, member, { reopenedAdjustmentIds });
                if (!activeBefore.ok || !activeAfter.ok) return { ok: false, households, holds: [...(activeBefore.holds || []), ...(activeAfter.holds || [])] };
                if (activeAfter.balance > Math.max(0, activeBefore.balance)) fail('CARRY_INVARIANT', member.id,
                    'carry', 'amount', activeAfter.balance, 'Final candidate increases an active source-year shortfall');
            }
        }
        return { ok, households, priorYear, carriedCreditRecords: newCredits,
            fromYearLabel, nextYearLabel, itemized,
            seeds: seeds.filter(seed => itemized || toExactCents(seed.amount) !== 0).map(seed => {
                const { items: _items, ...opaque } = seed;
                return clone(itemized ? seed : opaque);
            }),
            totalOpeningBalanceCents: integerSum(...households.map(row => row.openingBalanceCents)) };
    } catch (error) {
        if (!(error instanceof MoneyIntegrityError)) throw error;
        return { ok: false, households, holds: [{ code: error.code, component: 'carry-total',
            recordId: households.map(row => row.householdId), field: 'totalOpeningBalanceCents',
            observedType: 'number', ...error.source, message: error.message }] };
    }
}

/** Exact monetary portion of review preview; member audit displays stay legacy. */
export function projectHouseholdPreviewMoney(source, member, nextBills, openingSeed = null) {
    const before = projectHouseholdMoney({ familyMembers: source.familyMembers, bills: source.bills }, member);
    if (!before.ok) return before;
    const after = projectHouseholdMoney({ familyMembers: source.familyMembers, bills: nextBills,
        owedAdjustments: openingSeed ? [openingSeed] : [] }, member);
    if (!after.ok) return after;
    try {
        const carriedCharges = integerSum(...after.rows.opening.flatMap(seed => seed.items || [])
            .map(item => Math.max(0, item.cents)));
        return { ok: true, householdId: member.id, sourceBillTotalCents: before.G, nextBillTotalCents: after.G,
            subscriptionDeltaCents: integerSum(after.G, -before.G), carriedTotalCents: after.O,
            carriedChargesCents: carriedCharges, carriedCreditCents: integerSum(after.O, -carriedCharges),
            firstInvoiceTotalCents: after.invoice, remainingCreditCents: Math.min(after.U, after.credit) };
    } catch (error) {
        if (!(error instanceof MoneyIntegrityError)) throw error;
        return { ok: false, householdId: member.id, holds: [{ householdId: member.id, code: error.code,
            component: 'preview', recordId: member.id, field: 'amount', observedType: 'number', message: error.message }] };
    }
}

// ─── Public money payload (#673, ADR 0010 § Public compatibility) ───────────────────
// Both public writers use it (#676): share-source.js in the app and admitShareVisit in Functions.

/** Version of the public money payload. The share page accepts no other. */
export const MONEY_PROJECTION_VERSION = 1;

/**
 * An ACTIVE, UNRESOLVED `not_received` is the only refund-notice state that is
 * actionable for the administrator (ADR 0003). Once the admin resolves it
 * (re-send / cancel / dismiss-with-reason) it is no longer active.
 * @param {{ kind?: string, confirmation?: string, resolution?: Object|null }} notice
 * @returns {boolean}
 */
export function isActiveNotReceived(notice) {
    if (!notice || notice.kind !== 'refund_notice') return false;
    if (notice.confirmation !== 'not_received') return false;
    return !notice.resolution;
}

/**
 * The set of `creditAdjustmentId`s whose household credit is RE-OPENED by an
 * active, unresolved `not_received` report (ADR 0003). Recording a refund
 * optimistically cleared the credit (#318), but the member says the money never
 * arrived, so that disposition must stop counting and the credit is owed again
 * until the administrator resolves it (re-send / cancel / dismiss). The
 * settlement layer excludes these adjustments so Net Contribution rises back and
 * the credit reappears.
 *
 * This is the OPEN-year correction only. A closed year is corrected forward
 * (ADR 0007), so callers pass an empty set (or skip the re-open) for read-only
 * years rather than reanimating a frozen ledger.
 *
 * @param {Array} refundNotices
 * @returns {Set<string>}
 */
export function reopenedCreditAdjustmentIds(refundNotices) {
    const ids = new Set();
    (refundNotices || []).forEach(notice => {
        if (isActiveNotReceived(notice) && notice.creditAdjustmentId) {
            ids.add(notice.creditAdjustmentId);
        }
    });
    return ids;
}

/** Year status -> reopening context; undefined when the status or the notices are not known. An older year has no status and is open. */
function reopeningContext(status = 'open', refundNotices) {
    if (!Array.isArray(refundNotices)) return undefined;
    if (status === 'closed' || status === 'archived') return null;
    return status === 'open' || status === 'settling' ? reopenedCreditAdjustmentIds(refundNotices) : undefined;
}

const SOURCE_ARRAYS = ['familyMembers', 'bills', 'payments', 'creditAdjustments', 'owedAdjustments'];
/**
 * A list that an older year never stored is empty, as normalizeYearData in src/lib/persistence.js
 * loads it for the app. Only an absent field counts: null, or anything else that is not a list, is
 * malformed, and isCompleteSource then makes the money unavailable.
 */
const withMissingLists = source => ({ ...source,
    ...Object.fromEntries(SOURCE_ARRAYS.filter(field => source?.[field] === undefined).map(field => [field, []])) });
/** All five arrays, holding records: the authority skips a malformed record, which a public page must not. */
const isCompleteSource = source => SOURCE_ARRAYS
    .every(field => Array.isArray(source[field]) && source[field].every(row => row && typeof row === 'object'))
    && [...source.familyMembers.map(row => row.linkedMembers), ...source.bills.map(row => row.members)].every(ids => ids == null || Array.isArray(ids));

/** Public text only: a stray nested value must never reach the page or withhold a household's money. */
const text = (value, fallback = '') => (typeof value === 'string' && value) || fallback;
/** Uploaded images only, as sanitizeImageSrc in src/lib/formatting.js allows. */
const image = value => /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(text(value)) ? value : '';
/** Each line repeats its bill's uploaded logo, and the stored document must stay under Firestore's 1 MiB. */
const MAX_LOGO_CHARACTERS = 600000;
const ordinal = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * One member's bill lines. They are display lines that ADR 0010 keeps independent of the
 * household subtotal (#620), so each figure is the exact share rounded once. There is one
 * line per assignment, as the authority counts them, so the exact lines add up to G.
 */
function publicMemberSummary(bills, member) {
    const money = value => snapshotDollars(q(value), member.id);
    const monthly = value => multiplyExact(value, rational(1n, 12n));
    const shares = [];
    const lines = bills.flatMap(bill => (bill.members || []).filter(id => String(id) === String(member.id)).map(() => {
        const perYear = bill.billingFrequency === 'annual';
        const amount = exact(bill.amount);
        const annual = perYear ? amount : multiplyExact(amount, rational(12n));
        const share = divideExact(annual, rational(BigInt(bill.members.length)));
        shares.push(share);
        return { billId: bill.id, name: text(bill.name), logo: image(bill.logo), website: text(bill.website),
            monthlyAmount: money(monthly(annual)), billingFrequency: perYear ? 'annual' : 'monthly',
            canonicalAmount: bill.amount, splitCount: bill.members.length,
            monthlyShare: money(monthly(share)), annualShare: money(share) };
    }));
    const total = sum(shares);
    return { name: text(member.name), memberId: member.id, monthlyTotal: money(monthly(total)), annualTotal: money(total), bills: lines };
}

/**
 * `{ paymentMethods }` for the scopes that grant them, else `{}`: the enabled methods with a
 * fixed set of fields. A QR image stays in publicQrCodes. Never use it while money is unavailable.
 */
export function publicPaymentMethods(methods, scopes) {
    // #672 accepts payment methods under either of these scopes.
    if (!scopes.includes('paymentMethods:read') && !scopes.includes('paymentLinks:read')) return {};
    return { paymentMethods: (Array.isArray(methods) ? methods : []).filter(method => method?.enabled).map(method => ({
        id: Number.isFinite(method.id) ? method.id : text(method.id), enabled: true, preferred: Boolean(method.preferred),
        hasQrCode: Boolean(method.qrCode || method.hasQrCode),
        ...Object.fromEntries(['type', 'label', 'name', 'email', 'phone', 'address', 'handle', 'url', 'instructions']
            .map(field => [field, text(method[field])])) })) };
}

/**
 * The money sections that the scopes grant, from one successful projection. Projected rows
 * keep the order of the admitted records, so each row reads its public text by position and
 * the private ids stay behind.
 */
function publicSections(source, member, projection, reopened, granted, paymentMethods) {
    const { G, S, O, P, R, B, N, U, invoice, owed, balance, credit, rows } = projection;
    const money = cents => snapshotDollars(cents, member.id);
    const admitted = admit(source, member, reopened);
    const people = new Map(source.familyMembers.map(row => [String(row.id), row]));
    const sections = {};
    if (granted.includes('summary:read')) {
        sections.summary = publicMemberSummary(source.bills, member);
        sections.linkedMembers = idsFor(member).slice(1).map(id => people.get(String(id))).filter(Boolean)
            .map(linked => publicMemberSummary(source.bills, linked));
        const lines = [sections.summary, ...sections.linkedMembers].flatMap(person => person.bills);
        // Without uploaded logos the page shows each company's icon or initials; without the document it shows nothing.
        if (lines.reduce((total, line) => total + line.logo.length, 0) > MAX_LOGO_CHARACTERS) lines.forEach(line => { line.logo = ''; });
        sections.paymentSummary = {
            combinedAnnualTotal: money(invoice),
            combinedMonthlyTotal: money(q(rational(BigInt(invoice), 1200n))),
            usageChargesBilled: money(B),
            totalOwed: money(owed),
            paymentsReceived: money(P),
            refundsAndCarryForwards: money(R),
            totalPaid: money(N),
            balanceRemaining: money(balance) };
        if (S > 0) {
            const credits = new Map(admitted.S.map(record => [String(record.id), record]));
            const names = new Map(source.bills.map(bill => [String(bill.id), text(bill.name)]));
            sections.serviceCredits = { total: money(S), items: rows.service.map(group => {
                const record = credits.get(group.sourceIds[0]);
                return { reason: text(record.reason), billName: names.get(String(record.billId)) || '', amount: money(group.cents) };
            }) };
        }
        const line = (row, record, memberId) => ({ memberId, memberName: memberId === null ? null : text(people.get(String(memberId))?.name),
            kind: text(record.kind, 'service_credit'), basis: text(record.basis, null), billName: text(record.billName, null),
            description: text(record.description), amount: money(row.cents) });
        const items = rows.opening.flatMap((seed, seedIndex) => {
            const record = admitted.O[seedIndex];
            if (seed.opaque) return [{ kind: 'legacy', description: 'Carried from ' + text(record.fromYear, 'previous year'), amount: money(seed.cents) }];
            return seed.items.map((item, index) => ({ ...line(item, record.items[index], record.items[index].memberId ?? record.memberId),
                detail: (item.detail || []).map((detail, position) => {
                    const origin = record.items[index].detail[position];
                    return line(detail, origin, origin.memberId ?? null);
                }) }));
        });
        if (O !== 0 || items.length) {
            // notApplied is the whole floor remainder, U included (specs/sharing.md).
            sections.carriedItems = { fromYear: text(admitted.O[0].fromYear, null), notApplied: money(integerSum(invoice, -G, S, -O)),
                remainingCredit: money(Math.min(U, credit)), unusedCredit: money(U), total: money(O), items };
        }
    }
    Object.assign(sections, publicPaymentMethods(paymentMethods, granted));
    if (granted.includes('usageCharges:read')) {
        // The token member's own charges only (ADR 0005), from the household's allocated rows.
        let running = 0;
        const charges = rows.deferred.map((row, index) => ({ row, record: admitted.deferred[index] }))
            .filter(({ record }) => record.memberId === member.id)
            .sort((a, b) => ordinal(text(a.record.incurredDate), text(b.record.incurredDate)))
            .map(({ row, record }) => {
                running = integerSum(running, row.cents);
                return { id: record.id, description: text(record.description), amount: money(row.cents),
                    incurredDate: text(record.incurredDate), runningTotal: money(running) };
            });
        sections.pendingCharges = { charges, total: money(running), count: charges.length };
    }
    if (granted.includes('payments:read')) {
        const payments = rows.payments.map((row, index) => ({ row, record: admitted.P[index] }))
            .filter(({ row }) => row.publicVisible)
            .sort((a, b) => ordinal(text(b.record.receivedAt), text(a.record.receivedAt)))
            .map(({ row, record }) => ({ id: record.id, date: text(record.receivedAt), amount: money(row.cents), method: text(record.method, 'other') }));
        sections.paymentHistory = { payments, count: payments.length };
    }
    return sections;
}

/**
 * Serialize one household's public money for a share link, from exactly one
 * projectHouseholdMoney result. The output carries no hold, cause, digest or private id.
 *
 * Anything that stops a complete projection gives the complete unavailable payload, which
 * has identity, scopes and history and no money key: a held household, a list that is not an
 * array of records, an unknown year status, or notices that are missing, loading or failed. A
 * list or a status that is absent is not one of these: it counts as empty, or as open.
 * Pass an array of notices only after a successful read; never replace a failed one by [].
 *
 * @param {Object} yearSource  the raw arrays of one year snapshot
 * @param {Object} context
 * @param {*} context.memberId  the member the link belongs to
 * @param {string} context.ownerId
 * @param {{ id: string, label?: string, status?: string }} context.year  read with the source
 * @param {string[]} context.scopes  the live token's scopes
 * @param {Array} context.refundNotices  the household's complete Refund Notices, used only for reopening
 * @param {Array} [context.paymentMethods]  the year's payment method settings
 * @param {{ refundNotices?: Array, disputes?: Array }} [context.history]  records already projected
 *   for the member (filterMemberRefundNotices, projectMemberDisputes), each kept only under its scope
 * @returns {Object|null} null when the year has no such member, so there is no identity to show
 */
export function buildPublicMoneyPayload(yearSource, { memberId, ownerId, year, scopes, refundNotices, paymentMethods, history }) {
    const source = withMissingLists(yearSource);
    const member = Array.isArray(source.familyMembers) ? source.familyMembers.find(row => row?.id === memberId) : undefined;
    if (!member) return null;
    const granted = Array.isArray(scopes) ? [...scopes] : [];
    const payload = (financialState, sections) => ({ memberName: text(member.name), memberId, billingYearId: year.id,
        year: year.label || year.id, ownerId, scopes: granted, moneyProjectionVersion: MONEY_PROJECTION_VERSION, financialState, ...sections,
        ...(granted.includes('refunds:read') && Array.isArray(history?.refundNotices) ? { refundNotices: history.refundNotices } : {}),
        ...(granted.includes('disputes:read') && Array.isArray(history?.disputes) ? { disputes: history.disputes } : {}) });
    const reopened = reopeningContext(year.status, refundNotices);
    if (!isCompleteSource(source) || reopened === undefined) return payload('unavailable');
    const projection = projectHouseholdMoney(source, member, { reopenedAdjustmentIds: reopened });
    if (!projection.ok) return payload('unavailable');
    try {
        return payload('available', publicSections(source, member, projection, reopened, granted, paymentMethods));
    } catch (error) {
        // Cents that dollars cannot state exactly are as unusable as a hold.
        if (!(error instanceof MoneyIntegrityError)) throw error;
        return payload('unavailable');
    }
}

/** ADR 0010 § Public cache admission protocol: part of every digest, so a protocol change invalidates it. */
export const ADMISSION_PROTOCOL = 'share-cache-admission/v1';
/** The only envelope fields outside the digest. Changing this list needs an owner decision. */
const DIGEST_EXCLUSIONS = ['accessCount', 'lastAccessedAt', 'paymentMethods', 'updatedAt'];
const DIGEST_FIELDS = ['billingYearId', 'carriedItems', 'disputes', 'expiresAt', 'financialState', 'linkedMembers', 'memberId',
    'memberName', 'moneyProjectionVersion', 'ownerId', 'paymentHistory', 'paymentSummary', 'pendingCharges', 'refundNotices',
    'revoked', 'scopes', 'serviceCredits', 'summary', 'year'];

const invalidEnvelope = message => { throw new MoneyIntegrityError('INVALID_ENVELOPE', message); };

/** A writer holds an expiry as a Date and reads it back as a Firestore Timestamp: one text for both. */
function instant(value) {
    if (Object.prototype.toString.call(value) === '[object Date]') {
        const seconds = Math.floor(value.getTime() / 1000);
        return { seconds, nanoseconds: (value.getTime() - seconds * 1000) * 1e6 };
    }
    return typeof value?.toDate === 'function' ? { seconds: value.seconds, nanoseconds: value.nanoseconds } : null;
}

/** An object literal or a Firestore map, from any realm; not a class instance. Never call it with null. */
function isPlainObject(value) {
    const prototype = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
    return prototype === null || (prototype !== undefined && Object.getPrototypeOf(prototype) === null);
}

/** Canonical text of one value: sorted keys, kept array order, numbers as JSON prints them. */
function canonical(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + Array.from(value, canonical).join(',') + ']';
    const time = instant(value);
    if (time) {
        if (!Number.isSafeInteger(time.seconds) || !Number.isSafeInteger(time.nanoseconds)) invalidEnvelope('Invalid time in the public envelope');
        return 'time(' + time.seconds + ',' + time.nanoseconds + ')';
    }
    if (!isPlainObject(value)) invalidEnvelope('Unsupported value in the public envelope');
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

/**
 * The exact text to hash (UTF-8, SHA-256) as the private payload digest of one public
 * envelope: the payload, plus the cached document's `expiresAt` and `revoked`. A schema
 * field that is not there is written as absent, which differs from null, empty and zero.
 * An unknown field or an unsupported value throws instead of being left out.
 * The result holds household money and belongs to the server; never publish or log it.
 */
export function publicMoneyDigestInput(envelope) {
    Object.keys(envelope).forEach(key => {
        if (!DIGEST_FIELDS.includes(key) && !DIGEST_EXCLUSIONS.includes(key)) invalidEnvelope('Unknown field in the public envelope: ' + key);
    });
    return [ADMISSION_PROTOCOL, ...DIGEST_FIELDS.map(key => {
        if (!Object.hasOwn(envelope, key)) return key + '=absent';
        // Scopes are a set: their order grants nothing and must not force a projection.
        const value = key === 'scopes' && Array.isArray(envelope.scopes) ? [...envelope.scopes].sort() : envelope[key];
        return key + '=' + canonical(value);
    })].join('\n');
}

/**
 * Typed text of one raw source value. Unlike `canonical` it accepts malformed money, because
 * the authority must judge it, and it never gives two different values the same text.
 */
function typed(value) {
    if (typeof value === 'string') return JSON.stringify(value);
    if (Object.is(value, -0)) return '-0';
    if (value === null || ['undefined', 'boolean', 'number'].includes(typeof value)) return String(value);
    if (Array.isArray(value)) return '[' + Array.from(value, (item, index) => (index in value ? typed(item) : 'hole')).join(',') + ']';
    if (Object.prototype.toString.call(value) === '[object Date]') return 'date(' + value.getTime() + ')';
    if (typeof value.toDate === 'function') return 'timestamp(' + typed(value.seconds) + ',' + typed(value.nanoseconds) + ')';
    if (!isPlainObject(value)) throw new MoneyIntegrityError('INVALID_SOURCE', 'Unsupported value in the year source');
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + typed(value[key])).join(',') + '}';
}

/**
 * The exact text to hash (UTF-8, SHA-256) as the private source digest: everything that
 * can change buildPublicMoneyPayload's result, except the two things an admission always
 * reads live, which are payment methods and history.
 *
 * It holds the five arrays whole, so it has no list of fields that could miss one the authority
 * reads, and it never decides whether a value is valid. Refund Notices count only through the
 * credits they reopen, in every year status; their text and method do not.
 * Takes buildPublicMoneyPayload's arguments, plus the live token's `expiresAt`. A value that
 * has no safe text throws instead of being left out. The result belongs to the server; never
 * publish or log it.
 */
export function publicMoneySourceInput(source, { memberId, ownerId, year, scopes, expiresAt, refundNotices }) {
    const pick = (record, fields) => Object.fromEntries(fields.filter(field => Object.hasOwn(record, field)).map(field => [field, record[field]]));
    return [ADMISSION_PROTOCOL, 'source', typed({ source: pick(source, SOURCE_ARRAYS), year: pick(year, ['id', 'label', 'status']),
        memberId, ownerId, expiresAt, scopes: Array.isArray(scopes) ? [...scopes].sort() : scopes,
        // A Set has no order of its own; a failed notice read differs from an empty one.
        reopened: Array.isArray(refundNotices) ? Array.from(reopenedCreditAdjustmentIds(refundNotices), typed).sort() : undefined })].join('\n');
}
