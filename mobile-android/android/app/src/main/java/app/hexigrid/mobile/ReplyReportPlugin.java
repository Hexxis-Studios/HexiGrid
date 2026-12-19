package app.hexigrid.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** A separate, unprivileged form. No room, response, account or device identifier is passed in. */
@CapacitorPlugin(name = "HexiGridReplyReport")
public final class ReplyReportPlugin extends Plugin {
    private static final String FORM = "1FAIpQLSecrrNxDxFdSYHK5qh4BpDhII4rFfusenjYEOvp4GoAJmXN1Q";
    private static final String URL = "https://docs.google.com/forms/d/e/" + FORM + "/viewform?embedded=true";
    private AlertDialog dialog;

    private static boolean allowed(Uri uri) {
        return "https".equals(uri.getScheme()) && "docs.google.com".equals(uri.getAuthority())
            && uri.getPath() != null && uri.getPath().matches("/forms/(?:u/[0-9]+/)?d/e/" + FORM + "/(?:viewform|formResponse)");
    }

    @PluginMethod public void open(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) { call.reject("Open HexiGrid to report a reply."); return; }
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()) {
                call.reject("Return to HexiGrid to report a reply.");
                return;
            }
            if (dialog != null && dialog.isShowing()) { call.resolve(); return; }
            WebView form = new WebView(activity);
            WebSettings settings = form.getSettings();
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            CookieManager.getInstance().setAcceptThirdPartyCookies(form, false);
            // The hosted form uses JavaScript. This view has no Capacitor or JavaScript bridge.
            settings.setJavaScriptEnabled(true);
            form.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return !allowed(request.getUrl());
                }

                @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    if (request.isForMainFrame()) Toast.makeText(activity,
                        "Report page unavailable. Check your connection and try again.", Toast.LENGTH_LONG).show();
                }
            });
            dialog = new AlertDialog.Builder(activity)
                .setView(form).setNegativeButton("Close", null)
                .setOnDismissListener(ignored -> {
                    form.stopLoading();
                    if (form.getParent() instanceof android.view.ViewGroup parent) parent.removeView(form);
                    form.destroy();
                    dialog = null;
                }).show();
            if (dialog.getWindow() != null) dialog.getWindow().setLayout(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT);
            form.loadUrl(URL);
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        if (dialog != null) dialog.dismiss();
        super.handleOnDestroy();
    }
}
