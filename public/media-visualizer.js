(() => {
  class HexiGridMediaVisualizer {
    constructor(canvas, { onMetrics = () => {} } = {}) {
      this.canvas = canvas;
      this.context = canvas.getContext('2d', { alpha: false, desynchronized: true });
      if (!this.context) throw new Error('This browser could not create a media visualizer canvas.');
      this.onMetrics = onMetrics;
      this.frame = 0;
      this.engine = null;
      this.mode = 'bars';
      this.lastOnset = 0;
      this.lastMetrics = 0;
      this.lastFrameTime = 0;
      this.bassAverage = 0;
      this.intervals = [];
      this.beatFlash = 0;
      this.resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.resize()) : null;
      this.resizeObserver?.observe(canvas);
      this.onResize = () => this.resize();
      window.addEventListener('resize', this.onResize, { passive: true });
      this.resize();
    }

    resize() {
      if (!this.canvas?.isConnected) return;
      const bounds = this.canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(bounds.width * scale));
      const height = Math.max(1, Math.round(bounds.height * scale));
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    }

    start(engine) {
      this.engine = engine;
      if (!this.frame) this.frame = requestAnimationFrame(time => this.draw(time));
    }

    setMode(mode) { if (['bars', 'wave', 'radial'].includes(mode)) this.mode = mode; }

    stop() {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.engine = null;
      if (this.context && this.canvas) {
        const background = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || '#11151d';
        this.context.fillStyle = background; this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
      }
    }

    destroy() {
      this.stop(); this.resizeObserver?.disconnect();
      window.removeEventListener('resize', this.onResize);
      this.context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    average(frequency, binHz, low, high) {
      const start = Math.max(0, Math.floor(low / binHz));
      const end = Math.min(frequency.length, Math.max(start + 1, Math.ceil(high / binHz)));
      let sum = 0;
      for (let index = start; index < end; index += 1) sum += frequency[index] / 255;
      return sum / Math.max(1, end - start);
    }

    draw(time = performance.now()) {
      this.frame = 0;
      if (!this.engine || !this.canvas?.isConnected) return;
      if (time - this.lastFrameTime < 16.2) { this.frame = requestAnimationFrame(next => this.draw(next)); return; }
      this.lastFrameTime = time;
      const data = this.engine.sample();
      if (!data) return;
      const ctx = this.context;
      const width = this.canvas.width; const height = this.canvas.height;
      if (!width || !height) { this.frame = requestAnimationFrame(() => this.draw()); return; }
      const style = getComputedStyle(document.documentElement);
      const mint = style.getPropertyValue('--mint').trim() || '#6ee7c8';
      const violet = style.getPropertyValue('--violet').trim() || '#9c8cff';
      const background = style.getPropertyValue('--surface').trim() || '#11151d';
      const binHz = data.binHz;
      const bands = {
        subBass: this.average(data.frequency, binHz, 20, 60),
        bass: this.average(data.frequency, binHz, 60, 250),
        mid: this.average(data.frequency, binHz, 250, 4000),
        treble: this.average(data.frequency, binHz, 4000, Math.min(20000, binHz * data.frequency.length))
      };
      const now = time;
      const lowEnergy = bands.subBass * 0.65 + bands.bass * 0.35;
      const beat = lowEnergy > Math.max(0.24, this.bassAverage * 1.42) && now - this.lastOnset > 240;
      this.bassAverage = this.bassAverage * 0.94 + lowEnergy * 0.06;
      if (beat) {
        if (this.lastOnset) {
          const interval = now - this.lastOnset;
          if (interval >= 300 && interval <= 1200) this.intervals.push(interval);
          if (interval > 1600) this.intervals = [];
          this.intervals = this.intervals.slice(-8);
        }
        this.lastOnset = now; this.beatFlash = 1;
      }
      const bpm = this.intervals.length >= 3 ? Math.round(60000 / (this.intervals.slice().sort((a, b) => a - b)[Math.floor(this.intervals.length / 2)])) : null;
      if (now - this.lastMetrics >= 250 || beat) {
        this.lastMetrics = now;
        this.onMetrics({ bands, rms: data.rms, bpm, beat });
      }
      this.beatFlash *= 0.88;
      ctx.fillStyle = background; ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.globalAlpha = 0.2 + Math.min(0.65, data.rms * 2.6) + this.beatFlash * 0.12;
      ctx.fillStyle = mint;
      ctx.beginPath(); ctx.arc(width / 2, height / 2, Math.min(width, height) * (0.12 + bands.bass * 0.045), 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      if (this.mode === 'wave') this.drawWave(data.waveform, width, height, mint, violet);
      else if (this.mode === 'radial') this.drawRadial(data.frequency, width, height, mint, violet);
      else this.drawBars(data.frequency, width, height, mint, violet);
      this.frame = requestAnimationFrame(() => this.draw());
    }

    drawBars(frequency, width, height, mint, violet) {
      const ctx = this.context; const count = Math.min(72, Math.max(28, Math.round(width / 9)));
      const gap = Math.max(2, width / (count * 8)); const barWidth = width / count - gap;
      const gradient = ctx.createLinearGradient(0, height, width, 0); gradient.addColorStop(0, mint); gradient.addColorStop(1, violet);
      ctx.fillStyle = gradient;
      for (let bar = 0; bar < count; bar += 1) {
        const position = bar / count;
        const start = Math.floor((position ** 2) * frequency.length);
        const end = Math.max(start + 1, Math.floor(((bar + 1) / count) ** 2 * frequency.length));
        let value = 0;
        for (let i = start; i < Math.min(end, frequency.length); i += 1) value = Math.max(value, frequency[i] / 255);
        const barHeight = Math.max(2, value * height * 0.7);
        ctx.fillRect(bar * (barWidth + gap), height - barHeight, barWidth, barHeight);
      }
    }

    drawWave(waveform, width, height, mint, violet) {
      const ctx = this.context; const gradient = ctx.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, mint); gradient.addColorStop(1, violet);
      ctx.beginPath(); ctx.lineWidth = Math.max(1.5, width / 700); ctx.strokeStyle = gradient;
      for (let index = 0; index < waveform.length; index += 1) {
        const x = index / (waveform.length - 1) * width;
        const y = height / 2 + (waveform[index] - 128) / 128 * height * 0.38;
        if (!index) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    drawRadial(frequency, width, height, mint, violet) {
      const ctx = this.context; const cx = width / 2; const cy = height / 2;
      const radius = Math.min(width, height) * 0.19; const count = Math.min(112, frequency.length);
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, mint); gradient.addColorStop(1, violet);
      ctx.strokeStyle = gradient; ctx.lineWidth = Math.max(1.5, width / 550); ctx.lineCap = 'round';
      for (let index = 0; index < count; index += 1) {
        const angle = index / count * Math.PI * 2 - Math.PI / 2;
        const energy = frequency[Math.floor(index / count * frequency.length)] / 255;
        const outer = radius + Math.max(2, energy * Math.min(width, height) * 0.23);
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
        ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer); ctx.stroke();
      }
    }
  }

  window.HexiGridMediaVisualizer = HexiGridMediaVisualizer;
})();
