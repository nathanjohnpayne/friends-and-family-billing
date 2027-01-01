import { describe, it, expect } from 'vitest';
import { within } from '@testing-library/react';
import { createRequire } from 'node:module';
import {
    getInvoiceSummaryContext as getInvoiceSummaryContextResult,
    buildInvoiceSubject as buildInvoiceSubjectResult,
    buildInvoiceBody as buildInvoiceBodyResult,
    buildInvoiceTemplateEmailPayload,
    renderInvoiceTemplate as renderInvoiceTemplateResult,
    docToPlainTextWithTokens,
    plainTextToDoc
} from '@/lib/invoice.js';
import { buildCarriedItemsForShare } from '@/lib/share.js';
import { invoiceMembers, invoiceBills, invoiceSeeds, invoiceYear, lindqvistSeed } from '../helpers/carriedInvoiceFixture.js';

// Existing prose/formatting assertions consume explicitly successful API results.
function getInvoiceSummaryContext(members, bills, payments, id, year, settings, owed = [], refunds = []) {
    return getInvoiceSummaryContextResult(members, bills, payments, id, year, settings, owed, refunds);
}
const { simpleMarkdownToHtml } = createRequire(import.meta.url)('../../../functions/index.js')._testHelpers;
const buildInvoiceSubject = (...args) => buildInvoiceSubjectResult(...args).value;
const buildInvoiceBody = (...args) => buildInvoiceBodyResult(...args).value;
const renderInvoiceTemplate = (...args) => renderInvoiceTemplateResult(...args).value;

const members = [
    { id: 1, name: 'Alice Smith', email: 'alice@test.com', phone: '+14155551212', avatar: '', linkedMembers: [2], paymentReceived: 0 },
    { id: 2, name: 'Bob Smith', email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 }
];

const bills = [
    { id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1, 2] }
];

const year = { id: '2026', label: '2026' };

describe('invoice helpers', () => {
    it('getInvoiceSummaryContext returns member context', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        expect(ctx).not.toBeNull();
        expect(ctx.firstName).toBe('Alice');
        expect(ctx.combinedTotal).toBeGreaterThan(0);
        expect(ctx.currentYear).toBe('2026');
        expect(ctx.numMembers).toBe(2); // Alice + Bob linked
    });

    it('getInvoiceSummaryContext returns null for unknown member', () => {
        expect(getInvoiceSummaryContext(members, bills, [], 999, year, {})).toEqual({ ok: false, kind: 'financial-unavailable', householdId: null });
    });

    it('buildInvoiceSubject formats correctly', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, '', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toContain('2026');
        expect(subject).toContain('Alice Smith');
    });

    it('buildInvoiceBody text-only variant produces greeting', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('Alice');
        expect(body).toContain('2026');
    });

    it('buildInvoiceBody text-link variant includes share URL', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const body = buildInvoiceBody(ctx, 'text-link', 'https://example.com/share', 'email');
        expect(body).toContain('https://example.com/share');
    });

    it('buildInvoiceBody sms variant uses Hey instead of Hello', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const body = buildInvoiceBody(ctx, 'text-only', '', 'sms');
        expect(body).toContain('Hey');
    });

    it('buildInvoiceBody full variant includes bill breakdown', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const body = buildInvoiceBody(ctx, 'full', '', 'email');
        expect(body).toContain('ANNUAL BILLING SUMMARY');
        expect(body).toContain('Internet');
    });

    it('the full variant names the household contact and the other members, without hierarchy wording (#552)', () => {
        const household = [
            { id: 1, name: 'Alice', email: 'a@b.com', linkedMembers: [2] },
            { id: 2, name: 'Bob', email: '', linkedMembers: [] },
            { id: 3, name: 'Carol', email: '', linkedMembers: [] }
        ];
        const full = id => buildInvoiceBody(getInvoiceSummaryContext(household, bills, [], id, year, {}), 'full', '', 'email');
        expect(full(1)).toContain('Household contact: Alice');
        expect(full(1)).toContain('Other members: Bob');
        expect(full(3)).toContain('Member: Carol');
        expect(full(3)).not.toContain('Household contact');
        for (const id of [1, 3]) expect(full(id)).not.toMatch(/primary|linked|parent|child|family member/i);
    });

    it('context includes balance when partially paid', () => {
        const payments = [{ id: 'payment-1', memberId: 1, amount: 300, method: 'cash' }];
        const ctx = getInvoiceSummaryContext(members, bills, payments, 1, year, {});
        expect(ctx.payment).toBe(300);
        expect(ctx.balance).toBe(ctx.combinedTotal - 300);
        expect(ctx.amountLabel).toBe('remaining balance');
    });

    it('folds a carried opening balance into the invoice total (#322)', () => {
        // Household owes 1200 on the Internet bill; a −200 carried credit lowers the
        // first invoice total to 1000. The opening balance is passed as owedAdjustments.
        const owedAdjustments = [
            { id: 's1', memberId: 1, kind: 'carry_opening', amount: -200, status: 'carried_in', fromYear: '2025' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBeCloseTo(1000, 5);
    });

    it('a carried charge raises the invoice total (#322)', () => {
        const owedAdjustments = [
            { id: 's1', memberId: 1, kind: 'carry_opening', amount: 150, status: 'carried_in', fromYear: '2025' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBeCloseTo(1350, 5);
    });

    it('defaults owedAdjustments to empty (backward-compatible 6-arg call)', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        expect(ctx.combinedTotal).toBeCloseTo(1200, 5);
    });

    it('buildInvoiceSubject uses template with tokens when provided', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, '%billing_year% Invoice\u2014%member_name%', ctx);
        expect(subject).toBe('2026 Invoice\u2014Alice Smith');
    });

    it('buildInvoiceSubject resolves %annual_total% token', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const subject = buildInvoiceSubject('2026', ctx.member, 'Bill for %billing_year%: %annual_total% due', ctx);
        expect(subject).toContain('2026');
        expect(subject).toMatch(/\$[\d,.]+/);
    });

    it('buildInvoiceSubject falls back to default when template is empty', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, '', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toBe('Annual Billing Summary 2026\u2014Alice Smith');
    });

    it('buildInvoiceSubject resolves %member_first% and %member_last%', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, 'Invoice for %member_first% %member_last%', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toBe('Invoice for Alice Smith');
    });

    it('buildInvoiceSubject resolves %member_first% for single-name member', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice' }, 'Hi %member_first% (%member_last%)', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toBe('Hi Alice ()');
    });

    it('buildInvoiceBody prepends greeting for legacy template without one', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Your annual billing summary for %billing_year% is ready.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toMatch(/^Hello Alice,/);
        expect(body).toContain('Your annual billing summary for 2026 is ready.');
    });

    it('buildInvoiceBody does not double-greet when template starts with Hello', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %member_first%,\n\nYour summary is ready.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        // Should start with exactly one "Hello", not "Hello Alice,\n\nHello Alice,"
        const helloCount = (body.match(/Hello/g) || []).length;
        expect(helloCount).toBe(1);
    });

    it('buildInvoiceBody does not prepend greeting for Hi/Hey/Dear variants', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hi %member_first%, your bill is ready.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toMatch(/^Hi Alice/);
        expect(body).not.toMatch(/^Hello/);
    });

    it('buildInvoiceBody does not prepend greeting for SMS channel', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Your summary for %billing_year% is ready.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'sms');
        // SMS fallback uses its own format, not the template
        expect(body).toMatch(/^Hey/);
    });
});

describe('getInvoiceSummaryContext — service credits reduce member-facing owed (#321)', () => {
    // Alice (1) + linked Bob (2) on one $100/mo bill split 2 ways → each owes 600/yr,
    // household combinedTotal = 1200. The optional owedAdjustments arg should reduce
    // the household's combinedTotal (and therefore balance) by active service credits,
    // mirroring getHouseholdFinancials (floored at 0). Billed Usage Charges and deferred
    // charges are NOT applied here — they have their own surfaces.
    it('reduces combinedTotal by the household active service-credit total', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'service_credit', amount: 90, status: 'active' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBeCloseTo(1110, 5); // 1200 − 90
        expect(ctx.balance).toBeCloseTo(1110, 5);
    });

    it('sums service credits across the primary and linked members', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'service_credit', amount: 50, status: 'active' },
            { id: 'o2', memberId: 2, kind: 'service_credit', amount: 30, status: 'active' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBeCloseTo(1120, 5); // 1200 − 80
    });

    it('floors the reduced owed at 0 for an over-large credit', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'service_credit', amount: 5000, status: 'active' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBe(0);
        expect(ctx.balance).toBe(0);
    });

    it('reduces the remaining balance when partially paid', () => {
        const payments = [{ id: 'payment-1', memberId: 1, amount: 300, method: 'cash' }];
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'service_credit', amount: 200, status: 'active' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, payments, 1, year, {}, owedAdjustments);
        // 1200 − 200 credit = 1000 owed, less 300 paid = 700 balance.
        expect(ctx.combinedTotal).toBeCloseTo(1000, 5);
        expect(ctx.balance).toBeCloseTo(700, 5);
    });

    it('ignores voided service credits and the +owed usage-charge direction', () => {
        const owedAdjustments = [
            { id: 'o1', memberId: 1, kind: 'service_credit', amount: 40, status: 'voided' },
            { id: 'o2', memberId: 1, kind: 'usage_charge', amount: 70, status: 'billed' }
        ];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {}, owedAdjustments);
        expect(ctx.combinedTotal).toBeCloseTo(1200, 5); // unchanged
    });

    it('defaults owedAdjustments to empty (backward-compatible 6-arg call unaffected)', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        expect(ctx.combinedTotal).toBeCloseTo(1200, 5);
    });
});

describe('payment URL linkification (issue #116)', () => {
    const settingsWithPayment = {
        emailMessage: 'Your bill for %billing_year% is ready.\n\n%payment_methods%',
        paymentMethods: [
            { type: 'venmo', label: 'Venmo', enabled: true, handle: '@NathanPayne', url: 'https://venmo.com/u/NathanPayne' }
        ]
    };

    it('formatPaymentOptionsMarkdown wraps URLs as markdown links in body', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, settingsWithPayment);
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email', { markdown: true });
        expect(body).toContain('[https://venmo.com/u/NathanPayne](https://venmo.com/u/NathanPayne)');
    });

    it('bare URLs in text-only body are present for Cloud Function auto-linking', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, settingsWithPayment);
        // Without markdown option, body uses plain text format with bare URLs
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('https://venmo.com/u/NathanPayne');
    });
});

describe('share_link token substitution (issues #64, #69)', () => {
    const SHARE_URL = 'https://example.com/share/abc123';

    it('legacy [%share_link%](%share_link%) form resolves to a markdown auto-link', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, view your bill: [%share_link%](%share_link%)'
        });
        const body = buildInvoiceBody(ctx, 'text-only', SHARE_URL, 'email');
        expect(body).toContain('[' + SHARE_URL + '](' + SHARE_URL + ')');
    });

    it('legacy [%share_link%](%share_link%) form collapses cleanly when shareUrl is empty', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, view your bill: [%share_link%](%share_link%)'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        // Cleanup regex strips [](...) and [](). No empty-link artifacts should remain.
        expect(body).not.toContain('[]()');
        expect(body).not.toContain('[]');
        expect(body).not.toMatch(/\]\(\s*\)/);
    });

    it('named [Pay online](%share_link%) form resolves to a named markdown link', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, [Pay online](%share_link%)'
        });
        const body = buildInvoiceBody(ctx, 'text-only', SHARE_URL, 'email');
        expect(body).toContain('[Pay online](' + SHARE_URL + ')');
    });

    it('named [Pay online](%share_link%) form collapses to nothing when shareUrl is empty', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, [Pay online](%share_link%)'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        // The link text gets stripped along with the empty URL.
        expect(body).not.toContain('Pay online');
        expect(body).not.toContain('[]()');
        expect(body).not.toMatch(/\]\(\s*\)/);
    });

    it('bare %share_link% token resolves to the URL', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'View: %share_link%'
        });
        const body = buildInvoiceBody(ctx, 'text-only', SHARE_URL, 'email');
        expect(body).toContain(SHARE_URL);
    });

    it('bare %share_link% token resolves to empty string when shareUrl is absent', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'View: %share_link%end'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('View: end');
    });

    it('handles markdown-formatted shareLink in legacy nested-link template (#257)', () => {
        // Defensive: no production caller currently passes a markdown-wrapped
        // shareLink, but a future migration or template-import path could.
        // The substitution must unwrap `[text](url)` to `url` so the legacy
        // `[%share_link%](%share_link%)` template doesn't emit a nested link.
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, view your bill: [%share_link%](%share_link%)'
        });
        const markdownShareUrl = '[Pay online](https://share.example.com/abc)';
        const body = buildInvoiceBody(ctx, 'text-only', markdownShareUrl, 'email');
        // No nested-link emission like [[Pay online](...)]([Pay online](...))
        expect(body).not.toMatch(/\[\[Pay online\]/);
        // URL is preserved and appears as a clean markdown auto-link
        expect(body).toContain('https://share.example.com/abc');
        expect(body).toContain('[https://share.example.com/abc](https://share.example.com/abc)');
    });

    it('unwraps markdown shareLink whose URL contains parentheses (#257)', () => {
        // Wikipedia-style URLs with balanced parens must still unwrap; the
        // anchored `(.+)` group captures through to the final paren.
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, view your bill: [%share_link%](%share_link%)'
        });
        const parenUrl = 'https://en.wikipedia.org/wiki/Function_(mathematics)';
        const body = buildInvoiceBody(ctx, 'text-only', `[Pay online](${parenUrl})`, 'email');
        expect(body).not.toMatch(/\[\[Pay online\]/);
        expect(body).toContain(`[${parenUrl}](${parenUrl})`);
    });
});

describe('preferred payment method ordering (issue #185)', () => {
    const settingsWithPreferred = {
        emailMessage: 'Your bill for %billing_year% is ready.\n\n%payment_methods%',
        paymentMethods: [
            { type: 'venmo', label: 'Venmo', enabled: true, handle: '@NathanPayne', url: 'https://venmo.com/u/NathanPayne' },
            { type: 'zelle', label: 'Zelle', enabled: true, email: 'nathan@example.com', phone: '+12025551234', preferred: true },
            { type: 'cashapp', label: 'Cash App', enabled: true, handle: '$nathanpayne', url: 'https://cash.app/$nathanpayne' },
            { type: 'paypal', label: 'PayPal', enabled: true, url: 'https://paypal.me/nathanpayne' },
        ]
    };

    it('text renderer lists preferred method first, then remaining alphabetically', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, settingsWithPreferred);
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        const zelleIdx = body.indexOf('Zelle');
        const cashAppIdx = body.indexOf('Cash App');
        const paypalIdx = body.indexOf('PayPal');
        const venmoIdx = body.indexOf('Venmo');

        // Preferred (Zelle) should appear first
        expect(zelleIdx).toBeLessThan(cashAppIdx);
        expect(zelleIdx).toBeLessThan(paypalIdx);
        expect(zelleIdx).toBeLessThan(venmoIdx);

        // Remaining should be alphabetical: Cash App < PayPal < Venmo
        expect(cashAppIdx).toBeLessThan(paypalIdx);
        expect(paypalIdx).toBeLessThan(venmoIdx);
    });

    it('markdown renderer lists preferred method first, then remaining alphabetically', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, settingsWithPreferred);
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email', { markdown: true });
        const zelleIdx = body.indexOf('**Zelle:**');
        const cashAppIdx = body.indexOf('**Cash App:**');
        const paypalIdx = body.indexOf('**PayPal:**');
        const venmoIdx = body.indexOf('**Venmo:**');

        expect(zelleIdx).toBeLessThan(cashAppIdx);
        expect(zelleIdx).toBeLessThan(paypalIdx);
        expect(zelleIdx).toBeLessThan(venmoIdx);

        expect(cashAppIdx).toBeLessThan(paypalIdx);
        expect(paypalIdx).toBeLessThan(venmoIdx);
    });

    it('HTML renderer lists preferred method first, then remaining alphabetically', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessageDocument: {
                type: 'doc',
                content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'Hello.' }] },
                    { type: 'blockToken', attrs: { id: 'payment_methods', label: 'Payment Methods' } },
                ],
            },
            paymentMethods: settingsWithPreferred.paymentMethods,
        });
        const html = renderInvoiceTemplate(ctx, '');
        const zelleIdx = html.indexOf('Zelle');
        const cashAppIdx = html.indexOf('Cash App');
        const paypalIdx = html.indexOf('PayPal');
        const venmoIdx = html.indexOf('Venmo');

        expect(zelleIdx).toBeLessThan(cashAppIdx);
        expect(zelleIdx).toBeLessThan(paypalIdx);
        expect(zelleIdx).toBeLessThan(venmoIdx);

        expect(cashAppIdx).toBeLessThan(paypalIdx);
        expect(paypalIdx).toBeLessThan(venmoIdx);
    });
});

describe('new token name aliases', () => {
    it('buildInvoiceSubject resolves %first_name% and %last_name%', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, 'Invoice for %first_name% %last_name%', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toBe('Invoice for Alice Smith');
    });

    it('buildInvoiceSubject resolves %full_name%', () => {
        const subject = buildInvoiceSubject('2026', { name: 'Alice Smith' }, '%full_name% Bill', getInvoiceSummaryContext(members, bills, [], 1, year, {}));
        expect(subject).toBe('Alice Smith Bill');
    });

    it('buildInvoiceSubject resolves %household_total%', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {});
        const subject = buildInvoiceSubject('2026', ctx.member, 'Total: %household_total%', ctx);
        expect(subject).toMatch(/\$[\d,.]+/);
    });

    it('buildInvoiceBody resolves %first_name% in template text', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, your total is %household_total%.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('Hello Alice');
        expect(body).toMatch(/\$[\d,.]+/);
    });
});

describe('docToPlainTextWithTokens', () => {
    it('converts a simple paragraph', () => {
        const doc = {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('Hello world');
    });

    it('converts inline token nodes to %token% strings', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Hello ' },
                    { type: 'templateToken', attrs: { id: 'first_name', label: 'First Name' } },
                    { type: 'text', text: ', your total is ' },
                    { type: 'templateToken', attrs: { id: 'household_total', label: 'Household Total' } },
                    { type: 'text', text: '.' },
                ]
            }]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('Hello %first_name%, your total is %household_total%.');
    });

    it('converts block tokens on their own line', () => {
        const doc = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Payment info:' }] },
                { type: 'blockToken', attrs: { id: 'payment_methods', label: 'Payment Methods' } },
            ]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('Payment info:\n%payment_methods%');
    });

    it('converts bullet lists', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'bulletList',
                content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item A' }] }] },
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item B' }] }] },
                ]
            }]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('- Item A\n- Item B');
    });

    it('converts horizontal rules', () => {
        const doc = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Above' }] },
                { type: 'horizontalRule' },
                { type: 'paragraph', content: [{ type: 'text', text: 'Below' }] },
            ]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('Above\n---\nBelow');
    });

    it('returns empty string for null/undefined', () => {
        expect(docToPlainTextWithTokens(null)).toBe('');
        expect(docToPlainTextWithTokens(undefined)).toBe('');
    });

    it('preserves bold marks on tokens as **%token%**', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Total: ' },
                    { type: 'templateToken', attrs: { id: 'household_total' }, marks: [{ type: 'bold' }] },
                ]
            }]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('Total: **%household_total%**');
    });

    it('does not add ** for non-bold tokens', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [
                    { type: 'templateToken', attrs: { id: 'first_name' } },
                ]
            }]
        };
        expect(docToPlainTextWithTokens(doc)).toBe('%first_name%');
    });
});

describe('plainTextToDoc', () => {
    it('converts simple text to a paragraph', () => {
        const doc = plainTextToDoc('Hello world');
        expect(doc.type).toBe('doc');
        expect(doc.content[0].type).toBe('paragraph');
        expect(doc.content[0].content[0].text).toBe('Hello world');
    });

    it('converts %token% patterns to templateToken nodes', () => {
        const doc = plainTextToDoc('Hello %first_name%');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('Hello ');
        expect(para.content[1].type).toBe('templateToken');
        expect(para.content[1].attrs.id).toBe('first_name');
        expect(para.content[1].attrs.label).toBe('First Name');
    });

    it('converts standalone block tokens to blockToken nodes', () => {
        const doc = plainTextToDoc('Info:\n%payment_methods%\nThanks');
        expect(doc.content[0].type).toBe('paragraph');
        expect(doc.content[1].type).toBe('blockToken');
        expect(doc.content[1].attrs.id).toBe('payment_methods');
        expect(doc.content[2].type).toBe('paragraph');
    });

    it('converts horizontal rules', () => {
        const doc = plainTextToDoc('Above\n---\nBelow');
        expect(doc.content[1].type).toBe('horizontalRule');
    });

    it('normalizes legacy token names', () => {
        const doc = plainTextToDoc('Hello %member_first%');
        const token = doc.content[0].content[1];
        expect(token.type).toBe('templateToken');
        expect(token.attrs.id).toBe('first_name');
    });

    it('returns empty doc for empty string', () => {
        const doc = plainTextToDoc('');
        expect(doc.content.length).toBe(1);
        expect(doc.content[0].type).toBe('paragraph');
    });

    it('converts **%token%** to bold-marked token node', () => {
        const doc = plainTextToDoc('Total: **%household_total%**');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('Total: ');
        const token = para.content[1];
        expect(token.type).toBe('templateToken');
        expect(token.attrs.id).toBe('household_total');
        expect(token.marks).toEqual([{ type: 'bold' }]);
    });

    it('does not swallow one-sided ** around tokens', () => {
        const doc = plainTextToDoc('**Hello %first_name%**');
        const para = doc.content[0];
        // The ** before Hello is prose text, not consumed by the token
        expect(para.content[0].text).toBe('**Hello ');
        // The token is plain (no bold) because ** is only on the right side of it
        const token = para.content[1];
        expect(token.type).toBe('templateToken');
        expect(token.marks).toBeUndefined();
        // The trailing ** is left as literal text
        expect(para.content[2].text).toBe('**');
    });

    it('round-trips bold tokens through plainTextToDoc and docToPlainTextWithTokens', () => {
        const input = 'Your total is **%household_total%**.';
        const doc = plainTextToDoc(input);
        const output = docToPlainTextWithTokens(doc);
        expect(output).toBe(input);
    });

    it('round-trips plain tokens through plainTextToDoc and docToPlainTextWithTokens', () => {
        const input = 'Hello %first_name%, your bill is ready.';
        const doc = plainTextToDoc(input);
        const output = docToPlainTextWithTokens(doc);
        expect(output).toBe(input);
    });

    it('converts **bold text** to bold-marked text node', () => {
        const doc = plainTextToDoc('Hello **Nathan!**');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('Hello ');
        expect(para.content[1].text).toBe('Nathan!');
        expect(para.content[1].marks).toEqual([{ type: 'bold' }]);
    });

    it('converts [text](url) to link-marked text node', () => {
        const doc = plainTextToDoc('[click here](https://example.com)');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('click here');
        expect(para.content[0].marks[0].type).toBe('link');
        expect(para.content[0].marks[0].attrs.href).toBe('https://example.com');
    });

    it('handles URLs with balanced parentheses', () => {
        const doc = plainTextToDoc('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('wiki');
        expect(para.content[0].marks[0].attrs.href).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');
    });

    it('converts ***bold+italic*** to text with both marks', () => {
        const doc = plainTextToDoc('This is ***important***.');
        const para = doc.content[0];
        // ***text*** → bold pass extracts *text* as bold content,
        // then italic pass extracts text from *text*
        const marked = para.content[1];
        expect(marked.text).toBe('important');
        const markTypes = marked.marks.map(m => m.type).sort();
        expect(markTypes).toEqual(['bold', 'italic']);
    });

    it('converts **[bold link](url)** to bold+link marked text', () => {
        const doc = plainTextToDoc('Visit **[our site](https://example.com)**');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('Visit ');
        const linked = para.content[1];
        expect(linked.text).toBe('our site');
        const markTypes = linked.marks.map(m => m.type).sort();
        expect(markTypes).toEqual(['bold', 'link']);
        expect(linked.marks.find(m => m.type === 'link').attrs.href).toBe('https://example.com');
    });

    it('converts *[italic link](url)* to italic+link marked text', () => {
        const doc = plainTextToDoc('See *[here](https://example.com)*');
        const para = doc.content[0];
        expect(para.content[0].text).toBe('See ');
        const linked = para.content[1];
        expect(linked.text).toBe('here');
        const markTypes = linked.marks.map(m => m.type).sort();
        expect(markTypes).toEqual(['italic', 'link']);
    });

    it('round-trips *[italic link](url)* through serialize and parse', () => {
        const input = '*[site](https://example.com)*';
        const doc = plainTextToDoc(input);
        const output = docToPlainTextWithTokens(doc);
        expect(output).toBe(input);
    });
});

describe('serializer round-trip matrix (plainTextToDoc → docToPlainTextWithTokens)', () => {
    // Every form that docToPlainTextWithTokens can emit must survive a round-trip
    // through plainTextToDoc. This catches mark-inheritance and regex mismatches
    // that individual unit tests can miss.
    const cases = [
        // Plain text
        ['plain text', 'Hello world'],
        // Tokens
        ['plain token', '%first_name%'],
        ['token in sentence', 'Hi %first_name%, welcome.'],
        ['bold token', '**%household_total%**'],
        ['italic token', '*%first_name%*'],
        ['bold+italic token', '***%first_name%***'],
        ['bold token in sentence', 'Your total is **%household_total%**.'],
        ['italic token in sentence', 'Hi *%first_name%*, welcome.'],
        // Text marks
        ['bold text', '**Nathan!**'],
        ['italic text', '*important*'],
        ['bold+italic text', '***both***'],
        // Links
        ['plain link', '[click](https://example.com)'],
        ['link with parens in URL', '[wiki](https://en.wikipedia.org/wiki/Foo_(bar))'],
        // Combined marks + links
        ['bold link', '**[site](https://example.com)**'],
        ['italic link', '*[site](https://example.com)*'],
        // Block tokens
        ['block token', 'Info:\n%payment_methods%\nThanks'],
        // Horizontal rule
        ['horizontal rule', 'Above\n---\nBelow'],
        // Multi-paragraph
        ['multi-paragraph', 'First paragraph.\n\nSecond paragraph.'],
        // Mixed content
        ['mixed marks and tokens', 'Hi **%first_name%**, your *total* is **%household_total%**.'],
    ];

    for (const [label, input] of cases) {
        it('round-trips: ' + label, () => {
            const doc = plainTextToDoc(input);
            const output = docToPlainTextWithTokens(doc);
            expect(output).toBe(input);
        });
    }
});

describe('dual-format support', () => {
    it('buildInvoiceBody prefers emailMessageDocument when present', () => {
        const tiptapDoc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Hello ' },
                    { type: 'templateToken', attrs: { id: 'first_name' } },
                    { type: 'text', text: ', your total is ' },
                    { type: 'templateToken', attrs: { id: 'household_total' } },
                    { type: 'text', text: '.' },
                ]
            }]
        };
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Legacy text — should not appear',
            emailMessageDocument: tiptapDoc,
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('Hello Alice');
        expect(body).not.toContain('Legacy text');
    });

    it('buildInvoiceBody falls back to emailMessage when no document', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, {
            emailMessage: 'Hello %first_name%, legacy path.'
        });
        const body = buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(body).toContain('Hello Alice, legacy path.');
    });
});

describe('invoice template HTML rendering', () => {
    function parseHtml(html) {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = html;
        return wrapper;
    }

    const issueMembers = [
        { id: 1, name: 'John Payne', email: 'john@example.com', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 },
    ];
    const issueBills = [
        { id: 201, name: 'Annual Household Share', amount: 1069.76, billingFrequency: 'annual', members: [1] }
    ];
    const issueYear = { id: '2026', label: '2026' };
    const issueTemplateDoc = {
        type: 'doc',
        content: [
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Hello ' },
                    { type: 'templateToken', attrs: { id: 'first_name', label: 'First Name' } },
                    { type: 'text', text: ',' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'A link to your ' },
                    { type: 'templateToken', attrs: { id: 'billing_year', label: 'Billing Year' } },
                    { type: 'text', text: ' bill summary is below. Thank you for your prompt payment of ' },
                    { type: 'templateToken', attrs: { id: 'household_total', label: 'Household Total' } },
                    { type: 'text', text: '.' },
                ],
            },
            { type: 'blockToken', attrs: { id: 'share_link', label: 'Share Link' } },
            { type: 'horizontalRule' },
            { type: 'blockToken', attrs: { id: 'payment_methods', label: 'Payment Methods' } },
            { type: 'horizontalRule' },
            { type: 'paragraph', content: [{ type: 'text', text: 'Thank you,' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Nathan!' }] },
            {
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'https://nathanpayne.com',
                    marks: [{ type: 'link', attrs: { href: 'https://nathanpayne.com' } }],
                }],
            },
        ],
    };
    const issueSettings = {
        emailMessageDocument: issueTemplateDoc,
        paymentMethods: [
            { type: 'venmo', label: 'Venmo', enabled: true, handle: '', url: 'https://venmo.com/u/NathanPayne' },
            { type: 'cashapp', label: 'Cash App', enabled: true, handle: '', url: 'https://cash.app/$nathanpayne' },
            { type: 'paypal', label: 'PayPal', enabled: true, handle: '', url: 'https://paypal.me/nathanjohnpayne' },
            { type: 'apple_cash', label: 'Apple Cash', enabled: true, phone: '+12022537070' },
            { type: 'zelle', label: 'Zelle', enabled: true, email: 'nathan@nathanpayne.com', phone: '+12022537070' }
        ]
    };

    it('keeps intro copy as normal paragraphs and preserves divider structure', () => {
        const ctx = getInvoiceSummaryContext(issueMembers, issueBills, [], 1, issueYear, issueSettings);
        const html = renderInvoiceTemplate(ctx, 'https://friends-and-family-billing.web.app/share.html?token=abc');
        const root = parseHtml(html);
        const paragraphs = [...root.querySelectorAll('p')];

        expect(root.querySelectorAll('h1, h2, h3')).toHaveLength(0);
        expect(root.querySelectorAll('hr')).toHaveLength(2);
        expect(root.textContent).not.toContain('---');
        expect(paragraphs[0].textContent).toBe('Hello John,');
        expect(paragraphs[1].textContent).toBe('A link to your 2026 bill summary is below. Thank you for your prompt payment of $1069.76.');
        expect(paragraphs[0].querySelector('strong')).toBeNull();
        expect(paragraphs[1].querySelector('strong')).toBeNull();
        expect(root.querySelector('ul')).not.toBeNull();
        expect(root.textContent).toContain('Payment Options');
        expect(root.innerHTML).toContain('href="https://venmo.com/u/NathanPayne"');
    });

    it('uses the same canonical HTML for preview and sent email payloads', () => {
        const ctx = getInvoiceSummaryContext(issueMembers, issueBills, [], 1, issueYear, issueSettings);
        const shareUrl = 'https://friends-and-family-billing.web.app/share.html?token=abc';
        const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);

        expect(payload.html).toBe(renderInvoiceTemplate(ctx, shareUrl));
        expect(payload.text).toContain('Hello John,');
        expect(payload.text).toContain('Payment methods:');
        expect(payload.html).toContain('John Payne’s 2026 Annual Billing Summary');
    });
});

describe('carried from <year> on the invoice (ADR 0009, #604)', () => {
    const shareUrl = 'https://example.com/share?token=abc';
    const venmo = { id: 'pm_v', type: 'venmo', label: 'Venmo', enabled: true, handle: '@morgan' };
    const configured = { emailMessage: 'Hi %first_name%,\n\nYour household total is %household_total%.\n\n%payment_methods%\n\nThanks!', paymentMethods: [venmo] };
    const ctxFor = (id, settings = configured, seeds = invoiceSeeds, creditAdjustments = []) =>
        getInvoiceSummaryContext(invoiceMembers, invoiceBills, [], id, invoiceYear, settings, seeds, creditAdjustments);
    const lindqvistBlock = [
        'CARRIED FROM 2026',
        '- Erik: Northline Mobile went from $180 to $198 a month in July.',
        '  Your share of six months: $12.00',
        '- Erik: Harbor Cloud Storage went from $120 to $144 a year in March.',
        '  Your share of ten months: $5.00',
        '- Maja: Northline Mobile went from $180 to $198 a month in July.',
        '  Your share of six months: $12.00',
        '- Maja: Activation fee (Nov 3): $30.00',
        '- Your household’s 2026 credit: −$4.00',
        '  Pinecone Vault ended in August: −$4.00 (Erik)',
        'CARRIED TOTAL: +$55.00',
    ].join('\n');
    const allOutputs = ctx => [
        ...['text-only', 'text-link', 'full'].map(variant => buildInvoiceBody(ctx, variant, shareUrl, 'email')),
        renderInvoiceTemplate(ctx, shareUrl), buildInvoiceTemplateEmailPayload(ctx, shareUrl).markdown,
    ];

    it('exposes the share builder lines and the canonical carried total; combinedTotal is unchanged', () => {
        const ctx = ctxFor(1);
        expect(ctx.carriedItems).toEqual(buildCarriedItemsForShare(invoiceMembers, invoiceBills, invoiceSeeds, 1, [2]));
        expect(ctx.carriedTotal).toBe(55);
        expect(ctx.combinedTotal).toBe(723);
        expect(ctx.cents).toMatchObject({ G: 66800, O: 5500, invoice: 72300 });
        const none = ctxFor(5);
        expect(none.carriedItems).toBeNull();
        expect(none.carriedTotal).toBe(0);
        expect(none.combinedTotal).toBe(352);
    });

    it('Full renders the Lindqvist block between the bill tables and the payment summary', () => {
        const full = buildInvoiceBody(ctxFor(1), 'full', shareUrl, 'email');
        expect(full).toContain(lindqvistBlock);
        const blockAt = full.indexOf('CARRIED FROM 2026');
        expect(blockAt).toBeGreaterThan(full.indexOf("MAJA LINDQVIST'S BILLS:"));
        expect(blockAt).toBeLessThan(full.indexOf('ANNUAL PAYMENT SUMMARY:'));
        const summary = full.slice(full.indexOf('ANNUAL PAYMENT SUMMARY:'));
        expect(summary).toContain('  2027 bills:                    $668.00\n  Carried from 2026:             +$55.00\n  Combined Annual Total:         $723.00\n');
        expect(summary).toContain('Balance Remaining:             $723.00');
        // The Full variant states the figures in the summary, so no total sentence.
        expect(full).not.toContain('2027 total:');
    });

    it('text-only and text-link append the block after the message and before the payment methods; subject unchanged', () => {
        const ctx = ctxFor(1);
        for (const variant of ['text-only', 'text-link']) {
            const body = buildInvoiceBody(ctx, variant, shareUrl, 'email');
            expect(body).toContain(lindqvistBlock + '\n2027 total: $723.00 (2027 bills $668.00 + carried $55.00)');
            expect(body.indexOf('Your household total is $723.00.')).toBeLessThan(body.indexOf('CARRIED FROM 2026'));
            expect(body.indexOf('CARRIED TOTAL')).toBeLessThan(body.indexOf('Payment methods:'));
            if (variant === 'text-link') expect(body.indexOf('Payment methods:')).toBeLessThan(body.indexOf(shareUrl));
        }
        const withoutCarry = ctxFor(1, configured, []);
        expect(buildInvoiceSubject('2027', ctx.member, '', ctx)).toBe(buildInvoiceSubject('2027', withoutCarry.member, '', withoutCarry));
        expect(buildInvoiceSubject('2027', ctx.member, '', ctx)).toBe('Annual Billing Summary 2027—Erik Lindqvist');
    });

    it('appends the block after a message without payment methods and after the default message', () => {
        const noToken = buildInvoiceBody(ctxFor(1, { emailMessage: 'Hi %first_name%, see your total %household_total%.' }), 'text-link', shareUrl, 'email');
        expect(noToken).toMatch(/total \$723\.00\.\n\nCARRIED FROM 2026\n/);
        expect(noToken.indexOf('CARRIED TOTAL')).toBeLessThan(noToken.indexOf(shareUrl));
        for (const variant of ['text-only', 'text-link']) {
            const fallback = buildInvoiceBody(ctxFor(1, {}), variant, shareUrl, 'email');
            expect(fallback).toContain(lindqvistBlock);
        }
    });

    it('a net-credit household carries its credit with the detail on one line', () => {
        const ctx = ctxFor(3);
        expect(ctx.combinedTotal).toBe(324);
        const body = buildInvoiceBody(ctx, 'text-only', shareUrl, 'email');
        expect(body).toContain('CARRIED FROM 2026\n- Your 2026 credit: −$28.00\n  Pinecone Vault ended in August: −$6.00 (Rosa); Other 2026 overpayment: −$22.00\nCARRIED TOTAL: −$28.00');
        expect(body).toContain('2027 total: $324.00 (2027 bills $352.00 − carried $28.00)');
        expect(buildInvoiceBody(ctx, 'full', shareUrl, 'email')).toContain('  Carried from 2026:             −$28.00\n');
    });

    it('a legacy seed renders one line in every variant', () => {
        const ctx = ctxFor(4);
        expect(ctx.combinedTotal).toBe(382);
        const line = 'Carried from 2026: +$30.00.';
        for (const output of allOutputs(ctx)) {
            // Read rendered text through the DOM (HTML) and drop markdown bold markers.
            const wrapper = document.createElement('div');
            wrapper.innerHTML = output;
            const text = wrapper.textContent.split('**').join('');
            expect(text.split(line)).toHaveLength(2);
            expect(text).not.toMatch(/CARRIED (FROM|TOTAL)|Carried total/);
        }
        expect(buildInvoiceBody(ctx, 'full', shareUrl, 'email')).toContain('  Carried from 2026:             +$30.00\n');
    });

    it('a household with no carried items produces no block and an unchanged payment summary', () => {
        const ctx = ctxFor(5);
        for (const output of allOutputs(ctx)) expect(output).not.toMatch(/carried/i);
        const full = buildInvoiceBody(ctx, 'full', shareUrl, 'email');
        expect(full).toContain('ANNUAL PAYMENT SUMMARY:\n' + '='.repeat(80) + '\n  Combined Annual Total:         $352.00\n');
    });

    it('never uses administrator vocabulary in member-facing output', () => {
        for (const id of [1, 3, 4]) {
            for (const output of allOutputs(ctxFor(id))) {
                expect(output).not.toMatch(/Other adjustments|True-up|carry_opening|reconciliation|adjustment/i);
            }
        }
    });

    it('SMS bodies are unchanged by a carried balance', () => {
        for (const variant of ['text-only', 'text-link']) {
            expect(buildInvoiceBody(ctxFor(1), variant, shareUrl, 'sms')).not.toMatch(/carried/i);
        }
    });

    it('states unused incoming credit as a credit that remains, never as "not applied" (#688)', () => {
        const seeds = [{ id: 'coadj_2026_9', kind: 'carry_opening', status: 'carried_in', memberId: 9, fromYear: '2026', amount: -300,
            items: [{ sourceId: 'cadj_carry_2027_9', kind: 'credit', basis: 'credit', memberId: 9, description: 'Your 2026 credit', amount: -300,
                detail: [{ kind: 'unused', description: 'Unused 2025 credit', amount: -300 }] }] }];
        const ctx = ctxFor(9, configured, seeds);
        expect(ctx.combinedTotal).toBe(0);
        expect(ctx.carriedItems.remainingCredit).toBe(36);
        expect(ctx.carriedItems.notApplied).toBe(0);
        // The unused $36.00 is money: the invoice balance is a $36.00 credit, not $0.00.
        expect(ctx.cents).toMatchObject({ invoice: 0, N: 0, U: 3600, invoiceBalance: -3600 });
        expect(ctx.balance).toBe(-36);
        const body = buildInvoiceBody(ctx, 'text-only', shareUrl, 'email');
        expect(body).toContain('2027 total: $0.00 (2027 bills $264.00 − carried $300.00; $36.00 of the credit unused)');
        expect(body).toContain('Your 2026 credit of $300.00 covers this year; $36.00 remains as a credit that can be refunded or carried into next year.');
        expect(body).not.toMatch(/not applied this year|It will carry into next year/);
        const full = buildInvoiceBody(ctx, 'full', shareUrl, 'email');
        expect(full).toContain('  Carried from 2026:             −$300.00\n  Unused 2026 credit:            +$36.00\n  Combined Annual Total:         $0.00\n');
        expect(full).toContain('  Balance Remaining:             $-36.00\n');
        expect(full).not.toContain('Not applied this year');
        expect(full).toContain('$36.00 remains as a credit');
    });

    it('offers no contradictory figure once the unused credit is refunded: balance $0.00 and nothing "remains" (#688)', () => {
        const seeds = [{ id: 'coadj_2026_9', kind: 'carry_opening', status: 'carried_in', memberId: 9, fromYear: '2026', amount: -300 }];
        const refund = [{ id: 'refund-36', memberId: 9, type: 'refund', amount: 36, status: 'recorded' }];
        const ctx = ctxFor(9, configured, seeds, refund);
        expect(ctx.cents).toMatchObject({ invoice: 0, R: 3600, N: -3600, U: 3600, invoiceBalance: 0 });
        expect(ctx.carriedItems.remainingCredit).toBe(0);
        const full = buildInvoiceBody(ctx, 'full', shareUrl, 'email');
        expect(full).toContain('  Unused 2026 credit:            +$36.00\n  Combined Annual Total:         $0.00\n');
        expect(full).toContain('  Refunded:                      $36.00\n  Balance Remaining:             $0.00\n');
        expect(full).not.toMatch(/remains as a credit/);
        // A partial refund leaves exactly the rest.
        const partial = ctxFor(9, configured, seeds, [{ ...refund[0], amount: 10 }]);
        expect(partial.carriedItems.remainingCredit).toBe(26);
        expect(partial.balance).toBe(-26);
    });

    it('promises only the Credit the board shows when a billed charge takes part of the unused credit (#688, fixture 10h)', () => {
        const seeds = [{ id: 'coadj_2026_9', kind: 'carry_opening', status: 'carried_in', memberId: 9, fromYear: '2026', amount: -300,
            items: [{ sourceId: 'cadj_carry_2027_9', kind: 'credit', basis: 'credit', memberId: 9, description: 'Your 2026 credit', amount: -300, detail: [{ kind: 'remainder', description: 'Other 2026 overpayment', amount: -300 }] }] },
            { id: 'billed', kind: 'usage_charge', status: 'billed', memberId: 9, amount: 30, description: 'Roaming' }];
        const ctx = ctxFor(9, configured, seeds);
        // B stays outside the ordinary invoice balance, but the sentence states the refundable Credit.
        expect(ctx.cents).toMatchObject({ U: 3600, B: 3000, credit: 600, invoiceBalance: -3600 });
        expect(ctx.carriedItems).toMatchObject({ unusedCredit: 36, remainingCredit: 6 });
        expect(buildInvoiceBody(ctx, 'text-only', shareUrl, 'email')).toContain('$6.00 remains as a credit that can be refunded or carried into next year.');
    });

    it('a Service Credit excess is still "not applied" and never becomes a credit (#688, fixture 10l)', () => {
        const seeds = [{ id: 'coadj_2026_9', kind: 'carry_opening', status: 'carried_in', memberId: 9, fromYear: '2026', amount: -20 },
            { id: 'sc_big', kind: 'service_credit', status: 'active', memberId: 9, billId: 'x', reason: 'Outage', amount: 364 }];
        const ctx = ctxFor(9, configured, seeds);
        expect(ctx.carriedItems).toMatchObject({ notApplied: 100, remainingCredit: 20 });
        expect(ctx.cents).toMatchObject({ U: 2000, invoiceBalance: -2000 });
        const full = buildInvoiceBody(ctx, 'full', shareUrl, 'email');
        expect(full).toContain('  Not applied this year:         +$100.00\n  Unused 2026 credit:            +$20.00\n  Combined Annual Total:         $0.00\n');
    });

    it('lists a Service Credit in the summary so the arithmetic reconciles', () => {
        const seeds = [lindqvistSeed, { id: 'sc1', kind: 'service_credit', status: 'active', memberId: 1, billId: 'northline', billName: 'Northline Mobile', reason: 'Outage', amount: 10 }];
        const ctx = ctxFor(1, configured, seeds);
        expect(ctx.combinedTotal).toBe(713);
        expect(buildInvoiceBody(ctx, 'text-only', shareUrl, 'email')).toContain('2027 total: $713.00 (2027 bills $668.00 − service credits $10.00 + carried $55.00)');
        expect(buildInvoiceBody(ctx, 'full', shareUrl, 'email')).toContain('  Service credits:               −$10.00\n  Carried from 2026:             +$55.00\n  Combined Annual Total:         $713.00\n');
    });

    it('places the HTML block after the message and before Payment Options, escaping snapshot text', () => {
        const root = document.createElement('div');
        root.innerHTML = renderInvoiceTemplate(ctxFor(1), shareUrl);
        const text = root.textContent;
        expect(text.indexOf('Your household total is $723.00.')).toBeLessThan(text.indexOf('Carried from 2026'));
        expect(text.indexOf('Carried total: +$55.00')).toBeLessThan(text.indexOf('Payment Options'));
        document.body.appendChild(root);
        const items = within(within(root).getAllByRole('list')[0]).getAllByRole('listitem');
        expect(items.map(li => li.textContent)).toEqual([
            'Erik · Northline Mobile went from $180 to $198 a month in July. Your share of six months: $12.00',
            'Erik · Harbor Cloud Storage went from $120 to $144 a year in March. Your share of ten months: $5.00',
            'Maja · Northline Mobile went from $180 to $198 a month in July. Your share of six months: $12.00',
            'Maja · Activation fee (Nov 3): $30.00',
            'Your household’s 2026 credit: −$4.00Pinecone Vault ended in August: −$4.00 (Erik)',
        ]);
        root.remove();
        expect(text).toContain('Carried total: +$55.00 · 2027 total: $723.00 (2027 bills $668.00 + carried $55.00)');

        const hostile = { ...lindqvistSeed, items: lindqvistSeed.items.map((item, i) => i === 3 ? { ...item, description: '<img src=x onerror=1> fee' } : item) };
        const html = renderInvoiceTemplate(ctxFor(1, configured, [hostile]), shareUrl);
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img src=x onerror=1&gt; fee');

        const appended = document.createElement('div');
        appended.innerHTML = renderInvoiceTemplate(ctxFor(1, { emailMessage: 'Hello %first_name%.' }), shareUrl);
        expect(appended.textContent.indexOf('Hello Erik.')).toBe(0);
        expect(appended.textContent).toContain('Carried from 2026');
    });

    it('derives what remains from canonical cents at a bill-split rounding boundary', () => {
        const members = [{ id: 1, name: 'Ana Ruiz', email: 'ana@example.com', linkedMembers: [] }, { id: 2, name: 'Ben Ruiz', email: '', linkedMembers: [] }];
        const bills = [{ id: 'b', name: 'Backup', amount: 4.27, billingFrequency: 'annual', members: [1, 2] }];
        const seeds = [{ id: 'seed_1', kind: 'carry_opening', status: 'carried_in', memberId: 1, fromYear: '2026', amount: -100,
            items: [{ sourceId: 'cadj_carry_2027_1', kind: 'credit', basis: 'credit', memberId: 1, description: 'Your 2026 credit', amount: -100,
                detail: [{ kind: 'unused', description: 'Unused 2025 credit', amount: -100 }] }] }];
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, invoiceYear, configured, seeds, []);
        const unusedCents = Math.max(0, -ctx.cents.O - Math.max(0, ctx.cents.G - ctx.cents.S + Math.max(0, ctx.cents.O)));
        expect(unusedCents).toBe(9786); // the share builder's independent rounding says 9787
        expect(ctx.carriedItems.remainingCredit).toBe(unusedCents / 100);
        expect(ctx.cents.U).toBe(unusedCents);
        expect(ctx.carriedItems.notApplied).toBe(0);
        const remains = '$' + (unusedCents / 100).toFixed(2);
        const body = buildInvoiceBody(ctx, 'text-only', shareUrl, 'email');
        expect(body).toContain('; ' + remains + ' of the credit unused)');
        expect(body).toContain(remains + ' remains as a credit that can be refunded or carried into next year.');
        expect(buildInvoiceBody(ctx, 'full', shareUrl, 'email')).toContain('  Unused 2026 credit:            +' + remains + '\n');
    });

    it('renders the allocated cents of sub-cent items, so the lines conserve the carried total', () => {
        const seeds = [{ id: 'seed_subcent', kind: 'carry_opening', status: 'carried_in', memberId: 5, fromYear: '2026', amount: 0.01,
            items: [
                { sourceId: 'uc_a', kind: 'usage_charge', basis: 'member', memberId: 5, description: 'Fee A', amount: 0.005 },
                { sourceId: 'uc_b', kind: 'usage_charge', basis: 'member', memberId: 5, description: 'Fee B', amount: 0.005 },
            ] }];
        const ctx = ctxFor(5, configured, seeds);
        expect(ctx.ok).toBe(true);
        const amounts = ctx.carriedItems.items.map(item => item.amount);
        expect(amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0)).toBe(1);
        expect(amounts.every(amount => Number.isInteger(Math.round(amount * 100)) && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-9)).toBe(true);
        const full = buildInvoiceBody(ctx, 'full', shareUrl, 'email');
        expect(full.match(/Fee [AB]: \$0\.01/g)).toHaveLength(1);
        expect(full.match(/Fee [AB]: \$0\.00/g)).toHaveLength(1);
        expect(full).toContain('CARRIED TOTAL: +$0.01');
    });

    it('rejects a context whose carried total disagrees with canonical O', () => {
        const ctx = ctxFor(1);
        expect(buildInvoiceBodyResult({ ...ctx, carriedTotal: 50 }, 'full', shareUrl, 'email')).toEqual({ ok: false, kind: 'financial-unavailable', householdId: 1 });
        expect(buildInvoiceBodyResult({ ...ctx, carriedItems: { ...ctx.carriedItems, items: [{ amount: NaN }] } }, 'full', shareUrl, 'email').ok).toBe(false);
    });
});

// What the owner typed as `[text]()` reaches every output; only a link to
// %share_link% is dropped when there is no share URL (#450).
describe('empty link targets in invoice output (#450)', () => {
    const SHARE_URL = 'https://example.com/share/abc123';
    const literal = 'Open [Portal]() now';
    const sources = [
        ['plain emailMessage', (text) => ({ emailMessage: text })],
        ['stored document', (text) => ({ emailMessage: text, emailMessageDocument: plainTextToDoc(text) })],
    ];
    const outputs = (settings, shareUrl) => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, settings);
        const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
        const textOf = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent;
        return {
            preview: textOf(payload.html),
            testEmail: textOf(simpleMarkdownToHtml(payload.markdown)),
            body: buildInvoiceBody(ctx, 'text-only', shareUrl, 'email'),
        };
    };

    describe.each(sources)('from a %s', (_name, settingsFor) => {
        it.each([['with', SHARE_URL], ['without', '']])('keeps [Portal]() literal %s a share URL', (_label, shareUrl) => {
            const result = outputs(settingsFor(literal), shareUrl);
            expect(result.preview).toContain(literal);
            expect(result.testEmail).toContain(literal);
            expect(result.body).toContain(literal);
        });

        it.each([
            '[Pay online](%share_link%)',
            '[Pay online]( %share_link% )',
            '[%share_link%](%share_link%)',
        ])('drops %s, but not [Portal](), without a share URL', (shareLinkForm) => {
            const result = outputs(settingsFor(literal + ' ' + shareLinkForm + ' end'), '');
            for (const sent of [result.testEmail, result.body]) {
                expect(sent).toContain(literal + '  end');
                expect(sent).not.toContain('Pay online');
                expect(sent).not.toContain('\\');
            }
        });
    });

    it('scans a long run of unclosed brackets in linear time', () => {
        const ctx = getInvoiceSummaryContext(members, bills, [], 1, year, { emailMessage: '['.repeat(100000) });
        const started = Date.now();
        buildInvoiceBody(ctx, 'text-only', '', 'email');
        expect(Date.now() - started).toBeLessThan(1000);
    });
});
