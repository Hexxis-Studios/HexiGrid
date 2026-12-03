package app.hexigrid.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.database.Cursor;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** The bridge can access only the one document selected through Android's picker. */
@CapacitorPlugin(name = "HexiWorkspaceFile")
public class WorkspaceFilePlugin extends Plugin {
    private static final int MAX_BYTES = 2_000_000;
    private Uri selected;
    private String name;
    private String selectionId;
    private boolean pending;

    @PluginMethod
    public synchronized void choose(PluginCall call) {
        if (pending) { call.reject("Finish choosing a file first."); return; }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        pending = true;
        try { startActivityForResult(call, intent, "chosen"); }
        catch (RuntimeException error) { pending = false; call.reject("Android could not open the file picker."); }
    }

    @ActivityCallback
    private synchronized void chosen(PluginCall call, ActivityResult result) {
        pending = false;
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) { JSObject response = new JSObject(); response.put("selected", false); call.resolve(response); return; }
        if (!"content".equals(uri.getScheme())) { call.reject("That file is unavailable."); return; }
        String display = "Selected file";
        try (Cursor cursor = getContext().getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) display = cursor.getString(0);
        } catch (RuntimeException ignored) { }
        selected = uri;
        name = display.replace('/', '_').replace('\\', '_');
        selectionId = java.util.UUID.randomUUID().toString();
        JSObject response = new JSObject(); response.put("selected", true); response.put("name", name); response.put("selectionId", selectionId); call.resolve(response);
    }

    private byte[] readBytes(Uri uri) throws Exception {
        try (InputStream input = getContext().getContentResolver().openInputStream(uri); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new Exception();
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) { if (output.size() + count > MAX_BYTES) throw new Exception("File is larger than 2 MB."); output.write(buffer, 0, count); }
            return output.toByteArray();
        }
    }

    private static String text(byte[] bytes) throws Exception {
        return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
    }
    private static String hash(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes); StringBuilder result = new StringBuilder();
        for (byte value : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    @PluginMethod
    public synchronized void read(PluginCall call) {
        if (selected == null || !selectionId.equals(call.getString("selectionId", ""))) { call.reject("Choose the file again."); return; }
        try { byte[] bytes = readBytes(selected); JSObject result = new JSObject(); result.put("name", name); result.put("content", text(bytes)); result.put("sha256", hash(bytes)); call.resolve(result); }
        catch (Exception error) { call.reject("Cannot read this file as UTF-8 text, or it is larger than 2 MB."); }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        if (selected == null || !selectionId.equals(call.getString("selectionId", ""))) { call.reject("Choose the file again."); return; }
        String content = call.getString("content", ""); byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) { call.reject("File is larger than 2 MB."); return; }
        String expected = call.getString("expectedSha256", "");
        try {
            if (expected.isEmpty() || !hash(readBytes(selected)).equals(expected)) { call.reject("The file changed outside HexiGrid. Reload before saving.", "workspace_file_changed"); return; }
            BackupWriter.write(getContext().getContentResolver().openOutputStream(selected, "wt"), bytes);
            JSObject result = new JSObject(); result.put("name", name); result.put("sha256", hash(bytes)); call.resolve(result);
        } catch (Exception error) { call.reject("The file could not be saved completely. Check it in your file app before trying again."); }
    }
}
