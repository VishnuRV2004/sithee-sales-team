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

## Payment-to-print workflow

The item table now shows product, quantity, rate, fixed GST and total. HSN and units remain in the underlying bill and invoice. Payment confirmation opens a native print-preview dialog with only the applicable document actions, sales completion and Print / Save PDF. Generated documents and completed sales refresh the invoice while keeping the preview open. Billing messages use neutral sales wording.

Browser checks covered registered-buyer IRN and e-way generation followed by sales completion, a small unregistered full-credit bill with neither document action, and an interstate unregistered card bill with only e-way generation. Enter still focuses product search. All 11 operations tests, 2 billing preview tests, 37 workflow tests and 60 isolated API assertions passed.

The billing page no longer shows Undo/Redo controls or native spinner arrows in quantity/rate inputs. Existing edit-version records remain intact. The e-invoice result dialog now displays the saved active invoice's QR beside its IRN and acknowledgement details, using the same authenticated QR endpoint as the printable invoice. Browser verification confirmed a loaded 224px QR, no Undo/Redo buttons and text-field styling for the numeric inputs; the two billing preview tests and JavaScript syntax check passed.

## E-way bill printing

Invoice printing includes e-way references and status regardless of whether an IRN exists. The optional e-way copy has its own preview and print route, uses recorded generation details, and includes an authenticated ERP details QR. QR content identifies itself as ERP data and stays separate from the signed e-invoice code. Updated transport, validity and cancellation status are reflected; sandbox copies are explicitly marked. Printing starts only when the user selects a print action.

Browser verification covered the combined B2B invoice, switching to and from the e-way preview, the result-popup Print E-way Bill action, an unregistered interstate bill with e-way but no IRN, and the standalone print page. The sample transport sheet was 803px tall at an 820px sheet width and its QR loaded. Validation passed: 5 billing/QR tests, 11 operations tests, 37 workflow tests and 60 isolated API assertions, plus frontend syntax and whitespace checks.

## Main-workspace history editing

History now starts on All bills in the main workspace, while preparation keeps its Drafts default. Edit and View tooltips explain reopening and document/workspace restrictions. Both workspaces use the same editor and reopening API; issued documents, account settlements and workspace ownership retain their existing locks.

A browser round trip reopened a completed main-workspace bill, changed customer, products, quantities, rates, discount and payment, and completed it again under the same number. History showed one updated record. The isolated API regression test also verifies posted-count reconciliation, saved versions, payment re-confirmation and the IRN editing lock. All 39 workflow tests passed, including 8 main-billing/history tests. Test records were confined to the separate sandbox database.

## Shared automatic sales on invoice printing

Both workspaces now open History on All bills and share the same compact product, fixed-GST, payment, QR and e-way print features. Preparation keeps its B2C customer scope and AI actions; main billing keeps both customer types and one-click IRN generation. Billing and History no longer show manual approval/add-to-sales buttons.

Confirmed invoice printing uses the existing idempotent sales endpoint, reloads the final issued invoice, then opens the browser print dialog. A missing or expired required document prevents final printing. Unconfirmed drafts, deleted records and another workspace's drafts do not auto-post, and reprints do not create another sale. The e-way-only transport print remains separate. The UI states that the sale is saved before the browser dialog, since physical printing and cancellation cannot be distinguished.

Browser checks generated a registered buyer's IRN with one click and saved its sale once through printing. A preparation bill with UPI paid now and a credit remainder also appeared once in the shared sales register. Validation passed: 10 billing/QR/print-completion tests, 39 workflow tests, 11 operations tests and 60 isolated API assertions. All browser test transactions remained in the separate sandbox database.

## Fresh billing after printing

The final invoice remains visible until the browser emits `afterprint`, then both billing workspaces clear the completed editor and return to `#/new-bill`. Closing a completed bill's preview also clears the editor. Saved records remain available in History. Unconfirmed draft printing keeps the draft in place.

Every **Print E-way Bill** action starts printing directly after the QR loads; there is no second print button. An unfinished sale returns to its invoice preview after e-way printing. An already posted sale returns to a fresh bill. This optional transport print does not post a pending sale. Decode or print invocation failures preserve the bill, and disconnected views cannot clear a replacement editor.

The shared print helper waits for image decoding and the browser's [afterprint event](https://developer.mozilla.org/en-US/docs/Web/API/Window/afterprint_event). This event cannot prove that a physical page was printed. Browser checks verified completed-preview clearing and the direct e-way action without a second button in the isolated sandbox. Native printing blocks browser automation, so physical printer output was not verified. All 16 billing tests passed, including six print lifecycle and return-route tests.

## Regeneration eligibility at one lakh

Login 2 regeneration now becomes eligible at an invoice total of ₹1,00,000 or more including GST. The billing button, saved bill eligibility flag, preview and acceptance validation use the inclusive boundary. Customer restrictions, document locks, original snapshots and required revision reasons are retained. This application setting does not change e-way thresholds or tax rules.

All 39 workflow tests passed, including rejection at ₹99,999 and preview/acceptance at exactly ₹1,00,000. Browser checks on port 3004 confirmed the button is disabled at ₹99,999 and enabled at ₹1,00,000 and ₹1,12,000. Browser samples were unsaved; existing customer bills were preserved.
