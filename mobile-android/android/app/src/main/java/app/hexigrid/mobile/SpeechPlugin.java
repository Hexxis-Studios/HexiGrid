package app.hexigrid.mobile;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Locale;

@CapacitorPlugin(name = "HexiSpeech", permissions = @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }))
public class SpeechPlugin extends Plugin {
    private static volatile SpeechPlugin instance;
    private SpeechRecognizer recognizer;
    private PluginCall pendingStart;

    @Override public void load() { instance = this; }

    static void stopCallRecognition() {
        SpeechPlugin current = instance;
        if (current != null) current.stopActiveRecognition();
    }

    private void stopActiveRecognition() {
        getActivity().runOnUiThread(() -> {
            synchronized (SpeechPlugin.this) {
                if (pendingStart != null) { pendingStart.reject("Speech recognition was cancelled."); pendingStart = null; }
                SpeechRecognizer session = recognizer;
                if (session != null) {
                    try { session.cancel(); } catch (RuntimeException ignored) { }
                    release(session);
                }
            }
        });
    }

    @PluginMethod
    public synchronized void start(PluginCall call) {
        if (pendingStart != null || recognizer != null) { call.reject("Speech recognition is already active."); return; }
        pendingStart = call;
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "permissionResult");
            return;
        }
        startRecognition(call);
    }

    @PermissionCallback
    private synchronized void permissionResult(PluginCall call) {
        if (pendingStart != call) return;
        if (getPermissionState("microphone") != PermissionState.GRANTED) { pendingStart = null; call.reject("Microphone permission was declined."); }
        else startRecognition(call);
    }

    private void emit(String type, String text) {
        JSObject event = new JSObject();
        event.put("type", type);
        if (text != null) event.put("text", text);
        notifyListeners("speech", event);
    }

    private void startRecognition(PluginCall call) {
        boolean remote = call.getBoolean("remote", false);
        getActivity().runOnUiThread(() -> {
            synchronized (this) {
                if (pendingStart != call) return;
                String id = call.getString("sessionId", "");
                if (call.getBoolean("requireActiveCall", false) &&
                        (!id.equals(CallSessionService.activeSession()) || CallSessionService.isMuted())) {
                    pendingStart = null;
                    call.reject("The call microphone is no longer active.");
                    return;
                }
                if (!SpeechRecognizer.isRecognitionAvailable(getContext())) { pendingStart = null; call.reject("Speech recognition is unavailable on this device."); return; }
                if (!remote && (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()))) {
                    pendingStart = null; call.reject("On-device speech recognition is unavailable. Enable browser-service transcription to use an external speech service."); return;
                }
                try { recognizer = remote ? SpeechRecognizer.createSpeechRecognizer(getContext()) : SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext()); }
                catch (RuntimeException error) { pendingStart = null; call.reject("Unable to create speech recognition.", error); return; }
                pendingStart = null;
            }
            final SpeechRecognizer session = recognizer;
            session.setRecognitionListener(new RecognitionListener() {
                public void onReadyForSpeech(Bundle p) { if (isCurrent(session)) emit("ready", null); }
                public void onBeginningOfSpeech() {}
                public void onRmsChanged(float rms) {}
                public void onBufferReceived(byte[] data) {}
                public void onEndOfSpeech() {}
                public void onError(int error) { if (release(session)) emit("error", String.valueOf(error)); }
                public void onResults(Bundle results) { if (!release(session)) return; ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); emit("final", texts == null || texts.isEmpty() ? "" : texts.get(0)); }
                public void onPartialResults(Bundle results) { if (!isCurrent(session)) return; ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); if (texts != null && !texts.isEmpty()) emit("partial", texts.get(0)); }
                public void onEvent(int eventType, Bundle params) {}
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", Locale.getDefault().toLanguageTag()));
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            try { session.startListening(intent); call.resolve(); }
            catch (RuntimeException error) { release(session); call.reject("Unable to start speech recognition.", error); }
        });
    }

    private synchronized boolean isCurrent(SpeechRecognizer session) { return recognizer == session; }
    private synchronized boolean release(SpeechRecognizer session) {
        if (recognizer != session || session == null) return false;
        recognizer = null; session.destroy(); return true;
    }

    @PluginMethod
    public synchronized void stop(PluginCall call) {
        if (pendingStart != null) { pendingStart.reject("Speech recognition was cancelled."); pendingStart = null; }
        getActivity().runOnUiThread(() -> { SpeechRecognizer session = recognizer; if (session != null) { session.cancel(); release(session); } call.resolve(); });
    }

    @Override
    protected void handleOnDestroy() {
        release(recognizer);
        if (instance == this) instance = null;
    }
}
