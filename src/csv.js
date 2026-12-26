"use strict";

function sendCsv(res, name, headers, rows) {
  const cell = value => {
    let text = String(value == null ? '' : value);
    if (typeof value === 'string' && /^[\s]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="sithee-${name}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end('\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n'));
  return null;
}
module.exports = { sendCsv };
