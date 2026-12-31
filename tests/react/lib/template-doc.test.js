import { describe, it, expect } from 'vitest';
import { plainTextToDoc, docToPlainTextWithTokens, escapeMarkdownInline, escapeMarkdownLineStart } from '../../../src/lib/template-doc.js';

/**
 * Link-target parsing. The regression these cover is CodeQL js/redos alert #1
 * on `applyLinks`: the target group used to be `(?:[^()]*|\([^()]*\))*`, whose
 * first alternative can match the empty string. That gives the engine
 * exponentially many ways to divide the same run of characters, so an
 * UNCLOSED target backtracks through all of them before failing.
 */

function firstLinkMark(doc) {
    for (const block of doc.content ?? []) {
        for (const node of block.content ?? []) {
            const link = (node.marks ?? []).find((m) => m.type === 'link');
            if (link) return { text: node.text, href: link.attrs.href };
        }
    }
    return null;
}

describe('plainTextToDoc link parsing', () => {
    it('parses a plain link', () => {
        expect(firstLinkMark(plainTextToDoc('see [the invoice](https://example.com/i/1)')))
            .toEqual({ text: 'the invoice', href: 'https://example.com/i/1' });
    });

    it('keeps one level of balanced parentheses in the target', () => {
        expect(firstLinkMark(plainTextToDoc('[ref](https://example.com/p_(v))')))
            .toEqual({ text: 'ref', href: 'https://example.com/p_(v)' });
    });

    // A destination-less link mark could not be serialized, so the parser does
    // not mint one: what is saved is what comes back (#450).
    it.each([
        '[nowhere]()',
        '**[nowhere]()**',
        '*[nowhere]()*',
        '***[nowhere]()***',
        '[a]()[b]() [c]()',
        '[a]()(b)',
    ])('keeps the empty target in %s as literal text through a round trip', (source) => {
        const doc = plainTextToDoc(source);
        expect(firstLinkMark(doc)).toBeNull();
        expect(doc.content[0].content).toHaveLength(1);
        expect(docToPlainTextWithTokens(doc)).toBe(source);
    });

    it('still parses a link that follows an empty target', () => {
        const source = '[a]() and [b](https://x.test)';
        const doc = plainTextToDoc(source);
        expect(doc.content[0].content.map((n) => n.text)).toEqual(['[a]() and ', 'b']);
        expect(firstLinkMark(doc)).toEqual({ text: 'b', href: 'https://x.test' });
        expect(docToPlainTextWithTokens(doc)).toBe(source);
    });

    it('treats an empty parenthesis pair as a non-empty target', () => {
        expect(firstLinkMark(plainTextToDoc('[a](())'))).toEqual({ text: 'a', href: '()' });
    });

    it('leaves an unclosed target as plain text', () => {
        expect(firstLinkMark(plainTextToDoc('[nope](https://example.com'))).toBeNull();
    });

    it('round-trips a link through docToPlainTextWithTokens', () => {
        const source = 'pay [here](https://example.com/pay) today';
        expect(docToPlainTextWithTokens(plainTextToDoc(source))).toContain('[here](https://example.com/pay)');
    });

    /**
     * The guard. `%` repeated 28 times after an unclosed `(` is the shape CodeQL
     * named, and the length is chosen deliberately: the old pattern needs ~3.3s
     * for it and the current one ~0ms, so the budget below fails in seconds
     * rather than hanging the suite. Exponential growth makes the length the
     * whole story -- 30 characters already costs the old pattern ~13s and 2000
     * would never return -- so any regression trips this with a margin of
     * thousands, not percent.
     */
    it('parses an unclosed link target without exponential backtracking', () => {
        const pathological = `[x](${'%'.repeat(28)}`;
        const started = Date.now();
        const doc = plainTextToDoc(pathological);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(firstLinkMark(doc)).toBeNull();
    });
});

describe('docToPlainTextWithTokens escapeMarkdown mode', () => {
    const t = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
    const doc = {
        type: 'doc',
        content: [
            { type: 'paragraph', content: [t('2*3 [x] a\\b '), t('bold', [{ type: 'bold' }]), t(' '), t('site', [{ type: 'link', attrs: { href: 'https://example.com' } }])] },
            { type: 'paragraph', content: [t('- no list')] },
            { type: 'paragraph', content: [t('---')] },
            { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [t('item *1*')] }] }] },
        ],
    };

    it('escapes literal text but keeps the serializer\'s own syntax', () => {
        expect(docToPlainTextWithTokens(doc, { escapeMarkdown: true })).toBe(
            '2\\*3 \\[x\\] a\\\\b **bold** [site](https://example.com)\n\\- no list\n\\---\n- item \\*1\\*'
        );
    });

    it('is unchanged when escapeMarkdown is off (saved templates, plain-text bodies)', () => {
        expect(docToPlainTextWithTokens(doc)).toBe('2*3 [x] a\\b **bold** [site](https://example.com)\n- no list\n---\n- item *1*');
    });

    it('escapes inline specials and block-starting line prefixes', () => {
        expect(escapeMarkdownInline('a*b[c]\\d')).toBe('a\\*b\\[c\\]\\\\d');
        expect(escapeMarkdownLineStart('> q')).toBe('\\> q');
        expect(escapeMarkdownLineStart('12. x')).toBe('12\\. x');
        expect(escapeMarkdownLineStart('## h')).toBe('\\## h');
        expect(escapeMarkdownLineStart('===')).toBe('\\===');
        expect(escapeMarkdownLineStart('plain text')).toBe('plain text');
    });
});
