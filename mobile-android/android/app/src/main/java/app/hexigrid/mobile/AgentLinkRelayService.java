package app.hexigrid.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/** Phone-owned outbound connection to the encrypted companion relay. */
public final class AgentLinkRelayService extends Service {
    static final String ACTION_START = "app.hexigrid.mobile.agentlink.START";
    static final String ACTION_STOP = "app.hexigrid.mobile.agentlink.STOP";
    static final String ACTION_SEND = "app.hexigrid.mobile.agentlink.SEND";
    static final String ACTION_LOCAL = "app.hexigrid.mobile.agentlink.LOCAL";
    static final String ACTION_EVENT = "app.hexigrid.mobile.agentlink.EVENT";
    static final String EXTRA_URL = "relayUrl";
    static final String EXTRA_DEVICE_ID = "deviceId";
    static final String EXTRA_DEVICE_KEY = "deviceKey";
    static final String EXTRA_MESSAGE = "message";
    private static final String CHANNEL_ID = "agent-link-host";
    private static final int NOTIFICATION_ID = 4732;
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS).pingInterval(30, TimeUnit.SECONDS).build();
    private static final ExecutorService requests = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "hexigrid-agent-link"); thread.setDaemon(true); return thread;
    });
    private static volatile String status = "stopped";
    private static volatile String statusDetail = "";
    private static volatile String deviceId = "";
    private static volatile String relayUrl = "";
    private static volatile String loginUrl = "";
    private static volatile boolean localMode;
    private static volatile AgentLinkRelayService instance;
    private static volatile WebSocket activeSocket;

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebSocket socket;
    private JSONObject config;
    private boolean stopping;
    private int retrySeconds = 2;
    private volatile int generation;
    private CompanionLocalServer localServer;

    static Intent command(Context context, String action) { return new Intent(context, AgentLinkRelayService.class).setAction(action); }
    static String currentStatus() { return status; }
    static String currentDetail() { return statusDetail; }
    static String currentDeviceId() { return deviceId; }
    static String currentRelayUrl() { return relayUrl; }
    static String currentLoginUrl() { return loginUrl; }
    static boolean isLocalMode() { return localMode; }
    static boolean localServerRunning() { AgentLinkRelayService service = instance; return service != null && service.localServer != null; }
    static boolean respondLocal(String id, String response) { AgentLinkRelayService service = instance; if (service == null || service.localServer == null) return false; service.localServer.respond(id, response); return true; }
    static boolean isEnabled(Context context) { return AgentLinkRelayStore.enabled(context); }
    static boolean sendMessage(String message) {
        WebSocket current = activeSocket;
        return current != null && current.send(message == null ? "" : message);
    }

    @Override public void onCreate() {
        super.onCreate();
        instance = this;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Agent Link", NotificationManager.IMPORTANCE_LOW);
                channel.setDescription("Shows when this phone is hosting an agent connection.");
                channel.setSound(null, null);
                manager.createNotificationChannel(channel);
            }
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null && getSharedPreferences("hexigrid-link-local", MODE_PRIVATE).getBoolean("enabled", false)) {
            intent = command(this, ACTION_LOCAL).putExtra(EXTRA_DEVICE_ID, getSharedPreferences("hexigrid-link-local", MODE_PRIVATE).getString("deviceId", ""));
        }
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) { stopLink(); return START_NOT_STICKY; }
        if (ACTION_LOCAL.equals(action)) {
            if (!TailnetTunnel.isAvailable(this)) {
                setStatus("error", "This Android installation cannot start Phone Link on this processor.");
                stopSelf(startId);
                return START_NOT_STICKY;
            }
            if (localMode && !"error".equals(status)) return START_STICKY;
            stopping = false;
            localMode = true;
            deviceId = intent.getStringExtra(EXTRA_DEVICE_ID);
            relayUrl = "";
            loginUrl = "";
            int attempt = ++generation;
            startInForeground();
            try {
                if (localServer == null) localServer = new CompanionLocalServer(this, 48321, this::broadcastLocalRequest);
            } catch (IOException error) {
                localMode = false;
                setStatus("error", "HexiGrid could not start the phone Link listener.");
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf(startId);
                return START_NOT_STICKY;
            }
            setStatus("connecting", "Starting HexiGrid's built-in secure phone connection.");
            requests.execute(() -> checkLocalTunnel(attempt, true));
            return START_STICKY;
        }
        if (ACTION_SEND.equals(action)) { sendRelay(intent == null ? null : intent.getStringExtra(EXTRA_MESSAGE)); return START_STICKY; }
        try {
            if (intent != null && ACTION_START.equals(action) && intent.hasExtra(EXTRA_DEVICE_ID)) {
                AgentLinkRelayStore.save(this, intent.getStringExtra(EXTRA_URL), intent.getStringExtra(EXTRA_DEVICE_ID), intent.getStringExtra(EXTRA_DEVICE_KEY));
            }
            if (!AgentLinkRelayStore.enabled(this)) { stopSelf(); return START_NOT_STICKY; }
            config = AgentLinkRelayStore.read(this);
            if (config == null) throw new IllegalStateException("Phone Link setup is missing.");
            relayUrl = config.getString("relayUrl");
            deviceId = config.getString("deviceId");
            stopping = false;
            startInForeground();
            setStatus("connecting", "Connecting this phone to the relay.");
            connect(++generation);
        } catch (Exception error) {
            setStatus("error", clean(error.getMessage(), "Phone Link could not start."));
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    private void connect(int attempt) {
        requests.execute(() -> {
            try {
                JSONObject body = new JSONObject().put("deviceId", deviceId).put("deviceKey", config.getString("deviceKey"));
                execute(relayUrl + "/relay/v1/phone/register", "POST", body, null);
                JSONObject ticket = execute(relayUrl + "/relay/v1/phone/socket-ticket", "POST", new JSONObject().put("deviceId", deviceId), config.getString("deviceKey"));
                if (stopping || attempt != generation) return;
                String wsUrl = relayUrl.replaceFirst("^https:", "wss:").replaceFirst("^http:", "ws:") + "/relay/v1/socket?role=device&device=" + enc(deviceId) + "&ticket=" + enc(ticket.getString("ticket"));
                Request request = new Request.Builder().url(wsUrl).build();
                socket = HTTP.newWebSocket(request, new WebSocketListener() {
                    @Override public void onOpen(WebSocket webSocket, Response response) {
                        activeSocket = webSocket;
                        retrySeconds = 2;
                        setStatus("connected", "Phone Link relay is connected.");
                    }
                    @Override public void onMessage(WebSocket webSocket, String text) {
                        if (text.length() > 16 * 1024 * 1024) { webSocket.close(1009, "Message too large"); return; }
                        try {
                            JSONObject message = new JSONObject(text);
                            if ("device-ready".equals(message.optString("type"))) {
                                setStatus("connected", "Phone Link relay is connected.");
                            } else if (message.has("peerId") && text.length() <= 96 * 1024 &&
                                    (("relay".equals(message.optString("type")) && message.has("payload")) ||
                                     ("chunk".equals(message.optString("type")) && message.has("data")))) {
                                broadcast("relay", text);
                            }
                        } catch (Exception ignored) { /* Ignore malformed relay frames. */ }
                    }
                    @Override public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                        if (activeSocket == webSocket) activeSocket = null;
                        scheduleReconnect(attempt, error == null ? "Relay connection ended." : "Relay connection lost.");
                    }
                    @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                        if (activeSocket == webSocket) activeSocket = null;
                        if (!stopping) scheduleReconnect(attempt, "Relay connection ended.");
                    }
                });
            } catch (Exception error) {
                scheduleReconnect(attempt, "Relay is unavailable. HexiGrid will retry.");
            }
        });
    }

    static JSONObject execute(String url, String method, JSONObject body, String bearer) throws IOException {
        Request.Builder builder = new Request.Builder().url(url).header("Accept", "application/json");
        if (bearer != null) builder.header("Authorization", "Bearer " + bearer);
        RequestBody requestBody = RequestBody.create(body.toString(), JSON);
        builder.method(method, requestBody);
        try (Response response = HTTP.newCall(builder.build()).execute()) {
            String text = response.body() == null ? "{}" : response.body().string();
            if (!response.isSuccessful()) throw new IOException("Relay setup returned HTTP " + response.code() + ".");
            return new JSONObject(text);
        } catch (org.json.JSONException | RuntimeException error) { throw new IOException("Relay response was invalid.", error); }
    }

    private void sendRelay(String message) {
        WebSocket current = socket;
        if (current == null || current.send(message == null ? "" : message) == false) setStatus("connecting", "Phone Link is reconnecting; message was not sent.");
    }

    private void scheduleReconnect(int attempt, String detail) {
        if (stopping || attempt != generation) return;
        setStatus("reconnecting", detail);
        int delay = retrySeconds;
        retrySeconds = Math.min(60, retrySeconds * 2);
        main.postDelayed(() -> { if (!stopping && attempt == generation) connect(++generation); }, delay * 1000L);
    }

    private void setStatus(String value, String detail) {
        status = value; statusDetail = detail;
        broadcast("status", null);
        main.post(this::updateNotification);
    }

    private void checkLocalTunnel(int attempt, boolean start) {
        if (attempt != generation || !localMode) return;
        try {
            JSONObject state = start ? TailnetTunnel.start(this, deviceId) : TailnetTunnel.status();
            main.post(() -> {
                if (attempt != generation || !localMode) return;
                // Persist an explicit start only once JNI has actually returned.
                if (start) getSharedPreferences("hexigrid-link-local", MODE_PRIVATE).edit()
                    .putBoolean("enabled", true).putString("deviceId", deviceId).apply();
                publishLocalTunnel(state);
                scheduleLocalRefresh(attempt);
            });
        } catch (Exception | LinkageError error) {
            main.post(() -> {
                if (attempt != generation || !localMode) return;
                loginUrl = "";
                relayUrl = "";
                setStatus("error", start ? "Phone Link could not start. Check your network and try again."
                    : "Phone Link lost its connection. Reconnecting.");
                if (!start && !(error instanceof LinkageError)) scheduleLocalRefresh(attempt);
            });
        }
    }

    private void scheduleLocalRefresh(int attempt) {
        main.postDelayed(() -> {
            if (attempt == generation && localMode) requests.execute(() -> checkLocalTunnel(attempt, false));
        }, 4000);
    }

    private void publishLocalTunnel(JSONObject tunnel) {
        boolean online = tunnel.optBoolean("connected") && !tunnel.optString("serveUrl").isEmpty();
        String login = online ? "" : tunnel.optString("loginUrl", "");
        String relay = online ? tunnel.optString("serveUrl") : "";
        String next = online ? "connected" : !login.isEmpty() ? "needs-login" : "connecting";
        // Keep checking the route without refreshing the picker or notification every four seconds.
        if (next.equals(status) && login.equals(loginUrl) && relay.equals(relayUrl)) return;
        loginUrl = login;
        relayUrl = relay;
        setStatus(next, online ? "This phone is online through its built-in secure tunnel."
            : !login.isEmpty() ? "Sign in to authorize this phone's Tailnet connection."
            : "Connecting this phone to its secure network.");
    }

    private void broadcast(String kind, String message) {
        Intent event = new Intent(ACTION_EVENT).setPackage(getPackageName()).putExtra("kind", kind).putExtra("status", status).putExtra("detail", statusDetail).putExtra("deviceId", deviceId).putExtra("relayUrl", relayUrl);
        event.putExtra("loginUrl", loginUrl);
        if (message != null) event.putExtra("message", message);
        sendBroadcast(event);
    }

    private void broadcastLocalRequest(String id, String method, String path, String authorization, String body) {
        Intent event = new Intent(ACTION_EVENT).setPackage(getPackageName()).putExtra("kind", "localRequest")
            .putExtra("id", id).putExtra("method", method).putExtra("path", path)
            .putExtra("authorization", authorization).putExtra("body", body).putExtra("deviceId", deviceId);
        // After an update the service can restart before the WebView. Only wait
        // for a long poll when a live page actually accepted this request.
        sendOrderedBroadcast(event, null, new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent request) {
                if (getResultCode() != android.app.Activity.RESULT_OK) {
                    respondLocal(id, "{\"status\":503,\"body\":{\"error\":\"Open HexiGrid on the phone to resume Link.\"}}");
                }
            }
        }, main, android.app.Activity.RESULT_CANCELED, null, null);
    }

    private void startInForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
        else startForeground(NOTIFICATION_ID, notification);
    }

    private void updateNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && !stopping && (localMode || AgentLinkRelayStore.enabled(this))) {
            manager.notify(NOTIFICATION_ID, buildNotification());
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openApp = PendingIntent.getActivity(this, 4732, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 4733, command(this, ACTION_STOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("HexiGrid Agent Link")
            .setContentText(status.equals("connected") ? "This phone is available for agent connections." : clean(statusDetail, "Connecting…"))
            .setCategory(NotificationCompat.CATEGORY_SERVICE).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(openApp)
            .addAction(R.mipmap.ic_launcher, "Stop Link", stop).build();
    }

    private void stopLink() {
        stopping = true; generation++;
        boolean stopLocalTunnel = localMode;
        localMode = false;
        loginUrl = "";
        getSharedPreferences("hexigrid-link-local", MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
        try { AgentLinkRelayStore.setEnabled(this, false); } catch (RuntimeException ignored) { }
        if (stopLocalTunnel) requests.execute(() -> { try { TailnetTunnel.stop(); } catch (Exception | LinkageError ignored) { } });
        if (localServer != null) { localServer.close(); localServer = null; }
        WebSocket current = socket; socket = null;
        activeSocket = null;
        if (current != null) current.close(1000, "Owner stopped phone Link");
        setStatus("stopped", "Phone Link is off.");
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private static String enc(String value) throws Exception { return URLEncoder.encode(value, StandardCharsets.UTF_8.name()); }
    private static String clean(String value, String fallback) {
        String result = value == null ? "" : value.replaceAll("[\\r\\n\\t]", " ").trim();
        if (result.isEmpty()) result = fallback;
        return result.length() > 160 ? result.substring(0, 160) : result;
    }

    @Override public void onDestroy() {
        stopping = true; generation++;
        WebSocket current = socket; socket = null;
        if (activeSocket == current) activeSocket = null;
        if (current != null) current.cancel();
        if (localServer != null) { localServer.close(); localServer = null; }
        if (instance == this) {
            instance = null;
            localMode = false;
            loginUrl = "";
            relayUrl = "";
            if (!"error".equals(status)) { status = "stopped"; statusDetail = ""; }
        }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
