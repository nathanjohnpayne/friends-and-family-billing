---
spec_id: ui-components
---

# UI Components

Covers shared, reusable UI components and contexts used across the application: action menus, dialogs, selectors, navigation, status badges, empty states, and toast notifications.

## Test Coverage

- `tests/react/components/ActionMenu.test.jsx`
- `tests/react/components/BillAuditHistoryDialog.test.jsx`
- `tests/react/components/BillingYearSelector.test.jsx`
- `tests/react/components/ConfirmDialog.test.jsx`
- `tests/react/components/Dialog.test.jsx`
- `tests/react/components/EmptyState.test.jsx`
- `tests/react/components/NavBar.test.jsx`
- `tests/react/components/PaymentHistoryDialog.test.jsx`
- `tests/react/components/StatusBadge.test.jsx`
- `tests/react/contexts/ToastContext.test.jsx`

### PaymentMethodsManager

- Renders one row per method, preferred first and then by label. Every state reads in words: "Preferred" and "QR code" chips beside the name (the QR chip also when only `hasQrCode` is set), and "Shown" or "Hidden" for visibility. A long label or detail wraps.
- Each editable row has a "Set preferred" text button (absent on the preferred method), a switch named by the method with "Shown" or "Hidden" beside it, and an action menu with Edit and Remove (keyboard behavior as in the other row menus).
- Supports 7 payment method types: Venmo, Zelle, Cash App, PayPal, Apple Cash, Check, Other. Check has distinct fields (name, address, phone) instead of handle/URL.
- The add row offers only types not yet configured and names the others still available. When all types are configured, shows "All payment methods configured." instead.
- Edit dialog: every field is labelled; it validates E.164 phone, http(s) URL and the check mailing address. A failed save shows the message under the field it names, marks only that field invalid, ties the message to it and focuses it. QR upload (PNG or JPEG), replace and remove, with a preview.
- Remove confirmation dialog; calls `onUpdate` with the method filtered out.
- When `readOnly`, there is no switch, "Set preferred", menu or add row; the row states stay readable.
- `embedded` (Invoicing's "Configure" dialog) drops the card and the "Payment Methods" heading, which the dialog title already carries.
- Used on the Settings page and in the Invoicing tab's "Configure" dialog (`tests/react/views/SettingsView.integration.test.jsx`). At 600 px and below a row's controls wrap under its detail and are 44 px touch targets (`tests/e2e/settings.spec.js`).

## Acceptance Criteria

### ActionMenu

- Renders a trigger button but not the dropdown initially.
- Opens the dropdown on trigger click; closes on second click, Escape key, or outside click.
- Calls item `onClick` handler when a menu item is clicked.
- Supports danger-styled menu items and an `ActionMenuSeparator` (`role="separator"`) between item groups.
- Sets `aria-expanded` on the trigger to reflect open/closed state; the trigger carries `aria-haspopup="menu"`.
- The default trigger is a decorative ellipsis icon; the accessible name comes from `label` alone.

### BillAuditHistoryDialog

- Renders a chronological event list filtered to the specific bill.
- Shows event type descriptions ("Bill created", "Bill updated") and details (amount change with arrow notation, member added/removed, creation frequency).
- Shows "No history recorded yet" when no events exist.
- Filters events so only events for the specified billId are shown.
- Renders nothing when `open` is false.

### BillingYearSelector

- Renders two Settings cards. "Billing year" holds the "Active year" selector (calls `switchYear`) and "Review & start <next year>", which opens the Year-End Review; it is disabled once a next year exists and absent for an archived year (`specs/year-end-review.md`). Forward transitions (Start Settlement, Close Year, Archive Year) live on the dashboard.
- "Correct a closed year" says when reopening is right (ADR 0007) and always shows "Back to Open" and "Reopen to Settling". Only a settling year enables the first and only a closed year the second; a note tied to both buttons says why in words. An open or archived year enables neither.
- Each backward transition asks for confirmation before calling `setYearStatus`; both cards are busy while it saves, and a failure shows an error toast.

### ConfirmDialog

- Renders nothing when `open` is false.
- Renders title, message, any `children` under the message, confirm button (with custom label), and Cancel button when open.
- Calls `onConfirm` on confirm button click.
- Calls `onCancel` on Cancel click, Escape key, or overlay click.
- Supports destructive styling via `destructive` prop and primary styling by default.

### Dialog

- The one modal primitive (#527, RD-14); every dialog in `src/app/` renders through it and none keeps its own overlay markup.
- Renders nothing when `open` is false; otherwise portals an overlay and a `role="dialog"` card with `aria-modal="true"` into `document.body`, labelled by its title (or `ariaLabel` when there is no title).
- The title and footer (`footer`) stay fixed while the body scrolls; with `onSubmit`, body and footer are wrapped in one form.
- On open, focus moves to `initialFocusRef`, else an `autoFocus` child, else the first focusable control; Tab and Shift+Tab are trapped inside the topmost dialog; on close, focus returns to the control that opened it.
- Escape and an overlay click close only the topmost dialog (each can be turned off with `closeOnEscape` / `closeOnOverlayClick`); a click inside a stacked child never closes its parent.
- A dialog opened from a dialog (Edit Payment or Reverse Payment over Payment History) paints above it.
- Page scroll is locked while any dialog is open and restored when the last one closes.
- Desktop and tablet: a centred card, 440 px or 600 px (`wide`). At 600 px and below: a bottom sheet with a grab handle, full-width 44 px footer buttons with the primary action last, and a footer that stays visible while the content scrolls.

### EmptyState

- Renders the title as a heading (display face) and an optional message.
- Renders the icon when provided, hidden from assistive technology (`aria-hidden`).
- Renders an action slot (e.g., one or more pill buttons).
- Omits optional sections when not provided.

### NavBar

- Renders the brand link, the Dashboard, Manage and Settings links (a navigation landmark named "Main"), the year pill and the user menu, which holds Sign Out. The menu button is named "Account menu for <name>" at every width.
- The year pill shows the active year and its lifecycle status in words (Open, Settling, Closed or Archived; a year without a status reads Open), with a dot that only repeats the status. It is absent until a year has loaded.
- Marks the current route's link as active with `aria-current="page"`.
- At 600 px and below the top links are hidden and `TabBar` (a landmark named "Main tab bar", rendered by `AppShell` after the page content) shows the same three links fixed to the bottom, padded by the safe-area inset. The page, focus scrolling and toasts clear it. The wordmark shortens to "FFB" at 700 px and below, and the user name drops at 900 px and below.

### ManageView

- Renders the five tabs (landmark "Manage sections") with counts: Members, Bills, Review Requests (open plus in review) and Refund Notices (active not-received reports). Invoicing has none.
- A count is drawn only when positive: it is omitted while its list is loading, when it failed to load and when it is empty.
- The request counts come from `useDisputes` and `useRefundNotices`, whose mounted instances share loads and changes (`hookPeers.js`), so the strip follows the tab under it.
- When the strip scrolls, the active tab is brought fully into view without scrolling the page.

### PaymentHistoryDialog

- Renders a payment list with method labels (Venmo, Cash) for a specific member.
- Shows "Total Paid" and "Remaining Balance" summary.
- Shows a reverse button for each non-reversed payment; hides reverse buttons when `readOnly`.
- Shows "No payments recorded yet." when no payments exist.
- Renders nothing when `open` is false.

### StatusBadge

- `getPaymentStatus` returns null for zero total, "outstanding" for zero paid, "partial" for partial payment, "settled" for full payment, and "credit" for excess payment (the household holds a Credit; RD-09 renamed the former "overpaid" variant).
- Renders a glyph and a text label for every known status ("Outstanding", "Partial", "Settled", "Review request", "Credit"), so status is never carried by colour alone (RD-03). The glyph is decorative (`aria-hidden`); the label carries the meaning.
- Colours come from the status-palette tokens in `design-tokens.css` (`--color-status-<variant>-fg` on `--color-status-<variant>-bg`).
- Renders nothing for unknown or null status values.

### ToastContext

- `showToast(message, { kind })` displays a toast message; `kind` is `'success'` (default, `role="status"`, polite) or `'failure'` (the Outstanding-red variant, `role="alert"`, assertive). Failure messages still say what failed, so colour is never the only cue. Long messages wrap; on a phone the toast spans the width above the tab bar.
- Auto-dismisses after 3 seconds.
- Can be manually dismissed via a dismiss button.
- Replaces the previous toast when a new `showToast` call is made.
- Throws when `useToast` is used outside of `ToastProvider`.
