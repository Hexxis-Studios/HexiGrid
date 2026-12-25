package app.hexigrid.mobile;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.view.Gravity;
import android.content.Intent;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SpeechPlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(ProviderHttpPlugin.class);
        registerPlugin(McpHttpPlugin.class);
        registerPlugin(ProviderKeyPlugin.class);
        registerPlugin(ChatGptSignInPlugin.class);
        registerPlugin(GoogleAccountPlugin.class);
        registerPlugin(AgentLinkVaultPlugin.class);
        registerPlugin(AgentLinkRelayPlugin.class);
        registerPlugin(BackupFilePlugin.class);
        registerPlugin(WorkspaceFilePlugin.class);
        registerPlugin(CallSessionPlugin.class);
        // Capacitor installs the builder's listener list after plugin load().
        // Register page callbacks on that list so they survive startup.
        ScreenPreviewPlugin preview = new ScreenPreviewPlugin();
        bridgeBuilder.addPluginInstance(preview).addWebViewListener(preview.page);
        registerPlugin(AndroidSharePlugin.class);
        registerPlugin(ReplyReportPlugin.class);
        registerPlugin(ComputersOpenUrlPlugin.class);
        NavigationPlugin navigation = new NavigationPlugin();
        HexiBrowserPlugin browser = new HexiBrowserPlugin();
        bridgeBuilder.addPluginInstance(navigation).addWebViewListener(navigation.page);
        bridgeBuilder.addPluginInstance(browser).addWebViewListener(browser.session);
        // Keep the existing launch artwork until the WebView has a frame
        // to draw. Activity creation alone can precede it by several seconds.
        FrameLayout opening = new FrameLayout(this);
        opening.setBackgroundColor(getColor(R.color.boot_background));
        ImageView artwork = new ImageView(this);
        artwork.setImageResource(R.drawable.hexigrid_startup_signal);
        artwork.setScaleType(ImageView.ScaleType.CENTER);
        artwork.setContentDescription("Opening HexiGrid");
        opening.addView(artwork, -1, -1);
        Runnable reveal = () -> {
            if (opening.getParent() instanceof android.view.ViewGroup) {
                ((android.view.ViewGroup) opening.getParent()).removeView(opening);
            }
        };
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override public void onPageCommitVisible(WebView view, String url) {
                if (opening.getParent() == null) return;
                view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long id) { reveal.run(); }
                });
            }
            @Override public void onPageLoaded(WebView view) { reveal.run(); }
        });
        super.onCreate(savedInstanceState);
        if (bridge != null) {
            addContentView(opening, new android.view.ViewGroup.LayoutParams(-1, -1));
            // A WebView renderer can fail to start immediately after an update.
            // Keep the artwork until a frame arrives and let the user retry.
            opening.postDelayed(() -> {
                if (opening.getParent() == null || isFinishing() || isDestroyed()) return;
                Button retry = new Button(this);
                retry.setText("Taking longer than usual. Tap to retry");
                retry.setAllCaps(false);
                retry.setOnClickListener(v -> { v.setEnabled(false); recreate(); });
                FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
                params.bottomMargin = Math.round(64 * getResources().getDisplayMetrics().density);
                opening.addView(retry, params);
            }, 10000);
        }
        AgentLinkBootReceiver.startIfEnabled(getApplicationContext());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // The bridge has received the intent. Clear it so Activity recreation cannot replay it.
        setIntent(new Intent(Intent.ACTION_MAIN));
    }
}
