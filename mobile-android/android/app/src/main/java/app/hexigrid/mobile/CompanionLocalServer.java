package app.hexigrid.mobile;

import android.content.Context;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

/** Loopback-only HTTP bridge to the phone's existing Link authority. */
final class CompanionLocalServer implements Closeable {
    interface Handler { void request(String id, String method, String path, String authorization, String body); }
    interface OAuthCallback { boolean accept(String target); }
    private static final int MAX_BODY = 96 * 1024;
    private static final Map<String, String> ASSETS = new HashMap<>();
    static {
        ASSETS.put("/agent-link/connect", "agent-link-connect.html");
        ASSETS.put("/agent-link/skill", "agent-link-skill.json");
        for (String file : new String[]{"agent-link-actions.js", "agent-link-browser-client.js", "agent-link-connect.css", "agent-link-connect.js", "agent-link-media.css", "agent-link-relay-client.js", "brand-icosahedron.svg"}) ASSETS.put("/" + file, file);
    }
    private final Context context;
    private final Handler handler;
    private final OAuthCallback oauthCallback;
    private final ServerSocket server;
    private final ExecutorService workers = Executors.newFixedThreadPool(8);
    private final ConcurrentHashMap<String, CompletableFuture<String>> pending = new ConcurrentHashMap<>();
    private static final AtomicLong sequence = new AtomicLong();
    private volatile boolean closed;

    CompanionLocalServer(Context context, int port, Handler handler) throws IOException {
        this(context, port, handler, null);
    }
    CompanionLocalServer(OAuthCallback callback) throws IOException {
        this(null, 0, null, callback);
    }
    private CompanionLocalServer(Context context, int port, Handler handler, OAuthCallback callback) throws IOException {
        this.context = context; this.handler = handler; this.oauthCallback = callback;
        server = new ServerSocket();
        server.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
        Thread listener = new Thread(this::accept, "hexigrid-companion-listener");
        listener.setDaemon(true); listener.start();
    }
    int port() { return server.getLocalPort(); }
    void respond(String id, String value) { CompletableFuture<String> future = pending.remove(id); if (future != null) future.complete(value); }
    private void accept() {
        while (!closed) try {
            Socket socket = server.accept();
            workers.execute(() -> serve(socket));
        } catch (IOException | RejectedExecutionException error) { if (!closed) close(); }
    }
    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int c; while ((c = in.read()) != -1 && c != '\n') { if (out.size() >= 8192) throw new IOException("Header too large"); if (c != '\r') out.write(c); }
        return out.toString("UTF-8");
    }
    private void serve(Socket socket) {
        try (Socket connection = socket) {
            connection.setSoTimeout(25000);
            InputStream in = connection.getInputStream(); OutputStream out = connection.getOutputStream();
            String[] request = line(in).split(" ", 3);
            if (request.length != 3) { write(out, 400, "application/json", "{}".getBytes(StandardCharsets.UTF_8)); return; }
            int length = 0; String authorization = "";
            for (int count = 0; count < 64; count++) {
                String header = line(in); if (header.isEmpty()) break;
                int colon = header.indexOf(':'); if (colon < 0) throw new IOException("Invalid header");
                String key = header.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                String value = header.substring(colon + 1).trim();
                if (key.equals("content-length")) length = Integer.parseInt(value);
                if (key.equals("authorization")) authorization = value;
                if (key.equals("transfer-encoding")) throw new IOException("Unsupported transfer encoding");
            }
            if (length < 0 || length > MAX_BODY) { write(out, 413, "application/json", "{}".getBytes(StandardCharsets.UTF_8)); return; }
            byte[] bytes = new byte[length]; int offset = 0;
            while (offset < length) { int read = in.read(bytes, offset, length - offset); if (read < 0) throw new EOFException(); offset += read; }
            String path = request[1]; String pathname = path.split("\\?", 2)[0];
            if (oauthCallback != null) {
                boolean accepted = request[0].equals("GET") && oauthCallback.accept(path);
                String reply = accepted ? "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>HexiGrid</title>"
                    + "<main style='font:1.1rem/1.5 system-ui;margin:2rem auto;max-width:30rem;padding:1rem'><h1>Return to HexiGrid</h1>"
                    + "Switch back to the HexiGrid app to finish signing in. Wait for the account to show Connected.</main>"
                    : "This sign-in callback is unavailable.";
                write(out, accepted ? 200 : 404, accepted ? "text/html" : "text/plain", reply.getBytes(StandardCharsets.UTF_8));
                return;
            }
            String asset = ASSETS.get(pathname);
            if (asset != null && request[0].equals("GET")) {
                try (InputStream data = context.getAssets().open("companion/" + asset)) {
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream(); byte[] chunk = new byte[8192]; int n;
                    while ((n = data.read(chunk)) >= 0) buffer.write(chunk, 0, n);
                    String type = asset.endsWith(".json") ? "application/json" : asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : asset.endsWith(".svg") ? "image/svg+xml" : "text/html";
                    write(out, 200, type, buffer.toByteArray()); return;
                }
            }
            if (!pathname.matches("/relay/v1/companion/(open|send|poll|close)")) { write(out, 404, "application/json", "{}".getBytes(StandardCharsets.UTF_8)); return; }
            String id = Long.toString(sequence.incrementAndGet()); CompletableFuture<String> future = new CompletableFuture<>(); pending.put(id, future);
            try {
                handler.request(id, request[0], path, authorization, new String(bytes, StandardCharsets.UTF_8));
                JSONObject reply = new JSONObject(future.get(22, TimeUnit.SECONDS));
                write(out, reply.optInt("status", 500), "application/json", reply.getJSONObject("body").toString().getBytes(StandardCharsets.UTF_8));
            } catch (TimeoutException unavailable) {
                write(out, 503, "application/json", "{\"error\":\"Open HexiGrid on the phone to resume Link.\"}".getBytes(StandardCharsets.UTF_8));
            } finally { pending.remove(id); }
        } catch (Exception ignored) { }
    }
    private static void write(OutputStream out, int status, String type, byte[] body) throws IOException {
        String head = "HTTP/1.1 " + status + " Result\r\nContent-Type: " + type + "; charset=utf-8\r\nContent-Length: " + body.length + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII)); out.write(body); out.flush();
    }
    @Override public void close() {
        closed = true; try { server.close(); } catch (IOException ignored) { }
        for (CompletableFuture<String> future : pending.values()) future.complete("{\"status\":503,\"body\":{\"error\":\"Link stopped\"}}");
        pending.clear(); workers.shutdownNow();
    }
}
