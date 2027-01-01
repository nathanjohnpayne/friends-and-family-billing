import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const mockCreateUser = vi.fn();
const mockSendEmailVerification = vi.fn();
const mockSignIn = vi.fn();
const mockReset = vi.fn();
const mockPopup = vi.fn();

vi.mock('@/lib/firebase.js', () => ({ auth: {}, db: {}, storage: {}, analytics: null }));
vi.mock('firebase/analytics', () => ({ logEvent: vi.fn() }));
vi.mock('firebase/auth', () => ({
    signInWithEmailAndPassword: (...args) => mockSignIn(...args),
    createUserWithEmailAndPassword: (...args) => mockCreateUser(...args),
    sendPasswordResetEmail: (...args) => mockReset(...args),
    sendEmailVerification: (...args) => mockSendEmailVerification(...args),
    signInWithPopup: (...args) => mockPopup(...args),
    GoogleAuthProvider: vi.fn(),
}));

import LoginView from '@/app/views/LoginView.jsx';

async function submitSignup(user) {
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await user.type(screen.getByLabelText('Email'), 'new@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret123');
    await user.type(screen.getByLabelText('Confirm Password'), 'secret123');
    await user.click(screen.getByRole('button', { name: 'Create Account' }));
}

describe('LoginView sign-up email verification', () => {
    beforeEach(() => {
        mockCreateUser.mockReset();
        mockSendEmailVerification.mockReset();
    });

    it('sends a verification email to the newly created account', async () => {
        const newUser = { uid: 'u1', email: 'new@example.com' };
        mockCreateUser.mockResolvedValue({ user: newUser });
        mockSendEmailVerification.mockResolvedValue();
        const user = userEvent.setup();
        render(<MemoryRouter><LoginView /></MemoryRouter>);

        await submitSignup(user);

        await waitFor(() => expect(mockSendEmailVerification).toHaveBeenCalledWith(newUser));
        expect(await screen.findByRole('status')).toHaveTextContent(/verify your email/i);
    });

    it('keeps sign-up non-fatal and shows a delivery warning (not the inbox instruction) when sending fails', async () => {
        mockCreateUser.mockResolvedValue({ user: { uid: 'u1' } });
        mockSendEmailVerification.mockRejectedValue(new Error('quota'));
        const user = userEvent.setup();
        render(<MemoryRouter><LoginView /></MemoryRouter>);

        await submitSignup(user);

        const notice = await screen.findByRole('status');
        expect(notice).toHaveTextContent(/account created/i);
        expect(notice).toHaveTextContent(/couldn.t send the verification email/i);
        expect(notice).toHaveTextContent(/resend it from the banner/i);
        expect(window.sessionStorage.getItem('ffb.verificationSendFailed')).toBe('1');
        expect(notice).not.toHaveTextContent(/check your inbox/i);
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

describe('LoginView wordmark', () => {
    it('pairs the decorative brand mark with the wordmark heading', () => {
        const { container } = render(<MemoryRouter><LoginView /></MemoryRouter>);
        // The mark is aria-hidden, so the heading's name is the wordmark alone.
        const heading = screen.getByRole('heading', { level: 1, name: 'Friends & Family Billing' });
        const mark = heading.querySelector('svg');
        expect(mark).not.toBeNull();
        expect(mark).toHaveAttribute('aria-hidden', 'true');
        // No inline font override: the page inherits the body UI face.
        expect(container.firstChild.style.fontFamily).toBe('');
    });
});

// ── Sign-in layout and pending/error behaviour (#540) ───────────────

const authError = code => Object.assign(new Error(code), { code });

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function renderLogin() {
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/login']}>
            <Routes>
                <Route path="/login" element={<LoginView />} />
                <Route path="/" element={<p>Home page</p>} />
            </Routes>
        </MemoryRouter>
    );
    return user;
}

const button = name => screen.getByRole('button', { name });
const email = () => screen.getByLabelText('Email');
const password = () => screen.getByLabelText('Password');
const confirm = () => screen.getByLabelText('Confirm Password');

const SIGN_IN_CONTROLS = () => [
    button(/continue with google/i), email(), password(),
    button(/^(Sign In|Signing in…)$/), button('Forgot password?'), button('Create account')
];
const SIGN_UP_CONTROLS = () => [
    email(), password(), confirm(), button(/^(Create Account|Creating account…)$/), button('Back to sign in')
];

async function fillSignIn(user) {
    await user.type(email(), 'morgan@example.com');
    await user.type(password(), 'secret123');
}

async function fillSignUp(user, confirmation = 'secret123') {
    await user.click(button('Create account'));
    await user.type(email(), 'morgan@example.com');
    await user.type(password(), 'secret123');
    await user.type(confirm(), confirmation);
}

const precedes = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

function expectTabOrder(controls) {
    return async user => {
        document.activeElement.blur();
        for (const control of controls()) {
            await user.tab();
            expect(control).toHaveFocus();
        }
    };
}

describe('LoginView layout', () => {
    it('orders sign-in as Google, divider, email form, Forgot password, Create account', async () => {
        const user = renderLogin();
        const divider = screen.getByText('or sign in with email');
        expect(precedes(button(/continue with google/i), divider)).toBe(true);
        expect(precedes(divider, email())).toBe(true);
        expect(screen.getByText(/members never sign in/i)).toBeInTheDocument();
        await expectTabOrder(SIGN_IN_CONTROLS)(user);
    });

    it('draws sign-up without Google, with Back to sign in under the button', async () => {
        const user = renderLogin();
        await user.click(button('Create account'));
        expect(screen.queryByRole('button', { name: /google/i })).toBeNull();
        expect(screen.getByText('Create your account')).toBeInTheDocument();
        await expectTabOrder(SIGN_UP_CONTROLS)(user);
    });

    it('offers password managers the right autocomplete values and keeps the constraints', async () => {
        const user = renderLogin();
        expect(email()).toHaveAttribute('autocomplete', 'username');
        expect(password()).toHaveAttribute('autocomplete', 'current-password');
        expect(password()).toBeRequired();
        await user.click(button('Create account'));
        for (const field of [password(), confirm()]) {
            expect(field).toHaveAttribute('autocomplete', 'new-password');
            expect(field).toHaveAttribute('minlength', '6');
            expect(field).toBeRequired();
        }
    });
});

describe('LoginView pending actions', () => {
    beforeEach(() => {
        for (const mock of [mockSignIn, mockCreateUser, mockReset, mockPopup, mockSendEmailVerification]) mock.mockReset();
    });

    const cases = [
        {
            name: 'email sign-in', mock: mockSignIn, controls: SIGN_IN_CONTROLS, label: 'Signing in…',
            start: async user => { await fillSignIn(user); await user.click(button('Sign In')); }
        },
        {
            name: 'Google sign-in', mock: mockPopup, controls: SIGN_IN_CONTROLS, label: 'Signing in…',
            start: async user => { await user.click(button(/continue with google/i)); }
        },
        {
            name: 'password reset', mock: mockReset, controls: SIGN_IN_CONTROLS, label: 'Sign In',
            start: async user => { await user.type(email(), 'morgan@example.com'); await user.click(button('Forgot password?')); }
        },
        {
            name: 'sign-up', mock: mockCreateUser, controls: SIGN_UP_CONTROLS, label: 'Creating account…',
            start: async user => { await fillSignUp(user); await user.click(button('Create Account')); }
        }
    ];

    for (const { name, mock, controls, label, start } of cases) {
        it(`disables every control during ${name} and enables them again after a failure`, async () => {
            const pending = deferred();
            mock.mockReturnValue(pending.promise);
            const user = renderLogin();

            await start(user);

            for (const control of controls()) expect(control).toBeDisabled();
            expect(button(label)).toBeDisabled();

            pending.reject(authError('auth/network-request-failed'));
            await screen.findByRole('alert');
            for (const control of controls()) expect(control).toBeEnabled();
        });
    }

    it('enables the controls again after a reset email is sent and returns focus to Forgot password', async () => {
        const pending = deferred();
        mockReset.mockReturnValue(pending.promise);
        const user = renderLogin();
        await user.type(email(), 'morgan@example.com');
        await user.click(button('Forgot password?'));
        expect(button('Forgot password?')).toBeDisabled();

        pending.resolve();

        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('Password reset email sent to morgan@example.com. Check your inbox.');
        expect(mockReset).toHaveBeenCalledWith({}, 'morgan@example.com');
        for (const control of SIGN_IN_CONTROLS()) expect(control).toBeEnabled();
        expect(button('Forgot password?')).toHaveFocus();
        expect(precedes(password(), status)).toBe(true);
        expect(precedes(status, button('Sign In'))).toBe(true);
    });

    it('signs in with the typed credentials and leaves the page', async () => {
        mockSignIn.mockResolvedValue({});
        const user = renderLogin();
        await fillSignIn(user);
        await user.click(button('Sign In'));
        expect(mockSignIn).toHaveBeenCalledWith({}, 'morgan@example.com', 'secret123');
        expect(await screen.findByText('Home page')).toBeInTheDocument();
    });
});

describe('LoginView errors', () => {
    beforeEach(() => {
        for (const mock of [mockSignIn, mockCreateUser, mockReset, mockPopup, mockSendEmailVerification]) mock.mockReset();
    });

    const target = { email: () => email(), password: () => password(), submit: () => button(/^(Sign In|Create Account)$/) };

    const signInCodes = [
        ['auth/invalid-email', 'Invalid email address.', 'email'],
        ['auth/user-not-found', 'No account found with this email. It may have been created via Google Sign\u2011In.', 'email'],
        ['auth/wrong-password', 'Incorrect password.', 'password'],
        ['auth/invalid-credential', 'Invalid credentials. This account may have been created via Google Sign\u2011In.', 'submit'],
        ['auth/network-request-failed', 'Network error. Please check your connection.', 'submit'],
        ['auth/too-many-requests', 'An error occurred. Please try again.', 'submit']
    ];

    for (const [code, message, where] of signInCodes) {
        it(`shows ${code} between the fields and Sign In, with focus on the ${where}`, async () => {
            mockSignIn.mockRejectedValue(authError(code));
            const user = renderLogin();
            await fillSignIn(user);
            await user.click(button('Sign In'));

            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toBe(message);
            expect(precedes(password(), alert)).toBe(true);
            expect(precedes(alert, button('Sign In'))).toBe(true);
            expect(target[where]()).toHaveFocus();
            if (where === 'submit') {
                expect(email()).not.toHaveAttribute('aria-invalid');
                expect(password()).not.toHaveAttribute('aria-invalid');
            } else {
                expect(target[where]()).toHaveAttribute('aria-invalid', 'true');
                expect(target[where]()).toHaveAccessibleDescription(message);
            }
        });
    }

    const googleCodes = [
        ['auth/popup-closed-by-user', 'Sign-in cancelled. Please try again.'],
        ['auth/popup-blocked', 'Pop-up blocked. Please allow pop-ups for this site.'],
        ['auth/unauthorized-domain', 'This domain is not authorized. Please contact the administrator.']
    ];

    for (const [code, message] of googleCodes) {
        it(`shows ${code} in the same slot and returns focus to Continue with Google`, async () => {
            mockPopup.mockRejectedValue(authError(code));
            const user = renderLogin();
            await user.click(button(/continue with google/i));

            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toBe(message);
            expect(precedes(password(), alert)).toBe(true);
            expect(precedes(alert, button('Sign In'))).toBe(true);
            expect(button(/continue with google/i)).toHaveFocus();
        });
    }

    const signUpCodes = [
        ['auth/email-already-in-use', 'This email is already registered. Try signing in instead.', 'email'],
        ['auth/weak-password', 'Password should be at least 6 characters.', 'password'],
        ['auth/network-request-failed', 'Network error. Please check your connection.', 'submit']
    ];

    for (const [code, message, where] of signUpCodes) {
        it(`shows ${code} between the sign-up fields and the button, with focus on the ${where}`, async () => {
            mockCreateUser.mockRejectedValue(authError(code));
            const user = renderLogin();
            await fillSignUp(user);
            await user.click(button('Create Account'));

            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toBe(message);
            expect(precedes(confirm(), alert)).toBe(true);
            expect(precedes(alert, button('Create Account'))).toBe(true);
            expect(target[where]()).toHaveFocus();
        });
    }

    it('flags a password mismatch on the confirm field without calling Firebase, and announces a repeat', async () => {
        const user = renderLogin();
        await fillSignUp(user, 'secret999');
        await user.click(button('Create Account'));

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Passwords do not match.');
        expect(confirm()).toHaveFocus();
        expect(confirm()).toHaveAttribute('aria-invalid', 'true');
        expect(mockCreateUser).not.toHaveBeenCalled();

        await user.keyboard('{Enter}');
        const repeat = screen.getByRole('alert');
        expect(repeat).toHaveTextContent('Passwords do not match.');
        expect(repeat).not.toBe(alert);
    });

    it('asks for the email above when Forgot password has none, and focuses that field', async () => {
        const user = renderLogin();
        await user.click(button('Forgot password?'));

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Enter your email address above, then click "Forgot password?" again.');
        expect(precedes(email(), alert)).toBe(true);
        expect(email()).toHaveFocus();
        expect(mockReset).not.toHaveBeenCalled();
    });

    const resetCodes = [
        ['auth/user-not-found', 'No account found with this email.', () => email()],
        ['auth/invalid-email', 'Please enter a valid email address.', () => email()],
        ['auth/network-request-failed', 'Unable to send reset email. Please try again.', () => button('Forgot password?')]
    ];

    for (const [code, message, focused] of resetCodes) {
        it(`reports a failed reset (${code}) and ends the busy state`, async () => {
            mockReset.mockRejectedValue(authError(code));
            const user = renderLogin();
            await user.type(email(), 'morgan@example.com');
            await user.click(button('Forgot password?'));

            expect((await screen.findByRole('alert')).textContent).toBe(message);
            expect(focused()).toHaveFocus();
            for (const control of SIGN_IN_CONTROLS()) expect(control).toBeEnabled();
        });
    }

    it('clears the error and the field marking when switching forms', async () => {
        const user = renderLogin();
        await user.click(button('Forgot password?'));
        await user.click(button('Create account'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(email()).not.toHaveAttribute('aria-invalid');
    });
});
