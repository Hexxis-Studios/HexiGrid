package app.hexigrid.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.Test;

public class TailnetTunnelTest {
    @Test public void emptyServeConfigIsTreatedAsUnconfigured() throws Exception {
        assertEquals("{}", TailnetTunnel.normalizeServeConfigJson(null));
        assertEquals("{}", TailnetTunnel.normalizeServeConfigJson(""));
        assertEquals("{}", TailnetTunnel.normalizeServeConfigJson("  null  "));
    }

    @Test public void existingServeConfigIsPreserved() {
        String configured = "{\"AllowFunnel\":{\"phone.example:443\":true}}";
        assertEquals(configured, TailnetTunnel.normalizeServeConfigJson(configured));
        assertEquals("{bad json}", TailnetTunnel.normalizeServeConfigJson("{bad json}"));
    }

    @Test public void stoppingRemovesOnlyHexigridPrivateServeRoute() throws Exception {
        Map<String, String> proxies = new LinkedHashMap<>();
        proxies.put("phone.example:443", "http://127.0.0.1:48321");
        proxies.put("other.example:443", "http://127.0.0.1:9000");
        assertEquals(java.util.Collections.singletonList("phone.example:443"), TailnetTunnel.privateServeHosts(proxies));
        assertEquals("http://127.0.0.1:9000", proxies.get("other.example:443"));
    }
}
