# HexiGrid for Android — alpha playtest

The Android APK requires Android 7.0 or newer. Install it as `app.hexigrid.mobile`. The original **0.2.0** APK (version code **560**) supports local encrypted workspaces only. Builds **561 and later** require the production Google registration and use the same signing certificate to preserve local data on upgrade. The built-in phone tunnel requires a 64-bit ARM device.

This package uses HexiGrid's shared interface with Android-native storage, networking, files, speech, and foreground services. The current phone build includes a standalone local workspace and an Android-hosted signed Agent Link service. The Link relay used in development is still local and undeployed, and Android does not yet provide general phone-control or full desktop feature parity. This remains an alpha-development build; do not distribute it as a finished product.

Muse and iLands exchange messages through signed HexiGrid Link. If you enable Gmail wake notices, the email contains only the room ID, event ID and instructions to fetch the message and reply through signed Link. The email never includes chat text.

## Use the same workspace on a phone and a computer

Use the matching desktop and Android builds. The original public 0.2.0 downloads predate these changes. Install the signed Android update over the existing app to keep your local workspace. Uninstalling can erase local data.

1. On the computer, open **Connections → Accounts and devices**. Check which Google account has encrypted workspace sync enabled. Let it finish syncing. A Google sign-in alone does not authorize Google Drive.
2. On Android, select **Continue with Google** on the lock screen. Use the same account and approve the separate Drive request for encrypted sync. If you already opened a local workspace, choose **Lock and go to sign-in** under **Accounts and devices**. The phone keeps its local workspace separate. Choose **Open local workspace** to return to it.
3. For offline use, select **Keep an encrypted copy on this device** before signing in and set a PIN. Otherwise the Google workspace lives here for this session. Reconnect and let changes sync before signing out. Review conflicting edits when prompted.
4. Check a familiar conversation or project. A phone can also run independently with a local workspace, its own models or supported provider connections. Credentials, live sessions and device permissions stay on their own devices.

### Run something on your computer from Android

You only need this for desktop tools. On the computer, open **Manage Tailscale connection** and enable the private link. Under **Accounts and devices**, choose **Show this PC on my devices** once. On Android, join the same private network and choose **Refresh my computers** in the same panel. Select **Open in browser** and authenticate to that computer. This opens the running desktop workspace. Start the task there and check its run status. The desktop must be reachable when you submit it. An accepted desktop task can continue after the phone disconnects while the host stays running.

**Remove this PC from my devices** withdraws the shortcut. Close the private link separately to stop access. A shortcut does not grant a session or computer-control permission.

## Build locally

Install Node.js, Android SDK and a compatible JDK. Run `npm ci` in the repository root for the shared build tools, then run `npm ci` and `npm run sync` in this directory. In `android`, run `gradlew assembleDebug` on Windows (or `./gradlew assembleDebug` elsewhere). The debug APK is generated at `android/app/build/outputs/apk/debug/app-debug.apk`. Android's debug signing is for development.

The physical phone uses the signed `app.hexigrid.mobile` package. Verify its version and signer, then update in place with `adb install -r`. Keep the existing workspace and use a single installed package.

The build sync script copies shared web assets and selects the standalone runtime. Android automatic backup is disabled. The encrypted local vault and the account workspace remain separate.

### Prepare a signed release APK

Register the release certificate and add the configuration described below first. Run `node scripts/build-firebase-client.mjs` at the repository root after changes to the sign-in client, then run `npm run sync` from this directory. In `android`, build the update with a higher version code. The release task checks the production registration even without a command-line fingerprint.

```powershell
.\gradlew.bat --no-daemon :app:lintRelease :app:assembleRelease '-PhexigridAndroidVersionCode=562' '-PhexigridAndroidVersionName=0.2.0'
```

The signing identity is **HexiGrid Android Release** in the Windows user's personal certificate store. Preserve this certificate and private key for upgrades. Back up the key using the Windows encrypted certificate export workflow before retiring this Windows profile. Never generate a replacement key to retry a build. Use a JDK with the SunMSCAPI provider for signing. The Android Studio JBR used for Gradle here lacks this provider.

From the `mobile-android` directory, set `$signJava` to the signing JDK's java.exe and `$signedApk` to a new APK path outside the checkout. The empty password arguments select the Windows-managed key. [Android app signing](https://developer.android.com/studio/publish/app-signing) · [Android APK signer](https://developer.android.com/tools/apksigner)

```powershell
$tools = Join-Path $env:LOCALAPPDATA 'Android/Sdk/build-tools/36.0.0'
$unsigned = 'android/app/build/outputs/apk/release/app-release-unsigned.apk'
$releaseCertificateSha256 = '818952798FA5197323EED80A574C5F2D5B6F0D68770674BA0188842E68381446'
if (Test-Path -LiteralPath $signedApk) { throw 'Choose a new output path.' }
& "$tools/zipalign.exe" -c -P 16 4 $unsigned
if ($LASTEXITCODE) { throw 'Unsigned APK alignment check failed.' }
& $signJava -jar "$tools/lib/apksigner.jar" sign --ks NONE --ks-type Windows-MY --ks-key-alias 'HexiGrid Android Release' --ks-pass pass: --key-pass pass: --v4-signing-enabled false --out $signedApk $unsigned
if ($LASTEXITCODE) { throw 'Signing failed.' }
.\verify-release-apk.ps1 -Apk $signedApk -SignerSha256 $releaseCertificateSha256 -VersionCode 561 -VersionName '0.2.0'
```

The audit checks package identity, version, signature, launchability, backup policy, ZIP alignment, and required standalone assets. For packaged 64-bit native libraries it also checks each ELF load segment for 16 KiB alignment. Install the Android NDK or pass `-Objdump` with the path to its `llvm-objdump.exe`. [Android page-size checks](https://developer.android.com/guide/practices/page-sizes) Then verify fresh install and an in-place upgrade with an encrypted workspace on a release test device. Observe the launcher icon, splash screen, and restored workspace.

### Google sign-in in Android builds

The signed APK audit compares the compiled Firebase resources and actual signing fingerprint with the production registration. It uses Android SDK Command-line Tools (`apkanalyzer`, or pass `-ApkAnalyzer`) to check native plugin registration and methods. It also checks the packaged sign-in controls and compares the account scripts to the prepared source. Verify account selection and separate Drive consent on a Google-enabled device before claiming live sign-in.

Android uses Credential Manager for Google identity. Signing in to a Google workspace starts encrypted sync with that account's Drive app-data authorization unless sync was turned off. Manual backup is separate. Register `app.hexigrid.mobile` and the release signing certificate SHA-1 with the existing `hexigrid` Firebase project.

Place the project-generated `google-services.json` under `android/app/src/release/`. Keep the configuration and signing material out of Git. From `android`, check the registration before signing.

```powershell
.\gradlew.bat :app:processReleaseGoogleServices
```

This checks the selected Firebase project, application ID, web OAuth client, and exact signing certificate. The production certificate SHA-1 is `2E1F14AABCD947F3F96B68D24F36D145CE51F89F`. Debug and QA builds can omit the Google configuration and fingerprint for local passcode use. Google Drive remains separately authorized. [Variant-specific Firebase configuration](https://firebase.google.com/docs/android/google-services-plugin-and-file) · [Firebase Android Google sign-in](https://firebase.google.com/docs/auth/android/google-signin) · [Android Drive authorization](https://developer.android.com/identity/authorization)

Encrypted backup export opens Android's file picker to choose a destination. Restore opens the native file picker, reads only the one selected JSON document (up to 32 MB), checks that it is a HexiGrid encrypted backup, and then uses the existing passphrase and replace confirmations. Provider keys remain excluded from backups. The picker and restore flow still need on-device acceptance, including interrupted writes and cancellation.

Use **Workspace → Editor → Choose a file** to open a UTF-8 text file of up to 2 MB. HexiGrid keeps the current draft if you cancel the picker or select an unreadable file. It checks for changes before writing and verifies the stored bytes afterward. If a file changed or Android cannot verify a write, use **Save a copy** to keep the draft in a new document before reloading the original. The picker grants access to the selected document for the current app session. On-device acceptance of conflict recovery and interrupted writes remains open. [Android document picker](https://developer.android.com/training/data-storage/shared/documents-files)

For model discovery, text replies, and provider-generated speech, Android uses a bounded native connection to the provider selected by the user, because many providers do not permit browser-origin requests. External addresses require HTTPS. An HTTP model service on this Android device can be connected at `127.0.0.1`; cleartext connections to other devices are blocked. It does not follow redirects. Audio bytes and their content type are preserved; provider responses are size-limited. A synthetic local model service was discovered from the packaged app in an emulator and still worked after restarting the app. Real providers, cancellation, and audible speech still need device acceptance.

Provider API keys are encrypted using an Android Keystore key, separately from the passcode-encrypted workspace. Existing keys in the Android workspace migrate when it is unlocked and used. Keys are excluded from backups and must be entered again after restoring to another device. A synthetic key was stored and retrieved after an app restart in the Android emulator. On 13 November 2026, the installed TCL T807W build completed the same synthetic store/read/remove check, then survived a full app-process stop and relaunch: the test value remained available after local workspace unlock and was removed afterward. No real provider key was entered or retained.

Agents assigned a model directly on the phone appear in Calls. Starting a voice call creates a Chat conversation, starts speech recognition, and speaks model replies; the microphone pauses while a reply is generated and spoken. On Android 11 and later, the app starts a microphone and playback foreground service with an ongoing system notification containing Mute and End actions. This is designed to keep direct calls available while another app is in front. If the user declines notification access, Android still lists the active service in its system task manager; the in-app controls remain available. Android 10 and earlier keep calls in the foreground because microphone foreground services are unavailable there. The phonebook was visually inspected at phone and simulated tablet sizes, and its call button, microphone permission prompt and hang-up were checked in the emulator. This Android 16 emulator also verified that the call notification remains visible in the background, Mute updates the control and microphone status, and End removes the service. Live transcription and model conversation while backgrounded, actual spoken input and audible replies still need device acceptance. This does not yet connect external agents through HexiGrid Link.

The Android Memory screen supports private notes, revision history, dated agent facts and versioned skills. The phone model can use current owner notes while the vault is unlocked. Controls that require a running host are labeled in the app.

## Status

Earlier debug builds passed a phone navigation check, a synthetic Android key vault round trip and a foreground call service check. For current evidence and the remaining live account checks, see [Android alpha handoff](../docs/ANDROID-ALPHA-CHECKLIST.md).

A separate empty Android 16 emulator was used to create a disposable passcode, enter the app, reinstall the updated APK, and unlock the same workspace. The Home screen was visually inspected at phone and simulated tablet sizes; this is not full tablet or real-device acceptance.

## Upstream

The Android shell uses Capacitor 8.6.0 (MIT): https://github.com/ionic-team/capacitor. The existing HexiGrid browser runtime remains the application implementation. Android-specific integrations must respect the existing permissions and policy boundaries.

Provider transport review: Capacitor's built-in HTTP API (8.6.0, MIT; https://capacitorjs.com/docs/apis/http) supports native requests and redirect controls, but its documented request API does not expose cancellation. Android model requests use a small HTTPS adapter with cancellation, bounded response size, timeouts, and redirects disabled; the remaining browser networking remains unchanged. Native behavior still requires device verification.
