import { describe, it, expect } from 'vitest';
import assert from 'node:assert/strict';
import * as api from '@/lib/household-money.js';
import { PUBLIC_MONEY, admitPublicShare } from '@/lib/public-money-protocol.js';
import { sanitizeImageSrc } from '@/lib/formatting.js';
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

    it('drops every uploaded logo once the repeated ones would outgrow the stored document, and no amount', () => {
        const logo = size => 'data:image/png;base64,' + 'A'.repeat(size);
        // Each of these three bills is on two people's lines, so the document holds each logo twice.
        const withLogos = size => ({ context: full.context, source: { familyMembers: [{ id: 1, name: 'Ada', linkedMembers: [2] }, { id: 2, name: 'Kenji', linkedMembers: [] }],
            bills: ['a', 'b', 'c'].map(id => ({ id, name: id, amount: 10, billingFrequency: 'annual', members: [1, 2], logo: logo(size) })) } });
        const at = size => response(withLogos(size - 'data:image/png;base64,'.length));
        const lines = payload => [payload.summary, ...payload.linkedMembers].flatMap(person => person.bills);
        const kept = at(Math.floor(600000 / 6));
        const dropped = at(Math.floor(600000 / 6) + 1);
        expect(lines(kept).every(line => line.logo.length > 1000)).toBe(true);
        expect(lines(dropped).every(line => line.logo === '')).toBe(true);
        lines(kept).forEach(line => { line.logo = ''; });
        expect(dropped).toEqual(kept);
        expect(JSON.stringify(at(900000)).length).toBeLessThan(700000);
    });
});
