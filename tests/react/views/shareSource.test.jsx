/**
 * Every path that creates or rebuilds a public share, through the real views, hooks and
 * services (#674): what reaches the producer seam, and that the written documents hold
 * exactly what the serializer gives for it (#676). Only Firebase is replaced, by an in-memory Firestore.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('firebase/firestore', async () => (await import('../helpers/memoryFirestore.js')).firestore);
vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {}, auth: {} }));
vi.mock('firebase/storage', () => ({ ref: vi.fn(), deleteObject: vi.fn(), uploadBytes: vi.fn(), getDownloadURL: vi.fn() }));
vi.mock('firebase/auth', () => ({
    onAuthStateChanged: (_auth, next) => { next({ uid: 'u1', email: 'admin@example.com' }); return () => {}; },
    signOut: vi.fn()
}));
vi.mock('@/app/components/TemplateEditor.jsx', () => ({ default: () => <div>Template editor</div> }));
vi.mock('@/app/components/SubjectEditor.jsx', () => ({ default: () => <div>Subject editor</div> }));
vi.mock('@/lib/sms.js', async importOriginal => ({ ...await importOriginal(), openSmsComposer: vi.fn() }));
// The real seam, watched.
vi.mock('@/lib/share-source.js', async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, buildShareDocument: vi.fn(actual.buildShareDocument) };
});

import { AuthProvider } from '@/app/contexts/AuthContext.jsx';
import { ToastProvider } from '@/app/contexts/ToastContext.jsx';
import { billingYearService as service } from '@/app/hooks/useBillingData.js';
import DashboardView from '@/app/views/Dashboard/DashboardView.jsx';
import ManageView from '@/app/views/Manage/ManageView.jsx';
import InvoicingTab from '@/app/views/Manage/InvoicingTab.jsx';
import RefundNoticesTab from '@/app/views/Manage/RefundNoticesTab.jsx';
import ReviewsTab from '@/app/views/Manage/ReviewsTab.jsx';
import { buildShareDocument } from '@/lib/share-source.js';
import { buildPublicMoneyPayload } from '@/lib/household-money.js';
import { gate, memory, resetMemory } from '../helpers/memoryFirestore.js';

const YEAR = 'users/u1/billingYears/2026';
const PRIOR = 'users/u1/billingYears/2025';
const ARRAYS = ['familyMembers', 'bills', 'payments', 'creditAdjustments', 'owedAdjustments'];
const member = (id, name, linkedMembers = []) => ({ id, name, email: name.toLowerCase() + '@example.com', phone: '+14155550100', avatar: '', paymentReceived: 0, linkedMembers });
const report = { kind: 'refund_notice', memberId: 1, memberName: 'Ana', amount: 5, reason: 'Earlier refund', confirmation: 'not_received', creditAdjustmentId: 'earlier' };

/** Ana and Ben have paid too much; Cy owes and has a charge to bill. */
function year(label) {
    return {
        label, status: 'settling', rev: 1,
        familyMembers: [member(1, 'Ana', [2]), member(2, 'Ben'), member(3, 'Cy')],
        bills: [{ id: 'b1', name: 'Internet', amount: 300, billingFrequency: 'annual', logo: '', website: '', members: [1, 2, 3] }],
        payments: [{ id: 'p1', memberId: 1, amount: 250, method: 'cash', receivedAt: label + '-02-01T00:00:00.000Z', note: '' }],
        creditAdjustments: [],
        owedAdjustments: [{ id: 'o1', memberId: 3, kind: 'usage_charge', amount: 12, status: 'deferred', description: 'Roaming', incurredDate: label + '-03-01' }],
        billingEvents: [],
        settings: { emailMessage: 'Hello %first_name%', emailSubject: '', paymentMethods: [{ id: 1, type: 'venmo', label: 'Venmo', enabled: true }], _templateMigrated: true }
    };
}

const noticesPath = yearPath => yearPath + '/disputes';
const written = collection => Object.entries(memory.docs).filter(([path]) => path.startsWith(collection + '/')).map(([path, data]) => ({ id: path.split('/')[1], ...data }));
const seam = () => buildShareDocument.mock.calls.map(([source, link]) => ({ source, link }));
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));

/** Both hooks read the same collection when a view opens; the notice read is the last of them. */
const VIEWS = {
    dashboard: { path: '/dashboard', noticeRead: 2 },
    invoicing: { path: '/manage/invoicing', noticeRead: 2 },
    reviews: { path: '/manage/reviews', noticeRead: 3 }
};

async function open(view) {
    render(
        <AuthProvider><ToastProvider><MemoryRouter initialEntries={[VIEWS[view].path]}><Routes>
            <Route path="/dashboard" element={<DashboardView />} />
            <Route path="/manage" element={<ManageView />}>
                <Route path="invoicing" element={<InvoicingTab />} />
                <Route path="reviews" element={<ReviewsTab />} />
            </Route>
        </Routes></MemoryRouter></ToastProvider></AuthProvider>
    );
    await waitFor(() => expect(memory.reads.filter(path => path === noticesPath(YEAR))).toHaveLength(VIEWS[view].noticeRead));
    await settle();
}

/** How the view's notice read ends: loaded with a report, loaded empty, failed, or not finished. */
function endNoticeRead(view, how) {
    memory.docs[noticesPath(YEAR) + '/d1'] = { kind: 'review_request', memberId: 3, memberName: 'Cy', billName: 'Internet', status: 'open', message: 'Check', userReview: { state: 'requested' } };
    if (how !== 'empty') memory.docs[noticesPath(YEAR) + '/n1'] = report;
    memory.onGetDocs = (path, nth) => {
        if (path !== noticesPath(YEAR) || nth !== VIEWS[view].noticeRead) return undefined;
        if (how === 'error') return Promise.reject(new Error('permission-denied'));
        return how === 'loading' ? new Promise(() => {}) : undefined;
    };
}

async function household(user, name) {
    const card = within(screen.getByRole('region', { name: new RegExp('^Settlement for ' + name) }));
    await user.click(card.getByRole('button', { name: /^Details for/ }));
    return card;
}
async function menu(user, name, kind, item) {
    const card = await household(user, name);
    await user.click(card.getByRole('button', { name: kind === 'Send' ? 'Send to ' + name : 'Adjust ' + name }));
    await user.click(screen.getByRole('menuitem', { name: item }));
}
const press = (user, name) => user.click(screen.getByRole('button', { name }));

/** Every way the app creates a link: [what, view, member, action]. */
const CREATORS = [
    ['the email invoice', 'dashboard', 3, async user => { await menu(user, 'Cy', 'Send', 'Email invoice…'); await press(user, 'Send Email'); }],
    ['the text invoice', 'dashboard', 3, async user => { await menu(user, 'Cy', 'Send', 'Text invoice…'); await press(user, 'Open Messages'); }],
    ['the Dashboard share link dialog', 'dashboard', 3, async user => { await menu(user, 'Cy', 'Send', 'New share link…'); await press(user, 'Generate & Copy Link'); }],
    ['a Refund Notice', 'dashboard', 1, issueRefund],
    ['a Charge Notice', 'dashboard', 3, billCharge],
    ['the invoice preview link', 'invoicing', 1, async user => { await press(user, 'Preview'); await press(user, 'Generate share link'); }],
    ['the resolved-review email', 'reviews', 3, async user => {
        await user.click(screen.getByText('Internet'));
        await user.type(screen.getByRole('textbox'), 'Corrected');
        await press(user, 'Resolve');
        await user.click(screen.getAllByRole('button', { name: 'Resolve' }).at(-1));
    }]
];

async function issueRefund(user) {
    const card = await household(user, 'Ana');
    await user.click(card.getByRole('button', { name: 'Issue Refund' }));
    await user.type(screen.getByLabelText('Reason'), 'Paid too much');
    await press(user, 'Save Refund');
}
async function billCharge(user) {
    await menu(user, 'Cy', 'Adjust', /^Bill charges/);
    await press(user, 'Bill & Notify');
}

/** The document the serializer gives for what the seam was handed. */
const serialized = ({ source, link }) => buildPublicMoneyPayload(source, { memberId: link.memberId, ownerId: link.ownerId, year: source.activeYear,
    scopes: link.scopes, refundNotices: link.refundNotices.notices, paymentMethods: source.settings.paymentMethods });

beforeEach(() => {
    resetMemory();
    vi.clearAllMocks();
    memory.docs['users/u1'] = { activeBillingYear: '2026' };
    memory.docs[YEAR] = year('2026');
    memory.docs[PRIOR] = year('2025');
});

afterEach(async () => {
    cleanup();
    await service.setUser(null);
    vi.restoreAllMocks();
});

describe.each(CREATORS)('%s', (_name, view, memberId, create) => {
    it.each(['ready', 'empty', 'error', 'loading'])('is created from the whole bound source with %s notices', async how => {
        if (how === 'error') vi.spyOn(console, 'error').mockImplementation(() => {});
        endNoticeRead(view, how);
        await open(view);
        const reads = memory.reads.length;
        await create(userEvent.setup());
        await waitFor(() => expect(written('publicShares')).toHaveLength(1));

        expect(seam()).toHaveLength(1);
        const [{ source, link }] = seam();
        expect(link).toMatchObject({ ownerId: 'u1', memberId });
        expect(source.activeYear).toMatchObject({ id: '2026', label: '2026', status: 'settling' });
        for (const field of ARRAYS) expect(source[field]).toBe(service.getState()[field]);
        expect(link.refundNotices).toMatchObject({ ownerId: 'u1', yearId: '2026', state: how === 'empty' ? 'ready' : how });
        if (how === 'error' || how === 'loading') expect(link.refundNotices).not.toHaveProperty('notices');
        else expect(link.refundNotices.notices).toEqual(how === 'empty' ? [] : [{ id: 'n1', ...report }]);

        // The link reads no more than it did: only its own older links, to prune them.
        expect(memory.reads.slice(reads).filter(path => path !== 'shareTokens')).toEqual([]);
        // Notices that are not loaded give a link without amounts, never a blocked one.
        const [stored] = written('publicShares');
        const unread = how === 'error' || how === 'loading';
        expect(stored).toMatchObject(serialized(seam()[0]));
        expect(stored).toMatchObject({ moneyProjectionVersion: 1, financialState: unread ? 'unavailable' : 'available' });
        for (const key of ['summary', 'paymentSummary', 'paymentMethods', 'paymentHistory', 'pendingCharges']) expect(Object.hasOwn(stored, key)).toBe(!unread);
        expect(stored).not.toHaveProperty('refundNotices');
        expect(written('shareTokens')).toEqual([expect.objectContaining({ id: stored.id, memberId, revoked: false })]);
    });
});

describe('a source taken after the change it follows', () => {
    it('holds the refund a Refund Notice is about, and the notice records both ids', async () => {
        endNoticeRead('dashboard', 'ready');
        await open('dashboard');
        await issueRefund(userEvent.setup());
        await waitFor(() => expect(written('publicShares')).toHaveLength(1));
        const [refund] = seam()[0].source.creditAdjustments;
        expect(refund).toMatchObject({ memberId: 1, type: 'refund', reason: 'Paid too much' });
        await waitFor(() => expect(Object.values(memory.docs)).toContainEqual(expect.objectContaining({
            kind: 'refund_notice', creditAdjustmentId: refund.id, tokenHash: written('publicShares')[0].id })));
    });

    it('holds the charge a Charge Notice bills, which the link no longer shows as pending', async () => {
        endNoticeRead('dashboard', 'ready');
        await open('dashboard');
        await billCharge(userEvent.setup());
        await waitFor(() => expect(written('publicShares')).toHaveLength(1));
        const [charge] = seam()[0].source.owedAdjustments;
        expect(charge).toMatchObject({ id: 'o1', status: 'billed' });
        expect(written('publicShares')[0].pendingCharges.count).toBe(0);
        await waitFor(() => expect(memory.docs[noticesPath(YEAR) + '/' + charge.chargeNoticeId])
            .toMatchObject({ tokenHash: written('publicShares')[0].id }));
    });
});

describe('a source and what happens around it', () => {
    const mint = (memberId = 3) => service.createShareLink({ userId: 'u1', memberId, memberName: 'x', billingYearId: service.getState().activeYear.id });

    /** Hold the next query of a collection. */
    function holdRead(path) {
        const held = gate();
        const from = memory.reads.filter(read => read === path).length + 1;
        memory.onGetDocs = (at, nth) => (at === path && nth === from ? held.promise : undefined);
        return held;
    }

    it('never gives one year\'s notices to another, even when the old read ends last', async () => {
        memory.docs[noticesPath(YEAR) + '/n1'] = report;
        const held = gate();
        memory.onGetDocs = (path, nth) => (path === noticesPath(YEAR) && nth === 2 ? held.promise : undefined);
        await open('dashboard');
        await act(() => service.switchYear('2025'));
        await settle();
        await act(async () => { held.release(); });
        await mint();
        expect(seam()[0].source.activeYear.id).toBe('2025');
        expect(seam()[0].link.refundNotices).toMatchObject({ state: 'ready', yearId: '2025', notices: [] });
    });

    it('drops a read from an earlier visit to the same year', async () => {
        const held = gate();
        memory.onGetDocs = (path, nth) => (path === noticesPath(YEAR) && nth === 2 ? held.promise.then(() => {
            delete memory.docs[noticesPath(YEAR) + '/n1']; // the late result is an older, empty list
        }) : undefined);
        memory.docs[noticesPath(YEAR) + '/n1'] = report;
        await open('dashboard');
        cleanup(); // the Dashboard is left while it still reads
        render(<AuthProvider><ToastProvider><RefundNoticesTab /></ToastProvider></AuthProvider>);
        await settle();
        await act(async () => { held.release(); });
        await settle();
        await mint();
        expect(seam()[0].link.refundNotices.notices).toEqual([{ id: 'n1', ...report }]);
    });

    it('says the notices are missing right after a switch, before the new year\'s read starts', async () => {
        endNoticeRead('dashboard', 'ready');
        await open('dashboard');
        cleanup(); // nothing is mounted to read the next year
        await service.switchYear('2025');
        await mint();
        expect(seam()[0].link.refundNotices).toEqual({ state: 'missing', ownerId: 'u1', yearId: '2025' });
    });

    it('forgets the notices when the account signs out', async () => {
        endNoticeRead('dashboard', 'ready');
        await open('dashboard');
        cleanup();
        await service.setUser(null);
        await service.setUser({ uid: 'u1' });
        await mint();
        expect(seam()[0].link.refundNotices.state).toBe('missing');
    });

    it('builds a new link from the source at its turn, not from changes made while it is created', async () => {
        endNoticeRead('dashboard', 'ready');
        await open('dashboard');
        // The token hash is the await between taking the source and building the document.
        const held = gate();
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => { await held.promise; return digest(...args); });
        const link = mint();
        await settle();
        const taken = service.getState();
        act(() => {
            service.recordPayment({ memberId: 3, amount: 40, method: 'cash' });
            service.updateBill('b1', { amount: 900 });
            service.updateSettings({ paymentMethods: [] });
        });
        held.release();
        await link;
        for (const field of [...ARRAYS, 'settings', 'activeYear']) expect(seam()[0].source[field]).toBe(taken[field]);
        expect(written('publicShares')[0].paymentSummary).toMatchObject({ combinedAnnualTotal: 100, totalPaid: 0 });
        await mint();
        expect(seam()[1].source.payments).toHaveLength(2);
    });

    it('carries a resolution saved on this page into the next link, and not into a rebuild whose household is still being saved', async () => {
        memory.docs[noticesPath(YEAR) + '/n1'] = report;
        memory.docs['shareTokens/t1'] = { ownerId: 'u1', memberId: 1, billingYearId: '2026', revoked: false, scopes: ['summary:read', 'payments:read'], expiresAt: null };
        render(<AuthProvider><ToastProvider><MemoryRouter><RefundNoticesTab /></MemoryRouter></ToastProvider></AuthProvider>);
        await screen.findByRole('button', { name: /Re-send/ });
        const held = gate();
        memory.onCommit = () => { memory.onCommit = null; return held.promise; };
        const change = service.changeHouseholdContact(2);
        await settle();
        await userEvent.setup().click(screen.getByRole('button', { name: /Re-send/ }));
        await waitFor(() => expect(memory.docs[noticesPath(YEAR) + '/n1'].resolution).toMatchObject({ type: 'resent' }));
        act(() => { service.recordPayment({ memberId: 1, amount: 40, method: 'cash' }); });
        held.release();
        await act(() => change);
        const [rebuilt] = seam();
        expect(rebuilt.source.payments).toHaveLength(1);
        expect(rebuilt.link.refundNotices.notices[0]).not.toHaveProperty('resolution');
        expect(memory.docs['publicShares/t1'].paymentSummary.totalPaid).toBe(250);
        await mint(1);
        expect(seam()[1].source.payments).toHaveLength(2);
        expect(seam()[1].link.refundNotices.notices[0].resolution).toMatchObject({ type: 'resent' });
    });

    it.each(['ready', 'error', 'loading'])('rebuilds links after a contact change and a household name change with %s notices', async how => {
        if (how === 'error') vi.spyOn(console, 'error').mockImplementation(() => {});
        endNoticeRead('dashboard', how);
        const token = memberId => ({ ownerId: 'u1', memberId, billingYearId: '2026', revoked: false, scopes: ['summary:read'], expiresAt: 'later' });
        Object.assign(memory.docs, { 'shareTokens/ana': token(1), 'shareTokens/ben': token(2), 'shareTokens/gone': { ...token(2), revoked: true },
            'publicShares/ana': { memberId: 1, accessCount: 4, lastAccessedAt: 'before', stale: true } });
        await open('dashboard');
        await act(() => service.changeHouseholdContact(2));
        expect(seam().map(call => call.link.memberId).sort()).toEqual([1, 2]);
        await act(() => service.saveHousehold({ contactId: 2, memberIds: [1, 2], householdName: 'Lake House' }));
        expect(seam().length).toBeGreaterThan(2);
        for (const call of seam()) {
            expect(call.link.refundNotices).toMatchObject({ state: how, ownerId: 'u1', yearId: '2026' });
            expect('notices' in call.link.refundNotices).toBe(how === 'ready');
            expect(call.source.familyMembers.find(row => row.id === 2).linkedMembers).toEqual([1]);
        }
        expect(seam().at(-1).source.familyMembers.find(row => row.id === 2).householdName).toBe('Lake House');
        expect(memory.docs['publicShares/ana']).toStrictEqual({ ...serialized(seam().find(call => call.link.memberId === 1)),
            accessCount: 4, lastAccessedAt: 'before', expiresAt: 'later', revoked: false, updatedAt: 'SERVER_TIME' });
        expect(memory.docs).not.toHaveProperty('publicShares/gone');
    });

    it('rebuilds the edited year from its own source when the year is switched meanwhile', async () => {
        endNoticeRead('dashboard', 'ready');
        memory.docs['shareTokens/ben'] = { ownerId: 'u1', memberId: 2, billingYearId: '2026', revoked: false, scopes: ['summary:read'], expiresAt: null };
        await open('dashboard');
        const held = holdRead('shareTokens');
        const change = service.changeHouseholdContact(2);
        await settle();
        await act(() => service.switchYear('2025'));
        held.release();
        await act(() => change);
        expect(seam()[0].source.activeYear.id).toBe('2026');
        expect(seam()[0].link.refundNotices).toMatchObject({ state: 'ready', yearId: '2026' });
        expect(memory.docs['publicShares/ben'].billingYearId).toBe('2026');
    });

    it('is never edited by a later mutation', async () => {
        const deepFreeze = value => {
            if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(deepFreeze); }
            return value;
        };
        await open('dashboard');
        const frozen = () => deepFreeze(service.getState());
        const steps = [
            () => service.recordPayment({ memberId: 1, amount: 10, method: 'cash', distribute: true }),
            () => service.updatePayment('p1', { method: 'venmo' }),
            () => service.reversePayment('p1'),
            () => service.recordPayment({ memberId: 1, amount: 400, method: 'cash' }),
            () => service.issueRefund({ memberId: 1, amount: 5, method: 'cash', reason: 'Extra' }),
            () => service.billDeferredCharges({ memberId: 3, chargeIds: ['o1'] }),
            () => service.recordUsageCharge({ memberId: 3, amount: 3, description: 'Data', incurredDate: '2026-04-01' }),
            () => service.recordServiceCredit({ billId: 'b1', amount: 6, reason: 'Outage' }),
            () => service.updateBill('b1', { amount: 360 }),
            () => service.toggleBillMember('b1', 2),
            () => service.updateMember(3, { name: 'Cyrus' }),
            () => service.updateSettings({ emailSubject: 'New' }),
            () => service.changeHouseholdContact(2),
            () => service.removeBill('b1')
        ];
        for (const step of steps) {
            frozen();
            await act(async () => { await step(); });
        }
    });
});
