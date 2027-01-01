/**
 * Sign-in page (#540). The e2e build uses a dummy Firebase config, and every
 * request that leaves localhost is answered or aborted here, so no run reaches
 * a real Firebase project.
 */
import { test, expect } from '@playwright/test';

const EMAIL = 'morgan@example.com';
const WIDTHS = [1280, 834, 390];

/** Answer Identity Toolkit calls from `replies`; abort everything else off-host. */
async function mockAuth(page, replies = {}) {
    await page.route(url => url.hostname !== 'localhost', async route => {
        const method = route.request().url().match(/accounts:(\w+)/)?.[1];
        const reply = replies[method];
        if (!reply) return route.abort();
        const { status = 200, body, wait } = reply;
        if (wait) await wait;
        await route.fulfill({
            status,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify(body)
        });
    });
}

const failure = message => ({ status: 400, body: { error: { code: 400, message } } });

async function fill(page) {
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('secret123');
}

for (const width of WIDTHS) {
    test(`sign-in page fits and reads in order at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockAuth(page);
        await page.goto('/login');

        const controls = [
            page.getByRole('button', { name: 'Continue with Google' }),
            page.getByLabel('Email'),
            page.getByLabel('Password'),
            page.getByRole('button', { name: 'Sign In' }),
            page.getByRole('button', { name: 'Forgot password?' }),
            page.getByRole('button', { name: 'Create account' })
        ];
        await expect(controls[1]).toBeFocused();
        let bottom = 0;
        for (const control of controls) {
            const box = await control.boundingBox();
            expect(box.y).toBeGreaterThan(bottom);
            bottom = box.y + box.height;
            if (width === 390) expect(box.height).toBeGreaterThanOrEqual(44);
        }

        // Tab order, from the first control.
        await controls[0].focus();
        for (const control of controls.slice(1)) {
            await page.keyboard.press('Tab');
            await expect(control).toBeFocused();
        }

        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
}

test('disables every control while signing in, then shows the error and returns focus', async ({ page }) => {
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    await mockAuth(page, { signInWithPassword: { ...failure('INVALID_PASSWORD'), wait } });
    await page.goto('/login');
    await fill(page);
    await page.getByRole('button', { name: 'Sign In' }).click();

    await expect(page.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    for (const button of await page.getByRole('button').all()) await expect(button).toBeDisabled();
    await expect(page.getByLabel('Email')).toBeDisabled();
    await expect(page.getByLabel('Password')).toBeDisabled();

    release();
    await expect(page.getByRole('alert')).toHaveText('Incorrect password.');
    await expect(page.getByLabel('Password')).toBeFocused();
    await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true');
    for (const button of await page.getByRole('button').all()) await expect(button).toBeEnabled();

    const [field, alert, submit] = await Promise.all([
        page.getByLabel('Password').boundingBox(),
        page.getByRole('alert').boundingBox(),
        page.getByRole('button', { name: 'Sign In' }).boundingBox()
    ]);
    expect(alert.y).toBeGreaterThan(field.y + field.height);
    expect(submit.y).toBeGreaterThan(alert.y + alert.height);
});

test('reports a sent password reset', async ({ page }) => {
    await mockAuth(page, { sendOobCode: { body: { email: EMAIL } } });
    await page.goto('/login');
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByRole('button', { name: 'Forgot password?' }).click();

    await expect(page.getByRole('status')).toHaveText(`Password reset email sent to ${EMAIL}. Check your inbox.`);
    await expect(page.getByRole('button', { name: 'Forgot password?' })).toBeFocused();
});

test('shows a sign-up error under the sign-up fields', async ({ page }) => {
    await mockAuth(page, { signUp: failure('EMAIL_EXISTS') });
    await page.goto('/login');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await fill(page);
    await page.getByLabel('Confirm Password').fill('secret123');
    await page.getByRole('button', { name: 'Create Account' }).click();

    await expect(page.getByRole('alert')).toHaveText('This email is already registered. Try signing in instead.');
    await expect(page.getByLabel('Email')).toBeFocused();
});
