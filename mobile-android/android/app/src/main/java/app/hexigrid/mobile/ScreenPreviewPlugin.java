package app.hexigrid.mobile;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "HexiScreenPreview")
public final class ScreenPreviewPlugin extends Plugin {
    private PluginCall picker;
    private ActivityResult approval;
    private boolean cancelled;
    private boolean resumed;
    private String owner = "";
    private final WebViewListener page = new WebViewListener() {
        @Override public void onPageStarted(WebView view) { cancelAll(); }
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            cancelAll();
            return false;
        }
    };

    @Override public void load() { getBridge().addWebViewListener(page); }

    @PluginMethod public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (!resumed || !id.matches("[a-zA-Z0-9-]{8,80}")) { call.reject("Open Calls before starting screen preview."); return; }
            if (picker != null || ScreenPreviewService.busy()) { call.reject("Finish the current screen preview first."); return; }
            MediaProjectionManager manager = getContext().getSystemService(MediaProjectionManager.class);
            if (manager == null) { call.reject("Screen preview is unavailable on this phone."); return; }
            picker = call;
            cancelled = false;
            try {
                // Selecting another app brings it to the foreground. This preview only runs in HexiGrid.
                Intent chooser = Build.VERSION.SDK_INT >= 34
                    ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                    : manager.createScreenCaptureIntent();
                startActivityForResult(call, chooser, "consentResult");
            }
            catch (RuntimeException error) { picker = null; call.reject("Android could not open the screen chooser."); }
        });
    }

    @ActivityCallback private void consentResult(PluginCall call, ActivityResult result) {
        if (call == null || picker != call) return;
        if (cancelled || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            picker = null;
            selected(call, false);
            return;
        }
        approval = result;
        startApprovedPreview();
    }

    private void startApprovedPreview() {
        if (!resumed || approval == null || picker == null) return;
        PluginCall call = picker;
        ActivityResult consent = approval;
        picker = null;
        approval = null;
        String id = call.getString("id", "");
        owner = id;
        ScreenPreviewService.start(getContext(), id, consent.getResultCode(), consent.getData(), started -> {
            if (started && id.equals(owner)) selected(call, true);
            else if (!id.equals(owner)) selected(call, false);
            else {
                owner = "";
                call.reject("Android could not start the selected screen preview.");
            }
        });
    }

    private static void selected(PluginCall call, boolean value) {
        JSObject result = new JSObject();
        result.put("selected", value);
        call.resolve(result);
    }

    @PluginMethod public void frame(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (!resumed || id.isEmpty() || !id.equals(owner)) { sendFrame(call, new ScreenPreviewService.Frame(false, "")); return; }
            ScreenPreviewService.nextFrame(id, frame -> {
                boolean current = id.equals(owner) && resumed;
                sendFrame(call, current ? frame : new ScreenPreviewService.Frame(false, ""));
            });
        });
    }

    private static void sendFrame(PluginCall call, ScreenPreviewService.Frame frame) {
        JSObject result = new JSObject();
        result.put("active", frame.active());
        if (!frame.jpeg().isEmpty()) result.put("jpeg", frame.jpeg());
        call.resolve(result);
    }

    @PluginMethod public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (picker != null && id.equals(picker.getString("id", ""))) cancelPicker();
            if (!id.isEmpty() && id.equals(owner)) endPreview();
            call.resolve();
        });
    }

    private void cancelPicker() {
        cancelled = true;
        if (approval != null && picker != null) {
            PluginCall call = picker;
            picker = null;
            approval = null;
            selected(call, false);
        }
    }

    private void endPreview() {
        String id = owner;
        owner = "";
        if (!id.isEmpty()) ScreenPreviewService.stop(id);
    }

    private void cancelAll() { cancelPicker(); endPreview(); }

    @Override protected void handleOnResume() { resumed = true; startApprovedPreview(); }
    @Override protected void handleOnPause() { resumed = false; }
    @Override protected void handleOnStop() {
        endPreview();
        if (approval != null) cancelPicker();
    }
    @Override protected void handleOnDestroy() { cancelAll(); getBridge().removeWebViewListener(page); }
}
