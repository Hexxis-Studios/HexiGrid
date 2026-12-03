package app.hexigrid.mobile;

import android.content.Intent;
import android.net.Uri;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Opens a previously saved, root-only HTTPS PC workspace in Android's browser. */
@CapacitorPlugin(name = "HexiGridComputersOpenUrl")
public final class ComputersOpenUrlPlugin extends Plugin {
    private Intent localLinuxIntent() {
        PackageManager packages = getContext().getPackageManager();
        if (!packages.hasSystemFeature("android.software.virtualization_framework")) return null;
        Intent intent = new Intent("android.virtualization.VM_TERMINAL").addCategory(Intent.CATEGORY_LAUNCHER);
        for (ResolveInfo match : packages.queryIntentActivities(intent, 0)) {
            if (match.activityInfo.exported && (match.activityInfo.applicationInfo.flags & ApplicationInfo.FLAG_SYSTEM) != 0) {
                return intent.setClassName(match.activityInfo.packageName, match.activityInfo.name);
            }
        }
        return null;
    }

    @PluginMethod public void localVmStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", localLinuxIntent() != null);
        result.put("avf", getContext().getPackageManager().hasSystemFeature("android.software.virtualization_framework"));
        call.resolve(result);
    }

    @PluginMethod public void openLocalVm(PluginCall call) {
        Intent intent = localLinuxIntent();
        if (intent == null) { call.reject("Android's Linux development environment is unavailable."); return; }
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) { call.reject("Android could not open its Linux VM."); }
    }

    @PluginMethod public void open(PluginCall call) {
        String address = call.getString("url");
        Uri uri;
        try { uri = Uri.parse(address == null ? "" : address); }
        catch (RuntimeException error) { call.reject("Enter a valid HTTPS computer address."); return; }
        String path = uri.getPath();
        String host = uri.getHost();
        boolean loopback = host == null || host.equalsIgnoreCase("localhost") || host.endsWith(".localhost")
            || host.equals("127.0.0.1") || host.equals("0.0.0.0") || host.equals("::1");
        if (!"https".equalsIgnoreCase(uri.getScheme()) || loopback || uri.getUserInfo() != null
            || uri.getQuery() != null || uri.getFragment() != null || (path != null && !path.isEmpty() && !path.equals("/"))) {
            call.reject("Use the saved computer's root HTTPS address without credentials or extra paths.");
            return;
        }
        try {
            if (Boolean.TRUE.equals(call.getBoolean("virtualMachines"))) {
                uri = uri.buildUpon().fragment("virtual-computer").build();
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject result = new JSObject(); result.put("opened", true); call.resolve(result);
        } catch (RuntimeException error) { call.reject("Android could not open the computer address in a browser."); }
    }
}
