package app.hexigrid.mobile;

import java.util.Locale;
import okhttp3.HttpUrl;

/** The shared HexOS address bar handles searches. Website views receive HTTPS URLs only. */
final class BrowserAddress {
    private BrowserAddress() {}

    static boolean allowed(String value) {
        if (value == null || value.length() > 8192 || value.matches("(?s).*\\p{Cntrl}.*") || !value.regionMatches(true, 0, "https://", 0, 8)) return false;
        HttpUrl u = HttpUrl.parse(value);
        if (u == null || !u.username().isEmpty() || !u.password().isEmpty()) return false;
        String host = u.host().toLowerCase(Locale.ROOT).replaceFirst("\\.+$", "");
        if (host.contains(":")) return false;
        if (!host.contains(".") || host.equals("localhost") || host.endsWith(".localhost")
                || host.endsWith(".local") || host.endsWith(".invalid")) return false;
        // WebView also interprets short, octal and hex numeric hosts as IPs.
        return !host.matches("(?i)(?:0x[0-9a-f]+|[0-9]+)(?:\\.(?:0x[0-9a-f]+|[0-9]+))*");
    }
}
