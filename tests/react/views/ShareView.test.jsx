import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/lib/firebase.js', () => ({
    db: {},
    storage: {}
}));

const mockDoc = vi.fn();
const mockGetDoc = vi.fn();
const mockUpdateDoc = vi.fn();
const mockCollection = vi.fn();
const mockAddDoc = vi.fn();
const mockServerTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');
const mockIncrement = vi.fn(n => n);

vi.mock('firebase/firestore', () => ({
    doc: (...args) => mockDoc(...args),
    getDoc: (...args) => mockGetDoc(...args),
    updateDoc: (...args) => mockUpdateDoc(...args),
    collection: (...args) => mockCollection(...args),
    addDoc: (...args) => mockAddDoc(...args),
    serverTimestamp: () => mockServerTimestamp(),
    increment: n => mockIncrement(n)
}));

vi.mock('@/lib/validation.js', () => ({
    hashToken: vi.fn(async (token) => 'hashed_' + token)
}));

vi.mock('@/lib/formatting.js', () => ({
    sanitizeImageSrc: vi.fn(value => value || ''),
    getPaymentMethodIcon: vi.fn(() => '&#x1F4B3;'),
    getPaymentMethodLabel: vi.fn((m) => (m || 'other').charAt(0).toUpperCase() + (m || 'other').slice(1).replace(/_/g, ' ')),
    getInitials: vi.fn((name) => (name || '').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || '?')
}));

// Use real isShareTokenStale so the expired-cache-hit test validates actual logic
vi.mock('@/lib/share.js', async () => {
    const actual = await vi.importActual('@/lib/share.js');
    return actual;
});

import ShareView from '@/app/views/ShareView.jsx';
import { buildPublicShareData } from '@/lib/share.js';
import { getHouseholdFinancials } from '@/lib/calculations.js';
import { buildCarriedItemsForShare as cfBuildCarriedItemsForShare } from '../../../functions/billing.js';
import { carriedMembers, carriedBills, carriedSeeds } from '../helpers/carriedShareFixture.js';
import preCarriedShareCache from '../helpers/preCarriedShareCache.json';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const sampleShareData = {
    memberName: 'Alice Smith',
    year: '2024',
    ownerId: 'owner123',
    billingYearId: 'year2024',
    memberId: 'member456',
    scopes: ['disputes:create', 'disputes:read'],
    summary: {
        memberId: 'member456',
        name: 'Alice Smith',
        bills: [
            { billId: 'b1', name: 'Netflix', monthlyAmount: 15.99, splitCount: 2, monthlyShare: 8.00, annualShare: 96.00 },
            { billId: 'b2', name: 'Spotify', monthlyAmount: 9.99, splitCount: 3, monthlyShare: 3.33, annualShare: 39.96 }
        ]
    },
    paymentSummary: {
        combinedAnnualTotal: 135.96,
        combinedMonthlyTotal: 11.33,
        totalPaid: 50,
        balanceRemaining: 85.96
    },
    paymentMethods: [
        { id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@john' }
    ],
    disputes: [
        {
            id: 'disp1',
            billName: 'Netflix',
            status: 'resolved',
            message: 'Wrong amount',
            createdAt: '2024-06-01',
            resolutionNote: 'Fixed',
            userReview: { state: 'requested' }
        }
    ]
};

const sampleShareDataWithLinkedMembers = {
    ...sampleShareData,
    linkedMembers: [
        {
            memberId: 'member789',
            name: 'Bob Smith',
            monthlyTotal: 5.00,
            annualTotal: 60.00,
            bills: [
                { billId: 'b3', name: 'iCloud', monthlyAmount: 9.99, splitCount: 2, monthlyShare: 5.00, annualShare: 60.00 }
            ]
        }
    ],
    paymentSummary: {
        combinedAnnualTotal: 195.96,
        combinedMonthlyTotal: 16.33,
        totalPaid: 50,
        balanceRemaining: 145.96
    }
};

function setToken(token) {
    Object.defineProperty(window, 'location', {
        writable: true,
        value: { ...window.location, search: token ? '?token=' + token : '' }
    });
}

/** Helper: configure getDoc to return an existing publicShares doc with given data.
 *  Includes validity fields (revoked: false, expiresAt: null) so cache is trusted. */
function mockPublicSharesHit(data = sampleShareData) {
    const freshTimestamp = { toDate: () => new Date() };
    mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ ...data, revoked: false, expiresAt: null, updatedAt: freshTimestamp })
    });
    mockUpdateDoc.mockResolvedValue();
    mockDoc.mockReturnValue('doc-ref');
    if ((data.scopes || []).includes('summary:read') && !data.carriedItems) {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => data });
    }
}

/** Helper: configure getDoc to return publicShares cache hit with expired token.
 *  The cached doc carries expiresAt in the past, so the client-side check fails
 *  and falls through to the CF which returns 403. */
function mockPublicSharesHitButExpired(data = sampleShareData) {
    const freshTimestamp = { toDate: () => new Date() };
    mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ ...data, revoked: false, expiresAt: new Date('2020-01-01'), updatedAt: freshTimestamp })
    });
    mockDoc.mockReturnValue('doc-ref');
}

/** Helper: configure getDoc to return a legacy publicShares doc without validity fields.
 *  Should be treated as untrusted and fall through to CF. */
function mockPublicSharesHitLegacy(data = sampleShareData) {
    const freshTimestamp = { toDate: () => new Date() };
    // No 'revoked' or 'expiresAt' fields — simulates pre-migration doc
    mockGetDoc.mockResolvedValue({
        exists: () => true,
        data: () => ({ ...data, updatedAt: freshTimestamp })
    });
    mockDoc.mockReturnValue('doc-ref');
}

/** Helper: configure getDoc miss + fetch success. */
function mockPublicSharesMissFetchOk(data = sampleShareData) {
    mockGetDoc.mockResolvedValue({ exists: () => false });
    mockDoc.mockReturnValue('doc-ref');
    global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => data
    });
}

/** Helper: configure getDoc miss + fetch error. */
function mockPublicSharesMissFetchError(errorMsg = 'Token expired') {
    mockGetDoc.mockResolvedValue({ exists: () => false });
    mockDoc.mockReturnValue('doc-ref');
    global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({ error: errorMsg })
    });
}

const originalLocation = window.location;

beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    // Reset window.open spy
    vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(() => {
    Object.defineProperty(window, 'location', {
        writable: true,
        value: originalLocation
    });
    vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ShareView', () => {

    // -----------------------------------------------------------------------
    // 1. Missing token
    // -----------------------------------------------------------------------
    describe('when no token is in the URL', () => {
        it('shows "No share token provided" error', async () => {
            setToken(null);
            render(<ShareView />);
            await waitFor(() => {
                expect(screen.getByText('Unable to Load Summary')).toBeInTheDocument();
                expect(screen.getByText(/No share token provided/)).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 2. publicShares cache hit
    // -----------------------------------------------------------------------
    describe('when publicShares doc exists (cache hit)', () => {
        it('renders member name heading and bumps access count', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });

            // Verify updateDoc was called for access count bump
            expect(mockUpdateDoc).toHaveBeenCalled();
            expect(mockIncrement).toHaveBeenCalledWith(1);
        });

        it('renders year in subtitle', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/billing summary for 2024/)).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 3. publicShares miss, resolveShareToken success
    // -----------------------------------------------------------------------
    describe('when publicShares misses and resolveShareToken succeeds', () => {
        it('renders data from Cloud Function response', async () => {
            setToken('xyz789');
            mockPublicSharesMissFetchOk();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });

            // Confirm fetch was called with correct payload
            expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: 'xyz789' })
            }));
        });
    });

    // -----------------------------------------------------------------------
    // 4. publicShares miss, resolveShareToken failure
    // -----------------------------------------------------------------------
    describe('when publicShares misses and resolveShareToken fails', () => {
        it('shows server error message from response', async () => {
            setToken('bad_token');
            mockPublicSharesMissFetchError('Token expired');

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Unable to Load Summary')).toBeInTheDocument();
                expect(screen.getByText('Token expired')).toBeInTheDocument();
            });
        });

        it('shows generic error if response has no error field', async () => {
            setToken('bad_token');
            mockGetDoc.mockResolvedValue({ exists: () => false });
            mockDoc.mockReturnValue('doc-ref');
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                json: async () => ({})
            });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/invalid or has been removed/)).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 4b. publicShares read denied by the rules (#492)
    // -----------------------------------------------------------------------
    describe('when the rules deny the publicShares read', () => {
        beforeEach(() => {
            mockDoc.mockReturnValue('doc-ref');
            mockGetDoc.mockRejectedValue(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
        });

        it('resolves a valid link through the Cloud Function', async () => {
            setToken('valid_token');
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => sampleShareData });

            render(<ShareView />);

            expect(await screen.findByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({ token: 'valid_token' })
            }));
            expect(mockUpdateDoc).not.toHaveBeenCalled();
        });

        it('shows the revoked message and still offers a new link', async () => {
            setToken('revoked_token');
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                json: async () => ({ error: 'This link has been revoked by the account owner.', canRequestLink: true })
            });

            render(<ShareView />);

            expect(await screen.findByText('This link has been revoked by the account owner.')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Request New Link' })).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // 5. Network / unexpected error
    // -----------------------------------------------------------------------
    describe('when getDoc throws an error', () => {
        it('shows "Could not connect" message', async () => {
            setToken('net_err');
            mockDoc.mockReturnValue('doc-ref');
            mockGetDoc.mockRejectedValue(new Error('Network failure'));

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Could not connect/)).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 6. BillsSection renders bills table
    // -----------------------------------------------------------------------
    describe('HouseholdBillsSection', () => {
        it('renders bill names, amounts, and totals for single member', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Alice Smith")).toBeInTheDocument();
            });

            // Netflix appears in both bills table and disputes section
            expect(screen.getAllByText('Netflix').length).toBeGreaterThanOrEqual(1);
            expect(screen.getByText('Spotify')).toBeInTheDocument();
            // Monthly amounts
            expect(screen.getByText('$15.99')).toBeInTheDocument();
            expect(screen.getByText('$9.99')).toBeInTheDocument();
            // Annual shares
            expect(screen.getByText('$96.00')).toBeInTheDocument();
            expect(screen.getByText('$39.96')).toBeInTheDocument();
            // Split counts
            expect(screen.getByText('2 members')).toBeInTheDocument();
            expect(screen.getByText('3 members')).toBeInTheDocument();
            // TOTAL row
            expect(screen.getByText('TOTAL')).toBeInTheDocument();
        });

        it('renders member name heading for single member', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Alice Smith")).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 6b. Split math, column emphasis, and trust note (#351–#353)
    // -----------------------------------------------------------------------
    describe('split math, column emphasis, and trust note', () => {
        it('renders the per-bill split as inline arithmetic (#351)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });

            expect(screen.getByText(/\$15\.99\/mo ÷ 2 members = \$8\.00\/mo · ×12 = \$96\.00\/yr/)).toBeInTheDocument();
            expect(screen.getByText(/\$9\.99\/mo ÷ 3 members = \$3\.33\/mo · ×12 = \$39\.96\/yr/)).toBeInTheDocument();
        });

        it('uses the singular "member" for a single-member split (#351)', async () => {
            setToken('abc123');
            mockPublicSharesHit({
                ...sampleShareData,
                summary: {
                    ...sampleShareData.summary,
                    bills: [{ billId: 'b1', name: 'Internet', monthlyAmount: 25, splitCount: 1, monthlyShare: 25, annualShare: 300 }]
                }
            });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/÷ 1 member =/)).toBeInTheDocument();
            });
            expect(screen.queryByText(/÷ 1 members =/)).not.toBeInTheDocument();
        });

        it('emphasizes Share/Annual and de-emphasizes Monthly/Split columns (#351)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });

            expect(screen.getByRole('columnheader', { name: 'Monthly' })).toHaveClass('share-cell-muted');
            expect(screen.getByRole('columnheader', { name: 'Split' })).toHaveClass('share-cell-muted');
            expect(screen.getByRole('columnheader', { name: 'Share' })).toHaveClass('share-cell-emphasis');
            expect(screen.getByRole('columnheader', { name: 'Annual' })).toHaveClass('share-cell-emphasis');

            // The totals row must keep the same emphasis as the headers: both the
            // Share total (total/12) and the Annual total are emphasized, not muted (#351).
            const totalCells = document.querySelector('.share-total-row').querySelectorAll('.share-cell-number');
            expect(totalCells[0]).toHaveClass('share-cell-emphasis');
            expect(totalCells[0]).not.toHaveClass('share-cell-muted');
            expect(totalCells[1]).toHaveClass('share-cell-emphasis');
        });

        it('gives the "Question This" control an explicit button type (#352)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' }).length).toBeGreaterThan(0);
            });
            screen.getAllByRole('button', { name: 'Question This' }).forEach(btn => {
                expect(btn).toHaveAttribute('type', 'button');
            });
        });

        it('renders the elevated trust note with a lock icon (#353)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            const { container } = render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/never processes or holds your money/)).toBeInTheDocument();
            });

            const note = container.querySelector('.share-trust-note--secure');
            expect(note).toBeTruthy();
            expect(note.querySelector('svg.share-trust-lock')).toBeTruthy();
        });

        it('includes the "Question This" rationale only when disputes are enabled (#353)', async () => {
            setToken('abc123');
            mockPublicSharesHit(); // sampleShareData scopes include disputes:create

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/never processes or holds your money/)).toBeInTheDocument();
            });
            expect(screen.getByText(/why "Question this charge" exists/)).toBeInTheDocument();
        });

        it('omits the "Question This" rationale when the link cannot dispute (#353)', async () => {
            setToken('abc123');
            mockPublicSharesHit({ ...sampleShareData, scopes: ['summary:read', 'paymentMethods:read'] });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/never processes or holds your money/)).toBeInTheDocument();
            });
            expect(screen.queryByText(/why "Question this charge" exists/)).not.toBeInTheDocument();
            expect(screen.queryAllByRole('button', { name: 'Question This' })).toHaveLength(0);
        });
    });

    // -----------------------------------------------------------------------
    // 7. Question This button
    // -----------------------------------------------------------------------
    describe('Question This button', () => {
        it('shows when canDispute is true (scopes include disputes:create)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' })).toHaveLength(2);
            });
        });

        it('does not show when scopes lack disputes:create', async () => {
            setToken('abc123');
            const noDisputeData = { ...sampleShareData, scopes: ['disputes:read'] };
            mockPublicSharesHit(noDisputeData);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Alice Smith")).toBeInTheDocument();
            });

            expect(screen.queryAllByRole('button', { name: 'Question This' })).toHaveLength(0);
        });
    });

    // -----------------------------------------------------------------------
    // 8. DisputeFormOverlay validates empty message
    // -----------------------------------------------------------------------
    describe('DisputeFormOverlay', () => {
        it('shows error styling when Submit is clicked with empty message', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' }).length).toBeGreaterThan(0);
            });

            // Open dispute form for first bill
            const reviewBtns = screen.getAllByRole('button', { name: 'Question This' });
            await user.click(reviewBtns[0]);

            // Overlay should appear with "Question This Charge" title
            await waitFor(() => {
                expect(screen.getByText('Question This Charge', { selector: '.dialog-title' })).toBeInTheDocument();
            });

            // Click Submit without typing anything
            const submitBtn = screen.getByRole('button', { name: 'Submit' });
            await user.click(submitBtn);

            // The textarea should get the input-error class
            const textarea = screen.getByPlaceholderText('Describe the issue...');
            expect(textarea.className).toContain('input-error');

            // addDoc should NOT have been called
            expect(mockAddDoc).not.toHaveBeenCalled();
        });

        it('clears error styling when user starts typing', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' }).length).toBeGreaterThan(0);
            });

            await user.click(screen.getAllByRole('button', { name: 'Question This' })[0]);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument();
            });

            // Trigger error
            await user.click(screen.getByRole('button', { name: 'Submit' }));
            const textarea = screen.getByPlaceholderText('Describe the issue...');
            expect(textarea.className).toContain('input-error');

            // Start typing to clear error
            await user.type(textarea, 'x');
            expect(textarea.className).not.toContain('input-error');
        });
    });

    // -----------------------------------------------------------------------
    // 9. DisputeFormOverlay submits successfully
    // -----------------------------------------------------------------------
    describe('DisputeFormOverlay submission', () => {
        it('POSTs to /submitDispute with correct fields and shows success message', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            mockPublicSharesHit();
            global.fetch = vi.fn()
                .mockResolvedValueOnce({ ok: true, json: async () => sampleShareData }) // resolveShareToken fallback (not used when publicShares hit)
                .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'new-dispute' }) }); // submitDispute

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' }).length).toBeGreaterThan(0);
            });

            await user.click(screen.getAllByRole('button', { name: 'Question This' })[0]);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument();
            });

            // Fill in the form
            const textarea = screen.getByPlaceholderText('Describe the issue...');
            await user.type(textarea, 'The amount is incorrect');

            const correctionInput = screen.getByPlaceholderText(/Should be/);
            await user.type(correctionInput, '$10/mo instead');

            // Set up fetch mock for the submitDispute call
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'new-dispute' }) });

            await user.click(screen.getByRole('button', { name: 'Submit' }));

            await waitFor(() => {
                expect(global.fetch).toHaveBeenCalledWith('/submitDispute', expect.objectContaining({
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' }
                }));
                const body = JSON.parse(global.fetch.mock.calls[0][1].body);
                expect(body.token).toBe('abc123');
                expect(body.billId).toBe('b1');
                expect(body.billName).toBe('Netflix');
                expect(body.message).toBe('The amount is incorrect');
                expect(body.proposedCorrection).toBe('$10/mo instead');
            });

            // Should show success message
            await waitFor(() => {
                expect(screen.getByText('Question Submitted')).toBeInTheDocument();
                expect(screen.getByText(/account owner will be notified/)).toBeInTheDocument();
            });
        });

        it('closes overlay when Cancel is clicked', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getAllByRole('button', { name: 'Question This' }).length).toBeGreaterThan(0);
            });

            await user.click(screen.getAllByRole('button', { name: 'Question This' })[0]);

            await waitFor(() => {
                expect(screen.getByText('Question This Charge', { selector: '.dialog-title' })).toBeInTheDocument();
            });

            await user.click(screen.getByRole('button', { name: 'Cancel' }));

            await waitFor(() => {
                expect(screen.queryByText('Question This Charge', { selector: '.dialog-title' })).not.toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 10. PaymentSummarySection
    // -----------------------------------------------------------------------
    describe('PaymentSummarySection', () => {
        it('shows owed stat cards and progress (annual / paid / balance due)', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            const stats = await screen.findByRole('region', { name: 'Payment summary' });
            expect(within(stats).getByText('Annual Total')).toBeInTheDocument();
            expect(within(stats).getByText('$135.96')).toBeInTheDocument();
            expect(within(stats).getByText('Paid to Date')).toBeInTheDocument();
            expect(within(stats).getByText('$50.00')).toBeInTheDocument();
            expect(within(stats).getByText('Balance Due')).toBeInTheDocument();
            expect(within(stats).getByText('$85.96')).toBeInTheDocument();
            // Math.round(50/135.96 * 100) = 37
            expect(within(stats).getByText('37% paid')).toBeInTheDocument();
            // The standalone "Monthly" card is dropped in the owed redesign (it's in the bills table).
            expect(within(stats).queryByText('Monthly')).not.toBeInTheDocument();
        });

        it('leads with the owed callout (amount due) when balanceRemaining > 0', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('$85.96 due for 2024')).toBeInTheDocument();
            });
            expect(screen.getByText('$50.00 of $135.96 paid')).toBeInTheDocument();
        });

        it('leads with the settled callout when balanceRemaining <= 0 and totalPaid > 0', async () => {
            setToken('abc123');
            const settledData = {
                ...sampleShareData,
                paymentSummary: { combinedAnnualTotal: 100, combinedMonthlyTotal: 8.33, totalPaid: 100, balanceRemaining: 0 }
            };
            mockPublicSharesHit(settledData);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/all settled for 2024/)).toBeInTheDocument();
            });
            expect(screen.getByText(/\$100\.00 paid in full/)).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // 10b. State-driven settled / owed layout (#354/#355) — mockup redesign
    // -----------------------------------------------------------------------
    describe('state-driven settled / owed layout', () => {
        const settledData = {
            ...sampleShareData,
            paymentSummary: { combinedAnnualTotal: 100, combinedMonthlyTotal: 8.33, totalPaid: 100, balanceRemaining: 0 },
            paymentMethods: [{ id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@john', preferred: true }]
        };
        const owedPreferred = {
            ...sampleShareData, // balanceRemaining 85.96 (owed)
            paymentMethods: [{ id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@john', preferred: true }]
        };

        it('settled: lead callout above bill cards, two stat cards, no progress (#354)', async () => {
            setToken('abc123');
            mockPublicSharesHit(settledData);

            render(<ShareView />);

            await waitFor(() => expect(screen.getByText(/all settled for 2024/)).toBeInTheDocument());

            // Bills render as cards: each has a "Paid" pill and a "Question this charge" control;
            // the table (column headers) is absent.
            expect(screen.getAllByText('Paid')).toHaveLength(2);
            expect(screen.getAllByRole('button', { name: 'Question this charge' }).length).toBeGreaterThan(0);
            expect(screen.queryByRole('columnheader', { name: 'Monthly' })).not.toBeInTheDocument();

            // Stat cards collapse to share + annual; no progress / paid / balance.
            const stats = screen.getByRole('region', { name: 'Payment summary' });
            expect(within(stats).getByText('Your share')).toBeInTheDocument();
            expect(within(stats).getByText('Annual total')).toBeInTheDocument();
            expect(within(stats).queryByText('Paid to Date')).not.toBeInTheDocument();
            expect(within(stats).queryByText(/% paid/)).not.toBeInTheDocument();

            // The lead callout sits before the bills in DOM order.
            const lead = screen.getByText(/all settled for 2024/);
            const firstPaidPill = screen.getAllByText('Paid')[0];
            expect(lead.compareDocumentPosition(firstPaidPill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        });

        it('owed: renders the full bills table (not cards) (#354)', async () => {
            setToken('abc123');
            mockPublicSharesHit(); // owed

            render(<ShareView />);

            await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
            // Table columns present; the card-only "Question this charge" control is absent.
            expect(screen.getByRole('columnheader', { name: 'Monthly' })).toBeInTheDocument();
            expect(screen.getByText('TOTAL')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Question this charge' })).not.toBeInTheDocument();
        });

        it('renders payment methods in full in both states — no collapse (#354)', async () => {
            setToken('abc123');
            mockPublicSharesHit(settledData); // settled

            render(<ShareView />);

            await screen.findByText('Payment Methods');
            // Method detail is visible immediately; no "Show payment methods" affordance.
            expect(screen.getByText('@john')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Show payment methods' })).not.toBeInTheDocument();
        });

        it('does not echo an amount on the preferred method when settled (#355)', async () => {
            setToken('abc123');
            mockPublicSharesHit(settledData);

            render(<ShareView />);

            await screen.findByText('Payment Methods');
            expect(screen.queryByText(/Send \$/)).not.toBeInTheDocument();
        });

        it('echoes the balance on the preferred method when owed (#355)', async () => {
            setToken('abc123');
            mockPublicSharesHit(owedPreferred);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Send \$85\.96 via Venmo/)).toBeInTheDocument();
            });
        });

        it('surfaces the amount due in the owed lead callout (#355)', async () => {
            setToken('abc123');
            mockPublicSharesHit(); // sampleShareData: owed 85.96, year 2024

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('$85.96 due for 2024')).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 10c. Payment history (#357)
    // -----------------------------------------------------------------------
    describe('payment history', () => {
        const withHistory = {
            ...sampleShareData,
            paymentHistory: {
                payments: [
                    { id: 'pay1', date: '2026-03-05T12:00:00.000Z', amount: 50, method: 'venmo' },
                    { id: 'pay2', date: '2026-01-10T12:00:00.000Z', amount: 100, method: 'zelle' },
                ],
                count: 2
            }
        };

        it('renders a "Show payment history" entry point and expands the list on demand (#357)', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            mockPublicSharesHit(withHistory);

            render(<ShareView />);

            const heading = await screen.findByText('Payment History');
            const section = heading.closest('.share-section');

            // Collapsed: entry point present, rows not yet rendered.
            const btn = within(section).getByRole('button', { name: 'Show payment history (2)' });
            expect(within(section).queryByText('$100.00')).not.toBeInTheDocument();

            await user.click(btn);

            // Expanded: member-safe rows (amount + method label) rendered.
            expect(within(section).getByText('$50.00')).toBeInTheDocument();
            expect(within(section).getByText('$100.00')).toBeInTheDocument();
            expect(within(section).getByText('Venmo')).toBeInTheDocument();
            expect(within(section).getByText('Zelle')).toBeInTheDocument();
        });

        it('omits the section when paymentHistory is absent (older links predate payments:read) (#357)', async () => {
            setToken('abc123');
            mockPublicSharesHit(); // sampleShareData has no paymentHistory

            render(<ShareView />);

            await screen.findByText('Payment Methods');
            expect(screen.queryByText('Payment History')).not.toBeInTheDocument();
        });

        it('omits the section when paymentHistory is empty (#357)', async () => {
            setToken('abc123');
            mockPublicSharesHit({ ...sampleShareData, paymentHistory: { payments: [], count: 0 } });

            render(<ShareView />);

            await screen.findByText('Payment Methods');
            expect(screen.queryByText('Payment History')).not.toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // 11. Evidence viewing
    // -----------------------------------------------------------------------
    describe('Evidence viewing', () => {
        it('opens window.open directly when evidence has downloadUrl', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            const dataWithEvidence = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp1',
                    billName: 'Netflix',
                    status: 'open',
                    message: 'Wrong amount',
                    createdAt: '2024-06-01',
                    evidence: [
                        { name: 'receipt.png', contentType: 'image/png', downloadUrl: 'https://example.com/receipt.png' }
                    ]
                }]
            };
            mockPublicSharesHit(dataWithEvidence);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('receipt.png')).toBeInTheDocument();
            });

            await user.click(screen.getByText('receipt.png'));

            expect(window.open).toHaveBeenCalledWith(
                'https://example.com/receipt.png',
                '_blank',
                'noopener,noreferrer'
            );
        });

        it('fetches via /getEvidenceUrl when no downloadUrl', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            const dataWithEvidence = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp2',
                    billName: 'Spotify',
                    status: 'open',
                    message: 'Check this',
                    createdAt: '2024-07-01',
                    evidence: [
                        { name: 'screenshot.pdf', contentType: 'application/pdf' }
                    ]
                }]
            };
            mockPublicSharesHit(dataWithEvidence);

            // Override fetch for evidence URL call (getDoc resolves first via publicShares hit)
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ url: 'https://storage.example.com/signed-url' })
            });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('screenshot.pdf')).toBeInTheDocument();
            });

            await user.click(screen.getByText('screenshot.pdf'));

            await waitFor(() => {
                expect(global.fetch).toHaveBeenCalledWith('/getEvidenceUrl', expect.objectContaining({
                    method: 'POST',
                    body: JSON.stringify({ token: 'abc123', disputeId: 'disp2', evidenceIndex: 0 })
                }));
            });

            await waitFor(() => {
                expect(window.open).toHaveBeenCalledWith(
                    'https://storage.example.com/signed-url',
                    '_blank',
                    'noopener,noreferrer'
                );
            });
        });

        it('shows loading text while fetching evidence URL', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            const dataWithEvidence = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp3',
                    billName: 'Netflix',
                    status: 'open',
                    message: 'Check',
                    createdAt: '2024-08-01',
                    evidence: [
                        { name: 'doc.pdf', contentType: 'application/pdf' }
                    ]
                }]
            };
            mockPublicSharesHit(dataWithEvidence);

            let resolveFetch;
            global.fetch = vi.fn().mockImplementation(() => new Promise(resolve => {
                resolveFetch = resolve;
            }));

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('doc.pdf')).toBeInTheDocument();
            });

            await user.click(screen.getByText('doc.pdf'));

            // While loading, button should show "Loading..."
            await waitFor(() => {
                expect(screen.getByText('Loading...')).toBeInTheDocument();
            });

            // Resolve the fetch
            resolveFetch({
                ok: true,
                json: async () => ({ url: 'https://example.com/file' })
            });

            await waitFor(() => {
                expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
                expect(screen.getByText('doc.pdf')).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // 12. Dispute approval / rejection on share page
    // -----------------------------------------------------------------------
    describe('Dispute approval and rejection', () => {
        function makeShareDataWithRequestedReview() {
            return {
                ...sampleShareData,
                disputes: [{
                    id: 'disp-action',
                    billName: 'Utilities',
                    status: 'resolved',
                    message: 'Overcharged',
                    createdAt: '2024-06-15',
                    resolutionNote: 'Adjusted',
                    userReview: { state: 'requested' }
                }]
            };
        }

        it('shows Approve/Reject buttons when userReview.state is requested', async () => {
            setToken('abc123');
            mockPublicSharesHit(makeShareDataWithRequestedReview());

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Utilities')).toBeInTheDocument();
            });

            expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
        });

        it('clicking Approve POSTs to /submitDisputeDecision and shows approved message', async () => {
            setToken('abc123');
            const data = makeShareDataWithRequestedReview();
            mockPublicSharesHit(data);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
            });

            // Set up fetch mock for the submitDisputeDecision call
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: 'Decision recorded successfully.' }) });

            fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

            await waitFor(() => {
                expect(screen.getByText('You approved this resolution.')).toBeInTheDocument();
            });
            expect(global.fetch).toHaveBeenCalledWith('/submitDisputeDecision', expect.objectContaining({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            }));
            const body = JSON.parse(global.fetch.mock.calls[0][1].body);
            expect(body.token).toBe('abc123');
            expect(body.decision).toBe('approve');
            expect(body.disputeId).toBe('disp-action');
        });

        it('does not show buttons when userReview.state is approved_by_user', async () => {
            setToken('abc123');
            const data = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp-approved',
                    billName: 'Electric',
                    status: 'resolved',
                    message: 'Was fixed',
                    createdAt: '2024-06-10',
                    userReview: { state: 'approved_by_user' }
                }]
            };
            mockPublicSharesHit(data);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('You approved this resolution.')).toBeInTheDocument();
            });
            expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
        });

        it('shows "You rejected" text when dispute userReview state is rejected_by_user', async () => {
            setToken('abc123');
            const data = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp-rejected',
                    billName: 'Water',
                    status: 'open',
                    message: 'Disagreed',
                    createdAt: '2024-06-10',
                    userReview: { state: 'rejected_by_user' }
                }]
            };
            mockPublicSharesHit(data);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('You rejected this resolution.')).toBeInTheDocument();
            });
            expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // Payment Methods Section
    // -----------------------------------------------------------------------
    describe('PaymentMethodsSection', () => {
        it('renders payment method label and handle', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Payment Methods')).toBeInTheDocument();
            });

            expect(screen.getByText('Venmo')).toBeInTheDocument();
            expect(screen.getByText('@john')).toBeInTheDocument();
        });

        it('renders Copy button for handle', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('@john')).toBeInTheDocument();
            });

            expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // DisputesSection
    // -----------------------------------------------------------------------
    describe('DisputesSection', () => {
        it('renders dispute details', async () => {
            setToken('abc123');
            // Use a dispute with a unique bill name to avoid duplication with bills table
            const dataWithUniqueDispute = {
                ...sampleShareData,
                disputes: [{
                    id: 'disp1',
                    billName: 'Cable TV',
                    status: 'resolved',
                    message: 'Wrong amount',
                    createdAt: '2024-06-01',
                    resolutionNote: 'Fixed',
                    userReview: { state: 'approved_by_user' }
                }]
            };
            mockPublicSharesHit(dataWithUniqueDispute);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Your Review Requests')).toBeInTheDocument();
            });

            // Dispute card content
            expect(screen.getByText('Cable TV')).toBeInTheDocument();
            expect(screen.getByText('Resolved')).toBeInTheDocument();
            expect(screen.getByText('Wrong amount')).toBeInTheDocument();
            expect(screen.getByText('Resolution: Fixed')).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // RefundNoticesSection (#319)
    // -----------------------------------------------------------------------
    describe('RefundNoticesSection', () => {
        const refundData = {
            ...sampleShareData,
            scopes: ['summary:read', 'refunds:read'],
            disputes: [],
            refundNotices: [
                { id: 'rn1', memberId: 'member456', amount: 68.98, method: 'venmo', reason: 'Returned Q1 overpayment', confirmation: null, createdAt: '2024-06-01' }
            ]
        };

        it('renders the refund notice with reason and amount when refunds:read is granted', async () => {
            setToken('abc123');
            // A refunds:read link must resolve LIVE via the Cloud Function even on a
            // cache hit (#319 P1b): notices are dynamic and not stored in publicShares.
            mockPublicSharesHit(refundData);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => refundData });
            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Your Refunds')).toBeInTheDocument();
            });
            expect(screen.getByText('$68.98')).toBeInTheDocument();
            expect(screen.getByText(/Returned Q1 overpayment/)).toBeInTheDocument();
            // Pending notice shows the two response actions.
            expect(screen.getByRole('button', { name: /confirm receipt/i })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: /not received/i })).toBeInTheDocument();
            // The cache hit was bypassed for a live resolve (P1b regression guard).
            expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({ method: 'POST' }));
        });

        it('does not render the refunds section when there are no notices', async () => {
            setToken('abc123');
            mockPublicSharesHit({ ...sampleShareData, refundNotices: [] });
            render(<ShareView />);
            await waitFor(() => expect(screen.getByText('Payment Methods')).toBeInTheDocument());
            expect(screen.queryByText('Your Refunds')).not.toBeInTheDocument();
        });

        it('Confirm Receipt POSTs to /submitRefundConfirmation and shows confirmation', async () => {
            setToken('abc123');
            mockPublicSharesHit(refundData);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => refundData });
            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: /confirm receipt/i })).toBeInTheDocument();
            });

            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: 'Response recorded successfully.' }) });
            fireEvent.click(screen.getByRole('button', { name: /confirm receipt/i }));

            await waitFor(() => {
                expect(screen.getByText(/you confirmed/i)).toBeInTheDocument();
            });
            expect(global.fetch).toHaveBeenCalledWith('/submitRefundConfirmation', expect.objectContaining({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            }));
            const body = JSON.parse(global.fetch.mock.calls[0][1].body);
            expect(body.token).toBe('abc123');
            expect(body.noticeId).toBe('rn1');
            expect(body.outcome).toBe('confirm');
        });

        it('Report Not Received POSTs outcome not_received', async () => {
            setToken('abc123');
            mockPublicSharesHit(refundData);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => refundData });
            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: /not received/i })).toBeInTheDocument();
            });

            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: 'Response recorded successfully.' }) });
            fireEvent.click(screen.getByRole('button', { name: /not received/i }));

            await waitFor(() => {
                expect(screen.getByText(/reported this refund as not received/i)).toBeInTheDocument();
            });
            const body = JSON.parse(global.fetch.mock.calls[0][1].body);
            expect(body.outcome).toBe('not_received');
        });

        it('shows the confirmed state without action buttons when already confirmed', async () => {
            setToken('abc123');
            const confirmed = {
                ...refundData,
                refundNotices: [{ id: 'rn2', memberId: 'member456', amount: 10, method: 'zelle', reason: 'x', confirmation: 'confirmed_by_member', createdAt: '2024-06-02' }]
            };
            mockPublicSharesHit(confirmed);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => confirmed });
            render(<ShareView />);

            await waitFor(() => expect(screen.getByText(/you confirmed/i)).toBeInTheDocument());
            expect(screen.queryByRole('button', { name: /confirm receipt/i })).not.toBeInTheDocument();
        });

        it('shows an error message and keeps the buttons when the confirmation POST fails', async () => {
            setToken('abc123');
            mockPublicSharesHit(refundData);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => refundData });
            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByRole('button', { name: /confirm receipt/i })).toBeInTheDocument();
            });

            global.fetch = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'Refund notice not found.' }) });
            fireEvent.click(screen.getByRole('button', { name: /confirm receipt/i }));

            await waitFor(() => expect(screen.getByText(/refund notice not found/i)).toBeInTheDocument());
            // The member can retry — the action buttons remain.
            expect(screen.getByRole('button', { name: /confirm receipt/i })).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // Loading state
    // -----------------------------------------------------------------------
    describe('Loading state', () => {
        it('shows loading message initially', () => {
            setToken('abc123');
            // Don't resolve getDoc so we stay in loading
            mockDoc.mockReturnValue('doc-ref');
            mockGetDoc.mockReturnValue(new Promise(() => {}));

            render(<ShareView />);

            expect(screen.getByText(/Loading your annual billing summary/)).toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // Sections conditional rendering
    // -----------------------------------------------------------------------
    describe('conditional section rendering', () => {
        it('does not render PaymentMethods section when empty', async () => {
            setToken('abc123');
            const noPaymentMethods = { ...sampleShareData, paymentMethods: [] };
            mockPublicSharesHit(noPaymentMethods);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });

            expect(screen.queryByText('Payment Methods')).not.toBeInTheDocument();
        });

        it('does not render Disputes section when empty', async () => {
            setToken('abc123');
            const noDisputes = { ...sampleShareData, disputes: [] };
            mockPublicSharesHit(noDisputes);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });

            expect(screen.queryByText('Your Review Requests')).not.toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // Trust banner
    // -----------------------------------------------------------------------
    describe('trust note', () => {
        it('renders payment disclaimer in Payment Methods section', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Payments go directly to the organizer/)).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // Household hierarchy
    // -----------------------------------------------------------------------
    describe('household hierarchy', () => {
        it('derives last name for page title', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });
        });

        it('uses full name when single-word name', async () => {
            setToken('abc123');
            const singleNameData = { ...sampleShareData, memberName: 'Cher' };
            mockPublicSharesHit(singleNameData);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Cher Household's Annual Billing Summary")).toBeInTheDocument();
            });
        });

        it('shows single member expanded with no household total', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });

            // Bills should be visible (expanded by default for single member)
            // Netflix appears in both bills table and disputes section
            expect(screen.getAllByText('Netflix').length).toBeGreaterThanOrEqual(1);
            expect(screen.getByText('Spotify')).toBeInTheDocument();

            // No household total line for single member
            expect(screen.queryByText(/Household Total/)).not.toBeInTheDocument();
        });

        it('shows household total and collapsible members for multi-member', async () => {
            setToken('abc123');
            mockPublicSharesHit(sampleShareDataWithLinkedMembers);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Household Total/)).toBeInTheDocument();
            });

            // Household total shows combined amounts
            expect(screen.getByText(/\$16\.33\/mo/)).toBeInTheDocument();
            expect(screen.getByText(/\$195\.96\/yr/)).toBeInTheDocument();

            // Both members appear as toggle buttons
            expect(screen.getByText(/Alice Smith/)).toBeInTheDocument();
            expect(screen.getByText(/Bob Smith/)).toBeInTheDocument();
        });

        it('multi-member bills are collapsed by default', async () => {
            setToken('abc123');
            const noDisputesData = { ...sampleShareDataWithLinkedMembers, disputes: [] };
            mockPublicSharesHit(noDisputesData);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Household Total/)).toBeInTheDocument();
            });

            // Individual bill names should NOT be visible (collapsed)
            // (disputes removed to avoid Netflix appearing in disputes section)
            expect(screen.queryByText('Netflix')).not.toBeInTheDocument();
            expect(screen.queryByText('iCloud')).not.toBeInTheDocument();
        });

        it('expands member on click to show bills', async () => {
            const user = userEvent.setup();
            setToken('abc123');
            const noDisputesData = { ...sampleShareDataWithLinkedMembers, disputes: [] };
            mockPublicSharesHit(noDisputesData);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Alice Smith/)).toBeInTheDocument();
            });

            // Click to expand Alice's section
            await user.click(screen.getByText(/Alice Smith/));

            // Now Netflix and Spotify should appear
            await waitFor(() => {
                expect(screen.getByText('Netflix')).toBeInTheDocument();
                expect(screen.getByText('Spotify')).toBeInTheDocument();
            });
        });
    });

    // -----------------------------------------------------------------------
    // Preferred payment method
    // -----------------------------------------------------------------------
    describe('preferred payment method', () => {
        it('renders preferred card first with badge and class', async () => {
            setToken('abc123');
            const dataWithPreferred = {
                ...sampleShareData,
                paymentMethods: [
                    { id: 'pm1', type: 'venmo', label: 'Venmo', handle: '@john' },
                    { id: 'pm2', type: 'zelle', label: 'Zelle', email: 'pay@example.com', preferred: true }
                ]
            };
            mockPublicSharesHit(dataWithPreferred);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Preferred/)).toBeInTheDocument();
            });

            // Zelle (preferred) should render with the preferred badge
            expect(screen.getByText('Zelle')).toBeInTheDocument();
            expect(screen.getByText('Venmo')).toBeInTheDocument();
        });

        it('does not render preferred badge when no method is preferred', async () => {
            setToken('abc123');
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Venmo')).toBeInTheDocument();
            });

            expect(screen.queryByText(/Preferred/)).not.toBeInTheDocument();
        });
    });

    // -----------------------------------------------------------------------
    // Expired cache hit — falls through to CF for proper 403
    // -----------------------------------------------------------------------
    describe('when publicShares cache hit but token is expired', () => {
        it('falls through to Cloud Function and shows error with Request New Link button', async () => {
            setToken('expired-token');
            mockPublicSharesHitButExpired();
            // CF returns 403 with canRequestLink
            global.fetch = vi.fn().mockResolvedValue({
                ok: false,
                json: async () => ({ error: 'This link has expired.', canRequestLink: true })
            });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('This link has expired.')).toBeInTheDocument();
            });
            expect(screen.getByText('Request New Link')).toBeInTheDocument();
        });

        it('shows confirmation after clicking Request New Link', async () => {
            setToken('expired-token');
            mockPublicSharesHitButExpired();
            global.fetch = vi.fn()
                .mockResolvedValueOnce({
                    ok: false,
                    json: async () => ({ error: 'This link has expired.', canRequestLink: true })
                })
                .mockResolvedValueOnce({ ok: true, json: async () => ({ message: 'Request sent.' }) });

            const user = userEvent.setup();
            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Request New Link')).toBeInTheDocument();
            });

            await user.click(screen.getByText('Request New Link'));

            await waitFor(() => {
                expect(screen.getByText(/account owner will send you a new link/)).toBeInTheDocument();
            });
            // The raw token goes in the POST body, never in the URL (#464).
            expect(global.fetch.mock.calls[1]).toEqual(['/requestShareLink', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: 'expired-token' })
            }]);
        });
    });

    // -----------------------------------------------------------------------
    // Legacy publicShares doc without validity fields — treated as untrusted
    // -----------------------------------------------------------------------
    describe('when publicShares cache hit is a legacy doc without validity fields', () => {
        it('falls through to Cloud Function instead of trusting the cache', async () => {
            setToken('legacy-token');
            mockPublicSharesHitLegacy();
            // CF returns fresh data (the legacy doc gets self-healed with validity fields)
            global.fetch = vi.fn().mockResolvedValue({
                ok: true,
                json: async () => sampleShareData
            });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });

            // Verify the CF was called (not just the cache)
            expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({
                method: 'POST'
            }));
        });
    });

    // -----------------------------------------------------------------------
    // Pending charges (deferred usage charges, #317)
    // -----------------------------------------------------------------------
    describe('Pending charges section', () => {
        const withPendingCharges = {
            ...sampleShareData,
            scopes: ['summary:read', 'paymentMethods:read', 'usageCharges:read'],
            pendingCharges: {
                count: 2,
                total: 27.5,
                charges: [
                    { id: 'o1', description: 'Roaming overage', amount: 12.5, incurredDate: '2025-02-01', runningTotal: 12.5 },
                    { id: 'o2', description: 'Device add-on', amount: 15, incurredDate: '2025-03-04', runningTotal: 27.5 }
                ]
            }
        };

        it('renders the pending charges as a compact notice when usageCharges:read is present', async () => {
            setToken('abc123');
            mockPublicSharesHit(withPendingCharges);

            render(<ShareView />);

            // Compact amber notice: count header + a per-charge line (amount + description), and a total.
            await waitFor(() => {
                expect(screen.getByText('2 upcoming charges — not yet due')).toBeInTheDocument();
            });
            expect(screen.getByText(/Roaming overage/)).toBeInTheDocument();
            expect(screen.getByText(/Device add-on/)).toBeInTheDocument();
            expect(screen.getByText('$12.50')).toBeInTheDocument();
            expect(screen.getByText('$15.00')).toBeInTheDocument();
            expect(screen.getByText(/\$27\.50 total/)).toBeInTheDocument();
        });

        it('renders the pending-charges notice above Payment Methods (mockup placement)', async () => {
            setToken('abc123');
            mockPublicSharesHit(withPendingCharges);

            render(<ShareView />);

            await waitFor(() => expect(screen.getByText(/upcoming charge/)).toBeInTheDocument());
            // The upcoming charges sit next to the bill/summary, not at the bottom of the page.
            const pending = screen.getByText(/upcoming charge/);
            const methods = screen.getByText('Payment Methods');
            expect(pending.compareDocumentPosition(methods) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        });

        it('labels the pending charges as not yet due', async () => {
            setToken('abc123');
            mockPublicSharesHit(withPendingCharges);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Roaming overage/)).toBeInTheDocument();
            });
            // A clear "not yet due" cue must be present so the member is not alarmed.
            expect(screen.getAllByText(/not yet due/i).length).toBeGreaterThanOrEqual(1);
        });

        it('states both dispositions: billed by the admin or applied next year (#338)', async () => {
            setToken('abc123');
            mockPublicSharesHit(withPendingCharges);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText(/Roaming overage/)).toBeInTheDocument();
            });
            // Both outcomes are stated; the vague "invoiced separately if they are billed" is gone.
            expect(screen.getByText(/billed separately by the admin or applied to your bill next year/i)).toBeInTheDocument();
            expect(screen.queryByText(/invoiced separately if they are billed/i)).toBeNull();
        });

        it('does not render pending charges when the scope is absent', async () => {
            setToken('abc123');
            // sampleShareData has no usageCharges:read scope and no pendingCharges
            mockPublicSharesHit();

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });
            expect(screen.queryByText(/Pending Charges/i)).toBeNull();
        });

        it('does not render the section when there are no deferred charges', async () => {
            setToken('abc123');
            const emptyPending = {
                ...sampleShareData,
                scopes: ['summary:read', 'paymentMethods:read', 'usageCharges:read'],
                pendingCharges: { count: 0, total: 0, charges: [] }
            };
            mockPublicSharesHit(emptyPending);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText('Alice Smith')).toBeInTheDocument();
            });
            expect(screen.queryByText(/Pending Charges/i)).toBeNull();
        });
    });

    // -----------------------------------------------------------------------
    // Service credits on the billing summary (#337)
    // -----------------------------------------------------------------------
    describe('Service credits reconciliation', () => {
        const withServiceCredits = {
            ...sampleShareData,
            scopes: ['summary:read'],
            summary: {
                memberId: 'member456',
                name: 'Alice Smith',
                annualTotal: 300,
                bills: [
                    { billId: 'b1', name: 'Internet', monthlyAmount: 25, splitCount: 1, monthlyShare: 25, annualShare: 300 }
                ]
            },
            linkedMembers: [],
            paymentSummary: { combinedAnnualTotal: 250, combinedMonthlyTotal: 20.83, totalPaid: 0, balanceRemaining: 250 },
            serviceCredits: { items: [{ reason: 'Outage', billName: 'Internet', amount: 50 }], total: 50 }
        };

        it('renders a service-credit line item reconciling the bills subtotal to the reduced total (#337)', async () => {
            setToken('abc123');
            mockPublicSharesHit(withServiceCredits);

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });

            // The bills subtotal, the service-credit line, and the reduced household total are all shown.
            expect(screen.getByText('Bills subtotal')).toBeInTheDocument();
            expect(screen.getByText(/Service credit\s*—\s*Internet\s*\(Outage\)/)).toBeInTheDocument();
            expect(screen.getByText('-$50.00')).toBeInTheDocument(); // the reduction is visible
            const totalRow = screen.getByText('Household Total').closest('tr');
            expect(within(totalRow).getByText('$250.00')).toBeInTheDocument(); // reconciles 300 − 50
        });

        it('does not expose floating-point dust as a zero not-applied row', async () => {
            setToken('abc123');
            mockPublicSharesHit({
                ...withServiceCredits,
                summary: { ...withServiceCredits.summary, annualTotal: 300.12 },
                serviceCredits: { items: [{ reason: 'Outage', amount: 50.1 }], total: 50.1 },
                paymentSummary: { combinedAnnualTotal: 250.02, balanceRemaining: 250.02, totalPaid: 0 },
            });
            render(<ShareView />);
            await screen.findByText('Bills subtotal');
            expect(screen.queryByText('Not applied this year')).toBeNull();
        });

        it('does not render the reconciliation when there are no service credits', async () => {
            setToken('abc123');
            mockPublicSharesHit({ ...withServiceCredits, serviceCredits: undefined });

            render(<ShareView />);

            await waitFor(() => {
                expect(screen.getByText("Smith Household's Annual Billing Summary")).toBeInTheDocument();
            });
            expect(screen.queryByText('Bills subtotal')).toBeNull();
        });
    });
});


describe('Carried share details (#603)', () => {
    const build = (members = carriedMembers, bills = carriedBills, records = carriedSeeds) => buildPublicShareData(members, bills, [], 1, ['summary:read'], 'synthetic-owner', { id: '2027' }, {}, records);
    // Canonical household cents on main (ADR 0010); rows are asserted against these, not summed member lines.
    const canonical = (bills = carriedBills, records = carriedSeeds) => {
        const financials = getHouseholdFinancials(carriedMembers[0], { familyMembers: carriedMembers, bills, payments: [], creditAdjustments: [], owedAdjustments: records }, { reopenedAdjustmentIds: null });
        expect(financials.ok).toBe(true);
        return financials;
    };
    const money = cents => '$' + (cents / 100).toFixed(2);
    const reconRow = label => screen.getByText(label, { selector: 'td' }).closest('tr');
    beforeEach(() => { vi.clearAllMocks(); setToken('synthetic'); });

    it('reconciles the Lindqvist fixture against the canonical household cents', async () => {
        const { cents } = canonical();
        expect(cents).toMatchObject({ G: 66800, O: 5500, owed: 72300 });
        mockPublicSharesHit(build());
        render(<ShareView />);
        await screen.findByRole('region', { name: 'Carried from 2026' });
        expect(within(reconRow('Bills subtotal')).getByText(money(cents.G))).toBeVisible();
        expect(within(reconRow('Carried from 2026')).getByText('+' + money(cents.O))).toBeVisible();
        expect(screen.queryByText('Not applied this year')).toBeNull();
        expect(within(reconRow('Household Total')).getByText(money(cents.owed))).toBeVisible();
    });

    it('groups linked-member lines, household credit and explanatory detail once; both toggles control one panel', async () => {
        const user = userEvent.setup();
        mockPublicSharesHit(build());
        render(<ShareView />);
        const panel = await screen.findByRole('region', { name: 'Carried from 2026' });
        expect(within(panel).getByText('Erik Lindqvist')).toBeVisible();
        expect(within(panel).getByText('+$17.00')).toBeVisible();
        expect(within(panel).getByText('Maja Lindqvist')).toBeVisible();
        expect(within(panel).getByText('+$42.00')).toBeVisible();
        expect(within(panel).getByText('Activation fee (Nov 3).')).toBeVisible();
        expect(within(panel).getByText('Pinecone Vault ended in August (Erik Lindqvist)')).toBeVisible();
        expect(within(panel).getByText('Carried total')).toBeVisible();
        expect(within(screen.getByText('Household Total').closest('tr')).getByText('$723.00')).toBeVisible();
        const rowToggle = screen.getByRole('button', { name: /^\+\$55\.00 Hide breakdown$/ });
        const leadToggle = screen.getByRole('button', { name: '$55.00 carried from 2026' });
        expect(screen.getByText(/\$668.00 of bills plus/)).toBeVisible();
        expect(rowToggle).toHaveAttribute('aria-controls', panel.id);
        expect(leadToggle).toHaveAttribute('aria-controls', panel.id);
        expect(rowToggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('Hide breakdown')).toBeVisible();
        expect(screen.getByText('Household Total').compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(panel.compareDocumentPosition(screen.getByText('Annual Total')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await user.click(rowToggle);
        expect(panel).not.toBeVisible();
        expect(leadToggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.getByText('Show breakdown')).toBeVisible();
        leadToggle.focus();
        await user.keyboard('{Enter}');
        expect(panel).toBeVisible();
        expect(rowToggle).toHaveAttribute('aria-expanded', 'true');
        expect(document.body.textContent).not.toMatch(/Other adjustments|True-up|carry_opening|adjustment/);
    });

    it('renders the cache and function carried payload identically', async () => {
        const cached = build();
        mockPublicSharesHit(cached);
        const view = render(<ShareView />);
        await screen.findByRole('region', { name: 'Carried from 2026' });
        const cacheText = view.container.textContent;
        view.unmount();
        const resolved = { ...cached, carriedItems: cfBuildCarriedItemsForShare(carriedMembers, carriedBills, carriedSeeds, 1, [2]) };
        mockPublicSharesMissFetchOk(resolved);
        const fallbackView = render(<ShareView />);
        await screen.findByRole('region', { name: 'Carried from 2026' });
        expect(fallbackView.container.textContent).toBe(cacheText);
    });

    it.each([[-100, '−$100.00', 0], [-20, '−$20.00', 4667]])('reconciles raw 100-dollar / 3 shares for a two-member household with %s incoming', async (amount, carriedText, owedCents) => {
        const members = carriedMembers;
        const bills = [{ id: 'b', name: 'Annual bill', amount: 100, billingFrequency: 'annual', members: [1, 2, 3] }];
        const records = [{ id: 'seed', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount }];
        const { cents } = canonical(bills, records);
        expect(cents).toMatchObject({ G: 6667, O: amount * 100, owed: owedCents });
        mockPublicSharesHit(build(members, bills, records));
        render(<ShareView />);
        await screen.findByText('Bills subtotal');
        // $66.67 − $100.00 + $33.33 = $0.00, and −$20 => $46.67.
        expect(within(reconRow('Bills subtotal')).getByText(money(cents.G))).toBeVisible();
        expect(within(reconRow('Carried from 2026')).getByText(carriedText)).toBeVisible();
        expect(within(reconRow('Household Total')).getByText(money(cents.owed))).toBeVisible();
        if (amount === -100) {
            // The unused carried credit is money (#688): its own row, never "Not applied".
            expect(within(reconRow('Unused 2026 credit')).getByText('+$33.33')).toBeVisible();
            expect(screen.queryByText('Not applied this year')).toBeNull();
            expect(cents).toMatchObject({ U: 3333, credit: 3333 });
            expect(screen.getByText(/credit of \$100.00 covers this year; \$33.33 remains as a credit that can be refunded or carried into next year\./)).toBeVisible();
            expect(screen.queryByText(/It will carry into next year/)).toBeNull();
        } else {
            expect(screen.queryByText('Not applied this year')).toBeNull();
            expect(screen.queryByText('Unused 2026 credit')).toBeNull();
            expect(screen.queryByText(/remains\./)).toBeNull();
        }
        expect(screen.queryByText(/Other adjustments/)).toBeNull();
        // Rounded per-member display lines are unchanged ($33.33/yr, shown as $2.78/mo).
        expect(screen.getAllByRole('button', { name: /\(\$2\.78\/mo\)/ })).toHaveLength(2);
        expect(screen.queryByRole('region', { name: 'Carried from 2026' })).toBeNull();
    });

    // Known remaining case owned by the public-writer alignment (#636, #672–#676), not #603.
    // The bills row is the canonical G ($0.58 from raw $0.575). With +$0.01 the published total
    // reconciles; with −$0.01 the legacy writer still publishes $0.56 where the canonical owed is
    // $0.57, so the rows show a one-cent gap until #636 aligns the writers.
    it.each([[0.01, '+$0.01', 59, '$0.59'], [-0.01, '−$0.01', 57, '$0.56']])('documents the half-cent case for net %s (#636)', async (amount, carriedText, owedCents, publishedTotal) => {
        const bills = [{ id: 'half', name: 'Annual bill', amount: 1.15, billingFrequency: 'annual', members: [1, 3] }];
        const records = [{ id: 'seed', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount }];
        const { cents } = canonical(bills, records);
        expect(cents).toMatchObject({ G: 58, owed: owedCents });
        mockPublicSharesHit(build(carriedMembers, bills, records));
        render(<ShareView />);
        await screen.findByText('Bills subtotal');
        expect(within(reconRow('Bills subtotal')).getByText('$0.58')).toBeVisible();
        expect(within(reconRow('Carried from 2026')).getByText(carriedText)).toBeVisible();
        expect(within(reconRow('Household Total')).getByText(publishedTotal)).toBeVisible();
    });

    describe('payloads written before and after #688 (compatibility)', () => {
        const bills = [{ id: 'b', amount: 60, billingFrequency: 'annual', members: [1], name: 'Annual bill' }];
        const seedRecord = { id: 'seed', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount: -132 };
        const billed = { id: 'billed', kind: 'usage_charge', status: 'billed', memberId: 1, amount: 50 };
        // What the writer on main published for the same records: no unusedCredit, and a
        // remainingCredit that ignores the unpaid billed charge.
        const asWrittenBefore688 = (data) => {
            const { unusedCredit, ...carried } = data.carriedItems;
            return { ...data, carriedItems: { ...carried, remainingCredit: unusedCredit } };
        };

        it('never renders an old cache that overstates refundable credit: it resolves live and states the current figure', async () => {
            const current = build(carriedMembers, bills, [seedRecord, billed]);
            expect(current.carriedItems).toMatchObject({ unusedCredit: 72, remainingCredit: 22, notApplied: 72 });
            const before = asWrittenBefore688(current);
            expect(before.carriedItems).toMatchObject({ remainingCredit: 72 });
            expect(before.carriedItems).not.toHaveProperty('unusedCredit');
            mockPublicSharesHit(before);
            let finishResolve;
            global.fetch = vi.fn(() => new Promise(resolve => { finishResolve = resolve; }));
            render(<ShareView />);
            await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({ method: 'POST' })));
            // Nothing from the old cache is shown while the live answer is pending.
            expect(screen.queryByText('Household Total')).toBeNull();
            expect(screen.queryByText(/remains/)).toBeNull();
            finishResolve({ ok: true, json: async () => current });
            await screen.findByText('Unused 2026 credit');
            expect(screen.getByText(/credit of \$132.00 covers this year; \$22.00 remains as a credit that can be refunded or carried into next year\./)).toBeVisible();
            expect(screen.queryByText(/\$72.00 remains/)).toBeNull();
        });

        it('promises no refundable credit when the resolver itself still answers in the old shape, and its rows still add up', async () => {
            const before = asWrittenBefore688(build(carriedMembers, bills, [seedRecord]));
            mockPublicSharesHit(before);
            global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => before });
            render(<ShareView />);
            await screen.findByText('Not applied this year');
            expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.anything());
            // $60.00 − $132.00 + $72.00 = $0.00, as the page loaded before #688 shows it.
            expect(within(reconRow('Not applied this year')).getByText('+$72.00')).toBeVisible();
            expect(within(reconRow('Household Total')).getByText('$0.00')).toBeVisible();
            expect(screen.queryByText('Unused 2026 credit')).toBeNull();
            expect(screen.queryByText(/remains/)).toBeNull();
            expect(screen.queryByText(/can be refunded/)).toBeNull();
        });

        it('renders a current cache directly, with the $72 shown once as the unused credit', async () => {
            const current = build(carriedMembers, bills, [seedRecord]);
            // notApplied stays additive, so a page loaded before #688 (bills + carried +
            // notApplied, no "Unused" row) still reaches the $0.00 total from this payload.
            expect(current.carriedItems).toMatchObject({ total: -132, notApplied: 72, unusedCredit: 72, remainingCredit: 72 });
            mockPublicSharesHit(current);
            global.fetch = vi.fn();
            render(<ShareView />);
            await screen.findByText('Unused 2026 credit');
            expect(global.fetch).not.toHaveBeenCalled();
            expect(within(reconRow('Unused 2026 credit')).getByText('+$72.00')).toBeVisible();
            expect(screen.queryByText('Not applied this year')).toBeNull();
            expect(within(reconRow('Household Total')).getByText('$0.00')).toBeVisible();
            expect(screen.getByText(/\$72.00 remains as a credit that can be refunded or carried into next year\./)).toBeVisible();
        });
    });

    it.each([[-20, 100, 20], [0, 100, 0]])('separates the forfeited Service Credit excess from remaining net incoming credit (%s)', async (amount, notApplied, remaining) => {
        const bills = [{ id: 'b', amount: 100, billingFrequency: 'annual', members: [1], name: 'Annual bill' }];
        const records = [{ kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount, items: [{ kind: 'usage_charge', memberId: 1, description: 'Activation fee', amount: amount === 0 ? 10 : 0 }, { kind: 'credit', memberId: null, description: 'Your household credit', amount: amount === 0 ? -10 : -20 }] }, { kind: 'service_credit', memberId: 1, amount: 200, status: 'active' }];
        mockPublicSharesHit(build(carriedMembers, bills, records));
        render(<ShareView />);
        await screen.findByText('Not applied this year');
        expect(within(screen.getByText('Not applied this year').closest('tr')).getByText('+$' + notApplied.toFixed(2))).toBeVisible();
        if (remaining) {
            expect(screen.getByText(/credit of \$20.00 covers this year; \$20.00 remains as a credit/)).toBeVisible();
            expect(within(screen.getByText('Unused 2026 credit').closest('tr')).getByText('+$20.00')).toBeVisible();
        } else {
            expect(screen.queryByText(/remains as a credit/)).toBeNull();
            expect(screen.queryByText('Unused 2026 credit')).toBeNull();
        }
        expect(screen.getByRole('region', { name: 'Carried from 2026' })).toBeVisible();
    });

    // #680 Codex P2: the lead sentence states the same terms as the reconciliation rows.
    it('includes Service Credits in the lead callout so it adds up to the amount due', async () => {
        const bills = [{ id: 'b', name: 'Annual bill', amount: 100, billingFrequency: 'annual', members: [1] }];
        const records = [{ id: 'seed', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount: 30 },
            { id: 'sc', kind: 'service_credit', memberId: 1, status: 'active', amount: 10, reason: 'Outage' }];
        const { cents } = canonical(bills, records);
        expect(cents).toMatchObject({ G: 10000, S: 1000, O: 3000, owed: 12000 });
        mockPublicSharesHit(build(carriedMembers, bills, records));
        const { container } = render(<ShareView />);
        expect(await screen.findByText('$120.00 due for 2027')).toBeVisible();
        expect(container.querySelector('.share-lead-sub').textContent)
            .toBe('$100.00 of bills less $10.00 of service credits plus $30.00 carried from 2026 · nothing paid yet');
        expect(within(reconRow('Bills subtotal')).getByText('$100.00')).toBeVisible();
        expect(within(reconRow('Carried from 2026')).getByText('+$30.00')).toBeVisible();
        expect(within(reconRow('Household Total')).getByText(money(cents.owed))).toBeVisible();
    });

    it('states the forfeited excess and the unused credit as separate terms in the lead callout (10l)', async () => {
        const bills = [{ id: 'b', name: 'Annual bill', amount: 100, billingFrequency: 'annual', members: [1] }];
        const records = [{ id: 'seed', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount: -20 },
            { id: 'sc', kind: 'service_credit', memberId: 1, status: 'active', amount: 200, reason: 'Outage' }];
        const payments = [{ id: 'p', memberId: 1, amount: 5 }];
        const { cents } = canonical(bills, records);
        expect(cents).toMatchObject({ G: 10000, S: 20000, O: -2000, owed: 0 });
        mockPublicSharesHit(buildPublicShareData(carriedMembers, bills, payments, 1, ['summary:read'], 'synthetic-owner', { id: '2027' }, {}, records));
        const { container } = render(<ShareView />);
        await screen.findByText(/all settled for 2027/);
        // $100.00 − $200.00 − $20.00 + $100.00 + $20.00 = $0.00, the same terms as the rows.
        expect(container.querySelector('.share-lead-sub').textContent)
            .toBe('$100.00 of bills less $200.00 of service credits less $20.00 carried from 2026 plus $100.00 not applied this year plus $20.00 of unused credit · $5.00 paid');
        expect(within(reconRow('Not applied this year')).getByText('+$100.00')).toBeVisible();
        expect(within(reconRow('Unused 2026 credit')).getByText('+$20.00')).toBeVisible();
        expect(within(reconRow('Household Total')).getByText('$0.00')).toBeVisible();
    });

    it('omits the section and controls entirely when no carry exists', async () => {
        mockPublicSharesHit(build(carriedMembers, carriedBills, []));
        render(<ShareView />);
        await screen.findByText(/Lindqvist Household/);
        expect(screen.queryByText(/Carried from/)).toBeNull();
        expect(screen.queryByText('Bills subtotal')).toBeNull();
    });
});


describe('Pre-itemization cached summary compatibility (#603)', () => {
    beforeEach(() => { vi.clearAllMocks(); setToken('pre603'); });
    it.each(preCarriedShareCache.fixtures)('resolves the actual base-builder $name payload before rendering', async ({ payload, members, bills, records }) => {
        expect(preCarriedShareCache.sourceCommit).toBe('c810739b8bf75bc162ced3d6e85458c6ebb591d9');
        expect(payload).not.toHaveProperty('carriedItems');
        mockPublicSharesHit(payload);
        const resolved = { ...payload, carriedItems: cfBuildCarriedItemsForShare(members, bills, records, 1, []) };
        let finishResolve;
        global.fetch = vi.fn(() => new Promise(resolve => { finishResolve = resolve; }));
        render(<ShareView />);
        await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/resolveShareToken', expect.objectContaining({ body: JSON.stringify({ token: 'pre603' }) })));
        expect(screen.queryByText('Household Total')).toBeNull();
        expect(mockUpdateDoc).not.toHaveBeenCalled();
        finishResolve({ ok: true, json: async () => resolved });
        await screen.findByText('Carried from 2026');
        expect(within(screen.getByText('Household Total').closest('tr')).getByText(payload.paymentSummary.combinedAnnualTotal === 0 ? '$0.00' : '$220.00')).toBeVisible();
        if (payload.paymentSummary.combinedAnnualTotal === 0) {
            expect(within(screen.getByText('Not applied this year').closest('tr')).getByText('+$100.00')).toBeVisible();
            expect(within(screen.getByText('Unused 2026 credit').closest('tr')).getByText('+$20.00')).toBeVisible();
            expect(screen.getByText(/credit of \$20.00 covers this year; \$20.00 remains as a credit/)).toBeVisible();
        } else expect(screen.getByText('−$30.00')).toBeVisible();
    });

    it('surfaces resolver failure instead of rendering stale summary numbers', async () => {
        mockPublicSharesHit(preCarriedShareCache.fixtures[0].payload);
        global.fetch = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'This link is no longer valid.' }) });
        render(<ShareView />);
        expect(await screen.findByText('This link is no longer valid.')).toBeVisible();
        expect(screen.queryByText('Household Total')).toBeNull();
    });

    it('accepts a fresh no-carry resolver result without adding a section', async () => {
        const fixture = preCarriedShareCache.fixtures[0];
        mockPublicSharesHit(fixture.payload);
        const resolved = buildPublicShareData(fixture.members, fixture.bills, [], 1, ['summary:read'], 'synthetic-owner', { id: '2027' }, {}, []);
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => resolved });
        render(<ShareView />);
        expect(await screen.findByText('$300.00 due for 2027')).toBeVisible();
        expect(screen.queryByText(/Carried from/)).toBeNull();
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('keeps links without summary scope on the cache path', async () => {
        mockPublicSharesHit({ ...preCarriedShareCache.fixtures[0].payload, scopes: ['paymentMethods:read'] });
        global.fetch = vi.fn();
        render(<ShareView />);
        await screen.findByText(/Member Household/);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(mockUpdateDoc).toHaveBeenCalledTimes(1);
    });
});
