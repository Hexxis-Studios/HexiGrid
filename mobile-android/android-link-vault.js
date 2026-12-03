import { AndroidAgentLinkHost } from './android-link-core.js';

const STATE_LIMIT_BYTES = 512 * 1024;

function validateState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new TypeError('Android Link state must be an object.');
  if (state.agentLinkInvites !== undefined && !Array.isArray(state.agentLinkInvites)) throw new TypeError('Android Link invitations must be an array.');
  if (state.agentLinks !== undefined && !Array.isArray(state.agentLinks)) throw new TypeError('Android Links must be an array.');
  const serialized = JSON.stringify(state);
  if (new TextEncoder().encode(serialized).byteLength > STATE_LIMIT_BYTES) throw new RangeError('Android Link state exceeds the 512 KiB safety limit.');
  return serialized;
}

/** Adapter for the native Keystore-backed Capacitor vault. */
export function createAndroidLinkVault(plugin = globalThis.window?.Capacitor?.Plugins?.HexiAgentLinkVault) {
  if (!plugin || typeof plugin.load !== 'function' || typeof plugin.save !== 'function' || typeof plugin.clear !== 'function') {
    throw new Error('Protected Android Link storage is unavailable on this device.');
  }
  return Object.freeze({
    async load() {
      const result = await plugin.load();
      const state = result?.state ?? { agentLinkInvites: [], agentLinks: [] };
      validateState(state);
      state.agentLinkInvites ||= [];
      state.agentLinks ||= [];
      return state;
    },
    async save(state) {
      await plugin.save({ state: JSON.parse(validateState(state)) });
    },
    async clear() { await plugin.clear(); }
  });
}

/** Compose the portable Link protocol core with Android-only protected persistence. */
export async function openAndroidAgentLinkHost({ vault = createAndroidLinkVault(), ...options } = {}) {
  const state = await vault.load();
  const host = new AndroidAgentLinkHost({ ...options, state, saveState: (nextState) => vault.save(nextState) });
  return Object.freeze({ host, state, vault });
}

export { STATE_LIMIT_BYTES };
