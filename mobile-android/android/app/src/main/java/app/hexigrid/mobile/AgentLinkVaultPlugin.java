package app.hexigrid.mobile;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.JSObject;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

/** Stores only the phone-owned Agent Link protocol state, protected by Android Keystore. */
@CapacitorPlugin(name = "HexiAgentLinkVault")
public final class AgentLinkVaultPlugin extends Plugin {
    private static final String ALIAS = "hexigrid-agent-link-state-v1";
    private static final String PREFS = "hexigrid-agent-link-state-v1";
    private static final String STATE_KEY = "sealed-state";
    private static final byte[] AAD = "hexigrid-agent-link-state-v1".getBytes(StandardCharsets.UTF_8);
    private static final int MAX_BYTES = 512 * 1024;

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, 0); }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(ALIAS)) {
            if (!create) return null;
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }

    private static void validate(JSONObject state) throws Exception {
        Object invites = state.opt("agentLinkInvites");
        Object links = state.opt("agentLinks");
        if ((invites != null && !(invites instanceof JSONArray)) || (links != null && !(links instanceof JSONArray))) {
            throw new IllegalArgumentException("Invalid phone-owned Agent Link state.");
        }
    }

    @PluginMethod public synchronized void load(PluginCall call) {
        String saved = prefs().getString(STATE_KEY, null);
        JSObject result = new JSObject();
        if (saved == null) { result.put("state", new JSObject()); call.resolve(result); return; }
        try {
            byte[] payload = Base64.decode(saved, Base64.NO_WRAP);
            if (payload.length < 29 || payload.length > MAX_BYTES + 28) throw new Exception();
            SecretKey secretKey = key(false);
            if (secretKey == null) throw new Exception();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(128, payload, 0, 12));
            cipher.updateAAD(AAD);
            byte[] plaintext = cipher.doFinal(payload, 12, payload.length - 12);
            if (plaintext.length > MAX_BYTES) throw new Exception();
            JSONObject state = new JSONObject(new String(plaintext, StandardCharsets.UTF_8));
            validate(state);
            result.put("state", JSObject.fromJSONObject(state));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Saved phone Link data cannot be unlocked. Clear this Link setup and pair again.");
        }
    }

    @PluginMethod public synchronized void save(PluginCall call) {
        JSObject state = call.getObject("state");
        if (state == null) { call.reject("Phone Link state is required."); return; }
        try {
            validate(state);
            byte[] plaintext = state.toString().getBytes(StandardCharsets.UTF_8);
            if (plaintext.length > MAX_BYTES) { call.reject("Phone Link state exceeds the 512 KiB safety limit."); return; }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(AAD);
            byte[] encrypted = cipher.doFinal(plaintext);
            byte[] payload = Arrays.copyOf(cipher.getIV(), cipher.getIV().length + encrypted.length);
            System.arraycopy(encrypted, 0, payload, cipher.getIV().length, encrypted.length);
            if (!prefs().edit().putString(STATE_KEY, Base64.encodeToString(payload, Base64.NO_WRAP)).commit()) throw new Exception();
            call.resolve();
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
        } catch (Exception error) {
            call.reject("Android could not protect phone Link data.");
        }
    }

    @PluginMethod public synchronized void clear(PluginCall call) {
        try {
            if (!prefs().edit().remove(STATE_KEY).commit()) throw new Exception();
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS);
            call.resolve();
        } catch (Exception error) { call.reject("Android could not clear phone Link data."); }
    }
}
