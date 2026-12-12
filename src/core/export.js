// Pure serializers for the session list.

export const CSV_COLUMNS = ['value', 'format', 'quantity', 'scans', 'first_scanned', 'last_scanned', 'source'];

/**
 * Neutralise spreadsheet formula injection (OWASP): cells starting with = + @ tab CR, or '-'
 * not followed by a number, are prefixed with an apostrophe. Plain negative numbers are kept.
 */
export function guardFormula(s) {
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-\d+(\.\d+)?$/.test(s))) return `'${s}`;
  return s;
}

export function csvCell(v) {
  const s = guardFormula(v == null ? '' : String(v));
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {Array} items session items; @param {{bom?: boolean}} opts BOM helps Excel detect UTF-8 */
export function toCSV(items, { bom = true } = {}) {
  const rows = [CSV_COLUMNS.join(',')];
  for (const it of items) {
    rows.push([it.value, it.format, it.qty, it.scans, it.firstScanned, it.lastScanned, it.source].map(csvCell).join(','));
  }
  return (bom ? '﻿' : '') + rows.join('\r\n') + '\r\n';
}

export function toJSON(items, { exportedAt = new Date().toISOString() } = {}) {
  return JSON.stringify(
    {
      exportedAt,
      count: items.length,
      totalQuantity: items.reduce((s, it) => s + (it.qty || 0), 0),
      items: items.map(({ id, value, format, qty, scans, firstScanned, lastScanned, source }) => ({
        id, value, format, quantity: qty, scans, firstScanned, lastScanned, source,
      })),
    },
    null,
    2,
  );
}

export function exportFilename(ext, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `bscan-session-${stamp}.${ext}`;
}
