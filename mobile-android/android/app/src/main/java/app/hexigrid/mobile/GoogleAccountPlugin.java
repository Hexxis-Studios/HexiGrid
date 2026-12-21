package app.hexigrid.mobile;

import android.accounts.Account;
import android.app.Activity;
import android.app.PendingIntent;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.firebase.FirebaseApp;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.GoogleAuthProvider;
import java.util.Collections;
import org.json.JSONObject;
import android.util.Base64;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

@CapacitorPlugin(name = "HexiGoogleAccount")
public final class GoogleAccountPlugin extends Plugin {
    private static final Scope DRIVE_APP_DATA = new Scope("https://www.googleapis.com/auth/drive.appdata");
    private static final Scope GMAIL_SEND = new Scope("https://www.googleapis.com/auth/gmail.send");
    private static final String WORKSPACE_PIN = "workspace-pin-v1";
    private ActivityResultLauncher<IntentSenderRequest> consentLauncher;
    private PluginCall pendingConsent;
    private String pendingUid;
    private String pendingEmail;
    private Scope pendingScope;

    @Override public void load() {
        consentLauncher = getActivity().getActivityResultRegistry().register(
                "hexigrid-google-drive-consent", new ActivityResultContracts.StartIntentSenderForResult(), this::onConsentResult);
    }

    private String clientId() {
        var context = getContext();
        int id = context.getResources().getIdentifier("default_web_client_id", "string", context.getPackageName());
        return id == 0 ? "" : context.getString(id);
    }

    private FirebaseAuth auth() {
        if (clientId().trim().isEmpty()) return null;
        var apps = FirebaseApp.getApps(getContext());
        for (FirebaseApp app : apps) {
            if (FirebaseApp.DEFAULT_APP_NAME.equals(app.getName()) && "hexigrid".equals(app.getOptions().getProjectId())) {
                return FirebaseAuth.getInstance(app);
            }
        }
        return null;
    }

    private FirebaseUser googleUser(FirebaseAuth auth) {
        var user = auth == null ? null : auth.getCurrentUser();
        if (user == null || !user.isEmailVerified() || user.getEmail() == null) return null;
        return user.getProviderData().stream().anyMatch(source -> "google.com".equals(source.getProviderId())) ? user : null;
    }

    private JSObject statusOf(FirebaseAuth auth) {
        var result = new JSObject();
        result.put("available", auth != null);
        var user = googleUser(auth);
        if (user == null) {
            result.put("account", JSONObject.NULL);
        } else {
            var account = new JSObject();
            account.put("uid", user.getUid());
            account.put("email", user.getEmail());
            account.put("displayName", user.getDisplayName());
            result.put("account", account);
        }
        return result;
    }

    @PluginMethod public void status(PluginCall call) { call.resolve(statusOf(auth())); }

    @PluginMethod public void idToken(PluginCall call) {
        FirebaseUser user = googleUser(auth());
        String uid = call.getString("uid", "");
        if (user == null || !uid.equals(user.getUid())) { call.reject("The Google account changed."); return; }
        user.getIdToken(false).addOnSuccessListener(result -> {
            FirebaseUser current = googleUser(auth());
            String token = result.getToken();
            if (current == null || !uid.equals(current.getUid()) || token == null) { call.reject("Google sign-in expired."); return; }
            var response = new JSObject();
            response.put("token", token);
            call.resolve(response);
        }).addOnFailureListener(error -> call.reject("Google sign-in could not be renewed."));
    }

    @PluginMethod public synchronized void workspaceKey(PluginCall call) {
        FirebaseAuth auth = auth();
        FirebaseUser user = googleUser(auth);
        if (user == null) { call.reject("Continue with Google before unlocking this workspace."); return; }
        String uid = user.getUid();
        if (!uid.equals(call.getString("uid", ""))) { call.reject("The Google account changed. Sign in again."); return; }
        String pin = call.getString("pin", "");
        if (Boolean.TRUE.equals(call.getBoolean("personal"))) {
            try {
                String ref = "workspace-personal-v1-" + Base64.encodeToString(
                    MessageDigest.getInstance("SHA-256").digest(uid.getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                    Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
                String key = ProviderKeyPlugin.readProtected(getContext(), ref);
                if (key == null && Boolean.TRUE.equals(call.getBoolean("create"))) {
                    byte[] secret = new byte[32];
                    new SecureRandom().nextBytes(secret);
                    key = Base64.encodeToString(secret, Base64.NO_WRAP);
                    ProviderKeyPlugin.storeProtected(getContext(), ref, key);
                }
                FirebaseUser current = googleUser(auth);
                if (key == null || current == null || !uid.equals(current.getUid())) {
                    call.reject("Could not open this account on this device. Sign in again.");
                    return;
                }
                JSObject result = new JSObject();
                result.put("key", key);
                call.resolve(result);
            } catch (Exception error) { call.reject("Android could not open the protected workspace key."); }
            return;
        }
        if (!pin.matches("[0-9]{4,12}")) { call.reject("Use a PIN of 4 to 12 digits."); return; }
        var context = getContext();
        var attempts = context.getSharedPreferences("hexigrid-workspace-pin-attempts", 0);
        try {
            long now = System.currentTimeMillis();
            long blockedUntil = attempts.getLong("blockedUntil", 0);
            if (blockedUntil > now) { call.reject("Too many attempts. Wait before trying the PIN again."); return; }
            String ref = WORKSPACE_PIN + "-" + Base64.encodeToString(
                MessageDigest.getInstance("SHA-256").digest(uid.getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            boolean create = Boolean.TRUE.equals(call.getBoolean("create"));
            String saved = ProviderKeyPlugin.readProtected(context, ref);
            if (saved == null && !create) saved = ProviderKeyPlugin.readProtected(context, WORKSPACE_PIN);
            JSONObject entry;
            if (saved == null) {
                if (!create) { call.reject("This phone has no lock PIN."); return; }
                SecureRandom random = new SecureRandom();
                byte[] salt = new byte[16];
                byte[] secret = new byte[32];
                random.nextBytes(salt);
                random.nextBytes(secret);
                entry = new JSONObject().put("uid", uid).put("secret", Base64.encodeToString(secret, Base64.NO_WRAP))
                    .put("salt", Base64.encodeToString(salt, Base64.NO_WRAP))
                    .put("hash", Base64.encodeToString(pinHash(pin, salt), Base64.NO_WRAP));
                ProviderKeyPlugin.storeProtected(context, ref, entry.toString());
            } else {
                entry = new JSONObject(saved);
                if (!uid.equals(entry.getString("uid"))) { call.reject("Choose the Google account linked to this phone workspace."); return; }
                byte[] actual = pinHash(pin, Base64.decode(entry.getString("salt"), Base64.NO_WRAP));
                if (!MessageDigest.isEqual(actual, Base64.decode(entry.getString("hash"), Base64.NO_WRAP))) {
                    int count = (blockedUntil > 0 ? 0 : attempts.getInt("count", 0)) + 1;
                    if (!attempts.edit().putInt("count", count).putLong("blockedUntil", count >= 5 ? now + 60_000 : 0).commit()) throw new IllegalStateException();
                    call.reject("That PIN is not correct.");
                    return;
                }
            }
            FirebaseUser current = googleUser(auth);
            if (current == null || !uid.equals(current.getUid())) { call.reject("The Google account changed. Sign in again."); return; }
            attempts.edit().clear().commit();
            JSObject unlocked = new JSObject();
            unlocked.put("key", entry.getString("secret"));
            call.resolve(unlocked);
        } catch (Exception error) { call.reject("Android could not unlock this phone’s protected workspace key."); }
    }

    private static byte[] pinHash(String pin, byte[] salt) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(pin.toCharArray(), salt, 120_000, 256);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        finally { spec.clearPassword(); }
    }

    @PluginMethod public void signIn(PluginCall call) {
        var auth = auth();
        if (auth == null) { call.reject("Google sign-in is unavailable in this Android build."); return; }
        var activity = getActivity();
        activity.runOnUiThread(() -> {
            var option = new GetSignInWithGoogleOption.Builder(clientId()).build();
            var request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
            CredentialManager.create(activity).getCredentialAsync(activity, request, null, ContextCompat.getMainExecutor(activity),
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override public void onResult(GetCredentialResponse result) {
                            var credential = result.getCredential();
                            if (!(credential instanceof CustomCredential custom) ||
                                    !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                                call.reject("Google did not return a supported sign-in credential.");
                                return;
                            }
                            try {
                                var token = GoogleIdTokenCredential.createFrom(custom.getData()).getIdToken();
                                auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null))
                                        .addOnSuccessListener(ignored -> {
                                            if (googleUser(auth) == null) { auth.signOut(); call.reject("Google could not verify this account."); }
                                            else call.resolve(statusOf(auth));
                                        })
                                        .addOnFailureListener(error -> call.reject("Google could not sign in to HexiGrid. Try again."));
                            } catch (Exception error) { call.reject("Google returned an invalid sign-in credential."); }
                        }

                        @Override public void onError(GetCredentialException error) {
                            call.reject(error instanceof NoCredentialException
                                ? "No Google account is available. Add one in Android Settings or use a local passcode."
                                : "Google sign-in was cancelled or unavailable.");
                        }
                    });
        });
    }

    @PluginMethod public void authorizeDrive(PluginCall call) {
        authorizeScope(call, DRIVE_APP_DATA);
    }

    @PluginMethod public void authorizeGmail(PluginCall call) {
        authorizeScope(call, GMAIL_SEND);
    }

    private String serviceName(Scope scope) {
        return GMAIL_SEND.equals(scope) ? "Gmail" : "Google Drive";
    }

    private void authorizeScope(PluginCall call, Scope scope) {
        String service = serviceName(scope);
        String uid = call.getString("uid", "");
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        getActivity().runOnUiThread(() -> {
            FirebaseUser user = googleUser(auth());
            if (user == null || !user.getUid().equals(uid)) { call.reject(GMAIL_SEND.equals(scope) ? "Sign in with the Google account used to send mail." : "Sign in with the Google account linked to this workspace."); return; }
            if (pendingConsent != null) { call.reject("Finish the " + serviceName(pendingScope) + " request already open."); return; }
            String email = user.getEmail();
            var request = AuthorizationRequest.builder()
                    .setAccount(new Account(email, "com.google"))
                    .setRequestedScopes(Collections.singletonList(scope))
                    .setOptOutIncludingGrantedScopes(true)
                    .build();
            Identity.getAuthorizationClient(getActivity()).authorize(request)
                    .addOnSuccessListener(result -> {
                        var current = googleUser(auth());
                        if (current == null || !uid.equals(current.getUid()) || !email.equals(current.getEmail())) { call.reject("The Google account changed."); return; }
                        if (!result.hasResolution()) { finishAuthorization(call, uid, email, scope, result); return; }
                        if (!interactive) {
                            if (GMAIL_SEND.equals(scope)) call.reject("Gmail needs approval to send mail.", "GOOGLE_GMAIL_CONSENT_REQUIRED");
                            else call.reject("Google Drive needs approval. Choose Retry workspace sync in Connections → Google Drive.", "GOOGLE_DRIVE_CONSENT_REQUIRED");
                            return;
                        }
                        PendingIntent resolution = result.getPendingIntent();
                        if (resolution == null || pendingConsent != null) { call.reject(service + " consent is unavailable."); return; }
                        pendingConsent = call;
                        pendingUid = uid;
                        pendingEmail = email;
                        pendingScope = scope;
                        try { consentLauncher.launch(new IntentSenderRequest.Builder(resolution.getIntentSender()).build()); }
                        catch (RuntimeException error) { clearPendingConsent(); call.reject(service + " consent could not open."); }
                    })
                    .addOnFailureListener(error -> call.reject(service + " authorization is unavailable. Try again."));
        });
    }

    private void clearPendingConsent() {
        pendingConsent = null;
        pendingUid = null;
        pendingEmail = null;
        pendingScope = null;
    }

    private void onConsentResult(ActivityResult result) {
        PluginCall call = pendingConsent;
        String uid = pendingUid;
        String email = pendingEmail;
        Scope scope = pendingScope;
        clearPendingConsent();
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) { call.reject(serviceName(scope) + " access was not approved."); return; }
        try {
            finishAuthorization(call, uid, email, scope, Identity.getAuthorizationClient(getActivity()).getAuthorizationResultFromIntent(result.getData()));
        } catch (ApiException error) { call.reject(serviceName(scope) + " consent did not complete."); }
    }

    private void finishAuthorization(PluginCall call, String uid, String email, Scope scope, AuthorizationResult result) {
        var user = googleUser(auth());
        String token = result.getAccessToken();
        if (user == null || !user.getUid().equals(uid) || !email.equals(user.getEmail()) || token == null || token.trim().isEmpty() ||
                !result.getGrantedScopes().contains(scope.getScopeUri())) {
            call.reject(serviceName(scope) + " access does not match the signed-in account or its grant.");
            return;
        }
        var reply = new JSObject();
        reply.put("uid", uid);
        reply.put("accessToken", token);
        call.resolve(reply);
    }

    @PluginMethod public void signOut(PluginCall call) {
        var auth = auth();
        if (auth == null) { call.resolve(); return; }
        var activity = getActivity();
        activity.runOnUiThread(() -> {
            auth.signOut();
            CredentialManager.create(activity).clearCredentialStateAsync(new ClearCredentialStateRequest(), null,
                    ContextCompat.getMainExecutor(activity), new CredentialManagerCallback<Void, ClearCredentialException>() {
                        @Override public void onResult(Void ignored) { call.resolve(); }
                        @Override public void onError(ClearCredentialException ignored) { call.resolve(); }
                    });
        });
    }

    @Override protected void handleOnDestroy() {
        if (pendingConsent != null) pendingConsent.reject(serviceName(pendingScope) + " consent was interrupted.");
        clearPendingConsent();
        if (consentLauncher != null) consentLauncher.unregister();
    }
}
