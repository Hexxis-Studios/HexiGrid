(() => {
  const categories = {
    audio: /\.(mp3|wav|flac|m4a|ogg|mid|aac)$/i,
    video: /\.(mp4|webm|mov|mkv|avi)$/i,
    image: /\.(png|jpe?g|webp|gif|svg|psd|avif)$/i,
    notes: /\.(md|txt|pdf|docx|odt|rtf)$/i
  };

  function draw(canvas, project) {
    const brush = canvas.getContext('2d');
    if (!brush) return;
    const colors = getComputedStyle(document.documentElement);
    const color = (name, fallback) => colors.getPropertyValue(name).trim() || fallback;
    const { width, height } = canvas;
    let seed = 2166136261;
    for (const letter of `${project.project}:${project.coverRevision || ''}`) {
      seed = Math.imul(seed ^ letter.codePointAt(0), 16777619);
    }
    const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 4294967296;
    const gradient = brush.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, color('--violet-soft', '#25213b'));
    gradient.addColorStop(1, color('--surface', '#1b1923'));
    brush.fillStyle = gradient;
    brush.fillRect(0, 0, width, height);
    brush.strokeStyle = color('--mint', '#928ae1');
    brush.lineWidth = 2;
    brush.globalAlpha = .18;
    for (let ring = 0; ring < 7; ring++) {
      brush.beginPath();
      brush.ellipse(width * .52, height * .44, 150 + ring * 34, 80 + ring * 27, -.55, 0, Math.PI * 2);
      brush.stroke();
    }
    brush.globalAlpha = .84;
    const files = project.coverFiles || [];
    const category = Object.entries(categories).find(([, pattern]) => files.some(file => pattern.test(file)))?.[0];
    brush.save();
    brush.translate(width / 2, height * .46);
    brush.rotate((random() - .5) * .16);
    const path = points => {
      brush.beginPath();
      points.forEach(([x, y], index) => index ? brush.lineTo(x, y) : brush.moveTo(x, y));
      brush.stroke();
    };
    if (category === 'audio') {
      for (let i = 0; i < 31; i++) {
        const amplitude = 10 + Math.sin(i / 30 * Math.PI) * (18 + 69 * random());
        path([[i * 10 - 150, -amplitude], [i * 10 - 150, amplitude]]);
      }
    } else if (category === 'notes') {
      for (let layer = 2; layer >= 0; layer--) {
        brush.fillStyle = color('--surface-2', '#242031');
        const offset = layer * 14;
        brush.fillRect(-106 + offset, -110 - offset, 202, 225);
        brush.strokeRect(-106 + offset, -110 - offset, 202, 225);
      }
      for (let row = 0; row < 7; row++) path([[-76, -70 + row * 24], [24 + 41 * random(), -70 + row * 24]]);
    } else if (category === 'video' || category === 'image') {
      brush.strokeRect(-155, -95, 310, 190);
      brush.strokeRect(-141, -81, 282, 162);
      if (category === 'video') path([[-25, -45], [58, 0], [-25, 45], [-25, -45]]);
      else path([[-141, 65], [-63, -20], [18, 37], [66, -42], [141, 30]]);
    } else {
      const vertices = Array.from({ length: 6 }, (_, index) => {
        const angle = index * Math.PI / 3;
        return [130 * Math.cos(angle), 130 * Math.sin(angle)];
      });
      path([...vertices, vertices[0]]);
      for (const vertex of vertices) path([vertex, [0, -55], [30, 52], vertex]);
    }
    brush.restore();
    brush.globalAlpha = 1;
  }

  window.HexiGridDimensionCover = (project) => {
    const canvas = document.createElement('canvas');
    canvas.width = 520;
    canvas.height = 650;
    canvas.className = 'dimension-shelf-cover';
    canvas.setAttribute('aria-hidden', 'true');
    draw(canvas, project);
    return canvas;
  };
})();
