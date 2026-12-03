(() => {
  const BAND_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

  class HexiGridAudioEngine {
    constructor(media) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('This browser does not provide the Web Audio API.');
      this.context = new Context();
      this.media = media;
      this.source = this.context.createMediaElementSource(media);
      this.filters = BAND_FREQUENCIES.map(frequency => {
        const filter = this.context.createBiquadFilter();
        filter.type = 'peaking'; filter.frequency.value = frequency; filter.Q.value = 1.05;
        return filter;
      });
      this.bass = this.context.createBiquadFilter();
      this.bass.type = 'lowshelf'; this.bass.frequency.value = 80;
      this.panner = this.context.createStereoPanner ? this.context.createStereoPanner() : null;
      this.compressor = this.context.createDynamicsCompressor();
      this.compressor.threshold.value = -18; this.compressor.knee.value = 18;
      this.compressor.ratio.value = 3; this.compressor.attack.value = 0.004; this.compressor.release.value = 0.2;
      this.dry = this.context.createGain(); this.compressed = this.context.createGain();
      this.mix = this.context.createGain(); this.preamp = this.context.createGain();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 2048; this.analyser.smoothingTimeConstant = 0.78;
      let previous = this.source;
      for (const filter of this.filters) { previous.connect(filter); previous = filter; }
      previous.connect(this.bass);
      if (this.panner) this.bass.connect(this.panner);
      const panOutput = this.panner || this.bass;
      panOutput.connect(this.dry); panOutput.connect(this.compressor);
      this.compressor.connect(this.compressed);
      this.dry.connect(this.mix); this.compressed.connect(this.mix);
      this.mix.connect(this.preamp); this.preamp.connect(this.analyser); this.analyser.connect(this.context.destination);
      this.frequency = new Uint8Array(this.analyser.frequencyBinCount);
      this.waveform = new Uint8Array(this.analyser.fftSize);
      this.destroyed = false;
      this.apply({});
    }

    async resume() {
      if (!this.destroyed && this.context.state !== 'running') await this.context.resume();
    }

    suspend() {
      if (!this.destroyed && this.context.state === 'running') void this.context.suspend().catch(() => {});
    }

    apply(settings = {}) {
      const bands = Array.isArray(settings.bands) ? settings.bands : [];
      this.filters.forEach((filter, index) => { filter.gain.value = Math.max(-12, Math.min(12, Number(bands[index]) || 0)); });
      this.bass.gain.value = Math.max(0, Math.min(12, Number(settings.bass) || 0));
      if (this.panner) this.panner.pan.value = Math.max(-1, Math.min(1, Number(settings.pan) || 0));
      const enabled = Boolean(settings.compressor);
      this.dry.gain.value = enabled ? 0 : 1;
      this.compressed.gain.value = enabled ? 1 : 0;
      this.preamp.gain.value = 10 ** (Math.max(-24, Math.min(12, Number(settings.preamp) || 0)) / 20);
    }

    sample() {
      if (this.destroyed) return null;
      this.analyser.getByteFrequencyData(this.frequency);
      this.analyser.getByteTimeDomainData(this.waveform);
      let square = 0;
      for (let index = 0; index < this.waveform.length; index += 1) {
        const sample = (this.waveform[index] - 128) / 128;
        square += sample * sample;
      }
      return { frequency: this.frequency, waveform: this.waveform, rms: Math.sqrt(square / this.waveform.length), sampleRate: this.context.sampleRate, binHz: this.context.sampleRate / this.analyser.fftSize };
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      for (const node of [...this.filters, this.source, this.bass, this.panner, this.compressor, this.dry, this.compressed, this.mix, this.preamp, this.analyser]) {
        try { node?.disconnect(); } catch { /* The node may already be detached by the browser. */ }
      }
      if (this.context.state !== 'closed') void this.context.close().catch(() => {});
    }
  }

  window.HexiGridAudioEngine = HexiGridAudioEngine;
  window.HexiGridAudioBandFrequencies = BAND_FREQUENCIES;
})();
