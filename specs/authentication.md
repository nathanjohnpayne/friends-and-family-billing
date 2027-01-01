---
spec_id: authentication
---

# Authentication

Covers the Firebase authentication context provider and route guards for authenticated/unauthenticated access.

## Test Coverage

- `tests/react/contexts/AuthContext.test.jsx`
- `tests/react/routes.test.jsx`
- `tests/react/views/LoginView.test.jsx`
- `tests/react/components/EmailVerificationNotice.test.jsx`

## Acceptance Criteria

### AuthProvider Context

- Renders without error and exposes loading state via `useAuth`.
- Provides the user object (with email) after Firebase `onAuthStateChanged` resolves with a user.
- Provides `null` user when `onAuthStateChanged` resolves with null (signed out).

### Route Guards -- Unauthenticated

- Navigating to `/` when not signed in redirects to `/login` and shows "Sign in to continue".
- Navigating to `/login` when not signed in shows the login page.

### Route Guards -- Authenticated

- Navigating to `/login` when signed in redirects to `/dashboard` (GuestRoute), hiding the login page.
- `/dashboard` shows the Dashboard view with the nav bar displaying the user's email and a "Sign Out" button.
- `/` redirects to `/dashboard` and renders the nav bar with Dashboard, Manage, and Settings links.
- Unknown routes (e.g., `/unknown`) redirect to `/dashboard`.
- `/manage/members` renders the manage view with Members, Bills, Invoicing, and Review Requests tabs.
- `/settings` renders the Settings view.

### Sign-in page (`LoginView`)

- The sign-in form reads, in order: Continue with Google, a divider, Email and Password, Sign In, Forgot password, and a "New here? Create account" footer line. The sign-up form has Email, Password, Confirm Password, Create Account and "Back to sign in", with no Google button. Both carry the footnote that members never sign in.
- While a sign-in, sign-up or password reset runs, every control is disabled, including Google, the fields, Forgot password and the switch between forms.
- Errors and reset or sign-up messages appear between the fields and the submit button, including Google errors.
- After an error, focus goes to the field at fault (marked `aria-invalid` and described by the error) when the code names one, and otherwise to the control that was used. A sent reset email returns focus to Forgot password.

### Email-verification notice

- Shown on every signed-in page while an email/password account is unverified, with a Resend button. A failed send at sign-up, a sent resend and a failed resend are each reported in the notice.
