(() => {
  const plugin = window.Capacitor?.Plugins?.HexiScreenPreview;
  if (!plugin || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return;

  async function open({ signal }) {
    const id = crypto.randomUUID();
    let stopped = false;
    let timer, canvas, track;
    const stopNative = () => { void plugin.stop({ id }).catch(() => {}); };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      track?.stop();
      if (canvas) { canvas.width = 1; canvas.height = 1; }
      stopNative();
    };
    const revoked = () => {
      stop();
      track?.dispatchEvent(new Event('ended'));
    };

    signal.addEventListener('abort', stop, { once: true });
    try {
      if (signal.aborted) throw new DOMException('Screen preview was cancelled.', 'AbortError');
      const { selected } = await plugin.start({ id });
      if (stopped) {
        if (selected) stopNative();
        throw new DOMException('Screen preview was cancelled.', 'AbortError');
      }
      if (!selected) throw new DOMException('Screen preview was cancelled.', 'NotAllowedError');
      canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Screen preview could not create a drawing surface.');
      const stream = canvas.captureStream(4);
      [track] = stream.getVideoTracks();
      if (!track) throw new Error('Screen preview could not open a video track.');
      const poll = async () => {
        try {
          const frame = await plugin.frame({ id });
          if (stopped) return;
          if (!frame.active) return revoked();
          if (frame.jpeg) {
            const image = new Image();
            image.src = `data:image/jpeg;base64,${frame.jpeg}`;
            await image.decode();
            if (stopped) return;
            if (canvas.width !== image.naturalWidth || canvas.height !== image.naturalHeight) {
              canvas.width = image.naturalWidth;
              canvas.height = image.naturalHeight;
            }
            context.drawImage(image, 0, 0);
          }
          timer = setTimeout(poll, 250);
        } catch {
          if (!stopped) revoked();
        }
      };
      timer = setTimeout(poll, 0);
      return stream;
    } catch (error) {
      stop();
      throw error;
    }
  }

  window.HexiGridAndroidScreen = Object.freeze({ open });
})();
