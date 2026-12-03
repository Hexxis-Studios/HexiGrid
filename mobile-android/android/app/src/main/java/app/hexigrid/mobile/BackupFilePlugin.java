package app.hexigrid.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.charset.CodingErrorAction;
import org.json.JSONObject;

@CapacitorPlugin(name = "HexiBackupFile")
public class BackupFilePlugin extends Plugin {
    private static final int MAX_BACKUP_BYTES = 32_000_000;
    private boolean pending;

    @PluginMethod
    public synchronized void open(PluginCall call) {
        if (pending) { call.reject("Finish the current backup file action first."); return; }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        pending = true;
        try { startActivityForResult(call, intent, "opened"); }
        catch (RuntimeException error) { pending = false; call.reject("The Android file picker could not open."); }
    }

    @ActivityCallback
    private void opened(PluginCall call, ActivityResult result) {
        if (call == null) { synchronized (this) { pending = false; } return; }
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            synchronized (this) { pending = false; }
            JSObject response = new JSObject(); response.put("selected", false); call.resolve(response); return;
        }
        if (!"content".equals(uri.getScheme())) { synchronized (this) { pending = false; } call.reject("The selected backup is unavailable."); return; }
        String name = "Encrypted HexiGrid backup";
        try (android.database.Cursor cursor = getContext().getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) name = cursor.getString(0).replace('/', '_').replace('\\', '_');
        } catch (RuntimeException ignored) { }
        final String selectedName = name;
        new Thread(() -> {
            try {
                String content = readBackup(uri);
                JSObject response = new JSObject(); response.put("selected", true); response.put("name", selectedName); response.put("content", content); call.resolve(response);
            } catch (Exception error) { call.reject("Choose a valid encrypted HexiGrid backup smaller than 32 MB."); }
            finally { synchronized (this) { pending = false; } }
        }, "hexigrid-backup-open").start();
    }

    private String readBackup(Uri uri) throws Exception {
        byte[] bytes;
        try (InputStream input = getContext().getContentResolver().openInputStream(uri); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new Exception();
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_BACKUP_BYTES) throw new Exception();
                output.write(buffer, 0, count);
            }
            bytes = output.toByteArray();
        }
        String content = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(java.nio.ByteBuffer.wrap(bytes)).toString();
        JSONObject envelope = new JSONObject(content);
        if (!"hexigrid-browser-vault".equals(envelope.optString("format")) || !"backup".equals(envelope.optString("purpose")) || envelope.optString("ciphertext").isEmpty()) throw new Exception();
        return content;
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        if (pending) { call.reject("Finish the current save first."); return; }
        String content = call.getString("content", "");
        if (content.length() > 32_000_000) { call.reject("The encrypted backup is too large to save this way."); return; }
        try {
            JSONObject envelope = new JSONObject(content);
            if (!"hexigrid-browser-vault".equals(envelope.optString("format")) || !"backup".equals(envelope.optString("purpose")) || envelope.optString("ciphertext").isEmpty()) throw new IllegalArgumentException();
        } catch (Exception error) { call.reject("Only an encrypted HexiGrid backup can be saved here."); return; }
        String name = call.getString("filename", "hexigrid-backup.json");
        if (!name.matches("[A-Za-z0-9._-]{1,120}\\.json")) name = "hexigrid-backup.json";
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, name);
        pending = true;
        try { startActivityForResult(call, intent, "saved"); }
        catch (RuntimeException error) { pending = false; call.reject("The Android file picker could not open.", error); }
    }

    @ActivityCallback
    private void saved(PluginCall call, ActivityResult result) {
        if (call == null) { synchronized (this) { pending = false; } return; }
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) { synchronized (this) { pending = false; } JSObject response = new JSObject(); response.put("saved", false); call.resolve(response); return; }
        if (!"content".equals(uri.getScheme())) { synchronized (this) { pending = false; } call.reject("The selected destination is unavailable."); return; }
        String content = call.getString("content", "");
        new Thread(() -> {
            try {
                BackupWriter.write(getContext().getContentResolver().openOutputStream(uri, "wt"), content.getBytes(StandardCharsets.UTF_8));
                JSObject response = new JSObject(); response.put("saved", true); call.resolve(response);
            } catch (Exception error) { call.reject("Backup could not be saved completely. Choose another name or location and try again; the incomplete file may remain."); }
            finally { synchronized (this) { pending = false; } }
        }, "hexigrid-backup-save").start();
    }
}
