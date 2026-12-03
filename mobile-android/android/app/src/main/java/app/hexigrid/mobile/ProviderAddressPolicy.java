package app.hexigrid.mobile;

import java.net.URL;

final class ProviderAddressPolicy {
    private ProviderAddressPolicy() {}
    static boolean allowed(URL url) {
        boolean secure = url.getProtocol().equals("https");
        boolean onDevice = url.getProtocol().equals("http") && url.getHost().equals("127.0.0.1");
        return (secure || onDevice) && !url.getHost().isEmpty() && url.getUserInfo() == null && url.getRef() == null;
    }
}
