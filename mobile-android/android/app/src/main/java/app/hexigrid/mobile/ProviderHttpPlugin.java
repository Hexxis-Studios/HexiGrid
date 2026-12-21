package app.hexigrid.mobile;

import android.content.Intent;
import android.net.Uri;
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
    private static final int MAX_VOICE_UPLOAD = 10 * 1024 * 1024 + 4096;
    // Up to 6 MiB of chat originals expands to 8 MiB of base64, plus the existing JSON allowance.
    private static final int MAX_CHAT_REQUEST = 8 * 1024 * 1024 + 2_000_000;
    private final ExecutorService executor = Executors.newFixedThreadPool(3);
    private final Semaphore capacity = new Semaphore(6);
    private final Map<String, Request> requests = new ConcurrentHashMap<>();
    private static class Request { final AtomicBoolean cancelled = new AtomicBoolean(); volatile HttpURLConnection connection; }

    @PluginMethod
    public void openGrokSignIn(PluginCall call) {
        openProviderSignIn(call, "accounts.x.ai", "Grok");
    }

    @PluginMethod
    public void openHuggingFaceSignIn(PluginCall call) {
        openProviderSignIn(call, "huggingface.co", "Hugging Face");
    }

    private void openProviderSignIn(PluginCall call, String authority, String provider) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme()) || !authority.equals(url.getEncodedAuthority())) {
            call.reject("Invalid " + provider + " sign-in address.");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url));
            call.resolve();
        } catch (Exception error) { call.reject("Could not open " + provider + " sign-in in the system browser."); }
    }

    @PluginMethod
    public void request(PluginCall call) {
        String id = call.getString("id", "");
        String address = call.getString("url", "");
        String method = call.getString("method", "GET");
        String body = call.getString("body", "");
        boolean audio = call.getBoolean("audio", false);
        boolean driveRange = call.getBoolean("driveRange", false);
        boolean multipart = call.getBoolean("multipart", false);
        if (!id.matches("[a-zA-Z0-9-]{1,80}")) { call.reject("Invalid provider request."); return; }
        final URL url;
        try {
            url = new URL(address);
            if (!ProviderAddressPolicy.allowed(url)) throw new IllegalArgumentException();
        } catch (Exception error) { call.reject("Use HTTPS or an on-device 127.0.0.1 address."); return; }
        boolean voiceUpload = multipart && method.equals("POST") && url.getQuery() == null
            && (url.getPath().endsWith("/audio/voice_consents") || url.getPath().endsWith("/audio/voices"));
        boolean consentCleanup = !multipart && body.isEmpty() && method.equals("DELETE") && url.getQuery() == null
            && url.getPath().matches(".*/audio/voice_consents/cons_[A-Za-z0-9_-]{3,200}");
        if (!voiceUpload && !consentCleanup && (multipart || !(method.equals("GET") || method.equals("POST")))) {
            call.reject("Invalid provider request."); return;
        }
        JSObject headers = call.getObject("headers", new JSObject());
        boolean chatRequest = !multipart && !audio && !driveRange && method.equals("POST")
            && "application/json".equalsIgnoreCase(headers.optString("content-type", ""))
            && (url.getPath().endsWith("/messages") || url.getPath().endsWith("/responses")
                || url.getPath().endsWith("/chat/completions") || url.getPath().endsWith(":generateContent"));
        boolean mediaJson = method.equals("POST") && (
            ("api.openai.com".equals(url.getHost()) && "/v1/images/generations".equals(url.getPath())) ||
            ("generativelanguage.googleapis.com".equals(url.getHost()) && "/v1beta/interactions".equals(url.getPath())));
        int maxRequestBytes = chatRequest ? MAX_CHAT_REQUEST : 2_000_000;
        int maxBodyLength = multipart ? ((MAX_VOICE_UPLOAD + 2) / 3) * 4 : maxRequestBytes;
        if (body.length() > maxBodyLength) { call.reject("Invalid provider request."); return; }
        if (driveRange && (audio || multipart || !body.isEmpty() || !isDriveRange(url, method, headers.optString("Range", "")))) {
            call.reject("Invalid Google Drive byte range."); return;
        }
        if (voiceUpload && !headers.optString("content-type", "").matches("multipart/form-data; boundary=[A-Za-z0-9_-]{1,100}")) {
            call.reject("Invalid provider recording upload."); return;
        }
        if (!capacity.tryAcquire()) { call.reject("Too many provider requests are already running."); return; }
        Request request = new Request();
        if (requests.putIfAbsent(id, request) != null) { capacity.release(); call.reject("Duplicate provider request."); return; }
        executor.execute(() -> {
            String stage = "connecting";
            int status = -1;
            try {
                if (request.cancelled.get()) throw new InterruptedException();
                HttpURLConnection connection = (HttpURLConnection) url.openConnection();
                request.connection = connection;
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(30000); connection.setReadTimeout(mediaJson ? 600000 : audio || voiceUpload ? 180000 : method.equals("POST") ? 120000 : 30000);
                connection.setRequestMethod(method); connection.setUseCaches(false);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (!(driveRange && key.equals("Range")) &&
                        !key.matches("(?i)accept|content-type|authorization|x-api-key|anthropic-version|anthropic-dangerous-direct-browser-access|x-goog-api-key")) throw new IllegalArgumentException();
                    String value = headers.optString(key, "");
                    if (value.contains("\r") || value.contains("\n") || value.length() > 8192) throw new IllegalArgumentException();
                    connection.setRequestProperty(key, value);
                }
                if (request.cancelled.get()) throw new InterruptedException();
                if (method.equals("POST")) {
                    byte[] bytes = voiceUpload ? android.util.Base64.decode(body, android.util.Base64.NO_WRAP) : body.getBytes(StandardCharsets.UTF_8);
                    if (bytes.length > (voiceUpload ? MAX_VOICE_UPLOAD : maxRequestBytes)) throw new IllegalArgumentException();
                    connection.setDoOutput(true); connection.setFixedLengthStreamingMode(bytes.length);
                    try (java.io.OutputStream output = connection.getOutputStream()) {
                        stage = "sending request";
                        output.write(bytes);
                    }
                }
                stage = "waiting for response";
                status = connection.getResponseCode();
                if (status >= 300 && status < 400) {
                    call.reject("The provider returned a redirect instead of an API response (HTTP " + status + ").", "PROVIDER_REDIRECT");
                    return;
                }
                stage = "reading response";
                InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (stream != null) try (InputStream input = stream) {
                    byte[] chunk = new byte[8192]; int count;
                    while ((count = input.read(chunk)) != -1) {
                        if (request.cancelled.get()) throw new InterruptedException();
                        if (bytes.size() + count > (audio || mediaJson ? MAX_AUDIO_RESPONSE : MAX_RESPONSE)) {
                            call.reject("The provider response is too large for this device. Check the provider before retrying.");
                            return;
                        }
                        bytes.write(chunk, 0, count);
                    }
                }
                if (request.cancelled.get()) throw new InterruptedException();
                JSObject result = new JSObject(); result.put("status", status);
                String retryAfter = connection.getHeaderField("Retry-After");
                if (status >= 500 && retryAfter != null && retryAfter.matches("[ -~]{1,80}")) result.put("retryAfter", retryAfter);
                if ("api.openai.com".equals(url.getHost()) && "/v1/responses".equals(url.getPath())) {
                    String requestId = connection.getHeaderField("x-request-id");
                    if (requestId != null && requestId.matches("[A-Za-z0-9_-]{1,120}")) result.put("requestId", requestId);
                }
                if (audio || driveRange) {
                    String contentType = connection.getContentType();
                    if (contentType == null || contentType.length() > 200 || contentType.contains("\r") || contentType.contains("\n")) contentType = "application/octet-stream";
                    result.put("contentType", contentType);
                    result.put("base64", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
                    if (driveRange) result.put("contentRange", connection.getHeaderField("Content-Range"));
                } else result.put("body", bytes.toString("UTF-8"));
                call.resolve(result);
            } catch (java.io.IOException error) {
                if (request.cancelled.get()) call.reject("Provider request cancelled.");
                else if ("auth.openai.com".equalsIgnoreCase(url.getHost())) {
                    String action = "/.well-known/jwks.json".equals(url.getPath()) ? "identity verification" : "authorization";
                    // Exception messages and URLs may contain credentials. Report only the stage and type.
                    String detail = stage + (status > 0 ? ", HTTP " + status : "") + ", " + error.getClass().getSimpleName();
                    call.reject("ChatGPT " + action + " was interrupted (" + detail + ").", "PROVIDER_NETWORK_INTERRUPTED");
                }
                else call.reject("The provider network connection was interrupted.", "PROVIDER_NETWORK_INTERRUPTED");
            } catch (Exception error) {
                call.reject(request.cancelled.get() ? "Provider request cancelled." : "The provider connection failed. Check the address and try again.");
            } finally {
                if (request.connection != null) request.connection.disconnect();
                requests.remove(id, request);
                capacity.release();
            }
        });
    }

    static boolean isDriveRange(URL url, String method, String range) {
        if (!method.equals("GET") || !url.getProtocol().equals("https") || !url.getHost().equals("www.googleapis.com") ||
            (url.getPort() != -1 && url.getPort() != 443) || url.getUserInfo() != null ||
            !url.getPath().matches("/drive/v3/files/[A-Za-z0-9_-]{1,256}") || !"alt=media".equals(url.getQuery())) return false;
        var parsed = java.util.regex.Pattern.compile("bytes=([0-9]{1,9})-([0-9]{1,9})").matcher(range);
        if (!parsed.matches()) return false;
        long first = Long.parseLong(parsed.group(1)), last = Long.parseLong(parsed.group(2));
        return last >= first && last - first < MAX_RESPONSE;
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
