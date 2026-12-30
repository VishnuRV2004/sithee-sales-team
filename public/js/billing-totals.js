// Live preview of the existing invoice calculation. The server confirms saved totals.
const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export function billingTotals(items, { supplierState = '33', buyerState = supplierState, existingDiscount = 0 } = {}) {
  const inclusive = items.map(item => item.inclusiveRate == null ? null : round2(item.qty * item.inclusiveRate));
  const gross = items.map((item, index) => round2(inclusive[index] === null
    ? Math.max(0, Number(item.qty) || 0) * Math.max(0, Number(item.rate) || 0)
    : inclusive[index] / (1 + (Number(item.gstRate) || 0) / 100)));
  const subtotal = round2(gross.reduce((sum, value) => sum + value, 0));
  const discount = Math.min(subtotal, round2(Math.max(0, Number(existingDiscount) || 0)));
  const allocated = gross.map(value => subtotal ? round2(discount * value / subtotal) : 0);
  const remainder = round2(discount - allocated.reduce((sum, value) => sum + value, 0));
  if (remainder && gross.length) allocated[gross.indexOf(Math.max(...gross))] = round2(allocated[gross.indexOf(Math.max(...gross))] + remainder);
  const intraState = String(supplierState) === String(buyerState);
  let taxable = 0, cgst = 0, sgst = 0, igst = 0;
  const lines = items.map((item, index) => {
    const base = round2(gross[index] - allocated[index]);
    const tax = inclusive[index] === null || allocated[index]
      ? round2(base * (Number(item.gstRate) || 0) / 100)
      : round2(inclusive[index] - base);
    const central = intraState ? round2(tax / 2) : 0;
    const state = intraState ? round2(tax - central) : 0;
    taxable = round2(taxable + base);
    cgst = round2(cgst + central); sgst = round2(sgst + state); igst = round2(igst + (intraState ? 0 : tax));
    return { taxable: base, tax, total: round2(base + tax) };
  });
  const tax = round2(cgst + sgst + igst);
  const raw = round2(taxable + tax);
  const total = Math.round(raw);
  return { subtotal, discount, taxable, cgst, sgst, igst, tax, total, roundOff: round2(total - raw), lines };
}
