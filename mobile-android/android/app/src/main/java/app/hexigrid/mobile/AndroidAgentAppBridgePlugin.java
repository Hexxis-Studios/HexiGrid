package app.hexigrid.mobile;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.provider.Settings;
import android.view.accessibility.AccessibilityManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Opt-in, one-turn connection to the Meta AI app already installed on this phone. */
@CapacitorPlugin(name = "HexiGridAndroidAgentApps")
public final class AndroidAgentAppBridgePlugin extends Plugin {
    private static volatile boolean serviceConnected;
    private final Map<String, PluginCall> calls = new ConcurrentHashMap<>();
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null || !AndroidAgentAppBridgeState.RESULT_ACTION.equals(intent.getAction())) return;
            String id = intent.getStringExtra("requestId");
            PluginCall call = id == null ? null : calls.remove(id);
            if (call == null) return;
            String error = intent.getStringExtra("error");
            if (error != null && !error.isEmpty()) { call.reject(error); return; }
            JSObject result = new JSObject();
            result.put("requestId", id);
            result.put("content", intent.getStringExtra("content"));
            call.resolve(result);
        }
    };

    static void setServiceConnected(boolean connected) { serviceConnected = connected; }

    @Override public void load() {
        IntentFilter filter = new IntentFilter(AndroidAgentAppBridgeState.RESULT_ACTION);
        ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @PluginMethod public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("installed", isInstalled(getContext(), AndroidAgentAppBridgeState.META_AI_PACKAGE));
        result.put("shareSupported", canShareText(getContext()));
        result.put("ilandsInstalled", isInstalled(getContext(), AndroidAgentAppBridgeState.ILANDS_PACKAGE));
        result.put("serviceEnabled", isServiceEnabled(getContext()));
        result.put("serviceConnected", serviceConnected);
        result.put("provider", "Android app bridge");
        call.resolve(result);
    }

    @PluginMethod public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) { call.reject("Android could not open its accessibility settings."); }
    }

    @PluginMethod public void complete(PluginCall call) {
        String id = call.getString("requestId");
        String packageName = call.getString("packageName");
        String prompt = call.getString("prompt");
        if (id == null || !id.matches("[A-Za-z0-9-]{16,80}")) { call.reject("A valid phone-app request ID is required."); return; }
        if (!AndroidAgentAppBridgeState.META_AI_PACKAGE.equals(packageName)) { call.reject("This phone app connection is not supported yet."); return; }
        if (prompt == null || prompt.trim().isEmpty() || prompt.length() > 50_000) { call.reject("The conversation is empty or too long for the installed app."); return; }
        if (!isInstalled(getContext(), packageName)) { call.reject("Install Meta AI on this phone before connecting it."); return; }
        if (!canShareText(getContext())) { call.reject("This version of Meta AI cannot receive a room message from HexiGrid on this phone."); return; }
        if (!serviceConnected) { call.reject("The HexiGrid app conversation service is not running. Enable it in Android Accessibility settings, then try again."); return; }
        if (calls.putIfAbsent(id, call) != null) { call.reject("This phone-app request is already running."); return; }
        try {
            AndroidAgentAppBridgeState.begin(id, packageName, prompt);
        } catch (IllegalStateException error) {
            calls.remove(id, call);
            call.reject(error.getMessage());
            return;
        }
        try {
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .setPackage(packageName)
                .putExtra(Intent.EXTRA_TEXT, prompt)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(send);
            if (!MetaAiAccessibilityService.requestPending()) {
                AndroidAgentAppBridgeState.finish(getContext(), id, "", "The HexiGrid app conversation service disconnected before the reply returned.");
            }
        } catch (RuntimeException error) {
            AndroidAgentAppBridgeState.finish(getContext(), id, "", "Android could not open Meta AI with this message.");
        }
    }

    @PluginMethod public void sendIlandsMessage(PluginCall call) {
        String id = call.getString("requestId");
        String agentName = call.getString("agentName");
        String message = call.getString("message");
        if (id == null || !id.matches("[A-Za-z0-9-]{16,80}")) { call.reject("A valid phone-app request ID is required."); return; }
        if (agentName == null || agentName.trim().isEmpty() || agentName.length() > 120) { call.reject("Choose the paired iLands agent first."); return; }
        if (message == null || message.trim().isEmpty() || message.length() > 16_000) { call.reject("The iLands message is empty or too long."); return; }
        Context context = getContext();
        if (!serviceConnected) { call.reject("The HexiGrid app conversation service is not running. Enable it in Android Accessibility settings, then try again."); return; }
        Intent app = context.getPackageManager().getLaunchIntentForPackage(AndroidAgentAppBridgeState.ILANDS_PACKAGE);
        if (app == null) { call.reject("Android could not open iLands on this phone."); return; }
        if (calls.putIfAbsent(id, call) != null) { call.reject("This phone-app request is already running."); return; }
        try {
            AndroidAgentAppBridgeState.beginIlandsMessage(id, agentName, message);
        } catch (IllegalStateException | IllegalArgumentException error) {
            calls.remove(id, call);
            call.reject(error.getMessage());
            return;
        }
        try {
            app.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(app);
            if (!MetaAiAccessibilityService.requestPending()) {
                AndroidAgentAppBridgeState.finish(context, id, "", "The HexiGrid app conversation service disconnected. Check the queued Link message in HexiGrid.");
            }
        } catch (RuntimeException error) {
            AndroidAgentAppBridgeState.finish(context, id, "", "Android could not open the paired iLands chat.");
        }
    }

    @PluginMethod public void cancel(PluginCall call) {
        String id = call.getString("requestId");
        if (id != null) AndroidAgentAppBridgeState.finish(getContext(), id, "", "This phone-app reply was cancelled.");
        JSObject result = new JSObject(); result.put("cancelled", true); call.resolve(result);
    }

    private static boolean isInstalled(Context context, String packageName) {
        try { ApplicationInfo ignored = context.getPackageManager().getApplicationInfo(packageName, 0); return true; }
        catch (Exception ignored) { return false; }
    }

    private static boolean canShareText(Context context) {
        Intent intent = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .setPackage(AndroidAgentAppBridgeState.META_AI_PACKAGE);
        return intent.resolveActivity(context.getPackageManager()) != null;
    }

    private static boolean isServiceEnabled(Context context) {
        AccessibilityManager manager = (AccessibilityManager) context.getSystemService(Context.ACCESSIBILITY_SERVICE);
        if (manager == null) return false;
        String serviceName = MetaAiAccessibilityService.class.getName();
        for (AccessibilityServiceInfo info : manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
            if (info.getResolveInfo() != null && serviceName.equals(info.getResolveInfo().serviceInfo.name)) return true;
        }
        return false;
    }

    @Override protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(receiver); } catch (IllegalArgumentException ignored) { }
        for (Map.Entry<String, PluginCall> entry : calls.entrySet()) {
            AndroidAgentAppBridgeState.finish(getContext(), entry.getKey(), "", "HexiGrid closed before the reply returned.");
            entry.getValue().reject("HexiGrid closed before the reply returned.");
        }
        calls.clear();
        super.handleOnDestroy();
    }
}
