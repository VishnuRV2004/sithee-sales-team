const round = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

// Match the server's line rounding and proportional invoice discount allocation.
export function calculateBill(items, discount, supplierState, placeOfSupply) {
  const inclusive = items.map(item => item.inclusiveRate == null ? null : round(item.qty * item.inclusiveRate));
  const gross = items.map((item, index) => round(inclusive[index] === null
    ? (Number(item.qty) || 0) * (Number(item.rate) || 0)
    : inclusive[index] / (1 + (Number(item.gstRate) || 0) / 100)));
  const subtotal = round(gross.reduce((sum, value) => sum + value, 0));
  const appliedDiscount = Math.min(subtotal, round(Math.max(0, Number(discount) || 0)));
  const allocated = gross.map(value => subtotal > 0 ? round(appliedDiscount * value / subtotal) : 0);
  const residue = round(appliedDiscount - allocated.reduce((sum, value) => sum + value, 0));
  if (residue && gross.length) {
    const largest = gross.indexOf(Math.max(...gross));
    allocated[largest] = round(allocated[largest] + residue);
  }
  const intra = String(supplierState) === String(placeOfSupply);
  const lines = items.map((item, index) => {
    const taxable = round(gross[index] - allocated[index]);
    const tax = inclusive[index] === null || allocated[index]
      ? round(taxable * (Number(item.gstRate) || 0) / 100)
      : round(inclusive[index] - taxable);
    const cgst = intra ? round(tax / 2) : 0;
    const sgst = intra ? round(tax - cgst) : 0;
    const igst = intra ? 0 : tax;
    return { gross: gross[index], discount: allocated[index], taxable, cgst, sgst, igst, amount: round(taxable + tax) };
  });
  const sum = key => round(lines.reduce((value, line) => value + line[key], 0));
  const taxable = sum("taxable"), cgst = sum("cgst"), sgst = sum("sgst"), igst = sum("igst");
  const raw = round(taxable + cgst + sgst + igst);
  return { subtotal, discount: appliedDiscount, taxable, cgst, sgst, igst, total: Math.round(raw), roundOff: round(Math.round(raw) - raw), intra, lines };
}
