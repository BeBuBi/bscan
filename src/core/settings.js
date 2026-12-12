const KEY = 'bscan.settings.v1';

export const DEFAULT_SETTINGS = Object.freeze({
  cooldownMs: 1500,
  sound: true,
  haptics: true,
  engine: 'auto', // 'auto' | 'native' | 'wasm'
  deviceId: null, // preferred camera
  mode: 'live', // 'live' | 'freeze'
});

export function loadSettings(storage = globalThis.localStorage) {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(storage?.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* non-fatal */
  }
}
