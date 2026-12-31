# Recent bills and product stock tracking

The Sales Register previously put old awaiting-review bills ahead of completed sales. It now orders by posting time (or creation time for drafts), with the invoice date preserved. An older invoice completed today displays its posting date as a second line.

Customer bill lists now show recently posted invoices first. Open bills still excludes fully paid invoices; All bills includes them. Accounts checks for updates every 15 seconds and on focus while idle. It retains filters, avoids replacing an open account dialog or an in-progress form, and ignores stale responses. No draft or payment-review checks are bypassed.

Add/Edit product now has Track stock. New and previously untracked products can start with a current physical quantity, unit cost and optional warning level, including an explicit zero quantity. Product changes and starting stock commit atomically. Once started, stock history and counts survive future edits; Stock levels remains the place to adjust tracked quantities. Earlier sales are not replayed against the new physical count. Existing APIs that create a product with positive opening stock remain compatible.

Focused Accounts tests also exposed an existing supplier-payment ReferenceError from an undefined variable. Supplier payments now retain their validated single allocation amount, with existing available-balance checks preserved.

## Validation

All 77 focused checks passed: Operations/stock tracking 28, Accounts 10, UI/recent ordering 7, Billing/print 24, Purchases 3, Sessions 2, Preview/version checks 3. JavaScript syntax and diff checks passed. These were isolated tests; live financial records and stock quantities were not populated or changed.

Browser-verified listing results using existing records: SN2627-0049 appears first in Sales Register, followed by draft TXN-1098 and recently posted SN2627-0048. Accounts Open bills shows SN2627-0048 first; All bills shows SN2627-0049 as closed. TXN-1098 remains a draft with payment review required.
