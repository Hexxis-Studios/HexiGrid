package app.hexigrid.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "HexiProviderHttp")
public class ProviderHttpPlugin extends Plugin {
    private static final int MAX_RESPONSE = 4 * 1024 * 1024;
    private static final int MAX_AUDIO_RESPONSE = 20 * 1024 * 1024;
    private final ExecutorService executor = Executors.newFixedThreadPool(3);
    private final Semaphore capacity = new Semaphore(6);
    private final Map<String, Request> requests = new ConcurrentHashMap<>();
    private static class Request { final AtomicBoolean cancelled = new AtomicBoolean(); volatile HttpURLConnection connection; }

    @PluginMethod
    public void request(PluginCall call) {
        String id = call.getString("id", "");
        String address = call.getString("url", "");
        String method = call.getString("method", "GET");
        String body = call.getString("body", "");
        boolean audio = call.getBoolean("audio", false);
        if (!id.matches("[a-zA-Z0-9-]{1,80}") || !(method.equals("GET") || method.equals("POST")) || body.length() > 2_000_000) { call.reject("Invalid provider request."); return; }
        final URL url;
        try {
            url = new URL(address);
            if (!ProviderAddressPolicy.allowed(url)) throw new IllegalArgumentException();
        } catch (Exception error) { call.reject("Use HTTPS or an on-device 127.0.0.1 address."); return; }
        if (!capacity.tryAcquire()) { call.reject("Too many provider requests are already running."); return; }
        Request request = new Request();
        if (requests.putIfAbsent(id, request) != null) { capacity.release(); call.reject("Duplicate provider request."); return; }
        JSObject headers = call.getObject("headers", new JSObject());
        executor.execute(() -> {
            try {
                if (request.cancelled.get()) throw new InterruptedException();
                HttpURLConnection connection = (HttpURLConnection) url.openConnection();
                request.connection = connection;
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(30000); connection.setReadTimeout(audio ? 180000 : method.equals("POST") ? 120000 : 30000);
                connection.setRequestMethod(method); connection.setUseCaches(false);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (!key.matches("(?i)accept|content-type|authorization|x-api-key|anthropic-version|anthropic-dangerous-direct-browser-access|x-goog-api-key")) throw new IllegalArgumentException();
                    String value = headers.optString(key, "");
                    if (value.contains("\r") || value.contains("\n") || value.length() > 8192) throw new IllegalArgumentException();
                    connection.setRequestProperty(key, value);
                }
                if (request.cancelled.get()) throw new InterruptedException();
                if (method.equals("POST")) {
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    if (bytes.length > 2_000_000) throw new IllegalArgumentException();
                    connection.setDoOutput(true); connection.setFixedLengthStreamingMode(bytes.length);
                    try (java.io.OutputStream output = connection.getOutputStream()) { output.write(bytes); }
                }
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400) throw new IllegalStateException("Provider redirects are not allowed.");
                InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (stream != null) try (InputStream input = stream) {
                    byte[] chunk = new byte[8192]; int count;
                    while ((count = input.read(chunk)) != -1) {
                        if (request.cancelled.get()) throw new InterruptedException();
                        if (bytes.size() + count > (audio ? MAX_AUDIO_RESPONSE : MAX_RESPONSE)) throw new IllegalStateException("Provider response is too large.");
                        bytes.write(chunk, 0, count);
                    }
                }
                if (request.cancelled.get()) throw new InterruptedException();
                JSObject result = new JSObject(); result.put("status", status);
                if (audio) {
                    String contentType = connection.getContentType();
                    if (contentType == null || contentType.length() > 200 || contentType.contains("\r") || contentType.contains("\n")) contentType = "application/octet-stream";
                    result.put("contentType", contentType);
                    result.put("base64", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
                } else result.put("body", bytes.toString("UTF-8"));
                call.resolve(result);
            } catch (Exception error) {
                call.reject(request.cancelled.get() ? "Provider request cancelled." : "The provider connection failed. Check the address and try again.");
            } finally {
                if (request.connection != null) request.connection.disconnect();
                requests.remove(id, request);
                capacity.release();
            }
        });
    }

    @PluginMethod public void cancel(PluginCall call) {
        Request request = requests.get(call.getString("id", ""));
        if (request != null) { request.cancelled.set(true); if (request.connection != null) request.connection.disconnect(); }
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        for (Request request : requests.values()) { request.cancelled.set(true); if (request.connection != null) request.connection.disconnect(); }
        executor.shutdownNow();
    }
}
