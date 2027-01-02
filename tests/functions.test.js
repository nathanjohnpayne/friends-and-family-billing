// Cloud Functions unit coverage — pure helpers from functions/billing.js and the
// functions/index.js `_testHelpers` export. Imports the modules directly (no VM
// bundle, no script.js): the share-summary/charge/credit math, resolveShareToken and
// the submitDispute / submitRefundConfirmation validators.
//
// Migrated from the former tests/billing.test.js when the legacy /site/ app was
// retired (#326). The legacy script.js VM tests were dropped with the app; the
// equivalent client behavior is covered under tests/react/.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');

const {
    computeMemberSummary,
    buildPendingChargesForShare,
    buildPaymentHistoryForShare,
    projectMemberDisputes,
    getServiceCreditTotalForMember,
    buildServiceCreditsForShare,
    buildCarriedItemsForShare,
    getHouseholdOpeningBalance,
} = require(path.join(__dirname, '..', 'functions', 'billing'));

const { _testHelpers, resolveShareToken, processMailQueue } = require(path.join(__dirname, '..', 'functions', 'index'));
const { getAuth } = require(require.resolve('firebase-admin/auth', { paths: [path.join(__dirname, '..', 'functions')] }));
const { getFirestore, FieldValue, Timestamp } = require(require.resolve('firebase-admin/firestore', { paths: [path.join(__dirname, '..', 'functions')] }));
const {
    validateToken,
    validateDisputeInput,
    validateRefundConfirmationInput,
    filterMemberRefundNotices,
    REFUND_NOTICE_KIND,
    DISPUTE_RATE_LIMIT,
    EVIDENCE_URL_EXPIRY_MS,
    LINK_REQUEST_RATE_WINDOW_MS,
    findDisputableBill,
    isEvidencePathForDispute,
    normalizeEmail,
    collectAllowedRecipients,
    nextMailRateState,
    MAIL_RATE_LIMIT,
    MAIL_RATE_WINDOW_MS,
    markdownToPlainText,
    decideMailClaim,
    MAIL_CLAIM_LEASE_MS,
    MAIL_RECLAIM_WINDOW_MS,
} = _testHelpers;

const RAW_TOKEN = 'ab'.repeat(32);
const RAW_TOKEN_HASH = crypto.createHash('sha256').update(RAW_TOKEN).digest('hex');

// ──────────────── computeMemberSummary ───────────────────────

describe('computeMemberSummary', () => {
    const members = [
        { id: 1, name: 'Alice', email: '', linkedMembers: [] },
        { id: 2, name: 'Bob', email: '', linkedMembers: [] },
    ];

    it('computes correct summary for a member in a shared bill', () => {
        const bills = [
            { id: 42, name: 'Internet', amount: 120, members: [1, 2] },
        ];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.name, 'Alice');
        assert.equal(result.annualTotal, 720);
        assert.equal(result.monthlyTotal, 60);
        assert.equal(result.bills.length, 1);
        assert.equal(result.bills[0].splitCount, 2);
        assert.equal(result.bills[0].monthlyShare, 60);
        assert.equal(result.bills[0].annualShare, 720);
    });

    it('includes billId in the summary output', () => {
        const bills = [
            { id: 99, name: 'Netflix', amount: 20, members: [1] },
            { id: 100, name: 'Hulu', amount: 15, members: [1, 2] },
        ];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.bills[0].billId, 99);
        assert.equal(result.bills[1].billId, 100);
    });

    it('returns null for a non-existent member', () => {
        const bills = [];
        const result = computeMemberSummary(members, bills, 999);
        assert.equal(result, null);
    });

    it('returns zero totals when member has no bills', () => {
        const bills = [
            { name: 'Netflix', amount: 20, members: [2] },
        ];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 0);
        assert.equal(result.monthlyTotal, 0);
        assert.equal(result.bills.length, 0);
    });

    it('accumulates across multiple bills', () => {
        const bills = [
            { name: 'A', amount: 10, members: [1] },
            { name: 'B', amount: 30, members: [1, 2] },
        ];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 10 * 12 + 15 * 12);
        assert.equal(result.bills.length, 2);
    });

    it('ignores bills with empty members array', () => {
        const bills = [
            { name: 'Orphan', amount: 100, members: [] },
        ];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 0);
    });
});

describe('computeMemberSummary with billing frequency', () => {
    it('treats annual bills correctly (amount IS the annual total)', () => {
        const members = [{ id: 1, name: 'Alice', email: '', linkedMembers: [] }];
        const bills = [{ id: 1, name: 'Insurance', amount: 1200, billingFrequency: 'annual', members: [1] }];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 1200);
        assert.equal(result.monthlyTotal, 100);
        assert.equal(result.bills[0].annualShare, 1200);
        assert.equal(result.bills[0].monthlyShare, 100);
        assert.equal(result.bills[0].monthlyAmount, 100);
    });

    it('treats monthly bills correctly (amount * 12 = annual)', () => {
        const members = [{ id: 1, name: 'Alice', email: '', linkedMembers: [] }];
        const bills = [{ id: 1, name: 'Netflix', amount: 20, billingFrequency: 'monthly', members: [1] }];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 240);
        assert.equal(result.monthlyTotal, 20);
        assert.equal(result.bills[0].annualShare, 240);
        assert.equal(result.bills[0].monthlyShare, 20);
    });

    it('defaults to monthly when billingFrequency is missing', () => {
        const members = [{ id: 1, name: 'Alice', email: '', linkedMembers: [] }];
        const bills = [{ id: 1, name: 'Utility', amount: 50, members: [1] }];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 600);
        assert.equal(result.monthlyTotal, 50);
    });

    it('splits annual bills correctly among multiple members', () => {
        const members = [
            { id: 1, name: 'Alice', email: '', linkedMembers: [] },
            { id: 2, name: 'Bob', email: '', linkedMembers: [] },
        ];
        const bills = [{ id: 1, name: 'Insurance', amount: 2400, billingFrequency: 'annual', members: [1, 2] }];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.annualTotal, 1200);
        assert.equal(result.monthlyTotal, 100);
    });

    it('includes billingFrequency and canonicalAmount in bill output', () => {
        const members = [{ id: 1, name: 'Alice', email: '', linkedMembers: [] }];
        const bills = [{ id: 1, name: 'Annual Sub', amount: 120, billingFrequency: 'annual', members: [1] }];
        const result = computeMemberSummary(members, bills, 1);
        assert.equal(result.bills[0].billingFrequency, 'annual');
        assert.equal(result.bills[0].canonicalAmount, 120);
    });
});

// ──────────── sum-of-shares invariant (#366, PR #339 r3448998865) ────────────
//
// computeMemberSummary rounds each member's per-bill annualShare independently
// (Math.round(annualShare * 100) / 100). The reviewer-pinned invariant: summing
// those rounded shares across a bill's members reconstructs the bill total to
// within the rounding it introduces — at most half a cent per member — and the
// UNrounded shares sum to the total exactly. The bounded drift is deliberate
// (each share is a real per-member figure shown to that member), so the test pins
// both the exactness of the raw split and the half-cent-per-member ceiling on the
// rounded sum, so a future change that lets the rounded shares drift unbounded
// fails here. Household totals independently aggregate raw shares (#620).

describe('computeMemberSummary — sum-of-shares invariant (#366)', () => {
    const cents = (x) => Math.round(x * 100) / 100;

    // Bill amounts chosen so annualTotal / splitCount does NOT divide evenly:
    // $10/yr ÷ 3 = $3.333… → $3.33 each, summing to $9.99 (a deliberate 1¢ drift);
    // $20/yr (annual) ÷ 7 → $2.86 each, summing to $20.02.
    const driftCases = [
        { amount: 10, billingFrequency: 'annual', n: 3 },   // 10 / 3
        { amount: 20, billingFrequency: 'annual', n: 7 },   // 20 / 7
        { amount: 100, billingFrequency: 'monthly', n: 3 }, // 1200 / 3 (even) — control
        { amount: 5, billingFrequency: 'monthly', n: 6 },   // 60 / 6 (even) — control
    ];

    for (const { amount, billingFrequency, n } of driftCases) {
        it(`${n}-way split of ${amount}/${billingFrequency} keeps rounded shares within n·½¢ of the total`, () => {
            const members = Array.from({ length: n }, (_, i) => ({
                id: i + 1, name: 'M' + (i + 1), email: '', linkedMembers: []
            }));
            const memberIds = members.map((m) => m.id);
            const bills = [{ id: 'b1', name: 'Split bill', amount, billingFrequency, members: memberIds }];

            const annualTotal = billingFrequency === 'annual' ? amount : amount * 12;
            const rawShare = annualTotal / n;

            // Each member's rounded annualShare comes straight from computeMemberSummary.
            const roundedShares = memberIds.map((id) => {
                const summary = computeMemberSummary(members, bills, id);
                assert.equal(summary.bills.length, 1);
                assert.equal(summary.bills[0].splitCount, n);
                return summary.bills[0].annualShare;
            });

            // (1) The UNrounded split is exact: n · (annualTotal / n) === annualTotal.
            assert.ok(Math.abs(rawShare * n - annualTotal) < 1e-9);

            // (2) The rounded shares reconstruct the total to within half a cent per member.
            const summedRounded = cents(roundedShares.reduce((s, v) => s + v, 0));
            assert.ok(
                Math.abs(summedRounded - annualTotal) <= n * 0.005 + 1e-9,
                `summed rounded shares ${summedRounded} drifted from ${annualTotal} by more than ${n}·½¢`
            );

            // (3) Every member carries the same rounded share for an even split.
            assert.ok(roundedShares.every((v) => v === roundedShares[0]));
        });
    }
});

// ──────────────── buildPendingChargesForShare (#317) ─────────

describe('buildPendingChargesForShare', () => {
    const familyMembers = [
        { id: 1, name: 'Alice', linkedMembers: [3] },
        { id: 2, name: 'Bob', linkedMembers: [] },
        { id: 3, name: 'Carol', linkedMembers: [] },
    ];
    const owedAdjustments = [
        { id: 'o1', memberId: 1, kind: 'usage_charge', amount: 10, status: 'deferred', description: 'Roaming', incurredDate: '2025-02-01' },
        { id: 'o2', memberId: 3, kind: 'usage_charge', amount: 5, status: 'deferred', description: 'Add-on', incurredDate: '2025-01-10' },
        { id: 'o3', memberId: 2, kind: 'usage_charge', amount: 99, status: 'deferred', description: 'Other', incurredDate: '2025-01-01' },
        { id: 'o4', memberId: 1, kind: 'usage_charge', amount: 77, status: 'voided', description: 'Voided', incurredDate: '2025-01-05' },
        { id: 'o5', memberId: 1, kind: 'usage_charge', amount: 50, status: 'billed', description: 'Billed', incurredDate: '2025-01-06' },
    ];

    it('returns the member own deferred charges only, sorted with running totals', () => {
        const result = buildPendingChargesForShare(familyMembers, owedAdjustments, 1);
        // Per-member (ADR 0005): Alice's own deferred only; Carol's o2 is on Carol's share.
        assert.deepEqual(result.charges.map((c) => c.id), ['o1']);
        assert.equal(result.count, 1);
        assert.ok(Math.abs(result.total - 10) < 1e-9);
        assert.ok(Math.abs(result.charges[0].runningTotal - 10) < 1e-9);
    });

    it('a linked member sees only their own deferred charges (ADR 0005)', () => {
        const result = buildPendingChargesForShare(familyMembers, owedAdjustments, 3);
        assert.deepEqual(result.charges.map((c) => c.id), ['o2']);
        assert.equal(result.count, 1);
    });

    it('excludes voided and billed charges', () => {
        const result = buildPendingChargesForShare(familyMembers, owedAdjustments, 1);
        const ids = result.charges.map((c) => c.id);
        assert.ok(!ids.includes('o4'));
        assert.ok(!ids.includes('o5'));
    });

    it('returns empty for an unknown member', () => {
        const result = buildPendingChargesForShare(familyMembers, owedAdjustments, 999);
        assert.deepEqual(result.charges, []);
        assert.equal(result.count, 0);
        assert.equal(result.total, 0);
    });

    it('tolerates a missing owedAdjustments array', () => {
        const result = buildPendingChargesForShare(familyMembers, undefined, 1);
        assert.deepEqual(result.charges, []);
        assert.equal(result.count, 0);
    });
});

// ──────────────── buildPaymentHistoryForShare (#356) ─────────
//
// CommonJS mirror of src/lib/share.js buildPaymentHistoryForShare. resolveShareToken
// uses it for the payments:read projection so the self-healed publicShares doc carries
// the same member-safe history the React writer produces (cache ↔ CF parity).

describe('buildPaymentHistoryForShare (#356)', () => {
    const payments = [
        { id: 'p1', memberId: 1, amount: 100, receivedAt: '2026-01-10T00:00:00.000Z', method: 'zelle', note: 'Jan' },
        { id: 'p2', memberId: 1, amount: 50, receivedAt: '2026-03-05T00:00:00.000Z', method: 'venmo', note: 'secret' },
        { id: 'p3', memberId: 2, amount: 25, receivedAt: '2026-02-01T00:00:00.000Z', method: 'check' },
        { id: 'pX', memberId: 9, amount: 999, receivedAt: '2026-04-01T00:00:00.000Z', method: 'zelle' },
    ];

    it('projects the household (primary + linked) newest-first with only safe fields', () => {
        const res = buildPaymentHistoryForShare(payments, [1, 2]);
        assert.equal(res.count, 3);
        assert.deepEqual(res.payments.map((p) => p.id), ['p2', 'p3', 'p1']);
        // member-safe fields only — the free-text note is never exposed
        assert.deepEqual(Object.keys(res.payments[0]).sort(), ['amount', 'date', 'id', 'method']);
    });

    it('excludes other households and reversed/reversal entries (items sum to totalPaid)', () => {
        const ledger = [
            { id: 'a', memberId: 1, amount: 100, receivedAt: '2026-01-01T00:00:00.000Z', method: 'zelle' },
            { id: 'b', memberId: 1, amount: 40, receivedAt: '2026-02-01T00:00:00.000Z', method: 'venmo', reversed: true },
            { id: 'b-rev', memberId: 1, amount: -40, receivedAt: '2026-02-02T00:00:00.000Z', method: 'venmo', type: 'reversal' },
            { id: 'pX', memberId: 9, amount: 999, receivedAt: '2026-03-01T00:00:00.000Z', method: 'zelle' },
        ];
        const res = buildPaymentHistoryForShare(ledger, [1]);
        assert.deepEqual(res.payments.map((p) => p.id), ['a']);
        assert.equal(res.payments.reduce((s, p) => s + p.amount, 0), 100);
    });

    it('returns empty for no payments or an unknown household', () => {
        assert.deepEqual(buildPaymentHistoryForShare([], [1]), { payments: [], count: 0 });
        assert.deepEqual(buildPaymentHistoryForShare(payments, [99]), { payments: [], count: 0 });
        assert.deepEqual(buildPaymentHistoryForShare(undefined, [1]), { payments: [], count: 0 });
    });

    it('preserves full amount precision (no float-fragile per-item rounding)', () => {
        // 1.005 must not be lossily rounded here; amounts round only on display, so the
        // line items keep summing to the raw totalPaid the summary shows.
        const ledger = [{ id: 'h1', memberId: 1, amount: 1.005, receivedAt: '2026-01-01T00:00:00.000Z', method: 'zelle' }];
        const res = buildPaymentHistoryForShare(ledger, [1]);
        assert.equal(res.payments[0].amount, 1.005);
    });
});

// ──────── projectMemberDisputes (#320) ────────
//
// resolveShareToken projects the member's disputes for the share view. Charge
// Notices (#320) ride the same `disputes` subcollection but are outbound Requests,
// so they must be excluded from the disputes:read projection the same way useDisputes
// excludes them client-side (ADR 0002, ADR 0005). The member contests a charge via a
// Review Request, not by seeing the Charge Notice as one.

describe('projectMemberDisputes (#320)', () => {
    function tsDoc(obj) {
        // Emulate a Firestore doc snapshot with createdAt as a Timestamp-like value.
        return obj;
    }

    it('excludes charge_notice docs from the disputes projection', () => {
        const docs = [
            tsDoc({ id: 'd1', billId: 5, billName: 'Internet', message: 'Wrong', status: 'open' }),
            tsDoc({ id: 'cn1', kind: 'charge_notice', amount: 25, status: 'open' }),
            tsDoc({ id: 'd2', billId: 6, billName: 'Phone', message: 'Also wrong', status: 'in_review' })
        ];
        const out = projectMemberDisputes(docs);
        const ids = out.map((d) => d.id);
        assert.ok(ids.includes('d1'));
        assert.ok(ids.includes('d2'));
        assert.ok(!ids.includes('cn1'));
    });

    it('normalizes legacy statuses and exposes member-safe review fields', () => {
        const docs = [
            { id: 'd1', billId: 5, billName: 'Internet', message: 'Hi', proposedCorrection: 'Fix', status: 'pending', userReview: { state: 'requested' } }
        ];
        const out = projectMemberDisputes(docs);
        assert.equal(out[0].status, 'open'); // pending → open
        assert.equal(out[0].billName, 'Internet');
        assert.equal(out[0].proposedCorrection, 'Fix');
        assert.deepEqual(out[0].userReview, { state: 'requested' });
    });

    it('tolerates an empty or missing input', () => {
        assert.deepEqual(projectMemberDisputes([]), []);
        assert.deepEqual(projectMemberDisputes(undefined), []);
    });
});

// ──────── getServiceCreditTotalForMember (#321) ────────
//
// resolveShareToken reduces the member-facing combinedAnnual by the household's
// active Service Credits, so the Cloud Function fallback (cache-miss / stale-refresh,
// self-healed back into publicShares) agrees with the React buildPublicShareData writer.
// This is the shared helper behind that.

describe('getServiceCreditTotalForMember (#321)', () => {
    it('sums active service_credit records for the member only', () => {
        const adj = [
            { id: 's1', memberId: 1, kind: 'service_credit', status: 'active', amount: 50 },
            { id: 's2', memberId: 1, kind: 'service_credit', status: 'active', amount: 20 },
            { id: 's3', memberId: 2, kind: 'service_credit', status: 'active', amount: 999 } // other member
        ];
        assert.equal(getServiceCreditTotalForMember(adj, 1), 70);
    });

    it('excludes voided credits and other owedAdjustment kinds', () => {
        const adj = [
            { id: 's1', memberId: 1, kind: 'service_credit', status: 'voided', amount: 999 },
            { id: 'u1', memberId: 1, kind: 'usage_charge', status: 'billed', amount: 999 },
            { id: 's2', memberId: 1, kind: 'service_credit', status: 'active', amount: 30 }
        ];
        assert.equal(getServiceCreditTotalForMember(adj, 1), 30);
    });

    it('drops non-finite, negative, and missing amounts (no coercion)', () => {
        const adj = [
            { id: 's1', memberId: 1, kind: 'service_credit', status: 'active', amount: NaN },
            { id: 's2', memberId: 1, kind: 'service_credit', status: 'active', amount: -5 },
            { id: 's3', memberId: 1, kind: 'service_credit', status: 'active' }, // missing
            { id: 's4', memberId: 1, kind: 'service_credit', status: 'active', amount: 12.5 }
        ];
        assert.equal(getServiceCreditTotalForMember(adj, 1), 12.5);
    });

    it('tolerates empty or missing input', () => {
        assert.equal(getServiceCreditTotalForMember([], 1), 0);
        assert.equal(getServiceCreditTotalForMember(undefined, 1), 0);
    });
});

// ──────── buildServiceCreditsForShare (#337) ────────
//
// resolveShareToken surfaces the household's active Service Credits as member-safe line
// items (reason, billName, amount) so the self-healed publicShares doc and the live
// response explain the reduced combinedAnnualTotal exactly as the React writer does.
// CommonJS mirror of src/lib/share.js buildServiceCreditsForShare.

describe('buildServiceCreditsForShare (#337)', () => {
    const bills = [
        { id: 'b1', name: 'Internet', members: [1, 2] },
        { id: 'b2', name: 'Streaming', members: [1] }
    ];

    it('aggregates a bill-level split into one line and totals the household credits', () => {
        const adj = [
            { id: 'c1', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 45, reason: 'Outage', status: 'active' },
            { id: 'c2', memberId: 2, billId: 'b1', kind: 'service_credit', amount: 45, reason: 'Outage', status: 'active' }
        ];
        const res = buildServiceCreditsForShare(bills, adj, 1, [2]);
        assert.equal(res.items.length, 1);
        assert.deepEqual(res.items[0], { reason: 'Outage', billName: 'Internet', amount: 90 });
        assert.equal(res.total, 90);
    });

    it('scopes to the household (primary + linked) and excludes other households', () => {
        const adj = [
            { id: 'c1', memberId: 2, billId: 'b1', kind: 'service_credit', amount: 10, reason: 'Linked', status: 'active' },
            { id: 'c2', memberId: 9, billId: 'b1', kind: 'service_credit', amount: 99, reason: 'Other', status: 'active' }
        ];
        const res = buildServiceCreditsForShare(bills, adj, 1, [2]);
        assert.equal(res.total, 10);
        assert.deepEqual(res.items.map((i) => i.reason), ['Linked']);
    });

    it('excludes voided credits, usage charges, carry seeds, and non-positive amounts', () => {
        const adj = [
            { id: 'c1', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 50, reason: 'V', status: 'voided' },
            { id: 'c2', memberId: 1, billId: 'b1', kind: 'usage_charge', amount: 50, reason: 'U', status: 'active' },
            { id: 'c3', memberId: 1, kind: 'carry_opening', amount: -50, status: 'active' },
            { id: 'c4', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 0, reason: 'Z', status: 'active' }
        ];
        const res = buildServiceCreditsForShare(bills, adj, 1, []);
        assert.equal(res.items.length, 0);
        assert.equal(res.total, 0);
    });

    it('total matches getServiceCreditTotalForMember summed across the household (parity)', () => {
        const adj = [
            { id: 'c1', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 30, reason: 'Outage', status: 'active' },
            { id: 'c2', memberId: 2, billId: 'b2', kind: 'service_credit', amount: 12.5, reason: 'Drop', status: 'active' }
        ];
        const viaTotal = getServiceCreditTotalForMember(adj, 1) + getServiceCreditTotalForMember(adj, 2);
        assert.equal(buildServiceCreditsForShare(bills, adj, 1, [2]).total, viaTotal);
    });

    it('rounds once after aggregation, avoiding per-add cent drift', () => {
        // Two sub-cent credits on the same bill+reason: rounding on each add would give
        // 0.02 (round(0.005) + round(0.005)); rounding once after aggregation gives 0.01,
        // preserving cent-level parity with the raw service-credit sum.
        const adj = [
            { id: 'c1', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 0.005, reason: 'Proration', status: 'active' },
            { id: 'c2', memberId: 1, billId: 'b1', kind: 'service_credit', amount: 0.005, reason: 'Proration', status: 'active' }
        ];
        const res = buildServiceCreditsForShare(bills, adj, 1, []);
        assert.equal(res.items.length, 1);
        assert.equal(res.items[0].amount, 0.01);
        assert.equal(res.total, 0.01);
    });

    it('tolerates empty / missing input', () => {
        assert.deepEqual(buildServiceCreditsForShare(bills, [], 1, []), { items: [], total: 0 });
        assert.deepEqual(buildServiceCreditsForShare(undefined, undefined, 1, undefined), { items: [], total: 0 });
    });
});

// ──────── getHouseholdOpeningBalance (#322) ────────
//
// resolveShareToken folds the household's netted carried opening balance into the
// member-facing combinedAnnual (a carried credit lowers owed, a carried charge raises
// it), so the Cloud Function fallback agrees with the React buildPublicShareData writer
// and never self-heals an uncarried total. CommonJS mirror of the client
// getHouseholdOpeningBalance — SIGNED sum of carry_opening seeds across the household.

describe('getHouseholdOpeningBalance (#322)', () => {
    it('sums signed carry_opening seeds across the primary and linked members', () => {
        const member = { id: 1, linkedMembers: [2] };
        const adj = [
            { id: 'c1', memberId: 1, kind: 'carry_opening', amount: -80, status: 'carried_in' }, // carried credit
            { id: 'c2', memberId: 2, kind: 'carry_opening', amount: 30, status: 'carried_in' },  // carried charge
            { id: 'c3', memberId: 9, kind: 'carry_opening', amount: 500, status: 'carried_in' }  // other household
        ];
        assert.equal(getHouseholdOpeningBalance(member, adj), -50); // −80 + 30
    });

    it('excludes voided seeds and other owedAdjustment kinds', () => {
        const member = { id: 1, linkedMembers: [] };
        const adj = [
            { id: 'c1', memberId: 1, kind: 'carry_opening', amount: -80, status: 'voided' },        // voided
            { id: 'u1', memberId: 1, kind: 'usage_charge', amount: 999, status: 'deferred' },        // not a seed
            { id: 's1', memberId: 1, kind: 'service_credit', amount: 999, status: 'active' },        // not a seed
            { id: 'c2', memberId: 1, kind: 'carry_opening', amount: 25, status: 'carried_in' }
        ];
        assert.equal(getHouseholdOpeningBalance(member, adj), 25);
    });

    it('keeps the sign (carried credit negative, carried charge positive)', () => {
        const credit = { id: 1, linkedMembers: [] };
        assert.equal(getHouseholdOpeningBalance(credit, [{ id: 'c', memberId: 1, kind: 'carry_opening', amount: -120, status: 'carried_in' }]), -120);
        assert.equal(getHouseholdOpeningBalance(credit, [{ id: 'c', memberId: 1, kind: 'carry_opening', amount: 40, status: 'carried_in' }]), 40);
    });

    it('drops non-finite amounts and tolerates empty / missing input', () => {
        const member = { id: 1, linkedMembers: [] };
        assert.equal(getHouseholdOpeningBalance(member, [{ id: 'c', memberId: 1, kind: 'carry_opening', amount: NaN, status: 'carried_in' }]), 0);
        assert.equal(getHouseholdOpeningBalance(member, []), 0);
        assert.equal(getHouseholdOpeningBalance(member, undefined), 0);
        assert.equal(getHouseholdOpeningBalance(undefined, []), 0);
    });
});

// ──────────────── submitDispute validation helpers ─────────────

describe('buildCarriedItemsForShare (#602)', () => {
    it('projects fixture 7 as signed household lines without adding credit detail again', () => {
        const members = [{ id: 1, name: 'Ada', linkedMembers: [2] }, { id: 2, name: 'Kenji' }];
        const items = [
            { sourceId: 'tu-1', memberId: 1, kind: 'usage_charge', basis: 'price_change', billName: 'Northline', description: 'Price rose in July.', amount: 12, calc: { months: 6 } },
            { sourceId: 'tu-2', memberId: 2, kind: 'usage_charge', basis: 'price_change', billName: 'Northline', description: 'Price rose in July.', amount: 12 },
            { sourceId: 'carry', memberId: 1, kind: 'credit', basis: 'credit', billName: null, description: "Your household's 2026 credit", amount: -22,
                detail: [{ kind: 'remainder', description: 'Other 2026 overpayment', amount: -22, sourceId: 'private' }] }
        ];
        const result = buildCarriedItemsForShare(members, [], [{ memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: 2, items }], 1, [2]);
        assert.deepEqual(result, {
            fromYear: '2026', notApplied: 0, remainingCredit: 0, unusedCredit: 0, total: 2,
            items: [
                { memberId: 1, memberName: 'Ada', kind: 'usage_charge', basis: 'price_change', billName: 'Northline', description: 'Price rose in July.', amount: 12, detail: [] },
                { memberId: 2, memberName: 'Kenji', kind: 'usage_charge', basis: 'price_change', billName: 'Northline', description: 'Price rose in July.', amount: 12, detail: [] },
                { memberId: 1, memberName: 'Ada', kind: 'credit', basis: 'credit', billName: null, description: "Your household's 2026 credit", amount: -22,
                    detail: [{ memberId: null, memberName: null, kind: 'remainder', basis: null, billName: null, description: 'Other 2026 overpayment', amount: -22 }] }
            ]
        });
    });

    it('whitelists top-level and detail fields and rejects foreign-household attribution', () => {
        const detail = Object.freeze({ sourceId: 'private-credit', memberId: 2, memberName: 'forged', basis: 'ended', billName: 'Ended service', description: 'Ended in August.', amount: -20, calc: { private: true }, adminNote: 'private', detail: [{ secret: 'nested' }] });
        const credit = Object.freeze({ sourceId: 'private-carry', memberId: 1, kind: 'credit', basis: 'credit', description: 'Household credit', amount: -20, adminNote: 'private', detail: Object.freeze([detail, { memberId: 9, description: 'Other household private text', amount: -99 }]) });
        const adjustments = Object.freeze([
            { memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: -20, items: [credit, { memberId: 9, description: 'Foreign item', amount: 99 }] },
            { memberId: 9, kind: 'carry_opening', status: 'carried_in', fromYear: 'private', amount: 300, items: [{ memberId: 9, amount: 300 }] },
            { memberId: 2, kind: 'carry_opening', status: 'voided', fromYear: '2026', amount: 100 },
            { memberId: 1, kind: 'usage_charge', status: 'deferred', amount: 100 }
        ]);
        const members = [{ id: 1, name: 'Ada' }, { id: 2, name: 'Kenji' }, { id: 9, name: 'Private' }];
        const result = buildCarriedItemsForShare(members, [], adjustments, 1, [2]);
        assert.equal(result.total, -20);
        assert.equal(result.total, getHouseholdOpeningBalance({ id: 1, linkedMembers: [2] }, adjustments));
        assert.equal(result.items.length, 1);
        assert.deepEqual(result.items[0].detail, [{ memberId: 2, memberName: 'Kenji', kind: 'service_credit', basis: 'ended', billName: 'Ended service', description: 'Ended in August.', amount: -20 }]);
        assert.ok(!JSON.stringify(result).includes('private'));
        assert.ok(!JSON.stringify(result).includes('Foreign'));
        result.items[0].detail[0].description = 'changed output';
        assert.equal(detail.description, 'Ended in August.');
    });

    it('keeps one legacy line per primary or linked seed without looking up current bill names', () => {
        const adjustments = [
            { memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: -20 },
            { memberId: 2, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: 5 }
        ];
        assert.deepEqual(buildCarriedItemsForShare([], [], adjustments, 1, [2]), {
            fromYear: '2026', notApplied: 15, remainingCredit: 15, unusedCredit: 15, total: -15,
            items: [{ kind: 'legacy', description: 'Carried from 2026', amount: -20 }, { kind: 'legacy', description: 'Carried from 2026', amount: 5 }]
        });
    });

    for (const [name, bill, serviceCredit, incoming, notApplied, remainingCredit] of [
        ['fixture9 empty year', 0, 0, -132, 0, 132],
        ['fixture9 partial use', 60, 0, -132, 0, 72],
        ['fixture10l excess Service Credit', 100, 200, -20, 100, 20],
        ['no incoming money', 100, 200, 0, 100, 0]
    ]) {
        it(`separates the forfeited Service Credit excess and remaining money (#688): ${name}`, () => {
            const adjustments = [
                { memberId: 1, kind: 'service_credit', status: 'active', amount: serviceCredit },
                ...(incoming ? [{ memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: incoming }] : [])
            ];
            const result = buildCarriedItemsForShare([{ id: 1 }], [{ amount: bill, billingFrequency: 'annual', members: [1] }], adjustments, 1, []);
            // The payload's notApplied is the whole floor remainder (additive for a page
            // loaded before #688); the forfeited excess is what is left after the unused credit.
            assert.equal(Math.round((result.notApplied - result.unusedCredit) * 100), notApplied * 100);
            assert.equal(result.notApplied, notApplied + remainingCredit);
            assert.equal(result.remainingCredit, remainingCredit);
            assert.equal(result.total, incoming);
        });
    }

    it('aggregates fractional household bill shares before cent rounding', () => {
        const result = buildCarriedItemsForShare([{ id: 1 }, { id: 2 }, { id: 3 }],
            [{ amount: 100, billingFrequency: 'annual', members: [1, 2, 3] }],
            [{ memberId: 1, kind: 'carry_opening', status: 'carried_in', amount: -100, fromYear: '2026' }], 1, [2]);
        // Two thirds of $100 is $66.67, not two individually rounded $33.33 shares.
        assert.equal(result.notApplied, 33.33);
        assert.equal(result.unusedCredit, 33.33);
        assert.equal(result.remainingCredit, 33.33);
    });

    it('states nothing remaining for a seed a pre-#688 rollover stamped carriedForwardTo', () => {
        const seed = { memberId: 1, kind: 'carry_opening', status: 'carried_in', amount: -132, fromYear: '2026' };
        const project = (row) => buildCarriedItemsForShare([{ id: 1 }], [{ amount: 60, billingFrequency: 'annual', members: [1] }], [row], 1, []);
        assert.equal(project(seed).remainingCredit, 72);
        assert.equal(project({ ...seed, carriedForwardTo: '2027' }).remainingCredit, 0);
    });

    for (const [credit, total, notApplied] of [[10, 0, 100], [5, 5, 95]]) {
        it(`fixture 10n keeps net ${total} carry from promising a freed $${credit} credit`, () => {
            const result = buildCarriedItemsForShare([{ id: 1, name: 'Ada' }],
                [{ amount: 100, billingFrequency: 'annual', members: [1] }], [
                    { memberId: 1, kind: 'service_credit', status: 'active', amount: 200 },
                    { memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: total,
                        items: [{ memberId: 1, kind: 'usage_charge', amount: 10 }, { memberId: 1, kind: 'credit', amount: -credit }] }
                ], 1, []);
            assert.equal(result.notApplied, notApplied);
            assert.equal(result.remainingCredit, 0);
            assert.equal(result.total, total);
            assert.deepEqual(result.items.map((item) => item.amount), [10, -credit]);
        });
    }

    it('property: remaining credit equals the household Credit the rollover carries across mixed seeds and Service Credit excess (#688)', async () => {
        const { buildCarryForwardSummary } = await import('../src/lib/billing-year.js');
        let randomState = 0x60210;
        const random = (max) => {
            randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
            return randomState % max;
        };
        for (let run = 0; run < 400; run++) {
            const members = [{ id: 1, name: 'Ada', linkedMembers: [2] }, { id: 2, name: 'Kenji', linkedMembers: [] }, { id: 3, name: 'Other', linkedMembers: [] }];
            const bills = Array.from({ length: 2 }, (_, i) => ({
                id: i, amount: random(20001) / 100, billingFrequency: random(2) ? 'monthly' : 'annual', members: [1, 2, 3]
            }));
            const adjustments = members.flatMap((member) => {
                const charge = random(20001) / 100;
                const credit = random(20001) / 100;
                const amount = Math.round((charge - credit) * 100) / 100;
                const serviceCredit = random(50001) / 100;
                return [
                    { id: `seed-${member.id}`, memberId: member.id, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount,
                        items: [{ sourceId: `charge-${member.id}`, memberId: member.id, kind: 'usage_charge', amount: charge }, { sourceId: `credit-${member.id}`, memberId: member.id, kind: 'credit', amount: -credit,
                            detail: [{ sourceId: `credit-detail-${member.id}`, memberId: member.id, kind: 'remainder', amount: -credit }] }] },
                    ...(serviceCredit ? [{ id: `sc-${member.id}`, memberId: member.id, kind: 'service_credit', status: 'active', amount: serviceCredit }] : []),
                    { id: `voided-${member.id}`, memberId: member.id, kind: 'carry_opening', status: 'voided', amount: -1000 }
                ];
            });
            const carry = buildCarryForwardSummary(members, bills, [], [], adjustments, {});
            assert.equal(carry.ok, true, `run ${run}: ${JSON.stringify(carry.holds || carry.households.filter(h => !h.ok))}`);
            for (const memberId of [1, 3]) {
                const linkedIds = memberId === 1 ? [2] : [];
                const result = buildCarriedItemsForShare(members, bills, adjustments, memberId, linkedIds);
                // No payments, refunds or billed charges here, so the whole Credit is the
                // unused carried-in credit and the rollover disposes exactly that amount.
                const household = carry.households.find((row) => row.primaryMemberId === memberId);
                assert.equal(result.remainingCredit, household?.credit || 0, `run ${run}, household ${memberId}`);
                assert.equal(result.total, getHouseholdOpeningBalance({ id: memberId, linkedMembers: linkedIds }, adjustments));
                assert.ok(result.items.every((item) => [memberId, ...linkedIds].includes(item.memberId)));
            }
        }
    });

    it('returns a serializable empty projection for missing inputs', () => {
        assert.deepEqual(buildCarriedItemsForShare(undefined, undefined, undefined, 1, undefined), {
            fromYear: null, notApplied: 0, remainingCredit: 0, unusedCredit: 0, total: 0, items: []
        });
    });
});

describe('validateToken', () => {
    it('rejects null/undefined token', () => {
        assert.equal(validateToken(null).valid, false);
        assert.equal(validateToken(undefined).valid, false);
    });

    it('rejects non-string token', () => {
        assert.equal(validateToken(12345).valid, false);
        assert.equal(validateToken({}).valid, false);
    });

    it('rejects short tokens', () => {
        assert.equal(validateToken('abc').valid, false);
        assert.equal(validateToken('a'.repeat(31)).valid, false);
    });

    it('accepts valid 64-char hex token', () => {
        const token = 'a'.repeat(64);
        assert.equal(validateToken(token).valid, true);
    });

    it('accepts token of exactly 32 characters', () => {
        assert.equal(validateToken('x'.repeat(32)).valid, true);
    });
});

describe('validateDisputeInput', () => {
    const validInput = {
        billId: 1,
        billName: 'Internet',
        message: 'This amount seems wrong.',
        proposedCorrection: null,
    };

    it('accepts valid dispute input', () => {
        assert.equal(validateDisputeInput(validInput).valid, true);
    });

    it('rejects missing billId', () => {
        const result = validateDisputeInput({ ...validInput, billId: undefined });
        assert.equal(result.valid, false);
        assert.ok(result.error.includes('bill'));
    });

    it('rejects non-numeric billId', () => {
        const result = validateDisputeInput({ ...validInput, billId: 'abc' });
        assert.equal(result.valid, false);
    });

    it('rejects missing billName', () => {
        const result = validateDisputeInput({ ...validInput, billName: '' });
        assert.equal(result.valid, false);
    });

    it('rejects missing message', () => {
        const result = validateDisputeInput({ ...validInput, message: '' });
        assert.equal(result.valid, false);
        assert.ok(result.error.includes('message'));
    });

    it('rejects whitespace-only message', () => {
        const result = validateDisputeInput({ ...validInput, message: '   ' });
        assert.equal(result.valid, false);
    });

    it('rejects message exceeding 2000 characters', () => {
        const result = validateDisputeInput({ ...validInput, message: 'x'.repeat(2001) });
        assert.equal(result.valid, false);
        assert.ok(result.error.includes('2000'));
    });

    it('accepts message of exactly 2000 characters', () => {
        const result = validateDisputeInput({ ...validInput, message: 'x'.repeat(2000) });
        assert.equal(result.valid, true);
    });

    it('rejects proposedCorrection exceeding 500 characters', () => {
        const result = validateDisputeInput({ ...validInput, proposedCorrection: 'x'.repeat(501) });
        assert.equal(result.valid, false);
        assert.ok(result.error.includes('500'));
    });

    it('accepts proposedCorrection of exactly 500 characters', () => {
        const result = validateDisputeInput({ ...validInput, proposedCorrection: 'x'.repeat(500) });
        assert.equal(result.valid, true);
    });

    it('accepts null proposedCorrection', () => {
        const result = validateDisputeInput({ ...validInput, proposedCorrection: null });
        assert.equal(result.valid, true);
    });
});

describe('DISPUTE_RATE_LIMIT', () => {
    it('is set to a reasonable value', () => {
        assert.equal(typeof DISPUTE_RATE_LIMIT, 'number');
        assert.ok(DISPUTE_RATE_LIMIT > 0 && DISPUTE_RATE_LIMIT <= 100);
    });
});

describe('EVIDENCE_URL_EXPIRY_MS', () => {
    it('is 1 hour in milliseconds', () => {
        assert.equal(EVIDENCE_URL_EXPIRY_MS, 60 * 60 * 1000);
    });
});

describe('LINK_REQUEST_RATE_WINDOW_MS', () => {
    it('is 24 hours in milliseconds', () => {
        assert.equal(LINK_REQUEST_RATE_WINDOW_MS, 24 * 60 * 60 * 1000);
    });
});

// ──────────────── submitRefundConfirmation (#319) ─────────────────────
//
// The Refund Notice confirm/not_received path. Members never write Firestore
// directly — the submitRefundConfirmation Cloud Function records the outcome on
// the member's OWN refund_notice Request (ADR 0002, ADR 0005 per-member scope).

describe('REFUND_NOTICE_KIND (functions)', () => {
    it('matches the client substrate discriminator', () => {
        assert.equal(REFUND_NOTICE_KIND, 'refund_notice');
    });
});

describe('validateRefundConfirmationInput', () => {
    it('accepts confirm with a valid notice id', () => {
        const r = validateRefundConfirmationInput({ noticeId: 'abc', outcome: 'confirm' });
        assert.equal(r.valid, true);
    });

    it('accepts not_received with a valid notice id', () => {
        const r = validateRefundConfirmationInput({ noticeId: 'abc', outcome: 'not_received' });
        assert.equal(r.valid, true);
    });

    it('rejects a missing notice id', () => {
        const r = validateRefundConfirmationInput({ noticeId: '', outcome: 'confirm' });
        assert.equal(r.valid, false);
        assert.equal(r.status, 400);
    });

    it('rejects a non-string notice id', () => {
        assert.equal(validateRefundConfirmationInput({ noticeId: 123, outcome: 'confirm' }).valid, false);
    });

    it('rejects an unknown outcome (no arbitrary field writes)', () => {
        const r = validateRefundConfirmationInput({ noticeId: 'abc', outcome: 'approved_by_user' });
        assert.equal(r.valid, false);
    });

    it('rejects a missing outcome', () => {
        assert.equal(validateRefundConfirmationInput({ noticeId: 'abc' }).valid, false);
    });
});

describe('filterMemberRefundNotices', () => {
    // ADR 0005 lesson: a member sees only THEIR OWN refund notices — never the
    // whole household. A refund is issued to the primary, so it appears on the
    // primary's share only.
    const docs = [
        { id: 'n1', kind: 'refund_notice', memberId: 1, amount: 100 },
        { id: 'n2', kind: 'refund_notice', memberId: 2, amount: 50 },
        { id: 'd1', memberId: 1, billId: 9, message: 'review request' }, // a Review Request (no kind)
        { id: 'n3', kind: 'refund_notice', memberId: 1, amount: 25 },
    ];

    it('returns only refund_notice docs for the token member', () => {
        const out = filterMemberRefundNotices(docs, 1);
        const ids = out.map(d => d.id).sort();
        assert.deepEqual(ids, ['n1', 'n3']);
    });

    it('excludes other members notices (no household expansion)', () => {
        const out = filterMemberRefundNotices(docs, 1);
        assert.ok(!out.some(d => d.memberId !== 1));
        assert.ok(!out.some(d => d.id === 'n2'));
    });

    it('excludes Review Requests (kind-less docs)', () => {
        const out = filterMemberRefundNotices(docs, 1);
        assert.ok(!out.some(d => d.id === 'd1'));
    });

    it('returns an empty array when the member has no notices', () => {
        assert.deepEqual(filterMemberRefundNotices(docs, 99), []);
    });

    it('projects only presentational fields (no tokenHash leak)', () => {
        const withToken = [{ id: 'n1', kind: 'refund_notice', memberId: 1, amount: 100, method: 'venmo', reason: 'Overpaid', confirmation: null, tokenHash: 'secret-hash' }];
        const out = filterMemberRefundNotices(withToken, 1);
        assert.equal(out.length, 1);
        assert.equal(out[0].tokenHash, undefined);
        assert.equal(out[0].amount, 100);
        assert.equal(out[0].reason, 'Overpaid');
        assert.equal(out[0].confirmation, null);
    });
});

// ──────────────── submitDispute bill lookup ───────────────────

describe('findDisputableBill', () => {
    const year = { bills: [
        { id: 1, name: 'Internet', members: [10, 11] },
        { id: 2, name: 'Phone', members: [11] },
    ] };

    it('returns the server-side bill when the member is assigned', () => {
        const bill = findDisputableBill(year, 1, 10);
        assert.equal(bill.name, 'Internet');
    });

    it('returns null when the member is not on the bill', () => {
        assert.equal(findDisputableBill(year, 2, 10), null);
    });

    it('returns null for an unknown bill id', () => {
        assert.equal(findDisputableBill(year, 99, 10), null);
    });

    it('returns null for missing year data or malformed bills', () => {
        assert.equal(findDisputableBill(undefined, 1, 10), null);
        assert.equal(findDisputableBill({ bills: [{ id: 1, name: 'X' }] }, 1, 10), null);
    });
});

// ──────────────── getEvidenceUrl path scoping ─────────────────

describe('isEvidencePathForDispute', () => {
    it('accepts an object inside the owner/dispute evidence folder', () => {
        assert.equal(isEvidencePathForDispute('users/owner1/disputes/d1/123_receipt.pdf', 'owner1', 'd1'), true);
    });

    it('rejects another owner\'s folder', () => {
        assert.equal(isEvidencePathForDispute('users/owner2/disputes/d1/123_receipt.pdf', 'owner1', 'd1'), false);
    });

    it('rejects another dispute of the same owner', () => {
        assert.equal(isEvidencePathForDispute('users/owner1/disputes/d2/123_receipt.pdf', 'owner1', 'd1'), false);
        assert.equal(isEvidencePathForDispute('users/owner1/disputes/d10/x.pdf', 'owner1', 'd1'), false);
    });

    it('rejects arbitrary bucket objects, the bare folder, and non-strings', () => {
        assert.equal(isEvidencePathForDispute('other/file.pdf', 'owner1', 'd1'), false);
        assert.equal(isEvidencePathForDispute('users/owner1/disputes/d1/', 'owner1', 'd1'), false);
        assert.equal(isEvidencePathForDispute(undefined, 'owner1', 'd1'), false);
        assert.equal(isEvidencePathForDispute('users/owner1/disputes/d1/x.pdf', '', 'd1'), false);
    });
});

// ──────────────── processMailQueue sender policy ──────────────

describe('collectAllowedRecipients', () => {
    it('includes the sender and every household member email across years, normalized', () => {
        const allowed = collectAllowedRecipients(' Owner@Example.com ', [
            { familyMembers: [{ email: 'Alice@Example.com' }, { email: '' }, { name: 'NoEmail' }] },
            { familyMembers: [{ email: 'bob@example.com ' }] },
            {},
        ]);
        assert.deepEqual([...allowed].sort(), ['alice@example.com', 'bob@example.com', 'owner@example.com']);
    });

    it('does not include addresses outside the sender\'s data', () => {
        const allowed = collectAllowedRecipients('owner@example.com', [{ familyMembers: [{ email: 'alice@example.com' }] }]);
        assert.equal(allowed.has(normalizeEmail('stranger@example.com')), false);
        assert.equal(allowed.has(normalizeEmail('ALICE@example.com')), true);
    });

    it('tolerates a missing sender email and missing years', () => {
        assert.equal(collectAllowedRecipients(null, undefined).size, 0);
    });
});

describe('nextMailRateState', () => {
    const now = 1_700_000_000_000;

    it('starts a fresh window when there is no state', () => {
        assert.deepEqual(nextMailRateState(null, now), { allowed: true, next: { windowStartMs: now, count: 1 } });
    });

    it('increments within the window', () => {
        const r = nextMailRateState({ windowStartMs: now - 1000, count: 5 }, now);
        assert.deepEqual(r, { allowed: true, next: { windowStartMs: now - 1000, count: 6 } });
    });

    it('denies once the limit is reached within the window', () => {
        const r = nextMailRateState({ windowStartMs: now - 1000, count: MAIL_RATE_LIMIT }, now);
        assert.equal(r.allowed, false);
    });

    it('resets after the window elapses', () => {
        const r = nextMailRateState({ windowStartMs: now - MAIL_RATE_WINDOW_MS, count: MAIL_RATE_LIMIT }, now);
        assert.deepEqual(r, { allowed: true, next: { windowStartMs: now, count: 1 } });
    });
});

describe('markdownToPlainText (processMailQueue text alternative)', () => {
    it('strips bold/italic markers and heading markers', () => {
        assert.equal(markdownToPlainText('**Message:** hi *there*\n## Payment Options'), 'Message: hi there\nPayment Options');
    });

    it('renders links as "label (url)", or the bare URL when label === url', () => {
        assert.equal(markdownToPlainText('[View](https://a.example/x)'), 'View (https://a.example/x)');
        assert.equal(markdownToPlainText('[https://v.example](https://v.example)'), 'https://v.example');
    });

    it('turns backslash escapes into the literal character', () => {
        assert.equal(markdownToPlainText('\\- a 2\\*3 \\[b\\] c\\\\d 1\\. e \\> f \\# g \\=== h'), '- a 2*3 [b] c\\d 1. e > f # g === h');
    });

    it('leaves list, quote and plain lines as they are', () => {
        assert.equal(markdownToPlainText('- a\n1. b\n> c\nplain 2 * 3'), '- a\n1. b\n> c\nplain 2 * 3');
    });
});

// ──────────────── processMailQueue claim lease (#471) ──────────────

const MAIL_NOW = 1_700_000_000_000;
const pendingMail = { to: 'ada@example.com', subject: 'Invoice', body: 'Hello', uid: 'owner', origin: 'server', status: 'pending', createdAt: Timestamp.fromMillis(MAIL_NOW) };
const claimedMail = (ageMs, extra = {}) => ({ ...pendingMail, status: 'processing', claimId: 'crashed', claimedAt: Timestamp.fromMillis(MAIL_NOW - ageMs), ...extra });

describe('decideMailClaim (#471)', () => {
    const decide = (data, createdMs = MAIL_NOW - MAIL_CLAIM_LEASE_MS) => decideMailClaim(data, MAIL_NOW, createdMs);

    it('claims a pending document', () => {
        assert.equal(decide(pendingMail), 'claim');
    });

    it('leaves a live lease alone until the lease has fully elapsed', () => {
        assert.equal(decide(claimedMail(0)), 'wait');
        assert.equal(decide(claimedMail(MAIL_CLAIM_LEASE_MS - 1)), 'wait');
        assert.equal(decide(claimedMail(MAIL_CLAIM_LEASE_MS)), 'claim');
    });

    it('never reclaims settled or unrecognized statuses, however old the claim', () => {
        for (const status of ['sent', 'error', 'unknown', 'blocked', undefined]) {
            assert.equal(decide(claimedMail(MAIL_CLAIM_LEASE_MS * 2, { status })), 'skip', String(status));
        }
    });

    it('never reclaims a claim whose time is missing, malformed or in the future', () => {
        const old = MAIL_NOW - MAIL_CLAIM_LEASE_MS * 2;
        for (const claimedAt of [undefined, null, 0, old, new Date(old).toISOString(), { seconds: old / 1000 }, Timestamp.fromMillis(MAIL_NOW + 1)]) {
            assert.equal(decide(claimedMail(0, { claimedAt })), 'skip', JSON.stringify(claimedAt));
        }
        assert.equal(decide({ ...pendingMail, status: 'processing' }), 'skip');
    });

    it('never reclaims a versioned Charge Notice intent or any other non-generic format', () => {
        for (const extra of [{ version: 1 }, { chargeNoticeId: 'n1' }, { schemaVersion: 1, attempt: 1 }, { someFutureField: null }]) {
            assert.equal(decide(claimedMail(MAIL_CLAIM_LEASE_MS * 2, extra)), 'skip', JSON.stringify(extra));
        }
    });

    it('expires instead of re-sending once the provider may have forgotten the idempotency key', () => {
        const stale = claimedMail(MAIL_CLAIM_LEASE_MS);
        assert.equal(decide(stale, MAIL_NOW - MAIL_RECLAIM_WINDOW_MS + 1), 'claim');
        assert.equal(decide(stale, MAIL_NOW - MAIL_RECLAIM_WINDOW_MS), 'expire');
    });

    it('keeps the lease above the 9-minute function timeout ceiling and the window inside 24 hours', () => {
        assert.ok(MAIL_CLAIM_LEASE_MS > 540_000);
        assert.ok(MAIL_RECLAIM_WINDOW_MS + 540_000 < 24 * 60 * 60 * 1000);
    });
});

/**
 * One mailQueue document behind the real processMailQueue handler. Transactions
 * use optimistic concurrency like Firestore: a commit whose read is stale reruns.
 * `send` stands in for the Resend HTTP call.
 */
function mailQueueHarness(t, initial, { ageMs = 0, send } = {}) {
    // `failCommit(fields)` may return an error for a commit; `lost: true` on it
    // means the write was applied and only the response was lost.
    const mail = { doc: { ...initial }, now: MAIL_NOW, sends: [], conflicts: 0, missing: false, failCommit: () => null };
    const createTime = Timestamp.fromMillis(MAIL_NOW - ageMs);
    let revision = 0;
    const snapshot = () => {
        const data = { ...mail.doc };
        return { exists: !mail.missing, data: () => data, get: (field) => data[field], createTime, readTime: Timestamp.fromMillis(mail.now) };
    };
    const write = (fields) => {
        for (const [key, value] of Object.entries(fields)) {
            mail.doc[key] = value instanceof FieldValue ? Timestamp.fromMillis(mail.now) : value;
        }
        revision++;
    };
    const ref = { id: 'mail1', get: async () => snapshot(), update: async (fields) => write(fields) };
    t.mock.method(console, 'error', () => {});
    t.mock.method(getFirestore(), 'runTransaction', async (fn) => {
        for (;;) {
            const writes = [];
            let readRevision;
            const result = await fn({
                get: async () => { readRevision = revision; const snap = snapshot(); await null; return snap; },
                update: (_ref, fields) => writes.push(fields)
            });
            if (writes.length && readRevision !== revision) { mail.conflicts++; continue; }
            const failure = writes.length ? mail.failCommit(writes[0]) : null;
            if (!failure || failure.lost) writes.forEach(write);
            if (failure) throw failure;
            return result;
        }
    });
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        mail.sends.push({ key: new Headers(options.headers).get('Idempotency-Key'), body: options.body });
        return send ? send(mail.sends.length) : Response.json({ id: 'resend_1' });
    });
    const previousKey = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 'test';
    t.after(() => {
        if (previousKey === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = previousKey;
    });
    mail.deliver = () => processMailQueue.run({ data: { ref } });
    return mail;
}

describe('processMailQueue claim lease (#471)', () => {
    it('claims a pending document with a server-timestamp lease and sends it once', async (t) => {
        const mail = mailQueueHarness(t, pendingMail);
        await mail.deliver();
        assert.equal(mail.doc.status, 'sent');
        assert.equal(mail.doc.resendId, 'resend_1');
        assert.equal(mail.doc.claimedAt.toMillis(), MAIL_NOW);
        await mail.deliver();
        assert.equal(mail.sends.length, 1);
    });

    it('recovers on the next delivery after a crash between acceptance and the status write, reusing the idempotency key', async (t) => {
        let accepted;
        const reachedProvider = new Promise((resolve) => { accepted = resolve; });
        const mail = mailQueueHarness(t, pendingMail, {
            // The first invocation never gets past the provider call.
            send: (n) => n === 1 ? (accepted(), new Promise(() => {})) : Response.json({ id: 'resend_1' })
        });
        mail.deliver();
        await reachedProvider;
        assert.equal(mail.doc.status, 'processing');

        mail.now += MAIL_CLAIM_LEASE_MS - 1;
        const claimed = { ...mail.doc };
        await assert.rejects(mail.deliver(), /claimed by another delivery/);
        assert.equal(mail.sends.length, 1);
        assert.deepEqual(mail.doc, claimed);

        mail.now += 1;
        await mail.deliver();
        assert.equal(mail.doc.status, 'sent');
        assert.equal(mail.sends.length, 2);
        assert.equal(mail.sends[0].key, 'mailQueue/mail1');
        assert.deepEqual(mail.sends[1], mail.sends[0]);
    });

    it('settles a reclaimed document as error when the re-send fails', async (t) => {
        const mail = mailQueueHarness(t, claimedMail(MAIL_CLAIM_LEASE_MS), { ageMs: MAIL_CLAIM_LEASE_MS,
            send: () => Response.json({ name: 'validation_error', message: 'Rejected.' }, { status: 422 }) });
        await mail.deliver();
        assert.equal(mail.doc.status, 'error');
        assert.equal(mail.doc.error, 'Rejected.');
    });

    for (const [name, initial] of [['pending', pendingMail], ['expired-lease', claimedMail(MAIL_CLAIM_LEASE_MS)]]) {
        it(`lets only one of two concurrent deliveries claim a${name === 'pending' ? '' : 'n'} ${name} document`, async (t) => {
            const mail = mailQueueHarness(t, initial, { ageMs: MAIL_CLAIM_LEASE_MS });
            const results = await Promise.allSettled([mail.deliver(), mail.deliver()]);
            assert.ok(mail.conflicts > 0, 'the deliveries must actually race');
            // The loser fails on purpose, so it comes back if the winner crashed.
            assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
            assert.match(results.find((r) => r.status === 'rejected').reason.message, /claimed by another delivery/);
            assert.equal(mail.sends.length, 1);
            assert.equal(mail.doc.status, 'sent');
        });
    }

    it('does not let an invocation that lost its lease overwrite the new holder\'s result', async (t) => {
        let failFirst;
        let accepted;
        const reachedProvider = new Promise((resolve) => { accepted = resolve; });
        const mail = mailQueueHarness(t, pendingMail, {
            send: (n) => n === 1 ? new Promise((_, reject) => { failFirst = reject; accepted(); }) : Response.json({ id: 'resend_1' })
        });
        const stalled = mail.deliver();
        await reachedProvider;
        mail.now += MAIL_CLAIM_LEASE_MS;
        await mail.deliver();
        assert.equal(mail.doc.status, 'sent');
        failFirst(new Error('socket closed'));
        await stalled;
        assert.equal(mail.doc.status, 'sent');
        assert.ok(!Object.hasOwn(mail.doc, 'error'));
    });

    it('settles an expired claim as error without sending once deduplication is no longer assured', async (t) => {
        const mail = mailQueueHarness(t, claimedMail(MAIL_CLAIM_LEASE_MS), { ageMs: MAIL_RECLAIM_WINDOW_MS });
        await mail.deliver();
        assert.equal(mail.sends.length, 0);
        assert.equal(mail.doc.status, 'error');
        assert.match(mail.doc.error, /could not be confirmed/);
    });

    it('still applies the client sender policy to a reclaimed document', async (t) => {
        const { origin: _origin, ...clientMail } = claimedMail(MAIL_CLAIM_LEASE_MS);
        const mail = mailQueueHarness(t, clientMail, { ageMs: MAIL_CLAIM_LEASE_MS });
        t.mock.method(getAuth(), 'getUser', async () => ({ email: 'owner@example.com', emailVerified: false }));
        await mail.deliver();
        assert.equal(mail.sends.length, 0);
        assert.equal(mail.doc.status, 'error');
        assert.match(mail.doc.error, /Verify your account email/);
    });

    it('leaves settled mail and versioned Notice intents untouched on redelivery', async (t) => {
        for (const extra of [{ status: 'sent' }, { status: 'error' }, { version: 1, chargeNoticeId: 'n1' }, { status: 'unknown', version: 1 }]) {
            const initial = claimedMail(MAIL_CLAIM_LEASE_MS * 2, extra);
            await t.test(JSON.stringify(extra), async (t) => {
                const mail = mailQueueHarness(t, initial, { ageMs: MAIL_RECLAIM_WINDOW_MS });
                await mail.deliver();
                assert.equal(mail.sends.length, 0);
                assert.deepEqual(mail.doc, initial);
            });
        }
    });
});

describe('processMailQueue trigger retries (#733)', () => {
    /** Redeliver like the platform: again after every failure, at most `backoffMs` apart. */
    async function redeliver(mail, { backoffMs = 10 * 60 * 1000, windowMs = 24 * 60 * 60 * 1000 } = {}) {
        const end = mail.now + windowMs;
        for (let failures = 0; mail.now <= end; failures++, mail.now += backoffMs) {
            try { await mail.deliver(); return failures; } catch { /* not acknowledged */ }
        }
        throw Error('still failing when the retry window closed');
    }
    const commitFails = (matches, { times = Infinity, lost = false } = {}) => (fields) =>
        matches(fields) && times-- > 0 ? Object.assign(new Error('UNAVAILABLE'), { lost }) : null;

    it('turns retries on for processMailQueue and for no other function', () => {
        const functions = require(path.join(__dirname, '..', 'functions', 'index'));
        const retried = Object.entries(functions).filter(([, fn]) => fn.__endpoint?.eventTrigger?.retry).map(([name]) => name);
        assert.deepEqual(retried, ['processMailQueue']);
        for (const [name, fn] of Object.entries(functions)) {
            if (name !== 'processMailQueue' && fn.__endpoint) assert.ok(fn.__endpoint.httpsTrigger, name);
        }
    });

    it('sends a pending document whose claim transaction failed on the next delivery', async (t) => {
        const mail = mailQueueHarness(t, pendingMail);
        mail.failCommit = commitFails((f) => f.status === 'processing', { times: 1 });
        await assert.rejects(mail.deliver(), /UNAVAILABLE/);
        assert.deepEqual(mail.doc, pendingMail);
        assert.equal(mail.sends.length, 0);
        await mail.deliver();
        assert.equal(mail.doc.status, 'sent');
        assert.equal(mail.sends.length, 1);
    });

    it('recovers after the lease when the claim committed but its response was lost', async (t) => {
        const mail = mailQueueHarness(t, pendingMail);
        mail.failCommit = commitFails((f) => f.status === 'processing', { times: 1, lost: true });
        await redeliver(mail, { backoffMs: 60 * 1000 });
        assert.ok(mail.now - MAIL_NOW >= MAIL_CLAIM_LEASE_MS);
        assert.equal(mail.doc.status, 'sent');
        assert.equal(mail.sends.length, 1);
    });

    it('never records an accepted email as failed, and repeats it under the same key when the result was not saved', async (t) => {
        const mail = mailQueueHarness(t, pendingMail);
        mail.failCommit = commitFails((f) => f.status === 'sent', { times: 1 });
        await assert.rejects(mail.deliver(), /UNAVAILABLE/);
        assert.equal(mail.doc.status, 'processing');
        assert.ok(!Object.hasOwn(mail.doc, 'error'));
        await redeliver(mail, { backoffMs: 60 * 1000 });
        assert.equal(mail.doc.status, 'sent');
        assert.equal(mail.sends.length, 2);
        assert.deepEqual(mail.sends[1], mail.sends[0]);
    });

    it('stops as error without another email when a release changed the payload under the same key', async (t) => {
        const mail = mailQueueHarness(t, claimedMail(MAIL_CLAIM_LEASE_MS), { ageMs: MAIL_CLAIM_LEASE_MS,
            send: () => Response.json({ statusCode: 409, name: 'invalid_idempotent_request', message: 'Key reused.' }, { status: 409 }) });
        await mail.deliver();
        assert.equal(mail.doc.status, 'error');
        assert.equal(mail.sends.length, 1);
    });

    it('settles a document whose result can never be saved before the retry window closes', async (t) => {
        const mail = mailQueueHarness(t, pendingMail);
        mail.failCommit = commitFails((f) => f.status === 'sent');
        await redeliver(mail);
        assert.equal(mail.doc.status, 'error');
        assert.match(mail.doc.error, /could not be confirmed/);
        assert.ok(mail.now - MAIL_NOW < 24 * 60 * 60 * 1000);
        assert.ok(new Set(mail.sends.map((s) => s.key)).size === 1);
    });

    for (const [name, change, error] of [
        ['a missing uid', { uid: '' }, /Missing uid/],
        ['a bad recipient', { to: 'nobody' }, /Valid recipient/],
        ['no subject', { subject: '' }, /Subject is required/],
        ['no body', { body: '' }, /body is required/]
    ]) {
        it(`acknowledges ${name} as error, and fails only when that result cannot be saved`, async (t) => {
            const mail = mailQueueHarness(t, { ...pendingMail, ...change });
            mail.failCommit = commitFails((f) => f.status === 'error', { times: 1 });
            await assert.rejects(mail.deliver(), /UNAVAILABLE/);
            await redeliver(mail);
            assert.equal(mail.doc.status, 'error');
            assert.match(mail.doc.error, error);
            assert.equal(mail.sends.length, 0);
        });
    }

    it('acknowledges an authorization refusal, a failed lookup and a provider error as error', async (t) => {
        const { origin: _origin, ...clientMail } = pendingMail;
        await t.test('refused', async (t) => {
            const mail = mailQueueHarness(t, clientMail);
            t.mock.method(getAuth(), 'getUser', async () => ({ email: 'owner@example.com', emailVerified: false }));
            await mail.deliver();
            assert.equal(mail.doc.status, 'error');
            assert.equal(mail.sends.length, 0);
        });
        await t.test('exception before the send', async (t) => {
            const mail = mailQueueHarness(t, clientMail);
            t.mock.method(getAuth(), 'getUser', async () => ({ email: 'owner@example.com', emailVerified: true }));
            t.mock.method(getFirestore(), 'collection', () => { throw new Error('lookup failed'); });
            await mail.deliver();
            assert.equal(mail.doc.status, 'error');
            assert.equal(mail.doc.error, 'lookup failed');
            assert.equal(mail.sends.length, 0);
        });
        await t.test('provider error', async (t) => {
            const mail = mailQueueHarness(t, pendingMail, { send: () => Response.json({ name: 'validation_error', message: 'Rejected.' }, { status: 422 }) });
            await mail.deliver();
            assert.equal(mail.doc.status, 'error');
            assert.equal(mail.sends.length, 1);
        });
    });

    it('acknowledges a missing document, a claim without a time and a versioned Notice without touching them', async (t) => {
        const { claimedAt: _claimedAt, ...beforeLease } = claimedMail(0);
        const cases = {
            missing: [pendingMail, true],
            'no claim time': [beforeLease],
            'Notice inside the lease period': [claimedMail(0, { version: 1, chargeNoticeId: 'n1' })],
            'Notice past the lease period': [claimedMail(MAIL_CLAIM_LEASE_MS * 2, { version: 1, chargeNoticeId: 'n1' })]
        };
        for (const [name, [initial, missing = false]] of Object.entries(cases)) {
            await t.test(name, async (t) => {
                const mail = mailQueueHarness(t, initial, { ageMs: MAIL_RECLAIM_WINDOW_MS });
                mail.missing = missing;
                await mail.deliver();
                assert.equal(mail.sends.length, 0);
                assert.deepEqual(mail.doc, initial);
            });
        }
    });
});

/** One visit through the exported HTTP function, with Firestore mocked only at its SDK boundary. */
async function resolveCarriedShare(t, { owedAdjustments, body = {}, scopes = ['summary:read'], cached, yearOverrides = {} }) {
    const backend = shareBackend(t, { scopes, accessCount: 4 });
    backend.docs['users/owner/billingYears/2027'] = {
        label: '2027', status: 'open', familyMembers: [{ id: 1, name: 'Ada', linkedMembers: [2] }, { id: 2, name: 'Kenji', linkedMembers: [] }],
        bills: [{ id: 'next', name: 'Next subscription', amount: 100, billingFrequency: 'annual', members: [1, 2] }],
        owedAdjustments, payments: [], creditAdjustments: [], settings: {}, ...yearOverrides
    };
    const cachePath = 'publicShares/' + RAW_TOKEN_HASH;
    if (cached) backend.docs[cachePath] = cached;
    const result = await backend.post(resolveShareToken, { token: RAW_TOKEN, ...body });
    assert.equal(result.status, 200);
    assert.equal(result.body.financialState, 'available');
    assert.equal(backend.currentToken(), backend.token, 'a visit must not write the token');
    assert.deepEqual(backend.added, [], 'a visit must add no document');
    return { response: result.body, cache: backend.docs[cachePath] };
}

describe('resolveShareToken carried-items reconciliation (#602)', () => {
    for (const [visitor, body] of [['a visit', {}], ['Try again', { fresh: true }], ['a page from before #676 that asks for a refresh', { refreshOnly: true }]]) {
        it(`includes the same legacy carry in the response and the document for ${visitor}`, async (t) => {
            const seed = { id: 'seed', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: -20 };
            const result = await resolveCarriedShare(t, { owedAdjustments: [seed], body, cached: { accessCount: 7, unrelated: 'dropped' } });
            assert.deepEqual(result.response.carriedItems, {
                fromYear: '2026', notApplied: 0, remainingCredit: 0, unusedCredit: 0, total: -20,
                items: [{ kind: 'legacy', description: 'Carried from 2026', amount: -20 }]
            });
            assert.deepEqual(result.cache.carriedItems, result.response.carriedItems);
            assert.deepEqual(result.response.paymentSummary, { combinedAnnualTotal: 80, combinedMonthlyTotal: 6.67, usageChargesBilled: 0, totalOwed: 80,
                paymentsReceived: 0, refundsAndCarryForwards: 0, totalPaid: 0, balanceRemaining: 80 });
            // Every visit counts once, and the document is replaced, not merged.
            assert.equal(result.cache.accessCount, 8);
            assert.ok(!Object.hasOwn(result.cache, 'unrelated'));
        });

        it(`removes stale carried details for ${visitor} when no seeds remain`, async (t) => {
            const result = await resolveCarriedShare(t, { owedAdjustments: [], body, cached: { carriedItems: { privateStaleValue: true } } });
            assert.ok(!Object.hasOwn(result.response, 'carriedItems'));
            assert.ok(!Object.hasOwn(result.cache, 'carriedItems'));
        });
    }

    it('keeps zero-net itemized carry in both the response and cache', async (t) => {
        const seed = { id: 'seed', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: 0,
            items: [{ sourceId: 'a', memberId: 2, kind: 'usage_charge', basis: 'member', description: 'Activation', amount: 10 },
                { sourceId: 'b', memberId: 1, kind: 'credit', basis: 'credit', description: 'Credit', amount: -10, detail: [{ kind: 'unused', description: 'Unused', amount: -10 }] }] };
        const result = await resolveCarriedShare(t, { owedAdjustments: [seed] });
        assert.equal(result.response.carriedItems.total, 0);
        assert.deepEqual(result.response.carriedItems.items.map((item) => item.amount), [10, -10]);
        assert.deepEqual(result.cache.carriedItems, result.response.carriedItems);
        assert.equal(result.response.paymentSummary.combinedAnnualTotal, 100);
        assert.deepEqual(Object.keys(result.response).sort(), ['billingYearId', 'carriedItems', 'financialState', 'linkedMembers', 'memberId', 'memberName',
            'moneyProjectionVersion', 'ownerId', 'paymentSummary', 'scopes', 'summary', 'year']);
    });

    it('drops the Service Credits a removed bill voided, and the cached ones (#765)', async (t) => {
        // The stored year after removing a $120 bill that carried a $100 credit.
        const result = await resolveCarriedShare(t, { cached: { serviceCredits: { items: [{ amount: 100 }], total: 100 } },
            owedAdjustments: [{ id: 'c1', memberId: 1, billId: 101, kind: 'service_credit', status: 'voided', amount: 100, reason: 'Outage' }],
            yearOverrides: { bills: [{ id: 102, name: 'Harbor Storage', amount: 60, billingFrequency: 'annual', members: [1] }] } });
        assert.equal(result.response.paymentSummary.combinedAnnualTotal, 60);
        assert.ok(!Object.hasOwn(result.response, 'serviceCredits'));
        assert.ok(!Object.hasOwn(result.cache, 'serviceCredits'));
    });

    it('does not expose carried data without summary scope and deletes an old cached value', async (t) => {
        const result = await resolveCarriedShare(t, {
            owedAdjustments: [{ id: 'seed', memberId: 1, kind: 'carry_opening', status: 'carried_in', amount: -20, fromYear: '2026' }],
            scopes: ['paymentMethods:read'], cached: { carriedItems: { stale: true } }
        });
        assert.ok(!Object.hasOwn(result.response, 'carriedItems'));
        assert.ok(!Object.hasOwn(result.cache, 'carriedItems'));
        assert.ok(!Object.hasOwn(result.response, 'paymentLinks'));
        assert.deepEqual(result.response.paymentMethods, []);
    });
});


describe('resolveShareToken — household rounding and writer/cache parity (#620)', () => {
    for (const fixture of [
        { name: 'annual thirds', amount: 100, billingFrequency: 'annual', incoming: 0, credit: 0, expected: 66.67 },
        { name: 'unused incoming credit', amount: 100, billingFrequency: 'annual', incoming: -100, credit: 0, expected: 0 },
        { name: 'partly used incoming credit', amount: 100, billingFrequency: 'annual', incoming: -20, credit: 0, expected: 46.67 },
        { name: 'fractional monthly shares with adjustments', amount: 7.01, billingFrequency: 'monthly', incoming: 5.01, credit: 1.02, expected: 37.64 },
        // The old writers summed first and rounded once (66.66). The authority gives 66.67.
        { name: 'sub-cent adjustments before rounding', amount: 100, billingFrequency: 'annual', incoming: 0.001, credit: 0.004, expected: 66.67 }
    ]) {
        it(`${fixture.name} agrees across the app, the client writer, the response and the document`, async (t) => {
            const { buildPublicMoneyPayload } = await import('../src/lib/household-money.js');
            const { getHouseholdFinancials } = await import('../src/lib/calculations.js');
            const members = [{ id: 1, name: 'Ada', linkedMembers: [2] },
                { id: 2, name: 'Kenji', linkedMembers: [] }, { id: 3, name: 'Other', linkedMembers: [] }, { id: 4, name: 'Fourth', linkedMembers: [] }, { id: 5, name: 'Fifth', linkedMembers: [] }];
            const bills = [{ id: 'bill', name: 'Subscription', amount: fixture.amount,
                billingFrequency: fixture.billingFrequency, members: fixture.billingFrequency === 'annual' ? [1, 2, 3] : [1, 2, 3, 4, 5] }];
            const owedAdjustments = [
                { id: 'fixture-30', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: fixture.incoming },
                ...(fixture.credit ? [{ id: 'service', memberId: 2, kind: 'service_credit', status: 'active', amount: fixture.credit }] : []),
                { id: 'fixture-32', memberId: 3, kind: 'service_credit', status: 'active', amount: 999 },
                { id: 'fixture-33', memberId: 1, kind: 'service_credit', status: 'voided', amount: 999 },
                { id: 'fixture-34', memberId: 2, kind: 'carry_opening', status: 'voided', amount: 999 }
            ];
            const payments = fixture.incoming < 0 ? []
                : [{ id: 'fixture-35', memberId: 1, amount: 0.001 }, { id: 'fixture-36', memberId: 2, amount: 0.001 }, { id: 'fixture-37', memberId: 3, amount: 999 }];
            const source = { familyMembers: members, bills, payments, creditAdjustments: [], owedAdjustments };
            const client = buildPublicMoneyPayload(source, { memberId: 1, ownerId: 'owner', year: { id: '2027', label: '2027', status: 'open' }, scopes: ['summary:read'], refundNotices: [] });
            const result = await resolveCarriedShare(t, { owedAdjustments, yearOverrides: { familyMembers: members, bills, payments },
                cached: { paymentSummary: { combinedAnnualTotal: 999 } } });
            const financials = getHouseholdFinancials(members[0], source, { reopenedAdjustmentIds: null });
            const ps = result.response.paymentSummary;
            const cents = (amount) => Math.round(amount * 100);
            assert.equal(ps.combinedAnnualTotal, fixture.expected);
            assert.equal(financials.owed, fixture.expected);
            assert.deepEqual([ps.totalPaid, ps.balanceRemaining].map(cents), [financials.cents.N, financials.cents.balance]);
            assert.deepEqual(result.response, client);
            for (const key of ['paymentSummary', 'summary', 'linkedMembers', 'carriedItems']) assert.deepEqual(result.cache[key], result.response[key]);
            if (fixture.billingFrequency === 'annual') {
                assert.equal(result.response.summary.annualTotal, 33.33);
                assert.equal(result.response.linkedMembers[0].annualTotal, 33.33);
            }
            if (fixture.incoming === -100) {
                assert.equal(result.response.carriedItems.remainingCredit, 33.33);
                assert.equal(result.response.carriedItems.notApplied, 33.33);
                assert.equal(result.response.carriedItems.unusedCredit, 33.33);
                assert.equal(financials.cents.credit, 3333);
            }
        });
    }
});

// Exercise the source CommonJS entry with the same frontend vectors.
require('./money-vectors.cjs')(require('../functions/money.js'), { describe, it, assert });
require('./household-money-vectors.cjs')(require('../functions/household-money.js'), { describe, it, assert });
require('./public-money-vectors.cjs')(require('../functions/household-money.js'), { describe, it, assert });

// ──────────────── year-document writer guard (#615) ───────────────────────
//
// Contract: specs/year-end-review.md § Versioned year-document writes, and its
// "Limitations the rules cannot cover" (1). Firestore rules version-check every
// client write of users/<uid>/billingYears/<yearId> (integer `rev`, create at 1,
// update at stored + 1, no delete), but Cloud Functions use the Admin SDK, which
// bypasses rules. No function writes a year document today, and this guard is
// the only enforcement that none starts to. A future server writer must
// implement the same read-and-increment contract inside a transaction (read the
// stored `rev`, write `rev + 1`) and change this guard deliberately.
//
// The scan is a static text check and deliberately strict (it fails closed):
// every "billingYears" string under functions/ (outside comments) must be the
// sole argument of `.collection(...)`, and the chain may continue only with
// `.doc(id).collection(...)` (a subcollection such as disputes) or a plain
// read, `.doc(id).get()` or `.get()`. A read must be bound in its own
// statement (`const snap = await <chain>.get();`, or for one document inside a
// transaction `const snap = await tx.get(<chain>.doc(id));`, which share
// admission needs, #675), and the snapshot may then be used only through read-only accessors: `exists`, `id`, `data()` and
// `get("field")` for a document; `empty`, `size` and
// `docs.map((d) => d.data())` for a collection. So a write through a
// snapshot's `ref` (`snap.ref.set(...)`, `d.ref.delete()`), a snapshot passed
// elsewhere, a year DocumentReference held in a variable or passed to anything
// but that one tx.get form (tx.set, tx.update, batch), a query, a path string containing billingYears, a
// constant holding the name, collectionGroup('billingYears'), recursiveDelete
// and `.parent` (which climbs from a subcollection to the year document) are
// all reported. A new reader shape means extending this guard on purpose.

const fs = require('node:fs');

const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const FUNCTIONS_SOURCE = /\.(c|m)?[jt]s$/;
// Read-only uses of a bound snapshot, matched right after the variable name.
const YEAR_DOCUMENT_SNAPSHOT_USES = [/^\.exists\b/, /^\.id\b/, /^\.data\(\s*\)/, /^\.get\(\s*["'][\w.]+["']\s*\)/];
const YEAR_COLLECTION_SNAPSHOT_USES = [/^\.empty\b/, /^\.size\b/, /^\.docs\.map\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*\1\.data\(\s*\)\s*\)/];
// `const <name> = await <root>...` up to the `.collection(` that names billingYears.
const READ_BINDING = /(?:^|[;{}])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?[A-Za-z_$][\w$]*[^;{}=]*\.collection\(\s*$/;
// The one transaction read: nothing but `tx.get(` and the document's own path around it.
const TRANSACTION_READ = /=\s*await\s+tx\.get\(\s*[A-Za-z_$][\w$]*(?:\s*\.(?:collection|doc)\([^()]*\))*\s*\.collection\(\s*$/;

function listFunctionSources(dir = FUNCTIONS_DIR) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...listFunctionSources(full));
        else if (FUNCTIONS_SOURCE.test(entry.name)) files.push(full);
    }
    return files;
}

// Blank block comments and `//` comments that start a line or follow
// whitespace (so `https://` in a string and `\/\/` in a regex survive),
// keeping offsets so reported line numbers stay right.
function stripComments(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/(^|[ \t])\/\/[^\n]*/gm, (m, lead) => lead + ' '.repeat(m.length - lead.length));
}

function skipSpace(code, i) {
    while (i < code.length && /\s/.test(code[i])) i++;
    return i;
}

// Index just past the `)` matching the `(` at `open`, or -1.
function closeParen(code, open) {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
        if (code[i] === '(') depth++;
        else if (code[i] === ')' && --depth === 0) return i + 1;
    }
    return -1;
}

// Every use of `name` after `from` must match one of `uses` (a later
// declaration of the same name is skipped, but its uses are still checked, so
// shadowing cannot hide a write); returns the first offending index, or -1.
function findUnsafeSnapshotUse(code, name, from, uses) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const word = new RegExp(`(^|[^\\w$.])(${escaped})(?![\\w$])`, 'g');
    word.lastIndex = from;
    for (let m = word.exec(code); m; m = word.exec(code)) {
        const at = m.index + m[1].length;
        if (/(?:^|[^\w$])(?:const|let|var)\s+$/.test(code.slice(Math.max(0, at - 12), at))) continue;
        const rest = code.slice(at + name.length).replace(/^\s+/, '');
        if (!uses.some((re) => re.test(rest))) return at;
    }
    return -1;
}

function scanYearDocumentWrites(src) {
    const code = stripComments(src);
    const lineOf = (i) => code.slice(0, i).split('\n').length;
    const sites = [];
    const violations = [];
    const report = (i, why) => violations.push({ line: lineOf(i), why });

    for (const m of code.matchAll(/recursiveDelete/g)) report(m.index, 'recursiveDelete can delete year documents');
    // `.parent` as a property access, not the spread `...parent`.
    for (const m of code.matchAll(/(?<!\.)\.parent(?![\w$])/g)) report(m.index, '.parent can climb from a subcollection to a year document');

    for (const m of code.matchAll(/billingYears/g)) {
        const at = m.index;
        const before = code[at - 1] || '';
        const after = code[at + m[0].length] || '';
        // Part of a longer identifier, or a bare identifier such as a
        // `billingYears` array parameter: not a Firestore path.
        if (/[\w$]/.test(before) || /[\w$]/.test(after)) continue;
        const quotedBefore = /["'`]/.test(before);
        if (!quotedBefore && !/["'`]/.test(after) && before !== '/' && after !== '/') continue;
        if (!quotedBefore || after !== before) {
            report(at, 'billingYears inside a path or a longer string');
            continue;
        }
        const head = code.slice(0, at - 1);
        if (!head.replace(/\s+$/, '').endsWith('.collection(')) {
            report(at, '"billingYears" not passed directly to .collection()');
            continue;
        }
        let i = skipSpace(code, at + m[0].length + 1);
        if (code[i] !== ')') {
            report(at, '.collection() builds its name from more than "billingYears"');
            continue;
        }
        i = skipSpace(code, i + 1);
        let isDocument = false;
        if (code.startsWith('.doc(', i)) {
            const end = closeParen(code, i + '.doc'.length);
            i = end === -1 ? -1 : skipSpace(code, end);
            if (i !== -1 && code.startsWith('.collection(', i)) {
                sites.push(lineOf(at)); // a subcollection (disputes); the year document itself is not touched
                continue;
            }
            isDocument = true;
        }
        const isTransactionRead = isDocument && i !== -1 && /^\)\s*;/.test(code.slice(i)) && TRANSACTION_READ.test(head);
        if (!isTransactionRead && (i === -1 || !/^\.get\(\s*\)\s*;/.test(code.slice(i)))) {
            report(at, isDocument
                ? 'year DocumentReference not consumed by .get() or .collection()'
                : 'billingYears CollectionReference not consumed by a plain .get()');
            continue;
        }
        const binding = READ_BINDING.exec(head);
        if (!binding) {
            report(at, 'billingYears read not bound as `const <snapshot> = await ....get();`');
            continue;
        }
        const statementEnd = code.indexOf(';', i) + 1;
        const uses = isDocument ? YEAR_DOCUMENT_SNAPSHOT_USES : YEAR_COLLECTION_SNAPSHOT_USES;
        const unsafe = findUnsafeSnapshotUse(code, binding[1], statementEnd, uses);
        if (unsafe !== -1) {
            report(unsafe, `${binding[1]} (a billingYears snapshot) used beyond its read-only accessors, e.g. through .ref`);
            continue;
        }
        sites.push(lineOf(at));
    }
    return { sites, violations };
}

describe('functions/ never writes a billing-year document (#615)', () => {
    it('finds no write, delete or held reference to users/<uid>/billingYears/<yearId> under functions/', () => {
        const files = listFunctionSources();
        assert.ok(files.includes(path.join(FUNCTIONS_DIR, 'index.js')), 'the scan must cover functions/index.js');
        const found = [];
        let siteCount = 0;
        for (const file of files) {
            const { sites, violations } = scanYearDocumentWrites(fs.readFileSync(file, 'utf8'));
            siteCount += sites.length;
            for (const v of violations) found.push(`${path.relative(FUNCTIONS_DIR, file)}:${v.line}: ${v.why}`);
        }
        assert.deepEqual(found, [], 'Admin SDK writes bypass the versioned-write rules; see specs/year-end-review.md § Versioned year-document writes');
        // Not vacuous: the share and dispute handlers read year documents.
        assert.ok(siteCount >= 1, 'expected at least one billingYears read site under functions/');
    });

    const YEARS = 'db.collection("users").doc(uid).collection("billingYears")';
    const flagged = {
        'a merge set': `await ${YEARS}.doc(yearId).set({ status: "closed" }, { merge: true });`,
        'an update': `await ${YEARS}\n  .doc(yearId)\n  .update({ rev: 2 });`,
        'a create': `await ${YEARS}.doc(yearId).create({ rev: 1 });`,
        'a delete': `await ${YEARS}.doc(yearId).delete();`,
        'a transaction set': `tx.set(${YEARS}.doc(yearId), data);`,
        'a batch delete': 'batch.delete(db.collection(\'users\').doc(uid).collection(\'billingYears\').doc(yearId));',
        'a held DocumentReference': `const yearRef = ${YEARS}.doc(yearId);\nawait yearRef.set(data);`,
        'a held CollectionReference': `const years = ${YEARS};\nawait years.doc(yearId).set(data);`,
        'a path string': 'await db.doc(`users/${uid}/billingYears/${yearId}`).set(data);',
        'a concatenated path': 'await db.collection("users/" + uid + "/billingYears").doc(yearId).set(data);',
        'a name constant': 'const NAME = "billingYears";\nawait db.collection("users").doc(uid).collection(NAME).doc(y).set(d);',
        'a collection group': 'const all = await db.collectionGroup("billingYears").get();',
        'a recursive delete': 'await db.recursiveDelete(db.collection("users").doc(uid));',
        'a write through a document snapshot ref': `const snap = await ${YEARS}.doc(yearId).get();\nawait snap.ref.set(data);`,
        'a delete through collection snapshot refs': `const yearsSnap = await ${YEARS}.get();\nawait Promise.all(yearsSnap.docs.map((d) => d.ref.delete()));`,
        'a collection snapshot iterated with forEach': `const yearsSnap = await ${YEARS}.get();\nyearsSnap.forEach((d) => batch.delete(d.ref));`,
        'a snapshot passed elsewhere': `const snap = await ${YEARS}.doc(yearId).get();\nawait rewrite(snap);`,
        'an unbound read': `return ${YEARS}.doc(yearId).get().then((s) => s.ref.update({ rev: 2 }));`,
        'a write through a transaction-read ref': `const snap = await tx.get(${YEARS}.doc(yearId));\ntx.update(snap.ref, { rev: 2 });`,
        'a transaction-read snapshot passed elsewhere': `const snap = await tx.get(${YEARS}.doc(yearId));\nrewrite(tx, snap);`,
        'an unawaited transaction read': `const pending = tx.get(${YEARS}.doc(yearId));`,
        'an unbound transaction read': `return tx.get(${YEARS}.doc(yearId));`,
        'a transaction read inside another call': `const snap = await rewrite(tx.get(${YEARS}.doc(yearId)));`,
        'a transaction read beside another reference': `const snap = await tx.get(${YEARS}.doc(yearId), other);`,
        'a transaction read of the whole collection': `const snap = await tx.get(${YEARS});`,
        'an awaited transaction update': `const snap = await tx.update(${YEARS}.doc(yearId));`,
        'a query': `const open = await ${YEARS}.where("status", "==", "open").get();`,
        'a write through a snapshot after a shadowing declaration': `const snap = await ${YEARS}.doc(yearId).get();\n{ const snap = other; }\nawait snap.ref.set(data);`,
        'a climb through .parent':`const yearRef = ${YEARS}.doc(yearId).collection("disputes").parent;\nawait yearRef.delete();`,
    };
    for (const [name, src] of Object.entries(flagged)) {
        it(`reports ${name}`, () => {
            assert.notDeepEqual(scanYearDocumentWrites(src).violations, []);
        });
    }

    const allowed = {
        'a document read': 'const snap = await db\n  .collection("users")\n  .doc(ownerId)\n  .collection("billingYears")\n  .doc(tokenData.billingYearId)\n  .get();\nif (!snap.exists) return null;\nconst members = snap.data().familyMembers || [];',
        'a disputes subcollection write': `await ${YEARS}.doc(yearId).collection("disputes").doc(id).set({ status: "open" });`,
        'a transaction read': `const snap = await tx.get(${YEARS}.doc(tokenData.billingYearId));\nif (!snap.exists) return null;\nconst members = snap.data().familyMembers || [];`,
        'a collection read': `const yearsSnap = await ${YEARS}.get();\nconst years = yearsSnap.docs.map((d) => d.data());\nif (yearsSnap.empty) return;`,
        'an identifier named billingYears': 'function f(ownEmail, billingYears) { for (const y of billingYears || []) {} }',
        'a comment naming the path': '// never writes users/<uid>/billingYears/<yearId>\n/* nor "billingYears" here */ const x = 1;',
        'an object spread named parent': 'const row = { ...parent, children: [] };',
    };
    for (const [name, src] of Object.entries(allowed)) {
        it(`allows ${name}`, () => {
            const { sites, violations } = scanYearDocumentWrites(src);
            assert.deepEqual(violations, []);
            assert.equal(sites.length, src.includes('"billingYears"') && !src.startsWith('//') ? 1 : 0);
        });
    }
});

// #688: the owed/credit formula has one implementation (functions/household-money.mjs),
// reached by the client through an ESM re-export and by Functions through the CJS seam.
// This proves the two entry points agree on generated households, and that the two
// public share writers (src/lib/share.js and functions/billing.js) state the same
// figures the authority computes.
describe('client and Functions agree on the carried-credit formula (#688)', () => {
    const lcg = (seed) => { let x = seed; return (limit) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % limit; }; };
    const generateYear = (next) => {
        const source = { familyMembers: [], bills: [], payments: [], creditAdjustments: [], owedAdjustments: [] };
        const households = 1 + next(4);
        for (let h = 0; h < households; h++) {
            const primary = h * 10 + 1;
            const ids = Array.from({ length: 1 + next(3) }, (_, i) => primary + i);
            source.familyMembers.push(...ids.map((id) => ({ id, name: 'Member ' + id, linkedMembers: id === primary ? ids.slice(1) : [] })));
            if (next(4)) source.bills.push({ id: 'bill-' + h, name: 'Bill ' + h, amount: next(30001) / 100, billingFrequency: next(2) ? 'monthly' : 'annual', members: ids });
            ids.forEach((memberId) => {
                if (next(2)) source.payments.push({ id: 'pay-' + memberId, memberId, amount: next(40001) / 100 });
                if (next(4) === 0) source.creditAdjustments.push({ id: 'refund-' + memberId, memberId, type: 'refund', amount: next(5001) / 100, status: next(4) ? 'recorded' : 'cancelled' });
                if (next(3)) source.owedAdjustments.push({ id: 'seed-' + memberId, memberId, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: (next(60001) - 40000) / 100 });
                if (next(3) === 0) source.owedAdjustments.push({ id: 'sc-' + memberId, memberId, billId: 'bill-' + h, kind: 'service_credit', status: 'active', amount: (1 + next(30000)) / 100, reason: 'Outage' });
                if (next(3) === 0) source.owedAdjustments.push({ id: 'billed-' + memberId, memberId, kind: 'usage_charge', status: 'billed', amount: (1 + next(8000)) / 100 });
                if (next(4) === 0) source.owedAdjustments.push({ id: 'deferred-' + memberId, memberId, kind: 'usage_charge', status: 'deferred', amount: (1 + next(8000)) / 100, description: 'Fee' });
            });
        }
        if (next(2)) source.bills.push({ id: 'shared', name: 'Shared', amount: 23.47, billingFrequency: 'annual', members: source.familyMembers.map((m) => m.id) });
        return source;
    };

    it('projects identical household cents and an identical carry plan from both entry points', async () => {
        const client = await import('../src/lib/household-money.js');
        const functions = require('../functions/household-money.js');
        const next = lcg(0x688);
        let unused = 0;
        for (let run = 0; run < 300; run++) {
            const source = generateYear(next);
            const reopened = next(3) === 0 ? new Set(source.creditAdjustments.slice(0, 1).map((row) => row.id)) : null;
            const a = client.projectHouseholdsMoney(source, { reopenedAdjustmentIds: reopened });
            const b = functions.projectHouseholdsMoney(source, { reopenedAdjustmentIds: reopened });
            assert.deepEqual(a, b, 'run ' + run);
            for (const household of a) {
                assert.equal(household.ok, true, 'run ' + run);
                // The one formula, restated: charges A + B, contributed N + I.
                assert.equal(household.balance, household.A + household.B - household.N - household.I, 'run ' + run);
                assert.equal(household.credit, Math.max(0, -household.balance), 'run ' + run);
                if (household.U > 0) unused++;
            }
            const options = { fromYearLabel: '2026', nextYearLabel: '2027', itemized: true };
            assert.deepEqual(client.buildCarryMoneySnapshot(source, options), functions.buildCarryMoneySnapshot(source, options), 'run ' + run);
        }
        assert.ok(unused > 50, String(unused));
    });

    it('serializes identical public payloads and digest inputs from both entry points (#673)', async () => {
        const client = await import('../src/lib/household-money.js');
        const functions = require('../functions/household-money.js');
        const { cases } = require('./public-money-vectors.cjs');
        const next = lcg(0x673);
        const states = { available: 0, unavailable: 0 };
        const compare = (source, context, label) => {
            const a = client.buildPublicMoneyPayload(source, context);
            const b = functions.buildPublicMoneyPayload(source, context);
            assert.equal(JSON.stringify(a), JSON.stringify(b), label);
            const validity = { expiresAt: new Date(1798761600123), revoked: false };
            const text = client.publicMoneyDigestInput({ ...a, ...validity });
            assert.equal(text, functions.publicMoneyDigestInput({ ...b, ...validity }), label);
            // The cached document holds a Firestore Timestamp where the writer had a Date.
            assert.equal(text, functions.publicMoneyDigestInput({ ...b, ...validity, expiresAt: Timestamp.fromDate(validity.expiresAt) }), label);
            states[a.financialState]++;
            return a;
        };
        [...cases.available, ...cases.unavailable].forEach(({ name, source, context }) => compare(source, context, name));
        for (let run = 0; run < 300; run++) {
            const source = generateYear(next);
            const memberId = source.familyMembers[next(source.familyMembers.length)].id;
            const year = { id: '2026', status: ['open', 'settling', 'closed', 'archived'][next(4)] };
            const refundNotices = source.creditAdjustments.filter(() => next(2)).map((row) => ({ kind: 'refund_notice', memberId: row.memberId, creditAdjustmentId: row.id, confirmation: 'not_received', resolution: null }));
            const payload = compare(source, { memberId, ownerId: 'owner', year, refundNotices, scopes: ['summary:read', 'usageCharges:read', 'payments:read'] }, 'run ' + run);
            const reopened = ['closed', 'archived'].includes(year.status) ? null : new Set(refundNotices.map((row) => row.creditAdjustmentId));
            const authority = functions.projectHouseholdMoney(source, source.familyMembers.find((row) => row.id === memberId), { reopenedAdjustmentIds: reopened });
            assert.deepEqual(['combinedAnnualTotal', 'usageChargesBilled', 'totalOwed', 'paymentsReceived', 'refundsAndCarryForwards', 'totalPaid', 'balanceRemaining'].map((field) => payload.paymentSummary[field]),
                ['invoice', 'B', 'owed', 'P', 'R', 'N', 'balance'].map((field) => authority[field] / 100), 'run ' + run);
        }
        assert.ok(states.available > 300 && states.unavailable >= cases.unavailable.length, JSON.stringify(states));
    });

    it('both share writers state the same carried figures, and they match the authority in whole-cent households', async () => {
        const { buildCarriedItemsForShare: clientCarried } = await import('../src/lib/share.js');
        const { getHouseholdFinancials } = await import('../src/lib/calculations.js');
        const next = lcg(0x603);
        let remaining = 0;
        for (let run = 0; run < 400; run++) {
            // One member per bill, whole cents: the legacy public writers and the
            // cent authority agree exactly here (their sub-cent difference is #636).
            const G = next(3) ? next(30001) : 0, S = next(3) === 0 ? 1 + next(40000) : 0;
            const opening = next(5) ? next(60001) - 40000 : 0;
            const stamped = next(8) === 0;
            const members = [{ id: 1, name: 'Ada', linkedMembers: [] }];
            const bills = G ? [{ id: 'b', name: 'Bill', amount: G / 100, billingFrequency: 'annual', members: [1] }] : [];
            const owedAdjustments = [
                ...(opening ? [{ id: 'seed', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2026', amount: opening / 100, ...(stamped ? { carriedForwardTo: '2028' } : {}) }] : []),
                ...(S ? [{ id: 'sc', memberId: 1, billId: 'b', kind: 'service_credit', status: 'active', amount: S / 100 }] : []),
            ];
            const live = buildCarriedItemsForShare(members, bills, owedAdjustments, 1, []);
            assert.deepEqual(clientCarried(members, bills, owedAdjustments, 1, []), live, 'run ' + run);
            const { cents } = getHouseholdFinancials(members[0], { familyMembers: members, bills, payments: [], creditAdjustments: [], owedAdjustments });
            assert.equal(Math.round(live.remainingCredit * 100), cents.U, 'run ' + run);
            assert.equal(Math.round(live.unusedCredit * 100), cents.U, 'run ' + run);
            // With no payments, refunds or billed charges the Credit is exactly that figure.
            assert.equal(cents.credit, cents.U, 'run ' + run);
            // The current page's "Not applied" row (notApplied − unusedCredit) is the forfeited
            // Service Credit excess; only a stamped (pre-#688) seed adds the remainder that
            // already left with its rollover.
            const excess = Math.max(0, S - G - Math.max(0, opening));
            const alreadyCarried = stamped ? Math.max(0, -opening - Math.max(0, G - S)) : 0;
            assert.equal(Math.round(live.notApplied * 100) - cents.U, excess + alreadyCarried, 'run ' + run);
            // A page loaded before #688 adds bills − credits + carried + notApplied; the current
            // page splits notApplied into two rows. Both reach the household total.
            assert.equal(G - S + opening + Math.round(live.notApplied * 100), Math.max(0, G - S + opening), 'run ' + run);
            if (live.remainingCredit > 0) remaining++;
        }
        assert.ok(remaining > 40, String(remaining));
    });
});

// ──────────────── Share admission (#675) ───────────────────────
//
// The pure half: what the private source digest covers. The transaction is tested against
// the emulator in tests/rules/share-admission.test.js.

describe('publicMoneySourceInput covers whatever can change a public payload (#675)', () => {
    const api = require('../functions/household-money.js');
    const { publicMoneySourceInput: fingerprint, buildPublicMoneyPayload: build } = api;
    const SCOPES = ['summary:read', 'paymentMethods:read', 'usageCharges:read', 'payments:read'];
    const notice = (creditAdjustmentId, extra = {}) => ({ id: 'n-' + creditAdjustmentId, kind: 'refund_notice', memberId: 1, creditAdjustmentId, confirmation: 'not_received', resolution: null, ...extra });
    const year = { id: '2026', label: '2026', status: 'open' };
    const context = (overrides = {}) => ({ memberId: 1, ownerId: 'owner', year, scopes: SCOPES, expiresAt: null, refundNotices: [], paymentMethods: [], ...overrides });
    const source = (overrides = {}) => ({ familyMembers: [{ id: 1, name: 'Ada', linkedMembers: [2] }, { id: 2, name: 'Kenji' }], bills: [{ id: 'b', name: 'Internet', amount: 100, members: [1, 2] }],
        payments: [{ id: 'p', memberId: 1, amount: 5, receivedAt: '2026-02-01' }], creditAdjustments: [{ id: 'r', memberId: 1, amount: 5, status: 'recorded' }], owedAdjustments: [], ...overrides });

    it('gives every pair of different raw values different text, in any field', () => {
        const at = new Date(1798761600123);
        const time = Timestamp.fromDate(at);
        const values = [undefined, null, NaN, Infinity, -Infinity, 0, -0, 5, 5.000000000000001, '5', '', '0', '-0', 'null', 'undefined', 'NaN', 'hole', true, false, 'true',
            [], {}, [5], ['5'], [[5]], [5, 5], ['5,5'], [undefined], [null], new Array(1), { a: 5 }, { a: '5' }, { a: undefined }, { b: 5 }, { a: 5, b: 5 }, { 'a":5,"b': 5 },
            at, time, new Date(NaN), at.toISOString(), at.getTime(), { seconds: time.seconds, nanoseconds: time.nanoseconds }, new Timestamp(time.seconds, time.nanoseconds + 1),
            '\ud800', '\\ud800', '\ufffd', 'é', 'e\u0301'];
        const places = [(value) => source({ payments: [{ id: 'p', memberId: 1, amount: value }] }), (value) => source({ bills: [{ id: 'b', amount: 1, members: [1, value] }] }), (value) => source({ owedAdjustments: value })];
        for (const place of places) {
            // Hashed as UTF-8, so the text must stay distinct as bytes.
            const seen = new Map(values.map((value, index) => [Buffer.from(fingerprint(place(value), context())).toString('hex'), index]));
            assert.equal(seen.size, values.length);
        }
        const { payments: _payments, ...missing } = source();
        assert.notEqual(fingerprint(missing, context()), fingerprint(source({ payments: undefined }), context()));
    });

    it('throws for a value that has no safe text, and never leaves it out', () => {
        class Row { constructor() { this.amount = 5; } }
        for (const value of [5n, () => 5, Symbol('5'), new Map([['a', 5]]), new Row(), Buffer.from('5')]) {
            assert.throws(() => fingerprint(source({ payments: [{ id: 'p', memberId: 1, amount: 5, note: value }] }), context()), { code: 'INVALID_SOURCE' });
        }
    });

    it('ignores key order, payment methods, settings and notice text, and sees every change of eligibility', () => {
        const refundNotices = [notice('r'), { ...notice('other'), confirmation: 'confirmed_by_member' }];
        const base = fingerprint(source(), context({ refundNotices }));
        const reordered = source({ payments: [{ receivedAt: '2026-02-01', amount: 5, memberId: 1, id: 'p' }], settings: { emailMessage: 'Hi' }, billingEvents: [1], rev: 9 });
        for (const same of [
            fingerprint(reordered, context({ refundNotices, paymentMethods: [{ id: 1, enabled: true }] })),
            fingerprint(source(), context({ refundNotices: [...refundNotices].reverse(), scopes: [...SCOPES].reverse() })),
            fingerprint(source(), context({ refundNotices: refundNotices.map((row) => ({ ...row, amount: 9, method: 'cash', reason: 'Edited' })) })),
            fingerprint(source(), context({ refundNotices: [...refundNotices, { kind: 'charge_notice', confirmation: 'not_received', creditAdjustmentId: 'x' }, { memberId: 1, message: 'Why?' }] })),
        ]) assert.equal(same, base);
        for (const changed of [
            { refundNotices: [] },
            { refundNotices: undefined },
            { refundNotices: [notice('r', { resolution: { type: 'dismissed' } })] },
            { refundNotices: [notice('r'), notice('other')] },
            ...['settling', 'closed', 'archived', undefined].map((status) => ({ refundNotices, year: { ...year, status } })),
            { refundNotices, year: { ...year, label: 'Household' } },
            { refundNotices, year: { ...year, id: '2025' } },
            { refundNotices, memberId: '1' },
            { refundNotices, ownerId: 'other' },
            { refundNotices, scopes: ['summary:read'] },
            { refundNotices, expiresAt: Timestamp.fromMillis(1798761600123) },
        ]) assert.notEqual(fingerprint(source(), context(changed)), base, JSON.stringify(changed));
        // A list or status that an older year never stored gives the payload of an empty or open one, under its own digest.
        const { creditAdjustments: _credits, ...older } = source({ creditAdjustments: [] });
        assert.deepEqual(build(older, context()), build(source({ creditAdjustments: [] }), context()));
        assert.notEqual(fingerprint(older, context()), fingerprint(source({ creditAdjustments: [] }), context()));
        const { status: _status, ...noStatus } = year;
        assert.deepEqual(build(source(), context({ year: noStatus })), build(source(), context()));
        assert.notEqual(fingerprint(source(), context({ year: noStatus })), fingerprint(source(), context()));
        // A failed notice read is not an empty list, and a report stays covered in a closed year.
        assert.notEqual(fingerprint(source(), context({ refundNotices: undefined })), fingerprint(source(), context()));
        const closed = { year: { ...year, status: 'closed' } };
        assert.notEqual(fingerprint(source(), context({ ...closed, refundNotices })), fingerprint(source(), context(closed)));
    });

    it('never gives two cases of the shared household vectors with different results one digest', () => {
        const seen = new Map();
        const codes = new Set();
        let sources = 0;
        const project = (raw, member, options) => {
            const result = api.projectHouseholdMoney(raw, member, options);
            // The public page projects a member of the source and has no private detail groups.
            if (options?.detailGroups?.length || !raw.familyMembers?.includes(member)) return result;
            (result.holds || []).forEach((hold) => codes.add(hold.code));
            const reopened = [...(options?.reopenedAdjustmentIds || [])];
            const text = fingerprint(raw, context({ memberId: member.id, year: { ...year, status: options?.reopenedAdjustmentIds ? 'open' : 'closed' }, refundNotices: reopened.map((id) => notice(id)) }));
            assert.equal(fingerprint(structuredClone(raw), context({ memberId: member.id, year: { ...year, status: options?.reopenedAdjustmentIds ? 'open' : 'closed' }, refundNotices: reopened.map((id) => notice(id)) })), text);
            const digest = crypto.createHash('sha256').update(text).digest('hex');
            const outcome = JSON.stringify(result);
            assert.equal(seen.get(digest) ?? outcome, outcome);
            seen.set(digest, outcome);
            sources++;
            return result;
        };
        const run = (_name, body) => body();
        require('./household-money-vectors.cjs')({ ...api, projectHouseholdMoney: project }, { describe: run, it: run, assert });
        assert.ok(sources > 5000 && seen.size > 4000, sources + ' sources, ' + seen.size + ' digests');
        // Every hold that one household's source can cause.
        for (const code of ['INVALID_NUMBER', 'INVALID_DOMAIN', 'INVALID_ID', 'DUPLICATE_ID', 'INVALID_REVERSAL', 'INVALID_PROVENANCE', 'PARENT_MISMATCH', 'INFEASIBLE_TARGET', 'UNSAFE_CENTS']) {
            assert.ok(codes.has(code), code + ' is missing from ' + [...codes]);
        }
    });

    it('separates every shared public payload case', () => {
        const { cases } = require('./public-money-vectors.cjs');
        const seen = new Map();
        for (const { name, source: raw, context: given } of [...cases.available, ...cases.unavailable]) {
            const { refundNotices: _notices, disputes: _disputes, paymentMethods: _methods, ...money } = build(raw, given);
            const text = fingerprint(raw, { expiresAt: null, ...given });
            const outcome = JSON.stringify(money);
            assert.equal(seen.get(text) ?? outcome, outcome, name);
            seen.set(text, outcome);
        }
        assert.ok(seen.size > 40, String(seen.size));
    });

    it('property: an edit anywhere in the year that changes the payload also changes the digest', () => {
        let seed = 0x675;
        const next = (limit) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % limit; };
        const ids = [1, 2, '1', 'a', 'b', 'c'];
        const replacements = [undefined, null, NaN, 0, -0, 1, 2, 5, 12.5, 0.005, '5', '', 'x', true, [], {}, [1], 'active', 'deferred', 'billed', 'cancelled', 'voided', 'annual', 'reversal', 'credit'];
        const pick = (list) => list[next(list.length)];
        const makeYear = () => source({
            familyMembers: [{ id: 1, name: 'Ada', linkedMembers: next(2) ? [2] : [] }, { id: 2, name: 'Kenji', linkedMembers: [] }, { id: 3, name: 'Other', linkedMembers: [] }],
            bills: ['a', 'b'].map((id) => ({ id, name: 'Bill ' + id, logo: '', website: 'https://example.com', amount: next(9000) / 100, billingFrequency: pick(['annual', 'monthly']), members: pick([[1], [1, 2], [1, 2, 3], [3]]) })),
            payments: [{ id: 'p1', memberId: 1, amount: next(9000) / 100, method: 'cash', receivedAt: '2026-02-01' }, { id: 'p2', memberId: 2, amount: 3, reversed: true }, { id: 'p3', memberId: 2, amount: -3, type: 'reversal', reversesPaymentId: 'p2' }],
            creditAdjustments: [{ id: 'r1', memberId: 1, amount: 2, status: 'recorded' }, { id: 'r2', memberId: 2, amount: 1, status: 'cancelled' }],
            owedAdjustments: [{ id: 's', memberId: 1, billId: 'a', kind: 'service_credit', status: 'active', amount: 1, reason: 'Outage' }, { id: 'd', memberId: 1, kind: 'usage_charge', status: 'deferred', amount: 4, description: 'Calls', incurredDate: '2026-03-01' },
                { id: 'u', memberId: 2, kind: 'usage_charge', status: 'billed', amount: 6 }, { id: 'o', memberId: 1, kind: 'carry_opening', status: 'carried_in', fromYear: '2025', amount: -7,
                    items: [{ sourceId: 'i', kind: 'credit', amount: -7, memberId: 1, billName: 'Old', description: 'Credit', detail: [{ kind: 'unused', amount: -7, basis: 'x', description: 'Unused' }] }] }] });
        /** Every object and array in the year: each is a place where one key can change. */
        const containers = (value) => (value && typeof value === 'object' ? [value, ...Object.values(value).flatMap(containers)] : []);
        const show = (raw, given) => {
            const { paymentMethods: _methods, ...money } = build(raw, given) || {};
            return money;
        };
        // JSON would hide -0, undefined and NaN, so compare the payloads as values.
        const differs = (a, b) => { try { assert.deepStrictEqual(a, b); return false; } catch { return true; } };
        const seen = { payload: 0, sameDigest: 0, available: 0 };
        for (let run = 0; run < 6000; run++) {
            const before = { year: makeYear(), context: context({ year: { ...year }, refundNotices: [notice('r1', { confirmation: pick(['pending', 'not_received']) })] }) };
            const after = structuredClone(before);
            const place = pick([...containers(after.year), after.context.year, ...containers(after.context.refundNotices)]);
            const key = pick([...Object.keys(place), 'extra']);
            // Firestore has no array holes, so an array loses the whole row.
            if (next(6) === 0) { if (Array.isArray(place)) place.splice(Number(key) || 0, 1); else delete place[key]; }
            else place[key] = pick([...replacements, ...ids]);
            const then = show(before.year, before.context);
            const now = show(after.year, after.context);
            const same = fingerprint(before.year, before.context) === fingerprint(after.year, after.context);
            if (now.financialState === 'available') seen.available++;
            if (same) seen.sameDigest++;
            if (!differs(then, now)) continue;
            seen.payload++;
            assert.equal(same, false, 'run ' + run + ': ' + key);
        }
        assert.ok(seen.payload > 2000 && seen.sameDigest > 100 && seen.available > 1000, JSON.stringify(seen));
    });
});

// ──────────────── One source of public money (#676) ───────────────────────

const REPO_DIR = path.join(__dirname, '..');
const sourceCode = (file) => stripComments(fs.readFileSync(path.join(REPO_DIR, file), 'utf8'));
function listSources(dir) {
    return fs.readdirSync(path.join(REPO_DIR, dir), { withFileTypes: true }).flatMap((entry) => {
        const file = dir + '/' + entry.name;
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listSources(file);
        return /\.(js|jsx|mjs|cjs)$/.test(entry.name) ? [file] : [];
    });
}

describe('every public amount comes from one admission (#676)', () => {
    it('answers resolveShareToken from admitShareVisit, which no other handler calls', () => {
        const code = sourceCode('functions/index.js');
        assert.deepEqual(code.match(/.*\badmitShareVisit\b.*/g).map((line) => line.trim()),
            ['const admission = await admitShareVisit(sha256(token), { fresh: fresh === true });', 'async function admitShareVisit(hash, { fresh = false } = {}) {', 'admitShareVisit,']);
        assert.deepEqual(listSources('functions').filter((file) => /shareCacheAdmissions/.test(sourceCode(file))), ['functions/index.js']);
    });

    it('has no older projection, self-heal, refresh request or visitor log left', () => {
        const sources = [...listSources('functions'), ...listSources('src')];
        const using = (pattern) => sources.filter((file) => pattern.test(sourceCode(file)));
        assert.deepEqual(using(/refreshOnly/), []);
        assert.deepEqual(using(/share_link_accessed/), []);
        // The old writers stay for their tests until they are removed; no code that runs may use them.
        assert.deepEqual(using(/buildPublicShareData/), ['src/lib/share.js']);
        const imports = sourceCode('functions/index.js').match(/const \{([^}]*)\} = require\("\.\/billing"\)/);
        assert.deepEqual(imports[1].split(',').map((name) => name.trim()).filter(Boolean), ['projectMemberDisputes']);
        // One place in the Functions touches the public document: the admission.
        assert.equal(sourceCode('functions/index.js').match(/publicShares/g).length, 1);
    });

    it('leaves the share page without a cache read, a count write or a token hash', () => {
        const page = sourceCode('src/app/views/ShareView.jsx');
        for (const gone of [/publicShares['"]/, /updateDoc|setDoc|increment|runTransaction|onSnapshot/, /hashToken/, /isShareTokenStale/, /accessCount|lastAccessedAt/]) assert.doesNotMatch(page, gone);
        // The one document the page still reads is a payment method's QR code.
        assert.deepEqual(page.match(/getDoc\(doc\([^)]*\)/g), ["getDoc(doc(db, 'publicQrCodes', docId)"]);
    });
});

describe('resolveShareToken (#676)', () => {
    const PROJECTED = 'shareCacheAdmissions/' + RAW_TOKEN_HASH;

    it('projects again for `fresh: true` only, and every other value is an ordinary visit', async (t) => {
        const backend = shareBackend(t, { scopes: ['summary:read'] });
        const projects = async (body) => {
            const before = backend.docs[PROJECTED];
            assert.equal((await backend.post(resolveShareToken, { token: RAW_TOKEN, ...body })).status, 200);
            return backend.docs[PROJECTED] !== before;
        };
        assert.equal(await projects({}), true); // nothing was certified yet
        for (const body of [{}, { fresh: false }, { fresh: 'true' }, { fresh: 1 }, { fresh: {} }, { fresh: [true] }, { fresh: null }, { refreshOnly: true }]) {
            assert.equal(await projects(body), false, JSON.stringify(body));
        }
        assert.equal(await projects({ fresh: true }), true);
    });

    it('answers a failed admission with 503 and no cause, amount or stale copy', async (t) => {
        const errors = t.mock.method(console, 'error', () => {});
        const backend = shareBackend(t);
        backend.docs['publicShares/' + RAW_TOKEN_HASH] = { paymentSummary: { balanceRemaining: 123.45 }, accessCount: 3 };
        t.mock.method(getFirestore(), 'runTransaction', async () => { throw new Error('secret cause at users/owner'); });
        const result = await backend.post(resolveShareToken, { token: RAW_TOKEN });
        assert.equal(result.status, 503);
        assert.deepEqual(result.body, { error: 'We can’t load this page right now. Please try again.', recoverable: true });
        assert.deepEqual(errors.mock.calls.map((call) => call.arguments), [['Share admission failed.']]);
    });

    it('refuses a request without a usable token before it reads anything', async (t) => {
        const backend = shareBackend(t);
        t.mock.method(getFirestore(), 'runTransaction', () => assert.fail('no token, no read'));
        for (const body of [undefined, {}, { token: '' }, { token: 5 }, { token: { a: 1 } }]) assert.equal((await backend.post(resolveShareToken, body)).status, 400);
    });
});

// ──────────────── Share-link credentials (#464) ───────────────────────

const { requestShareLink, submitDisputeDecision } = require(path.join(FUNCTIONS_DIR, 'index'));
const { clearRawShareTokens, clearSavedInvoiceLinks, main: clearRawShareTokensMain } = require('../scripts/clear-raw-share-tokens.cjs');

const HOUR_MS = 60 * 60 * 1000;

/** Documents by path behind the real HTTP handlers, with Firestore mocked at its SDK boundary. */
function shareBackend(t, tokenFields = {}) {
    const docs = {
        ['shareTokens/' + RAW_TOKEN_HASH]: { ownerId: 'owner', memberId: 1, memberName: 'Ada', billingYearId: '2027',
            scopes: ['summary:read', 'disputes:read'], revoked: false, expiresAt: null, ...tokenFields },
        'users/owner/billingYears/2027': { label: '2027', familyMembers: [{ id: 1, name: 'Ada', email: 'ada@example.com' }],
            bills: [{ id: 'b', name: 'Internet', amount: 10, members: [1] }] },
        'users/owner/billingYears/2027/disputes/d1': { memberId: 1, billName: 'Internet', status: 'resolved', userReview: { state: 'requested' } }
    };
    const added = [];
    const ref = (docPath) => ({
        path: docPath,
        get: async () => ({ id: docPath.split('/').pop(), exists: docPath in docs, data: () => docs[docPath], ref: ref(docPath) }),
        set: async (data) => { docs[docPath] = { ...docs[docPath], ...data }; },
        update: async (data) => { docs[docPath] = { ...docs[docPath], ...data }; },
        collection: (name) => collection(docPath + '/' + name)
    });
    const collection = (collectionPath) => ({
        doc: (id) => ref(collectionPath + '/' + id),
        add: async (data) => { added.push({ collection: collectionPath, data }); },
        get: async () => ({ docs: await Promise.all(Object.keys(docs).filter((docPath) => docPath.slice(0, docPath.lastIndexOf('/')) === collectionPath).map((docPath) => ref(docPath).get())) }),
        where() {
            assert.notEqual(collectionPath, 'shareTokens', 'a stored token must never be looked up by query');
            return { where: this.where, get: async () => ({ docs: [] }) };
        }
    });
    t.mock.method(getFirestore(), 'collection', collection);
    t.mock.method(getFirestore(), 'runTransaction', (fn) => fn({
        get: (docRef) => docRef.get(),
        set: (docRef, data) => { docs[docRef.path] = data; },
        update: (docRef, data) => { docs[docRef.path] = { ...docs[docRef.path], ...data }; }
    }));
    t.mock.method(getAuth(), 'getUser', async () => ({ email: 'owner@example.com' }));
    return {
        docs,
        added,
        token: docs['shareTokens/' + RAW_TOKEN_HASH],
        currentToken: () => docs['shareTokens/' + RAW_TOKEN_HASH],
        mail: () => added.filter((a) => a.collection === 'mailQueue').map((a) => a.data),
        async post(handler, body) {
            const result = {};
            await handler({ method: 'POST', headers: {}, body }, {
                set() {}, status(code) { result.status = code; return this; }, json(data) { result.body = data; return this; }
            });
            return result;
        }
    };
}

const DEAD_LINKS = {
    revoked: () => ({ revoked: true }),
    expired: () => ({ expiresAt: Timestamp.fromMillis(Date.now() - HOUR_MS) }),
    'expired, stored as a string': () => ({ expiresAt: new Date(Date.now() - HOUR_MS).toISOString() })
};
const LIVE_LINKS = {
    'no expiry': () => ({}),
    'a future expiry': () => ({ expiresAt: Timestamp.fromMillis(Date.now() + HOUR_MS) }),
    'no revoked field': () => ({ revoked: undefined }),
    'an unparseable expiry': () => ({ expiresAt: 'not a date' })
};

describe('requestShareLink requires the raw token of a dead link (#464)', () => {
    for (const [name, fields] of Object.entries(DEAD_LINKS)) {
        it(`emails the owner once for a link that is ${name}`, async (t) => {
            const backend = shareBackend(t, fields());
            const refused = await backend.post(resolveShareToken, { token: RAW_TOKEN });
            assert.equal(refused.status, 403);
            assert.deepEqual(Object.keys(refused.body).sort(), ['canRequestLink', 'error']);

            assert.equal((await backend.post(requestShareLink, { token: RAW_TOKEN })).status, 200);
            assert.equal(backend.mail().length, 1);
            assert.equal(backend.mail()[0].to, 'owner@example.com');
            assert.ok(!JSON.stringify(backend.mail()).includes(RAW_TOKEN));
            assert.ok(backend.currentToken().lastLinkRequestedAt);
        });
    }

    it('still limits a dead link to one request per 24 hours', async (t) => {
        const backend = shareBackend(t, { revoked: true, lastLinkRequestedAt: Timestamp.fromMillis(Date.now() - HOUR_MS) });
        assert.equal((await backend.post(requestShareLink, { token: RAW_TOKEN })).status, 429);
        assert.equal(backend.mail().length, 0);
    });

    for (const [name, body, status] of [
        ['the hash in the old field', { tokenHash: RAW_TOKEN_HASH }, 400],
        ['the hash sent as the token', { token: RAW_TOKEN_HASH }, 404],
        ['the hash beside an unknown token', { token: 'cd'.repeat(32), tokenHash: RAW_TOKEN_HASH }, 404],
        ['nothing', undefined, 400]
    ]) {
        it(`does nothing for ${name}`, async (t) => {
            const backend = shareBackend(t, { revoked: true });
            assert.equal((await backend.post(requestShareLink, body)).status, status);
            assert.equal(backend.mail().length, 0);
            assert.equal(backend.currentToken(), backend.token, 'the token document must not be written');
        });
    }

    for (const [name, fields] of Object.entries(LIVE_LINKS)) {
        it(`refuses a live link with ${name}, which the resolver serves, without mail or a stamp`, async (t) => {
            const backend = shareBackend(t, fields());
            const result = await backend.post(requestShareLink, { token: RAW_TOKEN });
            assert.equal(result.status, 409);
            assert.match(result.body.error, /still works/);
            assert.equal(backend.mail().length, 0);
            assert.equal(backend.currentToken(), backend.token, 'the token document must not be written');
            assert.equal((await backend.post(resolveShareToken, { token: RAW_TOKEN })).status, 200);
        });
    }
});

describe('submitDisputeDecision reopened email (#464)', () => {
    const reject = { token: RAW_TOKEN, disputeId: 'd1', decision: 'reject', note: 'Still wrong' };

    it('links the member back with the token they presented, without looking up stored tokens', async (t) => {
        const backend = shareBackend(t);
        assert.equal((await backend.post(submitDisputeDecision, reject)).status, 200);
        const [toOwner, toMember] = backend.mail();
        assert.equal(toMember.to, 'ada@example.com');
        assert.ok(toMember.body.includes('/share?token=' + RAW_TOKEN + ')'));
        assert.equal(toOwner.to, 'owner@example.com');
        assert.ok(!toOwner.body.includes(RAW_TOKEN), 'the owner email must not carry the member link');
    });

    for (const [name, fields] of [...Object.entries(DEAD_LINKS), ['missing disputes:read', () => ({ scopes: ['summary:read'] })]]) {
        it(`sends nothing for a token that is ${name}`, async (t) => {
            const backend = shareBackend(t, fields());
            assert.equal((await backend.post(submitDisputeDecision, reject)).status, 403);
            assert.equal(backend.mail().length, 0);
        });
    }
});

/** shareTokens and billing years as the cleanup script sees them: ordered, paged, and updated one field at a time. */
function fakeShareTokens(initial, { beforeUpdate = () => {}, years = {} } = {}) {
    const docs = new Map(Object.entries(structuredClone(initial)));
    const yearDocs = new Map(Object.entries(structuredClone(years)));
    const reads = [];
    const updates = [];
    const read = (stored, field) => field.split('.').reduce((value, key) => value?.[key], stored);
    const query = (state, docs) => ({
        orderBy: () => query(state, docs),
        select: (...fields) => query({ ...state, fields }, docs),
        limit: (limit) => query({ ...state, limit }, docs),
        startAfter: (snap) => query({ ...state, after: snap.id }, docs),
        get: async () => {
            reads.push(state);
            const ids = [...docs.keys()].sort().filter((id) => !state.after || id > state.after).slice(0, state.limit);
            return { docs: ids.map((id) => {
                const stored = docs.get(id);
                return { id, get: (field) => { assert.ok(state.fields.includes(field)); return read(stored, field); }, ref: { update: async (fields) => {
                    beforeUpdate(id, docs);
                    if (!docs.has(id)) throw Object.assign(new Error('No document to update: shareTokens/' + id), { code: 5 });
                    updates.push(id);
                    for (const [key, value] of Object.entries(fields)) {
                        assert.ok(value.isEqual(FieldValue.delete()), 'the script may only delete fields');
                        const parents = key.split('.');
                        const last = parents.pop();
                        delete (parents.length ? read(docs.get(id), parents.join('.')) : docs.get(id))[last];
                    }
                } } };
            }) };
        }
    });
    return { docs, yearDocs, reads, updates, db: {
        collection: (name) => { assert.equal(name, 'shareTokens'); return query({}, docs); },
        collectionGroup: (name) => { assert.equal(name, 'billingYears'); return query({}, yearDocs); }
    } };
}

describe('clear-raw-share-tokens script (#464)', () => {
    const id = (n) => crypto.createHash('sha256').update(String(n)).digest('hex');
    const seed = (count) => Object.fromEntries(Array.from({ length: count }, (_, n) => [id(n), {
        ownerId: 'owner', memberId: n, scopes: ['summary:read'], revoked: n % 2 === 0, expiresAt: null,
        ...(n % 3 ? { rawToken: 'raw-' + id('raw' + n) } : {})
    }]));
    const without = (docs) => Object.fromEntries(Object.entries(docs).map(([key, { rawToken: _rawToken, ...rest }]) => [key, rest]));

    async function run(argv, fake) {
        const out = [];
        const projects = [];
        const code = await clearRawShareTokensMain(argv, {
            connect: (project) => { projects.push(project); return fake.db; },
            log: (line) => out.push(line), logError: (line) => out.push(line)
        });
        return { code, projects, text: out.join('\n') };
    }

    it('reads everything and writes nothing by default', async () => {
        const docs = seed(9);
        const fake = fakeShareTokens(docs);
        const result = await run(['--project', 'demo-x'], fake);
        assert.equal(result.code, 0);
        assert.deepEqual(result.projects, ['demo-x']);
        assert.match(result.text, /Project: demo-x/);
        assert.match(result.text, /dry run/);
        assert.match(result.text, /Share tokens read: 9\nWith a stored raw token: 6/);
        assert.deepEqual(fake.updates, []);
        assert.deepEqual(Object.fromEntries(fake.docs), docs);
    });

    it('clears only rawToken across pages, and a second run finds nothing', async () => {
        for (const count of [0, 3, 4, 9]) { // empty, partial page, exactly one page, several pages
            const docs = seed(count);
            const fake = fakeShareTokens(docs);
            const first = await clearRawShareTokens(fake.db, { apply: true, pageSize: 4 });
            const stored = Object.values(docs).filter((d) => d.rawToken).length;
            assert.deepEqual(first, { scanned: count, found: stored, cleared: stored, gone: 0 });
            assert.deepEqual(Object.fromEntries(fake.docs), without(docs));
            const second = await clearRawShareTokens(fake.db, { apply: true, pageSize: 4 });
            assert.deepEqual(second, { scanned: count, found: 0, cleared: 0, gone: 0 });
        }
    });

    it('handles more documents than its own page size', async () => {
        const fake = fakeShareTokens(seed(450));
        const result = await clearRawShareTokens(fake.db, { apply: true });
        assert.equal(result.scanned, 450);
        assert.equal(result.cleared, 300);
        assert.ok(fake.reads.length > 1);
        assert.ok([...fake.docs.values()].every((d) => !('rawToken' in d)));
    });

    it('clears a present but empty field, which is still a stored field', async () => {
        const fake = fakeShareTokens({ [id(1)]: { rawToken: null }, [id(2)]: { rawToken: '' } });
        assert.equal((await clearRawShareTokens(fake.db, { apply: true })).cleared, 2);
    });

    it('does not bring back a document deleted while it runs, and finishes the rest', async () => {
        const docs = seed(9);
        const victim = Object.keys(docs).filter((key) => docs[key].rawToken).sort()[0];
        const fake = fakeShareTokens(docs, { beforeUpdate: (key, live) => { if (key === victim) live.delete(victim); } });
        const result = await run(['--project', 'demo-x', '--apply'], fake);
        assert.equal(result.code, 0);
        assert.match(result.text, /Cleared: 5\nDeleted by someone else meanwhile: 1/);
        assert.equal(fake.docs.has(victim), false);
        assert.equal(fake.docs.size, 8);
    });

    it('exits non-zero on a failure and never prints a token or a hash', async () => {
        const docs = seed(9);
        const fake = fakeShareTokens(docs, { beforeUpdate: (key, live) => {
            throw Object.assign(new Error('7 PERMISSION_DENIED: shareTokens/' + key + ' ' + live.get(key).rawToken), { code: 7 });
        } });
        const result = await run(['--project', 'demo-x', '--apply'], fake);
        assert.equal(result.code, 1);
        assert.match(result.text, /Cleared: 0/);
        assert.match(result.text, /PERMISSION_DENIED/);
        for (const [key, data] of Object.entries(docs)) {
            assert.ok(!result.text.includes(key));
            if (data.rawToken) assert.ok(!result.text.includes(data.rawToken));
        }
    });

    const LINK = 'https://example.com/share.html?token=' + 'ef'.repeat(32);
    const YEARS = {
        'users/a/billingYears/2025': { label: '2025', status: 'archived', rev: 4, settings: { emailSubject: 'Old', invoiceShareUrl: LINK } },
        'users/a/billingYears/2026': { label: '2026', status: 'open', rev: 7, settings: { emailSubject: 'Now' } },
        'users/b/billingYears/2026': { label: '2026', status: 'open', settings: { invoiceShareUrl: '', paymentMethods: [{ id: 'pm' }] } },
        'users/c/billingYears/2026': { label: '2026', status: 'open' }
    };

    it('clears only the saved invoice link from every billing year, and a second run finds nothing (#747)', async () => {
        const fake = fakeShareTokens({}, { years: YEARS });
        assert.deepEqual(await clearSavedInvoiceLinks(fake.db, { apply: true, pageSize: 2 }), { scanned: 4, found: 2, cleared: 2, gone: 0 });
        const expected = structuredClone(YEARS);
        for (const year of Object.values(expected)) delete year.settings?.invoiceShareUrl;
        assert.deepEqual(Object.fromEntries(fake.yearDocs), expected);
        assert.deepEqual(await clearSavedInvoiceLinks(fake.db, { apply: true, pageSize: 2 }), { scanned: 4, found: 0, cleared: 0, gone: 0 });
    });

    it('counts tokens and saved links separately, and a dry run changes neither (#747)', async () => {
        const fake = fakeShareTokens(seed(3), { years: YEARS });
        const dry = await run(['--project', 'demo-x'], fake);
        assert.match(dry.text, /With a stored raw token: 2\nBilling years read: 4\nWith a saved share link: 2\nRun again with --apply/);
        assert.deepEqual(Object.fromEntries(fake.yearDocs), YEARS);
        const applied = await run(['--project', 'demo-x', '--apply'], fake);
        assert.equal(applied.code, 0);
        assert.match(applied.text, /With a stored raw token: 2\nCleared: 2\n[^]*With a saved share link: 2\nCleared: 2\n/);
        assert.ok(!(dry.text + applied.text).includes('token='));
    });

    it('asks for --apply when only a saved link is left (#747)', async () => {
        const result = await run(['--project', 'demo-x'], fakeShareTokens({}, { years: YEARS }));
        assert.match(result.text, /Run again with --apply/);
    });

    it('requires an explicit project and rejects anything it does not know', async () => {
        for (const argv of [[], ['--apply'], ['--project'], ['--project', '--apply'], ['--project', 'demo-x', '--aply'], ['demo-x']]) {
            const fake = fakeShareTokens(seed(3));
            const result = await run(argv, fake);
            assert.equal(result.code, 2, argv.join(' '));
            assert.match(result.text, /Usage:/);
            assert.deepEqual(result.projects, []);
        }
    });
});
