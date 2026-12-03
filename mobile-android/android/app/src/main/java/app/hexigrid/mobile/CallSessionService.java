package app.hexigrid.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/** Keeps an owner-started call visible and eligible to continue while HexiGrid is backgrounded. */
public final class CallSessionService extends Service {
    static final String ACTION_START = "app.hexigrid.mobile.call.START";
    static final String ACTION_UPDATE = "app.hexigrid.mobile.call.UPDATE";
    static final String ACTION_TOGGLE_MUTE = "app.hexigrid.mobile.call.TOGGLE_MUTE";
    static final String ACTION_END = "app.hexigrid.mobile.call.END";
    static final String ACTION_EVENT = "app.hexigrid.mobile.call.EVENT";
    static final String EXTRA_AGENT = "agentName";
    static final String EXTRA_MUTED = "muted";
    private static final String CHANNEL_ID = "active-agent-call";
    private static final int NOTIFICATION_ID = 4731;
    private static volatile boolean active = false;
    private static volatile boolean muted = false;
    private String agentName = "Agent";

    static boolean isActive() { return active; }
    static boolean isMuted() { return muted; }

    static Intent command(Context context, String action) {
        return new Intent(context, CallSessionService.class).setAction(action);
    }

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_END : intent.getAction();
        if (ACTION_START.equals(action)) {
            agentName = cleanName(intent.getStringExtra(EXTRA_AGENT));
            muted = intent.getBooleanExtra(EXTRA_MUTED, false);
            active = true;
            startInForeground();
        } else if (ACTION_UPDATE.equals(action) && active) {
            if (intent.hasExtra(EXTRA_AGENT)) agentName = cleanName(intent.getStringExtra(EXTRA_AGENT));
            if (intent.hasExtra(EXTRA_MUTED)) muted = intent.getBooleanExtra(EXTRA_MUTED, muted);
            updateNotification();
        } else if (ACTION_TOGGLE_MUTE.equals(action) && active) {
            muted = !muted;
            if (muted) SpeechPlugin.stopCallRecognition();
            updateNotification();
            sendEvent("mute", muted);
        } else if (ACTION_END.equals(action)) {
            endFromSystemAction();
        }
        return START_NOT_STICKY;
    }

    private static String cleanName(String value) {
        String clean = value == null ? "Agent" : value.trim().replaceAll("[\\r\\n\\t]", " ");
        if (clean.isEmpty()) clean = "Agent";
        return clean.length() > 80 ? clean.substring(0, 80) : clean;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Active agent calls", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Shows active HexiGrid calls; the microphone is only used while listening.");
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);
    }

    private PendingIntent serviceAction(String action, int requestCode) {
        Intent intent = command(this, action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openApp = PendingIntent.getActivity(this, 1, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String state = muted ? "Microphone muted · call active" : "Call active";
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("HexiGrid call · " + agentName)
            .setContentText(state)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp)
            .addAction(R.mipmap.ic_launcher, muted ? "Unmute" : "Mute", serviceAction(ACTION_TOGGLE_MUTE, 2))
            .addAction(R.mipmap.ic_launcher, "End call", serviceAction(ACTION_END, 3))
            .build();
    }

    private void startInForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void updateNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && active) manager.notify(NOTIFICATION_ID, buildNotification());
    }

    private void sendEvent(String action, boolean nextMuted) {
        Intent event = new Intent(ACTION_EVENT).setPackage(getPackageName());
        event.putExtra("action", action);
        event.putExtra(EXTRA_MUTED, nextMuted);
        sendBroadcast(event);
    }

    private void endFromSystemAction() {
        if (!active) { stopSelf(); return; }
        muted = true;
        SpeechPlugin.stopCallRecognition();
        active = false;
        sendEvent("end", true);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        // Dismissing HexiGrid from Recents ends the call so a hidden mic cannot linger.
        endFromSystemAction();
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onDestroy() {
        boolean wasActive = active;
        active = false;
        muted = true;
        SpeechPlugin.stopCallRecognition();
        if (wasActive) sendEvent("end", true);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
