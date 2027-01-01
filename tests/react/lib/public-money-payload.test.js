import { describe, it, expect } from 'vitest';
import assert from 'node:assert/strict';
import * as api from '@/lib/household-money.js';
import { PUBLIC_MONEY, admitPublicShare } from '@/lib/public-money-protocol.js';
import { sanitizeImageSrc } from '@/lib/formatting.js';
import { buildPublicShareData } from '@/lib/share.js';
import vectors from '../../public-money-vectors.cjs';

vectors(api, { describe, it, assert });

// As the page receives it: a response is JSON.
const response = ({ source, context }) => JSON.parse(JSON.stringify(api.buildPublicMoneyPayload(source, context)));
const full = vectors.cases.available.at(-1);

describe('the page check on serialized payloads (#673)', () => {
    it.each(vectors.cases.available.map(vector => [vector.name, vector]))('admits %s', (_name, vector) => {
        const payload = response(vector);
        expect(admitPublicShare(payload)).toEqual({ state: PUBLIC_MONEY.AVAILABLE, data: payload });
    });

    it.each(vectors.cases.unavailable.map(vector => [vector.name, vector]))('accepts the hold for %s and keeps history', (_name, vector) => {
        const payload = response({ ...vector, context: { ...vector.context, history: full.context.history } });
        const { moneyProjectionVersion: _version, financialState: _state, ...rest } = payload;
        expect(admitPublicShare(payload)).toEqual({ state: PUBLIC_MONEY.UNAVAILABLE, data: rest });
    });

    it('allows the same uploaded images as the client writer', () => {
        for (const logo of ['', undefined, 'data:image/png;base64,AAAA', 'data:image/svg+xml;base64,AAAA', 'https://example.com/a.png', 'javascript:alert(1)', 'data:image/PNG;base64,AA"x']) {
            const source = { ...full.source, bills: [{ id: 'b', name: 'B', amount: 1, members: [1], logo }] };
            expect(api.buildPublicMoneyPayload(source, full.context).summary.bills[0].logo).toBe(sanitizeImageSrc(logo));
        }
    });

    it("leaves today's client writer unmarked", () => {
        const { familyMembers, bills, payments, owedAdjustments, creditAdjustments } = full.source;
        const legacy = buildPublicShareData(familyMembers, bills.slice(0, 2), payments, 1, full.context.scopes, 'owner1', full.context.year, {}, owedAdjustments, creditAdjustments);
        ['moneyProjectionVersion', 'financialState'].forEach(key => expect(legacy).not.toHaveProperty(key));
        ['usageChargesBilled', 'totalOwed', 'paymentsReceived', 'refundsAndCarryForwards'].forEach(key => expect(legacy.paymentSummary).not.toHaveProperty(key));
    });
});
