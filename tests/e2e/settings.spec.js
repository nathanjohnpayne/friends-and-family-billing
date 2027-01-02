// Settings (#536) in a real browser: the three cards and the payment-method
// rows fit at the wireframe widths. jsdom does no layout.
import { test, expect } from '@playwright/test';
import { seedPage, E2E_DATA } from './fixtures.js';

const state = {
    ...E2E_DATA,
    settings: {
        ...E2E_DATA.settings,
        paymentMethods: [
            { id: 'v', type: 'venmo', label: 'Venmo', enabled: true, preferred: true, hasQrCode: true, handle: '@Morgan-Reyes-Example', url: 'https://venmo.example/u/morgan-reyes-example-with-a-very-long-unbroken-handle' },
            { id: 'z', type: 'zelle', label: 'Zelle through the neighbourhood credit union account', enabled: true, email: 'morgan@example.com', phone: '+14155550142' },
            { id: 'c', type: 'check', label: 'Check', enabled: false, name: 'Morgan Reyes', address: '9 Example Court, Anytown, ST 00000' }
        ]
    }
};

for (const width of [1280, 834, 390]) {
    test(`fits ${width}px without sideways scroll`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await seedPage(page, { state });
        await page.goto('/settings');
        await expect(page.getByRole('region', { name: 'Correct a closed year' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Back to Open' })).toBeDisabled();
        const rows = page.getByRole('region', { name: 'Payment Methods' }).getByRole('listitem');
        await expect(rows).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

        const switches = await page.locator('.payment-method-toggle').evaluateAll(els => els.map(el => el.getBoundingClientRect()));
        // The switch column lines up from row to row.
        expect(new Set(switches.map(r => Math.round(r.right))).size).toBe(1);

        if (width === 1280) {
            // The row moves to the top as its button goes away: focus stays on it.
            await page.getByRole('button', { name: /^Set preferred: Zelle/ }).press('Enter');
            await expect(page.getByRole('switch', { name: /^Zelle/ })).toBeFocused();
        }

        if (width === 390) {
            for (const control of [
                page.getByLabel('Active year'),
                page.getByRole('button', { name: /Review & start/ }),
                page.getByRole('button', { name: 'Back to Open' }),
                page.locator('.payment-method-toggle').first(),
                page.getByRole('button', { name: /^Set preferred/ }).first(),
                page.getByRole('button', { name: 'Actions for Venmo' }),
                page.getByRole('button', { name: 'Add Payment Method' })
            ]) {
                expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
            }
            await page.getByRole('button', { name: 'Actions for Venmo' }).click();
            await page.getByRole('menuitem', { name: 'Edit' }).click();
            expect((await page.getByLabel('Display label').boundingBox()).height).toBeGreaterThanOrEqual(44);
        }
    });
}
