package app.hexigrid.mobile;

import com.getcapacitor.BridgeActivity;
import android.content.Intent;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SpeechPlugin.class);
        registerPlugin(VoicePlugin.class);
        registerPlugin(ProviderHttpPlugin.class);
        registerPlugin(ProviderKeyPlugin.class);
        registerPlugin(AgentLinkVaultPlugin.class);
        registerPlugin(AgentLinkRelayPlugin.class);
        registerPlugin(BackupFilePlugin.class);
        registerPlugin(WorkspaceFilePlugin.class);
        registerPlugin(CallSessionPlugin.class);
        registerPlugin(AndroidSharePlugin.class);
        registerPlugin(AndroidAgentAppBridgePlugin.class);
        registerPlugin(ComputersOpenUrlPlugin.class);
        super.onCreate(savedInstanceState);
        AgentLinkBootReceiver.startIfEnabled(getApplicationContext());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // The bridge has received the intent. Clear it so Activity recreation cannot replay it.
        setIntent(new Intent(Intent.ACTION_MAIN));
    }
}
