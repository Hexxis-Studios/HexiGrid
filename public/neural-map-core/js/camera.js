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
    this.didDrag = false;
    this._lm     = {x:0, y:0};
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

  bindCanvas(canvas) {
    canvas.addEventListener('mousedown', e => {
      this.drag = true; this.didDrag = false;
      this._lm = {x: e.clientX, y: e.clientY};
      this.lastDx = 0; this.lastDy = 0;
    });
    window.addEventListener('mouseup', () => {
      if (this.drag && this._onDragEnd) {
        this._onDragEnd(this.lastDx, this.lastDy);
      }
      this.drag = false;
    });
    window.addEventListener('mousemove', e => {
      if (!this.drag) return;
      const dx = e.clientX - this._lm.x;
      const dy = e.clientY - this._lm.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) this.didDrag = true;
      this.lastDx = dx; this.lastDy = dy;
      this._tTheta -= dx * 0.007;
      this._tPhi = Math.max(0.08, Math.min(Math.PI - 0.08, this._tPhi + dy * 0.006));
      this._lm = {x: e.clientX, y: e.clientY};
      if (this._onDragMove) this._onDragMove(dx, dy);
    });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      this._tRadius = Math.max(4, Math.min(80, this._tRadius + e.deltaY * 0.04));
    }, {passive: false});

    // Touch support
    let lastTouches = null;
    canvas.addEventListener('touchstart', e => {
      e.preventDefault();
      if (e.touches.length === 1) {
        this.drag = true; this.didDrag = false;
        this._lm = {x: e.touches[0].clientX, y: e.touches[0].clientY};
        this.lastDx = 0; this.lastDy = 0;
      }
      lastTouches = e.touches;
    }, {passive: false});
    canvas.addEventListener('touchend', e => {
      e.preventDefault();
      if (this.drag && this._onDragEnd) this._onDragEnd(this.lastDx, this.lastDy);
      this.drag = false;
    }, {passive: false});
    canvas.addEventListener('touchmove', e => {
      e.preventDefault();
      if (e.touches.length === 1 && this.drag) {
        const dx = e.touches[0].clientX - this._lm.x;
        const dy = e.touches[0].clientY - this._lm.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) this.didDrag = true;
        this.lastDx = dx; this.lastDy = dy;
        this._tTheta -= dx * 0.007;
        this._tPhi = Math.max(0.08, Math.min(Math.PI - 0.08, this._tPhi + dy * 0.006));
        this._lm = {x: e.touches[0].clientX, y: e.touches[0].clientY};
        if (this._onDragMove) this._onDragMove(dx, dy);
      }
    }, {passive: false});
  }

  resetView() {
    this._tTheta  = 0.5;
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
    let rx = fz, rz = -fx;
    const rl = Math.sqrt(rx*rx + rz*rz) || 1;
    rx /= rl; rz /= rl;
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
