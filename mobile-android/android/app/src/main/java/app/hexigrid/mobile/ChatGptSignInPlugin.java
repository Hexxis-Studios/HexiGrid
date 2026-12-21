package app.hexigrid.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;

/** Opens the provider consent in the system browser and receives only its loopback callback. */
@CapacitorPlugin(name = "HexiChatGptSignIn")
public final class ChatGptSignInPlugin extends Plugin {
    private static final String CALLBACK = "/auth/chatgpt/callback";
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable expire = this::stop;
    private CompanionLocalServer listener;
    private String state;
    private String received;

    private synchronized void stop() {
        timer.removeCallbacks(expire);
        if (listener != null) listener.close();
        listener = null;
        state = null;
        received = null;
    }

    private String redirect() { return "http://127.0.0.1:" + listener.port() + CALLBACK; }

    @PluginMethod public synchronized void prepare(PluginCall call) {
        stop();
        try {
            var prefs = getContext().getSharedPreferences("hexigrid-chatgpt", 0);
            String host = prefs.getString("host", "");
            if (host.isEmpty()) {
                host = "urn:uuid:" + UUID.randomUUID();
                if (!prefs.edit().putString("host", host).commit()) throw new IllegalStateException();
            }
            listener = new CompanionLocalServer(target -> capture(target));
            // Keep the callback available for the full sign-in window in public/chatgpt-plan.mjs.
            timer.postDelayed(expire, 15 * 60_000L);
            JSObject result = new JSObject();
            result.put("callback", redirect());
            result.put("hostId", host);
            call.resolve(result);
        } catch (Exception error) { stop(); call.reject("Unable to prepare this device for ChatGPT sign-in."); }
    }

    @PluginMethod public synchronized void open(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (listener == null || state != null || !"https".equals(url.getScheme()) || !"auth.openai.com".equals(url.getEncodedAuthority()) ||
            !"/api/accounts/authorize".equals(url.getPath()) || !redirect().equals(url.getQueryParameter("redirect_uri"))) {
            call.reject("Invalid ChatGPT authorization."); return;
        }
        String expected = url.getQueryParameter("state");
        if (expected == null || !expected.matches("[A-Za-z0-9_-]{43}")) { call.reject("Invalid ChatGPT authorization state."); return; }
        state = expected;
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url));
            call.resolve();
        } catch (Exception error) { stop(); call.reject("Could not open the system browser for ChatGPT sign-in."); }
    }

    private synchronized boolean capture(String target) {
        if (listener == null || state == null || received != null || !target.startsWith(CALLBACK + "?")) return false;
        String returned = "http://127.0.0.1:" + listener.port() + target;
        Uri uri = Uri.parse(returned);
        if (!state.equals(uri.getQueryParameter("state"))) return false;
        received = returned;
        return true;
    }

    @PluginMethod public synchronized void poll(PluginCall call) {
        JSObject result = new JSObject();
        if (received != null) { result.put("callback", received); stop(); }
        else if (listener == null) { call.reject("ChatGPT sign-in expired. Try again."); return; }
        call.resolve(result);
    }

    @PluginMethod public void cancel(PluginCall call) { stop(); call.resolve(); }

    @Override protected void handleOnDestroy() { stop(); super.handleOnDestroy(); }
}
