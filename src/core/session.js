import { codeKey } from './formats.js';

const STORAGE_KEY = 'bscan.session.v1';

/** In-memory fallback when localStorage is unavailable (private mode, quota, tests). */
export class MemoryStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
}

function defaultStorage() {
  try {
    const s = globalThis.localStorage;
    const probe = '__bscan_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return new MemoryStorage();
  }
}

let idCounter = 0;
const makeId = () => globalThis.crypto?.randomUUID?.() ?? `id-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

/**
 * Session list of scanned codes. Same format+value merges into one row (qty and scans increase).
 * Persists to storage on every change; emits 'change' events {detail: {reason, item?}}.
 *
 * Item: { id, value, format, qty, scans, firstScanned, lastScanned, source }
 */
export class SessionStore extends EventTarget {
  constructor({ storage = defaultStorage(), key = STORAGE_KEY, now = () => new Date() } = {}) {
    super();
    this.storage = storage;
    this.key = key;
    this.now = now;
    /** newest-activity first */
    this.items = [];
    this.persistError = null;
    this.#load();
  }

  get count() { return this.items.length; }
  get totalQty() { return this.items.reduce((s, it) => s + it.qty, 0); }

  find(format, value) {
    const k = codeKey(format, value);
    return this.items.find((it) => codeKey(it.format, it.value) === k);
  }

  /** @returns {{item: object, isNew: boolean}} */
  add({ value, format, qty = 1, source = 'live' }) {
    value = String(value ?? '');
    if (!value.trim()) throw new Error('Value is required');
    qty = sanitizeQty(qty, 1);
    const ts = this.now().toISOString();
    const existing = this.find(format, value);
    if (existing) {
      existing.qty += qty;
      existing.scans += 1;
      existing.lastScanned = ts;
      this.items = [existing, ...this.items.filter((it) => it !== existing)];
      this.#commit('increment', existing);
      return { item: existing, isNew: false };
    }
    const item = { id: makeId(), value, format, qty, scans: 1, firstScanned: ts, lastScanned: ts, source };
    this.items.unshift(item);
    this.#commit('add', item);
    return { item, isNew: true };
  }

  update(id, patch) {
    const item = this.items.find((it) => it.id === id);
    if (!item) return null;
    if ('qty' in patch) item.qty = sanitizeQty(patch.qty, item.qty);
    this.#commit('update', item);
    return item;
  }

  remove(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return null;
    const [item] = this.items.splice(idx, 1);
    this.#commit('remove', item);
    return { item, index: idx };
  }

  /** Re-insert a previously removed item (undo). */
  restore(item, index = 0) {
    if (this.items.some((it) => it.id === item.id)) return;
    this.items.splice(Math.min(index, this.items.length), 0, item);
    this.#commit('restore', item);
  }

  clear() {
    const previous = this.items;
    this.items = [];
    this.#commit('clear');
    return previous;
  }

  replaceAll(items) {
    this.items = items;
    this.#commit('restore');
  }

  #load() {
    try {
      const raw = this.storage.getItem(this.key);
      const data = raw ? JSON.parse(raw) : null;
      if (Array.isArray(data?.items)) this.items = data.items.filter(isValidItem);
    } catch {
      this.items = []; // corrupt storage: start fresh rather than crash
    }
  }

  #commit(reason, item) {
    try {
      this.storage.setItem(this.key, JSON.stringify({ v: 1, items: this.items }));
      this.persistError = null;
    } catch (e) {
      this.persistError = e; // e.g. QuotaExceededError — keep working in memory
    }
    this.dispatchEvent(new CustomEvent('change', { detail: { reason, item } }));
  }
}

function sanitizeQty(q, fallback) {
  const n = Math.floor(Number(q));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1_000_000) : fallback;
}

function isValidItem(it) {
  return it && typeof it.id === 'string' && typeof it.value === 'string' && typeof it.format === 'string' && Number.isFinite(it.qty);
}
