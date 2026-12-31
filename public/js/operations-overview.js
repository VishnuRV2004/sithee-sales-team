export const activityPeriods = [
  ['today', 'Today'], ['week', 'This week'], ['month', 'This month'],
  ['year', 'This year'], ['all', 'All dates']
];

export function latestDocumentFirst(a, b) {
  const stamp = row => String(row.postedAt || row.createdAt || row.date || '');
  return stamp(b).localeCompare(stamp(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true });
}

export const purchaseFilters = [
  ['', 'All purchases'], ['draft', 'Waiting for goods'], ['missing-bill', 'Missing bill number'],
  ['ready', 'Ready to receive'], ['waiting-week', 'Waiting 7+ days'], ['received', 'Goods received'], ['unpaid', 'Unpaid bills'],
  ['overdue', 'Overdue bills'], ['due-soon', 'Due in 7 days'], ['cancelled', 'Cancelled']
];

const dayMs = 86_400_000;
const addDays = (date, days) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
const sum = (rows, field) => rows.reduce((total, row) => total + Math.round(row[field] * 100), 0) / 100;
const isUnpaid = purchase => purchase.status === 'received' && purchase.outstanding > 0;
const hasBill = purchase => Boolean(purchase.invoice_no?.trim());

export const elapsedDays = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / dayMs);
export const dueInWeek = (due, today) => Boolean(due) && due >= today && due <= addDays(today, 7);

export function accountOverview(data, today) {
  const open = data.documents.filter(bill => bill.outstanding > 0);
  const groups = [
    ['late', 'Overdue', open.filter(bill => bill.dueDate && bill.dueDate < today)],
    ['soon', 'Due in 7 days', open.filter(bill => dueInWeek(bill.dueDate, today))],
    ['undated', 'No due date', open.filter(bill => !bill.dueDate)]
  ].map(([key, label, bills]) => ({ key, label, count: bills.length, amount: sum(bills, 'outstanding') }));
  const largest = data.parties.filter(party => party.balance > 0)
    .slice().sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name)).slice(0, 5);
  const payments = data.documents.flatMap(bill => (bill.receipts || bill.payments || []).map(payment => ({
    bill, date: payment.receipt_date || payment.payment_date, amount: payment.amount,
    reference: payment.reference || 'No reference', id: String(payment.id)
  }))).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, undefined, { numeric: true })).slice(0, 5);
  return { groups, largest, payments, openCount: open.length,
    settledCount: data.documents.filter(bill => bill.outstanding === 0).length,
    activeAccounts: data.parties.filter(party => party.balance > 0).length };
}

export function previousActivityRange(from, to) {
  if (!from || !to) return null;
  const gap = elapsedDays(from, to);
  if (!Number.isFinite(gap) || gap < 0) return null;
  return { from: addDays(from, -gap - 1), to: addDays(from, -1) };
}

export function purchaseMatches(purchase, filter, today) {
  switch (filter) {
    case 'missing-bill': return purchase.status === 'draft' && !hasBill(purchase);
    case 'ready': return purchase.status === 'draft' && hasBill(purchase);
    case 'waiting-week': return purchase.status === 'draft' && elapsedDays(purchase.purchase_date, today) >= 7;
    case 'unpaid': return isUnpaid(purchase);
    case 'overdue': return isUnpaid(purchase) && Boolean(purchase.due_date) && purchase.due_date < today;
    case 'due-soon': return isUnpaid(purchase) && dueInWeek(purchase.due_date, today);
    default: return !filter || purchase.status === filter;
  }
}

export function activityPeriod(today, selectedPeriod) {
  const period = activityPeriods.some(([key]) => key === selectedPeriod) ? selectedPeriod : 'month';
  const weekDay = new Date(today).getUTCDay() || 7;
  const from = { today, week: addDays(today, 1 - weekDay), month: today.slice(0, 7) + '-01', year: today.slice(0, 4) + '-01-01' }[period] || '';
  return { period, from, to: today };
}

export function purchaseOverview(purchases, today, selectedPeriod) {
  const { period, from, to } = activityPeriod(today, selectedPeriod);
  const withinPeriod = date => date && date >= from && date <= to;

  const received = purchases.filter(purchase => purchase.status === 'received');
  const periodBills = received.filter(purchase => withinPeriod(purchase.purchase_date));
  const periodPayments = received.flatMap(purchase => purchase.payments).filter(payment => withinPeriod(payment.payment_date));
  const incoming = purchases.filter(purchase => purchase.status === 'draft')
    .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date) || a.id.localeCompare(b.id));
  const unpaid = received.filter(isUnpaid).sort((a, b) =>
    (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.purchase_date.localeCompare(b.purchase_date));
  const late = unpaid.filter(purchase => purchaseMatches(purchase, 'overdue', today));
  const dueSoon = unpaid.filter(purchase => purchaseMatches(purchase, 'due-soon', today));
  const missingBillCount = incoming.filter(purchase => !hasBill(purchase)).length;

  const ageGroups = [
    ['Due today or later', []], ['1–30 days overdue', []], ['31–60 days overdue', []],
    ['61+ days overdue', []], ['No due date', []]
  ];
  const bySupplier = new Map();
  for (const purchase of unpaid) {
    const age = (Date.parse(today) - Date.parse(purchase.due_date)) / dayMs;
    const bucket = !purchase.due_date ? 4 : age <= 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : 3;
    ageGroups[bucket][1].push(purchase);
    if (!bySupplier.has(purchase.supplier_id)) bySupplier.set(purchase.supplier_id, []);
    bySupplier.get(purchase.supplier_id).push(purchase);
  }
  const supplierBalances = Array.from(bySupplier, ([id, bills]) => ({
    id, name: bills[0].supplier_name, amount: sum(bills, 'outstanding'), count: bills.length
  })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));

  return {
    period, from, to: today, incoming, unpaid, late, dueSoon, missingBillCount, supplierBalances,
    waitingWeek: incoming.filter(purchase => purchaseMatches(purchase, 'waiting-week', today)).length,
    purchaseTotal: sum(periodBills, 'total'), purchaseCount: periodBills.length,
    paymentTotal: sum(periodPayments, 'amount'), paymentCount: periodPayments.length,
    outstanding: sum(unpaid, 'outstanding'), overdueAmount: sum(late, 'outstanding'),
    aging: ageGroups.map(([name, bills]) => ({ name, count: bills.length, amount: sum(bills, 'outstanding') }))
  };
}
