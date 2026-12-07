# HexiGrid for Android — alpha development

This package uses HexiGrid's shared interface with Android-native storage, networking, files, speech, and foreground services. The current phone build includes a standalone local workspace and an Android-hosted signed Agent Link service. The Link relay used in development is still local and undeployed, and Android does not yet provide general phone-control or full desktop feature parity. This remains an alpha-development build; do not distribute it as a finished product.

## Build locally

Install Node.js, Android SDK and a compatible JDK. Run `npm ci` in the repository root for the shared build tools, then run `npm ci` and `npm run sync` in this directory. In `android`, run `gradlew assembleDebug` on Windows (or `./gradlew assembleDebug` elsewhere). The debug APK is generated at `android/app/build/outputs/apk/debug/app-debug.apk`. Android's debug signing is for development.

The physical QA phone uses `:app:assembleQaIsolated` and application ID `app.hexigrid.mobile.qa.isolated`. Update that same package with `adb install -r` so the encrypted QA workspace is preserved.

The sync script copies tracked files from the shared `public` directory and selects its standalone runtime. App data uses that runtime's encrypted browser vault; Android automatic backup is disabled. Existing desktop workspaces are separate.

### Prepare a signed release APK

The release application ID is `app.hexigrid.mobile`. After the [phone acceptance gates](../docs/ANDROID-ALPHA-CHECKLIST.md#remaining-phone-gates) pass, run `npm run sync` from this directory. For a Google-enabled release, register the release certificate and add the configuration described below first. Then run the following in `android`, setting the next version code, display version and release certificate's 40-character SHA-1 fingerprint.

```powershell
.\gradlew.bat :app:lintRelease :app:assembleRelease '-PhexigridAndroidVersionCode=2' '-PhexigridAndroidVersionName=1.0.1' "-PhexigridGoogleSigningSha1=$releaseCertificateSha1"
```

The unsigned APK is under `android/app/build/outputs/apk/release/`. Use Android SDK Build Tools to align it before signing and sign it with the owner’s release keystore. Keep the keystore outside the checkout and enter its password at the signer prompt. Reuse the same signing identity for upgrades and increase the version code. [Android app signing](https://developer.android.com/studio/publish/app-signing) · [Android APK signer](https://developer.android.com/tools/apksigner)

From the `mobile-android` directory, run the audit against the signed APK. Set `$signedApk` to its path and `$releaseCertificateSha256` to the 64-character SHA-256 fingerprint of the trusted release certificate, without separators.

```powershell
.\verify-release-apk.ps1 -Apk $signedApk -SignerSha256 $releaseCertificateSha256 -VersionCode 2
```

The audit checks package identity, version, signature, launchability, backup policy, ZIP alignment, and required standalone assets. For packaged 64-bit native libraries it also checks each ELF load segment for 16 KiB alignment. Install the Android NDK or pass `-Objdump` with the path to its `llvm-objdump.exe`. [Android page-size checks](https://developer.android.com/guide/practices/page-sizes) Then verify fresh install and an in-place upgrade with an encrypted workspace on a release test device. Observe the launcher icon, splash screen, and restored workspace.

### Google sign-in in Android builds

The Android build uses Credential Manager for Google identity and requests the Drive app-data scope separately when the user enables sync or uses Drive backup. Register the exact Android application ID and signing certificate SHA-1 with the existing `hexigrid` Firebase project. For the current phone QA install, the package ID is `app.hexigrid.mobile.qa.isolated`. For the release build, use `app.hexigrid.mobile` and the release signing certificate.

Place the project-generated `google-services.json` under `android/app/src/qaIsolated/` for the phone QA install or `android/app/src/release/` for release. Keep the configuration and signing material out of Git. From `android`, check the selected variant with the SHA-1 of the certificate used to sign that package. Use `:app:processReleaseGoogleServices` for release.

```powershell
.\gradlew.bat :app:processQaIsolatedGoogleServices "-PhexigridGoogleSigningSha1=$signingCertificateSha1"
```

This checks the selected Firebase project, application ID, web OAuth client, and exact signing certificate. A build without Firebase configuration still opens its local passcode workspace. Google Drive remains separately authorized. [Variant-specific Firebase configuration](https://firebase.google.com/docs/android/google-services-plugin-and-file) · [Firebase Android Google sign-in](https://firebase.google.com/docs/auth/android/google-signin) · [Android Drive authorization](https://developer.android.com/identity/authorization)

Encrypted backup export opens Android's file picker to choose a destination. Restore opens the native file picker, reads only the one selected JSON document (up to 32 MB), checks that it is a HexiGrid encrypted backup, and then uses the existing passphrase and replace confirmations. Provider keys remain excluded from backups. The picker and restore flow still need on-device acceptance, including interrupted writes and cancellation.

Use **Workspace → Editor → Choose a file** to open a UTF-8 text file of up to 2 MB. HexiGrid keeps the current draft if you cancel the picker or select an unreadable file. It checks for changes before writing and verifies the stored bytes afterward. If a file changed or Android cannot verify a write, use **Save a copy** to keep the draft in a new document before reloading the original. The picker grants access to the selected document for the current app session. On-device acceptance of conflict recovery and interrupted writes remains open. [Android document picker](https://developer.android.com/training/data-storage/shared/documents-files)

For model discovery, text replies, and provider-generated speech, Android uses a bounded native connection to the provider selected by the user, because many providers do not permit browser-origin requests. External addresses require HTTPS. An HTTP model service on this Android device can be connected at `127.0.0.1`; cleartext connections to other devices are blocked. It does not follow redirects. Audio bytes and their content type are preserved; provider responses are size-limited. A synthetic local model service was discovered from the packaged app in an emulator and still worked after restarting the app. Real providers, cancellation, and audible speech still need device acceptance.

Provider API keys are encrypted using an Android Keystore key, separately from the passcode-encrypted workspace. Existing keys in the Android workspace migrate when it is unlocked and used. Keys are excluded from backups and must be entered again after restoring to another device. A synthetic key was stored and retrieved after an app restart in the Android emulator. On 13 November 2026, the installed TCL T807W build completed the same synthetic store/read/remove check, then survived a full app-process stop and relaunch: the test value remained available after local workspace unlock and was removed afterward. No real provider key was entered or retained.

Agents assigned a model directly on the phone appear in Calls. Starting a voice call creates a Chat conversation, starts speech recognition, and speaks model replies; the microphone pauses while a reply is generated and spoken. On Android 11 and later, the app starts a microphone and playback foreground service with an ongoing system notification containing Mute and End actions. This is designed to keep direct calls available while another app is in front. If the user declines notification access, Android still lists the active service in its system task manager; the in-app controls remain available. Android 10 and earlier keep calls in the foreground because microphone foreground services are unavailable there. The phonebook was visually inspected at phone and simulated tablet sizes, and its call button, microphone permission prompt and hang-up were checked in the emulator. This Android 16 emulator also verified that the call notification remains visible in the background, Mute updates the control and microphone status, and End removes the service. Live transcription and model conversation while backgrounded, actual spoken input and audible replies still need device acceptance. This does not yet connect external agents through HexiGrid Link.

The Android Memory screen supports private owner notes in the phone's encrypted workspace: add, recall, edit, confirm, retire, inspect revision history, and recover from a failed vault save. Notes retain stable IDs and the shared append-only hash-linked revision format. Recall depth 0 returns current notes, depth 1 includes bounded history, and depth 2 includes evidence excerpts. On 13 November 2026, a synthetic note was saved, shown in current recall, retired, then found as an inactive ID without exposing its text; the check was repeated on the physical TCL T807W after rebuilding and updating the existing QA package in place. Android now initializes note-specific filters when the lazy-loaded Memory screen opens. This Android path does not yet support agent-owned dated fact logs, learned-skill history, cross-agent shared memory, memory checks, restore points, or proposal review; unsupported stores and controls are labeled as computer-host-only. The phone model prompt can use current owner notes while the vault is unlocked.

## Status

The debug build installed and displayed the passcode setup screen on an Android phone emulator. The app declares microphone and camera permissions so Android can prompt when capture is requested. Native speech and backup adapters were confirmed to load in the packaged app. Recognition selects on-device processing unless external transcription is explicitly enabled; voice output excludes network-only voices. An Android 16 emulator confirmed the foreground call service, ongoing notification, Mute and End actions, and that the call service remains present after switching to the home screen. The current TCL T807W phone build has a visual navigation pass and a real-device synthetic provider-key vault round trip. A live microphone recognizer/model conversation while backgrounded, spoken input/output, external-agent connections, real model requests, camera capture, full tablet layout, restore, device lifecycle recovery and accessibility have not yet been validated on this APK. Android AccessibilityService-based phone control is not implemented.

A separate empty Android 16 emulator was used to create a disposable passcode, enter the app, reinstall the updated APK, and unlock the same workspace. The Home screen was visually inspected at phone and simulated tablet sizes; this is not full tablet or real-device acceptance.

## Upstream

The Android shell uses Capacitor 8.6.0 (MIT): https://github.com/ionic-team/capacitor. The existing HexiGrid browser runtime remains the application implementation. Android-specific integrations must respect the existing permissions and policy boundaries.

Provider transport review: Capacitor's built-in HTTP API (8.6.0, MIT; https://capacitorjs.com/docs/apis/http) supports native requests and redirect controls, but its documented request API does not expose cancellation. Android model requests use a small HTTPS adapter with cancellation, bounded response size, timeouts, and redirects disabled; the remaining browser networking remains unchanged. Native behavior still requires device verification.
