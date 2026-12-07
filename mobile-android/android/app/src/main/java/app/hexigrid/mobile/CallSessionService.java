package app.hexigrid.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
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
    static final String EXTRA_SESSION = "sessionId";
    private static final String CHANNEL_ID = "active-agent-call";
    private static final int NOTIFICATION_ID = 4731;
    private static volatile String sessionId = "";
    private static volatile String requestedSession = "";
    private static volatile boolean muted = true;
    private String agentName = "Agent";

    static String activeSession() { return sessionId; }
    static boolean isMuted() { return muted; }
    static synchronized void requestStart(String id) { requestedSession = id; }
    static synchronized void cancelStart(String id) { if (requestedSession.equals(id)) requestedSession = ""; }
    private static synchronized boolean activate(String id) {
        if (id == null || !id.equals(requestedSession)) return false;
        sessionId = id;
        return true;
    }

    static Intent command(Context context, String action) {
        return new Intent(context, CallSessionService.class).setAction(action);
    }

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_END : intent.getAction();
        String target = intent == null ? sessionId : intent.getStringExtra(EXTRA_SESSION);
        if (ACTION_START.equals(action)) {
            if (!sessionId.isEmpty()) return START_NOT_STICKY;
            agentName = cleanName(intent.getStringExtra(EXTRA_AGENT));
            muted = intent.getBooleanExtra(EXTRA_MUTED, false);
            try {
                startInForeground(target);
                if (!activate(target)) {
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    stopSelf(startId);
                } else {
                    sendEvent("started", target, muted);
                }
            } catch (RuntimeException error) {
                muted = true;
                sendEvent("failed", target, true);
                stopSelf(startId);
            }
        } else if (sessionId.isEmpty()) {
            stopSelf(startId);
        } else if (!sessionId.equals(target)) {
            return START_NOT_STICKY;
        } else if (ACTION_UPDATE.equals(action)) {
            if (intent.hasExtra(EXTRA_AGENT)) agentName = cleanName(intent.getStringExtra(EXTRA_AGENT));
            muted = intent.getBooleanExtra(EXTRA_MUTED, muted);
            if (muted) SpeechPlugin.stopCallRecognition();
            updateNotification();
            sendEvent("mute", target, muted);
        } else if (ACTION_TOGGLE_MUTE.equals(action)) {
            muted = !muted;
            if (muted) SpeechPlugin.stopCallRecognition();
            updateNotification();
            sendEvent("mute", target, muted);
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

    private PendingIntent serviceAction(String action, int requestCode, String id) {
        Intent intent = command(this, action).putExtra(EXTRA_SESSION, id)
            .setData(Uri.fromParts("hexigrid-call", id == null ? "ending" : id, null));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private Notification buildNotification(String id) {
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
            .addAction(R.mipmap.ic_launcher, muted ? "Unmute" : "Mute", serviceAction(ACTION_TOGGLE_MUTE, 2, id))
            .addAction(R.mipmap.ic_launcher, "End call", serviceAction(ACTION_END, 3, id))
            .build();
    }

    private void startInForeground(String id) {
        Notification notification = buildNotification(id);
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
        if (manager != null && !sessionId.isEmpty()) manager.notify(NOTIFICATION_ID, buildNotification(sessionId));
    }

    private void sendEvent(String action, String id, boolean nextMuted) {
        Intent event = new Intent(ACTION_EVENT).setPackage(getPackageName());
        event.putExtra("action", action);
        event.putExtra(EXTRA_SESSION, id);
        event.putExtra(EXTRA_MUTED, nextMuted);
        sendBroadcast(event);
    }

    private void endFromSystemAction() {
        String ended = sessionId;
        if (ended.isEmpty()) { stopSelf(); return; }
        sessionId = "";
        cancelStart(ended);
        muted = true;
        SpeechPlugin.stopCallRecognition();
        sendEvent("end", ended, true);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        // Dismissing HexiGrid from Recents ends the call so a hidden mic cannot linger.
        endFromSystemAction();
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onDestroy() {
        String ended = sessionId;
        if (!ended.isEmpty()) {
            sessionId = "";
            cancelStart(ended);
            muted = true;
            SpeechPlugin.stopCallRecognition();
            sendEvent("end", ended, true);
        }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
