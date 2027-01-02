// The Bills tab's menu, edit form and split in a real browser (#532). jsdom does no
// layout, and does not flush React updates between the listeners of one click.
import { test, expect } from '@playwright/test';
import { seedPage, E2E_DATA } from './fixtures.js';

const names = ['Ada Okafor', 'Tobi Okafor', 'Zara Okafor', 'Erik Lindqvist', 'Maja Lindqvist', 'Rosa Delgado'];
const state = {
    ...E2E_DATA,
    familyMembers: names.map((name, i) => ({ id: i + 1, name, email: '', phone: '', avatar: '', linkedMembers: [], paymentReceived: 0 })),
    bills: [
        { id: 101, name: 'Northline Mobile', amount: 180, billingFrequency: 'monthly', members: [1, 2, 3, 4, 5, 6], website: 'https://northline.example' },
        { id: 102, name: 'Meridian Music', amount: 18, billingFrequency: 'monthly', members: [1, 2], website: '' }
    ]
};

const card = (page, name) => page.getByRole('region', { name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });

test.beforeEach(async ({ page }) => {
    await seedPage(page, { state });
    await page.goto('/manage/bills');
    await expect(card(page, 'Northline Mobile')).toBeVisible();
});

test('the bill menu works from the keyboard and returns focus from its dialogs', async ({ page }) => {
    const trigger = button(page, 'Actions for Northline Mobile');
    await trigger.press('Enter');
    await expect(page.getByRole('menuitem')).toHaveText([
        'View history', 'Issue service credit…', 'Convert to annual', 'Edit website', 'Open website', 'Upload logo', 'Remove bill…'
    ]);
    await expect(page.getByRole('menuitem', { name: 'View history' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    await trigger.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Issue Service Credit' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    const chooser = page.waitForEvent('filechooser');
    await trigger.click();
    await page.getByRole('menuitem', { name: 'Upload logo' }).click();
    await chooser;
});

test('the pencil edits name and amount, refuses a bad amount beside the form, and returns focus', async ({ page }) => {
    await card(page, 'Northline Mobile').getByText('$180.00').click();
    await expect(page.getByRole('textbox')).toHaveCount(0);

    const pencil = button(page, 'Edit name or amount of Northline Mobile');
    await pencil.click();
    const form = page.getByRole('form', { name: 'Edit Northline Mobile' });
    await expect(form.getByLabel('Name')).toBeFocused();
    await form.getByLabel('Amount per month ($)').fill('-1');
    await form.getByLabel('Amount per month ($)').press('Enter');
    await expect(form.getByRole('alert')).toHaveText('Amount must be greater than zero.');
    await form.getByLabel('Amount per month ($)').press('Escape');
    await expect(form).toHaveCount(0);
    await expect(pencil).toBeFocused();

    await pencil.press('Enter');
    // Finer than the field's step: the service accepts it, so the browser must not block it.
    await form.getByLabel('Amount per month ($)').fill('198.005');
    await button(page, 'Save').click();
    await expect(form).toHaveCount(0);
    await expect(card(page, 'Northline Mobile')).toContainText('$198.00 / month');
    await expect(pencil).toBeFocused();
});

test('Edit split saves each tick and Done keeps focus', async ({ page }) => {
    const music = card(page, 'Meridian Music');
    const toggle = button(page, 'Edit split of Meridian Music');
    await expect(music).toContainText('2 members · $9.00 per person monthly');
    await toggle.press('Enter');
    const done = button(page, 'Done editing the split of Meridian Music');
    await expect(done).toBeFocused();
    await music.getByRole('checkbox', { name: 'Zara Okafor' }).check();
    await done.press('Enter');
    await expect(toggle).toBeFocused();
    await expect(music).toContainText('3 members · $6.00 per person monthly');
});

test('removing a bill with many service credits keeps its buttons in view on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
        for (let i = 1; i <= 4; i++) window.__E2E_SERVICE__.recordServiceCredit({ billId: 101, amount: 30, reason: 'Outage ' + i + ', four days without coverage across the whole region' });
    });
    await button(page, 'Actions for Northline Mobile').click();
    await page.getByRole('menuitem', { name: 'Remove bill…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove bill' });
    await expect(dialog).toContainText('Its 24 active service credits, $120.00 in total, will be voided.');
    await expect(dialog.getByRole('listitem')).toHaveCount(24);
    await expect(button(page, 'Remove')).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'Cancel')).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The keyboard reaches the end of the list: Tab wraps from Remove to it.
    await expect(dialog.getByRole('listitem').last()).not.toBeInViewport();
    await page.keyboard.press('Tab');
    await page.keyboard.press('End');
    await expect(dialog.getByRole('listitem').last()).toBeInViewport();
    await button(page, 'Remove').click();
    await expect(card(page, 'Northline Mobile')).toHaveCount(0);
    expect(await page.evaluate(() => window.__E2E_SERVICE__.getState().owedAdjustments.map(row => row.status))).toEqual(Array(24).fill('voided'));
});

test('on a phone the page does not scroll sideways and the last menu clears the tab bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const trigger = button(page, 'Actions for Meridian Music');
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const menu = await page.getByRole('menu').boundingBox();
    const tabs = await page.locator('.tab-bar').boundingBox();
    expect(menu.y + menu.height).toBeLessThanOrEqual(tabs.y);
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await button(page, 'Edit split of Northline Mobile').click();
    await button(page, 'Edit name or amount of Northline Mobile').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
