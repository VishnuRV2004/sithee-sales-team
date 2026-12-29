# Inventory workspace validation

Base: `d5706c621a82b19315f694f0a65c1d8f8bff374f` (main including the combined invoice/e-way print change).

## Included changes

- Full-width Inventory content with a 20px desktop gutter and 14px mobile gutter, one visible app-bar title, no duplicate heading/subtitle, and no desktop menu icon. Mobile navigation remains available.
- Shared Current stock column headers: Product, Status, In stock and Selling price (before GST). Status badges occupy their own aligned column.
- Click a product name to view a responsive 960px details dialog, including identifiers, description, units, GST/HSN, selling price, stock quantity, cost, value and low-stock level. Edit product, low-stock warning and Stock history remain accessible there.
- Grouped Add/Edit product form using the current Deep Leaf UI: product details, pricing/tax, and optional opening stock during creation. Removed explanatory copy from Add product; the live stock value appears only for positive opening quantities.
- Optional item code and barcode on creation/editing, visible in product details and searchable in Current stock. Leading zeros persist; item codes are unique ignoring letter case, while barcodes use exact matching. Existing clients can omit both fields when editing without clearing saved identifiers.
- Product, optional opening movement, warning level and audit records save in one transaction. Blank or zero opening quantity leaves the product untracked. Invalid inputs or stock-write failures do not create partial products.
- Simple stock form labels, optional reason, action descriptions for blank reasons, and removal of number-spinner arrows throughout Inventory dialogs and pages.
- Stock history uses Product, Date, Change and Stock balance columns. Removed technical references, correction labels, row detail disclosures, actor and per-entry cost from the displayed list. Stored movements and export/audit data remain available.
- Additive, repeatable database migration for nullable item-code/barcode columns and their unique indexes. Existing products, invoices and inventory balances are preserved.
- Inventory browser-module syntax is included in CI.

## Automated verification

All required suites passed locally on the complete change set based on current main:

| Command | Passed |
| --- | ---: |
| `npm run test:operations` | 19 |
| `npm run test:accounts` | 10 |
| `npm run test:purchases` | 3 |
| `npm run test:sessions` | 2 |
| `npm run test:billing` | 21 |
| `npm run test:regeneration` | 40 |
| `npm run test:api:isolated` | 60 |
| Total | 155 |

Browser-module syntax checks and `git diff --check` also passed. Added operations coverage verifies migration preservation/repeated startup, optional opening stock and valuation, invalid input, uniqueness, edit/clear behavior, older edit payloads, identifier persistence after restart, blank/short stock reasons and transaction rollback.

## Browser verification

The isolated Inventory preview on port 3006 was checked at desktop and 390px mobile widths. Checks covered single-title layout, aligned status badges, table headers, product-detail/edit dialogs, creation and edit persistence, identifier search, optional fields, live valuation, hidden numeric arrows and blank-reason stock updates. Horizontal scrolling stays inside tables on narrow screens. Stock history and its search were checked after the final cleanup.

Sample records and browser verification data remain in the ignored preview database. No runtime database, upload, log, credentials or unrelated Accounts/Purchases/Billing preview edit is included in this change set.
