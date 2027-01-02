/**
 * ShareView against the public money protocol (#672, #676): each test injects what
 * /resolveShareToken answers and drives the real component.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { availablePayload, unavailablePayload, unmarkedPayload, disputes, refundNotices } from '../helpers/publicMoneyPayloads.js';
import { buildPublicMoneyPayload } from '@/lib/household-money.js';
import vectors from '../../public-money-vectors.cjs';

vi.mock('@/lib/firebase.js', () => ({ db: {}, storage: {} }));
const mockGetDoc = vi.fn();
vi.mock('firebase/firestore', () => ({
    doc: () => 'doc-ref',
    getDoc: (...args) => mockGetDoc(...args)
}));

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
    // The only document the page still reads itself is a payment method's QR code.
    mockGetDoc.mockResolvedValue({ exists: () => false });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.defineProperty(window, 'location', { writable: true, value: { ...originalLocation, search: '?token=abc123' } });
});
afterEach(() => {
    Object.defineProperty(window, 'location', { writable: true, value: originalLocation });
    vi.restoreAllMocks();
});

describe('ShareView money protocol (#672)', () => {
    it('withholds all money and every money action on a hold, and keeps history and its actions', async () => {
        // The payload still carries every money section.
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
        // Only Try again asks for a fresh projection.
        expect(resolver.mock.calls).toEqual([[{ token: 'abc123' }], [{ token: 'abc123', fresh: true }], [{ token: 'abc123', fresh: true }]]);
        expect(mockGetDoc).not.toHaveBeenCalled();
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
        const paymentSummary = { combinedAnnualTotal: 500, combinedMonthlyTotal: 41.67, usageChargesBilled: 0, totalOwed: 500,
            paymentsReceived: 110.05, refundsAndCarryForwards: 0, totalPaid: 110.05, balanceRemaining: 389.95 };
        respond(ok(availablePayload()), ok(availablePayload({ paymentSummary })));
        render(<ShareView />);
        await expectMoneyShown();
        expect(screen.queryByText('$389.95 due for 2026')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'I Have Not Received It' }));
        expect(await screen.findByText('$389.95 due for 2026')).toBeInTheDocument();
        expect(resolver.mock.calls.at(-1)).toEqual([{ token: 'abc123', fresh: true }]);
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

        const dollars = value => (value < 0 ? '−$' : '$') + Math.abs(value).toFixed(2);
        const row = label => screen.queryByText(label, { selector: 'td' })?.closest('tr').lastElementChild.textContent;
        const card = label => screen.queryByText(label, { selector: '.share-stat-label' })?.parentElement.querySelector('.share-stat-value').textContent;

        // Every figure is read back from the page and compared with the serializer's, to the cent.
        it('states every amount of every available vector', async () => {
            const seen = { billed: 0, sentBack: 0, nothingOwed: 0 };
            for (const vector of available) {
                const payload = serialized(vector);
                const { container, unmount } = await show(payload);
                const ps = payload.paymentSummary;
                const at = vector.name;
                const settled = ps.balanceRemaining <= 0 && ps.totalPaid > 0;
                expect(screen.queryByRole('button', { name: 'Try again' }), at).not.toBeInTheDocument();
                expect(card(settled ? 'Annual total' : 'Annual Total'), at).toBe(dollars(ps.combinedAnnualTotal));
                if (settled) expect(card('Your share'), at).toBe(dollars(ps.combinedMonthlyTotal) + '/mo');
                else {
                    expect(card('Paid to Date'), at).toBe(dollars(ps.totalPaid));
                    expect(card(ps.balanceRemaining > 0 ? 'Balance Due' : 'Balance Remaining'), at).toBe(dollars(ps.balanceRemaining));
                }
                if (ps.balanceRemaining > 0) expect(container.textContent, at).toContain(dollars(ps.balanceRemaining) + ' due for 2026');
                else expect(container.textContent, at).not.toContain('due for 2026');

                // Billed charges lead from the annual bills to the total owed, and are absent at zero.
                const billed = ps.usageChargesBilled !== 0;
                expect(row('Usage charges billed'), at).toBe(billed ? '+' + dollars(ps.usageChargesBilled) : undefined);
                expect(row('Total owed'), at).toBe(billed ? dollars(ps.totalOwed) : undefined);
                expect(card('Total owed'), at).toBe(billed ? dollars(ps.totalOwed) : undefined);
                if (billed) expect(row('Household Total'), at).toBe(dollars(ps.combinedAnnualTotal));
                // Refunds and carried credit come off the payments, and are absent at zero.
                const sentBack = ps.refundsAndCarryForwards !== 0;
                expect(row('Payments received'), at).toBe(sentBack ? dollars(ps.paymentsReceived) : undefined);
                expect(row('Refunds / credit carried forward'), at).toBe(sentBack ? '−' + dollars(ps.refundsAndCarryForwards) : undefined);
                expect(row('Paid to date'), at).toBe(sentBack ? dollars(ps.totalPaid) : undefined);

                // Progress is a share of the total owed, and nothing owed has no percentage.
                const percent = !settled && ps.totalOwed > 0 ? Math.min(100, Math.max(0, Math.round(ps.totalPaid / ps.totalOwed * 100))) + '% paid' : undefined;
                expect(container.querySelector('.share-progress-label')?.textContent, at).toBe(percent);
                expect(container.textContent, at).not.toMatch(/NaN|Infinity|undefined/);
                if (payload.carriedItems || payload.serviceCredits || billed) {
                    // The rows from the bills down to the total add up, as the member would add them.
                    const cents = [...container.querySelectorAll('.share-credit-recon tr')].map(line => line.lastElementChild.textContent)
                        .map(value => Math.round(Number(value.replace('−', '-').replace(/[^\d.-]/g, '')) * 100));
                    const total = cents.length - (billed ? 3 : 1);
                    expect(cents.slice(0, total).reduce((sum, value) => sum + value, 0), at).toBe(cents[total]);
                    if (billed) expect(cents[total] + cents[total + 1], at).toBe(cents[total + 2]);
                }
                seen.billed += billed; seen.sentBack += sentBack; seen.nothingOwed += ps.totalOwed === 0;
                unmount();
            }
            expect(Math.min(...Object.values(seen))).toBeGreaterThan(2);
        });

        it('adds billed charges to the sentence that explains the amount due', async () => {
            const payload = serialized(available.find(vector => vector.name === 'unused carried credit against a $100 charge'));
            const { container } = await show(payload);
            expect(container.querySelector('.share-lead-sub').textContent)
                .toBe('$60.00 of bills less $132.00 carried from previous year plus $72.00 of unused credit plus $100.00 of usage charges billed · nothing paid yet');
            expect(screen.getByText('$28.00 due for 2026')).toBeInTheDocument();
        });

        it('compares what is paid with the total owed, billed charges included', async () => {
            await show(serialized(available.find(vector => vector.name === 'A: billed charge beside a paid bill')));
            expect(screen.getByText('$40.00 due for 2026')).toBeInTheDocument();
            expect(screen.getByText('$100.00 of $140.00 paid')).toBeInTheDocument();
            expect(screen.getByText('71% paid')).toBeInTheDocument();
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
});
