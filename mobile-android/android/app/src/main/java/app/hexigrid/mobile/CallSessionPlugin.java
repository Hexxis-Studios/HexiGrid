package app.hexigrid.mobile;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "HexiCallSession", permissions = @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }))
public final class CallSessionPlugin extends Plugin {
    private PluginCall pendingStart;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!CallSessionService.ACTION_EVENT.equals(intent.getAction())) return;
            String action = intent.getStringExtra("action");
            String id = intent.getStringExtra(CallSessionService.EXTRA_SESSION);
            if ("started".equals(action) || "failed".equals(action)) {
                completeStart(id, "started".equals(action));
                return;
            }
            JSObject event = new JSObject();
            event.put("action", action);
            event.put("sessionId", id);
            event.put("muted", intent.getBooleanExtra(CallSessionService.EXTRA_MUTED, false));
            notifyListeners("callAction", event);
        }
    };

    @Override public void load() {
        IntentFilter filter = new IntentFilter(CallSessionService.ACTION_EVENT);
        ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @PluginMethod public synchronized void start(PluginCall call) {
        String id = call.getString("sessionId", "");
        if (!id.matches("[A-Za-z0-9-]{8,80}")) { call.reject("This call is missing its session ID."); return; }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            JSObject result = state();
            result.put("backgroundSupported", false);
            call.resolve(result);
            return;
        }
        if (!CallSessionService.activeSession().isEmpty()) {
            if (!CallSessionService.activeSession().equals(id)) { call.reject("End the current call first."); return; }
            resolveState(call);
            return;
        }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            call.reject("Allow microphone access before starting a call.");
            return;
        }
        if (pendingStart != null) { call.reject("A call is already starting."); return; }
        pendingStart = call;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "notificationPermissionResult");
            return;
        }
        begin(call);
    }

    @PermissionCallback private synchronized void notificationPermissionResult(PluginCall call) {
        if (pendingStart != call) return;
        // Calls still work if notifications are declined; Android keeps the FGS visible in its task manager.
        begin(call);
    }

    private void begin(PluginCall call) {
        String id = call.getString("sessionId", "");
        CallSessionService.requestStart(id);
        try {
            send(CallSessionService.ACTION_START, id, call.getString("agentName", "Agent"), call.getBoolean("muted", false));
            main.postDelayed(() -> completeStart(id, CallSessionService.activeSession().equals(id)), 4_000);
        } catch (RuntimeException error) {
            completeStart(id, false);
        }
    }

    private synchronized void completeStart(String id, boolean started) {
        PluginCall call = pendingStart;
        if (call == null || !call.getString("sessionId", "").equals(id)) return;
        pendingStart = null;
        CallSessionService.cancelStart(id);
        if (started && CallSessionService.activeSession().equals(id)) {
            boolean requestedMute = call.getBoolean("muted", false);
            if (requestedMute != CallSessionService.isMuted()) {
                try { send(CallSessionService.ACTION_UPDATE, id, call.getString("agentName", "Agent"), requestedMute); }
                catch (RuntimeException ignored) { }
            }
            resolveState(call);
        } else call.reject("Android could not keep this call active in the background.");
    }

    private void send(String action, String id, String agentName, boolean muted) {
        Intent intent = CallSessionService.command(getContext(), action)
            .putExtra(CallSessionService.EXTRA_SESSION, id)
            .putExtra(CallSessionService.EXTRA_AGENT, agentName)
            .putExtra(CallSessionService.EXTRA_MUTED, muted);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallSessionService.ACTION_START.equals(action)) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }
    }

    @PluginMethod public synchronized void update(PluginCall call) {
        String id = call.getString("sessionId", "");
        if (pendingStart != null && pendingStart.getString("sessionId", "").equals(id)) {
            pendingStart.getData().put("muted", call.getBoolean("muted", false));
        }
        if (id.isEmpty() || !CallSessionService.activeSession().equals(id)) { call.resolve(state()); return; }
        try {
            send(CallSessionService.ACTION_UPDATE, id, call.getString("agentName", "Agent"), call.getBoolean("muted", false));
            call.resolve(state());
        } catch (RuntimeException error) { call.reject("The active call notification could not be updated."); }
    }

    @PluginMethod public synchronized void stop(PluginCall call) {
        String id = call.getString("sessionId", "");
        if (pendingStart != null && (id.isEmpty() || id.equals(pendingStart.getString("sessionId", "")))) {
            CallSessionService.cancelStart(pendingStart.getString("sessionId", ""));
            SpeechPlugin.stopCallRecognition();
            pendingStart.reject("The call was ended before it started.");
            pendingStart = null;
        }
        String active = CallSessionService.activeSession();
        if (!active.isEmpty() && (id.isEmpty() || active.equals(id))) {
            SpeechPlugin.stopCallRecognition();
            try { getContext().stopService(CallSessionService.command(getContext(), CallSessionService.ACTION_END)); }
            catch (RuntimeException error) { call.reject("Android could not end this call."); return; }
        }
        call.resolve();
    }

    @PluginMethod public void status(PluginCall call) { call.resolve(state()); }

    private void resolveState(PluginCall call) {
        JSObject result = state();
        result.put("backgroundSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
            result.put("notificationsAllowed", getPermissionState("notifications") == PermissionState.GRANTED);
        else result.put("notificationsAllowed", true);
        call.resolve(result);
    }

    private JSObject state() {
        String id = CallSessionService.activeSession();
        JSObject result = new JSObject();
        result.put("active", !id.isEmpty());
        result.put("sessionId", id);
        result.put("muted", CallSessionService.isMuted());
        return result;
    }

    @Override protected void handleOnDestroy() {
        if (pendingStart != null) CallSessionService.cancelStart(pendingStart.getString("sessionId", ""));
        pendingStart = null;
        main.removeCallbacksAndMessages(null);
        try { getContext().unregisterReceiver(receiver); } catch (IllegalArgumentException ignored) { }
        super.handleOnDestroy();
    }
}
