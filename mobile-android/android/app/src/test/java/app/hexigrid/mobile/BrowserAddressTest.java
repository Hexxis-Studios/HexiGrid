package app.hexigrid.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class BrowserAddressTest {
    @Test public void acceptsResolvedSitesAndSearches() {
        assertTrue(BrowserAddress.allowed("https://example.org/test"));
        assertTrue(BrowserAddress.allowed("https://example.org:8443/a"));
        assertTrue(BrowserAddress.allowed("https://www.google.com/search?q=trees%20%26%20ferns"));
    }

    @Test public void websiteViewsRejectLocalAndNonWebAddresses() {
        for (String input : new String[] {"https://localhost", "https://localhost./", "https://localhost:4318",
                "https://127.1", "https://127.0.0.1", "https://0x7f.0.0.1", "https://[::1]:4318",
                "https://sub.localhost", "https://2130706433", "https://example.org@localhost",
                "https://user:pwd@example.org", "file:///etc", "content://hexigrid/", "intent://open",
                "data:text/html,hello", "javascript:alert(1)", "http://example.org", "https://", "about:blank",
                "https://newtab.invalid", "localhost:4318", "https://a.test\ntext", "//example.org", ""}) {
            assertFalse(input, BrowserAddress.allowed(input));
        }
    }
}
