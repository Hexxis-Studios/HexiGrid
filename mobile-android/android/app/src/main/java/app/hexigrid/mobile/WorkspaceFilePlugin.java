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
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/** File access is limited to documents explicitly selected through Android's picker. */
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

    // Pass a read grant to a compatible Android app. Game images can be several GB,
    // so only an opaque file ID and display name cross the WebView boundary.
    private final java.util.Map<String, Uri> sessionGames = new java.util.HashMap<>();
    private static final String GAME_TYPES = "(?i).+\\.(gba|nds|zip|7z|iso|gcm|rvz|gcz|ciso|dol|xci|nsp|nro|nsz|xcz|bin|elf|self|pkg|xex|xcp)";

    @PluginMethod public synchronized void chooseGame(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        openPicker(call, intent, "gameChosen");
    }

    private Uri gameUri(String id) throws Exception {
        if (!id.matches("[a-f0-9]{64}")) return null;
        Uri session = sessionGames.get(id);
        if (session != null) return session;
        for (android.content.UriPermission grant : getContext().getContentResolver().getPersistedUriPermissions()) {
            Uri uri = grant.getUri();
            if (grant.isReadPermission() && id.equals(hash(("game:" + uri).getBytes(StandardCharsets.UTF_8)))) return uri;
        }
        return null;
    }

    @ActivityCallback private void gameChosen(PluginCall call, ActivityResult result) {
        getBridge().execute(() -> finishGameChoice(call, result));
    }

    private synchronized void finishGameChoice(PluginCall call, ActivityResult result) {
        pending = false;
        if (call == null) return;
        Uri uri = pickedUri(result);
        JSObject response = new JSObject();
        if (uri == null) { response.put("selected", false); call.resolve(response); return; }
        if (!"content".equals(uri.getScheme())) { call.reject("Select a game file from your device."); return; }
        try {
            String fileName = "";
            try (Cursor c = getContext().getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) fileName = c.getString(0);
            }
            String ext = fileName.substring(fileName.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT);
            if (!fileName.matches(GAME_TYPES) || !Arrays.asList(call.getString("formats", "").split(",")).contains(ext)) {
                call.reject("Choose a file for the selected game system."); return;
            }
            boolean remember = Boolean.TRUE.equals(call.getBoolean("remember", false));
            String key = remember ? hash(("game:" + uri).getBytes(StandardCharsets.UTF_8))
                : hash(java.util.UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8));
            boolean known = gameUri(key) != null;
            if (remember) getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            else sessionGames.put(key, uri);
            response.put("selected", true);
            response.put("known", known);
            response.put("fileName", fileName.replace('/', '_').replace('\\', '_'));
            response.put("fileId", key);
            call.resolve(response);
        } catch (Exception error) { call.reject("Select a local game file that Android can keep available."); }
    }

    @PluginMethod public synchronized void openGame(PluginCall call) {
        try {
            Uri uri = gameUri(call.getString("fileId", ""));
            if (uri == null) { call.reject("Choose Change file to reconnect this game."); return; }
            String type = getContext().getContentResolver().getType(uri);
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, type == null ? "application/octet-stream" : type)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(view, "Open with your emulator"));
            call.resolve();
        } catch (Exception error) { call.reject("Check the original file and choose an installed emulator that can open it."); }
    }

    @PluginMethod public synchronized void forgetGame(PluginCall call) {
        String key = call.getString("fileId", "");
        try {
            Uri uri = gameUri(key);
            if (sessionGames.remove(key) == null && uri != null)
                getContext().getContentResolver().releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            call.resolve();
        } catch (Exception error) { call.reject("Could not release this game’s Android file permission."); }
    }

    @PluginMethod public synchronized void clearSessionGames(PluginCall call) {
        sessionGames.clear();
        call.resolve();
    }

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
        } catch (FileNotFoundException | SecurityException error) { unavailable(call); }
        catch (Exception error) { call.reject("Cannot read this file as UTF-8 text, or it is larger than 2 MB."); }
    }

    private void unavailable(PluginCall call) {
        call.reject("Android can no longer open this file. Choose it again if it moved or access changed.", "workspace_file_unavailable");
    }

    private byte[] readBytes(Uri uri) throws Exception {
        try (InputStream input = getContext().getContentResolver().openInputStream(uri); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new FileNotFoundException();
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
        catch (FileNotFoundException | SecurityException error) { unavailable(call); }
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
        } catch (FileNotFoundException | SecurityException error) {
            unavailable(call);
            return;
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
