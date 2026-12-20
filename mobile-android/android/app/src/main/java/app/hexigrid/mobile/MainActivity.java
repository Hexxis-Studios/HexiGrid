package app.hexigrid.mobile;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import android.webkit.WebView;
import android.widget.ImageView;
import android.content.Intent;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SpeechPlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(ProviderHttpPlugin.class);
        registerPlugin(ProviderKeyPlugin.class);
        registerPlugin(ChatGptSignInPlugin.class);
        registerPlugin(GoogleAccountPlugin.class);
        registerPlugin(AgentLinkVaultPlugin.class);
        registerPlugin(AgentLinkRelayPlugin.class);
        registerPlugin(BackupFilePlugin.class);
        registerPlugin(WorkspaceFilePlugin.class);
        registerPlugin(CallSessionPlugin.class);
        registerPlugin(ScreenPreviewPlugin.class);
        registerPlugin(AndroidSharePlugin.class);
        registerPlugin(ReplyReportPlugin.class);
        registerPlugin(ComputersOpenUrlPlugin.class);
        registerPlugin(NavigationPlugin.class);
        // Keep the existing launch artwork until the WebView has a frame
        // to draw. Activity creation alone can precede it by several seconds.
        ImageView opening = new ImageView(this);
        opening.setImageResource(R.drawable.hexigrid_startup_signal);
        opening.setScaleType(ImageView.ScaleType.CENTER);
        opening.setBackgroundColor(getColor(R.color.boot_background));
        opening.setContentDescription("Opening HexiGrid");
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
            @Override public void onReceivedError(WebView view) { reveal.run(); }
        });
        super.onCreate(savedInstanceState);
        if (bridge != null) {
            addContentView(opening, new android.view.ViewGroup.LayoutParams(-1, -1));
            opening.postDelayed(reveal, 8000);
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
