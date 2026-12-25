// main.js — animation loop

(function() {
  'use strict';

  const slimeCanvas = document.getElementById('slime-canvas');
  const mainCanvas  = document.getElementById('main-canvas');
  const slimeWrap   = document.getElementById('slime-wrap');

  function resize() {
    const W = window.innerWidth, H = window.innerHeight;
    if (!W || !H) return;
    cam.resize(W, H);
    // Center the projection (including hit tests) in the space between the phone toolbars.
    if (W <= 700) {
      const top = document.querySelector('#legend > summary')?.getBoundingClientRect().bottom;
      const bottom = document.querySelector('#hud-bl summary')?.getBoundingClientRect().top;
      if (bottom > top + 90) {
        cam.CY = (top + bottom) / 2;
        cam.viewportScale = Math.min(cam.viewportScale, Math.max(0.5, (bottom - top) / 310));
      }
    }
    renderer.resize(W, H);
    slime.resize(W, H);
  }
  window.addEventListener('resize', resize);

  const cam      = new Camera();
  const ns       = new NodeSystem();
  const fluid    = new SPHFluid();
  const slime    = new SlimeRenderer(slimeCanvas);
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const touchDisplay = window.matchMedia('(pointer: coarse)');
  slime.automatic = !motionPreference.matches;
  slime.reducedMotion = motionPreference.matches;
  const shapeSelect = document.getElementById('shape-select');
  const shapeAuto = document.getElementById('shape-auto');
  function refreshShapeControls() {
    const selected=slime.shapeTo;
    shapeSelect.replaceChildren(...slime.shapeNames().map((name,index)=>new Option(name,String(index))));
    shapeSelect.value=String(Math.min(selected,shapeSelect.options.length-1));
    shapeAuto.setAttribute('aria-pressed',String(slime.automatic));
  }
  function chooseShape(index) { slime.selectShape(index); refreshShapeControls(); }
  shapeSelect.addEventListener('change',()=>chooseShape(Number(shapeSelect.value)));
  document.getElementById('shape-prev').addEventListener('click',()=>chooseShape((slime.shapeTo+shapeSelect.options.length-1)%shapeSelect.options.length));
  document.getElementById('shape-next').addEventListener('click',()=>chooseShape((slime.shapeTo+1)%shapeSelect.options.length));
  shapeAuto.addEventListener('click',()=>{slime.automatic=!slime.automatic;slime.shapeClock=0;refreshShapeControls();});
  refreshShapeControls();
  motionPreference.addEventListener('change', ({ matches }) => {
    slime.reducedMotion = matches;
    if (matches) slime.automatic = false;
    refreshShapeControls();
  });
  const renderer = new Renderer(mainCanvas, cam);

  resize();
  cam.bindCanvas(mainCanvas, inspectAtPointer);

  // Forward drag to slime slosh
  cam._onDragMove = (dx, dy) => fluid.slosh(dx*0.5, dy*0.4);
  cam._onDragEnd  = (dx, dy) => fluid.slosh(dx*3, dy*2.5);

  window.neuralAudio = function(bass, mid, treble) {
    fluid.bass   = Math.max(0, Math.min(1, bass   ||0));
    fluid.mid    = Math.max(0, Math.min(1, mid    ||0));
    fluid.treble = Math.max(0, Math.min(1, treble ||0));
  };

  let mouseX=0, mouseY=0;
  mainCanvas.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    if (!cam.drag) { mouseX=e.clientX; mouseY=e.clientY; }
    mainCanvas.style.cursor = renderer.hoveredNode ? 'pointer' : 'default';
  });

  function inspectAtPointer(e) {
    const t   = performance.now()*0.001;
    const hit = renderer.hitTest(ns, t, e.clientX, e.clientY, e.pointerType === 'touch');
    if (hit) {
      ns._selected = hit;
      UI.openPanel(hit);
    } else {
      ns._selected = null;
      UI.closePanel();
    }
  }

  ns.onRefreshHUD  = () => UI.refreshHUD(ns);
  ns.onBuddyChange = (buddy) => {
    slime.setNames(slime.ownerName, buddy.name);
    refreshShapeControls();
    const status = document.getElementById('live-context');
    status.textContent = '';
    status.hidden = true;
    if (ns.sourceNodes.some(node => node.hexigridSource?.agentId !== buddy.bboBuddyId)) ns.setSourceNodes([]);
    UI.closePanel();
    UI.renderBuddyChips(ns);
    document.title = `Buddy · ${buddy.name} · Neural Map`;
    window.parent?.postMessage({ type: 'neural-map-active-agent', agentId: buddy.bboBuddyId || '' }, window.location.origin);
  };

  UI.init(ns, cam, fluid, renderer);
  ns.onPersistenceError = (reason) => UI.showMapActionFeedback(reason?.kind === 'restore'
    ? 'Saved map data could not be opened. Automatic saving is paused to protect it.'
    : 'Could not save map-only changes on this device. Export the brain to keep a copy.');

  setTimeout(() => {
    const h = document.getElementById('hint');
    if (h) h.style.opacity = '0';
  }, 5000);

  let hue=148;
  let themeHue = null;
  function colorHue(value) {
    const context = document.createElement('canvas').getContext('2d');
    context.fillStyle = '#b7a0ff';
    context.fillStyle = value;
    const match = /^#([0-9a-f]{6})$/i.exec(context.fillStyle);
    if (!match) return null;
    const rgb = [0, 2, 4].map(i => parseInt(match[1].slice(i, i + 2), 16) / 255);
    const max = Math.max(...rgb), min = Math.min(...rgb), delta = max - min;
    if (!delta) return 0;
    const h = max === rgb[0] ? ((rgb[1] - rgb[2]) / delta) % 6
      : max === rgb[1] ? (rgb[2] - rgb[0]) / delta + 2 : (rgb[0] - rgb[1]) / delta + 4;
    return (h * 60 + 360) % 360;
  }
  let prev=performance.now();

  let animation = 0;
  let inView = false;
  let readyToAnimate = window.parent === window;
  let previousSlimeClip = '';
  function schedule() {
    cancelAnimationFrame(animation);
    if (readyToAnimate && inView && !document.hidden) {
      prev = performance.now();
      animation = requestAnimationFrame(loop);
    }
  }
  function loop(now) {
    animation = requestAnimationFrame(loop);
    // Idle phone animation still draws the full scene at 30 fps. Sample input
    // every frame so a drag, zoom, focus change or pulse responds immediately.
    if (touchDisplay.matches && now - prev < 32 && !cam.drag && !ns.pulses.length &&
        Math.abs(cam._tTheta - cam.theta) < 0.001 && Math.abs(cam._tPhi - cam.phi) < 0.001 &&
        Math.abs(cam._tRadius - cam.radius) < 0.01) return;
    const dt  = Math.max(0, Math.min((now-prev)/1000, 0.05));
    prev = now;
    const t = now*0.001;

    cam.update();
    fluid.activation = ns.activation;
    ns.tick(dt);
    const _audioLevel = fluid.bass*0.6 + fluid.mid*0.3 + fluid.treble*0.1;
    hue = themeHue === null ? (hue + dt * (1.5 + _audioLevel * 130)) % 360
      : (themeHue + Math.sin(t * 0.2) * 14 + _audioLevel * 18 + 360) % 360;

    // Build TI projected hull — this is the slime boundary
    const pts = [];
    for (const v of TIGeometry.VERTS) {
      const p = cam.project(v[0], v[1], v[2]);
      if (!p.behind) pts.push({x:p.sx, y:p.sy});
    }

    if (pts.length >= 3) {
      const hull = SPHFluid.buildConvexHull(pts);
      if (hull.length >= 3) {
        const c = SPHFluid.hullCentroid(hull);
        const r = SPHFluid.hullInscribedRadius(hull, c.x, c.y);

        fluid.hull = hull;  // kept for SVG clip reference

        if (!fluid.ready && r > 10) {
          fluid.init(hull);
        } else if (fluid.ready) {
          fluid.step(dt);
        }

        // CSS clip-path on the wrapper cuts the SVG filter output at the
        // hull boundary — prevents Gaussian blur spread from escaping the TI.
        const slimeClip = 'polygon(' + hull.map(p => `${p.x}px ${p.y}px`).join(',') + ')';
        if (slimeClip !== previousSlimeClip) {
          slimeWrap.style.clipPath = slimeClip;
          previousSlimeClip = slimeClip;
        }

        slime.render(fluid, hue, cam, hull);
        if (shapeSelect.value !== String(slime.shapeTo)) shapeSelect.value=String(slime.shapeTo);
      }
    }

    renderer.frame(ns, t, mouseX, mouseY);
  }

  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    schedule();
  }).observe(mainCanvas);
  document.addEventListener('visibilitychange', schedule);

  function syncBuddyProfiles(message, source) {
    if (message.persistLocalBrain === true && !ns.localBrainRestored) {
      ns.localPersistenceEnabled = true;
      ns.localBrainRestored = true;
      ns.restoreLocalBrain();
    }
    const mapping = {};
    const profiles = Array.isArray(message.profiles) ? message.profiles : [];
    for (const profile of profiles) {
      if (!profile || profile.bboBuddyId == null) continue;
      const profileId = String(profile.bboBuddyId);
      let buddy = Object.values(ns.buddyDB).find(item => item.bboBuddyId === profileId);
      if (!buddy) buddy = Object.values(ns.buddyDB).find(item => !item.bboBuddyId && item.name === 'Buddy');
      if (!buddy) {
        const colorIdx = ((Number(profile.colorIdx) || 0) % BUDDY_COLORS.length + BUDDY_COLORS.length) % BUDDY_COLORS.length;
        const nmId = ns.createBuddy(profile.name || 'Buddy', colorIdx, profile.persona || '');
        buddy = ns.buddyDB[nmId];
      }
      buddy.bboBuddyId = profileId;
      buddy.name = String(profile.name || 'Buddy').slice(0, 120);
      buddy.persona = String(profile.persona || '');
      buddy.avatarImage = String(profile.avatarImage || '');
      buddy.model = String(profile.model || '');
      mapping[profileId] = buddy.id;
    }
    ns.currentProfileIds = new Set(Object.keys(mapping));
    const currentProfileId = ns.buddyDB[ns.activeBuddy]?.bboBuddyId;
    const requestedId = message.activeBboBuddyId == null ? '' : String(message.activeBboBuddyId);
    const activeNmId = mapping[requestedId] || mapping[currentProfileId] || Object.values(mapping)[0] || null;
    if (activeNmId && activeNmId !== ns.activeBuddy) ns.switchBuddy(activeNmId);
    else if (activeNmId) {
      if (message.type === 'init-buddies') postActiveAgent(ns.buddyDB[activeNmId]);
    }
    else ns.setSourceNodes([]);
    slime.setNames(message.ownerName, ns.buddyDB[ns.activeBuddy]?.name);
    refreshShapeControls();
    UI.renderBuddyChips(ns);
    source?.postMessage({ type: 'buddies-inited', mapping }, window.location.origin);
  }

  function postActiveAgent(buddy) {
    window.parent?.postMessage({ type: 'neural-map-active-agent', agentId: buddy?.bboBuddyId || '' }, window.location.origin);
  }

  function replaceSourceNodes(message) {
    const buddy = ns.buddyDB[ns.activeBuddy];
    if (!buddy || buddy.bboBuddyId !== String(message.agentId || '')) return;
    const records = Array.isArray(message.nodes) ? message.nodes : [];
    const count = records.filter(item => !item.anchor).length;
    let orbit = 0;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const anchor = records.find(item => item?.anchor === true);
    const projected = records.flatMap((item, index) => {
      const type = Object.prototype.hasOwnProperty.call(NODE_TYPES, item?.type) ? item.type : '';
      if (!type || item.id == null) return [];
      const source = String(item.source || 'harness').slice(0, 60);
      const sourceId = String(item.id).slice(0, 180);
      const id = `HG:${source}:${sourceId}`;
      const slot = item.anchor ? 0 : ++orbit;
      const fraction = (slot - 0.5) / Math.max(1, count);
      const y = item.anchor ? 0 : 1 - 2 * fraction;
      const radius = item.anchor ? 0 : 6 + (slot % 8) * 0.42;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const angle = item.anchor ? -0.35 : slot * goldenAngle;
      const x = Math.cos(angle) * ring * radius;
      const z = Math.sin(angle) * ring * radius;
      const label = String(item.label || item.summary || type).slice(0, 120);
      const relatedInput = Array.isArray(item.relatedTo) ? item.relatedTo : [item.relatedTo].filter(Boolean);
      const relatedTo = [...new Map(relatedInput
        .filter(ref => ref && typeof ref.kind === 'string' && typeof ref.id === 'string')
        .map(ref => [`${ref.kind.slice(0, 60)}\u0000${ref.id.slice(0, 180)}`, {
          kind: ref.kind.slice(0, 60), id: ref.id.slice(0, 180),
          type: Object.prototype.hasOwnProperty.call(EDGE_TYPES, ref.type) ? ref.type : 'RELATED'
        }])).values()];
      return [{
        id, type, ti: NODE_TYPES[type], label,
        summary: String(item.summary || '').slice(0, 12000),
        detail: String(item.detail || '').slice(0, 12000),
        scope: [ns.activeBuddy], x, y: y * radius, z, baseY: y * radius,
        rootX: 0, rootY: 0, rootZ: 0,
        wpts: [[x * 0.38, y * radius * 0.38, z * 0.38], [x * 0.72, y * radius * 0.72, z * 0.72]],
        phase: slot * 0.73, dspd: 0.12, spawnT: 0, op: 0, flash: 0,
        created: item.createdAt || new Date().toISOString(), lastFired: null,
        conns: [], acts: 0, confidence: 1, reinforcements: 0, decayRate: 0,
        triggers: [], priority: 0, aiGenerated: false, contradictions: [],
        hexigridSource: { kind: source, id: sourceId, agentId: String(message.agentId), anchor: item.anchor === true,
          label, relatedTo: relatedTo.length ? relatedTo : null }
      }];
    });
    const previous = new Map(ns.sourceNodes.map(node => [node.id, node]));
    for (const node of projected) {
      const old = previous.get(node.id);
      if (old) {
        node.spawnT = old.spawnT;
        node.op = old.op;
        node.flash = old.flash;
        node.acts = old.acts;
        node.lastFired = old.lastFired;
      }
    }
    const preserved = new Set(Array.isArray(message.preserveSources) ? message.preserveSources : []);
    const currentIds = new Set(projected.map(node => node.id));
    for (const node of ns.sourceNodes) {
      if (node.hexigridSource?.agentId === String(message.agentId) && preserved.has(node.hexigridSource.kind) && !currentIds.has(node.id)) projected.push(node);
    }
    const inspected = ns._selected?.hexigridSource && ns._selected.id;
    ns.setSourceNodes(projected);
    if (inspected) {
      const updated = ns.getNode(inspected);
      if (updated) UI.openPanel(updated);
      else UI.closePanel();
    }
  }

  // ── BBO-OS Bridge: postMessage interface ──────────────────────────────────
  // Receives commands from the parent BBO-OS window (neural_map_bridge.js).
  // All neural-map files are otherwise untouched — this is the only wiring needed.
  let played = new Set();
  function showContextActivity(status, text) {
    if (status.textContent !== text) status.textContent = text;
    if (status.hidden !== !text) status.hidden = !text;
  }
  window.addEventListener('message', function(e) {
    if (e.source !== window.parent) return;
    if (e.origin !== window.location.origin && !(e.origin === 'null' && window.location.protocol === 'file:')) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'hexigrid-theme': {
        const root = document.documentElement;
        const names = ['bg', 'surface', 'surface-2', 'surface-3', 'line', 'line-bright',
          'text', 'muted', 'dim', 'violet', 'violet-soft', 'mint', 'mint-soft', 'amber', 'red'];
        for (const name of names) {
          const color = msg.colors?.[name];
          if (typeof color === 'string' && CSS.supports('color', color)) root.style.setProperty(`--hg-${name}`, color);
        }
        root.dataset.themeMode = msg.light === true ? 'light' : 'dark';
        root.dataset.theme = typeof msg.theme === 'string' ? msg.theme : '';
        root.style.colorScheme = root.dataset.themeMode;
        renderer.setLightTheme(msg.light === true);
        slime.setTheme(root.dataset.theme, msg.light === true);
        themeHue = colorHue(msg.colors?.violet || '#b7a0ff');
        renderer.setWireHue(themeHue);
        UI.refreshHUD(ns);
        if (!readyToAnimate) { readyToAnimate = true; schedule(); }
        break;
      }

      case 'hexigrid-map-types':
        applyNeuralMapTypes(msg.config);
        for (const node of ns.displayNodes()) node.ti = NODE_TYPES[node.type] || node.ti || NODE_TYPES.MEMORY;
        UI.refreshHUD(ns);
        break;

      case 'neural-map-types-result':
        UI.handleNodeTypesResult(msg);
        break;

      case 'context-activity': {
        if (ns.buddyDB[ns.activeBuddy]?.bboBuddyId !== msg.agentId) break;
        const status = document.getElementById('live-context');
        if (msg.unavailable) { showContextActivity(status, 'Live context unavailable'); break; }
        const events = Array.isArray(msg.events) ? msg.events : [];
        if (!ns.sourceNodes.length) { showContextActivity(status, ''); break; }
        const active = events.filter(event => event.finishedAt === null);
        if (active.length) ns.activationTarget = Math.max(ns.activationTarget, 0.65);
        const latest = active.at(-1) || events.at(-1);
        const visible = new Set(active.length ? active : latest ? [latest] : []);
        const labels = new Set();
        for (const event of events) {
          for (const id of event.nodes) {
            const node = ns.getNode(id);
            if (!node) continue;
            if (!played.has(event.id) && Date.now() - event.at < 5000) ns.firePulse(node, false);
            if (visible.has(event)) labels.add(node.label);
          }
        }
        if (events.some(event => !played.has(event.id) && Date.now() - event.at < 5000)) fluid.pulse();
        played = new Set(events.map(event => event.id));
        showContextActivity(status, latest ? (active.length ? 'Active turn' : 'Last dispatch') + ' · ' + new Date(latest.at).toLocaleTimeString() + ' · ' +
          ([...labels].join(' · ') || 'No mapped context') : '');
        break;
      }

      case 'neural-map-memory-result':
        UI.handleMemorySaveResult(msg);
        break;

      case 'deserialize':
        if (msg.brain && ns.ai.deserialize(msg.brain)) {
          ns.saveToBuddy();
          UI.renderBuddyChips(ns);
        }
        break;

      case 'switch-buddy':
        if (msg.nmBuddyId && ns.buddyDB[msg.nmBuddyId]) {
          ns.switchBuddy(msg.nmBuddyId);
        }
        break;

      case 'init-buddies':
      case 'sync-buddies': {
        // Reconcile by stable HexiGrid profile ID. Profile refreshes never erase
        // user-authored map nodes or create a second copy of the agent profile.
        syncBuddyProfiles(msg, e.source);
        break;
      }

      case 'replace-source-nodes':
        replaceSourceNodes(msg);
        break;

      case 'create-buddy': {
        // Create a new neural-map buddy mapped to a BBO-OS buddy
        const colorIdx = (msg.colorIdx ?? 0) % 8;
        const nmId = ns.createBuddy(msg.name || 'Buddy', colorIdx, msg.persona || '');
        if (msg.bboBuddyId != null) ns.buddyDB[nmId].bboBuddyId = String(msg.bboBuddyId);
        if (msg.avatarImage) ns.buddyDB[nmId].avatarImage = String(msg.avatarImage);
        ns.switchBuddy(nmId);
        // Tell parent the mapping
        e.source?.postMessage({ type: 'buddy-created', bboBuddyId: msg.bboBuddyId, nmBuddyId: nmId }, '*');
        break;
      }

      case 'delete-buddy': {
        if (msg.nmBuddyId && ns.buddyDB[msg.nmBuddyId]) {
          ns.deleteBuddy(msg.nmBuddyId);
          UI.renderBuddyChips(ns);
        }
        break;
      }

      case 'update-buddy': {
        const b = ns.buddyDB[msg.nmBuddyId];
        if (b) {
          if (msg.name    !== undefined) b.name    = msg.name;
          if (msg.persona !== undefined) b.persona = msg.persona;
          UI.renderBuddyChips(ns);
          if (ns.activeBuddy === msg.nmBuddyId && ns.onBuddyChange) ns.onBuddyChange(b);
        }
        break;
      }

      case 'create-node': {
        const type = Object.prototype.hasOwnProperty.call(NODE_TYPES, msg.nodeType) ? msg.nodeType : 'MEMORY';
        const node = ns.ai.createNode(type, msg.label || '?', msg.summary || '', msg.detail || '', {
          confidence: msg.confidence ?? 0.8,
          triggers:   msg.triggers   ?? [],
          priority:   msg.priority   ?? 0.5,
        });
        // After writing, push updated context back to parent
        _pushContext(e.source);
        break;
      }

      case 'reinforce-node': {
        // Find by id first, then by label
        const n = msg.nodeId
          ? ns.getNode(msg.nodeId)
          : ns.nodes.find(x => x.label?.toLowerCase() === (msg.label || '').toLowerCase());
        if (n && !n.hexigridSource) { ns.ai.reinforce(n.id); _pushContext(e.source); }
        break;
      }

      case 'audio':
        if (typeof window.neuralAudio === 'function')
          window.neuralAudio(msg.bass || 0, msg.mid || 0, msg.treble || 0);
        break;

      case 'request-save':
        // Parent asked us to serialize — send it back
        e.source?.postMessage({
          type:       'save-brain',
          brain:      ns.ai.serialize(),
          buddyMap:   msg.buddyMap || {},
          bboBuddyId: msg.bboBuddyId,
        }, '*');
        break;

      case 'request-context':
        _pushContext(e.source, msg.bboBuddyId);
        break;
    }
  });

  function _pushContext(source, bboBuddyId) {
    if (!source) return;
    const context = ns.ai.buildContext('');
    source.postMessage({ type: 'context-update', context, bboBuddyId: bboBuddyId || null }, '*');
  }

})();
