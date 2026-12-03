(() => {
  const plugin = window.Capacitor?.Plugins?.HexiVoice || window.Capacitor?.registerPlugin?.('HexiVoice');
  if (!plugin) return;
  let voices = [], current = null, sequence = 0;
  const listeners = new Set();
  const refresh = async () => {
    try { voices = (await plugin.voices()).voices || []; listeners.forEach(fn => fn()); } catch { voices = []; }
  };
  Promise.resolve(plugin.addListener('voicesChanged', refresh)).then(refresh).catch(() => {});
  Promise.resolve(plugin.addListener('playback', event => {
    if (!current || event.id !== `${current.id}-${current.index}`) return;
    if (event.type === 'start' && current.index === 0) current.utterance.onstart?.();
    if (event.type === 'error') { const failed = current; current = null; failed.utterance.onerror?.(); }
    if (event.type === 'end') {
      const task = current;
      task.index += 1;
      if (task.index >= task.parts.length) { current = null; task.utterance.onend?.(); }
      else void playPart(task);
    }
  })).catch(() => {});
  async function playPart(task) {
    try {
      await plugin.speak({ id: `${task.id}-${task.index}`, text: task.parts[task.index], voiceName: task.utterance.voice?.name || '', rate: task.utterance.rate, pitch: task.utterance.pitch, volume: task.utterance.volume });
    } catch { if (current === task) { current = null; task.utterance.onerror?.(); } }
  }
  class Utterance {
    constructor(text) { this.text = text; this.rate = 1; this.pitch = 1; this.volume = 1; this.voice = null; }
  }
  function splitText(value) {
    const parts = [];
    let text = String(value);
    while (text.length > 3000) {
      let end = 3000;
      if (/[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
      const boundary = text.slice(0, end).search(/\s+\S*$/);
      if (boundary >= 1500) end = boundary + 1;
      parts.push(text.slice(0, end));
      text = text.slice(end);
    }
    if (text) parts.push(text);
    return parts;
  }
  const engine = {
    getVoices: () => voices.slice(),
    addEventListener: (event, fn) => { if (event === 'voiceschanged') listeners.add(fn); },
    cancel: () => { current = null; void plugin.stop().catch(() => {}); },
    speak: utterance => {
      const parts = splitText(utterance.text);
      if (!parts.length) return;
      const task = { utterance, parts, index: 0, id: `hexigrid-${++sequence}` };
      current = task; void playPart(task);
    }
  };
  window.HexiGridAndroidVoice = { engine, Utterance };
})();
