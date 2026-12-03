package app.hexigrid.mobile;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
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
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!CallSessionService.ACTION_EVENT.equals(intent.getAction())) return;
            JSObject event = new JSObject();
            event.put("action", intent.getStringExtra("action"));
            event.put("muted", intent.getBooleanExtra(CallSessionService.EXTRA_MUTED, false));
            notifyListeners("callAction", event);
        }
    };

    @Override public void load() {
        IntentFilter filter = new IntentFilter(CallSessionService.ACTION_EVENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(receiver, filter);
        }
    }

    @PluginMethod public synchronized void start(PluginCall call) {
        String agentName = call.getString("agentName", "Agent");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            JSObject result = state(false);
            result.put("backgroundSupported", false);
            call.resolve(result);
            return;
        }
        if (CallSessionService.isActive()) {
            send(CallSessionService.ACTION_UPDATE, agentName, call.getBoolean("muted", false));
            resolveState(call, true);
            return;
        }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            call.reject("Allow microphone access before starting a call.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && getPermissionState("notifications") == PermissionState.PROMPT) {
            if (pendingStart != null) { call.reject("A call notification permission request is already open."); return; }
            pendingStart = call;
            requestPermissionForAlias("notifications", call, "notificationPermissionResult");
            return;
        }
        begin(call, agentName);
    }

    @PermissionCallback private synchronized void notificationPermissionResult(PluginCall call) {
        if (pendingStart != call) return;
        pendingStart = null;
        // Calls still work if notifications are declined; Android keeps the FGS visible in its task manager.
        begin(call, call.getString("agentName", "Agent"));
    }

    private void begin(PluginCall call, String agentName) {
        try {
            send(CallSessionService.ACTION_START, agentName, false);
            resolveState(call, true);
        } catch (RuntimeException error) {
            call.reject("Android could not keep this call active in the background.");
        }
    }

    private void send(String action, String agentName, boolean muted) {
        Intent intent = CallSessionService.command(getContext(), action)
            .putExtra(CallSessionService.EXTRA_AGENT, agentName)
            .putExtra(CallSessionService.EXTRA_MUTED, muted);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallSessionService.ACTION_START.equals(action)) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }
    }

    @PluginMethod public void update(PluginCall call) {
        if (!CallSessionService.isActive()) { call.resolve(state(false)); return; }
        try {
            send(CallSessionService.ACTION_UPDATE, call.getString("agentName", "Agent"), call.getBoolean("muted", false));
            call.resolve(state(true));
        } catch (RuntimeException error) { call.reject("The active call notification could not be updated."); }
    }

    @PluginMethod public void stop(PluginCall call) {
        if (pendingStart != null) { pendingStart.reject("The call was ended before it started."); pendingStart = null; }
        try { getContext().stopService(CallSessionService.command(getContext(), CallSessionService.ACTION_END)); }
        catch (RuntimeException ignored) { /* The call is already stopped. */ }
        call.resolve(state(false));
    }

    @PluginMethod public void status(PluginCall call) { call.resolve(state(CallSessionService.isActive())); }

    private void resolveState(PluginCall call, boolean active) {
        JSObject result = state(active);
        result.put("backgroundSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
            result.put("notificationsAllowed", getPermissionState("notifications") == PermissionState.GRANTED);
        else result.put("notificationsAllowed", true);
        call.resolve(result);
    }

    private JSObject state(boolean active) {
        JSObject result = new JSObject();
        result.put("active", active);
        result.put("muted", CallSessionService.isMuted());
        return result;
    }

    @Override protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(receiver); } catch (IllegalArgumentException ignored) { }
        super.handleOnDestroy();
    }
}
