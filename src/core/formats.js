// Barcode format identifiers follow the W3C Shape Detection (BarcodeDetector) spec names,
// which both the native API and the ZXing polyfill use.

/** Formats the app guarantees (if any is missing natively we fall back to WASM). */
export const REQUIRED_FORMATS = ['upc_a', 'ean_13', 'code_128', 'qr_code', 'data_matrix'];

/** Extra formats requested when available — harmless if unsupported. */
export const OPTIONAL_FORMATS = ['ean_8', 'upc_e', 'code_39', 'code_93', 'itf', 'codabar', 'pdf417', 'aztec'];

export const ALL_FORMATS = [...REQUIRED_FORMATS, ...OPTIONAL_FORMATS];

export const FORMAT_LABELS = {
  upc_a: 'UPC-A',
  upc_e: 'UPC-E',
  ean_13: 'EAN-13',
  ean_8: 'EAN-8',
  code_128: 'Code 128',
  code_39: 'Code 39',
  code_93: 'Code 93',
  itf: 'ITF',
  codabar: 'Codabar',
  qr_code: 'QR',
  data_matrix: 'DataMatrix',
  pdf417: 'PDF417',
  aztec: 'Aztec',
  manual: 'Manual',
};

export const formatLabel = (f) => FORMAT_LABELS[f] ?? f;

const GTIN_LENGTHS = { ean_8: 8, upc_a: 12, ean_13: 13 };

/**
 * Validates the GS1 mod-10 check digit for EAN-8 / UPC-A / EAN-13.
 * Returns null for formats without a check digit we can verify.
 * @returns {null | {ok: boolean, reason?: string}}
 */
export function validateGtin(format, value) {
  const len = GTIN_LENGTHS[format];
  if (!len) return null;
  if (!/^\d+$/.test(value)) return { ok: false, reason: 'digits only' };
  if (value.length !== len) return { ok: false, reason: `expected ${len} digits` };
  const digits = value.split('').map(Number);
  const check = digits.pop();
  // Weights alternate 3,1,... starting from the digit next to the check digit.
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  const expected = (10 - (sum % 10)) % 10;
  return expected === check ? { ok: true } : { ok: false, reason: `check digit should be ${expected}` };
}

/**
 * GS1: a UPC-A symbol is bar-for-bar an EAN-13 whose first digit is 0. Some engines (ZXing,
 * Apple Vision) report UPC-A labels as 13-digit EAN-13; normalise them so the same product
 * always gets the same format+value regardless of engine.
 */
export function canonicalize(d) {
  if (d.format === 'ean_13' && /^0\d{12}$/.test(d.value)) return { ...d, format: 'upc_a', value: d.value.slice(1) };
  return d;
}

/** Stable identity of a code, used for dedupe and session merging. */
export const codeKey = (format, value) => `${format}\u0000${value}`;
