// The board's Send and Adjust menus in a real browser (#555). jsdom cannot show
// that a chosen item's handler runs: it does not flush React updates between the
// listeners of one click, and it does no layout.
import { test, expect } from '@playwright/test';
import { seedPage } from './fixtures.js';

test.beforeEach(async ({ page }) => {
    await seedPage(page);
});

async function expandFirstHousehold(page) {
    await page.goto('/dashboard');
    await page.locator('.settlement-card-main').first().click();
}

test('each menu item opens its dialog, and closing it returns focus to the trigger', async ({ page }) => {
    await expandFirstHousehold(page);
    for (const [menu, item] of [
        [/^Send to /, 'Email invoice…'],
        [/^Send to /, 'Manage share links…'],
        [/^Adjust /, 'Add usage charge…']
    ]) {
        const trigger = page.getByRole('button', { name: menu });
        await trigger.click();
        await page.getByRole('menuitem', { name: item }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(page.getByRole('menu')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(trigger).toBeFocused();
    }
});

test('the menu works from the keyboard', async ({ page }) => {
    await expandFirstHousehold(page);
    const trigger = page.getByRole('button', { name: /^Send to / });
    await trigger.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Email invoice…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.press('ArrowUp');
    await expect(page.getByRole('menuitem', { name: 'Manage share links…' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
});

test('a menu at the bottom of a phone screen opens clear of the tab bar', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expandFirstHousehold(page);
    const trigger = page.getByRole('button', { name: /^Send to / });
    // Put the trigger just above the tab bar, where there is no room below it.
    await trigger.evaluate(el => {
        const tabBar = document.querySelector('.tab-bar').getBoundingClientRect();
        window.scrollBy(0, el.getBoundingClientRect().bottom - (tabBar.top - 8));
    });
    await trigger.click();
    const menu = await page.getByRole('menu').boundingBox();
    const tabBar = await page.locator('.tab-bar').boundingBox();
    const nav = await page.locator('.nav-bar').boundingBox();
    expect(menu.y + menu.height).toBeLessThanOrEqual(tabBar.y);
    expect(menu.y).toBeGreaterThanOrEqual(nav.y + nav.height);
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(390);
});
