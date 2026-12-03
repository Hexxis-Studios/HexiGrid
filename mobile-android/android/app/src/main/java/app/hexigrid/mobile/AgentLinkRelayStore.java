package app.hexigrid.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Keystore-encrypted identity used only by the phone-owned Agent Link relay. */
final class AgentLinkRelayStore {
    private static final String PREFS = "hexigrid-agent-link-relay-v1";
    private static final String ALIAS = "hexigrid-agent-link-relay-v1";
    private static final String CONFIG = "sealed-config";
    private static final byte[] AAD = "hexigrid-agent-link-relay-v1".getBytes(StandardCharsets.UTF_8);

    private AgentLinkRelayStore() {}

    static JSONObject read(Context context) throws Exception {
        String sealed = prefs(context).getString(CONFIG, null);
        if (sealed == null) return null;
        byte[] payload = Base64.decode(sealed, Base64.NO_WRAP);
        if (payload.length < 29 || payload.length > 4096) throw new IllegalStateException("Saved phone Link identity is invalid.");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, payload, 0, 12));
        cipher.updateAAD(AAD);
        return new JSONObject(new String(cipher.doFinal(payload, 12, payload.length - 12), StandardCharsets.UTF_8));
    }

    static void save(Context context, String relayUrl, String deviceId, String deviceKey) throws Exception {
        String origin = validateOrigin(relayUrl);
        if (deviceId == null || !deviceId.matches("device-[a-fA-F0-9-]{36}")) throw new IllegalArgumentException("Phone Link device ID is invalid.");
        if (deviceKey == null || !deviceKey.matches("[A-Za-z0-9_-]{40,50}")) throw new IllegalArgumentException("Phone Link device key is invalid.");
        byte[] plaintext = new JSONObject().put("relayUrl", origin).put("deviceId", deviceId).put("deviceKey", deviceKey).toString().getBytes(StandardCharsets.UTF_8);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(AAD);
        byte[] encrypted = cipher.doFinal(plaintext);
        byte[] payload = Arrays.copyOf(cipher.getIV(), cipher.getIV().length + encrypted.length);
        System.arraycopy(encrypted, 0, payload, cipher.getIV().length, encrypted.length);
        if (!prefs(context).edit().putString(CONFIG, Base64.encodeToString(payload, Base64.NO_WRAP)).putBoolean("enabled", true).commit()) {
            throw new IllegalStateException("Phone Link identity could not be saved.");
        }
    }

    static boolean enabled(Context context) { return prefs(context).getBoolean("enabled", false); }
    static void setEnabled(Context context, boolean enabled) {
        if (!prefs(context).edit().putBoolean("enabled", enabled).commit()) throw new IllegalStateException("Phone Link setting could not be saved.");
    }

    private static SharedPreferences prefs(Context context) { return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(ALIAS)) {
            if (!create) throw new IllegalStateException("Saved phone Link identity cannot be unlocked.");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }

    private static String validateOrigin(String value) throws Exception {
        URI uri = URI.create(value == null ? "" : value.trim());
        boolean localHttp = "http".equalsIgnoreCase(uri.getScheme()) && ("127.0.0.1".equals(uri.getHost()) || "localhost".equalsIgnoreCase(uri.getHost()));
        if (!("https".equalsIgnoreCase(uri.getScheme()) || localHttp) || uri.getHost() == null || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null || (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) {
            throw new IllegalArgumentException("Use a secure HTTPS relay address. HTTP is allowed only for local phone testing.");
        }
        int port = uri.getPort();
        return uri.getScheme().toLowerCase() + "://" + uri.getHost().toLowerCase() + (port < 0 ? "" : ":" + port);
    }
}
