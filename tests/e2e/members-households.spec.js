// The Members tab's menu and household dialogs in a real browser (#531). jsdom does
// no layout, and does not flush React updates between the listeners of one click.
import { test, expect } from '@playwright/test';
import { seedPage, E2E_DATA } from './fixtures.js';

const m = (id, name, linkedMembers = []) => ({ id, name, email: '', phone: '', avatar: '', linkedMembers, paymentReceived: 0 });
const state = {
    ...E2E_DATA,
    bills: [],
    payments: [],
    familyMembers: [
        m(1, 'Ada Okafor', [2, 3]), m(2, 'Tobi Okafor'), m(3, 'Zara Okafor'),
        m(4, 'Erik Lindqvist', [5]), m(5, 'Maja Lindqvist'), m(6, 'Sam Whitfield')
    ]
};

const card = (page, name) => page.getByRole('region', { name, exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });

test.beforeEach(async ({ page }) => {
    await seedPage(page, { state });
    await page.goto('/manage/members');
    await expect(card(page, 'Okafor household')).toBeVisible();
});

test('the member menu and the move dialog work from the keyboard, and focus follows the member', async ({ page }) => {
    const trigger = button(page, 'Actions for Maja Lindqvist');
    await trigger.press('Enter');
    await expect(page.getByRole('menuitem')).toHaveText(['Edit details', 'Move to another household…', 'Remove member…']);
    await expect(page.getByRole('menuitem', { name: 'Edit details' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    await trigger.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Move Maja Lindqvist to another household' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await dialog.getByRole('radio', { name: /Okafor household/ }).press('Space');
    await button(page, 'Move member').press('Enter');
    await expect(card(page, 'Okafor household').getByRole('listitem')).toHaveCount(4);
    await expect(card(page, 'Erik Lindqvist')).toContainText('Individual · settles alone');
    await expect(button(page, 'Edit details for Maja Lindqvist')).toBeFocused();
});

test('Edit household changes the contact, members and name, and returns focus', async ({ page }) => {
    await button(page, 'Edit household: Okafor household').click();
    const dialog = page.getByRole('dialog', { name: 'Edit household' });
    await expect(dialog.getByRole('checkbox', { name: 'Ada Okafor' })).toBeDisabled();
    await dialog.getByRole('radio', { name: 'Contact: Tobi Okafor' }).check();
    await dialog.getByRole('checkbox', { name: 'Ada Okafor' }).uncheck();
    await dialog.getByLabel('Household name').fill('Elm Street');
    await button(page, 'Save household').click();
    await expect(dialog).toHaveCount(0);

    const household = card(page, 'Elm Street household');
    await expect(household.getByRole('listitem')).toHaveCount(2);
    await expect(household.getByRole('listitem').filter({ hasText: 'Contact' })).toContainText('Tobi Okafor');
    await expect(card(page, 'Ada Okafor')).toContainText('Individual · settles alone');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Ada's card no longer has the button that opened the dialog.
    await expect(button(page, 'Edit details for Tobi Okafor')).toBeFocused();
});

test('a contact is sent to Edit household before moving', async ({ page }) => {
    await button(page, 'Actions for Erik Lindqvist').click();
    await page.getByRole('menuitem', { name: 'Move to another household…' }).click();
    await page.getByRole('dialog', { name: 'Pick another contact first' }).getByRole('button', { name: 'Edit household' }).click();
    await expect(page.getByRole('dialog', { name: 'Edit household' }).getByRole('radio', { name: 'Contact: Erik Lindqvist' })).toBeChecked();
});

test('on a phone the page does not scroll sideways and the last menu clears the tab bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const trigger = button(page, 'Actions for Sam Whitfield');
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const menu = await page.getByRole('menu').boundingBox();
    const tabs = await page.locator('.tab-bar').boundingBox();
    expect(menu.y + menu.height).toBeLessThanOrEqual(tabs.y);
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
