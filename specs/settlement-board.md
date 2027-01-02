---
spec_id: settlement-board
---

# Settlement Board

Covers the settlement board component for tracking household payment status, the bills tab for managing bills, and the dashboard view for high-level billing year overview.

## Test Coverage

- `tests/react/components/SettlementBoard.test.jsx`
- `tests/react/components/ActionMenu.test.jsx`
- `tests/e2e/settlement-actions.spec.js`
- `tests/react/components/UsageChargeDialog.test.jsx`
- `tests/react/components/ServiceCreditDialog.test.jsx`
- `tests/react/components/PaymentHistoryDialog.test.jsx`
- `tests/react/views/BillsTab.test.jsx`
- `tests/react/views/BillsTab.service.test.jsx`
- `tests/react/views/BillsTab.removeBill.test.jsx`
- `tests/e2e/bills.spec.js`
- `tests/react/views/DashboardView.test.jsx`

## Acceptance Criteria

### SettlementBoard Component

- Renders nothing when there are no family members.
- Renders a "Settlement Board" header with filter chips (All, Outstanding, Partial, Settled, Credit, Open review), each with a count.
- Shows "Linked Groups N" count in the filter bar when households with linked members exist.
- Shows one card per household, keyed by the household contact; an individual is a household of one (#554). A card is titled "Lindqvist household" from the stored household name or the contact's surname (`getHouseholdName`), by its members' first names ("Alice & Carol") when neither exists, and by the member's own name for an individual. That title also names the card's region, its Send and Adjust menus and the "For:" line of its payment and refund dialogs.
- Displays "Outstanding" badge for unpaid members and "Settled" badge for fully paid members.
- The household card status is derived from the household's Net Contribution (gross paid minus recorded refunds/carry-forwards), not gross payments: a household whose Net Contribution equals its owed reads "Settled" even when gross paid exceeds owed (e.g. after a refund), while a household carrying an unresolved overpayment reads "Credit".
- Card header shows the household's Owed, Paid and Balance; Balance shows "Paid" when settled. Owed is the `owed` of `getHouseholdFinancials`, the same value the status and Balance use, so the three figures agree with each other. When canonical household credit cents are positive, the third figure is "Credit" with its checked dollar alias instead of "Balance". Household components are projected before differencing, so internal member imbalance nets out (ADR 0001/0010); no epsilon threshold decides credit.
- The Balance, the Record-Payment action, and the payment-dialog balance all derive from the net shortfall (`owed − Net Contribution`), consistent with the card status. A household pushed below its owed (e.g. by a refund/carry-forward) shows a collectable Balance and the Record Payment action rather than "Paid"; the Paid box continues to show gross money received.
- The `owed` used for status, Balance, and Credit is the household owed **after active Service Credits** (#321): a `−owed` adjustment lowers it, so a service that was canceled/discounted reduces the collectable Balance and, for an already-paid household, surfaces a Credit. The Owed figure on the card is this same value; the bill breakdown formulas and each member's bill total stay the gross bill split (the bill's own amount is unchanged, Option B).
- Card header shows one avatar per member in a cluster, and under the title the members' first names and the member count ("Erik & Anna · 2 members"), or "Individual" for a household of one.
- Nothing on the card ranks one member over another. Members are listed in the order of the member list, in identical rows at one level; there is no nesting, indentation, "+N" badge or "same bills as" shorthand. In a household of more than one, a "Contact" tag marks the household contact, wherever that member falls in the list; it means who is written to, not who pays.
- The whole card header toggles the detail for a pointer, and a "Details / Hide details" button inside it, with `aria-expanded`, does the same for the keyboard and screen readers.
- Each member row shows that member's own Owed, Paid and Balance and a status badge. The figures come from `getHouseholdFinancials` applied to the member alone: their bill shares, payments, active Service Credits and billed Usage Charges, which are recorded per member. A member who paid past their own share reads Settled, never Credit, because a Credit belongs to the household (ADR 0001). In a household of one the row repeats the card header's figures and status, Credit included.
- The carried opening balance and recorded refunds or carry-forwards are records of the household that are only stored under the contact's id. They are never in a member's row. When not zero, each is listed once below the members, above the total.
- A household of more than one ends with one "Household total · N members" line giving owed, paid, and the balance, credit or "settled", equal to the card header. An individual gets a "Total" line only when the household has a carried balance or a refund. As in ADR 0010, member amounts rounded on their own can differ from the household total by a cent, and no rounding row is added. They can also differ when one member's Service Credits exceed their own bills, because Owed never goes below zero.
- Each member row has its own breakdown toggle ("2 bills · show breakdown"), independent of the other rows. Breakdowns start closed in a household and open for an individual, whose row repeats the card header.
- A member's breakdown lists each of their bills with a formula showing the split math (e.g., "$300.00 / month × 12 ÷ 8 members = $450.00"), then "Total (name)". Active Service Credits and billed Usage Charges follow, with an "Owed (name)" line, and then any pending usage charges, marked not yet billed.
- When the household's figures are unavailable, the card keeps its members, bill counts and Contact tag, and shows no money and no breakdown.
- Filter chips filter the displayed cards by payment status; shows "No households match this filter." when no cards match.
- Every household with valid figures is in exactly one of Outstanding, Partial, Settled and Credit. The Settled chip counts households whose balance is exactly zero, and the Credit chip counts households holding a Credit. The two together equal `paidCount` from `calculateSettlementMetrics`, which is the dashboard's Settled KPI, so the Settled chip alone is lower than the KPI whenever a household holds a Credit (#553).
- Open review is cross-cutting: it counts households with an open or in-review Review Request, whatever their payment status.
- The expanded detail's action row holds, in order, the state-matched primary button (Record Payment or Issue Refund, when offered), a "Send" menu, an "Adjust" menu and "Payment history" as a quiet link-style button (#555). At phone width the row wraps two to a line.
- The Send menu lists "Email invoice…" and, for a contact with a phone number, "Text invoice…", then "New share link…" and "Manage share links…". Both invoice items and "New share link…" need available figures; "Manage share links…" is always there, so the Send menu is always shown.
- The Adjust menu lists "Add usage charge…" and "Bill charges · $X", under the conditions in the Deferred Usage Charges and Bill Charges sections, followed by the note "Service credits are issued from the bill (Manage → Bills)." With neither item, there is no Adjust menu.
- A closed or archived year has no primary button and no Adjust menu. It keeps the Send menu and Payment history.
- The two menu triggers are named for the household ("Send to Lindqvist household", "Adjust Lindqvist household"). Opening a menu focuses its first item (Arrow Up on the trigger focuses the last); the arrow keys, Home and End move; choosing an item or Escape closes it and returns focus to the trigger, as does closing the dialog the item opened; tabbing out closes it. A menu that would not fit between the trigger and the bottom of the clear area (the top of the phone tab bar) opens above the trigger when there is more room there.
- Shows "Record Payment" button for outstanding members; hides it when `readOnly` is true or when the member is fully settled.
- Shows "Issue Refund" (#318) only for an available household with positive canonical credit cents; hides it when `readOnly`. The Credit includes an unused carried-in credit (#688): a household with $60 of bills and a $132 carried credit reads Credit $72.00, the dialog defaults to and is capped at $72.00, and after that refund it reads Settled. The dialog defaults to the checked credit alias and retains its existing amount parsing, method selector and required reason. Both the UI cap and `service.issueRefund` reproject the complete proposed raw disposition ledger against the existing owed components before accepting the refund; neither adds a rounded request to an old component or uses a tolerance. The callback remains `{ memberId, amount, method, reason }`.
- While a recorded refund of the household has an active not-received report (ADR 0003), the card header shows a pill with that refund's amount, "$15.00 refund reported not received". If the stored amount is unusable, the pill says "Refund reported not received" with no amount. Issue Refund is withheld, whatever the size of the credit, and the expanded card says in text that the report must be resolved in Manage, under Refund Notices. An open refund dialog closes if a report arrives. A cancelled refund record and a closed year do not trigger this (#554).
- On the dashboard, `onIssueRefund` records the authoritative `creditAdjustment` via `service.issueRefund` and then fires a Refund Notice (#319) keyed to that `creditAdjustmentId` (member email + outbound `refund_notice` Request) as a non-blocking follow-up; an error in the notice path does not block the recorded refund.
- Opens a payment dialog with amount input, method selector, and "Save Payment" button on "Record Payment" click.
- Validates payment amount before submission (shows "Enter a valid amount." for invalid input).
- Calls `onRecordPayment` with memberId, amount, method, and note when submitted.
- Shows a distribute checkbox (checked by default) for household members in the payment dialog; passes `distribute: true` in the callback.
- When settled, there is no "Record Payment" button; "Payment history" remains.

### Deferred Usage Charges (#317)

- For a household carrying one or more *deferred* Usage Charges (`owedAdjustments[]` records with `kind: 'usage_charge'` and `status: 'deferred'`), the card header shows a "Pending charges: $X.XX" line with the household running total and a charge count. The total covers every member of the household (household grain, ADR 0001), and each member's own pending amount is in their breakdown. Households with no deferred charges show no pending-charges line.
- Deferred Usage Charges are NOT-YET-DUE: they do not change the Owed, Paid, Balance, or status figures, and they do not affect the Record-Payment gate. A household with a large deferred charge but fully-paid bills still reads "Settled".
- The Adjust menu offers "Add usage charge…" when not read-only and an `onAddCharge` handler is provided; clicking it calls `onAddCharge(memberId)`. The action is hidden when `readOnly` is true.

### Off-cycle Billing — Bill Charges (Charge Notice, #320)

- The Adjust menu offers "Bill charges · $X" (the household's pending total) when the household carries one or more deferred Usage Charges (aggregated at the household grain, ADR 0001), an `onBillCharges` handler is provided, the figures are available, and the year is not read-only; clicking it calls `onBillCharges(memberId)` keyed to the household contact. The action is hidden when `readOnly` is true and when the household has no deferred charges.
- A **billed** usage charge raises the household's owed: `SettlementBoard` threads `owedAdjustments` into `getHouseholdFinancials`, so the card's **Balance**, **status**, and the Record-Payment gate reflect it (an unpaid billed charge reads Outstanding and keeps Record Payment, matching the dashboard Outstanding KPI). A leftover carried-in credit pays a billed charge as a payment would (owner decision on #688): bills $60, carried credit $132 and a $50 billed charge read Credit $22.00, not Outstanding $50.00. The card's **Owed** figure includes the billed charge; the bill breakdown stays the gross bill split. A deferred charge remains a not-yet-due pending figure and never raises owed.

### ChargeNoticeDialog Component (#320)

- Renders nothing when `open` is false.
- When open, shows the member name, a "Bill Charges" title, and a preview of the candidate deferred charges (description, incurred date, amount) with a combined total.
- Defaults the period to **all** deferred charges; a "This month" preset narrows the preview (and the resulting selection) to charges incurred in the current calendar month.
- On confirm ("Bill & Notify"), calls `onConfirm(chargeIds)` with the ids of the selected charges (chronological) and closes; "Bill & Notify" is disabled and an empty state shows when no charges match the period. Calls `onClose` on Cancel and on Escape.

### DashboardView — Bill Charges

- The dashboard wires the settlement board's "Bill charges" action to a `ChargeNoticeDialog` seeded with the household's deferred charges; confirming calls `service.billDeferredCharges({ memberId, chargeIds })`, then issues the outbound Charge Notice via `issueChargeNotice` (share link + member email; the email is non-fatal) and shows a confirmation toast. `issueChargeNotice` returns `emailError` when the member email could not be sent (e.g. the sender's email is unverified), and the toast then says the notice was recorded but the email could not be sent instead of "Charge Notice sent". `issueRefundNotice` returns `emailError` the same way and the dashboard toasts a Refund Notice email failure. `issueChargeNotice` is passed the **post-billing** `owedAdjustments` read from `service.getState()` after the mutation — not the stale pre-mutation prop — so the minted share link reflects the just-billed charges as billed, never as still-pending. The dashboard's KPIs thread `owedAdjustments` into `calculateSettlementMetrics`, so an unpaid billed charge raises the Outstanding KPI and a deferred charge does not.

### UsageChargeDialog Component

- Renders nothing when `open` is false.
- When open, shows the member name and fields for Amount ($), Description, and Incurred date, plus a cue that the charge is deferred / not billed yet.
- Calls `onSubmit` with `{ amount, description, incurredDate }` (amount parsed to a number) on Save Charge.
- Blocks submit and shows a validation error for a non-positive amount or a missing description.
- Calls `onClose` on Cancel and on Escape.

### DashboardView — Add Charge

- The dashboard wires the settlement board's "Add usage charge" action to a `UsageChargeDialog`; submitting records the charge via `service.recordUsageCharge({ memberId, amount, description, incurredDate })` and shows a confirmation toast indicating the charge is pending and not yet billed.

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

- Each bill's action menu shows an "Issue service credit…" item when not read-only and the bill has at least one member; it is hidden when the year is read-only. (A Service Credit is bill-level, so its entry point lives on the bill, the closest precedent to where bills are managed.)
- Clicking it opens a `ServiceCreditDialog` scoped to that bill (its member list filtered to the bill's assigned members). On submit it records the credit via `service.recordServiceCredit({ billId, amount, reason, incurredDate, memberId? })` and shows a confirmation toast. The bill is unchanged (Option B).

### BillsTab View

- The header reads "Bills" with a count line, "N bills · $X a year across M members · <year>": the sum of every bill's annualized amount, and the members on at least one bill (that clause is left out when there are none). With no bills it reads "No bills yet".
- "Add bill" shows when the year is open and is hidden when read-only. It opens the composer (name, amount, Monthly / Annual, optional website); `service.addBill` is called on submit, a refusal shows inline and keeps the input, and focus returns to "Add bill" when the composer closes.
- Each bill is a card with its logo, name, website host, cadence line ("Billed monthly · annualized ≈ …" or "Billed annually · monthly equivalent ≈ …") and amount as entered. Clicking a card's text edits nothing.
- Figures on a card use thousands separators and are otherwise the calculations' own (two decimals; per person is the annualized amount over the member count, divided by 12 for a monthly bill).
- In an open year a pencil opens an inline form for name and amount. Only the fields changed from what the form opened with are sent, in one `service.updateBill` call; nothing is sent when nothing changed. A refusal shows beside the form and keeps what was typed. Save, Cancel and Escape return focus to the pencil. The service alone decides which amounts are accepted.
- The split row shows up to four member avatars and "+N", the member count and the per-person amount (or "No members assigned yet"). "Edit split" opens a checkbox per member; each tick calls `service.toggleBillMember` at once, and "Done" closes the grid. Read-only years have no "Edit split".
- The action menu holds, in order: View history, Issue service credit…, Convert to annual / monthly, Add / Edit website, Open website (http(s) websites only), Upload / Replace logo, Remove logo (uploaded logos only) and, after a separator, Remove bill…. Read-only years keep View history and Open website only. The menu takes focus, moves with the arrow keys and returns focus to its trigger.
- Frequency conversion confirms the current and target frequency and amount, then calls `service.updateBill` with the converted values.
- The website dialog calls `service.updateBill` on save; a refusal keeps it open with the error.
- "Remove bill…" confirms, calls `service.removeBill`, and moves focus to the "Bills" heading.
- **Removing a bill voids its active Service Credits (#765).** When the bill has any, the confirmation also says how many there are and their total, that they will be voided and that what members owe may go up, and lists each one: member, amount and reason (one line, cut when long). A long list scrolls while the buttons stay in view. The list is read from the live state, so it names what confirming voids even if a credit changed while the dialog was open. A bill with no active Service Credit gets the plain "Remove <bill>?". Each voided credit keeps its row on the ledger with `status: 'voided'`; nothing is deleted. Credits on other bills, credits already voided and Usage Charges (True-ups included) are left alone. What a credit already carried into another year stays there.
- With no bills the empty state reads "No bills yet".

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
- Backward lifecycle transitions (Back to Open, Reopen to Settling) are not available on the dashboard; they remain exclusively on the Settings page, in its "Correct a closed year" card.

### Payment History — reversal-after-refund warning (#331, ADR 0003)

The `PaymentHistoryDialog` is opened from the household card's "Payment history" action (`onViewHistory(member.id)`), so it is scoped to the household primary; its `creditAdjustments`, `owedAdjustments`, and the reopened-adjustment set are threaded in from the dashboard.

- An active recorded Refund (`type: 'refund'`, `status !== 'cancelled'`, across the current household) triggers "Reverse Payment — Refund on Record" independently of money validity. The projected warning uses the complete proposed raw payment ledger (the original marked reversed plus its negative reversal), through the same household cent authority as settlement; it never adds a raw reversed amount to an old cent balance. A negative candidate balance leaves the household in credit, zero leaves it settled, and a positive balance becomes Outstanding (or increases an existing Outstanding balance). The warning states that the refund is not automatically clawed back. If source projection is unavailable, retain the refund-presence warning and existing unavailable wording without a projected money claim. Confirmation remains nonblocking, preserving audit, correction and reversal access.
- The warning is **non-blocking**: the "Reverse" action stays available and proceeds on confirm. Reversing is the correct, automatic mechanism — gross paid drops, Net Contribution falls, the household reads Outstanding — and the refund record is left in place (append-only).
- A household with **no** active recorded refund (none, all cancelled, or only carried-forward credits with `type: 'carry_forward'`) shows the unchanged confirmation ("Reverse the $X payment from <date>? This creates a reversal entry in the audit trail.") titled "Reverse Payment" — the existing reverse flow is untouched.
