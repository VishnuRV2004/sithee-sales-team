"use strict";

const { randomUUID } = require('node:crypto');
const { get, all, run, transaction } = require('./db');
const { HttpError } = require('./http');
const { isoNow, round2 } = require('./util');

function number(value, label, { min = 0, max = 100000000, positive = false } = {}) {
  const n = Number(value);
  if (value === '' || value == null || !Number.isFinite(n) || n < min || n > max || (positive && n <= 0)) {
    throw new HttpError(400, `${label} must be ${positive ? 'positive' : 'non-negative'} and at most ${max}`);
  }
  return n;
}
const quantity = n => Math.round(n * 1000) / 1000;
function audit(user, action, detail) {
  run('INSERT INTO audit(actor,role,action,detail,created_at) VALUES(?,?,?,?,?)',
    user.username, user.role, action, JSON.stringify(detail), isoNow());
}
function product(id) {
  const p = get('SELECT * FROM products WHERE id=? AND active=1', id);
  if (!p) throw new HttpError(404, 'Product not found');
  return p;
}
function list() {
  return all(`SELECT p.*, CASE WHEN a.product_id IS NULL THEN 0 ELSE 1 END AS tracked,
    COALESCE(a.quantity,0) AS quantity, COALESCE(a.average_cost,0) AS average_cost,
    COALESCE(a.reorder_level,0) AS reorder_level
    FROM products p LEFT JOIN inventory_accounts a ON a.product_id=p.id WHERE p.active=1 ORDER BY p.name`)
    .map(p => ({ ...p, stock_value: round2(p.quantity * p.average_cost), low_stock: !!p.tracked && p.quantity <= p.reorder_level }));
}

// All callers hold the same SQLite transaction as the document being posted.
function movement(productId, delta, cost, kind, reference, reason, user) {
  const p = product(productId);
  run('INSERT OR IGNORE INTO inventory_accounts(product_id) VALUES(?)', p.id);
  const account = get('SELECT * FROM inventory_accounts WHERE product_id=?', p.id);
  const balance = quantity(account.quantity + delta);
  // A sale may take stock below zero so billing never stops; later receipts bring it back up.
  if (balance < 0 && delta < 0 && kind !== 'sale') throw new HttpError(409, `Insufficient stock for ${p.name}: available ${account.quantity} ${p.unit}`);
  const unitCost = delta > 0 ? cost : account.average_cost;
  const onHand = Math.max(0, account.quantity); // oversold units carry no cost into the average
  const average = delta > 0
    ? Math.round((onHand * account.average_cost + delta * cost) / (onHand + delta) * 1000000) / 1000000
    : account.average_cost;
  run('UPDATE inventory_accounts SET quantity=?,average_cost=? WHERE product_id=?', balance, average, p.id);
  run(`INSERT INTO stock_movements(product_id,kind,reference,quantity,unit_cost,balance,reason,actor,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`, p.id, kind, reference, delta, unitCost, balance, reason, user.username, isoNow());
}
function adjust(id, input, user) {
  product(id);
  const qty = quantity(number(input.quantity, 'Quantity', { positive: true, max: 1000000 }));
  if (!qty) throw new HttpError(400, 'Quantity must be at least 0.001');
  const mode = String(input.mode || 'add');
  if (!['opening', 'add', 'remove'].includes(mode)) throw new HttpError(400, 'Choose opening, add or remove');
  const cost = mode === 'remove' ? 0 : number(input.unitCost, 'Unit cost');
  const reason = String(input.reason || '').trim();
  if (reason.length > 300) throw new HttpError(400, 'Reason must be 300 characters or fewer');
  return transaction(() => {
    if (mode === 'opening' && get('SELECT id FROM stock_movements WHERE product_id=? LIMIT 1', id)) {
      throw new HttpError(409, 'Opening stock is already recorded; use a stock adjustment');
    }
    movement(id, mode === 'remove' ? -qty : qty, cost, mode === 'opening' ? 'opening' : 'adjustment',
      randomUUID(), reason || ({ opening: 'Opening stock', add: 'Stock added', remove: 'Stock removed' })[mode], user);
    audit(user, `Stock ${mode}`, { productId: id, quantity: qty, reason });
    return list().find(p => p.id === Number(id));
  });
}
function updateSettings(id, input, user) {
  product(id);
  const level = quantity(number(input.reorderLevel, 'Reorder level', { max: 1000000 }));
  return transaction(() => {
    run(`INSERT INTO inventory_accounts(product_id,reorder_level) VALUES(?,?)
      ON CONFLICT(product_id) DO UPDATE SET reorder_level=excluded.reorder_level`, id, level);
    audit(user, 'Stock reorder level updated', { productId: id, reorderLevel: level });
    return list().find(p => p.id === Number(id));
  });
}
function validateProduct(input) {
  const name = String(input.name || '').trim();
  const hsn = String(input.hsn || '').trim();
  const unit = String(input.unit || 'PCS').toUpperCase().trim();
  const barcode = String(input.barcode ?? '').trim() || null;
  const itemCode = String(input.item_code ?? '').trim() || null;
  if (barcode && (barcode.length > 64 || !/^[\x20-\x7E]+$/.test(barcode))) throw new HttpError(400, 'Barcode must contain up to 64 printable characters');
  if (itemCode && (itemCode.length > 64 || !/^[\x20-\x7E]+$/.test(itemCode))) throw new HttpError(400, 'Item code must contain up to 64 printable characters');
  if (name.length < 3 || name.length > 100) throw new HttpError(400, 'Product name must be 3–100 characters');
  if (!/^\d{4,8}$/.test(hsn)) throw new HttpError(400, 'HSN must be 4–8 digits');
  if (!/^[A-Z]{2,5}$/.test(unit)) throw new HttpError(400, 'Unit must contain 2–5 letters');
  const enteredRate = number(input.rate, 'Selling price', { max: 10000000 });
  const gstRate = number(input.gst_rate, 'GST rate');
  if (![0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28].includes(gstRate)) throw new HttpError(400, 'Unsupported GST rate');
  const inclusiveRate = input.priceIncludesGst === true ? enteredRate : null;
  if (inclusiveRate !== null && round2(inclusiveRate) !== inclusiveRate) throw new HttpError(400, 'Selling price supports up to two decimal places');
  const rate = inclusiveRate === null ? enteredRate : inclusiveRate / (1 + gstRate / 100);
  return { name, hsn, unit, rate, inclusiveRate, gstRate, barcode, itemCode, description: String(input.description || '').slice(0, 300) };
}
function startTracking(id, input, user) {
  if (input.trackStock !== undefined && typeof input.trackStock !== 'boolean') throw new HttpError(400, 'Track stock must be enabled or disabled');
  if (get('SELECT product_id FROM inventory_accounts WHERE product_id=?', id)) {
    if (input.trackStock === false) throw new HttpError(409, 'Stock tracking has already started. Update quantities through Stock levels.');
    return;
  }
  const openingStock = input.openingStock == null || input.openingStock === '' ? 0
    : number(input.openingStock, 'Opening stock', { max: 1000000 });
  if (quantity(openingStock) !== openingStock) throw new HttpError(400, 'Opening stock supports up to three decimal places');
  const unitCost = openingStock > 0 ? number(input.unitCost, 'Opening cost per unit') : 0;
  const reorderLevel = input.reorderLevel == null || input.reorderLevel === '' ? 0
    : number(input.reorderLevel, 'Low-stock warning level', { max: 1000000 });
  if (quantity(reorderLevel) !== reorderLevel) throw new HttpError(400, 'Low-stock warning supports up to three decimal places');
  const enabled = input.trackStock ?? openingStock > 0;
  if (!enabled && (openingStock > 0 || reorderLevel > 0)) throw new HttpError(400, 'Enable Track stock to set an opening quantity or low-stock warning');
  if (!enabled) return;
  transaction(() => {
    run('INSERT INTO inventory_accounts(product_id) VALUES(?)', id);
    if (openingStock > 0) movement(id, openingStock, unitCost, 'opening', randomUUID(), 'Starting stock (product setup)', user);
    run('UPDATE inventory_accounts SET reorder_level=? WHERE product_id=?', reorderLevel, id);
    audit(user, openingStock > 0 ? 'Stock opening' : 'Stock tracking started', { productId: id, quantity: openingStock, unitCost, reorderLevel });
  });
}
function createProduct(input, user) {
  const p = validateProduct(input);
  if (get('SELECT id FROM products WHERE lower(name)=lower(?)', p.name)) throw new HttpError(409, 'A product with this name already exists');
  if (p.barcode && get('SELECT id FROM products WHERE barcode=?', p.barcode)) throw new HttpError(409, 'This barcode is already assigned to another product');
  if (p.itemCode && get('SELECT id FROM products WHERE item_code=? COLLATE NOCASE', p.itemCode)) throw new HttpError(409, 'This item code is already assigned to another product');
  return transaction(() => {
    const result = run('INSERT INTO products(name,description,hsn,unit,rate,gst_rate,barcode,item_code,inclusive_rate) VALUES(?,?,?,?,?,?,?,?,?)',
      p.name, p.description, p.hsn, p.unit, p.rate, p.gstRate, p.barcode, p.itemCode, p.inclusiveRate);
    audit(user, 'Product added', { name: p.name });
    const id = Number(result.lastInsertRowid);
    startTracking(id, input, user);
    return product(id);
  });
}
function saleMovements(bill, user) {
  const quantities = new Map();
  for (const line of JSON.parse(bill.items)) {
    const p = line.productId ? product(line.productId) : get(
      'SELECT * FROM products WHERE name=? COLLATE NOCASE AND unit=? AND active=1', line.description, line.unit);
    if (!p || !get('SELECT product_id FROM inventory_accounts WHERE product_id=?', p.id)) continue;
    if (p.unit !== line.unit) throw new HttpError(400, `Sales unit does not match stock unit for ${p.name}`);
    if (quantity(Number(line.qty)) !== Number(line.qty)) throw new HttpError(400, `Stock quantities support up to three decimal places for ${p.name}`);
    quantities.set(p.id, quantity((quantities.get(p.id) || 0) + Number(line.qty)));
  }
  const previous = get('SELECT id FROM stock_movements WHERE reference=? OR reference GLOB ? LIMIT 1', bill.id, `${bill.id}:billing:*`);
  const reference = previous ? `${bill.id}:billing:post:${randomUUID()}` : bill.id;
  for (const [id, qty] of quantities) movement(id, -qty, 0, 'sale', reference, `Sale ${bill.invoice_no}`, user);
}

function reverseSaleMovements(bill, user) {
  const reference = `${bill.id}:billing:reversal:${randomUUID()}`;
  const rows = all(`SELECT product_id, SUM(quantity) AS quantity FROM stock_movements
    WHERE (kind='sale' AND reference=?) OR reference GLOB ? GROUP BY product_id HAVING SUM(quantity)<0`, bill.id, `${bill.id}:billing:*`);
  for (const row of rows) {
    const debit = get(`SELECT unit_cost FROM stock_movements WHERE product_id=? AND quantity<0
      AND (reference=? OR reference GLOB ?) ORDER BY id DESC LIMIT 1`, row.product_id, bill.id, `${bill.id}:billing:*`);
    movement(row.product_id, -row.quantity, debit.unit_cost, 'adjustment', reference, `Sale reversed for bill history ${bill.invoice_no}`, user);
  }
  return reference;
}

function restoreSaleMovements(bill, user) {
  if (!bill.deleted_stock_ref) return;
  const reference = `${bill.id}:billing:restore:${randomUUID()}`;
  for (const row of all('SELECT * FROM stock_movements WHERE reference=?', bill.deleted_stock_ref)) {
    movement(row.product_id, -row.quantity, 0, 'sale', reference, `Deleted sale restored ${bill.invoice_no}`, user);
  }
}
// Stored timestamps are UTC. Inventory filters use the local business day in India.
const movementDay = "date(m.created_at, '+330 minutes')";
function movementFilters(query) {
  const where = [], params = [];
  if (query.productId) { where.push('m.product_id=?'); params.push(query.productId); }
  if (query.from) { where.push(`${movementDay}>=?`); params.push(query.from); }
  if (query.to) { where.push(`${movementDay}<=?`); params.push(query.to); }
  return { clause: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}
function ledger(query = {}, limit = 1000) {
  const { clause, params } = movementFilters(query);
  return all(`SELECT m.*, ${movementDay} AS movement_date, p.name AS product_name,p.unit FROM stock_movements m JOIN products p ON p.id=m.product_id
    ${clause} ORDER BY m.id DESC LIMIT ?`, ...params, limit);
}
function activity(query) {
  const { clause, params } = movementFilters(query);
  return all(`SELECT ${movementDay} AS day,
    SUM(CASE WHEN m.quantity > 0 THEN 1 ELSE 0 END) AS inbound,
    SUM(CASE WHEN m.quantity < 0 THEN 1 ELSE 0 END) AS outbound
    FROM stock_movements m ${clause} GROUP BY day ORDER BY day`, ...params);
}

module.exports = { number, quantity, audit, product, list, movement, adjust, updateSettings, validateProduct, createProduct, startTracking, saleMovements, reverseSaleMovements, restoreSaleMovements, ledger, activity };
