# Accounts workspace

The simplified Accounts design uses the existing application sidebar and authenticated SQLite APIs. Posted sales and received purchases remain authoritative. Receipts and payments allocate only to the exact customer or supplier, including allocations across several bills for the same party.

Cash, UPI, Card, Bank transfer, Cheque and Split support optional transaction references. Pending cheques reserve the available amount until clearance. Full settlement records the actual closing date. Reversals retain the original record and reason and restore the bill balance. Save & print saves the payment before opening receipt printing.

Expenses are recorded separately with category, amount, date, method and optional reference/payee/note. They support voucher printing and audited cancellation and do not change bill credit balances. Bill numbers open read-only product details; statements, filters, CSV export and the existing role-aware sidebar remain available.

## Data and permissions

The schema additions preserve the existing sales, purchases and payment tables. New writes use database transactions and idempotent request IDs. Supplied transaction references are checked across Accounts and the original billing/Purchase records to prevent recording the same payment twice. Account payments update supplier balances and operational payment reports and participate in bill-history edit/delete locks. Main-records users can write; owner access remains read-only. Existing billing and Purchase payments retain their source correction workflows rather than offering an unsupported Accounts reversal.

The isolated preview is http://localhost:3005/#/accounts. A consistent SQLite backup was created before the schema additions. The separate app on port 3004 and pinned reference checkout were preserved.

## Validation

Run the repository CI commands, including `npm run test:accounts`. The Accounts checks cover optional references, request retries, cross-party and excess allocations, pending cheque reservations, clearance/closing dates, reversal, shared supplier balances, split and multi-bill payments, due dates, credit notes, expense isolation/cancellation and bill edit locks. Operations tests cover read-only financial permissions.

Browser verification covered the actual sidebar, bill products, an optional-reference Card receipt, payment history, reversal restoring the balance, a UPI expense without a reference, mobile sidebar navigation at 390px, and absence of horizontal overflow and console errors. Browser checks used isolated preview data, and the receipt check was reversed with its audit reason retained.
