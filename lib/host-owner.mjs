// Unattended starts must never enter interactive first-run or recovery mode.
export function assertHostOwner({ state, stateStore, startupReadOnly, networkEnabled }) {
  const auth = state?.settings?.auth;
  if (networkEnabled || startupReadOnly || stateStore?.loadedPlaintext !== false ||
      auth?.configured !== true || !(auth.hash && auth.salt || auth.googleSubject)) {
    throw new Error('Open the existing encrypted workspace locally, complete owner sign-in and unlock its keyring before starting the host.');
  }
}
