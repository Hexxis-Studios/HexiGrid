package app.hexigrid.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;

/** Restores an owner-enabled phone Link after reboot or app replacement. */
public final class AgentLinkBootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || !(Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction()))) return;
        startIfEnabled(context);
    }

    /** Retry an owner-enabled Link when Android deferred boot or update startup. */
    static boolean startIfEnabled(Context context) {
        boolean local = context.getSharedPreferences("hexigrid-link-local", Context.MODE_PRIVATE).getBoolean("enabled", false);
        if (local && !TailnetTunnel.isAvailable(context)) return false;
        if (!local && !AgentLinkRelayService.isEnabled(context)) return false;
        Intent start = local
            ? AgentLinkRelayService.command(context, AgentLinkRelayService.ACTION_LOCAL).putExtra(AgentLinkRelayService.EXTRA_DEVICE_ID, context.getSharedPreferences("hexigrid-link-local", Context.MODE_PRIVATE).getString("deviceId", ""))
            : AgentLinkRelayService.command(context, AgentLinkRelayService.ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ContextCompat.startForegroundService(context, start);
            else context.startService(start);
            return true;
        } catch (RuntimeException ignored) {
            // Android may defer startup; the saved owner setting remains intact for the next app open.
            return false;
        }
    }
}
