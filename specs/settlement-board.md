---
spec_id: settlement-board
---

# Settlement Board

Covers the settlement board component for tracking household payment status, the bills tab for managing bills, and the dashboard view for high-level billing year overview.

## Test Coverage

- `tests/react/components/SettlementBoard.test.jsx`
- `tests/react/components/UsageChargeDialog.test.jsx`
- `tests/react/components/ServiceCreditDialog.test.jsx`
- `tests/react/components/PaymentHistoryDialog.test.jsx`
- `tests/react/views/BillsTab.test.jsx`
- `tests/react/views/DashboardView.test.jsx`

## Acceptance Criteria

### SettlementBoard Component

- Renders nothing when there are no family members.
- Renders a "Settlement Board" header with filter chips (All, Outstanding, Partial, Settled, Credit, Open review), each with a count.
- Shows "Linked Groups N" count in the filter bar when households with linked members exist.
- Shows only parent and independent members as top-level cards; linked children are nested under their parent.
- Displays "Outstanding" badge for unpaid members and "Settled" badge for fully paid members.
- The household card status is derived from the household's Net Contribution (gross paid minus recorded refunds/carry-forwards), not gross payments: a household whose Net Contribution equals its owed reads "Settled" even when gross paid exceeds owed (e.g. after a refund), while a household carrying an unresolved overpayment reads "Credit".
- Card header shows Annual/Paid/Balance summary boxes; Balance shows "Paid" when settled. When canonical household credit cents are positive, the third box shows "Credit" with its checked dollar alias instead of "Balance". Household components are projected before differencing, so internal member imbalance nets out (ADR 0001/0010); no epsilon threshold decides credit.
- The Balance, the Record-Payment action, and the payment-dialog balance all derive from the net shortfall (`owed − Net Contribution`), consistent with the card status. A household pushed below its owed (e.g. by a refund/carry-forward) shows a collectable Balance and the Record Payment action rather than "Paid"; the Paid box continues to show gross money received.
- The `owed` used for status, Balance, and Credit is the household owed **after active Service Credits** (#321): a `−owed` adjustment lowers it, so a service that was canceled/discounted reduces the collectable Balance and, for an already-paid household, surfaces a Credit. The displayed Annual figure and the bill breakdown formula remain the gross bill split (the bill's own amount is unchanged, Option B).
- Card header shows a "+N" badge next to the member name for households with linked members.
- Displays "Household includes N linked member(s)" text for members with linked members, and "Individual" for standalone members.
- Cards expand via a "Details / Hide details" toggle to show bill breakdown, linked members, and household total.
- Expanded view shows sections in a consistent top-to-bottom order: (1) Primary Member Calculation, (2) Linked Members, (3) Household Total. Each linked member row has Annual/Paid/Balance summary boxes matching the parent card layout.
- Each linked member row is clickable and toggles an individual bill breakdown section; all linked member breakdowns default to collapsed.
- Expanded linked member breakdown shows each bill with a formula and result, matching the primary member breakdown format.
- When a linked member shares the same bill set as the primary member, the expanded breakdown shows "Same bills as [primary name]" instead of individual formulas.
- When a linked member has a different bill set, the expanded breakdown shows their unique bill formulas and a per-member total.
- Linked member expand/collapse state is independent per member within a household.
- Bill breakdown shows "Primary Member Calculation" header for households; each bill row displays a formula showing the split math (e.g., "$300.00 / month × 12 ÷ 8 members = $450.00").
- Bill breakdown includes per-person subtotal and household grand total rows.
- Filter chips filter the displayed cards by payment status; shows "No households match this filter." when no cards match.
- Every household with valid figures is in exactly one of Outstanding, Partial, Settled and Credit. The Settled chip counts households whose balance is exactly zero, and the Credit chip counts households holding a Credit. The two together equal `paidCount` from `calculateSettlementMetrics`, which is the dashboard's Settled KPI, so the Settled chip alone is lower than the KPI whenever a household holds a Credit (#553).
- Open review is cross-cutting: it counts households with an open or in-review Review Request, whatever their payment status.
- Expanded detail shows primary actions (Record Payment, Payment History, Text Invoice) as direct buttons.
- Secondary actions (Email Invoice, Generate Share Link, Manage Share Links) are in a three-dot overflow menu.
- Shows "Record Payment" button for outstanding members; hides it when `readOnly` is true or when the member is fully settled.
- Shows "Issue Refund" (#318) only for an available household with positive canonical credit cents; hides it when `readOnly`. The Credit includes an unused carried-in credit (#688): a household with $60 of bills and a $132 carried credit reads Credit $72.00, the dialog defaults to and is capped at $72.00, and after that refund it reads Settled. The dialog defaults to the checked credit alias and retains its existing amount parsing, method selector and required reason. Both the UI cap and `service.issueRefund` reproject the complete proposed raw disposition ledger against the existing owed components before accepting the refund; neither adds a rounded request to an old component or uses a tolerance. The callback remains `{ memberId, amount, method, reason }`.
- On the dashboard, `onIssueRefund` records the authoritative `creditAdjustment` via `service.issueRefund` and then fires a Refund Notice (#319) keyed to that `creditAdjustmentId` (member email + outbound `refund_notice` Request) as a non-blocking follow-up; an error in the notice path does not block the recorded refund.
- Opens a payment dialog with amount input, method selector, and "Save Payment" button on "Record Payment" click.
- Validates payment amount before submission (shows "Enter a valid amount." for invalid input).
- Calls `onRecordPayment` with memberId, amount, method, and note when submitted.
- Shows a distribute checkbox (checked by default) for household members in the payment dialog; passes `distribute: true` in the callback.
- When settled, shows "Payment History" instead of "Record Payment" in the expanded detail.

### Deferred Usage Charges (#317)

- For a household carrying one or more *deferred* Usage Charges (`owedAdjustments[]` records with `kind: 'usage_charge'` and `status: 'deferred'`), the card header shows a "Pending charges: $X.XX" line with the household running total and a charge count. The total aggregates the primary member plus their linked members (household grain, ADR 0001). Households with no deferred charges show no pending-charges line.
- Deferred Usage Charges are NOT-YET-DUE: they do not change the Annual, Paid, Balance, or status figures, and they do not affect the Record-Payment gate. A household with a large deferred charge but fully-paid bills still reads "Settled".
- The expanded card shows an "Add Charge" action when not read-only and an `onAddCharge` handler is provided; clicking it calls `onAddCharge(memberId)`. The action is hidden when `readOnly` is true.

### Off-cycle Billing — Bill Charges (Charge Notice, #320)

- The expanded card shows a "Bill Charges" action when the household carries one or more deferred Usage Charges (aggregated at the household grain, ADR 0001), an `onBillCharges` handler is provided, and the year is not read-only; clicking it calls `onBillCharges(memberId)` keyed to the household primary. The action is hidden when `readOnly` is true and when the household has no deferred charges.
- A **billed** usage charge raises the household's owed: `SettlementBoard` threads `owedAdjustments` into `getHouseholdFinancials`, so the card's **Balance**, **status**, and the Record-Payment gate reflect it (an unpaid billed charge reads Outstanding and keeps Record Payment, matching the dashboard Outstanding KPI). A leftover carried-in credit pays a billed charge as a payment would (owner decision on #688): bills $60, carried credit $132 and a $50 billed charge read Credit $22.00, not Outstanding $50.00. The **Annual** figure stays the gross bill split. A deferred charge remains a not-yet-due pending figure and never raises owed.

### ChargeNoticeDialog Component (#320)

- Renders nothing when `open` is false.
- When open, shows the member name, a "Bill Charges" title, and a preview of the candidate deferred charges (description, incurred date, amount) with a combined total.
- Defaults the period to **all** deferred charges; a "This month" preset narrows the preview (and the resulting selection) to charges incurred in the current calendar month.
- On confirm ("Bill & Notify"), calls `onConfirm(chargeIds)` with the ids of the selected charges (chronological) and closes; "Bill & Notify" is disabled and an empty state shows when no charges match the period. Calls `onClose` on Cancel and on Escape.

### DashboardView — Bill Charges

- The dashboard wires the settlement board's "Bill Charges" action to a `ChargeNoticeDialog` seeded with the household's deferred charges; confirming calls `service.billDeferredCharges({ memberId, chargeIds })`, then issues the outbound Charge Notice via `issueChargeNotice` (share link + member email; the email is non-fatal) and shows a confirmation toast. `issueChargeNotice` returns `emailError` when the member email could not be sent (e.g. the sender's email is unverified), and the toast then says the notice was recorded but the email could not be sent instead of "Charge Notice sent". `issueRefundNotice` returns `emailError` the same way and the dashboard toasts a Refund Notice email failure. `issueChargeNotice` is passed the **post-billing** `owedAdjustments` read from `service.getState()` after the mutation — not the stale pre-mutation prop — so the minted share link reflects the just-billed charges as billed, never as still-pending. The dashboard's KPIs thread `owedAdjustments` into `calculateSettlementMetrics`, so an unpaid billed charge raises the Outstanding KPI and a deferred charge does not.

### UsageChargeDialog Component

- Renders nothing when `open` is false.
- When open, shows the member name and fields for Amount ($), Description, and Incurred date, plus a cue that the charge is deferred / not billed yet.
- Calls `onSubmit` with `{ amount, description, incurredDate }` (amount parsed to a number) on Save Charge.
- Blocks submit and shows a validation error for a non-positive amount or a missing description.
- Calls `onClose` on Cancel and on Escape.

### DashboardView — Add Charge

- The dashboard wires the settlement board's "Add Charge" action to a `UsageChargeDialog`; submitting records the charge via `service.recordUsageCharge({ memberId, amount, description, incurredDate })` and shows a confirmation toast indicating the charge is pending and not yet billed.

### DashboardView — Deferred charges indicator (#322)

- When one or more households carry still-`deferred` Usage Charges, the dashboard shows a "Deferred charges" indicator (`data-testid="deferred-charges-indicator"`) stating the aggregate deferred total across households (ADR 0001 grain) and the charge count, noting the charges are not yet billed and will carry forward to next year (ADR 0006). The indicator is hidden when no household carries a deferred charge. Already-carried (`status: 'carried_forward'`), voided, and billed charges are excluded from the indicator (only `status: 'deferred'` usage charges count).

### ServiceCreditDialog Component (#321, ADR 0005)

- Renders nothing when `open` is false.
- When open, shows the bill name being credited and fields for Amount ($), Reason, and Incurred date, plus a cue that the bill itself is unchanged (Option B).
- Offers an "Apply to" choice: **Whole bill** (default — the amount is split among the bill's members) vs **a specific member** (a per-member variant); selecting "a specific member" reveals a member select populated from the bill's members.
- Calls `onSubmit` with `{ amount, reason, incurredDate }` for the bill-level case, plus `memberId` for the per-member case (amount parsed to a number, member id coerced to the stored type). Save on "Save Credit".
- Blocks submit and shows a validation error for a non-positive amount or a missing reason.
- Calls `onClose` on Cancel and on Escape. A throwing `onSubmit` (e.g. a service error) is shown inline and the dialog stays open — errors are never swallowed (mirrors `UsageChargeDialog` and the #318 refund dialog).

### BillsTab — Issue Service Credit (#321)

- Each bill's action menu shows an "Issue Service Credit" item when not read-only; it is hidden when the year is read-only. (A Service Credit is bill-level, so its entry point lives on the bill, the closest precedent to where bills are managed.)
- Clicking it opens a `ServiceCreditDialog` scoped to that bill (its member list filtered to the bill's assigned members). On submit it records the credit via `service.recordServiceCredit({ billId, amount, reason, incurredDate, memberId? })` and shows a confirmation toast. The bill is unchanged (Option B).

### BillsTab View

- Renders bill count in the header (e.g., "Bills (1)").
- Renders bill cards with name and formatted amount (e.g., "$100.00 / month").
- Shows annualized cost summary and split summary with member count.
- Shows "+ Add Bill" button when the year is open; hides it when read-only.
- Read-only years show "View History" in the action menu but hide mutation actions (Convert, Edit Website, Remove Bill).
- Add Bill composer opens with name and amount inputs; calls `service.addBill` on submit; shows validation error when addBill throws.
- Expand split section to show member checkboxes; toggling a checkbox calls `service.toggleBillMember`.
- Delete confirmation dialog appears on "Remove Bill"; calls `service.removeBill` on confirm.
- Shows empty state ("No bills yet") when no bills exist.
- Action menu shows "Open Website" when a bill has a website URL, "Convert to Annual/Monthly" frequency toggle, and "Edit Website"/"Add Website" options.
- Frequency conversion dialog shows current and target frequency, and calls `service.updateBill` with converted values on confirm.
- Website edit dialog shows URL input and calls `service.updateBill` on save.

### DashboardView

- Renders billing year pill (no status badge—lifecycle state is communicated solely through the stepper).
- Renders lifecycle bar (stepper) with all four statuses: Open → Settling → Closed → Archived. The stepper is the single authoritative lifecycle indicator on the dashboard.
- Renders a forward lifecycle action button between the stepper and KPI grid:
  - Open state: "Start Settlement" (enabled).
  - Settling state, not ready: "Close Year" (disabled) with hint text showing how many members are still outstanding.
  - Settling state, all paid: "Close Year" (enabled).
  - Closed state: "Archive Year" (enabled).
  - Archived state: no button.
  - Each enabled button triggers a ConfirmDialog before executing the transition.
- Renders KPI cards for Outstanding, Owed to Members, Settled, and Open Reviews (4 cards; Status card removed as redundant with stepper).
- The "Owed to Members" KPI shows the sum of unresolved household credits (`totalCreditsOwed`), distinct from "Outstanding"; it reads "None" when zero and a dollar amount otherwise, with the subtitle "Unresolved credits".
- Open Reviews card shows "Review requests" subtitle text below the count. The count excludes Refund Notices (`kind === 'refund_notice'`)—they are outbound/cooperative, surfaced on their own Refund Notices tab, never in this KPI (#319).
- Renders progress bar with percentage and settlement message.
- Progress bar headline is accurate for every lifecycle phase: "Planning in progress" (Open, < 100%), "Ready to start settlement" (Open, 100% settled), "Settlement in progress" (Settling), "Settlement complete" (Settling, all paid), "Year closed" (Closed), "Archive view" (Archived).
- Shows empty state ("Add members and bills") when no members exist.
- Shows loading state ("Loading...") when data is loading.
- Backward lifecycle transitions (Back to Open, Reopen to Settling) are not available on the dashboard; they remain exclusively in Settings → Billing Controls.

### Payment History — reversal-after-refund warning (#331, ADR 0003)

The `PaymentHistoryDialog` is opened from the household card's "Payment History" action (`onViewHistory(member.id)`), so it is scoped to the household primary; its `creditAdjustments`, `owedAdjustments`, and the reopened-adjustment set are threaded in from the dashboard.

- An active recorded Refund (`type: 'refund'`, `status !== 'cancelled'`, across the current household) triggers "Reverse Payment — Refund on Record" independently of money validity. The projected warning uses the complete proposed raw payment ledger (the original marked reversed plus its negative reversal), through the same household cent authority as settlement; it never adds a raw reversed amount to an old cent balance. A negative candidate balance leaves the household in credit, zero leaves it settled, and a positive balance becomes Outstanding (or increases an existing Outstanding balance). The warning states that the refund is not automatically clawed back. If source projection is unavailable, retain the refund-presence warning and existing unavailable wording without a projected money claim. Confirmation remains nonblocking, preserving audit, correction and reversal access.
- The warning is **non-blocking**: the "Reverse" action stays available and proceeds on confirm. Reversing is the correct, automatic mechanism — gross paid drops, Net Contribution falls, the household reads Outstanding — and the refund record is left in place (append-only).
- A household with **no** active recorded refund (none, all cancelled, or only carried-forward credits with `type: 'carry_forward'`) shows the unchanged confirmation ("Reverse the $X payment from <date>? This creates a reversal entry in the audit trail.") titled "Reverse Payment" — the existing reverse flow is untouched.
