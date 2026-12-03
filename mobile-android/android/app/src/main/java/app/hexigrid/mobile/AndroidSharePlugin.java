package app.hexigrid.mobile;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "HexiGridAndroidShare")
public class AndroidSharePlugin extends Plugin {
    private static final String READY_EVENT = "shareReady";
    @Override
    public void load() {
        super.load();
        handleOnNewIntent(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction()) || !"text/plain".equals(intent.getType())) return;
        CharSequence text;
        try { text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT); }
        catch (RuntimeException malformedExtra) { return; }
        String id = AndroidShareInbox.accept(intent.getAction(), intent.getType(), text);
        if (id != null) notifyReady(id);
    }

    @PluginMethod
    public void share(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.isEmpty() || text.length() > AndroidShareInbox.MAX_TEXT_CHARS) {
            call.reject("Provide plain text between 1 and 64,000 characters to share.");
            return;
        }
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, text);
        try {
            getActivity().startActivity(Intent.createChooser(send, "Choose an app for your draft"));
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("The Android sharesheet could not open.");
        }
    }

    @PluginMethod
    public void pending(PluginCall call) {
        AndroidShareInbox.PendingShare share = AndroidShareInbox.first();
        JSObject result = new JSObject();
        result.put("available", share != null);
        if (share != null) {
            result.put("id", share.id);
            result.put("text", share.text);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void consume(PluginCall call) {
        AndroidShareInbox.ConsumeResult consumed = AndroidShareInbox.consume(call.getString("id"));
        JSObject response = new JSObject();
        response.put("consumed", consumed.consumed);
        call.resolve(response);
        if (consumed.consumed && consumed.next != null) notifyReady(consumed.next.id);
    }

    private void notifyReady(String id) {
        JSObject event = new JSObject();
        event.put("id", id);
        notifyListeners(READY_EVENT, event, true);
    }
}
