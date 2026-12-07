package app.hexigrid.mobile;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.function.Consumer;

/** Owns one consent-backed projection. All session state belongs to the main thread. */
public final class ScreenPreviewService extends Service {
    private static final String CHANNEL = "screen-preview";
    private static final String STOP = "app.hexigrid.mobile.screen.STOP";
    private static final String SESSION = "session";
    private static final int NOTIFICATION_ID = 4732;
    private static final int MAX_EDGE = 720;
    private record Request(String id, int resultCode, Intent consent, Consumer<Boolean> done) {}
    private static Request pending;
    private static boolean cancelled;
    private static ScreenPreviewService active;

    private final Handler main = new Handler(Looper.getMainLooper());
    private HandlerThread frames;
    private Handler worker;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private boolean reading;
    private String id;

    private final MediaProjection.Callback projectionEvents = new MediaProjection.Callback() {
        @Override public void onStop() { finish(); }
        @Override public void onCapturedContentResize(int width, int height) {
            updateCaptureSize(width, height);
        }
    };

    static boolean busy() { return pending != null || active != null; }

    static void start(Context context, String id, int result, Intent consent, Consumer<Boolean> done) {
        if (busy()) { done.accept(false); return; }
        pending = new Request(id, result, consent, done);
        cancelled = false;
        try { ContextCompat.startForegroundService(context, new Intent(context, ScreenPreviewService.class).putExtra(SESSION, id)); }
        catch (RuntimeException error) { pending = null; done.accept(false); }
    }

    static void stop(String id) {
        if (pending != null && pending.id().equals(id)) cancelled = true;
        if (active != null && id.equals(active.id)) active.finish();
    }

    record Frame(boolean active, String jpeg) {}

    static void nextFrame(String id, Consumer<Frame> result) {
        ScreenPreviewService preview = active;
        if (preview == null || !id.equals(preview.id)) { result.accept(new Frame(false, "")); return; }
        if (preview.reading) { result.accept(new Frame(true, "")); return; }
        preview.read(result);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String target = intent == null ? "" : intent.getStringExtra(SESSION);
        if (intent != null && STOP.equals(intent.getAction())) {
            if (id != null && id.equals(target)) finish();
            else if (id == null) stopSelf(startId);
            return START_NOT_STICKY;
        }
        Request request = pending;
        if (request == null || !request.id().equals(target)) {
            if (id == null) stopSelf(startId);
            return START_NOT_STICKY;
        }
        pending = null;
        boolean started = false;
        try {
            id = request.id();
            promote();
            if (!cancelled) {
                beginProjection(request);
                active = this;
                started = true;
            }
        } catch (RuntimeException error) {
            // Consent can expire before Android creates the virtual display.
        } finally {
            if (!started) finish();
            request.done().accept(started);
        }
        return START_NOT_STICKY;
    }

    private void promote() {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(new NotificationChannel(CHANNEL, "Screen preview", NotificationManager.IMPORTANCE_LOW));
        }
        Intent end = new Intent(this, ScreenPreviewService.class).setAction(STOP).putExtra(SESSION, id)
            .setData(Uri.fromParts("hexigrid-screen", id, null));
        PendingIntent stop = PendingIntent.getService(this, NOTIFICATION_ID, end, PendingIntent.FLAG_IMMUTABLE);
        ServiceCompat.startForeground(this, NOTIFICATION_ID, new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("HexiGrid screen preview")
            .setContentText("Screen preview is active on this device.").setOngoing(true)
            .setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .addAction(R.mipmap.ic_launcher, "Stop preview", stop).build(),
            Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : 0);
    }

    private void beginProjection(Request request) {
        MediaProjectionManager manager = getSystemService(MediaProjectionManager.class);
        projection = manager.getMediaProjection(request.resultCode(), request.consent());
        if (projection == null) throw new IllegalStateException("Screen consent expired");
        projection.registerCallback(projectionEvents, main);
        frames = new HandlerThread("hexigrid-screen-frames");
        frames.start();
        worker = new Handler(frames.getLooper());
        Rect bounds = screenBounds();
        int[] size = previewSize(bounds.width(), bounds.height());
        reader = ImageReader.newInstance(size[0], size[1], PixelFormat.RGBA_8888, 3);
        display = projection.createVirtualDisplay("HexiGrid screen preview", size[0], size[1], density(),
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, null);
        if (display == null) throw new IllegalStateException("No screen surface");
    }

    private Rect screenBounds() {
        WindowManager windows = getSystemService(WindowManager.class);
        if (Build.VERSION.SDK_INT >= 30) return windows.getMaximumWindowMetrics().getBounds();
        DisplayMetrics metrics = new DisplayMetrics();
        windows.getDefaultDisplay().getRealMetrics(metrics);
        return new Rect(0, 0, metrics.widthPixels, metrics.heightPixels);
    }

    private int density() { return getResources().getDisplayMetrics().densityDpi; }

    private static int[] previewSize(int width, int height) {
        float scale = Math.min(1f, (float) MAX_EDGE / Math.max(width, height));
        return new int[]{Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))};
    }

    private void resize(int width, int height) {
        int[] size = previewSize(width, height);
        if (reader.getWidth() == size[0] && reader.getHeight() == size[1]) return;
        ImageReader old = reader;
        reader = ImageReader.newInstance(size[0], size[1], PixelFormat.RGBA_8888, 3);
        try {
            display.resize(size[0], size[1], density());
            display.setSurface(reader.getSurface());
        } finally { worker.post(old::close); }
    }

    private void updateCaptureSize(int width, int height) {
        if (display == null || width <= 0 || height <= 0) return;
        try { resize(width, height); }
        catch (RuntimeException error) { finish(); }
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (Build.VERSION.SDK_INT >= 34 || display == null) return;
        Rect bounds = screenBounds();
        updateCaptureSize(bounds.width(), bounds.height());
    }

    private void read(Consumer<Frame> result) {
        reading = true;
        String session = id;
        ImageReader source = reader;
        worker.post(() -> {
            String jpeg;
            try (Image image = source.acquireLatestImage()) { jpeg = image == null ? "" : encode(image); }
            catch (RuntimeException error) { jpeg = null; }
            final String frame = jpeg;
            main.post(() -> {
                boolean current = active == this && session.equals(id);
                if (current) reading = false;
                if (current && frame == null && source == reader) { finish(); current = false; }
                result.accept(new Frame(current, current && frame != null && source == reader ? frame : ""));
            });
        });
    }

    private static String encode(Image image) {
        int width = image.getWidth();
        int height = image.getHeight();
        Image.Plane plane = image.getPlanes()[0];
        ByteBuffer pixels = plane.getBuffer();
        int rowBytes = width * 4;
        if (plane.getRowStride() != rowBytes) {
            ByteBuffer packed = ByteBuffer.allocate(rowBytes * height);
            int origin = pixels.position();
            for (int row = 0; row < height; row++) {
                int offset = origin + row * plane.getRowStride();
                pixels.limit(offset + rowBytes).position(offset);
                packed.put(pixels);
            }
            packed.flip();
            pixels = packed;
        }
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        try {
            bitmap.copyPixelsFromBuffer(pixels);
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 68, output)) throw new IllegalStateException("Screen frame encoding failed");
            return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } finally { bitmap.recycle(); }
    }

    private void release() {
        if (active == this) active = null;
        id = null;
        reading = false;
        if (display != null) { display.release(); display = null; }
        if (projection != null) { projection.unregisterCallback(projectionEvents); projection.stop(); projection = null; }
        if (reader != null) { ImageReader source = reader; worker.post(source::close); reader = null; }
        if (frames != null) { frames.quitSafely(); frames = null; }
    }

    private void finish() {
        release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent rootIntent) { finish(); }
    @Override public void onDestroy() { release(); super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}
