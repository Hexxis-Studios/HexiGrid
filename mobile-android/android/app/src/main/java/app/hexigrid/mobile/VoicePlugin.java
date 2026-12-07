package app.hexigrid.mobile;

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

@CapacitorPlugin(name = "HexiVoice")
public class VoicePlugin extends Plugin {
    private record Catalog(JSArray list, Map<String, Voice> byName) {}
    private final ExecutorService voiceWorker = Executors.newSingleThreadExecutor(task -> new Thread(task, "hexigrid-voice"));
    private volatile Catalog catalog = new Catalog(new JSArray(), Collections.emptyMap());
    private volatile boolean destroyed;
    private boolean refreshOnResume;
    private TextToSpeech engine;
    private boolean ready;

    @Override
    public void load() {
        runVoiceTask(() -> {
            if (destroyed) return;
            try {
                engine = new TextToSpeech(getContext().getApplicationContext(), status -> runVoiceTask(() -> {
                    ready = engine != null && status == TextToSpeech.SUCCESS;
                    refreshCatalog();
                }));
                engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { emit("start", id); }
                    @Override public void onDone(String id) { emit("end", id); }
                    @Override public void onError(String id) { emit("error", id); }
                });
            } catch (RuntimeException unavailable) {
                ready = false;
                refreshCatalog();
            }
        });
    }

    private boolean runVoiceTask(Runnable task) {
        try { voiceWorker.execute(task); return true; }
        catch (RejectedExecutionException closed) { return false; }
    }

    private void refreshCatalog() {
        if (destroyed) return;
        JSArray list = new JSArray();
        Map<String, Voice> byName = new HashMap<>();
        // getDefaultVoice also reads the catalog from the TTS service. Do that once.
        Set<Voice> voices;
        Voice defaultVoice;
        try {
            voices = ready ? engine.getVoices() : null;
            defaultVoice = voices == null || voices.isEmpty() ? null : engine.getDefaultVoice();
        } catch (RuntimeException unavailable) { return; }
        if (voices != null) {
            for (Voice voice : voices) {
                if (voice.isNetworkConnectionRequired()) continue;
                byName.put(voice.getName(), voice);
                JSObject item = new JSObject();
                item.put("name", voice.getName());
                item.put("lang", voice.getLocale().toLanguageTag());
                item.put("localService", true);
                item.put("default", defaultVoice != null && voice.getName().equals(defaultVoice.getName()));
                list.put(item);
            }
        }
        if (destroyed) return;
        catalog = new Catalog(list, byName);
        JSObject event = new JSObject();
        event.put("ready", ready);
        notifyListeners("voicesChanged", event, true);
    }

    private void emit(String type, String id) {
        if (destroyed) return;
        JSObject event = new JSObject(); event.put("type", type); event.put("id", id);
        notifyListeners("playback", event);
    }

    @PluginMethod
    public void voices(PluginCall call) {
        JSObject result = new JSObject();
        result.put("voices", catalog.list());
        call.resolve(result);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        if (!runVoiceTask(() -> {
            try { play(call); }
            catch (RuntimeException failure) { call.reject("Voice playback could not start."); }
        })) call.reject("Voice playback is unavailable.");
    }

    private void play(PluginCall call) {
        String text = call.getString("text", "");
        String voiceName = call.getString("voiceName", "");
        String id = call.getString("id", UUID.randomUUID().toString());
        if (destroyed || !ready || text.isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()) { call.reject("This voice is unavailable or the text is too long."); return; }
        Voice selected = catalog.byName().get(voiceName);
        if (selected == null) { call.reject("The selected local voice is unavailable."); return; }
        if (engine.setVoice(selected) != TextToSpeech.SUCCESS) { call.reject("The selected local voice could not be loaded."); return; }
        engine.setSpeechRate(Math.max(0.5f, Math.min(2f, call.getFloat("rate", 1f))));
        engine.setPitch(Math.max(0.1f, Math.min(2f, call.getFloat("pitch", 1f))));
        Bundle params = new Bundle(); params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0f, Math.min(1f, call.getFloat("volume", 1f))));
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, id) == TextToSpeech.ERROR) call.reject("Voice playback could not start.");
        else call.resolve();
    }

    @PluginMethod public void stop(PluginCall call) {
        if (!runVoiceTask(() -> {
            try {
                if (engine != null) engine.stop();
                call.resolve();
            } catch (RuntimeException failure) { call.reject("Voice playback could not stop."); }
        })) call.resolve();
    }

    @Override protected void handleOnStop() { refreshOnResume = true; }

    @Override protected void handleOnResume() {
        if (!refreshOnResume) return;
        refreshOnResume = false;
        runVoiceTask(this::refreshCatalog);
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        runVoiceTask(() -> {
            if (engine == null) return;
            try { engine.shutdown(); }
            catch (RuntimeException unavailable) { /* Android already released the engine. */ }
            engine = null;
        });
        voiceWorker.shutdown();
    }
}
