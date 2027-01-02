---
spec_id: member-management
---

# Member Management

Covers the members tab UI for adding, editing, and removing members and grouping them into households, and the manage view's tab navigation.

## Test Coverage

- `tests/react/views/MembersTab.test.jsx`
- `tests/react/views/MembersTab.households.test.jsx`
- `tests/react/views/MembersTab.removeMember.test.jsx`
- `tests/e2e/members-households.spec.js`
- `tests/react/views/ManageView.test.jsx`
- `tests/react/lib/household.test.js`

## Acceptance Criteria

### MembersTab View

- The header reads "Members" with a count line ("9 members in 5 households · 2026", or "No members yet"). An individual counts as a household of one.
- Every member appears exactly once, in one card per household or per individual. Members are equal rows in member-list order; the household contact carries a neutral "Contact" tag. An individual's card reads "Individual · settles alone".
- No UI copy ranks one member over another: no parent, child, primary, linked-member or family-member wording in text, labels, toasts or errors (#552). The same holds for the Full invoice text, which names the "Household contact" and "Other members". Code identifiers and stored fields keep their names.
- A household card has an "Edit household" button; an individual's card has "Add to a household".
- Each row shows the member's email and phone, or "Email not provided" / "Phone not provided".
- Each row has a pencil button named "Edit details for [name]". It opens name, email and phone inline, saves only the changed fields through `service.updateMember`, and shows a service error on the field. Clicking the text does not start an edit. Enter saves, Escape cancels, and focus returns to the pencil.
- Each row has a menu named "Actions for [name]" with "Edit details", "Move to another household…" ("Add to a household…" for an individual) and "Remove member…" last. It works from the keyboard.
- "Add member" opens a composer with Name (required), Email and Phone. Errors, including a duplicate name, appear inside it and the entries stay.
- Edit household edits the name, the members and the household contact in one `service.saveHousehold` call. The contact cannot be removed until another contact is chosen. Individuals are available to add; members of other households are not listed. Saving with only the contact left ends the household, and the dialog says so first.
- An individual added to an existing household cannot be made its contact in the same save.
- Moving a member is two saves: leave the old household, then join the new one as it is at that moment. If the second fails, the dialog says the member is now an individual and how to finish; trying again repeats only the join. The join is not attempted if the billing year changed in between.
- A household contact cannot be moved or removed until another contact is chosen. The menu says so, and choosing either action leads to Edit household.
- While a save is pending the dialog cannot be submitted again or dismissed. If it fails, the dialog stays open with its entries and the service's message. If share links were not rebuilt, the toast adds "Share links will refresh within the hour."
- Removing a member asks first in a dialog and calls `service.removeMember` on confirm, or says why the member stays. See [Removing a member](#removing-a-member-764).
- Shows the empty state ("No members yet") when no members exist and a loading state ("Loading...") while data loads.
- Closed and archived years show the households with no edit controls.

### Removing a member (#764)

- A member with money on record for the year cannot be removed. `findRemovalBlock` (`src/lib/member-removal.js`) decides; `service.removeMember` refuses by it and the dialog shows it. The household contact rule comes first: a contact is sent to choose another contact, and is told when money on record would still keep them.
- These rows block, whatever their amount: a payment that is not reversed; a Usage Charge that is deferred, billed or carried forward; an active Service Credit; a balance carried in, including lines or credit details that name the member on a household balance stored on the contact; a recorded Refund; a credit carried to the next year; and any row whose kind or status the app does not know, even one marked voided or cancelled.
- These rows do not block: a payment and its matching reversal, a voided charge, credit or carried balance, and a cancelled refund. A reversed payment without a matching reversal (by the money authority's rules) blocks.
- A refused member's dialog is titled "[Name] can’t be removed", has only a Close button, and lists each kind on record with its count and total. When payments are all that blocks, it says how to reverse them on the Dashboard; for a household member who is not the contact that starts with taking them out of the household, because Payment history opens for an individual or a contact only. For any other row the app has no way to undo it on its own, so the dialog says the member stays in the year.
- The confirmation for a member with nothing on record says they leave every bill and their household, and whether the other member becomes an individual. It lists each bill that changes: how many people will split it instead of how many now, that the others' shares go up, and which bills will be left with nobody. A member on no bills gets "so nobody’s share changes".
- Removal changes no ledger row. Reversed payments and voided rows stay in the year document as history; every total, invoice and share page reads rows by current member, so none of them shows these.
- The dialog reads the live state: a payment that arrives while it is open replaces the confirmation with the refusal. Any other refusal by the service shows in the dialog, which stays open.

### Household contact and household name (#528, ADR 0011)

- The **Household contact** is the UI name of the stored primary member (the record that carries `linkedMembers`). It is a label, not a rank.
- `service.saveHousehold({ contactId, memberIds, householdName })` forms, edits, renames or dissolves a household and chooses its contact. The contact becomes the stored primary and the other members its `linkedMembers`. Members may come from the edited household or be individuals; taking a member from another household is refused; members left out become individuals; a household of only the contact is dissolved.
- `service.changeHouseholdContact(memberId)` makes a household member the contact without changing membership or the name.
- A contact change moves no ledger row. Payments, reversals, Credits and Refunds, carried opening balances, Service Credits and Usage Charges stay on the member they were recorded for. Every household figure (owed, paid, balance, credit, settlement metrics, carry) is identical before and after.
- The optional household name is stored as `familyMembers[].householdName` on the contact's record, at most 60 characters after trimming whitespace. It moves to the new contact on a contact change and is dropped when the household is dissolved. Without a stored name, the household shows its members' shared surname, or the contact's surname. It survives save/load (member records are saved whole) and Start New Year (`buildNewYearData` clones it onto contacts).
- Refunds are issued to the household contact.
- Share links stay with the member they were minted for. After a contact change, the active links of the previous and the new contact have their cached `publicShares` documents rebuilt to match a fresh `buildPublicMoneyPayload`. Other members' links are untouched, and Refund Notices keep their `memberId`. A failed rebuild leaves the saved change in place; the next visit projects from the year, whatever the cache holds.
- Creating a share link takes turns with household operations in the same tab (#643): a contact change waits for a link already being created and then rebuilds it, and a link requested during a contact change is built from the household that change left behind. A failure on either side does not block the next in line. See [Sharing](sharing.md).
- A contact change appends a `HOUSEHOLD_CONTACT_CHANGED` billing event.
- If the billing-year write fails, the household change is rolled back (only its own fields and event), no share document is rebuilt, and the call rejects with "The household change could not be saved: …".
- Household operations run one at a time, bound to the year they were requested in. While one is pending, link-graph edits (`updateMember` with `linkedMembers`, `removeMember`) mutations that read the household to assign a ledger row (`issueRefund`, a distributed `recordPayment`, `billDeferredCharges`) and year-level operations that snapshot the year (`createYear`, `setYearStatus`) are refused with "A household change is still being saved. Try again in a moment." Conversely, while Start New Year or a status change is running, household changes and link-graph edits are refused with "The billing year is being updated. Try the household change again in a moment."

### ManageView Tab Navigation

- Renders all four tab links: Members, Bills, Invoicing, and Review Requests.
- Renders the correct tab content based on the route (MembersTab at /members, BillsTab at /bills, InvoicingTab at /invoicing, ReviewsTab at /reviews).
- Marks the current tab as active with `aria-current="page"`.
