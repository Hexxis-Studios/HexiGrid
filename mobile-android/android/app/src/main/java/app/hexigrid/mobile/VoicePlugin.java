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
import java.util.Locale;
import java.util.UUID;

@CapacitorPlugin(name = "HexiVoice")
public class VoicePlugin extends Plugin {
    private TextToSpeech engine;
    private boolean ready;

    @Override
    public void load() {
        engine = new TextToSpeech(getContext(), status -> {
            ready = status == TextToSpeech.SUCCESS;
            JSObject event = new JSObject(); event.put("ready", ready);
            notifyListeners("voicesChanged", event, true);
        });
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { emit("start", id); }
            @Override public void onDone(String id) { emit("end", id); }
            @Override public void onError(String id) { emit("error", id); }
        });
    }

    private void emit(String type, String id) {
        JSObject event = new JSObject(); event.put("type", type); event.put("id", id);
        notifyListeners("playback", event);
    }

    @PluginMethod
    public void voices(PluginCall call) {
        JSArray list = new JSArray();
        if (ready && engine.getVoices() != null) for (Voice voice : engine.getVoices()) {
            if (voice.isNetworkConnectionRequired()) continue;
            JSObject item = new JSObject(); item.put("name", voice.getName());
            item.put("lang", voice.getLocale().toLanguageTag()); item.put("localService", true);
            item.put("default", voice.equals(engine.getDefaultVoice())); list.put(item);
        }
        JSObject result = new JSObject(); result.put("voices", list); call.resolve(result);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        String voiceName = call.getString("voiceName", "");
        String id = call.getString("id", UUID.randomUUID().toString());
        if (!ready || text.isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()) { call.reject("This voice is unavailable or the text is too long."); return; }
        Voice selected = null;
        if (engine.getVoices() != null) for (Voice voice : engine.getVoices()) {
            if (voice.getName().equals(voiceName) && !voice.isNetworkConnectionRequired()) { selected = voice; break; }
        }
        if (selected == null) { call.reject("The selected local voice is unavailable."); return; }
        engine.setVoice(selected);
        engine.setSpeechRate(Math.max(0.5f, Math.min(2f, call.getFloat("rate", 1f))));
        engine.setPitch(Math.max(0.1f, Math.min(2f, call.getFloat("pitch", 1f))));
        Bundle params = new Bundle(); params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0f, Math.min(1f, call.getFloat("volume", 1f))));
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, id) == TextToSpeech.ERROR) call.reject("Voice playback could not start.");
        else call.resolve();
    }

    @PluginMethod public void stop(PluginCall call) { if (engine != null) engine.stop(); call.resolve(); }
    @Override protected void handleOnDestroy() { if (engine != null) { engine.stop(); engine.shutdown(); engine = null; } }
}
