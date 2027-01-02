// @vitest-environment jsdom
// The member's page (#676), end to end: the real ShareView calls the real Functions handlers,
// whose transactions run in the Firestore emulator. Only the network and email are replaced.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {} }));
vi.mock('firebase/firestore', () => ({ doc: () => 'ref', getDoc: () => { throw new Error('The page must not read Firestore.'); } }));
import ShareView from '@/app/views/ShareView.jsx';

const functionsRequire = createRequire(process.cwd() + '/functions/index.js');
const handlers = functionsRequire('./index.js');
const { getFirestore, Transaction } = functionsRequire('firebase-admin/firestore');
const { getAuth } = functionsRequire('firebase-admin/auth');

const db = getFirestore();
const TOKEN = 'cd'.repeat(32);
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const YEAR = db.doc('users/page-owner/billingYears/2026');
const UNAVAILABLE = 'Financial data unavailable';
const bill = (amount, extra = {}) => ({ id: 'bill', name: 'Internet', amount, billingFrequency: 'annual', members: [1], ...extra });
const pay = (id, amount, extra = {}) => ({ id, memberId: 1, amount, method: 'venmo', receivedAt: '2026-02-01T00:00:00.000Z', ...extra });
const year = (overrides = {}) => ({ label: '2026', status: 'open', rev: 1, familyMembers: [{ id: 1, name: 'Ada', linkedMembers: [] }], bills: [bill(250)], payments: [pay('p', 100)],
    creditAdjustments: [], owedAdjustments: [], settings: { paymentMethods: [{ id: 'm1', type: 'venmo', label: 'Venmo', handle: '@organizer', enabled: true, hasQrCode: true }] }, ...overrides });

const originalLocation = window.location;
let posts;
async function open() {
    cleanup();
    render(<ShareView />);
    await vi.waitFor(() => expect(screen.queryByText(/Loading/)).not.toBeInTheDocument(), { timeout: 10000 });
}
function expectNoMoney() {
    expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\$|%|settled|balance|\bdue\b|paid/i);
    for (const name of ['Payment Methods', 'Payment History']) expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /qr code|copy|question this/i })).not.toBeInTheDocument();
    expect(screen.getByText('Why is this higher?')).toBeInTheDocument(); // the member's own request stays
}

beforeEach(async () => {
    Object.defineProperty(window, 'location', { writable: true, value: { ...originalLocation, search: '?token=' + TOKEN } });
    posts = [];
    global.fetch = vi.fn(async (url, { body }) => {
        posts.push([url, JSON.parse(body)]);
        const answer = {};
        await handlers[url.slice(1)]({ method: 'POST', headers: {}, body: JSON.parse(body) }, {
            set() {}, status(code) { answer.status = code; return this; }, json(data) { answer.text = JSON.stringify(data); return this; } });
        return { ok: answer.status < 400, status: answer.status, json: async () => JSON.parse(answer.text) };
    });
    vi.spyOn(getAuth(), 'getUser').mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.recursiveDelete(YEAR);
    for (const name of ['publicShares', 'shareCacheAdmissions']) await db.collection(name).doc(HASH).delete();
    await db.collection('shareTokens').doc(HASH).set({ ownerId: 'page-owner', memberId: 1, billingYearId: '2026', revoked: false, expiresAt: null,
        scopes: ['summary:read', 'paymentMethods:read', 'payments:read', 'usageCharges:read', 'disputes:create', 'disputes:read', 'refunds:read'] });
    await YEAR.set(year());
    await YEAR.collection('disputes').doc('d1').set({ memberId: 1, billId: 'bill', billName: 'Internet', message: 'Why is this higher?', status: 'open' });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'location', { writable: true, value: originalLocation });
});

describe('the member page, the handler and the transaction together', () => {
    it.each([
        ['a nonconforming amount', { bills: [bill('250')] }],
        ['an infeasible allocation', { owedAdjustments: ['A', 'B'].map(id => ({ id, memberId: 1, amount: 0.006, kind: 'carry_opening', status: 'carried_in', items: [{ sourceId: id + '1', kind: 'charge', amount: 0.01 }] })) }],
        ['an unmatched reversal', { payments: [pay('undo', -5, { type: 'reversal', reversesPaymentId: 'gone' })] }],
        ['an overflow', { bills: [bill(1e15)] }]
    ])('withdraws young certified money for %s, and shows the correction at the next visit', async (_name, change) => {
        await open();
        expect(screen.getByText('$150.00 due for 2026')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Show QR Code' })).toBeInTheDocument();
        await YEAR.update(change);
        await open();
        expectNoMoney();
        await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await vi.waitFor(() => expect(posts.at(-1)).toEqual(['/resolveShareToken', { token: TOKEN, fresh: true }]));
        await screen.findByRole('button', { name: 'Try again' });
        expectNoMoney();
        await YEAR.set(year());
        await open();
        expect(screen.getByText('$150.00 due for 2026')).toBeInTheDocument();
    });

    it('shows an ordinary edit at the next visit, inside the hour', async () => {
        await open();
        await YEAR.update({ payments: [pay('p', 200)] });
        await open();
        expect(screen.getByText('$50.00 due for 2026')).toBeInTheDocument();
    });

    it('shows billed charges, refunds and the balance that follows from them', async () => {
        await YEAR.update({ creditAdjustments: [{ id: 'r', memberId: 1, amount: 20, type: 'refund', status: 'recorded' }], owedAdjustments: [{ id: 'b', memberId: 1, amount: 40, kind: 'usage_charge', status: 'billed' }] });
        await open();
        const row = label => screen.getByText(label, { selector: 'td' }).closest('tr').lastElementChild.textContent;
        expect(['Household Total', 'Usage charges billed', 'Total owed', 'Payments received', 'Refunds / credit carried forward', 'Paid to date'].map(row))
            .toEqual(['$250.00', '+$40.00', '$290.00', '$100.00', '−$20.00', '$80.00']);
        expect(screen.getByText('$210.00 due for 2026')).toBeInTheDocument();
    });

    const notice = { kind: 'refund_notice', memberId: 1, creditAdjustmentId: 'r', amount: 20, method: 'venmo', reason: 'Overpaid', confirmation: null, resolution: null };
    const refunded = (extra = {}) => ({ bills: [bill(100)], payments: [pay('p', 120)], creditAdjustments: [{ id: 'r', memberId: 1, amount: 20, type: 'refund', status: 'recorded' }], ...extra });
    const reportNotReceived = () => userEvent.click(screen.getByRole('button', { name: /didn.t receive|not received/i }));

    it('reads the page again after a not-received report, and the credit is back', async () => {
        await YEAR.update(refunded());
        await YEAR.collection('disputes').doc('n1').set(notice);
        await open();
        expect(screen.getByText('Refunds / credit carried forward')).toBeInTheDocument();
        await reportNotReceived();
        await vi.waitFor(() => expect(screen.queryByText('Refunds / credit carried forward')).not.toBeInTheDocument(), { timeout: 10000 });
        expect(posts.map(([url]) => url)).toEqual(['/resolveShareToken', '/submitRefundConfirmation', '/resolveShareToken']);
        expect((await YEAR.collection('disputes').doc('n1').get()).data().confirmation).toBe('not_received');
        expect(document.body.textContent).toContain('$20.00');
    });

    it('still records a report while money is withheld', async () => {
        await YEAR.update(refunded({ bills: [bill('100')] }));
        await YEAR.collection('disputes').doc('n1').set(notice);
        await open();
        expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
        await reportNotReceived();
        await vi.waitFor(() => expect(posts).toHaveLength(3), { timeout: 10000 });
        expect((await YEAR.collection('disputes').doc('n1').get()).data().confirmation).toBe('not_received');
        expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
    });

    it('shows a load failure, never the stored amounts, when the transaction fails, and recovers', async () => {
        await open();
        const commit = vi.spyOn(Transaction.prototype, 'commit').mockRejectedValue(Object.assign(new Error('secret cause'), { code: 3 }));
        await open();
        expect(screen.getByRole('heading', { name: 'Unable to load billing amounts' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/\$|secret/);
        commit.mockRestore();
        await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('$150.00 due for 2026', {}, { timeout: 10000 })).toBeInTheDocument();
    });
});
