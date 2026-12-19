// camera.js — orbital 3D camera with perspective projection
// Exposes: Camera class

class Camera {
  constructor() {
    this.theta  = 0.5;
    this.phi    = 1.35;
    this.defaultRadius = Math.max(24, Math.min(34, 24 + (560 - window.innerHeight) * 0.0625));
    this.radius = this.defaultRadius;
    // Smooth targets
    this._tTheta  = 0.5;
    this._tPhi    = 1.35;
    this._tRadius = this.defaultRadius;

    this.drag    = false;
    this.lastDx  = 0;
    this.lastDy  = 0;

    this.SCALE = 72;
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    this.CX = this.W / 2;
    this.CY = this.H / 2;

    this._onDragEnd = null; // callback(dx, dy) for slosh
  }

  resize(w, h) {
    this.W  = w; this.H  = h;
    this.CX = w / 2; this.CY = h / 2;
    this.viewportScale = Math.max(0.68, Math.min(2.35, Math.min(w, h) / 405));
  }

  bindCanvas(canvas, onTap) {
    const pointers = new Map();
    const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const withinTap = (a, b) => distance(a, b) <= (a.pointerType === 'touch' ? 8 : 3);
    const zoom = radius => { this._tRadius = Math.max(4, Math.min(80, radius)); };
    let moved = false;

    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId, e);
      this.drag = true;
      moved = pointers.size > 1;
      this.lastDx = this.lastDy = 0;
    });
    canvas.addEventListener('pointermove', e => {
      const previous = pointers.get(e.pointerId);
      if (!previous || (!moved && withinTap(e, previous))) return;
      moved = true;
      pointers.set(e.pointerId, e);
      if (pointers.size === 2) {
        const [a, b] = pointers.values();
        const other = a === e ? b : a;
        const before = distance(previous, other), after = distance(e, other);
        if (before && after) zoom(this._tRadius * before / after);
        return;
      }
      if (pointers.size > 2) return;
      const dx = e.clientX - previous.clientX;
      const dy = e.clientY - previous.clientY;
      this.lastDx = dx; this.lastDy = dy;
      this._tTheta -= dx * 0.007;
      this._tPhi = Math.max(0.08, Math.min(Math.PI - 0.08, this._tPhi + dy * 0.006));
      if (this._onDragMove) this._onDragMove(dx, dy);
    });
    const finish = e => {
      const previous = pointers.get(e.pointerId);
      if (!pointers.delete(e.pointerId)) return;
      this.drag = pointers.size > 0;
      if (this.drag || e.type !== 'pointerup') return;
      if (!moved && e.button === 0 && withinTap(e, previous)) onTap?.(e);
      if (this.lastDx || this.lastDy) this._onDragEnd?.(this.lastDx, this.lastDy);
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    canvas.addEventListener('lostpointercapture', finish);
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      zoom(this._tRadius + e.deltaY * 0.04);
    }, {passive: false});
  }

  aimAt(angle) {
    // Keep the shortest arc even after several turns of manual orbit.
    const delta = angle - this.theta;
    this._tTheta = this.theta + Math.atan2(Math.sin(delta), Math.cos(delta));
  }

  focusNode({x, y, z}) {
    const horizontal = Math.hypot(x, z);
    const distance = Math.hypot(horizontal, y);
    this.aimAt(horizontal ? Math.atan2(x, z) : this.theta);
    this._tPhi = distance ? Math.atan2(horizontal, y) : this.phi;
    this._tRadius = Math.max(16, distance * 2.4);
  }

  resetView() {
    this.aimAt(0.5);
    this._tPhi    = 1.35;
    this.defaultRadius = Math.max(24, Math.min(34, 24 + (560 - this.H) * 0.0625));
    this._tRadius = this.defaultRadius;
  }

  update() {
    this.theta  += (this._tTheta  - this.theta)  * 0.12;
    this.phi    += (this._tPhi    - this.phi)    * 0.12;
    this.radius += (this._tRadius - this.radius) * 0.10;
  }

  _getVecs() {
    const st = Math.sin(this.theta), ct = Math.cos(this.theta);
    const sp = Math.sin(this.phi),   cp = Math.cos(this.phi);
    const pos = [this.radius*sp*st, this.radius*cp, this.radius*sp*ct];
    const fx = -sp*st, fy = -cp, fz = -sp*ct;
    // This horizontal basis stays defined even at either pole.
    const rx = -ct, rz = st;
    const ux = -rz*fy, uy = rz*fx - rx*fz, uz = rx*fy;
    return {pos, fx, fy, fz, rx, rz, ux, uy, uz};
  }

  project(wx, wy, wz, result = {}) {
    if (!this.view || this.lastTheta !== this.theta || this.lastPhi !== this.phi || this.lastRadius !== this.radius) {
      this.view = this._getVecs();
      this.lastTheta = this.theta;
      this.lastPhi = this.phi;
      this.lastRadius = this.radius;
    }
    const cv = this.view;
    const vx = wx - cv.pos[0], vy = wy - cv.pos[1], vz = wz - cv.pos[2];
    const cx = vx*cv.rx + vz*cv.rz;
    const cy = vx*cv.ux + vy*cv.uy + vz*cv.uz;
    const cz = vx*cv.fx + vy*cv.fy + vz*cv.fz;
    const depth = cz * this.SCALE + 600;
    result.z = cz;
    if (depth < 1) {
      result.sx = this.CX;
      result.sy = this.CY;
      result.d = 0.001;
      result.behind = true;
      return result;
    }
    const d = (this.viewportScale || 1) * 600 / depth;
    result.sx = this.CX + cx * this.SCALE * d;
    result.sy = this.CY - cy * this.SCALE * d;
    result.d = Math.max(0.001, d);
    result.behind = cz < 0;
    return result;
  }
}
