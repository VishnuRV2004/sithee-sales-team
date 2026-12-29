# Purchase redesign validation

Reference: `C:/Users/sureg/Downloads/Sithee_Purchases_Redesigned (2).html`.

Base: `VishnuRV2004/sithee-sales-team`, main commit `1d6f3f5988749693f7253137f4905618e3156336`.
Implementation branch: `feat/purchases-reference-redesign`.
Checkout: `C:/Projects/sithee-sales-purchases-redesign`.
Preview: http://localhost:3005/#/purchases

The supplied HTML's header, full-width green workspace, navigation tabs, metrics, priority links, panels, record lists and dialogs are connected to the existing authenticated application APIs. Profile text uses the current workspace label, `Main records`, without `Login 1`.

The reference's browser-only sample reset is replaced by Refresh data. Data persists in SQLite. The preview uses an isolated database at `data/purchase-preview/preview.db`; the existing application on port 3004 and its data were not changed.

## Automated checks

- `npm run test:api:isolated`: 60 passed.
- `npm run test:regeneration`: 40 passed.
- `npm run test:billing`: 16 passed.
- `node --test tests/purchase-redesign-test.mjs tests/operations-test.mjs tests/workspace-session-test.mjs`: 19 passed.
- Browser module syntax checks and `git diff --check` passed.

## Browser checks

- Add purchase; supplier and product selection; quantity/unit-price changes; tax and authoritative round-off preview; add/remove item; additional notes; save and redirect to the new purchase.
- Edit saved purchase, update the bill reference and quantity, save, and verify persistence.
- Receive goods and verify payable balances and dashboard totals; missing bill number prevents submission.
- Record a partial UPI payment with a reference; verify balance and payment history.
- Record supplier credit; verify the net supplier balance and credit history.
- Create and cancel a separate preview draft; verify the cancelled state and absence of receipt/payment actions.
- Dialog Back returns to the selected purchase. Escape/Close, browser Back/Forward, and account links to the currently selected purchase work.
- Add supplier, show the server GSTIN validation error, correct it, save, search, edit contact details, and expand Supplier details.
- All eleven purchase statuses and all five activity periods display the expected result counts and URL parameters.
- All five dashboard priority links redirect to all-date filtered purchase lists, including older overdue bills outside the selected activity period.
- Account preview and Open full account redirect; report preview and Open reports redirect; Refresh data.
- Both report CSV and received-only CSV downloaded and their content was inspected.
- Desktop and 390px phone layouts, menu navigation, scrollable dialogs with visible actions, and no horizontal page overflow. Fixed the inherited narrow-screen KPI span rule.
- No browser console warnings or errors in the final preview.
- Print invokes the browser's native print flow; the Chrome button returned without a script error. No physical print job was submitted. The browser automation surface does not expose the native print dialog, so its output was not visually verified.

## Follow-up form refinements

- Toolbar order is Period, Purchase report, Add purchase.
- Add/edit purchase fills the viewport with compact product rows, visible totals and save controls. Additional products use Previous/Next pages while retaining entered values; every item is validated before saving.
- Quantity, unit-price, payment and supplier-credit amounts have no native spinner arrows. Numeric bounds and decimal validation remain enabled.
- Payment methods are visible radio choices: Bank transfer, UPI, Cash and Cheque. Reference is optional; a stable generated reference is used for a blank entry and retained for retries in the same dialog.
- Browser verification included each payment-method selection and a successful blank-reference Cash payment in the isolated preview.
- `npm run test:purchases` runs the dashboard and modal lifecycle regression tests and is included in the GitHub Actions workflow.
- The PR is prepared in a separate checkout at `C:/Projects/sithee-sales-purchases-pr` on `feat/purchases-ui-review`, excluding concurrent Accounts work.

## Restart the isolated preview

In PowerShell from this checkout:

```powershell
$env:PORT = '3005'
$env:HOST = '127.0.0.1'
$env:SITHEE_DB = Join-Path $PWD 'data/purchase-preview/preview.db'
node server.js
```

Use the existing Main records demo sign-in for the preview.
