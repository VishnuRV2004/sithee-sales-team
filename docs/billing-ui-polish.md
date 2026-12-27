# Billing desk polish

Applies to the separate working project on port 3004. The reference ZIP project and the GitHub checkout on port 3000 remain separate.

## Direction

- Product: Sithee's single-page billing desk for sales staff.
- Character: precise, calm, warm.
- World: paper invoices and ledger columns, using the supplied HTML model's sage-green palette and white panels.
- Moments: the invoice total and the final submit action.
- Signature: a small `/` keycap on product search.

This is a light polish of the existing design, preserving sections, order, controls, roles, calculations, payment methods and approval workflow.

## Audit and passes

1. Spacing: replaced uneven control and section measurements with a compact 4px rhythm. Bordered product fields remain; the dynamic Total column still returns unused width to the product field.
2. Color: quiet sage surfaces, white panels, three text roles and one dark-green accent. Muted labels are darker; locked fields remain readable.
3. Icons: retained the existing SVG family and normalized button icon sizing. Removed the decorative sparkle beside AI regenerate.
4. Copy: retained workflow labels. Shortened the search placeholder and made Sandbox sentence case.
5. Type: consistent local system sans-serif interface, tabular figures and monospaced summary amounts. Summary and payment totals now show two decimal places, with no calculation changes.
6. Layout: retained the collapsed sidebar, viewport workspace, customer bar, product list, search footer and summary. The supplied model's separate rounded customer, item and summary panels replace the joined panel. The invoice total has a sage banner.
7. Details: real heading hierarchy, a visible search keycap, consistent control radii, distinct disabled and selected states, and keyboard focus outlines.
8. Visuals: the live invoice amount is the visual emphasis; no decorative imagery or new content is needed in the billing flow.
9. Motion: short color and border transitions without movement on button press; reduced-motion preference disables local transitions and animations.

## Validation

- All 17 existing regression checks passed.
- Verified `/` focuses search, Enter selects a product, and Enter from quantity returns to search.
- Verified Clear cart empties products, resets the total and restores search focus.
- Verified GST-registered customers remain excluded from AI regeneration.
- Verified payment selection styling, the credit entry fields and partial-credit balance, without saving the test bill or payment.
- Checked 1440px and 1280px desktop widths, 375px portrait and 812px landscape. Desktop page and table fit without overflow; narrow layouts preserve the editable table's own scroll area.
- Verified the fitted Total column and 4px remove-button gap, with larger amounts and existing saved records.

## Sources and credit

Visual reference: the user-provided `Sithee_Billing_Redesigned (1).html`. Its colors, panel styling and total banner were adapted to the existing application. The supplied file remains unchanged. Its standalone JavaScript, browser storage, draft completion and demo data are not used by the application.

Payment is a broad theme-green button fixed at the bottom of the bill summary. Print, AI regenerate, Generate e-way, Save draft and Approve bill / Complete sale occupy the bottom action row. History / drafts opens a sage-accented dialog with Drafts, All bills and Deleted tabs, a search bar, collapsible filters and a readable bill table. Search stays below the product list with `/` and Enter shortcuts; payment and transport entry use centered native dialogs. Undo/Redo sit beside Clear cart. The Total/remove-button spacing and bordered row controls remain unchanged.

The focused action-hierarchy dataset search did not return a relevant verified match. Button hierarchy follows the supplied reference's distinction between primary and secondary actions and the skill's general single-primary-action guidance.

Polish guided by [Unslop](https://heydamir.design/unslop), created by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), licensed under CC BY 4.0, and the installed UI/UX Pro Max skill.

UI/UX Pro Max searches used its local `ux` guidance for visible keyboard focus and its `html-tailwind` guidance for form focus. The latter was applied as native HTML/CSS guidance; no framework or dependencies were added.


History additions preserve the existing green/neutral palette, readable numeric alignment and visible keyboard focus. Before/after versions use labeled product tables. The summary footer stays visible while unusually long payment/document details can scroll independently.

## Current validation

- 26 isolated regression checks passed: restart persistence, full field/payment edits, undo/redo, retained branches, reopen/reapproval, deletion/restore and document locks.
- 60 full API checks passed against a fresh disposable database and isolated upload directory.
- Browser verified draft saving/location, history search and filters, saved edits, undo/redo, deletion with a reason, the Deleted tab and restoration.
- Browser verified local regeneration preview/application and sandbox e-way generation followed by sales completion in Login 2.
- At 1280×720 the summary Payment button is fully visible and theme green. History was checked at desktop and narrow preview widths; its table scrolls horizontally on narrow displays.
- Working localhost server: 127.0.0.1:3004. Test servers on 54786 and 54787 were stopped. No test bills were added to the working database.



## GitHub integration review

The PR integrates the localhost billing desk into the latest main without removing its Inventory, Purchases, Accounts, reports or Login 1 billing page.

- Catalog product IDs survive edits and regeneration so stock remains linked after descriptions change.
- Reopen/delete/restore use transactional stock reversal movements and preserve the ledger. Insufficient stock leaves restoration unapplied.
- Confirmed paid-now allocations appear in Accounts and cash activity exactly once; subsequent receipts settle only the remaining balance.
- Bills with later account receipts require the recorded adjustment workflow, preserving existing settlements.
- Shared confirmation dialogs treat Escape and the close button as cancellation, allowing History editing to continue.
- Local PR validation: operations 11 tests; Login 1 billing preview 2 tests; billing/history/regeneration 29 tests; full isolated API 60 assertions.


## Login 1 billing preview

The shared billing desk is role-aware. Login 1 shows all customers and replaces the AI action with an e-invoice action; Login 2 keeps its own customer restrictions and regeneration controls. Main-record History hides regeneration comparisons and filters and uses the existing role-aware activity presentation.

Validation: 37 billing/history/regeneration/locality tests, 11 operations tests, 2 preview tests and 60 isolated API assertions passed. Browser checks verified B2B/B2C switching, IRN disabling for an unregistered buyer, zero AI controls in Login 1, both sandbox document dialogs, direct posting and the main History filter layout. At 1280×720 both columns and the payment/footer controls fit the viewport.

The Login 1 API regression test uses a temporary SQLite database and runs as part of `npm run test:regeneration`. Browser verification used a separate sandbox database, preserving existing sales records. Local databases, attachments and credentials are excluded from the PR.
