# Google sign-in and encrypted Drive backup

Google is optional. HexiGrid works locally without a Google account.

## Connect

Choose **Continue with Google**. On another device, choose the same Google account to return to your workspace. On Android, a device PIN protects local access.

That is the entire connection setup. Users do not create an OAuth client, paste a client ID, configure Firebase, or open Google Cloud Console.

The app encrypts the workspace before upload. Google Drive holds the encrypted snapshot, and the signed-in Google account can recover its key through Firestore. Provider credentials, account sessions, and device grants stay on their respective devices.

Saved images, 3D avatars, and files attached to synced agent projects or media follow the same workspace sync. HexiGrid encrypts file contents before upload and reuses existing encrypted copies when other records change.

If the workspace is still loading, keep the device online and give it time to finish. If it opens a different workspace, check which Google account you chose.

## Manual backup and recovery

Open **Connections → Tools & destinations → Google Drive**, then expand **Manual backups**.

1. Enter a backup password of at least 12 characters.
2. Choose **Back up now**.
3. Keep the password somewhere safe. Google and HexiGrid cannot recover it.

HexiGrid encrypts the backup on the device before uploading it. The Drive permission is limited to HexiGrid's hidden app-data folder. It cannot browse ordinary Drive files. API keys and OS-vault credentials are excluded.

## Restore

Choose **Backup history**, select a version, enter its backup password, and approve the restore. Imported automation is paused for review and the previous local state remains available for rollback.

## Sign-in versus backup

Google sign-in opens the workspace tied to your account. Creating or restoring a manual backup is a separate action available under **Manual backups**.

## Existing agent profile sync

Previously enrolled devices can continue to exchange eligible agent profile edits through their existing profile sync. The workspace uses Google sign-in to recover its key. Google sign-in from the phone’s unlock screen opens the account’s own workspace. An existing passcode workspace remains available via **Open local workspace** from the unlock screen.

HexiGrid saves the sync password in each device's protected credential store when available and syncs eligible agent profile changes automatically. Sync uses encrypted profile revisions and needs no full backup, manual restore, or PC pairing. Chats, memory, model credentials, and tool permissions stay on the device. If two devices edit the same profile field, **Review agent sync** lets you choose which value to keep.

## Ongoing workspace sync

HexiGrid checks for workspace changes while the workspace is open and online. This includes agent profiles, chat history, owner notes, appearance, custom Neural Map types, and supported cloud provider definitions. An existing device merges its records with the saved workspace when you sign in. If both devices edit the same record, HexiGrid keeps both copies for review. Device-local credentials, local models, and tool permissions stay on their devices. If a synced connection needs attention, open its provider page in **Connections** and follow its sign-in prompt.

Workspace text documents up to 1 MB also sync between Windows and Android. On Android, **Workspace** lists the account’s documents and **New workspace file** creates a document in that workspace. **Choose a file** opens a phone document through Android’s picker and edits that original file in place. Device files opened through the picker, credential paths, and working caches stay local. Workspace sync asks for review before restoring a document that is missing on a device that already synced it.

## Lock and sign out

**Lock HexiGrid** in Owner settings keeps your Google sign-in. Set a local PIN of 4 to 12 digits the first time you lock the Windows workspace. A fresh Google-linked Android installation asks you to set its PIN after sign-in and accepts it offline while the device stays signed in. A PIN is separate from the password used to encrypt agent sync. An existing Android workspace that began with a local passcode keeps that passcode.

Use **Sign out** in Owner settings to end the current sign-in. Your local workspace and sync enrollment are retained.

**Release configuration.** The Windows Desktop OAuth client and Android QA signing registration are in the same HexiGrid Google project. The canonical Windows QA engine reads the registered client’s secret from the Windows-protected vault and uses the public client ID in source. `HEXIGRID_GOOGLE_DESKTOP_CLIENT_ID` and `HEXIGRID_GOOGLE_DESKTOP_CLIENT_SECRET` remain deployment overrides. The installer build embeds only the public client ID. Verify protected OAuth configuration on a clean release installation before considering unattended Drive renewal ready for end users. [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)

Official references: [Firebase Google sign-in](https://firebase.google.com/docs/auth/web/google-signin) and [Google Drive app-data folders](https://developers.google.com/drive/api/guides/appdata).
