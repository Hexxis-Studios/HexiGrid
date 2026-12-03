package app.hexigrid.mobile;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import java.net.URL;
import org.junit.Test;

public class ProviderAddressPolicyTest {
    @Test public void onlyAllowsCleartextToThisDevice() throws Exception {
        assertTrue(ProviderAddressPolicy.allowed(new URL("http://127.0.0.1:8080/v1/models")));
        assertTrue(ProviderAddressPolicy.allowed(new URL("https://example.test/v1/models")));
        assertFalse(ProviderAddressPolicy.allowed(new URL("http://192.168.1.2:8080/")));
        assertFalse(ProviderAddressPolicy.allowed(new URL("http://127.0.0.1.attacker.test/")));
        assertFalse(ProviderAddressPolicy.allowed(new URL("http://user@127.0.0.1/")));
        assertFalse(ProviderAddressPolicy.allowed(new URL("http://127.0.0.1/#fragment")));
    }
}
