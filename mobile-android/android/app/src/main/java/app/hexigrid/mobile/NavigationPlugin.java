package app.hexigrid.mobile;

import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "HexiNavigation")
public final class NavigationPlugin extends Plugin {
    private boolean drawerOpen;
    private boolean modalOpen;
    private final OnBackPressedCallback closeOverlay = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() {
            getBridge().triggerWindowJSEvent(modalOpen ? "hexigrid:android-close-modal" : "hexigrid:android-close-drawer");
        }
    };
    private final WebViewListener page = new WebViewListener() {
        @Override public void onPageStarted(WebView webView) {
            drawerOpen = false;
            modalOpen = false;
            closeOverlay.setEnabled(false);
        }
    };

    @Override public void load() {
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), closeOverlay);
        getBridge().addWebViewListener(page);
    }

    @PluginMethod public void setDrawerOpen(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            drawerOpen = call.getBoolean("open", false);
            closeOverlay.setEnabled(drawerOpen || modalOpen);
            call.resolve();
        });
    }

    @PluginMethod public void setModalOpen(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            modalOpen = call.getBoolean("open", false);
            closeOverlay.setEnabled(drawerOpen || modalOpen);
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        getBridge().removeWebViewListener(page);
        closeOverlay.remove();
    }
}
