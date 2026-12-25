package app.hexigrid.mobile;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.ValueCallback;
import android.widget.FrameLayout;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.ProfileStore;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/** The remote page has no Capacitor bridge. Only its owner can navigate it. */
@CapacitorPlugin(name = "HexiBrowser")
public final class HexiBrowserPlugin extends Plugin {
    private static final String TEMP = "hexigrid_temp_browser_";
    private static final String UI = "https://hexos.invalid";
    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private String temporaryProfile;
    private BrowserPage owner, chat, visible, pickerOwner;
    private ActivityResultLauncher<String> wallpaper;
    private ValueCallback<Uri[]> pickerResult;
    private final OnBackPressedCallback closePage = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() {
            if (visible == null) return;
            if (visible.ready) visible.send(new JSObject().put("action", "back"));
            else visible.returnToApp();
        }
    };
    final WebViewListener session = new WebViewListener() {
        @Override public void onPageStarted(WebView view) { reset(); }
    };

    @Override public void load() {
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), closePage);
        wallpaper = getActivity().getActivityResultRegistry().register("hexos-wallpaper",
                new ActivityResultContracts.GetContent(), uri -> {
                    if (pickerResult != null) pickerResult.onReceiveValue(uri != null && pickerOwner == visible
                            && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
                    pickerOwner = null;
                    pickerResult = null;
                });
    }

    @Override protected void handleOnDestroy() {
        getBridge().removeWebViewListener(session);
        closePage.remove();
        wallpaper.unregister();
        reset();
    }

    @PluginMethod public void prepare(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String key = call.getString("ticket", "");
            String workspace = call.getString("workspace", "");
            if (!key.matches("[a-f0-9-]{36}") || !workspace.matches("local|temporary|[a-f0-9]{64}")) {
                call.reject("Reopen the browser from your unlocked workspace.");
                return;
            }
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                    || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                call.reject("Update Android System WebView to open a separate browser in HexiGrid.");
                return;
            }
            boolean personal = call.getBoolean("personal", false);
            BrowserPage target = personal ? owner : chat;
            try {
                if (target == null || !key.equals(target.ticket) || !workspace.equals(target.workspace)) {
                    if (target != null) target.disposePage();
                    target = new BrowserPage(key, workspace);
                    if (personal) owner = target;
                    else chat = target;
                    if (temporaryProfile == null) removeOldSessions();
                    if ("temporary".equals(workspace) && temporaryProfile == null) temporaryProfile = TEMP + UUID.randomUUID();
                    String room = call.getString("room", "");
                    target.createPage("temporary".equals(workspace) ? temporaryProfile : "hexigrid_browser_" + workspace,
                            call.getString("theme", "system-light"), room.matches("[a-f0-9]{64}") ? room : key);
                } else target.send(new JSObject().put("action", "theme").put("theme", call.getString("theme", "system-light")));
                if (call.getBoolean("expand", false)) target.expand();
                if (target.ready) call.resolve();
                else target.pending.add(call);
            } catch (RuntimeException e) {
                if (target != null) target.disposePage();
                call.reject("Android could not open the browser. Check Android System WebView and try again.");
            }
        });
    }

    @PluginMethod public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (call.getBoolean("endSession", false)) reset();
            else {
                String ticket = call.getString("ticket", "");
                if (chat != null && ticket.equals(chat.ticket)) chat.disposePage();
                if (owner != null && ticket.equals(owner.ticket)) owner.disposePage();
            }
            call.resolve();
        });
    }

    private void removeOldSessions() {
        try {
            ProfileStore store = ProfileStore.getInstance();
            for (String name : store.getAllProfileNames()) {
                if (name.matches(TEMP + "[a-f0-9-]{36}")) store.deleteProfile(name);
            }
        } catch (IllegalStateException ignored) { /* A loaded profile can only be removed after a cold start. */ }
    }

    private void reset() {
        if (chat != null) chat.disposePage();
        if (owner != null) owner.disposePage();
        if (temporaryProfile != null) {
            temporaryProfile = null;
            removeOldSessions();
        }
    }

    // The Work browser and the current conversation must retain their own navigation.
    private final class BrowserPage {
        private final String ticket, workspace;
        private final Map<String, Site> tabs = new HashMap<>();
        private final java.util.List<PluginCall> pending = new java.util.ArrayList<>();
        private String profile, active = "";
        private FrameLayout surface;
        private WebView chrome;
        private JavaScriptReplyProxy reply;
        private boolean ready, expanded, blocked, awaitingPreview;
        private int zoom = 100;

        private BrowserPage(String ticket, String workspace) {
            this.ticket = ticket;
            this.workspace = workspace;
        }

        private void disposePage() {
            if (this == owner) owner = null;
            if (this == chat) chat = null;
            if (this == pickerOwner) {
                if (pickerResult != null) pickerResult.onReceiveValue(null);
                pickerResult = null;
                pickerOwner = null;
            }
            if (this == visible) {
                visible = null;
                closePage.setEnabled(false);
            }
            for (PluginCall call : pending) call.reject("The browser closed.");
            pending.clear();
            for (Site tab : tabs.values()) destroy(tab.view);
            tabs.clear();
            if (surface != null && surface.getParent() instanceof ViewGroup) ((ViewGroup) surface.getParent()).removeView(surface);
            if (chrome != null) destroy(chrome);
            surface = null;
            chrome = null;
            reply = null;
        }

        private void destroy(WebView view) {
            if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
            view.stopLoading();
            view.destroy();
        }

        private WebView webView() {
            WebView view = new WebView(getActivity());
            WebViewCompat.setProfile(view, profile);
            WebSettings settings = view.getSettings();
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setGeolocationEnabled(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setSupportMultipleWindows(true);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            view.setSaveEnabled(false);
            return view;
        }

        private void createPage(String profile, String theme, String room) {
            this.profile = profile;
            surface = new FrameLayout(getActivity()) {
                @Override public boolean dispatchTouchEvent(android.view.MotionEvent event) {
                    return expanded && super.dispatchTouchEvent(event);
                }
            };
            surface.setBackgroundColor(theme.endsWith("-dark") ? Color.rgb(22, 24, 32) : Color.rgb(248, 249, 252));
            surface.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            surface.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
            surface.setAlpha(0);
            // The activity already resizes its content for the keyboard. Only
            // inset the part of the window that still overlaps this surface.
            ViewCompat.setOnApplyWindowInsetsListener(surface, (view, insets) -> {
                view.post(() -> fitWindow(view));
                return insets;
            });
            surface.addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) -> fitWindow(view));
            chrome = webView();
            chrome.setBackgroundColor(Color.TRANSPARENT);
            // Only this local window has a message port. A site has no port, no
            // Capacitor interfaces, and cannot navigate or load the UI origin.
            chrome.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return true;
                }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    Uri url = request.getUrl();
                    String path = url.getPath();
                    if ("https".equals(url.getScheme()) && "hexos.invalid".equals(url.getAuthority())
                            && ("/browser.html".equals(path) || "/browser.css".equals(path) || "/browser.js".equals(path))) {
                        String type = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" : "text/javascript";
                        try {
                            return new WebResourceResponse(type, "UTF-8", 200, "OK",
                                    Collections.singletonMap("Content-Security-Policy",
                                        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"),
                                    getContext().getAssets().open("hexos" + path));
                        } catch (IOException ignored) { /* Startup reports the missing resource. */ }
                    }
                    return denied();
                }
                @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                    if (chrome == view) failed();
                    return true;
                }
            });
            chrome.setWebChromeClient(new WebChromeClient() {
                @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                    if (visible != BrowserPage.this || view != chrome || pickerResult != null) return false;
                    pickerOwner = BrowserPage.this;
                    pickerResult = result;
                    try { wallpaper.launch("image/*"); }
                    catch (RuntimeException unavailable) {
                        pickerOwner = null;
                        pickerResult = null;
                        result.onReceiveValue(null);
                        error("No image picker is available.");
                    }
                    return true;
                }
            });
            WebViewCompat.addWebMessageListener(chrome, "HexOSAndroid", Collections.singleton(UI),
                    (view, message, origin, main, port) -> {
                        if (!main || chrome != view || !"https".equals(origin.getScheme()) || !"hexos.invalid".equals(origin.getHost())) return;
                        reply = port;
                        try { handle(new JSONObject(message.getData())); }
                        catch (JSONException | RuntimeException e) { error("This browser action could not be completed."); }
                    });
            surface.addView(chrome, MATCH, MATCH);
            ViewGroup root = getActivity().findViewById(android.R.id.content);
            // Render the actual new-tab page at card aspect before expansion.
            root.addView(surface, 0, previewBounds());
            ViewCompat.requestApplyInsets(surface);
            chrome.loadUrl(UI + "/browser.html?embedded=1&theme=" + Uri.encode(theme)
                    + "&window=" + (this == owner ? "work" : "chat&room=" + room));
            chrome.postDelayed(() -> { if (chrome != null && !ready) failed(); }, 10000);
        }

        private FrameLayout.LayoutParams previewBounds() {
            int width = Math.round(640 * getContext().getResources().getDisplayMetrics().density);
            return new FrameLayout.LayoutParams(width, width * 9 / 16);
        }

        private WebResourceResponse denied() {
            return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
        }

        private void fitWindow(View view) {
            if (view != surface || !expanded || !view.isAttachedToWindow()) return;
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(view);
            if (insets == null) return;
            androidx.core.graphics.Insets edge = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            int[] position = new int[2];
            view.getLocationInWindow(position);
            View root = view.getRootView();
            view.setPadding(Math.max(0, edge.left - position[0]), Math.max(0, edge.top - position[1]),
                    Math.max(0, edge.right - (root.getWidth() - position[0] - view.getWidth())),
                    Math.max(0, edge.bottom - (root.getHeight() - position[1] - view.getHeight())));
        }

        private void send(JSObject data) {
            if (reply != null) reply.postMessage(data.toString());
        }

        private void error(String message) {
            send(new JSObject().put("action", "error").put("text", message));
        }

        private void failed() {
            String message = "HexOS Browser could not start. Tap Retry to reopen it.";
            for (PluginCall call : pending) call.reject(message);
            pending.clear();
            if (ready) notifyListeners("returned", new JSObject().put("ticket", ticket).put("error", message));
            disposePage();
        }

        private void handle(JSONObject message) throws JSONException {
            String id = message.optString("id");
            String action = message.getString("action");
            Site tab = tabs.get(id);
            switch (action) {
                case "ready":
                    ready = true;
                    for (PluginCall call : pending) call.resolve();
                    pending.clear();
                    if (!expanded) previewWhenDrawn();
                    return;
                case "failed": failed(); return;
                case "close": returnToApp(); return;
                case "layout":
                    blocked = message.optBoolean("blocked");
                    active = id;
                    if (awaitingPreview && !expanded) {
                        // The native view can resize before Chromium paints the
                        // new viewport. Wait for the document's resize event.
                        double scale = message.getDouble("scale");
                        if (Math.abs(message.getJSONArray("viewport").getDouble(0) * scale - chrome.getWidth()) <= scale
                                && Math.abs(message.getJSONArray("viewport").getDouble(1) * scale - chrome.getHeight()) <= scale) {
                            awaitingPreview = false;
                            previewWhenDrawn();
                        }
                    }
                    if (tab != null) {
                        double scale = message.getDouble("scale");
                        FrameLayout.LayoutParams bounds = new FrameLayout.LayoutParams(
                                (int)Math.round(message.getDouble("width") * scale),
                                (int)Math.round(message.getDouble("height") * scale));
                        bounds.leftMargin = (int)Math.round(message.getDouble("left") * scale);
                        bounds.topMargin = (int)Math.round(message.getDouble("top") * scale);
                        tab.view.setLayoutParams(bounds);
                    }
                    updateTabs();
                    return;
                case "zoom":
                    zoom = Math.min(200, Math.max(50, (int)Math.round(message.getDouble("value") * 100)));
                    for (Site item : tabs.values()) item.view.getSettings().setTextZoom(zoom);
                    return;
                case "load":
                    if (!id.matches("[a-f0-9-]{36}")) return;
                    String url = message.getString("url");
                    if (!BrowserAddress.allowed(url)) {
                        error("Enter a public HTTPS website.");
                        return;
                    }
                    if (tab == null) {
                        tab = new Site(id);
                        tabs.put(id, tab);
                    }
                    hideKeyboard();
                    tab.view.loadUrl(url);
                    return;
                case "discard":
                    if (tab != null) { tabs.remove(id); destroy(tab.view); }
                    return;
            }
            if (tab == null || !id.equals(active)) return;
            WebView view = tab.view;
            switch (action) {
                case "back": if (view.canGoBack()) view.goBack(); break;
                case "forward": if (view.canGoForward()) view.goForward(); break;
                case "reload": view.reload(); break;
                case "stop": view.stopLoading(); break;
                case "clearFind": view.clearMatches(); break;
                case "find":
                    if (message.optBoolean("findNext")) view.findNext(message.optBoolean("forward"));
                    else view.findAllAsync(message.getString("text"));
                    break;
            }
        }

        private void updateTabs() {
            for (Site tab : tabs.values()) {
                boolean selected = active.equals(tab.id);
                boolean show = expanded && selected;
                tab.view.setVisibility(show ? View.VISIBLE : View.INVISIBLE);
                if (show) {
                    // The menu receives taps while open. Keep the actual site
                    // rendered behind it instead of replacing it with a blank area.
                    if (blocked) chrome.bringToFront();
                    else tab.view.bringToFront();
                    tab.view.onResume();
                }
                else tab.view.onPause();
            }
        }

        private final class Site extends WebViewClient {
            final String id;
            final WebView view;
            boolean failed, loading;
            Site(String id) {
                this.id = id;
                view = webView();
                view.setVisibility(View.INVISIBLE);
                view.getSettings().setBuiltInZoomControls(true);
                view.getSettings().setDisplayZoomControls(false);
                view.getSettings().setTextZoom(zoom);
                view.setWebViewClient(this);
                view.setWebChromeClient(new WebChromeClient() {
                    @Override public void onReceivedTitle(WebView current, String title) { changed(false); }
                    @Override public boolean onCreateWindow(WebView current, boolean dialog, boolean gesture,
                                                            android.os.Message result) {
                        if (!gesture || !expanded || blocked || !id.equals(active)) return false;
                        WebView.HitTestResult hit = current.getHitTestResult();
                        String link = hit == null || (hit.getType() != WebView.HitTestResult.SRC_ANCHOR_TYPE
                                && hit.getType() != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE) ? null : hit.getExtra();
                        if (BrowserAddress.allowed(link)) {
                            send(new JSObject().put("action", "open").put("url", link).put("id", id));
                        } else error("This site requested a pop-up. Open the link directly in the address bar.");
                        return false;
                    }
                });
                view.setFindListener((match, count, done) -> {
                    if (done && active.equals(id) && tabs.get(id) == this)
                        send(new JSObject().put("action", "find").put("id", id).put("match", match).put("count", count));
                });
                surface.addView(view, 0, 0);
            }

            void changed(boolean visit) {
                if (tabs.get(id) != this) return;
                String url = view.getUrl();
                if (!BrowserAddress.allowed(url)) return;
                String title = view.getTitle();
                send(new JSObject().put("action", "page").put("id", id).put("url", url)
                        .put("title", title == null ? "" : title.substring(0, Math.min(title.length(), 240)))
                        .put("loading", loading).put("failed", failed).put("visit", visit)
                        .put("back", view.canGoBack()).put("forward", view.canGoForward()));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (BrowserAddress.allowed(request.getUrl().toString())) return false;
                if (request.isForMainFrame()) error("Only public HTTPS websites can open here.");
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return BrowserAddress.allowed(request.getUrl().toString()) ? null : denied();
            }
            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                failed = false; loading = true; changed(false);
            }
            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) { changed(false); }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError problem) {
                if (request.isForMainFrame()) { failed = true; loading = false; changed(false); }
            }
            @Override public void onPageFinished(WebView view, String url) { loading = false; changed(true); }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (tabs.get(id) == this) BrowserPage.this.failed();
                return true;
            }
        }

        private void hideKeyboard() {
            InputMethodManager keyboard = getContext().getSystemService(InputMethodManager.class);
            if (keyboard != null && surface != null) keyboard.hideSoftInputFromWindow(surface.getWindowToken(), 0);
        }

        private void expand() {
            if (visible != null && visible != this) visible.returnToApp();
            visible = this;
            awaitingPreview = false;
            expanded = true;
            hideKeyboard();
            surface.setLayoutParams(new FrameLayout.LayoutParams(MATCH, MATCH));
            surface.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            surface.setDescendantFocusability(ViewGroup.FOCUS_AFTER_DESCENDANTS);
            surface.bringToFront();
            surface.setVisibility(View.VISIBLE);
            surface.setAlpha(1);
            chrome.onResume();
            chrome.requestFocus();
            closePage.setEnabled(true);
            updateTabs();
        }

        private void returnToApp() {
            if (chrome == null || !expanded) return;
            hideKeyboard();
            closePage.setEnabled(false);
            surface.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            surface.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
            FrameLayout.LayoutParams bounds = previewBounds();
            boolean resizeCard = this == chat && active.isEmpty()
                    && (chrome.getWidth() != bounds.width || chrome.getHeight() != bounds.height);
            if (!resizeCard) preview("returned");
            expanded = false;
            visible = null;
            // Reflow the start page at the same size as the original chat
            // card. Cropping the top of a portrait view cuts off the clock.
            if (resizeCard) {
                awaitingPreview = true;
                surface.setAlpha(0);
                surface.setPadding(0, 0, 0, 0);
                surface.setLayoutParams(bounds);
            } else {
                surface.setVisibility(View.INVISIBLE);
                chrome.onPause();
            }
            updateTabs();
        }

        private void previewWhenDrawn() {
            chrome.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override public void onComplete(long id) {
                    if (chrome == null || expanded) return;
                    preview("preview");
                    surface.setVisibility(View.INVISIBLE);
                    chrome.onPause();
                }
            });
        }

        private void preview(String event) {
            Site site = tabs.get(active);
            String url = site != null ? site.view.getUrl() : null;
            JSObject result = new JSObject().put("ticket", ticket).put("failed", site != null && site.failed)
                    .put("site", BrowserAddress.allowed(url) ? Uri.parse(url).getHost() : "HexOS Browser");
            if (this == chat && !result.getBoolean("failed", false) && chrome.getWidth() > 0 && chrome.getHeight() > 0) {
                int width = 560, height = 315;
                Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                float scale = width / (float)chrome.getWidth();
                canvas.scale(scale, scale);
                if (site != null && !blocked && site.view.getWidth() > 0 && expanded) site.view.draw(canvas);
                else chrome.draw(canvas);
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 80, bytes);
                bitmap.recycle();
                result.put("image", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
            }
            notifyListeners(event, result);
        }
    }
}
