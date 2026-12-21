import { createDriveAgentProfileStore, driveResponseError } from '../lib/drive-agent-profiles.mjs';

export function createAndroidGoogleAccount(bridge, fetchImpl = fetch, fetchDriveRange) {
  let account = null;
  let available = false;
  let connectPending;
  const listeners = new Set();
  const applyStatus = status => {
    available = status?.available === true;
    const previous = account?.uid;
    account = available ? status.account ?? null : null;
    if (previous !== account?.uid) for (const listener of listeners) listener(account);
    return account;
  };

  async function prepare() {
    return applyStatus(await bridge?.status());
  }

  function connect({ force = false } = {}) {
    if (connectPending) return connectPending;
    connectPending = (async () => {
      const current = await prepare();
      if (!available) throw new Error('Google sign-in is unavailable in this Android build.');
      if (current && !force) return current;
      return applyStatus(await bridge.signIn());
    })().finally(() => { connectPending = null; });
    return connectPending;
  }

  async function openDriveRequest({ uid, interactive = false } = {}) {
    const assertAccount = async () => {
      if (!uid || (await prepare())?.uid !== uid) throw new Error('The Google account changed. Open Connections → Google Drive and check the account.');
    };
    await assertAccount();
    const grant = await bridge.authorizeDrive({ uid, interactive });
    if (grant?.uid !== uid || !grant.accessToken) throw new Error('Google Drive did not authorize the selected account.');
    await assertAccount();
    return async (url, options, allowed = []) => {
      const target = new URL(url);
      if (target.origin !== 'https://www.googleapis.com' || target.username || target.password ||
          !/^\/(?:upload\/)?drive\/v3\/files(?:\/|$)/.test(target.pathname)) throw new Error('Google Drive request rejected.');
      await assertAccount();
      const requestOptions = {
        ...options, headers: { ...options?.headers, authorization: `Bearer ${grant.accessToken}` },
        redirect: 'error', referrerPolicy: 'no-referrer',
      };
      const response = fetchDriveRange && options?.headers?.Range
        ? await fetchDriveRange(url, requestOptions)
        : await fetchImpl(url, requestOptions);
      await assertAccount();
      if (!response.ok && !allowed.includes(response.status)) {
        throw await driveResponseError(response) || new Error('Google Drive could not sync the workspace. Try again.');
      }
      return response;
    };
  }

  return Object.freeze({
    native: true,
    available: () => available,
    prepare,
    connect,
    current: () => account,
    async idToken() {
      const uid = account?.uid;
      if (!uid) return '';
      const result = await bridge.idToken({ uid });
      if (account?.uid !== uid) throw new Error('The Google account changed.');
      return result.token;
    },
    onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    async workspaceKey(pin, create = false, personal = false) {
      const uid = account?.uid;
      if (!uid) throw new Error('Continue with Google before unlocking this workspace.');
      const result = await bridge.workspaceKey({ uid, pin, create, ...(personal ? { personal: true } : {}) });
      if (account?.uid !== uid) throw new Error('The Google account changed. Sign in again.');
      return result.key;
    },
    disconnect: async () => { await bridge?.signOut(); applyStatus({ available, account: null }); },
    openDriveRequest,
    openAgentProfileDrive: async options => createDriveAgentProfileStore(await openDriveRequest(options), { ...options, useRanges: true }),
  });
}
