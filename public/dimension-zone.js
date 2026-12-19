(() => {
  window.HexiGridDimensionZone = (canvas, button) => {
  const ctx = canvas.getContext('2d');
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  let motion = !preference.matches, visible = false, frame = 0, last = 0, accumulator = 0;
  let width = 0, height = 0, wire;
  const running = () => motion && visible && !document.hidden && Boolean(ctx);

  const golden = (1 + Math.sqrt(5)) / 2;
  const vertices = [];
  for (const a of [-1, 1]) for (const b of [-golden, golden]) {
    vertices.push([0,a,b], [a,b,0], [b,0,a]);
  }
  const radius = Math.hypot(1,golden);
  const unitVertices = vertices.map(point => point.map(n => n / radius));
  const edges = vertices.flatMap((v,i) => vertices.slice(i+1).flatMap((w,j) =>
    Math.abs(Math.hypot(...v.map((n,k) => n - w[k])) - 2) < .001 ? [[i,i+j+1]] : []));
  // Each wireframe has a spherical collision boundary in the same 3D coordinates.
  const bodies = [
    { p:[-.60,.33,.02], v:[.12,-.025,.03], r:.28, angle:.2, spin:.19 },
    { p:[.50,.31,.05], v:[-.12,.025,-.018], r:.26, angle:1.2, spin:-.22 },
    { p:[-.12,.69,-.48], v:[.045,-.05,.035], r:.25, angle:2.4, spin:.15 },
    { p:[-.86,-.30,-.33], v:[.06,.075,-.02], r:.31, angle:.9, spin:-.12 },
    { p:[.82,-.38,.43], v:[-.05,.06,-.04], r:.37, angle:2.1, spin:.14 },
    { p:[.24,-.36,-.26], v:[.078,.034,.06], r:.19, angle:.6, spin:-.17 }
  ];
  function step(dt) {
    for (const body of bodies) {
      body.angle += body.spin * dt;
      for (let axis = 0; axis < 3; axis++) {
        const bound = [1.28,.88,.72][axis] - body.r;
        body.p[axis] += body.v[axis] * dt;
        if (Math.abs(body.p[axis]) > bound) {
          body.p[axis] = Math.sign(body.p[axis]) * bound;
          body.v[axis] = -Math.sign(body.p[axis]) * Math.abs(body.v[axis]);
        }
      }
    }
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i], b = bodies[j];
      const delta = b.p.map((n,k) => n - a.p[k]);
      const distance = Math.hypot(...delta);
      const overlap = a.r + b.r - distance;
      if (overlap <= 0 || distance < .00001) continue;
      const normal = delta.map(n => n / distance);
      const approach = normal.reduce((sum,n,k) => sum + n * (a.v[k] - b.v[k]),0);
      normal.forEach((n,k) => {
        a.p[k] -= n * overlap / 2; b.p[k] += n * overlap / 2;
        if (approach > 0) { a.v[k] -= n * approach; b.v[k] += n * approach; }
      });
    }
  }
  function draw() {
    if (!ctx) return;
    ctx.clearRect(0,0,width,height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = wire;
    const scale = Math.min(width * .44,height * .67);
    for (const b of [...bodies].sort((a,b) => a.p[2] - b.p[2])) {
      const c = Math.cos(b.angle), s = Math.sin(b.angle);
      const tilt = .33 + b.spin, sinTilt = Math.sin(tilt), cosTilt = Math.cos(tilt);
      const projected = unitVertices.map(([x,y,z]) => {
        const rotatedZ = z*c - x*s;
        const py = y*cosTilt - rotatedZ*sinTilt;
        const zWorld = b.p[2] + (y*sinTilt + rotatedZ*cosTilt)*b.r;
        const perspective = 2.8 / (2.8 - zWorld);
        return [width/2 + (b.p[0] + (x*c + z*s)*b.r)*scale*perspective,
          height*.45 - (b.p[1] + py*b.r)*scale*perspective,zWorld];
      });
      for (const [i,j] of edges) {
        const a = projected[i], d = projected[j];
        ctx.globalAlpha = Math.max(.16,Math.min(.78,.43 + (a[2]+d[2])*.28));
        ctx.beginPath(); ctx.moveTo(a[0],a[1]); ctx.lineTo(d[0],d[1]); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
  function resize() {
    if (!visible) return;
    const rect = canvas.getBoundingClientRect();
    width = rect.width; height = rect.height;
    const dpr = Math.min(devicePixelRatio || 1,1.5);
    const pixelsWide = Math.round(width*dpr), pixelsHigh = Math.round(height*dpr);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    ctx?.setTransform(dpr,0,0,dpr,0,0);
    draw();
  }
  function tick(time) {
    frame = 0;
    if (!running()) return;
    accumulator += last ? Math.min((time-last)/1000,.06) : 0;
    last = time;
    // Keep fractional frames. At most two steps follow a slow frame, with just one draw.
    const count = Math.floor((accumulator + 1e-9)*30);
    if (count > 0) {
      for (let i = 0; i < count; i++) step(1/30);
      accumulator = Math.max(0, accumulator - count/30);
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    frame = 0; last = 0; accumulator = 0;
    const label = motion ? 'Pause motion' : 'Play motion';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      (motion ? '<path d="M9 5v14m6-14v14"/>' : '<path d="m9 5 10 7-10 7z"/>') + '</svg>';
    wire = getComputedStyle(canvas).color;
    if (running()) frame = requestAnimationFrame(tick);
    else if (visible && !document.hidden) draw();
  }
  button.addEventListener('click', () => { motion = !motion; sync(); });
  preference.addEventListener('change', event => { motion = !event.matches; sync(); });
  document.addEventListener('visibilitychange', sync);
  new MutationObserver(sync).observe(document.documentElement, { attributes:true, attributeFilter:['data-theme'] });
  new ResizeObserver(resize).observe(canvas);
  return active => {
    if (visible === active) return;
    visible = active;
    if (visible) resize();
    else canvas.width = canvas.height = 0;
    sync();
  };
  };
})();
