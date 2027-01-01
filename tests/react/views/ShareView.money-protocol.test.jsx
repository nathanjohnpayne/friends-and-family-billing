/**
 * ShareView against the future public money protocol (#672). No writer emits it yet, so
 * each test injects the resolver responses and drives the real component.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ALL_SCOPES, availablePayload, unavailablePayload, unmarkedPayload, versionedSummary, disputes, refundNotices } from '../helpers/publicMoneyPayloads.js';
import { buildPublicMoneyPayload } from '@/lib/household-money.js';
import vectors from '../../public-money-vectors.cjs';

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {} }));
const mockGetDoc = vi.fn();
const mockUpdateDoc = vi.fn();
vi.mock('firebase/firestore', () => ({
    doc: () => 'doc-ref',
    getDoc: (...args) => mockGetDoc(...args),
    updateDoc: (...args) => mockUpdateDoc(...args),
    increment: n => n
}));
vi.mock('@/lib/validation.js', async importOriginal => ({ ...(await importOriginal()), hashToken: async token => 'hashed_' + token }));

import ShareView from '@/app/views/ShareView.jsx';

const ok = body => ({ ok: true, status: 200, json: async () => structuredClone(body) });
const failed = (status, body = {}) => ({ ok: false, status, json: async () => body });
const UNAVAILABLE = 'Financial data unavailable';
const LOAD_FAILURE = 'Unable to load billing amounts';
const originalLocation = window.location;
let resolver;

/** A response the test settles itself, to control the order in which reads finish. */
function pending() {
    let settle;
    const promise = new Promise(resolve => { settle = resolve; });
    return { promise, settle: value => act(async () => { settle(value); await promise; }) };
}

/** Answer /resolveShareToken with each response in turn, and every other endpoint with success. */
function respond(...responses) {
    resolver = vi.fn();
    responses.forEach(response => resolver.mockImplementationOnce(async () => response));
    resolver.mockImplementation(async () => { throw new Error('unexpected read'); });
    global.fetch = vi.fn((url, init) => url === '/resolveShareToken' ? resolver(JSON.parse(init.body)) : Promise.resolve(ok({ message: 'ok' })));
}
function cached(data) {
    mockGetDoc.mockResolvedValue({ exists: () => true, data: () => ({ ...data, revoked: false, expiresAt: null, updatedAt: { toDate: () => new Date() } }) });
}
/** One shared vector, serialized and sent as JSON. */
const serialized = ({ source, context }) => JSON.parse(JSON.stringify(buildPublicMoneyPayload(source, context)));
const postsTo = url => global.fetch.mock.calls.filter(call => call[0] === url).map(call => JSON.parse(call[1].body));
const tryAgain = () => userEvent.click(screen.getByRole('button', { name: 'Try again' }));

/** Nothing that states, implies or acts on current money. */
function expectMoneyWithheld({ historicalAmounts = ['$68.98'] } = {}) {
    const text = document.body.textContent;
    expect(text.match(/[−+-]?\$[\d,.]+\d/g) || []).toEqual(historicalAmounts);
    expect(text).not.toMatch(/%|settled|outstanding|\bdue\b|balance|paid|upcoming|carried|household total|service credit/i);
    ['Payment Methods', 'Payment History'].forEach(name => expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /question this|copy|qr code|payment history|breakdown/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
}
/** The sections a hold withholds, proving that the payload behind a test really has them. */
async function expectMoneyShown() {
    expect(await screen.findByRole('heading', { name: 'Payment Methods' })).toBeInTheDocument();
    expect(screen.getByText(/% paid/)).toBeInTheDocument();
    expect(screen.getByText(/1 upcoming charge/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show QR Code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show payment history/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
}

beforeEach(() => {
    vi.clearAllMocks();
    mockGetDoc.mockResolvedValue({ exists: () => false });
    mockUpdateDoc.mockResolvedValue();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.defineProperty(window, 'location', { writable: true, value: { ...originalLocation, search: '?token=abc123' } });
});
afterEach(() => {
    Object.defineProperty(window, 'location', { writable: true, value: originalLocation });
    vi.restoreAllMocks();
});

describe('ShareView money protocol (#672)', () => {
    it('renders a version 1 available response exactly as the same unmarked response', async () => {
        const html = [];
        for (const payload of [unmarkedPayload(), availablePayload()]) {
            respond(ok(payload));
            const { container, unmount } = render(<ShareView />);
            await expectMoneyShown();
            html.push(container.innerHTML.replace(/_r_\w+_/g, 'id'));
            unmount();
        }
        expect(html[1]).toBe(html[0]);
    });

    it('withholds all money and every money action on a hold, and keeps history and its actions', async () => {
        // The payload still carries every money section, as a merged cache could.
        respond(ok(availablePayload({ financialState: 'unavailable' })));
        render(<ShareView />);
        expect(await screen.findByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
        expect(screen.getByText('We can’t show current billing amounts. Please contact the administrator.')).toBeInTheDocument();
        expectMoneyWithheld();

        expect(screen.getByRole('heading', { level: 1, name: /Lindqvist Household/ })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your Refunds' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Confirm Receipt' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'I Have Not Received It' })).toBeEnabled();
        expect(screen.getByText('Resolution: Corrected the split.')).toBeInTheDocument();
    });

    it('sends a reply to an existing Review Request during a hold', async () => {
        respond(ok(unavailablePayload()));
        render(<ShareView />);
        await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
        expect(await screen.findByText('You approved this resolution.')).toBeInTheDocument();
        expect(postsTo('/submitDisputeDecision')).toEqual([{ token: 'abc123', disputeId: 'd1', decision: 'approve' }]);
        expectMoneyWithheld();
    });

    it('leaves a missing historical amount out instead of printing zero', async () => {
        const { amount: _amount, ...notice } = refundNotices[0];
        respond(ok(unavailablePayload({ refundNotices: [notice] })));
        render(<ShareView />);
        expect(await screen.findByText('via Venmo')).toBeInTheDocument();
        expectMoneyWithheld({ historicalAmounts: [] });
    });

    it('goes held, retry, held, then corrected, reading only the source each time', async () => {
        const second = pending();
        respond(ok(unavailablePayload()), second.promise, ok(availablePayload()));
        render(<ShareView />);
        await screen.findByRole('heading', { name: UNAVAILABLE });

        await tryAgain();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
        await second.settle(ok(unavailablePayload()));
        expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
        expectMoneyWithheld();

        await tryAgain();
        await expectMoneyShown();
        expect(resolver.mock.calls).toEqual([[{ token: 'abc123' }], [{ token: 'abc123' }], [{ token: 'abc123' }]]);
        expect(mockGetDoc).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['missing version', () => { const p = availablePayload(); delete p.moneyProjectionVersion; return p; }],
        ['unknown version', () => availablePayload({ moneyProjectionVersion: 2 })],
        ['missing state', () => { const p = availablePayload(); delete p.financialState; return p; }],
        ['missing money shape', () => { const p = availablePayload(); delete p.paymentSummary; return p; }]
    ])('fails closed on a %s, and Try again recovers', async (_name, payload) => {
        respond(ok(payload()), ok(availablePayload()));
        render(<ShareView />);
        expect(await screen.findByRole('heading', { name: LOAD_FAILURE })).toBeInTheDocument();
        expectMoneyWithheld();
        await tryAgain();
        await expectMoneyShown();
    });

    it('shows a usable page when a marked response has no identity', async () => {
        respond(ok({ moneyProjectionVersion: 1 }));
        render(<ShareView />);
        expect(await screen.findByRole('heading', { level: 1, name: 'Annual Billing Summary' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expectMoneyWithheld({ historicalAmounts: [] });
    });

    it.each([
        ['an unmarked response', () => ok(unmarkedPayload())],
        ['a server error', () => failed(500, { error: 'boom' })],
        ['a body that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } })]
    ])('shows no money after a hold when the retry gets %s', async (_name, response) => {
        respond(ok(unavailablePayload()), response());
        render(<ShareView />);
        await screen.findByRole('heading', { name: UNAVAILABLE });
        await tryAgain();
        expect(await screen.findByRole('heading', { name: LOAD_FAILURE })).toBeInTheDocument();
        expectMoneyWithheld();
        expect(screen.getByRole('button', { name: 'Confirm Receipt' })).toBeInTheDocument();
    });

    it('shows the refusal when the link was revoked before the retry', async () => {
        respond(ok(unavailablePayload()), failed(403, { error: 'This link has been revoked.', canRequestLink: true }));
        render(<ShareView />);
        await screen.findByRole('heading', { name: UNAVAILABLE });
        await tryAgain();
        expect(await screen.findByText('This link has been revoked.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Request New Link' })).toBeInTheDocument();
    });

    it('rereads after a successful refund report and drops a slower read from before it', async () => {
        const beforeReport = pending();
        const reported = [{ ...refundNotices[0], confirmation: 'not_received' }];
        respond(ok(unavailablePayload()), beforeReport.promise, ok(unavailablePayload({ refundNotices: reported })));
        render(<ShareView />);
        await screen.findByRole('heading', { name: UNAVAILABLE });
        await tryAgain();
        await userEvent.click(screen.getByRole('button', { name: 'I Have Not Received It' }));

        expect(await screen.findByText(/reported this refund as not received/i)).toBeInTheDocument();
        expect(postsTo('/submitRefundConfirmation')).toEqual([{ token: 'abc123', noticeId: 'rn1', outcome: 'not_received' }]);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
        expect(resolver).toHaveBeenCalledTimes(3);

        await beforeReport.settle(ok(availablePayload()));
        expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
        expectMoneyWithheld();
        expect(screen.getByText(/reported this refund as not received/i)).toBeInTheDocument();
    });

    it('replaces available money with the response read after a report', async () => {
        const paymentSummary = versionedSummary({ combinedAnnualTotal: 500, combinedMonthlyTotal: 41.67, totalPaid: 110.05, balanceRemaining: 389.95 });
        respond(ok(availablePayload()), ok(availablePayload({ paymentSummary })));
        render(<ShareView />);
        await expectMoneyShown();
        expect(screen.queryByText('$389.95 due for 2026')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'I Have Not Received It' }));
        expect(await screen.findByText('$389.95 due for 2026')).toBeInTheDocument();
    });

    it('removes available money when the read after a report fails, and keeps the report', async () => {
        respond(ok(availablePayload()), failed(500));
        render(<ShareView />);
        await expectMoneyShown();
        await userEvent.click(screen.getByRole('button', { name: 'Confirm Receipt' }));
        expect(await screen.findByRole('heading', { name: LOAD_FAILURE })).toBeInTheDocument();
        expect(screen.getByText('You confirmed you received this refund.')).toBeInTheDocument();
    });

    it('shows an answer that was given in another tab once it rereads', async () => {
        const answered = unavailablePayload({
            refundNotices: [{ ...refundNotices[0], confirmation: 'confirmed_by_member' }],
            disputes: [{ ...disputes[0], userReview: { state: 'approved_by_user' } }]
        });
        respond(ok(unavailablePayload()), ok(answered), ok(unavailablePayload()));
        render(<ShareView />);
        expect(await screen.findByRole('button', { name: 'Confirm Receipt' })).toBeInTheDocument();
        await tryAgain();
        expect(await screen.findByText('You confirmed you received this refund.')).toBeInTheDocument();
        expect(screen.getByText('You approved this resolution.')).toBeInTheDocument();
        ['Confirm Receipt', 'Approve'].forEach(name => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument());

        // The administrator sent the refund and the review back to the member.
        await tryAgain();
        expect(await screen.findByRole('button', { name: 'Confirm Receipt' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(screen.queryByText('You approved this resolution.')).not.toBeInTheDocument();
    });

    it('does not reread after a refund report that failed', async () => {
        respond(ok(unavailablePayload()));
        const route = global.fetch;
        global.fetch = vi.fn((url, init) => url === '/submitRefundConfirmation' ? Promise.resolve(failed(500, { error: 'Try later.' })) : route(url, init));
        render(<ShareView />);
        await userEvent.click(await screen.findByRole('button', { name: 'Confirm Receipt' }));
        expect(await screen.findByText('Try later.')).toBeInTheDocument();
        expect(resolver).toHaveBeenCalledTimes(1);
    });

    describe('a marked cached copy', () => {
        const scopes = ALL_SCOPES.filter(scope => scope !== 'refunds:read');

        it.each(['available', 'unavailable'])('is never rendered (%s): the page reads the source', async financialState => {
            cached(availablePayload({ scopes, financialState }));
            const live = pending();
            respond(live.promise);
            render(<ShareView />);
            await waitFor(() => expect(resolver).toHaveBeenCalledWith({ token: 'abc123' }));
            expect(screen.getByText(/Loading your annual billing summary/)).toBeInTheDocument();
            await live.settle(ok(unavailablePayload()));
            expect(screen.getByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument();
            expect(mockUpdateDoc).not.toHaveBeenCalled();
        });

        it('makes an unmarked live response fail closed', async () => {
            cached(unavailablePayload({ scopes }));
            respond(ok(unmarkedPayload()));
            render(<ShareView />);
            expect(await screen.findByRole('heading', { name: LOAD_FAILURE })).toBeInTheDocument();
            expectMoneyWithheld();
        });
    });

    it.each([
        ['network failure', () => Promise.reject(new TypeError('offline'))],
        ['server error', () => failed(500)],
        ['body that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } })]
    ])('can retry a first read that fails after a marked cached copy: %s', async (_name, response) => {
        cached(unavailablePayload({ scopes: ALL_SCOPES.filter(scope => scope !== 'refunds:read') }));
        respond();
        resolver.mockImplementationOnce(async () => response()).mockImplementationOnce(async () => ok(availablePayload()));
        render(<ShareView />);
        expect(await screen.findByRole('heading', { name: LOAD_FAILURE })).toBeInTheDocument();
        await tryAgain();
        await expectMoneyShown();
    });

    it('reads the source when a marked cached copy is itself malformed', async () => {
        cached({ ...unavailablePayload(), scopes: {}, carriedItems: 'x' });
        respond(ok(availablePayload()));
        render(<ShareView />);
        await expectMoneyShown();
    });

    it('still refuses a revoked link on a first read after a marked cached copy', async () => {
        cached(unavailablePayload({ scopes: ALL_SCOPES.filter(scope => scope !== 'refunds:read') }));
        respond(failed(403, { error: 'This link has been revoked.' }));
        render(<ShareView />);
        expect(await screen.findByText('This link has been revoked.')).toBeInTheDocument();
    });

    it('never goes blank, whichever one field is malformed', async () => {
        const full = state => {
            const payload = availablePayload({ financialState: state });
            payload.paymentMethods = ['venmo', 'zelle', 'apple_cash', 'check', 'paypal', 'other'].map(type => ({ id: type, type, label: type,
                name: 'n', email: 'e@example.com', phone: '1', address: 'a', handle: 'h', url: 'https://example.com', instructions: 'i', enabled: true, preferred: false, hasQrCode: true }));
            payload.serviceCredits = { total: 1, items: [{ billName: 'b', reason: 'r', amount: 1 }] };
            payload.disputes = [{ ...payload.disputes[0], proposedCorrection: 'p', evidence: [{ name: 'f', contentType: 'image/png' }] }];
            return payload;
        };
        const places = (value, path = []) => value && typeof value === 'object'
            ? Object.keys(value).flatMap(key => [[...path, key], ...places(value[key], [...path, key])]) : [];
        // The fixture must have every field that the serializer can emit (#673).
        const fields = payload => new Set(places(payload).map(path => path.filter(key => !/^\d+$/.test(key)).join('.')));
        const covered = fields(full('available'));
        expect([...fields(serialized(vectors.cases.available.at(-1)))].filter(field => !covered.has(field))).toEqual([]);
        const blank = [];
        for (const state of ['available', 'unavailable']) {
            for (const path of places(full(state))) {
                for (const bad of [{ toString: null }, null, 'x', 7]) {
                    const payload = full(state);
                    path.slice(0, -1).reduce((node, key) => node[key], payload)[path.at(-1)] = bad;
                    respond(ok(payload));
                    let page;
                    try {
                        page = render(<ShareView />);
                        await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
                        // Open everything, and fail each logo lookup so that it falls back to initials.
                        page.container.querySelectorAll('button').forEach(button => {
                            if (!/confirm receipt|not received|approve|reject|try again|copy/i.test(button.textContent)) fireEvent.click(button);
                        });
                        [1, 2].forEach(() => page.container.querySelectorAll('img').forEach(img => fireEvent.error(img)));
                    } catch { /* A crash leaves the page blank, which the next line reports. */ }
                    if (!page?.container.querySelector('h1')) blank.push(`${state} ${path.join('.')} = ${JSON.stringify(bad)}`);
                    page?.unmount();
                }
            }
        }
        expect(blank).toEqual([]);
    }, 60000);

    describe('payloads from the serializer (#673)', () => {
        const { available, unavailable } = vectors.cases;
        const show = async payload => {
            respond(ok(payload));
            const page = render(<ShareView />);
            await screen.findByRole('heading', { level: 1, name: /Moreau/ });
            return page;
        };

        // The page does not state every credit yet; #676 gives it the new figures to render.
        it('renders every available vector and the amount still due', async () => {
            for (const vector of available) {
                const payload = serialized(vector);
                const { unmount } = await show(payload);
                const { balanceRemaining } = payload.paymentSummary;
                expect(screen.queryByRole('button', { name: 'Try again' }), vector.name).not.toBeInTheDocument();
                if (balanceRemaining > 0) expect(document.body.textContent, vector.name).toContain('$' + balanceRemaining.toFixed(2) + ' due for 2026');
                else expect(document.body.textContent, vector.name).not.toContain('due for 2026');
                unmount();
            }
        });

        it('renders every section of a full household', async () => {
            await show(serialized(available.at(-1)));
            expect(screen.getByRole('heading', { name: 'Payment Methods' })).toBeInTheDocument();
            expect(screen.getByRole('heading', { name: 'Your Refunds' })).toBeInTheDocument();
            expect(screen.getByText(/2 upcoming charges/)).toBeInTheDocument();
            expect(screen.getByText('$754.56 due for 2026')).toBeInTheDocument();
            expect(document.body.textContent).not.toMatch(/PRIVATE|undefined|NaN|\[object/);
        });

        it('withholds all money for every hold', async () => {
            for (const vector of unavailable) {
                const { unmount } = await show(serialized(vector));
                expect(screen.getByRole('heading', { name: UNAVAILABLE }), vector.name).toBeInTheDocument();
                expectMoneyWithheld({ historicalAmounts: [] });
                unmount();
            }
        });
    });

    describe("today's unmarked traffic", () => {
        it('still renders from a fresh cache, counts once and makes no live read', async () => {
            cached(unmarkedPayload({ scopes: ALL_SCOPES.filter(scope => scope !== 'refunds:read') }));
            respond();
            render(<ShareView />);
            await expectMoneyShown();
            expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
            expect(global.fetch).not.toHaveBeenCalled();
        });

        it('does not reread after a refund report, and still prints a missing amount as $0.00', async () => {
            const { amount: _amount, ...notice } = refundNotices[0];
            respond(ok(unmarkedPayload({ refundNotices: [notice] })));
            render(<ShareView />);
            await userEvent.click(await screen.findByRole('button', { name: 'Confirm Receipt' }));
            expect(await screen.findByText('You confirmed you received this refund.')).toBeInTheDocument();
            expect(screen.getByText('$0.00')).toBeInTheDocument();
            expect(resolver).toHaveBeenCalledTimes(1);
        });
    });
});
