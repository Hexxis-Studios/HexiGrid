package app.hexigrid.mobile;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "HexiProviderKey")
public class ProviderKeyPlugin extends Plugin {
    private static final String ALIAS = "hexigrid-provider-keys-v1";
    private SharedPreferences prefs() { return getContext().getSharedPreferences("hexigrid-provider-keys", 0); }
    private boolean valid(String ref) { return ref.matches("provider-[a-zA-Z0-9-]{1,80}"); }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (!store.containsAlias(ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }

    @PluginMethod public synchronized void put(PluginCall call) {
        String ref = call.getString("ref", ""); String value = call.getString("value", "");
        if (!valid(ref) || value.isEmpty() || value.length() > 4000) { call.reject("Invalid provider key."); return; }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(ref.getBytes(StandardCharsets.UTF_8));
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)); byte[] iv = cipher.getIV();
            byte[] payload = Arrays.copyOf(iv, iv.length + encrypted.length); System.arraycopy(encrypted, 0, payload, iv.length, encrypted.length);
            if (!prefs().edit().putString(ref, Base64.encodeToString(payload, Base64.NO_WRAP)).commit()) throw new Exception();
            call.resolve();
        } catch (Exception error) { call.reject("Android could not protect this provider key."); }
    }

    @PluginMethod public synchronized void get(PluginCall call) {
        String ref = call.getString("ref", "");
        if (!valid(ref)) { call.reject("Invalid provider key reference."); return; }
        String stored = prefs().getString(ref, null);
        if (stored == null) { call.reject("This provider key is unavailable. Add it again in Connections."); return; }
        try {
            byte[] payload = Base64.decode(stored, Base64.NO_WRAP);
            if (payload.length < 29) throw new Exception();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, payload, 0, 12));
            cipher.updateAAD(ref.getBytes(StandardCharsets.UTF_8));
            JSObject result = new JSObject(); result.put("value", new String(cipher.doFinal(payload, 12, payload.length - 12), StandardCharsets.UTF_8)); call.resolve(result);
        } catch (Exception error) { call.reject("This provider key cannot be unlocked. Add it again in Connections."); }
    }

    @PluginMethod public synchronized void remove(PluginCall call) {
        String ref = call.getString("ref", "");
        if (!valid(ref)) { call.reject("Invalid provider key reference."); return; }
        if (!prefs().edit().remove(ref).commit()) { call.reject("Android could not remove this provider key."); return; }
        call.resolve();
    }
}
