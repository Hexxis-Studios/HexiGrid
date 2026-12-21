package app.hexigrid.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.security.SecureRandom;
import android.util.Base64;
import org.json.JSONObject;

/** Capacitor bridge for the phone-owned Agent Link foreground relay. */
@CapacitorPlugin(name = "HexiAgentLinkRelay")
public final class AgentLinkRelayPlugin extends Plugin {
    private static final ExecutorService requests = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "hexigrid-agent-link-plugin"); thread.setDaemon(true); return thread;
    });
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!AgentLinkRelayService.ACTION_EVENT.equals(intent.getAction())) return;
            JSObject event = new JSObject();
            event.put("kind", intent.getStringExtra("kind"));
            if ("localRequest".equals(intent.getStringExtra("kind"))) {
                event.put("id", intent.getStringExtra("id")); event.put("method", intent.getStringExtra("method")); event.put("path", intent.getStringExtra("path"));
                event.put("authorization", intent.getStringExtra("authorization")); event.put("body", intent.getStringExtra("body")); event.put("deviceId", intent.getStringExtra("deviceId"));
                if (!hasListeners("localRequest")) return;
                notifyListeners("localRequest", event);
                if (isOrderedBroadcast()) setResultCode(android.app.Activity.RESULT_OK);
                return;
            }
            event.put("status", intent.getStringExtra("status"));
            if (AgentLinkRelayService.isLocalMode()) event.put("mode", "local");
            event.put("detail", intent.getStringExtra("detail"));
            event.put("deviceId", intent.getStringExtra("deviceId"));
            event.put("relayUrl", intent.getStringExtra("relayUrl"));
            event.put("loginUrl", intent.getStringExtra("loginUrl"));
            String message = intent.getStringExtra("message");
            if (message != null) try { event.put("message", new JSONObject(message)); } catch (Exception ignored) { return; }
            notifyListeners("relayEvent", event);
        }
    };

    @Override public void load() {
        IntentFilter filter = new IntentFilter(AgentLinkRelayService.ACTION_EVENT);
        ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @PluginMethod public synchronized void start(PluginCall call) {
        String relayUrl = call.getString("relayUrl");
        if (relayUrl == null || relayUrl.trim().isEmpty()) { call.reject("Enter the secure phone Link relay address."); return; }
        String deviceId;
        String deviceKey;
        try {
            JSONObject saved = AgentLinkRelayStore.read(getContext());
            if (saved == null) {
                byte[] random = new byte[32]; new SecureRandom().nextBytes(random);
                deviceId = "device-" + java.util.UUID.randomUUID();
                deviceKey = Base64.encodeToString(random, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            } else {
                deviceId = saved.getString("deviceId"); deviceKey = saved.getString("deviceKey");
                if (!relayUrl.trim().replaceAll("/+$", "").equals(saved.getString("relayUrl"))) {
                    call.reject("This phone is already paired to a different relay. Revoke its Links before changing the relay."); return;
                }
            }
        } catch (Exception error) { call.reject("Saved phone Link identity cannot be unlocked."); return; }
        Intent command = AgentLinkRelayService.command(getContext(), AgentLinkRelayService.ACTION_START)
            .putExtra(AgentLinkRelayService.EXTRA_URL, relayUrl)
            .putExtra(AgentLinkRelayService.EXTRA_DEVICE_ID, deviceId)
            .putExtra(AgentLinkRelayService.EXTRA_DEVICE_KEY, deviceKey);
        try {
            ContextCompat.startForegroundService(getContext(), command);
            JSObject result = status();
            result.put("enabled", true); result.put("status", "connecting"); result.put("deviceId", deviceId); result.put("relayUrl", relayUrl.trim().replaceAll("/+$", ""));
            call.resolve(result);
        } catch (RuntimeException error) { call.reject("Android could not keep the phone Link active."); }
    }

    @PluginMethod public synchronized void startLocal(PluginCall call) {
        if (!TailnetTunnel.isAvailable(getContext())) {
            call.reject("Phone Link needs the native Android package for this processor (ARM64 or x86-64).");
            return;
        }
        if (AgentLinkRelayService.isLocalMode() && !"error".equals(AgentLinkRelayService.currentStatus())) {
            call.resolve(status()); return;
        }
        if (AgentLinkRelayStore.enabled(getContext())) { call.reject("Stop the current phone relay before switching to the built-in tunnel."); return; }
        String deviceId = getContext().getSharedPreferences("hexigrid-link-local", Context.MODE_PRIVATE).getString("deviceId", "");
        if (deviceId.isEmpty()) {
            deviceId = "device-" + java.util.UUID.randomUUID();
            getContext().getSharedPreferences("hexigrid-link-local", Context.MODE_PRIVATE).edit().putString("deviceId", deviceId).apply();
        }
        final String phoneDeviceId = deviceId;
        try {
            ContextCompat.startForegroundService(getContext(), AgentLinkRelayService.command(getContext(), AgentLinkRelayService.ACTION_LOCAL).putExtra(AgentLinkRelayService.EXTRA_DEVICE_ID, phoneDeviceId));
            JSObject result = new JSObject(); result.put("enabled", true); result.put("connected", false); result.put("status", "connecting"); result.put("deviceId", phoneDeviceId); result.put("relayUrl", ""); result.put("port", 48321); result.put("mode", "local"); call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not start the phone Companion Link listener.");
        }
    }

    @PluginMethod public void localResponse(PluginCall call) {
        JSObject response = call.getObject("response");
        if (response == null) { call.reject("Response missing."); return; }
        if (!AgentLinkRelayService.respondLocal(call.getString("id", ""), response.toString())) { call.reject("Phone Link is stopped."); return; }
        call.resolve();
    }

    @PluginMethod public void stop(PluginCall call) {
        try { getContext().startService(AgentLinkRelayService.command(getContext(), AgentLinkRelayService.ACTION_STOP)); call.resolve(status()); }
        catch (RuntimeException error) { call.reject("Phone Link could not be stopped cleanly."); }
    }

    @PluginMethod public void status(PluginCall call) { call.resolve(status()); }

    @PluginMethod public void send(PluginCall call) {
        JSObject message = call.getObject("message");
        if (message == null || !("relay".equals(message.optString("type")) || "chunk".equals(message.optString("type")))) { call.reject("A signed encrypted Link relay message is required."); return; }
        if (!AgentLinkRelayService.sendMessage(message.toString())) { call.reject("Phone Link is not connected; the message was not sent."); return; }
        JSObject result = new JSObject(); result.put("sent", true); call.resolve(result);
    }

    @PluginMethod public void registerInvite(PluginCall call) { register(call, "/relay/v1/phone/invites", "invite"); }
    @PluginMethod public void registerConnection(PluginCall call) { register(call, "/relay/v1/phone/connections", "connection"); }

    private void register(PluginCall call, String path, String field) {
        JSObject value = call.getObject(field);
        if (value == null) { call.reject("Phone Link registration data is missing."); return; }
        if (AgentLinkRelayService.isLocalMode()) { JSObject result = new JSObject(); result.put("ok", true); call.resolve(result); return; }
        requests.execute(() -> {
            try {
                JSONObject config = AgentLinkRelayStore.read(getContext());
                if (config == null || !AgentLinkRelayStore.enabled(getContext())) throw new IllegalStateException("Start the phone Link before pairing an agent.");
                JSONObject body = new JSONObject().put("deviceId", config.getString("deviceId")).put(field, new JSONObject(value.toString()));
                AgentLinkRelayService.execute(config.getString("relayUrl") + path, "POST", body, config.getString("deviceKey"));
                JSObject result = new JSObject(); result.put("ok", true); call.resolve(result);
            } catch (Exception error) { call.reject(error.getMessage() == null ? "Phone Link registration failed." : error.getMessage()); }
        });
    }

    private JSObject status() {
        JSObject result = new JSObject();
        result.put("localAvailable", TailnetTunnel.isAvailable(getContext()));
        result.put("enabled", AgentLinkRelayService.isEnabled(getContext()) || AgentLinkRelayService.isLocalMode());
        result.put("connected", "connected".equals(AgentLinkRelayService.currentStatus()));
        result.put("status", AgentLinkRelayService.currentStatus());
        result.put("detail", AgentLinkRelayService.currentDetail());
        result.put("deviceId", AgentLinkRelayService.currentDeviceId());
        result.put("relayUrl", AgentLinkRelayService.currentRelayUrl());
        result.put("loginUrl", AgentLinkRelayService.currentLoginUrl());
        if (AgentLinkRelayService.isLocalMode()) { result.put("mode", "local"); result.put("port", 48321); }
        try {
            JSONObject saved = AgentLinkRelayStore.read(getContext());
            if (saved != null) {
                if (result.optString("deviceId", "").isEmpty()) result.put("deviceId", saved.getString("deviceId"));
                if (result.optString("relayUrl", "").isEmpty()) result.put("relayUrl", saved.getString("relayUrl"));
            }
        } catch (Exception ignored) { result.put("identityAvailable", false); }
        return result;
    }

    @Override protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(receiver); } catch (IllegalArgumentException ignored) { }
        super.handleOnDestroy();
    }
}
