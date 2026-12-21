package app.hexigrid.mobile;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import appctr.Appctr;
import appctr.StartOptions;
import java.io.File;
import java.net.NetworkInterface;
import java.util.Enumeration;
import org.json.JSONObject;

/** HexiGrid-owned wrapper around the embedded TailSocks/Tailscale userspace engine. */
final class TailnetTunnel {
    private static final String LOCAL_URL = "http://127.0.0.1:48321";
    private static boolean started;
    private static boolean loginRequested;

    private TailnetTunnel() {}

    // Android extracts only the libraries for the selected ABI. Check before
    // touching Appctr, whose JNI initializer cannot run on other architectures.
    static boolean nativeAbiMatches(String preferred, String installed) {
        // Native Bridge may advertise ARM on x86. It cannot run the Go tunnel reliably.
        return ("arm64-v8a".equals(preferred) && ("arm64".equals(installed) || "arm64-v8a".equals(installed)))
            || ("x86_64".equals(preferred) && "x86_64".equals(installed));
    }

    static boolean isAvailable(Context context) {
        String directory = context.getApplicationInfo().nativeLibraryDir;
        String[] abis = android.os.Build.SUPPORTED_64_BIT_ABIS;
        return directory != null && abis.length > 0 && nativeAbiMatches(abis[0], new File(directory).getName())
            && new File(directory, "libgojni.so").isFile()
            && new File(directory, "libtailscale.so").canExecute();
    }

    static synchronized JSONObject start(Context context, String deviceId) throws Exception {
        Appctr.touch();
        if (!started && !Appctr.isRunning()) {
            File files = context.getFilesDir();
            StartOptions options = new StartOptions();
            File executable = new File(context.getApplicationInfo().nativeLibraryDir, "libtailscale.so");
            options.setExecPath(executable.getAbsolutePath());
            options.setSocketPath(new File(files, "hexigrid-tailscaled.sock").getAbsolutePath());
            options.setStatePath(new File(context.getNoBackupFilesDir(), "hexigrid-tailnet").getAbsolutePath());
            options.setSocks5Server("127.0.0.1:1055");
            options.setHostname("hexigrid-" + deviceId.substring(Math.max(0, deviceId.length() - 8)));
            options.setHonestHostinfo(true);
            options.setDeviceModel(android.os.Build.MODEL);
            Appctr.setExternalSocketPath("");
            Appctr.start(options);
            Appctr.setDefaultRouteInterface(defaultInterface(context));
            started = true;
        }
        long deadline = System.currentTimeMillis() + 20_000;
        Exception last = null;
        while (System.currentTimeMillis() < deadline) {
            try {
                JSONObject state = readStatus();
                if (state.optBoolean("connected") && !state.optString("dnsName").isEmpty()) {
                    ensurePrivateServe(state.getString("dnsName"));
                    return readStatus();
                }
                if (!loginRequested && state.optString("loginUrl").isEmpty() && "NeedsLogin".equals(state.optString("backendState"))) {
                    Appctr.loginInteractive();
                    loginRequested = true;
                }
                return readStatus();
            } catch (Exception error) {
                last = error;
                Thread.sleep(500);
            }
        }
        throw new Exception("Embedded TailSocks engine did not become ready.", last);
    }

    static synchronized JSONObject status() throws Exception {
        Appctr.touch();
        JSONObject status = readStatus();
        if (status.optBoolean("connected") && !status.optString("dnsName").isEmpty()) ensurePrivateServe(status.getString("dnsName"));
        return readStatus();
    }

    static synchronized void stop() throws Exception {
        if (!Appctr.isRunning()) { started = false; loginRequested = false; return; }
        String serveConfig = Appctr.getServeConfigJSON();
        String cleanedServeConfig = removePrivateServe(serveConfig);
        if (!cleanedServeConfig.equals(normalizeServeConfigJson(serveConfig))) Appctr.setServeConfigJSON(cleanedServeConfig);
        Appctr.stop();
        started = false;
        loginRequested = false;
    }

    private static JSONObject readStatus() throws Exception {
        JSONObject status = new JSONObject(Appctr.getStatusJSON(false));
        JSONObject self = status.optJSONObject("Self");
        String dnsName = self == null ? "" : self.optString("DNSName", "").replaceFirst("\\.$", "");
        String loginUrl = Appctr.getLoginURL();
        boolean online = self != null && self.optBoolean("Online", false) && !dnsName.isEmpty();
        return new JSONObject().put("connected", online).put("dnsName", dnsName).put("loginUrl", loginUrl)
            .put("backendState", status.optString("BackendState", "")).put("serveUrl", online ? "https://" + dnsName : "");
    }

    private static void ensurePrivateServe(String dnsName) throws Exception {
        String host = dnsName.replaceFirst("\\.$", "");
        String hostPort = host + ":443";
        JSONObject current = new JSONObject(normalizeServeConfigJson(Appctr.getServeConfigJSON()));
        JSONObject currentWeb = current.optJSONObject("Web");
        JSONObject currentHost = currentWeb == null ? null : currentWeb.optJSONObject(hostPort);
        JSONObject currentHandlers = currentHost == null ? null : currentHost.optJSONObject("Handlers");
        JSONObject rootHandler = currentHandlers == null ? null : currentHandlers.optJSONObject("/");
        JSONObject funnel = current.optJSONObject("AllowFunnel");
        if (rootHandler != null && LOCAL_URL.equals(rootHandler.optString("Proxy"))) {
            if (funnel != null && funnel.optBoolean(hostPort)) {
                funnel.remove(hostPort);
                Appctr.setServeConfigJSON(current.toString());
            }
            return;
        }
        if ((currentWeb != null && currentWeb.length() > 0) || (funnel != null && funnel.length() > 0) || current.optJSONObject("TCP") != null && current.optJSONObject("TCP").length() > 0 || current.optJSONObject("Services") != null && current.optJSONObject("Services").length() > 0) {
            throw new IllegalStateException("This HexiGrid tailnet node already has a Serve/Funnel configuration. HexiGrid left it unchanged.");
        }
        JSONObject config = new JSONObject()
            .put("TCP", new JSONObject().put("443", new JSONObject().put("HTTPS", true)))
            .put("Web", new JSONObject().put(hostPort, new JSONObject().put("Handlers", new JSONObject().put("/", new JSONObject().put("Proxy", LOCAL_URL)))));
        Appctr.setServeConfigJSON(config.toString());
    }

    static java.util.List<String> privateServeHosts(java.util.Map<String, String> proxies) {
        java.util.ArrayList<String> hosts = new java.util.ArrayList<>();
        for (java.util.Map.Entry<String, String> entry : proxies.entrySet()) {
            if (LOCAL_URL.equals(entry.getValue())) hosts.add(entry.getKey());
        }
        return hosts;
    }

    static String removePrivateServe(String value) throws Exception {
        String normalized = normalizeServeConfigJson(value);
        JSONObject config = new JSONObject(normalized);
        JSONObject web = config.optJSONObject("Web");
        JSONObject funnel = config.optJSONObject("AllowFunnel");
        boolean removed = false;
        if (web != null) {
            java.util.LinkedHashMap<String, String> proxies = new java.util.LinkedHashMap<>();
            java.util.Iterator<String> hosts = web.keys();
            while (hosts.hasNext()) {
                String host = hosts.next();
                JSONObject handlers = web.optJSONObject(host) == null ? null : web.optJSONObject(host).optJSONObject("Handlers");
                JSONObject root = handlers == null ? null : handlers.optJSONObject("/");
                if (root != null) proxies.put(host, root.optString("Proxy"));
            }
            for (String host : privateServeHosts(proxies)) {
                web.remove(host);
                if (funnel != null) funnel.remove(host);
                removed = true;
            }
        }
        if (removed) {
            JSONObject tcp = config.optJSONObject("TCP");
            boolean hasWebRoutes = web != null && web.length() > 0;
            if (!hasWebRoutes && tcp != null && tcp.length() == 1 && tcp.optJSONObject("443") != null
                && tcp.optJSONObject("443").length() == 1 && tcp.optJSONObject("443").optBoolean("HTTPS")) {
                tcp.remove("443");
                config.remove("TCP");
            }
            if (funnel != null && funnel.length() == 0) config.remove("AllowFunnel");
        }
        return removed ? config.toString() : normalized;
    }

    static String normalizeServeConfigJson(String value) {
        String json = value == null ? "" : value.trim();
        return json.isEmpty() || json.equals("null") ? "{}" : json;
    }

    private static String defaultInterface(Context context) {
        ConnectivityManager manager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (manager != null) {
            Network active = manager.getActiveNetwork();
            LinkProperties properties = active == null ? null : manager.getLinkProperties(active);
            if (properties != null && properties.getInterfaceName() != null) return properties.getInterfaceName();
        }
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (network.isUp() && !network.isLoopback()) return network.getName();
            }
        } catch (Exception ignored) { }
        return "wlan0";
    }
}
