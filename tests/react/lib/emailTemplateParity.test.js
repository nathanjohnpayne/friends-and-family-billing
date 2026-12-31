// @vitest-environment node
/**
 * Test-email parity: the "Send test email" action queues the template's
 * markdown serialization, and the processMailQueue Cloud Function renders it
 * to HTML with simpleMarkdownToHtml. That server rendering must carry the same
 * rich-text semantics as the client preview (renderInvoiceTemplate) for every
 * construct the template serializer emits: bold, italic, bold+italic, links,
 * bullet lists, ordered lists, blockquotes, horizontal rules, the share-link
 * token and the payment-methods block.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { getInvoiceSummaryContext as getInvoiceSummaryContextResult, buildInvoiceTemplateEmailPayload, buildInvoiceBody } from '@/lib/invoice.js';
import { invoiceMembers, invoiceBills, invoiceSeeds, invoiceYear, lindqvistSeed } from '../helpers/carriedInvoiceFixture.js';
function getInvoiceSummaryContext(members, bills, payments, id, year, settings, owed = [], refunds = []) {
    return getInvoiceSummaryContextResult(members, bills, payments, id, year, settings, owed, refunds);
}

const require = createRequire(import.meta.url);
const { simpleMarkdownToHtml, markdownToPlainText } = require('../../../functions/index.js')._testHelpers;

const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
const para = (...content) => ({ type: 'paragraph', content });
const item = (...content) => ({ type: 'listItem', content: [para(...content)] });

const templateDoc = {
    type: 'doc',
    content: [
        para(text('Hi '), { type: 'templateToken', attrs: { id: 'first_name' } }, text(',')),
        para(
            text('This year is '), text('important', [{ type: 'bold' }]),
            text(' and '), text('gentle', [{ type: 'italic' }]),
            text(' and '), text('both', [{ type: 'bold' }, { type: 'italic' }]),
            text('. See '), text('our site', [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }]), text('.'),
        ),
        { type: 'orderedList', content: [item(text('Review the total')), item(text('Pay by '), text('June', [{ type: 'italic' }]))] },
        { type: 'bulletList', content: [item(text('Internet')), item(text('Streaming'))] },
        { type: 'blockquote', content: [para(text('Thanks for being on the plan.')), para(text('Questions? Just reply.'))] },
        { type: 'horizontalRule' },
        para(text('Summary: '), { type: 'templateToken', attrs: { id: 'share_link' } }),
        { type: 'blockToken', attrs: { id: 'payment_methods' } },
        para(text('Total <due>: '), { type: 'templateToken', attrs: { id: 'household_total' } }),
        // Literal text that looks like markdown must stay literal (no em/list/quote/rule).
        para(text('Split 2*3*4 ways, see [note] and C:\\path')),
        para(text('- not a list')),
        para(text('> not a quote')),
        para(text('1. not an ordered item')),
        para(text('---')),
        para(text('# not a heading')),
    ],
};

const familyMembers = [{ id: 1, name: 'Alice Smith', email: 'alice@example.com', linkedMembers: [] }];
const bills = [{ id: 10, name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1] }];
const settings = {
    emailMessageDocument: templateDoc,
    paymentMethods: [
        { id: 'pm1', type: 'venmo', label: 'Venmo', enabled: true, handle: '@alice-pay', url: 'https://venmo.com/u/alice-pay', instructions: 'Add a *memo* [ref]' },
        { id: 'pm2', type: 'zelle', label: 'Zelle', enabled: true, email: 'pay@example.com' },
    ],
};
const shareUrl = 'https://friends-and-family-billing.web.app/share?token=' + 'a'.repeat(64);

function semantics(html) {
    const d = new JSDOM('<body>' + html + '</body>').window.document;
    const norm = s => s.replace(/\s+/g, ' ').trim();
    const texts = sel => [...d.querySelectorAll(sel)].map(e => norm(e.textContent));
    return {
        strong: texts('strong'),
        em: texts('em'),
        ol: texts('ol > li'),
        ul: texts('ul > li'),
        blockquote: texts('blockquote p'),
        links: [...d.querySelectorAll('a')].map(a => [norm(a.textContent), a.getAttribute('href')]),
        hr: d.querySelectorAll('hr').length,
        scripts: d.querySelectorAll('script, due').length,
        fullText: norm(d.body.textContent),
    };
}

describe('test email server rendering matches the client preview', () => {
    const ctx = getInvoiceSummaryContext(familyMembers, bills, [], 1, { id: '2026', label: '2026' }, settings);
    const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
    const client = semantics(payload.html);
    const server = semantics(simpleMarkdownToHtml(payload.markdown));

    it('keeps bold and italic spans (including bold+italic)', () => {
        expect(server.em).toEqual(client.em);
        expect(server.strong).toEqual(client.strong);
        expect(server.em).toEqual(expect.arrayContaining(['gentle', 'both', 'June']));
    });

    it('keeps ordered and bullet list items (including the payment-methods list)', () => {
        expect(server.ol).toEqual(client.ol);
        expect(server.ol).toEqual(['Review the total', 'Pay by June']);
        expect(server.ul).toEqual(client.ul);
    });

    it('keeps blockquote paragraphs', () => {
        expect(server.blockquote).toEqual(client.blockquote);
        expect(server.blockquote).toEqual(['Thanks for being on the plan.', 'Questions? Just reply.']);
    });

    it('keeps links (named share link, marked link, payment URL) with the same hrefs', () => {
        expect(server.links).toEqual(client.links);
    });

    it('keeps horizontal rules and escapes template text', () => {
        expect(server.hr).toBe(client.hr);
        expect(server.hr).toBe(1);
        expect(server.scripts).toBe(0);
        expect(server.fullText).toContain('Total <due>: $1200.00');
        expect(client.fullText).toContain('Total <due>: $1200.00');
    });
});

describe('literal template text stays literal in the server rendering', () => {
    const ctx = getInvoiceSummaryContext(familyMembers, bills, [], 1, { id: '2026', label: '2026' }, settings);
    const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
    const serverHtml = simpleMarkdownToHtml(payload.markdown);
    const client = semantics(payload.html);
    const server = semantics(serverHtml);

    it('shows markdown-looking characters verbatim, matching the preview text', () => {
        for (const literal of [
            'Split 2*3*4 ways, see [note] and C:\\path',
            '- not a list',
            '> not a quote',
            '1. not an ordered item',
            '# not a heading',
            'Add a *memo* [ref]',
        ]) {
            expect(client.fullText).toContain(literal);
            expect(server.fullText).toContain(literal);
        }
        expect(serverHtml).toMatch(/(^|>|\n)---(<br>|\n|$)/);
    });

    it('adds no structure the preview does not have', () => {
        expect(server.em).toEqual(client.em);
        expect(server.ol).toEqual(client.ol);
        expect(server.ul).toEqual(client.ul);
        expect(server.blockquote).toEqual(client.blockquote);
        expect(server.hr).toBe(client.hr);
    });
});

describe('plain-text alternative of the test email', () => {
    const ctx = getInvoiceSummaryContext(familyMembers, bills, [], 1, { id: '2026', label: '2026' }, settings);
    const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
    const plain = markdownToPlainText(payload.markdown);

    it('contains no markdown syntax or escape backslashes', () => {
        expect(plain).not.toContain('**');
        expect(plain).not.toMatch(/\]\(/);
        expect(plain).not.toMatch(/\\[*[\]\-.>#=]/);
        expect(plain).not.toMatch(/^## /m);
    });

    it('keeps the words, literal text and link targets', () => {
        for (const literal of ['important', 'gentle', 'both', 'Split 2*3*4 ways, see [note] and C:\\path', '- not a list', 'Add a *memo* [ref]']) {
            expect(plain).toContain(literal);
        }
        expect(plain).toContain('our site (https://example.com/?a=1&b=2)');
        expect(plain).toContain('Alice Smith\u2019s 2026 Annual Billing Summary (' + shareUrl + ')');
    });
});

describe('carried block parity: preview, test email and sent email (#604)', () => {
    const carriedSettings = { ...settings, emailMessageDocument: {
        type: 'doc', content: [
            para(text('Hi '), { type: 'templateToken', attrs: { id: 'first_name' } }, text(',')),
            para(text('Your household total is '), { type: 'templateToken', attrs: { id: 'household_total' } }, text('.')),
            { type: 'blockToken', attrs: { id: 'payment_methods' } },
            para(text('Thanks!')),
        ] } };
    const lindqvist = getInvoiceSummaryContext(invoiceMembers, invoiceBills, [], 1, invoiceYear, carriedSettings, invoiceSeeds);
    const listItems = html => [...new JSDOM('<body>' + html + '</body>').window.document.querySelectorAll('ul')][0];

    it('the server rendering of the test email shows the preview block line for line', () => {
        const payload = buildInvoiceTemplateEmailPayload(lindqvist, shareUrl);
        const client = semantics(payload.html);
        const server = semantics(simpleMarkdownToHtml(payload.markdown));
        expect(server.ul).toEqual(client.ul);
        expect(server.strong).toEqual(client.strong);
        expect(client.ul.slice(0, 5)).toEqual([
            'Erik · Northline Mobile went from $180 to $198 a month in July. Your share of six months: $12.00',
            'Erik · Harbor Cloud Storage went from $120 to $144 a year in March. Your share of ten months: $5.00',
            'Maja · Northline Mobile went from $180 to $198 a month in July. Your share of six months: $12.00',
            'Maja · Activation fee (Nov 3): $30.00',
            'Your household’s 2026 credit: −$4.00Pinecone Vault ended in August: −$4.00 (Erik)',
        ]);
        expect(client.strong).toEqual(expect.arrayContaining(['Carried total: +$55.00']));
        for (const rendered of [client, server]) {
            expect(rendered.fullText).toContain('Carried total: +$55.00 · 2027 total: $723.00 (2027 bills $668.00 + carried $55.00)');
            expect(rendered.fullText.indexOf('Carried from 2026')).toBeLessThan(rendered.fullText.indexOf('Payment Options'));
        }
        expect(markdownToPlainText(payload.markdown)).toContain('Carried total: +$55.00');
    });

    it('every sent email variant renders the same item lines as the preview', () => {
        // The sent body names the member with ": " and puts the share on a
        // continuation line (<br> on the server); only those separators differ.
        const previewItems = [...listItems(buildInvoiceTemplateEmailPayload(lindqvist, shareUrl).html).querySelectorAll('li')]
            .map(li => li.textContent.replace(/ · /, ': ').replace(/\. Your share/, '.Your share'));
        for (const variant of ['text-only', 'text-link', 'full']) {
            const sent = buildInvoiceBody(lindqvist, variant, shareUrl, 'email');
            const items = [...listItems(simpleMarkdownToHtml(sent.value)).querySelectorAll('li')].map(li => li.textContent);
            expect(items).toEqual(previewItems);
        }
    });

    it('keeps markdown-looking snapshot text literal on the server', () => {
        const seed = { ...lindqvistSeed, items: lindqvistSeed.items.map((item, i) => i === 3 ? { ...item, description: 'Fee *2* [x]' } : item) };
        const ctx = getInvoiceSummaryContext(invoiceMembers, invoiceBills, [], 1, invoiceYear, carriedSettings, [seed]);
        const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
        const server = semantics(simpleMarkdownToHtml(payload.markdown));
        expect(server.em).toEqual([]);
        expect(server.fullText).toContain('Maja · Fee *2* [x]: $30.00');
    });
});

describe('simpleMarkdownToHtml escaping', () => {
    it('escapes HTML inside italic, list, ordered-list and blockquote content', () => {
        const html = simpleMarkdownToHtml('*<img src=x onerror=1>*\n- <script>x</script>\n1. <b>y</b>\n> <iframe>');
        expect(html).not.toMatch(/<(img|script|b|iframe)[\s>]/i);
        expect(html).toContain('<em>&lt;img src=x onerror=1&gt;</em>');
        expect(html).toContain('<ol><li>&lt;b&gt;y&lt;/b&gt;</li></ol>');
        expect(html).toContain('<blockquote><p>&lt;iframe&gt;</p></blockquote>');
    });

    it('does not italicize spaced asterisks and drops unsafe link protocols', () => {
        expect(simpleMarkdownToHtml('2 * 3 * 4')).toBe('2 * 3 * 4');
        expect(simpleMarkdownToHtml('[x](javascript:alert(1))')).not.toContain('href');
    });
});

describe('balanced parentheses in link URLs (#470)', () => {
    const wiki = 'https://en.wikipedia.org/wiki/Function_(mathematics)';

    it('keeps the whole URL in the HTML href and the plain text', () => {
        expect(semantics(simpleMarkdownToHtml('[f](' + wiki + ')')).links).toEqual([['f', wiki]]);
        expect(markdownToPlainText('[f](' + wiki + ')')).toBe('f (' + wiki + ')');
        expect(markdownToPlainText('[' + wiki + '](' + wiki + ')')).toBe(wiki);
    });

    it('keeps &, _ and a single * in a parenthesized URL', () => {
        const url = 'https://example.com/a_b_(c*d)?x=1&y_(z)=2';
        expect(semantics(simpleMarkdownToHtml('[q](' + url + ')')).links).toEqual([['q', url]]);
        expect(markdownToPlainText('[q](' + url + ')')).toBe('q (' + url + ')');
    });

    it('ends the destination at the link’s own closing parenthesis', () => {
        const source = '[a](https://x.test) (note) and [b](https://y.test/(1)) (more)';
        const server = semantics(simpleMarkdownToHtml(source));
        expect(server.links).toEqual([['a', 'https://x.test'], ['b', 'https://y.test/(1)']]);
        expect(server.fullText).toBe('a (note) and b (more)');
        expect(markdownToPlainText(source)).toBe('a (https://x.test) (note) and b (https://y.test/(1)) (more)');
    });

    it('still drops unsafe protocols and leaves an empty destination literal', () => {
        expect(simpleMarkdownToHtml('[x](javascript:alert(1))')).toBe('x');
        expect(simpleMarkdownToHtml('[x]()')).toBe('[x]()');
        expect(markdownToPlainText('[x]()')).toBe('[x]()');
    });

    it('still finds a link after a failed link start', () => {
        const source = '[a](see [b](https://x.test) and [] [c](https://y.test)';
        expect(semantics(simpleMarkdownToHtml(source)).links).toEqual([['b', 'https://x.test'], ['c', 'https://y.test']]);
        // An empty label is not a link, so it must not swallow one in its "(…)".
        expect(markdownToPlainText('[](see [d](https://z.test))')).toBe('[](see d (https://z.test))');
    });

    // The mail body cap in firestore.rules is 100000 characters.
    it.each([
        ['unclosed [', '['.repeat(100000)],
        ['repeated []', '[]'.repeat(50000)],
        ['unclosed [ before a long destination', '['.repeat(50000) + '](' + '%'.repeat(50000)],
        ['repeated [a](', '[a]('.repeat(25000)],
        ['unclosed (', '[a](' + '('.repeat(100000)],
        ['unclosed destination of () pairs', '[a](' + '()'.repeat(50000)],
    ])('matches links in bounded time: %s', (_, source) => {
        const started = Date.now();
        simpleMarkdownToHtml(source);
        markdownToPlainText(source);
        expect(Date.now() - started).toBeLessThan(1000);
    });
});

describe('billing-year label in the test email (#470)', () => {
    const label = '2026 *draft* [v2]';
    const doc = { type: 'doc', content: [
        para(text('Year: '), { type: 'templateToken', attrs: { id: 'billing_year' } }, text('.')),
        para(text('Summary: '), { type: 'templateToken', attrs: { id: 'share_link' } }),
    ] };
    const ctx = getInvoiceSummaryContext(familyMembers, bills, [], 1, { id: '2026', label }, { ...settings, emailMessageDocument: doc });
    const payload = buildInvoiceTemplateEmailPayload(ctx, shareUrl);
    const linkText = 'Alice Smith\u2019s ' + label + ' Annual Billing Summary';

    it('shows the label literally for %billing_year% and the share-link label', () => {
        const server = semantics(simpleMarkdownToHtml(payload.markdown));
        expect(server.fullText).toContain('Year: ' + label + '.');
        expect(server.links).toEqual([[linkText, shareUrl]]);
        expect(server.em).toEqual([]);
        expect(markdownToPlainText(payload.markdown)).toContain('Year: ' + label + '.');
    });

    it('adds no escapes outside markdown mode', () => {
        const sent = buildInvoiceBody(ctx, 'text-only', shareUrl, 'email');
        expect(sent.value).toContain('Year: ' + label + '.');
        expect(sent.value).not.toContain('\\');
    });
});
