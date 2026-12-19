package app.hexigrid.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.provider.OpenableColumns;
import android.provider.DocumentsContract.Document;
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
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/** The bridge can access only the one document selected through Android's picker. */
@CapacitorPlugin(name = "HexiWorkspaceFile")
public class WorkspaceFilePlugin extends Plugin {
    private static final int MAX_BYTES = 2_000_000;
    private Uri selected;
    private String name;
    private String selectionId;
    private boolean writable;
    private boolean pending;
    private OutputStream download;
    private String downloadId;
    private int downloadSize;
    private int written;

    @PluginMethod
    public synchronized void choose(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        openPicker(call, intent, "chosen");
    }

    private synchronized void openPicker(PluginCall call, Intent intent, String callback) {
        if (pending || download != null) { call.reject("Finish the current file picker first."); return; }
        pending = true;
        try { startActivityForResult(call, intent, callback); }
        catch (RuntimeException error) { pending = false; call.reject("Android could not open the file picker."); }
    }

    private Uri pickedUri(ActivityResult result) {
        return result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
    }

    @ActivityCallback
    private void chosen(PluginCall call, ActivityResult result) {
        getBridge().execute(() -> openPickedFile(call, result));
    }

    private synchronized void openPickedFile(PluginCall call, ActivityResult result) {
        pending = false;
        if (call == null) return;
        Uri uri = pickedUri(result);
        if (uri == null) { JSObject response = new JSObject(); response.put("selected", false); call.resolve(response); return; }
        if (!"content".equals(uri.getScheme())) { call.reject("That file is unavailable."); return; }
        try {
            byte[] bytes = readBytes(uri);
            String content = text(bytes);
            String sha256 = hash(bytes);
            String display = "Selected file";
            boolean canWrite = (result.getData().getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0;
            try (Cursor cursor = getContext().getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, Document.COLUMN_FLAGS}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int displayColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int flagsColumn = cursor.getColumnIndex(Document.COLUMN_FLAGS);
                    if (displayColumn >= 0 && !cursor.isNull(displayColumn)) display = cursor.getString(displayColumn);
                    if (flagsColumn >= 0 && !cursor.isNull(flagsColumn)) canWrite &= (cursor.getInt(flagsColumn) & Document.FLAG_SUPPORTS_WRITE) != 0;
                }
            } catch (RuntimeException ignored) { }
            selected = uri;
            name = display.replace('/', '_').replace('\\', '_');
            selectionId = java.util.UUID.randomUUID().toString();
            writable = canWrite;
            JSObject response = document(content, sha256);
            response.put("selected", true);
            response.put("selectionId", selectionId);
            call.resolve(response);
        } catch (Exception error) { call.reject("Cannot read this file as UTF-8 text, or it is larger than 2 MB."); }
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
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder result = new StringBuilder();
        for (byte value : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    private JSObject document(String content, String sha256) {
        JSObject result = new JSObject();
        result.put("content", content);
        result.put("sha256", sha256);
        result.put("name", name);
        result.put("readOnly", !writable);
        return result;
    }

    @PluginMethod
    public synchronized void read(PluginCall call) {
        if (selected == null || !selectionId.equals(call.getString("selectionId", ""))) { call.reject("Choose the file again."); return; }
        try { byte[] bytes = readBytes(selected); call.resolve(document(text(bytes), hash(bytes))); }
        catch (Exception error) { call.reject("Cannot read this file as UTF-8 text, or it is larger than 2 MB."); }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        if (selected == null || !selectionId.equals(call.getString("selectionId", ""))) { call.reject("Choose the file again."); return; }
        if (!writable) { call.reject("Android opened this file as read-only."); return; }
        String content = call.getString("content", ""); byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) { call.reject("File is larger than 2 MB."); return; }
        String expected = call.getString("expectedSha256", "");
        try {
            if (expected.isEmpty() || !hash(readBytes(selected)).equals(expected)) { call.reject("The file changed outside HexiGrid. Save a copy or reload it.", "workspace_file_changed"); return; }
        } catch (Exception error) {
            call.reject("Android could not check the current file. Your draft is still open.", "workspace_file_changed");
            return;
        }
        try {
            String written = writeVerified(selected, bytes);
            JSObject result = new JSObject(); result.put("sha256", written); call.resolve(result);
        } catch (Exception error) { call.reject("Android could not verify this write. Save a copy of your draft before reloading.", "workspace_file_write_unconfirmed"); }
    }

    private String writeVerified(Uri uri, byte[] bytes) throws Exception {
        BackupWriter.write(getContext().getContentResolver().openOutputStream(uri, "wt"), bytes);
        if (!Arrays.equals(readBytes(uri), bytes)) throw new java.io.IOException("The saved file differs from the draft.");
        return hash(bytes);
    }

    // The WebView's private blob URLs cannot be given to Android's download manager.
    // Only the destination chosen here is writable, and only for this transfer.
    @PluginMethod
    public synchronized void createDownload(PluginCall call) {
        String filename = call.getString("filename", "");
        int size = call.getInt("size", 0);
        if (!filename.matches("[A-Za-z0-9][A-Za-z0-9._ -]{0,179}") || size <= 0 || size > 64 * 1024 * 1024) {
            call.reject("Invalid download name or size.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        openPicker(call, intent, "downloadPicked");
    }

    @ActivityCallback
    private void downloadPicked(PluginCall call, ActivityResult result) {
        getBridge().execute(() -> beginDownload(call, result));
    }

    private synchronized void beginDownload(PluginCall call, ActivityResult result) {
        pending = false;
        if (call == null) return;
        Uri uri = pickedUri(result);
        JSObject response = new JSObject();
        if (uri == null) { call.resolve(response); return; }
        if (!"content".equals(uri.getScheme()) || uri.equals(selected)) {
            call.reject("Choose a separate destination for the download.");
            return;
        }
        try {
            download = getContext().getContentResolver().openOutputStream(uri, "wt");
            if (download == null) throw new java.io.IOException();
            downloadId = java.util.UUID.randomUUID().toString();
            downloadSize = call.getInt("size", 0);
            written = 0;
            response.put("downloadId", downloadId);
            call.resolve(response);
        } catch (Exception error) { closeDownload(); call.reject("Android could not open the download destination."); }
    }

    @PluginMethod
    public synchronized void writeDownload(PluginCall call) {
        if (download == null || !downloadId.equals(call.getString("downloadId", ""))) {
            call.reject("This download is no longer open.");
            return;
        }
        if (call.getBoolean("cancel", false)) { closeDownload(); call.resolve(); return; }
        try {
            String data = call.getString("data", "");
            if (call.getInt("offset", -1) != written || data.isEmpty() || data.length() > 262144) throw new java.io.IOException();
            byte[] bytes = Base64.decode(data, Base64.NO_WRAP);
            if (bytes.length == 0 || bytes.length > downloadSize - written) throw new java.io.IOException();
            download.write(bytes);
            written += bytes.length;
            if (written == downloadSize) {
                download.close();
                download = null;
                downloadId = null;
            }
            JSObject response = new JSObject();
            response.put("written", written);
            call.resolve(response);
        } catch (Exception error) { closeDownload(); call.reject("Android could not finish the download. The copy may be incomplete."); }
    }

    private synchronized void closeDownload() {
        if (download != null) try { download.close(); } catch (Exception ignored) { }
        download = null;
        downloadId = null;
    }

    @Override
    protected void handleOnDestroy() {
        closeDownload();
        super.handleOnDestroy();
    }

    @PluginMethod
    public synchronized void saveCopy(PluginCall call) {
        if (selected == null || !selectionId.equals(call.getString("selectionId", ""))) { call.reject("Choose the file again."); return; }
        String content = call.getString("content", "");
        if (content.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) { call.reject("File is larger than 2 MB."); return; }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("text/plain");
        intent.putExtra(Intent.EXTRA_TITLE, name + " copy.txt");
        openPicker(call, intent, "copied");
    }

    @ActivityCallback
    private void copied(PluginCall call, ActivityResult result) {
        getBridge().execute(() -> savePickedCopy(call, result));
    }

    private synchronized void savePickedCopy(PluginCall call, ActivityResult result) {
        pending = false;
        if (call == null) return;
        Uri uri = pickedUri(result);
        JSObject response = new JSObject();
        if (uri == null) { response.put("saved", false); call.resolve(response); return; }
        if (!"content".equals(uri.getScheme()) || uri.equals(selected) || !call.getString("selectionId", "").equals(selectionId)) {
            call.reject("Choose a separate destination for your draft.");
            return;
        }
        try {
            writeVerified(uri, call.getString("content", "").getBytes(StandardCharsets.UTF_8));
            response.put("saved", true);
            call.resolve(response);
        } catch (Exception error) { call.reject("Android could not verify the draft copy. Your draft is still open."); }
    }
}
