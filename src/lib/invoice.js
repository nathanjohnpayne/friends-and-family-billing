/**
 * Invoice helpers — extracted from legacy main.js for React consumption.
 * Pure functions, no DOM or global state dependencies.
 */
import { calculateAnnualSummary } from './calculations.js';
import { getHouseholdFinancialAvailability } from './financial-availability.js';
import { projectHouseholdDisplay, financialUnavailable } from './financial-display.js';
import { snapshotDollars } from './household-money.js';
import { MoneyIntegrityError } from './money.js';
import { escapeHtml } from './formatting.js';
import { buildCarriedItemsForShare } from './share.js';

/**
 * Build a scoped ordinary invoice from complete raw source; B stays separate.
 * carriedItems is the share page's member-safe projection of the household's
 * carry_opening seeds (ADR 0009), or null when nothing carries; carriedTotal is
 * the canonical opening balance O, already folded into combinedTotal.
 */
export function getInvoiceSummaryContext(familyMembers, bills, payments, memberId, activeYear, settings, owedAdjustments, creditAdjustments) {
    const source = { familyMembers, bills, payments, creditAdjustments, owedAdjustments };
    const member = Array.isArray(familyMembers) ? familyMembers.find(m => m.id === memberId) : null;
    if (!member || !getHouseholdFinancialAvailability(source, memberId).available) return financialUnavailable(member?.id ?? null);
    // Ordinary invoice reopening is deliberately null, independent of board context.
    const projection = projectHouseholdDisplay(source, member);
    if (!projection.ok) return projection;
    const summary = calculateAnnualSummary(familyMembers, bills);
    const memberData = summary[memberId];
    const linkedMembersData = (member.linkedMembers || []).map(id => summary[id]).filter(Boolean);
    const combinedTotal = projection.invoice, payment = projection.P, refunded = projection.R, balance = projection.invoiceBalance;
    const currentYear = activeYear ? (activeYear.label || activeYear.id) : String(new Date().getFullYear());
    const firstName = member.name.split(' ')[0];
    const amountStr = balance > 0 ? '$' + balance.toFixed(2) : '$' + combinedTotal.toFixed(2);
    const amountLabel = balance > 0 && payment > 0 ? 'remaining balance' : 'total';
    const numMembers = 1 + (member.linkedMembers || []).length;
    // Same gate as the share payload: absent when no seed carries anything.
    const carried = buildCarriedItemsForShare(familyMembers, bills,
        withAllocatedOpening(owedAdjustments || [], projection.rows?.opening || []), member.id, member.linkedMembers || []);
    // notApplied is what else the owed floor hides: the forfeited Service Credit
    // excess (plus a remainder a pre-#688 rollover already carried away), never
    // the unused credit U. remainingCredit is the part of the household's Credit
    // that is unused carried-in money, min(U, credit) (#688): the settlement Credit,
    // so a refund or an unpaid billed charge lowers it and the sentence never
    // promises more than Record Refund offers.
    const { G, S, O, U, credit } = projection.cents;
    const carriedItems = carried.total !== 0 || carried.items.length > 0 ? { ...carried, total: projection.O,
        notApplied: (Math.max(0, -(G - S + O)) - U) / 100,
        remainingCredit: Math.min(U, credit) / 100, unusedCredit: U / 100 } : null;
    return { ok: true, householdId: member.id, cents: projection.cents, member, firstName, combinedTotal, payment, refunded,
        balance, amountStr, amountLabel, currentYear, linkedMembersData, memberData, numMembers, settings: settings || {},
        carriedItems, carriedTotal: projection.O };
}

/**
 * Replace the household's seed, item and detail amounts with the cents the
 * canonical projection allocated to them (ADR 0010), so the share builder's
 * lines conserve O exactly even when raw snapshot amounts carry sub-cent parts.
 * Rows keep source order: seeds match by id, items and detail by position.
 */
function withAllocatedOpening(owedAdjustments, openingRows) {
    const bySeed = new Map(openingRows.map(row => [row.id, row]));
    const dollarsOf = row => row.cents / 100;
    return owedAdjustments.map(record => {
        const row = record && record.kind === 'carry_opening' ? bySeed.get(String(record.id)) : null;
        if (!row) return record;
        const items = Array.isArray(record.items) && Array.isArray(row.items) && row.items.length === record.items.length
            ? record.items.map((item, i) => {
                const itemRow = row.items[i];
                const detail = Array.isArray(item?.detail) && Array.isArray(itemRow.detail) && itemRow.detail.length === item.detail.length
                    ? item.detail.map((d, j) => ({ ...d, amount: dollarsOf(itemRow.detail[j]) })) : item?.detail;
                return { ...item, amount: dollarsOf(itemRow), ...(detail !== undefined ? { detail } : {}) };
            })
            : record.items;
        return { ...record, amount: dollarsOf(row), ...(items !== undefined ? { items } : {}) };
    });
}

/** Carried fields are optional, but when present they must match canonical O. */
function validCarried(ctx) {
    if (ctx.carriedItems == null) return true;
    const carried = ctx.carriedItems;
    return Array.isArray(carried.items) && carried.items.every(item => !!item && typeof item.amount === 'number' && Number.isFinite(item.amount)
            && (item.detail === undefined || (Array.isArray(item.detail) && item.detail.every(d => !!d && Number.isFinite(d.amount)))))
        && ['G', 'S', 'O'].every(field => Number.isSafeInteger(ctx.cents?.[field]))
        && Number.isFinite(carried.remainingCredit) && ctx.carriedTotal === snapshotDollars(ctx.cents.O, ctx.householdId);
}

/** Validate only the raw member-summary fields dereferenced by the Full renderer. */
function validMemberSummary(data) {
    const finite = value => typeof value === 'number' && Number.isFinite(value);
    return !!data && typeof data.member?.name === 'string' && finite(data.total) && Array.isArray(data.bills)
        && data.bills.every(row => !!row && typeof row.bill?.name === 'string' && finite(row.bill.amount)
            && Array.isArray(row.bill.members) && finite(row.monthlyShare) && finite(row.annualShare));
}

/** Reject failed/incomplete contexts even through default-subject/empty-template paths. */
function validInvoiceContext(ctx) {
    if (!(ctx?.ok === true && ctx.householdId === ctx.member?.id
        && (typeof ctx.householdId === 'string' || Number.isSafeInteger(ctx.householdId))
        && typeof ctx.member?.name === 'string' && typeof ctx.currentYear === 'string'
        && typeof ctx.firstName === 'string' && Array.isArray(ctx.linkedMembersData)
        && Number.isSafeInteger(ctx.numMembers) && ctx.numMembers > 0
        && (ctx.member.linkedMembers === undefined || Array.isArray(ctx.member.linkedMembers))
        && ctx.numMembers === 1 + (ctx.member.linkedMembers || []).length
        && validMemberSummary(ctx.memberData) && ctx.linkedMembersData.every(validMemberSummary)
        && ['combinedTotal', 'payment', 'refunded', 'balance'].every(field => typeof ctx[field] === 'number' && Number.isFinite(ctx[field]))
        && ['invoice', 'P', 'R', 'N', 'U', 'invoiceBalance'].every(field => Number.isSafeInteger(ctx.cents?.[field])))) return false;
    const cents = ctx.cents;
    if (BigInt(cents.N) !== BigInt(cents.P) - BigInt(cents.R)
        || BigInt(cents.invoiceBalance) !== BigInt(cents.invoice) - BigInt(cents.N) - BigInt(cents.U)) return false;
    try {
        if (ctx.amountStr !== '$' + (ctx.balance > 0 ? ctx.balance : ctx.combinedTotal).toFixed(2)
            || ctx.amountLabel !== (ctx.balance > 0 && ctx.payment > 0 ? 'remaining balance' : 'total')) return false;
        return Object.entries({ combinedTotal: 'invoice', payment: 'P', refunded: 'R', balance: 'invoiceBalance' })
            .every(([alias, field]) => ctx[alias] === snapshotDollars(cents[field], ctx.householdId)) && validCarried(ctx);
    } catch (error) {
        if (!(error instanceof MoneyIntegrityError)) throw error;
        return false;
    }
}

export function buildInvoiceSubject(year, member, template, ctx) {
    return validInvoiceContext(ctx) ? { ok: true, value: buildInvoiceSubjectValue(year, member, template, ctx) }
        : financialUnavailable(ctx?.householdId ?? null);
}

export function renderInvoiceTemplate(ctx, shareUrl) {
    return validInvoiceContext(ctx) ? { ok: true, value: renderInvoiceTemplateValue(ctx, shareUrl) }
        : financialUnavailable(ctx?.householdId ?? null);
}

export function buildInvoiceBody(ctx, variant, shareUrl, channel, options) {
    return validInvoiceContext(ctx) ? { ok: true, value: buildInvoiceBodyValue(ctx, variant, shareUrl, channel, options) }
        : financialUnavailable(ctx?.householdId ?? null);
}

/**
 * Build invoice email subject line.
 * Supports an optional template with tokens: %billing_year%, %member_name%,
 * %member_first%, %member_last%, %annual_total%.
 * Falls back to a default subject when no template is provided.
 */
function buildInvoiceSubjectValue(year, member, template, ctx) {
    if (!template) return 'Annual Billing Summary ' + year + '\u2014' + member.name;
    const nameParts = (member.name || '').split(' ');
    let result = template
        .replace(/%member_first%/g, nameParts[0] || '')
        .replace(/%first_name%/g, nameParts[0] || '')
        .replace(/%member_last%/g, nameParts.slice(1).join(' ') || '')
        .replace(/%last_name%/g, nameParts.slice(1).join(' ') || '')
        .replace(/%member_name%/g, member.name)
        .replace(/%full_name%/g, member.name)
        .replace(/%billing_year%/g, year);
    if (ctx) {
        const total = ctx.combinedTotal != null ? '$' + ctx.combinedTotal.toFixed(2) : '';
        result = result.replace(/%annual_total%/g, total);
        result = result.replace(/%household_total%/g, total);
    }
    return result;
}

/**
 * If a value is itself a wrapping markdown link `[text](url)`, return just the
 * URL. Otherwise return the value unchanged. Prevents nested-link emission
 * (issue #257) when a markdown-formatted shareLink is substituted into a
 * legacy `[%share_link%](%share_link%)` template position.
 */
function normalizeShareLink(raw) {
    if (!raw) return '';
    // `(.+)` (not `[^)]+`) so URLs that themselves contain parentheses —
    // e.g. `[Pay](https://en.wikipedia.org/wiki/Function_(mathematics))` —
    // unwrap to the full URL. The trailing `\)$` anchor forces the greedy
    // match to stop at the final paren. No ReDoS risk: single unbounded
    // group against an anchored literal.
    const match = String(raw).match(/^\[[^\]]*\]\((.+)\)$/);
    return match ? match[1] : raw;
}

/**
 * Simple template variable replacement for invoice messages.
 */
function buildInvoiceTemplatePreviewText(template, ctx) {
    const shareLink = normalizeShareLink(ctx.shareLink);
    let source = String(template || '');
    // With no share URL, a link pointing at %share_link% (`[Pay online](%share_link%)`)
    // would go out as `[Pay online]()`, so drop the whole link, label included.
    // This must run before substitution: any other `[text]()` is the owner's own
    // text and stays literal (#450). The leading `\\?` takes the backslash markdown
    // mode puts before a literal "[". Everything after "[" is optional so a failed
    // attempt consumes through its "]", which keeps matching linear.
    if (!shareLink) {
        source = source.replace(/\\?\[[^\]]*(?:\](\(\s*%share_link%\s*\))?)?/g,
            (match, target) => (target ? '' : match));
    }
    return source
        .replace(/%member_first%/g, ctx.memberFirst || '')
        .replace(/%first_name%/g, ctx.memberFirst || '')
        .replace(/%member_last%/g, ctx.memberLast || '')
        .replace(/%last_name%/g, ctx.memberLast || '')
        .replace(/%member_name%/g, ctx.memberName || '')
        .replace(/%full_name%/g, ctx.memberName || '')
        .replace(/%billing_year%/g, ctx.billingYear)
        .replace(/%annual_total%/g, ctx.annualTotal)
        .replace(/%household_total%/g, ctx.annualTotal)
        .replace(/%total%/g, ctx.annualTotal)
        .replace(/%share_link%/g, shareLink);
}

/**
 * Sort payment methods: preferred first, then alphabetical by label.
 */
function sortPaymentMethods(methods) {
    return methods.slice().sort((a, b) => {
        if (a.preferred && !b.preferred) return -1;
        if (!a.preferred && b.preferred) return 1;
        return a.label.localeCompare(b.label);
    });
}

/**
 * Format enabled payment methods as text block.
 */
function formatPaymentOptionsText(settings) {
    const methods = sortPaymentMethods(((settings && settings.paymentMethods) || []).filter(m => m.enabled));
    if (methods.length === 0) return '';

    let text = '\nPayment methods:\n';
    methods.forEach(method => {
        text += '\n' + method.label + '\n';
        if (method.type === 'check') {
            if (method.name) text += 'Payee: ' + method.name + '\n';
            if (method.address) text += 'Mail to: ' + method.address.replace(/\n/g, ', ') + '\n';
            if (method.phone) text += 'Phone: ' + method.phone + '\n';
        } else if (method.type === 'zelle') {
            const contacts = [method.email, method.phone].filter(Boolean);
            if (contacts.length > 0) text += 'Send via Zelle to: ' + contacts.join(' or ') + '\n';
        } else if (method.type === 'apple_cash') {
            const contacts = [method.phone, method.email].filter(Boolean);
            if (contacts.length > 0) text += 'Send via Messages or Wallet to: ' + contacts.join(' or ') + '\n';
        } else {
            if (method.handle) text += method.handle + '\n';
            if (method.url) text += method.url + '\n';
        }
        if (method.instructions) text += 'Note: ' + method.instructions + '\n';
    });
    return text.trimEnd();
}

/**
 * Format enabled payment methods as a markdown list.
 */
function formatPaymentOptionsMarkdown(settings) {
    const methods = sortPaymentMethods(((settings && settings.paymentMethods) || []).filter(m => m.enabled));
    if (methods.length === 0) return '';

    let text = '\n## Payment Options\n\n';
    methods.forEach(method => {
        let detail = '';
        if (method.type === 'check') {
            const parts = [];
            if (method.name) parts.push('Payee: ' + escapeMarkdownInline(method.name));
            if (method.address) parts.push('Mail to: ' + escapeMarkdownInline(method.address.replace(/\n/g, ', ')));
            if (method.phone) parts.push('Phone: ' + escapeMarkdownInline(method.phone));
            detail = parts.join(' · ');
        } else if (method.type === 'zelle') {
            const contacts = [method.email, method.phone].filter(Boolean).map(escapeMarkdownInline);
            if (contacts.length > 0) detail = 'Send via Zelle to: ' + contacts.join(' or ');
        } else if (method.type === 'apple_cash') {
            const contacts = [method.phone, method.email].filter(Boolean).map(escapeMarkdownInline);
            if (contacts.length > 0) detail = 'Send via Messages or Wallet to: ' + contacts.join(' or ');
        } else {
            const parts = [];
            if (method.handle) parts.push(escapeMarkdownInline(method.handle));
            if (method.url) parts.push('[' + method.url + '](' + method.url + ')');
            detail = parts.join(' ');
        }
        text += '- **' + escapeMarkdownInline(method.label) + ':** ' + detail + '\n';
        if (method.instructions) text += '  Note: ' + escapeMarkdownInline(method.instructions) + '\n';
    });
    return text.trimEnd();
}

// Re-export template document utilities from the lightweight module.
// Defined in template-doc.js to keep BillingYearService's import chain light.
export { docToPlainTextWithTokens, plainTextToDoc } from './template-doc.js';
import { docToPlainTextWithTokens, plainTextToDoc, escapeMarkdownInline } from './template-doc.js';

const TEMPLATE_TOKEN_ALIASES = {
    member_first: 'first_name',
    member_last: 'last_name',
    member_name: 'full_name',
    annual_total: 'household_total',
};

const INVOICE_TEMPLATE_STYLES = {
    paragraph: 'margin:0 0 14px 0;color:#1F2430;font-size:15px;line-height:1.6;font-weight:400;',
    spacer: 'margin:0 0 14px 0;color:#1F2430;font-size:15px;line-height:1.6;font-weight:400;',
    strong: 'font-weight:600;',
    emphasis: 'font-style:italic;',
    link: 'color:#6E78D6;text-decoration:underline;',
    sectionLabel: 'margin:0 0 12px 0;color:#1F2430;font-size:15px;line-height:1.6;font-weight:600;',
    list: 'margin:0 0 16px 22px;padding:0;color:#1F2430;font-size:15px;line-height:1.6;',
    orderedList: 'margin:0 0 16px 22px;padding:0;color:#1F2430;font-size:15px;line-height:1.6;',
    listItem: 'margin:0 0 8px 0;',
    hr: 'border:none;border-top:1px solid rgba(31,36,48,0.45);margin:14px 0;',
    blockquote: 'margin:0 0 14px 0;padding:0 0 0 12px;border-left:3px solid rgba(110,120,214,0.4);color:#5B6475;',
};

function getInvoiceTemplateDocument(settings) {
    if (settings?.emailMessageDocument) return settings.emailMessageDocument;
    if (settings?.emailMessage) return plainTextToDoc(settings.emailMessage);
    return null;
}

function normalizeTemplateTokenId(id) {
    return TEMPLATE_TOKEN_ALIASES[id] || id;
}

function resolveTemplateTokenValue(id, ctx, shareUrl) {
    switch (normalizeTemplateTokenId(id)) {
        case 'first_name':
            return ctx.firstName || '';
        case 'last_name': {
            const parts = (ctx.member?.name || '').split(' ');
            return parts.slice(1).join(' ') || '';
        }
        case 'full_name':
            return ctx.member?.name || '';
        case 'billing_year':
            return ctx.currentYear || '';
        case 'household_total':
            return ctx.combinedTotal != null ? '$' + ctx.combinedTotal.toFixed(2) : '';
        case 'share_link':
            return shareUrl || '';
        default:
            return '';
    }
}

function sanitizeInvoiceHref(url) {
    const raw = String(url || '').trim();
    if (!/^https?:\/\//i.test(raw)) return '';
    return raw
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function wrapInlineHtml(html, marks) {
    if (!html) return '';
    const safeMarks = marks || [];
    let result = html;

    if (safeMarks.some(mark => mark.type === 'bold')) {
        result = '<strong style="' + INVOICE_TEMPLATE_STYLES.strong + '">' + result + '</strong>';
    }
    if (safeMarks.some(mark => mark.type === 'italic')) {
        result = '<em style="' + INVOICE_TEMPLATE_STYLES.emphasis + '">' + result + '</em>';
    }

    const linkMark = safeMarks.find(mark => mark.type === 'link' && mark.attrs?.href);
    if (linkMark) {
        const href = sanitizeInvoiceHref(linkMark.attrs.href);
        if (href) {
            result = '<a href="' + href + '" target="_blank" rel="noopener noreferrer" style="' + INVOICE_TEMPLATE_STYLES.link + '">' + result + '</a>';
        }
    }

    return result;
}

function renderTemplateInlineNodes(nodes, ctx, shareUrl) {
    if (!nodes || nodes.length === 0) return '';

    return nodes.map(node => {
        if (node.type === 'text') {
            return wrapInlineHtml(escapeHtml(node.text || ''), node.marks);
        }

        if (node.type === 'templateToken') {
            const id = normalizeTemplateTokenId(node.attrs?.id);
            if (id === 'share_link') {
                return renderShareLinkInlineHtml(ctx, shareUrl, node.marks);
            }
            const value = resolveTemplateTokenValue(node.attrs?.id, ctx, shareUrl);
            return wrapInlineHtml(escapeHtml(value), node.marks);
        }

        if (node.type === 'hardBreak') {
            return '<br>';
        }

        return '';
    }).join('');
}

function renderPaymentMethodDetailHtml(method) {
    if (method.type === 'check') {
        const parts = [];
        if (method.name) parts.push('Payee: ' + escapeHtml(method.name));
        if (method.address) parts.push('Mail to: ' + escapeHtml(method.address.replace(/\n/g, ', ')));
        if (method.phone) parts.push('Phone: ' + escapeHtml(method.phone));
        return parts.join('<br>');
    }

    if (method.type === 'zelle') {
        const contacts = [method.email, method.phone].filter(Boolean).map(escapeHtml);
        return contacts.length > 0 ? 'Send via Zelle to: ' + contacts.join(' or ') : '';
    }

    if (method.type === 'apple_cash') {
        const contacts = [method.phone, method.email].filter(Boolean).map(escapeHtml);
        return contacts.length > 0 ? 'Send via Messages or Wallet to: ' + contacts.join(' or ') : '';
    }

    const parts = [];
    if (method.handle) parts.push(escapeHtml(method.handle));
    if (method.url) {
        const href = sanitizeInvoiceHref(method.url);
        const label = escapeHtml(method.url);
        parts.push(href
            ? '<a href="' + href + '" target="_blank" rel="noopener noreferrer" style="' + INVOICE_TEMPLATE_STYLES.link + '">' + label + '</a>'
            : label);
    }

    return parts.join(' ');
}

function renderPaymentMethodsHtml(settings) {
    const methods = sortPaymentMethods(((settings && settings.paymentMethods) || []).filter(method => method.enabled));
    if (methods.length === 0) return '';

    const items = methods.map(method => {
        const detail = renderPaymentMethodDetailHtml(method);
        const instruction = method.instructions
            ? '<br><span>' + escapeHtml('Note: ' + method.instructions) + '</span>'
            : '';

        return '<li style="' + INVOICE_TEMPLATE_STYLES.listItem + '">'
            + '<strong style="' + INVOICE_TEMPLATE_STYLES.strong + '">' + escapeHtml(method.label) + ':</strong>'
            + (detail ? ' ' + detail : '')
            + instruction
            + '</li>';
    }).join('');

    return '<p style="' + INVOICE_TEMPLATE_STYLES.sectionLabel + '">Payment Options</p>'
        + '<ul style="' + INVOICE_TEMPLATE_STYLES.list + '">' + items + '</ul>';
}

/** Block-level share link rendering (backward compat for existing blockToken documents). */
function renderShareLinkHtml(ctx, shareUrl) {
    if (!shareUrl) return '';
    const href = sanitizeInvoiceHref(shareUrl);
    if (!href) return '';
    const linkText = escapeHtml(ctx.member.name + '\u2019s ' + ctx.currentYear + ' Annual Billing Summary');

    return '<p style="' + INVOICE_TEMPLATE_STYLES.paragraph + '">'
        + '<a href="' + href + '" target="_blank" rel="noopener noreferrer" style="' + INVOICE_TEMPLATE_STYLES.link + '">' + linkText + '</a>'
        + '</p>';
}

/** Inline share link rendering — produces a clickable <a> with marks (bold/italic). */
function renderShareLinkInlineHtml(ctx, shareUrl, marks) {
    if (!shareUrl) return '';
    const href = sanitizeInvoiceHref(shareUrl);
    if (!href) return '';
    const linkText = escapeHtml(ctx.member.name + '\u2019s ' + ctx.currentYear + ' Annual Billing Summary');
    const html = '<a href="' + href + '" target="_blank" rel="noopener noreferrer" style="' + INVOICE_TEMPLATE_STYLES.link + '">' + linkText + '</a>';
    return wrapInlineHtml(html, marks);
}

function renderTemplateListItems(items, ordered, ctx, shareUrl) {
    const tagName = ordered ? 'ol' : 'ul';
    const listStyle = ordered ? INVOICE_TEMPLATE_STYLES.orderedList : INVOICE_TEMPLATE_STYLES.list;
    const html = (items || []).map(item => {
        const parts = (item.content || []).map(child => {
            if (child.type === 'paragraph') return renderTemplateInlineNodes(child.content, ctx, shareUrl);
            if (child.type === 'bulletList') return renderTemplateListItems(child.content, false, ctx, shareUrl);
            if (child.type === 'orderedList') return renderTemplateListItems(child.content, true, ctx, shareUrl);
            return '';
        }).filter(Boolean);

        return '<li style="' + INVOICE_TEMPLATE_STYLES.listItem + '">' + parts.join('<br>') + '</li>';
    }).join('');

    return html ? '<' + tagName + ' style="' + listStyle + '">' + html + '</' + tagName + '>' : '';
}

function renderTemplateBlocks(nodes, ctx, shareUrl) {
    if (!nodes || nodes.length === 0) return '';

    return nodes.map(node => {
        switch (node.type) {
            case 'paragraph': {
                const contentHtml = renderTemplateInlineNodes(node.content, ctx, shareUrl);
                const body = contentHtml || '&nbsp;';
                return '<p style="' + (contentHtml ? INVOICE_TEMPLATE_STYLES.paragraph : INVOICE_TEMPLATE_STYLES.spacer) + '">' + body + '</p>';
            }
            case 'blockToken': {
                const id = normalizeTemplateTokenId(node.attrs?.id);
                if (id === 'share_link') return renderShareLinkHtml(ctx, shareUrl);
                if (id === 'payment_methods') return renderPaymentMethodsHtml(ctx.settings);
                return '';
            }
            case 'bulletList':
                return renderTemplateListItems(node.content, false, ctx, shareUrl);
            case 'orderedList':
                return renderTemplateListItems(node.content, true, ctx, shareUrl);
            case 'horizontalRule':
                return '<hr style="' + INVOICE_TEMPLATE_STYLES.hr + '">';
            case 'blockquote': {
                const contentHtml = renderTemplateBlocks(node.content, ctx, shareUrl);
                return contentHtml ? '<blockquote style="' + INVOICE_TEMPLATE_STYLES.blockquote + '">' + contentHtml + '</blockquote>' : '';
            }
            default:
                if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV !== 'production') {
                    console.warn('[invoice] Unknown template node type: ' + JSON.stringify(node.type));
                } else if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.DEV) {
                    console.warn('[invoice] Unknown template node type: ' + JSON.stringify(node.type));
                }
                return node.content ? renderTemplateBlocks(node.content, ctx, shareUrl) : '';
        }
    }).filter(Boolean).join('');
}

/**
 * Canonical HTML renderer for invoice templates.
 * This is the single source of truth for the Invoicing preview and template email HTML.
 * @param {Object} ctx
 * @param {string} shareUrl
 * @returns {string}
 */
function renderInvoiceTemplateValue(ctx, shareUrl) {
    const doc = getInvoiceTemplateDocument(ctx?.settings);
    let html;
    if (ctx.carriedItems) {
        // Same placement as the text and markdown: after the message, before
        // the first payment-methods block (or at the end when there is none).
        const blocks = doc?.content || [];
        const at = blocks.findIndex(node => node?.type === 'blockToken' && normalizeTemplateTokenId(node.attrs?.id) === 'payment_methods');
        const before = at < 0 ? blocks : blocks.slice(0, at);
        const after = at < 0 ? [] : blocks.slice(at);
        html = (renderTemplateBlocks(before, ctx, shareUrl || '') + renderCarriedHtml(ctx)
            + renderTemplateBlocks(after, ctx, shareUrl || '')).trim();
    } else {
        html = doc ? renderTemplateBlocks(doc.content, ctx, shareUrl || '').trim() : '';
    }
    return ctx.refunded > 0 ? html + '<p style="' + INVOICE_TEMPLATE_STYLES.paragraph + '">Refunded: $'
        + ctx.refunded.toFixed(2) + '</p>' : html;
}

/**
 * Shared preview/email payload builder for template-authored invoice messages.
 * - html: the client preview rendering (renderInvoiceTemplate).
 * - text: plain-text rendering (payment options as plain lines).
 * - markdown: the same template serialized as markdown (payment options as a
 *   list, share link as a named link). This is what the "Send test email"
 *   action queues; the processMailQueue Cloud Function renders it to HTML
 *   server-side with simpleMarkdownToHtml, which supports every construct
 *   the template serializer emits.
 * @param {Object} ctx
 * @param {string} shareUrl
 * @returns {{ html: string, text: string, markdown: string }}
 */
export function buildInvoiceTemplateEmailPayload(ctx, shareUrl) {
    if (!validInvoiceContext(ctx)) return financialUnavailable(ctx?.householdId ?? null);
    return {
        ok: true,
        html: renderInvoiceTemplateValue(ctx, shareUrl),
        text: buildInvoiceBodyValue(ctx, 'text-only', shareUrl, 'email'),
        markdown: buildInvoiceBodyValue(ctx, 'text-only', shareUrl, 'email', { markdown: true }),
    };
}

/**
 * Build the configured invoice message from template + context.
 * Supports both legacy plain-text templates and TipTap JSON documents.
 * @param {Object} ctx
 * @param {string} shareUrl
 * @param {{ markdown?: boolean }} options — when true, use markdown-formatted payment methods
 */
function buildConfiguredInvoiceMessage(ctx, shareUrl, options) {
    const markdown = !!(options && options.markdown);
    let template;
    if (markdown) {
        // Markdown mode (the server-rendered test email) serializes the SAME
        // document the preview renders (getInvoiceTemplateDocument), escaping
        // literal text so only the template's own formatting is markdown.
        const doc = getInvoiceTemplateDocument(ctx.settings);
        template = doc ? docToPlainTextWithTokens(doc, { escapeMarkdown: true }) : '';
    } else if (ctx.settings && ctx.settings.emailMessageDocument) {
        template = docToPlainTextWithTokens(ctx.settings.emailMessageDocument);
    } else {
        template = (ctx.settings && ctx.settings.emailMessage) || '';
    }
    const formatter = markdown ? formatPaymentOptionsMarkdown : formatPaymentOptionsText;
    const lit = markdown ? escapeMarkdownInline : (v => v);
    const nameParts = (ctx.member.name || '').split(' ');
    // The carried block follows the message and precedes the payment methods;
    // it is added by the app, never by a template token (ADR 0009).
    const carriedBlock = options && options.carried && ctx.carriedItems
        ? (markdown ? renderCarriedMarkdown(ctx) : renderCarriedText(ctx, { summary: true })) : '';
    const placed = carriedBlock && template ? withCarriedSentinel(template) : null;
    if (placed) template = placed;
    let result = buildInvoiceTemplatePreviewText(template, {
        memberFirst: lit(nameParts[0] || ''),
        memberLast: lit(nameParts.slice(1).join(' ') || ''),
        memberName: lit(ctx.member.name || ''),
        billingYear: lit(ctx.currentYear),
        annualTotal: '$' + ctx.combinedTotal.toFixed(2),
        shareLink: shareUrl || ''
    }).replace(/%payment_methods%/g, formatter(ctx.settings)).trim();

    // In markdown mode, convert bare share URLs (not already inside markdown links)
    // into named hyperlinks: "Name's Year Annual Billing Summary"
    // Skip URLs already inside [...] (link text) or (...) (link destination)
    if (options && options.markdown && shareUrl) {
        const linkText = escapeMarkdownInline(ctx.member.name) + '\u2019s ' + escapeMarkdownInline(ctx.currentYear) + ' Annual Billing Summary';
        const escaped = shareUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        result = result.replace(new RegExp('(?<![\\[\\(])' + escaped + '(?![\\]\\)])', 'g'),
            '[' + linkText + '](' + shareUrl + ')');
    }
    if (placed) result = result.replace(new RegExp('\\s*' + CARRIED_SENTINEL + '\\n?'), () => '\n\n' + carriedBlock + '\n').trim();
    else if (carriedBlock && result) result += '\n\n' + carriedBlock;
    return result;
}

// ── Carried from <year> (ADR 0009; specs/year-end-review.md § Member-facing copy) ──
// One line model feeds the plain-text, markdown and HTML renderers so every
// variant and the preview say the same thing. Lines group by member (first
// appearance, as the share page does); the household credit, legacy seeds and
// unattributed lines sit at the household level. Detail never adds to a total.

const MINUS = '−';
const dollars = amount => '$' + Math.abs(amount).toFixed(2);
/** An item's own amount: a credit shows its minus, a charge is unsigned. */
const itemAmount = amount => (amount < 0 ? MINUS : '') + dollars(amount);
/** Totals and legacy lines are always signed. */
const signedAmount = amount => (amount < 0 ? MINUS : '+') + dollars(amount);
const firstName = name => String(name || '').trim().split(/\s+/)[0] || '';

/**
 * Split a snapshot description into what happened and the share label, dropping
 * any stored trailing amount (the item's own amount is the money rendered).
 * "X went from $180 to $198 a month in July. Your share of six months: $12.00."
 * → { lead: "X went … in July.", share: "Your share of six months" }.
 */
function parseCarriedDescription(text) {
    const trimmed = String(text || '').trim().replace(/\.$/, '')
        .replace(/:\s*[+−-]?\$\d[\d,]*(?:\.\d+)?$/, '');
    const match = trimmed.match(/^(.*?[.!?])\s+(Your share of [^.]+)$/);
    return match ? { lead: match[1], share: match[2] } : { lead: trimmed, share: null };
}

function carriedYear(carried) {
    return carried.fromYear || 'previous year';
}

/** @returns {{ legacyOnly: boolean, lines: Array<{ who: string, lead: string, share: string|null, amount: number, legacy: boolean, detail: Array }> }} */
function carriedLineModel(carried) {
    const groups = new Map();
    const household = [];
    carried.items.forEach(item => {
        if (item.memberId == null || item.kind === 'credit' || item.kind === 'legacy') household.push(item);
        else {
            if (!groups.has(item.memberId)) groups.set(item.memberId, []);
            groups.get(item.memberId).push(item);
        }
    });
    const toLine = item => {
        if (item.kind === 'legacy') {
            return { who: '', lead: 'Carried from ' + carriedYear(carried), share: null, amount: item.amount, legacy: true, detail: [] };
        }
        const { lead, share } = parseCarriedDescription(item.description || item.billName || 'Carried charge');
        const isHousehold = item.memberId == null || item.kind === 'credit';
        return { who: isHousehold ? '' : firstName(item.memberName), lead, share, amount: item.amount, legacy: false,
            detail: (item.detail || []).map(detail => ({
                text: parseCarriedDescription(detail.description || detail.billName || '').lead.replace(/\.$/, ''),
                amount: detail.amount, who: firstName(detail.memberName),
            })) };
    };
    const lines = [...Array.from(groups.values()).flat(), ...household].map(toLine);
    return { legacyOnly: lines.length > 0 && lines.every(line => line.legacy), lines };
}

/** Canonical figures for the summary sentence; I = max(0, G − S + O). */
function carriedFigures(ctx) {
    const { G, S, O, U } = ctx.cents;
    const remaining = ctx.carriedItems.remainingCredit;
    return { bills: G / 100, serviceCredits: S / 100, carried: O / 100, notApplied: (Math.max(0, -(G - S + O)) - U) / 100,
        remaining, unused: U / 100, incomingCredit: Math.max(0, -O) / 100 };
}

/** "2027 total: $723.00 (2027 bills $668.00 + carried $55.00)" — exact for S, floor. */
function carriedTotalSentence(ctx) {
    const f = carriedFigures(ctx);
    let expr = ctx.currentYear + ' bills ' + dollars(f.bills);
    if (f.serviceCredits > 0) expr += ' ' + MINUS + ' service credits ' + dollars(f.serviceCredits);
    expr += (f.carried < 0 ? ' ' + MINUS : ' +') + ' carried ' + dollars(f.carried);
    if (f.notApplied > 0) expr += '; ' + dollars(f.notApplied) + ' not applied this year';
    if (f.unused > 0) expr += '; ' + dollars(f.unused) + ' of the credit unused';
    return ctx.currentYear + ' total: ' + dollars(ctx.combinedTotal) + ' (' + expr + ')';
}

/** Unused carried-in credit still held as Credit (remainingCredit), never the forfeited Service Credit excess. */
function carriedRemainsSentence(ctx) {
    const f = carriedFigures(ctx);
    if (!(f.remaining > 0)) return '';
    return 'Your ' + carriedYear(ctx.carriedItems) + ' credit of ' + dollars(f.incomingCredit) + ' covers this year; '
        + dollars(f.remaining) + ' remains as a credit that can be refunded or carried into next year.';
}

/** "Pinecone Vault ended in August: −$4.00 (Ada); Other 2026 overpayment: −$22.00" */
function detailText(detail) {
    return detail.map(d => d.text + ': ' + itemAmount(d.amount) + (d.who ? ' (' + d.who + ')' : '')).join('; ');
}

/**
 * Plain-text block (text-only, text-link and Full). Each item is one bullet,
 * member first; the share sits on its own continuation line; the household
 * credit's detail sits on one continuation line beneath it. Full omits the
 * total sentence because its payment summary carries the same figures.
 */
function renderCarriedText(ctx, { summary }) {
    const carried = ctx.carriedItems;
    const model = carriedLineModel(carried);
    if (model.legacyOnly) return 'Carried from ' + carriedYear(carried) + ': ' + signedAmount(ctx.carriedTotal) + '.';
    const lines = ['CARRIED FROM ' + carriedYear(carried).toUpperCase()];
    model.lines.forEach(line => {
        if (line.legacy) { lines.push('- ' + line.lead + ': ' + signedAmount(line.amount)); return; }
        const who = line.who ? line.who + ': ' : '';
        if (line.share) lines.push('- ' + who + line.lead, '  ' + line.share + ': ' + itemAmount(line.amount));
        else lines.push('- ' + who + line.lead + ': ' + itemAmount(line.amount));
        if (line.detail.length) lines.push('  ' + detailText(line.detail));
    });
    lines.push('CARRIED TOTAL: ' + signedAmount(ctx.carriedTotal));
    if (summary) {
        lines.push(carriedTotalSentence(ctx));
        const remains = carriedRemainsSentence(ctx);
        if (remains) lines.push(remains);
    }
    return lines.join('\n');
}

/** One list line for the HTML preview and its markdown twin; detail continues on a second line. */
function carriedInlineParts(line) {
    if (line.legacy) return { text: line.lead + ': ', amount: signedAmount(line.amount), detail: '' };
    const lead = (line.who ? line.who + ' · ' : '') + line.lead + (line.share ? ' ' + line.share : '') + ': ';
    return { text: lead, amount: itemAmount(line.amount), detail: line.detail.length ? detailText(line.detail) : '' };
}

/** HTML block for the Invoicing preview / template email (renderInvoiceTemplate). */
function renderCarriedHtml(ctx) {
    const carried = ctx.carriedItems;
    const model = carriedLineModel(carried);
    // Amounts never wrap between the sign and the figure.
    const strong = value => '<strong style="' + INVOICE_TEMPLATE_STYLES.strong + 'white-space:nowrap;">' + escapeHtml(value) + '</strong>';
    const nowrap = value => '<span style="white-space:nowrap;">' + escapeHtml(value) + '</span>';
    const detailHtml = detail => detail.map(d => escapeHtml(d.text + ': ') + nowrap(itemAmount(d.amount))
        + escapeHtml(d.who ? ' (' + d.who + ')' : '')).join(escapeHtml('; '));
    const paragraph = html => '<p style="' + INVOICE_TEMPLATE_STYLES.paragraph + '">' + html + '</p>';
    if (model.legacyOnly) {
        return paragraph(escapeHtml('Carried from ' + carriedYear(carried) + ': ') + strong(signedAmount(ctx.carriedTotal)) + '.');
    }
    const items = model.lines.map(line => {
        const part = carriedInlineParts(line);
        return '<li style="' + INVOICE_TEMPLATE_STYLES.listItem + '">' + escapeHtml(part.text) + strong(part.amount)
            + (line.detail.length ? '<br>' + detailHtml(line.detail) : '') + '</li>';
    }).join('');
    const remains = carriedRemainsSentence(ctx);
    return '<p style="' + INVOICE_TEMPLATE_STYLES.sectionLabel + '">' + escapeHtml('Carried from ' + carriedYear(carried)) + '</p>'
        + '<ul style="' + INVOICE_TEMPLATE_STYLES.list + '">' + items + '</ul>'
        + paragraph(strong('Carried total: ' + signedAmount(ctx.carriedTotal)) + escapeHtml(' · ' + carriedTotalSentence(ctx)))
        + (remains ? paragraph(escapeHtml(remains)) : '');
}

/** Markdown twin of renderCarriedHtml for the server-rendered test email. */
function renderCarriedMarkdown(ctx) {
    const carried = ctx.carriedItems;
    const model = carriedLineModel(carried);
    const md = escapeMarkdownInline;
    if (model.legacyOnly) return md('Carried from ' + carriedYear(carried) + ': ') + '**' + signedAmount(ctx.carriedTotal) + '**.';
    const remains = carriedRemainsSentence(ctx);
    return ['## ' + md('Carried from ' + carriedYear(carried)), '',
        ...model.lines.map(line => {
            const part = carriedInlineParts(line);
            return '- ' + md(part.text) + '**' + part.amount + '**' + (part.detail ? '\n  ' + md(part.detail) : '');
        }), '',
        '**' + md('Carried total: ' + signedAmount(ctx.carriedTotal)) + '**' + md(' · ' + carriedTotalSentence(ctx)),
        ...(remains ? ['', md(remains)] : []),
    ].join('\n');
}

const PAYMENT_METHODS_LINE = /^(?:\*\*%payment_methods%\*\*|%payment_methods%)$/;
const CARRIED_SENTINEL = 'carried';

/** Place the sentinel before the first payment-methods block, else at the end. */
function withCarriedSentinel(template) {
    const lines = String(template || '').split('\n');
    const index = lines.findIndex(line => PAYMENT_METHODS_LINE.test(line.trim()));
    if (index < 0) return null;
    lines.splice(index, 0, CARRIED_SENTINEL);
    return lines.join('\n');
}

/**
 * Build full detailed invoice text with bill breakdowns (mirrors main.js:4372).
 */
function buildFullInvoiceText(ctx, shareUrl) {
    const { member, firstName, combinedTotal, payment, refunded, balance, currentYear, linkedMembersData, memberData, numMembers } = ctx;
    const paymentPerPerson = numMembers > 0 ? payment / numMembers : 0;

    const emailMessage = buildConfiguredInvoiceMessage(ctx, shareUrl);
    // Ensure legacy templates (without a greeting) still get one in the full invoice
    const greetedMessage = /^(hello|hi|hey|dear|greetings)\b/i.test((emailMessage || '').trim())
        ? emailMessage : 'Hello ' + firstName + ',\n\n' + emailMessage;
    let text = greetedMessage + '\n\n';
    if (shareUrl) {
        text += 'View your billing summary & pay online:\n' + shareUrl + '\n\n';
    }
    text += '======================================\n';
    text += 'ANNUAL BILLING SUMMARY - ' + currentYear + '\n';
    text += '======================================\n\n';
    text += (linkedMembersData.length > 0 ? 'Household contact: ' : 'Member: ') + member.name + '\n';

    if (linkedMembersData.length > 0) {
        text += 'Other members: ' + linkedMembersData.map(d => d.member.name).join(', ') + '\n';
    }
    text += 'Invoice Date: ' + new Date().toLocaleDateString() + '\n\n';

    function renderBillTable(data, label) {
        let section = '';
        if (data && data.bills.length > 0) {
            section += label.toUpperCase() + "'S BILLS:\n";
            section += '='.repeat(80) + '\n';
            const shareLabel = label === member.name ? 'Your Share' : 'Their Share';
            section += 'Bill'.padEnd(25) + ' ' + 'Amount'.padEnd(14) + ' ' + 'Split'.padEnd(8) + ' ' + shareLabel.padEnd(14) + ' ' + 'Annual' + '\n';
            section += '-'.repeat(80) + '\n';
            let monthlyTotal = 0;
            data.bills.forEach(b => {
                const billName = b.bill.name.padEnd(25).substring(0, 25);
                const isAnnual = b.bill.billingFrequency === 'annual';
                const billAmount = isAnnual
                    ? ('$' + b.bill.amount.toFixed(2) + ' / year').padEnd(18)
                    : ('$' + b.bill.amount.toFixed(2) + ' / month').padEnd(18);
                const splitWith = (b.bill.members.length + ' ppl').padEnd(8);
                const share = ('$' + b.monthlyShare.toFixed(2) + ' / month').padEnd(18);
                const annual = '$' + b.annualShare.toFixed(2);
                section += billName + ' ' + billAmount + ' ' + splitWith + ' ' + share + ' ' + annual + '\n';
                monthlyTotal += b.monthlyShare;
            });
            section += '-'.repeat(80) + '\n';
            section += 'SUBTOTAL: $' + monthlyTotal.toFixed(2) + ' / month = $' + data.total.toFixed(2) + ' / year\n';
            section += '='.repeat(80) + '\n\n';
        }
        return section;
    }

    text += renderBillTable(memberData, member.name);
    linkedMembersData.forEach(ld => { text += renderBillTable(ld, ld.member.name); });

    const carried = ctx.carriedItems;
    if (carried) text += renderCarriedText(ctx, { summary: false }) + '\n\n';

    text += 'ANNUAL PAYMENT SUMMARY:\n';
    text += '='.repeat(80) + '\n';
    if (carried) {
        const f = carriedFigures(ctx);
        const row = (label, value) => ('  ' + label + ':').padEnd(33) + value + '\n';
        text += row(currentYear + ' bills', dollars(f.bills));
        if (f.serviceCredits > 0) text += row('Service credits', MINUS + dollars(f.serviceCredits));
        text += row('Carried from ' + carriedYear(carried), signedAmount(f.carried));
        if (f.notApplied > 0) text += row('Not applied this year', signedAmount(f.notApplied));
        if (f.unused > 0) text += row('Unused ' + carriedYear(carried) + ' credit', signedAmount(f.unused));
    }
    text += '  Combined Annual Total:         $' + combinedTotal.toFixed(2) + '\n';
    if (payment > 0) {
        text += '  Payment Received:              $' + payment.toFixed(2) + '\n';
        text += '  Payment Per Person (' + numMembers + ' members):   $' + paymentPerPerson.toFixed(2) + '\n';
        if (refunded > 0) text += '  Refunded:                      $' + refunded.toFixed(2) + '\n';
        text += '  Balance Remaining:             $' + balance.toFixed(2) + '\n';
    } else {
        text += '  Payment Received:              $' + payment.toFixed(2) + '\n';
        if (refunded > 0) text += '  Refunded:                      $' + refunded.toFixed(2) + '\n';
        text += '  Balance Remaining:             $' + balance.toFixed(2) + '\n';
    }
    text += '='.repeat(80) + '\n';
    const remains = carried ? carriedRemainsSentence(ctx) : '';
    if (remains) text += remains + '\n';

    const paymentOptionsText = formatPaymentOptionsText(ctx.settings);
    if (paymentOptionsText) text += paymentOptionsText;

    text += '\n\nThank you for your prompt payment!\n';
    return text;
}

/**
 * Build invoice body text for a given variant and channel (mirrors main.js:4338).
 * @param {Object} ctx — from getInvoiceSummaryContext
 * @param {'text-only'|'text-link'|'full'} variant
 * @param {string} shareUrl
 * @param {'email'|'sms'} channel
 * @param {{ markdown?: boolean }} [options] — pass { markdown: true } for preview rendering
 * @returns {string}
 */
function buildInvoiceBodyValue(ctx, variant, shareUrl, channel, options) {
    const text = buildInvoiceBodyText(ctx, variant, shareUrl, channel, options);
    return variant !== 'full' && ctx.refunded > 0 ? text + '\n\nRefunded: $' + ctx.refunded.toFixed(2) : text;
}

function buildInvoiceBodyText(ctx, variant, shareUrl, channel, options) {
    const { firstName, amountStr, amountLabel, currentYear } = ctx;
    const isEmail = channel === 'email';
    // Every email variant explains a carried balance; Full places it itself.
    const withCarried = isEmail && variant !== 'full' && !!ctx.carriedItems;
    const configuredMessage = buildConfiguredInvoiceMessage(ctx, shareUrl, { ...options, carried: withCarried });
    const markdown = !!(options && options.markdown);
    const fallbackCarried = withCarried
        ? '\n\n' + (markdown ? renderCarriedMarkdown(ctx) : renderCarriedText(ctx, { summary: true })) : '';

    // Prepend a greeting for email templates that don't already start with one.
    // This handles legacy saved templates that predate the %member_first% token.
    function ensureGreeting(text) {
        if (!isEmail || !text) return text;
        if (/^(hello|hi|hey|dear|greetings)\b/i.test(text.trim())) return text;
        return 'Hello ' + firstName + ',\n\n' + text;
    }

    if (variant === 'text-only') {
        if (isEmail && configuredMessage) {
            return ensureGreeting(configuredMessage);
        }
        const greeting = isEmail ? 'Hello' : 'Hey';
        return greeting + ' ' + firstName + '\u2014your annual shared bills for ' + currentYear + ' are ready. Your ' + amountLabel + ' is ' + amountStr + '. Thanks!' + fallbackCarried;
    }

    if (variant === 'full') {
        return buildFullInvoiceText(ctx, shareUrl);
    }

    // Default: text-link
    if (isEmail && configuredMessage) {
        let msg = ensureGreeting(configuredMessage);
        if (shareUrl) msg += '\n\nView your billing summary:\n' + shareUrl;
        return msg;
    }

    const greeting = isEmail ? 'Hello' : 'Hey';
    let msg = greeting + ' ' + firstName + '\u2014your annual shared bills for ' + currentYear + ' are ready. Your ' + amountLabel + ' is ' + amountStr + '.\n\nThanks!' + fallbackCarried;
    if (shareUrl) msg += '\n\n' + shareUrl;
    return msg;
}
