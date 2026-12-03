(() => {
  const plugin = window.Capacitor?.Plugins?.HexiSpeech || window.Capacitor?.registerPlugin?.('HexiSpeech');
  if (!plugin) return;
  class AndroidSpeechRecognition {
    constructor() { this.processLocally = true; this.lang = navigator.language || 'en-US'; this.listener = null; this.running = false; this.generation = 0; this.stopping = Promise.resolve(); }
    async start() {
      if (this.running) return;
      this.running = true;
      const generation = ++this.generation;
      const current = () => this.running && this.generation === generation;
      try {
        await this.stopping;
        if (!current()) return;
        const listener = await plugin.addListener('speech', event => {
          if (!current()) return;
          if (event.type === 'ready') this.onstart?.();
          if (event.type === 'partial' || event.type === 'final') {
            const result = [{ transcript: event.text || '' }];
            result.isFinal = event.type === 'final';
            this.onresult?.({ resultIndex: 0, results: [result] });
          }
          if (event.type === 'final') this.finish();
          if (event.type === 'error') {
            // Android reports silence (6) and no match (7) during normal
            // continuous dictation. Let the call loop restart recognition;
            // only actual recognizer/device failures should mute the call.
            if (!['6', '7'].includes(String(event.text))) this.onerror?.({ error: `Android speech error ${event.text}` });
            this.finish();
          }
        });
        if (!current()) { await listener.remove(); return; }
        this.listener = listener;
        await plugin.start({ remote: !this.processLocally, language: this.lang });
        if (!current()) { await plugin.stop().catch(() => {}); return; }
        if (this.hexigridCallAgent) {
          if (!window.HexiGridAndroidCall) throw new Error('Android could not keep this call active in the background.');
          const session = await window.HexiGridAndroidCall.start({ agentName: this.hexigridCallAgent });
          if (session?.backgroundSupported === false) this.onbackgroundunsupported?.();
        }
      } catch (error) {
        if (!current()) return;
        await plugin.stop().catch(() => {});
        this.onerror?.({ error: error.message || 'Speech recognition unavailable' });
        this.finish();
      }
    }
    finish() { this.running = false; this.listener?.remove(); this.listener = null; this.onend?.(); }
    abort() { if (!this.running) return; this.running = false; ++this.generation; this.listener?.remove(); this.listener = null; this.stopping = plugin.stop().catch(() => {}); }
    stop() { this.abort(); }
  }
  window.SpeechRecognition = AndroidSpeechRecognition;
})();
