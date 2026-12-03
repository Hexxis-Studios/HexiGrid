// sph.js — 3D fluid simulation with correct physics
//
// All units: world space (TI radius = 3.2)
// Integration: semi-implicit Euler, consistent dt throughout
// Constraint: 32 TI face planes, applied AFTER integration
// Velocities are in world-units/second

class SPHFluid {
  constructor() {
    this.ready   = false;
    this.hull    = [];  // 2D hull for SVG clip region

    this.bass = 0; this.mid = 0; this.treble = 0;
    this.activation = 0;

    this.main = null;
    this.sats = [];
    this._planes = null;
  }

  slosh(dx, dy) {
    // dx/dy are screen pixels — convert to world-space impulse
    const scale = 0.003;
    if (this.main) {
      this.main.vx += dx * scale;
      this.main.vy += dy * scale;
    }
    for (const s of this.sats) {
      s.vx += dx * scale * 0.6;
      s.vy += dy * scale * 0.6;
    }
  }

  init(hull) {
    this.hull = hull;

    this._planes = TIGeometry.PLANES;
    const TR = TIGeometry.RADIUS; // 3.2

    // Main blob — starts at center, world-space radius = 38% of TI radius
    this.main = {
      x:0, y:0.05, z:0,
      vx:0, vy:0, vz:0,
      baseR: TR * 0.38,
      r:     TR * 0.38,
      timer: 1.0,
      phase: 0,
      tx:0, ty:0, tz:0
    };

    // Satellites — start clustered around main
    this.sats = [];
    for (let i = 0; i < 14; i++) {
      const ang = (i/14)*Math.PI*2;
      const phi = Math.acos(2*(i/14)-1);
      const br  = TR * (0.12 + Math.random()*0.06);
      this.sats.push({
        x: Math.sin(phi)*Math.cos(ang)*TR*0.25,
        y: Math.sin(phi)*Math.sin(ang)*TR*0.25,
        z: Math.cos(phi)*TR*0.25,
        vx:0, vy:0, vz:0,
        baseR: br, r: br,
        timer: Math.random()*2,
        phase: Math.random()*Math.PI*2,
        tx:0, ty:0, tz:0
      });
    }
    this.ready = true;
  }

  // 3D face plane constraint with proper physics response
  _constrain3D(obj, dt) {
    if (!this._planes) return;
    for (const p of this._planes) {
      // Signed distance: positive = outside face plane
      const dist = obj.x*p.nx + obj.y*p.ny + obj.z*p.nz - p.d;
      if (dist > -0.12) {  // 0.12 world unit inward margin
        const pen = dist + 0.12;
        obj.x -= p.nx * pen;
        obj.y -= p.ny * pen;
        obj.z -= p.nz * pen;

        // Normal velocity component
        const vn = obj.vx*p.nx + obj.vy*p.ny + obj.vz*p.nz;
        if (vn > 0) {
          // Reflect with restitution: 0.3 = mostly absorbed (slime squish)
          const e = 0.30;
          obj.vx -= (1+e)*vn*p.nx;
          obj.vy -= (1+e)*vn*p.ny;
          obj.vz -= (1+e)*vn*p.nz;
          // Surface friction — slime sticks a bit
          const fric = 0.85;
          obj.vx *= fric;
          obj.vy *= fric;
          obj.vz *= fric;
        }
      }
    }
  }

  step(dt) {
    if (!this.ready || !this._planes) return;
    // Clamp dt to prevent physics explosion on tab switch etc
    dt = Math.min(dt, 0.033);

    const t     = performance.now() * 0.001;
    const audio = this.bass*0.6 + this.mid*0.3 + this.treble*0.1;
    const act   = this.activation;
    const TR    = TIGeometry.RADIUS;

    const m = this.main;

    // ── Main blob ────────────────────────────────────────────
    m.timer -= dt;
    if (m.timer <= 0) {
      // Pick a random wander target that covers the full TI interior.
      // Use uniform sphere sampling scaled to 70% of TI radius so the
      // blob roams the whole space rather than clustering near center.
      const ang  = Math.random()*Math.PI*2;
      const phi  = Math.acos(2*Math.random()-1);
      const d    = TR * (0.15 + Math.random()*0.55);
      m.tx = Math.sin(phi)*Math.cos(ang)*d;
      m.ty = Math.sin(phi)*Math.sin(ang)*d;
      m.tz = Math.cos(phi)*d;
      m.timer = 1.2 + Math.random()*2.0;
    }

    // Acceleration toward target — gentle, world-units/s²
    const mdx=m.tx-m.x, mdy=m.ty-m.y, mdz=m.tz-m.z;
    const md=Math.sqrt(mdx*mdx+mdy*mdy+mdz*mdz)||1;
    const acc = 1.8 * (1 + act*0.4 + audio*0.6);
    m.vx += mdx/md * acc * dt;
    m.vy += mdy/md * acc * dt;
    m.vz += mdz/md * acc * dt;

    // Very slight downward gravity
    m.vy += 0.3 * dt;

    // Organic jitter — keeps it alive, more frantic with music
    const jit = 0.4 * (1 + act*1.5 + audio*3.5);
    m.vx += (Math.random()-0.5)*jit*dt;
    m.vy += (Math.random()-0.5)*jit*dt;
    m.vz += (Math.random()-0.5)*jit*dt;

    // Bass kick — whole mass lurches in a random direction on strong beat hits
    if (this.bass > 0.55) {
      const kick = (this.bass - 0.55) * 3.5;
      m.vx += (Math.random()-0.5)*kick;
      m.vy += (Math.random()-0.5)*kick;
      m.vz += (Math.random()-0.5)*kick;
    }

    // Viscous damping — slime is thick
    const damp = Math.pow(0.25, dt); // velocity halves every ~0.43s
    m.vx *= damp; m.vy *= damp; m.vz *= damp;

    // Speed cap — max 1.5 world units/second
    const spd = Math.sqrt(m.vx*m.vx+m.vy*m.vy+m.vz*m.vz);
    if (spd > 0.9) { m.vx=m.vx/spd*0.9; m.vy=m.vy/spd*0.9; m.vz=m.vz/spd*0.9; }

    // Integrate
    m.x += m.vx*dt;
    m.y += m.vy*dt;
    m.z += m.vz*dt;

    // Constrain 3x — catches tunneling from high velocity
    this._constrain3D(m, dt);
    this._constrain3D(m, dt);
    this._constrain3D(m, dt);

    // Breathing
    m.r = m.baseR * (1 + 0.10*Math.sin(t*0.7+m.phase) + 0.04*Math.sin(t*1.8+m.phase*2));

    // ── Satellites ───────────────────────────────────────────
    for (const s of this.sats) {
      s.timer -= dt;
      if (s.timer <= 0) {
        // Target: past the main blob surface in a random direction
        const ang = Math.random()*Math.PI*2;
        const phi = Math.acos(2*Math.random()-1);
        const reach = m.r*(0.8 + Math.random()*1.6);
        s.tx = m.x + Math.sin(phi)*Math.cos(ang)*(m.r*0.5+reach);
        s.ty = m.y + Math.sin(phi)*Math.sin(ang)*(m.r*0.5+reach);
        s.tz = m.z + Math.cos(phi)*(m.r*0.5+reach);
        s.timer = 1.0 + Math.random()*2.0;
      }

      // Steer toward target
      const sdx=s.tx-s.x, sdy=s.ty-s.y, sdz=s.tz-s.z;
      const sd=Math.sqrt(sdx*sdx+sdy*sdy+sdz*sdz)||1;
      s.vx += sdx/sd * 3.5 * dt;
      s.vy += sdy/sd * 3.5 * dt;
      s.vz += sdz/sd * 3.5 * dt;

      // Gravity
      s.vy += 0.25*dt;

      // Spring toward main blob — prevents separation
      const fx=s.x-m.x, fy=s.y-m.y, fz=s.z-m.z;
      const fd=Math.sqrt(fx*fx+fy*fy+fz*fz)||1;
      const restLen = m.r*2.6 + s.baseR*0.5;
      if (fd > restLen) {
        const k = 4.0; // spring constant, world-units/s²/world-unit
        const stretch = fd - restLen;
        s.vx -= (fx/fd)*k*stretch*dt;
        s.vy -= (fy/fd)*k*stretch*dt;
        s.vz -= (fz/fd)*k*stretch*dt;
      }

      // Jitter — satellites scatter harder with music
      const sjit = 0.3 + audio * 1.2;
      s.vx += (Math.random()-0.5)*sjit*dt;
      s.vy += (Math.random()-0.5)*sjit*dt;
      s.vz += (Math.random()-0.5)*sjit*dt;

      // Damping
      s.vx *= damp; s.vy *= damp; s.vz *= damp;

      // Speed cap for sats
      const sspd = Math.sqrt(s.vx*s.vx+s.vy*s.vy+s.vz*s.vz);
      if (sspd > 1.2) { s.vx=s.vx/sspd*1.2; s.vy=s.vy/sspd*1.2; s.vz=s.vz/sspd*1.2; }

      // Integrate
      s.x += s.vx*dt;
      s.y += s.vy*dt;
      s.z += s.vz*dt;

      // Constrain 3x
      this._constrain3D(s, dt);
      this._constrain3D(s, dt);
      this._constrain3D(s, dt);

      s.r = s.baseR*(1 + 0.06*Math.sin(t*1.6+s.phase));
    }
  }

  pulse() {
    if (!this.main) return;
    this.main.vx += (Math.random()-0.5)*1.5;
    this.main.vy -= 1.2 + Math.random()*0.8;
    this.main.vz += (Math.random()-0.5)*1.0;
  }


  static buildConvexHull(points) {
    if (points.length < 3) return points;
    const pts=[...points].sort((a,b)=>a.x!==b.x?a.x-b.x:a.y-b.y);
    const cross=(O,A,B)=>(A.x-O.x)*(B.y-O.y)-(A.y-O.y)*(B.x-O.x);
    const lo=[],hi=[];
    for(const p of pts){while(lo.length>=2&&cross(lo[lo.length-2],lo[lo.length-1],p)<=0)lo.pop();lo.push(p);}
    for(let i=pts.length-1;i>=0;i--){const p=pts[i];while(hi.length>=2&&cross(hi[hi.length-2],hi[hi.length-1],p)<=0)hi.pop();hi.push(p);}
    hi.pop();lo.pop();return lo.concat(hi);
  }
  static hullCentroid(hull) {
    let cx=0,cy=0;for(const p of hull){cx+=p.x;cy+=p.y;}
    return{x:cx/hull.length,y:cy/hull.length};
  }
  static hullInscribedRadius(hull,cx,cy) {
    let min=Infinity;
    for(let i=0;i<hull.length;i++){
      const a=hull[i],b=hull[(i+1)%hull.length];
      const ex=b.x-a.x,ey=b.y-a.y,l=Math.sqrt(ex*ex+ey*ey)||1;
      const d=Math.abs((cx-a.x)*ey/l-(cy-a.y)*ex/l);
      if(d<min)min=d;
    }
    return min;
  }
}
