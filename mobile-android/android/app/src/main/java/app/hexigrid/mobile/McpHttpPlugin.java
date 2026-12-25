package app.hexigrid.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONObject;

/** Streamable HTTP transport. The shared client owns discovery, tool review and authorization. */
@CapacitorPlugin(name = "HexiMcpHttp")
public class McpHttpPlugin extends Plugin {
    private static final int LIMIT = 1024 * 1024;
    private final Map<String, Call> inFlight = new ConcurrentHashMap<>();
    private static boolean local(String host) {
        return host.equals("127.0.0.1") || host.equals("localhost") || host.equals("::1");
    }
    private static List<InetAddress> resolve(String host) throws UnknownHostException {
        List<InetAddress> addresses = Dns.SYSTEM.lookup(host);
        for (InetAddress ip : addresses) {
            byte[] bytes = ip.getAddress();
            int a = bytes[0] & 255, b = bytes[1] & 255;
            if (local(host) ? !ip.isLoopbackAddress() :
                    ip.isLoopbackAddress() || ip.isSiteLocalAddress() || ip.isAnyLocalAddress() ||
                    ip.isLinkLocalAddress() || ip.isMulticastAddress() ||
                    (bytes.length == 4 ? a == 0 || a >= 224 || (a == 100 && b >= 64 && b <= 127) :
                        (a & 254) == 252)) throw new UnknownHostException("Address outside the MCP network scope");
        }
        return addresses;
    }
    private final OkHttpClient client = new OkHttpClient.Builder()
        .dns(McpHttpPlugin::resolve).proxy(Proxy.NO_PROXY)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(30, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build();

    @PluginMethod public void post(PluginCall plugin) {
        String requestId = plugin.getString("requestId", "");
        try {
            HttpUrl url = HttpUrl.get(plugin.getString("url", ""));
            if (!requestId.matches("[a-f0-9-]{36}") || (!url.isHttps() && !url.host().equals("127.0.0.1"))
                    || !url.username().isEmpty() || !url.password().isEmpty() || url.fragment() != null || url.query() != null
                    || !Arrays.asList(443, 80, 3000, 3001, 8000, 8080, 8787).contains(url.port())) throw new IllegalArgumentException();
            String body = plugin.getString("body", "");
            if (body.getBytes(StandardCharsets.UTF_8).length > LIMIT) throw new IllegalArgumentException();
            JSONObject rpc = new JSONObject(body);
            if (!"2.0".equals(rpc.optString("jsonrpc")) || !rpc.optString("method").matches(
                "server/discover|initialize|notifications/initialized|tools/list|tools/call|tasks/get|tasks/update|tasks/cancel"))
                throw new IllegalArgumentException();
            Request.Builder builder = new Request.Builder().url(url).post(RequestBody.create(MediaType.get("application/json"), body));
            JSObject headers = plugin.getObject("headers", new JSObject());
            for (Iterator<String> names = headers.keys(); names.hasNext();) {
                String name = names.next(), value = headers.optString(name, "");
                if (!name.matches("(?i)accept|content-type|authorization|mcp-(protocol-version|method|name|session-id|param-[a-z0-9-]{1,60})|x-[a-z0-9-]{1,60}")
                        || value.length() > 8192) throw new IllegalArgumentException();
                builder.header(name, value);
            }
            Call call = client.newCall(builder.build());
            if (inFlight.size() >= 6 || inFlight.putIfAbsent(requestId, call) != null) {
                plugin.reject("Wait for the current MCP requests to finish."); return;
            }
            call.enqueue(new Callback() {
                @Override public void onFailure(Call call, java.io.IOException error) {
                    inFlight.remove(requestId, call);
                    plugin.reject(call.isCanceled() ? "MCP request stopped." : "Cannot reach this MCP server. Check the address and network.");
                }
                @Override public void onResponse(Call call, Response response) {
                    try (Response owned = response) {
                        String type = owned.header("content-type", "");
                        JSObject result = new JSObject(), meta = new JSObject();
                        meta.put("content-type", type);
                        meta.put("mcp-session-id", owned.header("mcp-session-id", ""));
                        result.put("status", owned.code());
                        result.put("headers", meta);
                        boolean stream = type.toLowerCase(Locale.ROOT).startsWith("text/event-stream");
                        if (owned.body() != null && owned.body().contentLength() > LIMIT) throw new IllegalArgumentException();
                        String data = owned.body() == null || !rpc.has("id") ? "" :
                            readBody(owned.body().byteStream(), stream, rpc.optInt("id", -1));
                        result.put("body", data);
                        plugin.resolve(result);
                    } catch (Exception error) {
                        plugin.reject("The MCP response was interrupted or exceeded 1 MiB.");
                    } finally { inFlight.remove(requestId, call); }
                }
            });
        } catch (Exception e) { plugin.reject("Check the MCP address, headers and request size."); }
    }
    // Return as soon as the matching event arrives. Servers can keep SSE connections open.
    private static String readBody(InputStream input, boolean stream, int id) throws Exception {
        byte[] bytes = new byte[LIMIT + 1];
        int count, used = 0, previous = -1, lineStart = 0;
        StringBuilder event = new StringBuilder();
        while ((count = input.read(bytes, used, bytes.length - used)) >= 0) {
            int base = used;
            used += count;
            if (used > LIMIT) throw new IllegalArgumentException();
            if (!stream) continue;
            for (int i = 0; i < count; i++) {
                int c = bytes[base + i];
                if (c != '\n' && c != '\r') { previous = c; continue; }
                if (previous != '\r' || c != '\n') {
                    int length = base + i - lineStart;
                    if (length == 0) {
                        if (event.length() > 0 && new JSONObject(event.toString()).optInt("id", -1) == id)
                            return new String(bytes, 0, base + i + 1, StandardCharsets.UTF_8);
                        event.setLength(0);
                    } else {
                        String line = new String(bytes, lineStart, length, StandardCharsets.UTF_8);
                        if (line.startsWith("data:")) event.append(line.substring(5)).append('\n');
                    }
                }
                previous = c;
                lineStart = base + i + 1;
            }
        }
        return new String(bytes, 0, used, StandardCharsets.UTF_8);
    }
    @PluginMethod public void cancel(PluginCall plugin) {
        Call call = inFlight.get(plugin.getString("requestId", ""));
        if (call != null) call.cancel();
        plugin.resolve();
    }
    @Override protected void handleOnDestroy() {
        for (Call call : inFlight.values()) call.cancel();
        inFlight.clear();
    }
}
