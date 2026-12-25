// renderer.js — draws TI wireframe, nodes, edges, veins, stars, pulses
// onto the main transparent 3D canvas that sits above the slime layer.
// Exposes: Renderer class

class Renderer {
  constructor(canvas, camera) {
    this.canvas = canvas;
    this.ctx    = canvas.getContext('2d');
    this.camera = camera;
    this.W      = canvas.width;
    this.H      = canvas.height;
    this.lightTheme = false;
    this.wireHue = 210;

    // Stars background
    this.stars = Array.from({length:220}, () => ({
      x: (Math.random()-0.5)*280,
      y: (Math.random()-0.5)*280,
      z: (Math.random()-0.5)*280,
      b: Math.random()*0.2+0.04,
      tw: Math.random()*Math.PI*2,
      ts: 0.3+Math.random()
    }));

    this.hoveredNode = null;
  }

  setLightTheme(light) {
    this.lightTheme = light;
  }

  setWireHue(hue) {
    this.wireHue = Number.isFinite(hue) ? hue : 210;
  }

  resize(w, h) {
    const density = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * density);
    this.canvas.height = Math.round(h * density);
    this.ctx.setTransform(density, 0, 0, density, 0, 0);
    this.W = w; this.H = h;
  }

  // ── Stars ─────────────────────────────────────────────────
  drawStars(t) {
    const ctx = this.ctx;
    for (const s of this.stars) {
      const l = Math.sqrt(s.x*s.x+s.y*s.y+s.z*s.z);
      if (l < 12) continue;
      const p = this.camera.project(s.x, s.y, s.z);
      if (p.behind || p.sx < -2 || p.sy < -2 || p.sx > this.W+2 || p.sy > this.H+2) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 0.9, 0, Math.PI*2);
      ctx.fillStyle = this.lightTheme
        ? `rgba(54,75,98,${s.b*(0.8+0.4*Math.sin(t*s.ts+s.tw))})`
        : `rgba(90,100,210,${s.b*(0.6+0.4*Math.sin(t*s.ts+s.tw))})`;
      ctx.fill();
    }
  }

  // ── TI Wireframe ──────────────────────────────────────────
  drawTI(activation, activeHue, t) {
    const ctx    = this.ctx;
    const verts  = TIGeometry.VERTS;
    const edges  = TIGeometry.EDGES;
    const act    = activation;
    const hue    = this.wireHue;
    const pulse  = 0.5 + 0.5 * Math.sin(t * 1.75);
    const ea     = 0.55 + act*0.4 + pulse*0.06;

    const pv = verts.map(v => this.camera.project(v[0], v[1], v[2]));

    // ── Glass faces — drawn before edges so wires sit on top ──
    const faces = TIGeometry.FACES;
    if (faces && faces.length) {
      for (const face of faces) {
        // Compute face center in 3D for depth/normal check
        let fcx=0,fcy=0,fcz=0;
        for (const vi of face){fcx+=verts[vi][0];fcy+=verts[vi][1];fcz+=verts[vi][2];}
        fcx/=face.length;fcy/=face.length;fcz/=face.length;

        // Projected face center
        const pfc = this.camera.project(fcx,fcy,fcz);
        if (pfc.behind) continue;

        // Check if face normal faces toward camera (simple dot product)
        // Face normal = normalized face center (sphere projection)
        const flen=Math.sqrt(fcx*fcx+fcy*fcy+fcz*fcz)||1;
        const fnx=fcx/flen,fny=fcy/flen,fnz=fcz/flen;
        // Camera direction
        const cam=this.camera;
        const st=Math.sin(cam.theta),ct=Math.cos(cam.theta);
        const sp=Math.sin(cam.phi),  cp=Math.cos(cam.phi);
        const camDirX=-sp*st,camDirY=-cp,camDirZ=-sp*ct;
        const facing=fnx*camDirX+fny*camDirY+fnz*camDirZ;

        // Check all verts visible
        let anyBehind=false;
        for(const vi of face){if(pv[vi].behind){anyBehind=true;break;}}
        if(anyBehind) continue;

        // Draw filled face polygon
        ctx.beginPath();
        ctx.moveTo(pv[face[0]].sx, pv[face[0]].sy);
        for(let fi=1;fi<face.length;fi++) ctx.lineTo(pv[face[fi]].sx,pv[face[fi]].sy);
        ctx.closePath();

        // Front-facing faces: slight tint + inner reflection
        // Back-facing faces: even more subtle (seen through)
        const isFront = facing < 0;
        const baseAlpha = isFront ? 0.055 : 0.025;
        const depth = Math.max(0, -facing); // 0..1

        // Keep the glass subtle while echoing the active theme.
        ctx.fillStyle = `hsla(${hue},30%,${this.lightTheme ? 36 : 75}%,${baseAlpha + depth*0.03})`;
        ctx.fill();

        // Front faces get a faint specular sheen
        if (isFront && pfc.d > 0.4) {
          const g=ctx.createRadialGradient(
            pfc.sx-8,pfc.sy-8,0,
            pfc.sx,pfc.sy,
            Math.max(10,(pv[face[0]].sx-pfc.sx)*1.8||20)
          );
          g.addColorStop(0,`rgba(255,255,255,${0.06*pfc.d})`);
          g.addColorStop(1,'rgba(255,255,255,0)');
          ctx.fillStyle=g; ctx.fill();
        }
      }
    }

    for (const [ai, bi] of edges) {
      const pa = pv[ai], pb = pv[bi];
      if (pa.behind && pb.behind) continue;
      const depth = Math.max(pa.d, pb.d);
      const alpha = Math.min(0.9, (0.28 + depth*0.72) * ea);

      // Main edge
      ctx.beginPath();
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
      ctx.strokeStyle = `hsla(${hue},30%,${this.lightTheme ? 35+act*12 : 78+act*18}%,${alpha})`;
      ctx.lineWidth   = 0.85 + depth*0.5;
      ctx.stroke();

      // Glass specular on near edges
      if (depth > 0.68) {
        ctx.beginPath();
        ctx.moveTo(pa.sx, pa.sy);
        ctx.lineTo(pb.sx, pb.sy);
        ctx.strokeStyle = `hsla(${hue},35%,${this.lightTheme ? 32 : 88}%,${depth*(this.lightTheme ? 0.16 : 0.11)})`;
        ctx.lineWidth   = 0.35;
        ctx.stroke();
      }
    }

    // Vertex dots
    for (const p of pv) {
      if (p.behind || p.d < 0.38) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, Math.max(0.8, 1.8*p.d), 0, Math.PI*2);
      ctx.fillStyle = `hsla(${hue},20%,${this.lightTheme ? 32 : 88}%,${p.d*0.45*ea})`;
      ctx.fill();
    }

    // Centre glow
    const pc = this.camera.project(0, 0, 0);
    if (!pc.behind) {
      const sz = Math.min(this.W, this.H) * 0.16;
      const g  = ctx.createRadialGradient(pc.sx, pc.sy, 0, pc.sx, pc.sy, sz);
      g.addColorStop(0, `hsla(${hue},60%,${this.lightTheme ? 20 : 60}%,${0.06+act*0.12+pulse*0.04})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(pc.sx, pc.sy, sz, 0, Math.PI*2);
      ctx.fill();
    }
  }

  // ── Edges between nodes ───────────────────────────────────
  drawEdges(ns, t) {
    const ctx = this.ctx;
    const act = ns.activation;
    const edgeColors = {
      RELATED:     null,           // default: node colors
      PROPOSED:    [212,240,106],
      CAUSES:      [255,200,80],
      REQUIRES:    [100,200,255],
      SUPPORTS:    [100,255,150],
      CONTRADICTS: [255,80,80],
      SUPERSEDES:  [255,166,77],
      EXAMPLE_OF:  [200,150,255]
    };
    for (const e of ns.displayEdges()) {
      const na = this.frameNodes.get(e.aId), nb = this.frameNodes.get(e.bId);
      if (!na || !nb) continue;
      const ppa = this.framePoints.get(na.id), ppb = this.framePoints.get(nb.id);
      if (ppa.behind && ppb.behind) continue;
      const weight = e.weight || 0.5;
      const op = e.op * (0.32 + act*0.2 + na.flash*0.28 + nb.flash*0.28) * (0.5+weight*0.5) * (this.lightTheme ? 1.35 : 1);
      const ec = edgeColors[e.type || 'RELATED'];
      const g = ctx.createLinearGradient(ppa.sx,ppa.sy,ppb.sx,ppb.sy);
      if (ec) {
        const style = `rgba(${ec[0]},${ec[1]},${ec[2]},${op})`;
        g.addColorStop(0, style); g.addColorStop(1, style);
      } else {
        g.addColorStop(0, `hsla(${na.ti.hue},80%,${this.lightTheme ? 33 : 55}%,${op})`);
        g.addColorStop(1, `hsla(${nb.ti.hue},80%,${this.lightTheme ? 33 : 55}%,${op})`);
      }
      ctx.beginPath(); ctx.moveTo(ppa.sx,ppa.sy); ctx.lineTo(ppb.sx,ppb.sy);
      ctx.strokeStyle = g;
      // Proposed memory links and contradictions are dashed to show they are not settled facts.
      const dashed = e.type === 'CONTRADICTS' || e.type === 'PROPOSED';
      if (dashed) {
        ctx.setLineDash(e.type === 'PROPOSED' ? [3,4] : [4,4]);
        ctx.lineWidth = 1.2 * weight;
      } else {
        ctx.lineWidth = 0.75 + 0.55 * weight;
      }
      ctx.stroke();
      if (dashed) ctx.setLineDash([]);
    }
  }

  // ── Veins (node → centre curved paths) ───────────────────
  drawVeins(ns, t) {
    const ctx = this.ctx;
    const act = ns.activation;
    const origin = this.camera.project(0,0,0);
    for (const n of this.frameNodes.values()) {
      if (n.op < 0.02) continue;
      const sp = [origin, ...n.wpts.map(p => this.camera.project(p[0],p[1],p[2])), this.framePoints.get(n.id)];
      const op  = n.op * (0.10 + act*0.08 + n.flash*0.30);
      ctx.beginPath();
      ctx.moveTo(sp[0].sx, sp[0].sy);
      for (let i = 1; i < sp.length-1; i++) {
        const mx = (sp[i].sx+sp[i+1].sx)/2, my = (sp[i].sy+sp[i+1].sy)/2;
        ctx.quadraticCurveTo(sp[i].sx,sp[i].sy,mx,my);
      }
      ctx.lineTo(sp[sp.length-1].sx, sp[sp.length-1].sy);
      ctx.strokeStyle = `hsla(${n.ti.hue},76%,${this.lightTheme ? 32+n.flash*10 : 48+n.flash*20}%,${op})`;
      ctx.lineWidth   = 0.7 + n.flash*0.6;
      ctx.stroke();
    }
  }

  // ── Nodes ─────────────────────────────────────────────────
  drawNodes(ns, t, mouseX, mouseY) {
    const ctx  = this.ctx;
    const act  = ns.activation;

    // Hover detection
    let hovered = null, bestD = 999;
    for (const n of this.frameNodes.values()) {
      if (n.op < 0.5) continue;
      const p = this.framePoints.get(n.id);
      if (p.behind) continue;
      const hitR = Math.max(14, 8*p.d*4);
      const dd   = Math.hypot(p.sx-mouseX, p.sy-mouseY);
      if (dd < hitR && dd < bestD) { bestD = dd; hovered = n; }
    }
    this.hoveredNode = hovered;

    // Sort back-to-front
    const sorted = Array.from(this.frameNodes.values(), n => ({ n, p: this.framePoints.get(n.id) }))
      .sort((a,b) => b.p.z - a.p.z);
    const labels = [];
    const colors = new Map(), glows = new Map();

    for (const { n, p } of sorted) {
      if (n.op < 0.02) continue;
      if (p.behind) continue;

      const fl   = n.flash;
      n.flash = Math.max(0, n.flash - 0.016);
      const isSel= ns._selected && ns._selected.id === n.id;
      const isHov= hovered && hovered.id === n.id;
      const r    = Math.max(3, 6*p.d*(1 + fl*0.4 + (isSel?0.6:0) + (isHov?0.28:0)));
      const hue  = n.ti.hue;

      // At phone scale most nodes share the minimum radius. Reuse each
      // type's gradient only within this frame so theme and activity stay live.
      const common = r===3 && !fl && n.op===1;
      const x = common ? 0 : p.sx, y = common ? 0 : p.sy;
      let g = common && glows.get(hue);
      if (!g) {
        g = ctx.createRadialGradient(x,y,0,x,y,r*4);
        g.addColorStop(0, `hsla(${hue},92%,${this.lightTheme ? 36+fl*8 : 60+fl*18}%,${n.op*(0.85+act*0.15)})`);
        g.addColorStop(0.3, `hsla(${hue},80%,${this.lightTheme ? 35 : 44}%,${n.op*0.28})`);
        g.addColorStop(1, `hsla(${hue},70%,34%,0)`);
        if (common) glows.set(hue, g);
      }
      if (common) ctx.translate(p.sx,p.sy);
      ctx.beginPath(); ctx.arc(x,y,r*4,0,Math.PI*2);
      ctx.fillStyle = g; ctx.fill();
      if (common) ctx.translate(-p.sx,-p.sy);

      // Core dot
      ctx.beginPath(); ctx.arc(p.sx,p.sy,r,0,Math.PI*2);
      if (!colors.has(n.ti)) colors.set(n.ti, nodeDisplayColor(n.ti));
      ctx.fillStyle = colors.get(n.ti);
      ctx.globalAlpha = n.op;
      ctx.fill();
      ctx.globalAlpha = 1;

      // Selection ring
      if (isSel) {
        ctx.beginPath(); ctx.arc(p.sx,p.sy,r+5,0,Math.PI*2);
        ctx.strokeStyle = `hsla(${hue},100%,${this.lightTheme ? 32 : 82}%,0.9)`; ctx.lineWidth=1.4; ctx.stroke();
      } else if (isHov) {
        ctx.beginPath(); ctx.arc(p.sx,p.sy,r+3,0,Math.PI*2);
        ctx.strokeStyle = `hsla(${hue},85%,${this.lightTheme ? 32 : 70}%,${this.lightTheme ? 0.6 : 0.45})`; ctx.lineWidth=1.0; ctx.stroke();
      }

      // Label (visible when hovered/selected or close)
      if (isSel || isHov || n.hexigridSource?.anchor || sorted.length <= 16 || p.d > 0.75) {
        if (p.sx < 0 || p.sx > this.W || p.sy < 0 || p.sy > this.H) continue;
        const fs = Math.max(this.W <= 700 ? 12 : 11, Math.min(16, 12*p.d*(isSel||isHov?1.4:1)));
        ctx.font = `550 ${Math.round(fs)}px system-ui, sans-serif`;
        let label = !isSel && !isHov && n.label.length > 26 ? n.label.slice(0,25) + '…' : n.label;
        // Measure the displayed label, including wide glyphs and selected long names.
        const available = Math.max(1, this.W - 16);
        let width = ctx.measureText(label).width;
        if (width > available) {
          const chars = Array.from(label);
          let lo = 0, hi = chars.length;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (ctx.measureText(chars.slice(0,mid).join('')+'…').width <= available) lo = mid;
            else hi = mid;
          }
          label = chars.slice(0,lo).join('') + '…';
          width = ctx.measureText(label).width;
        }
        const half = width / 2 + 4;
        const x = Math.max(half + 4, Math.min(this.W - half - 4, p.sx));
        const y = p.sy-r-7;
        if (!isSel && !isHov && labels.some(box => Math.abs(box.y-y) < fs+4 && Math.abs(box.x-x) < box.half+half)) continue;
        labels.push({ x, y, half });
        ctx.textAlign = 'center';
        ctx.fillStyle = this.lightTheme ? 'rgba(255,255,255,0.8)' : 'rgba(0,0,0,0.75)';
        ctx.fillText(label, x+1, y+1);
        ctx.fillStyle = `hsla(${hue},70%,${this.lightTheme ? 23 : 82}%,${n.op*(isSel||isHov?1:0.8)})`;
        ctx.fillText(label, x, y);
        if (isSel || isHov) {
          ctx.font = `${Math.round(fs*0.78)}px Courier New`;
          ctx.fillStyle = `hsla(${hue},55%,${this.lightTheme ? 25 : 62}%,${n.op*(this.lightTheme ? 0.85 : 0.65)})`;
          const typeHalf = Math.min(this.W/2, ctx.measureText(n.ti.label).width / 2 + 8);
          ctx.fillText(n.ti.label, Math.max(typeHalf, Math.min(this.W-typeHalf,x)), y-fs-1, available);
        }
      }

    }
  }

  // ── Pulses ────────────────────────────────────────────────
  drawPulses(ns) {
    const ctx = this.ctx;
    for (const p of ns.pulses) {
      const pos = ns.getPulsePos(p);
      const pp  = this.camera.project(pos[0],pos[1],pos[2]);
      if (pp.behind) continue;
      const alpha = Math.pow(1 - p.t, 0.25);
      const r     = Math.max(2, (5 + p.t*5) * pp.d);
      const g     = ctx.createRadialGradient(pp.sx,pp.sy,0,pp.sx,pp.sy,r*3);
      g.addColorStop(0,   `hsla(${p.hue},100%,90%,${alpha})`);
      g.addColorStop(0.4, `hsla(${p.hue},90%,65%,${alpha*0.5})`);
      g.addColorStop(1,   'rgba(0,0,0,0)');
      ctx.beginPath(); ctx.arc(pp.sx,pp.sy,r*3,0,Math.PI*2);
      ctx.fillStyle = g; ctx.fill();
      ctx.beginPath(); ctx.arc(pp.sx,pp.sy,r*0.4,0,Math.PI*2);
      ctx.fillStyle = `rgba(255,255,255,${alpha*0.9})`; ctx.fill();
    }
  }

  // ── Full frame ────────────────────────────────────────────
  frame(ns, t, mouseX, mouseY) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.W, this.H); // transparent — slime shows through

    // All layers use this frame's camera pose, including the hover target.
    this.frameNodes = new Map();
    this.framePoints = new Map();
    for (const node of ns.displayNodes()) {
      const point = ns.npos(node, t);
      this.frameNodes.set(node.id, node);
      this.framePoints.set(node.id, this.camera.project(point.x, point.y, point.z));
    }
    this.drawStars(t);
    this.drawEdges(ns, t);
    this.drawVeins(ns, t);
    this.drawTI(ns.activation, ns.activeHue, t);
    this.drawNodes(ns, t, mouseX, mouseY);
    this.drawPulses(ns);
  }

  // Wider touch targets can overlap. Prefer the closest center under a finger.
  hitTest(ns, t, mx, my, touch = false) {
    let best = null, bestZ = Infinity, bestDistance = Infinity;
    for (const n of ns.displayNodes()) {
      if (n.op < 0.5) continue;
      const np = ns.npos(n,t);
      const p  = this.camera.project(np.x,np.y,np.z);
      if (p.behind) continue;
      const dd = Math.hypot(p.sx-mx, p.sy-my);
      if (dd >= Math.max(touch ? 22 : 10, 6*p.d*4)) continue;
      if (touch && dd !== bestDistance ? dd < bestDistance : p.z < bestZ) {
        bestZ = p.z; bestDistance = dd; best = n;
      }
    }
    return best;
  }
}
