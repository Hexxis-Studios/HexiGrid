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
    private final OnBackPressedCallback back = new OnBackPressedCallback(true) {
        @Override public void handleOnBackPressed() {
            if (modalOpen || drawerOpen) {
                getBridge().triggerWindowJSEvent(modalOpen ? "hexigrid:android-close-modal" : "hexigrid:android-close-drawer");
                return;
            }
            WebView view = getBridge().getWebView();
            view.evaluateJavascript("window.HexiGridAndroidBack?.()", handled -> {
                if ("true".equals(handled) || !isEnabled() || !view.isAttachedToWindow()) return;
                if ("false".equals(handled) && view.canGoBack()) {
                    view.goBack();
                    return;
                }
                // At the root, let Android handle Back as usual.
                setEnabled(false);
                try { getActivity().getOnBackPressedDispatcher().onBackPressed(); }
                finally { setEnabled(true); }
            });
        }
    };
    final WebViewListener page = new WebViewListener() {
        @Override public void onPageStarted(WebView webView) {
            drawerOpen = false;
            modalOpen = false;
        }
    };

    @Override public void load() {
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), back);
    }

    @PluginMethod public void setDrawerOpen(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            drawerOpen = call.getBoolean("open", false);
            call.resolve();
        });
    }

    @PluginMethod public void setModalOpen(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            modalOpen = call.getBoolean("open", false);
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        getBridge().removeWebViewListener(page);
        back.remove();
    }
}
