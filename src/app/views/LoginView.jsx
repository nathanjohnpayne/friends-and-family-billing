import { createRef, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    sendPasswordResetEmail,
    sendEmailVerification,
    signInWithPopup,
    GoogleAuthProvider
} from 'firebase/auth';
import { auth, analytics } from '@/lib/firebase.js';
import { logEvent } from 'firebase/analytics';
import { reportVerificationSend } from '../components/EmailVerificationNotice.jsx';
import BrandMark from '../components/BrandMark.jsx';
import Icon from '../components/Icon.jsx';

const googleProvider = new GoogleAuthProvider();

function getErrorMessage(code) {
    switch (code) {
        case 'auth/email-already-in-use':
            return 'This email is already registered. Try signing in instead.';
        case 'auth/invalid-email':
            return 'Invalid email address.';
        case 'auth/user-not-found':
            return 'No account found with this email. It may have been created via Google Sign\u2011In.';
        case 'auth/wrong-password':
            return 'Incorrect password.';
        case 'auth/weak-password':
            return 'Password should be at least 6 characters.';
        case 'auth/network-request-failed':
            return 'Network error. Please check your connection.';
        case 'auth/invalid-credential':
            return 'Invalid credentials. This account may have been created via Google Sign\u2011In.';
        case 'auth/popup-closed-by-user':
            return 'Sign-in cancelled. Please try again.';
        case 'auth/popup-blocked':
            return 'Pop-up blocked. Please allow pop-ups for this site.';
        case 'auth/unauthorized-domain':
            return 'This domain is not authorized. Please contact the administrator.';
        default:
            return 'An error occurred. Please try again.';
    }
}

// The field at fault for the codes that name one. Any other code leaves the
// fields alone, and focus goes back to the control that was used.
function fieldForCode(code) {
    switch (code) {
        case 'auth/email-already-in-use':
        case 'auth/invalid-email':
        case 'auth/user-not-found':
            return 'email';
        case 'auth/wrong-password':
        case 'auth/weak-password':
            return 'password';
        default:
            return null;
    }
}

export default function LoginView() {
    const navigate = useNavigate();
    const [form, setForm] = useState('login'); // 'login' | 'signup'
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [error, setError] = useState(null); // { id, message, target }
    const [success, setSuccess] = useState('');
    const [warning, setWarning] = useState('');
    const [loading, setLoading] = useState(false); // sign-in or sign-up running
    const [resetting, setResetting] = useState(false); // password reset running
    const [focusRequest, setFocusRequest] = useState(null);
    const busy = loading || resetting;

    // The controls focus can be handed back to; one stable set of refs.
    const [refs] = useState(() => ({
        email: createRef(),
        password: createRef(),
        confirm: createRef(),
        submit: createRef(),
        google: createRef(),
        forgot: createRef()
    }));
    const errorCount = useRef(0);

    // A disabled control drops keyboard focus, so focus is handed back only
    // once the controls are enabled again.
    useEffect(() => {
        if (focusRequest && !busy) refs[focusRequest.target].current?.focus();
    }, [focusRequest, busy, refs]);

    const clearMessages = () => { setError(null); setSuccess(''); setWarning(''); setFocusRequest(null); };

    function showError(message, target) {
        errorCount.current += 1; // a repeated message is a new alert, so it is announced again
        setError({ id: errorCount.current, message, target });
        setFocusRequest({ target });
    }

    const fieldProps = name => (error?.target === name
        ? { 'aria-invalid': true, 'aria-describedby': 'login-error' }
        : {});

    async function handleLogin(e) {
        e.preventDefault();
        clearMessages();
        setLoading(true);
        try {
            await signInWithEmailAndPassword(auth, email, password);
            if (analytics) logEvent(analytics, 'login', { method: 'email' });
            navigate('/');
        } catch (err) {
            showError(getErrorMessage(err.code), fieldForCode(err.code) || 'submit');
        } finally {
            setLoading(false);
        }
    }

    async function handleSignup(e) {
        e.preventDefault();
        clearMessages();
        if (password !== confirmPassword) {
            showError('Passwords do not match.', 'confirm');
            return;
        }
        setLoading(true);
        try {
            const credential = await createUserWithEmailAndPassword(auth, email, password);
            if (analytics) logEvent(analytics, 'sign_up', { method: 'email' });
            // Sending email from the app requires a verified account email
            // (enforced server-side by processMailQueue), so send the
            // verification link right away. Non-fatal: sign-up still succeeds,
            // and the AppShell notice offers "Resend verification email".
            let verificationSent = false;
            try {
                if (credential && credential.user) {
                    await sendEmailVerification(credential.user);
                    verificationSent = true;
                }
            } catch (_) { /* surfaced below */ }
            // Signing up signs the user in, and GuestRoute redirects right away,
            // so this view may unmount before its message shows. Record the
            // failure for the AppShell verification notice to surface.
            reportVerificationSend(verificationSent);
            if (verificationSent) {
                setSuccess('Account created! Check your inbox to verify your email. Redirecting…');
                setTimeout(() => navigate('/'), 1000);
            } else {
                setWarning('Account created, but we couldn\u2019t send the verification email. You can resend it from the banner at the top of the app. Redirecting…');
                setTimeout(() => navigate('/'), 4000);
            }
        } catch (err) {
            showError(getErrorMessage(err.code), fieldForCode(err.code) || 'submit');
        } finally {
            setLoading(false);
        }
    }

    async function handleForgotPassword() {
        clearMessages();
        if (!email.trim()) {
            showError('Enter your email address above, then click "Forgot password?" again.', 'email');
            return;
        }
        setResetting(true);
        try {
            await sendPasswordResetEmail(auth, email);
            setSuccess('Password reset email sent to ' + email + '. Check your inbox.');
            setFocusRequest({ target: 'forgot' });
        } catch (err) {
            if (err.code === 'auth/user-not-found') {
                showError('No account found with this email.', 'email');
            } else if (err.code === 'auth/invalid-email') {
                showError('Please enter a valid email address.', 'email');
            } else {
                showError('Unable to send reset email. Please try again.', 'forgot');
            }
        } finally {
            setResetting(false);
        }
    }

    async function handleGoogleSignIn() {
        clearMessages();
        setLoading(true);
        try {
            const result = await signInWithPopup(auth, googleProvider);
            const isNewUser = result?.additionalUserInfo?.isNewUser || false;
            if (analytics) logEvent(analytics, isNewUser ? 'sign_up' : 'login', { method: 'google' });
            navigate('/');
        } catch (err) {
            showError(getErrorMessage(err.code), 'google');
        } finally {
            setLoading(false);
        }
    }

    const messages = (
        <>
            {error && (
                <div key={error.id} id="login-error" role="alert" className="inline-alert inline-alert--error">{error.message}</div>
            )}
            {warning && <div role="status" className="inline-alert inline-alert--warning">{warning}</div>}
            {success && <div role="status" className="inline-alert inline-alert--success">{success}</div>}
        </>
    );

    const switchForm = next => { clearMessages(); setForm(next); };

    return (
        <main className="login-page">
            {/* Wordmark: the Ember brand tile beside the Fraunces name, as the
                nav brand and the frame's .brand pair them. */}
            <h1 className="type-display login-brand"><BrandMark />Friends &amp; Family Billing</h1>
            <p className="login-subtitle">
                {form === 'login' ? 'Sign in to continue' : 'Create your account'}
            </p>

            <div className="login-card">
                {form === 'login' ? (
                    <>
                        <button type="button" ref={refs.google} onClick={handleGoogleSignIn} disabled={busy} className="btn btn-secondary btn-block">
                            <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
                            Continue with Google
                        </button>
                        <div className="login-or">or sign in with email</div>
                        <form onSubmit={handleLogin}>
                            <div className="login-field">
                                <label htmlFor="login-email" className="login-label">Email</label>
                                <input id="login-email" type="email" ref={refs.email} value={email} onChange={e => setEmail(e.target.value)}
                                    required autoFocus autoComplete="username" disabled={busy} {...fieldProps('email')} className="composer-input login-input" />
                            </div>
                            <div className="login-field">
                                <label htmlFor="login-password" className="login-label">Password</label>
                                <input id="login-password" type="password" ref={refs.password} value={password} onChange={e => setPassword(e.target.value)}
                                    required autoComplete="current-password" disabled={busy} {...fieldProps('password')} className="composer-input login-input" />
                            </div>

                            {messages}

                            <button type="submit" ref={refs.submit} disabled={busy} className="btn btn-primary btn-block">
                                {loading ? 'Signing in…' : 'Sign In'}
                            </button>

                            <div className="login-forgot">
                                <button type="button" ref={refs.forgot} onClick={handleForgotPassword} disabled={busy} className="login-link">Forgot password?</button>
                            </div>
                        </form>
                        <hr className="login-rule" />
                        <p className="login-switch">
                            New here?{' '}
                            <button type="button" onClick={() => switchForm('signup')} disabled={busy} className="login-link login-link--strong">Create account</button>
                        </p>
                    </>
                ) : (
                    <>
                        <form onSubmit={handleSignup}>
                            <div className="login-field">
                                <label htmlFor="signup-email" className="login-label">Email</label>
                                <input id="signup-email" type="email" ref={refs.email} value={email} onChange={e => setEmail(e.target.value)}
                                    required autoFocus autoComplete="username" disabled={busy} {...fieldProps('email')} className="composer-input login-input" />
                            </div>
                            <div className="login-field">
                                <label htmlFor="signup-password" className="login-label">Password</label>
                                <input id="signup-password" type="password" ref={refs.password} value={password} onChange={e => setPassword(e.target.value)}
                                    required minLength={6} autoComplete="new-password" disabled={busy} {...fieldProps('password')} className="composer-input login-input" />
                            </div>
                            <div className="login-field">
                                <label htmlFor="signup-confirm" className="login-label">Confirm Password</label>
                                <input id="signup-confirm" type="password" ref={refs.confirm} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)}
                                    required minLength={6} autoComplete="new-password" disabled={busy} {...fieldProps('confirm')} className="composer-input login-input" />
                            </div>

                            {messages}

                            <button type="submit" ref={refs.submit} disabled={busy} className="btn btn-primary btn-block">
                                {loading ? 'Creating account…' : 'Create Account'}
                            </button>
                        </form>
                        <p className="login-switch login-switch--signup">
                            Already have an account?{' '}
                            <button type="button" onClick={() => switchForm('login')} disabled={busy} className="login-link login-link--strong">Back to sign in</button>
                        </p>
                    </>
                )}
            </div>

            <p className="login-footnote">
                <Icon name="lock" />
                One administrator account per billing year. Members never sign in—they use share links.
            </p>
        </main>
    );
}
