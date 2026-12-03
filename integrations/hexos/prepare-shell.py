#!/usr/bin/env python3
"""Install the supplied HexOS shell with only its native-app hooks enabled."""
import pathlib
import re
import sys

source = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
html = source.read_text(encoding="utf-8")
replacements = (
    ("const APPS = [['files', 'Files', 'folder'], ['settings', 'Settings', 'sliders'], ['monitor', 'Task Manager', 'pulse']];", """Object.assign(ICON, {
    home: 'M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
    terminal: 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
    browser: 'M3 5h18v14H3zM3 9h18M7 7h.01M10 7h.01M6 12h12',
  });
  const APPS = [['files', 'File Manager', 'folder'], ['monitor', 'Task Manager', 'pulse'], ['browser', 'Browser', 'browser'], ['terminal', 'Guest terminal', 'terminal'], ['settings', 'Settings', 'sliders']];
  const QUICK_ACTIONS = [['home','Home','home'],['search','Search','search'],['files','File Manager','folder'],['monitor','Task Manager','pulse'],['browser','Browser','browser'],['settings','Settings','sliders']];
  const quickState = (() => { try { const v = JSON.parse(localStorage.getItem('hexos.quick-actions') || '{}'); return { order: Array.isArray(v.order) ? v.order.filter(k => QUICK_ACTIONS.some(a => a[0] === k)) : QUICK_ACTIONS.map(a => a[0]), hidden: Array.isArray(v.hidden) ? v.hidden : [] }; } catch { return { order: QUICK_ACTIONS.map(a => a[0]), hidden: [] }; } })();
  quickState.order = [...new Set([...quickState.order, ...QUICK_ACTIONS.map(a => a[0])])];
  function saveQuickState() { try { localStorage.setItem('hexos.quick-actions', JSON.stringify(quickState)); } catch {} }
  function applyQuickState() {
    const dock = view.querySelector('.dock'); if (!dock) return;
    for (const id of quickState.order) { const button = dock.querySelector(`[data-app="${id}"]`); if (button) { button.classList.toggle('widget-off', quickState.hidden.includes(id)); dock.appendChild(button); } }
  }
  function renderQuickSettings() {
    const root = $('#quickActionSettings'); if (!root) return;
    const workspace = localStorage.getItem('hexos.workspace') || 'everyday';
    $('#hexWorkspace').value = workspace;
    root.innerHTML = quickState.order.map((id, index) => { const item = QUICK_ACTIONS.find(a => a[0] === id); return `<div class="qa-row" draggable="true" data-quick-row="${id}"><span>${item[1]}</span><button type="button" data-quick-move="-1" data-quick-id="${id}" aria-label="Move ${item[1]} up" ${index === 0 ? 'disabled' : ''}>↑</button><button type="button" data-quick-move="1" data-quick-id="${id}" aria-label="Move ${item[1]} down" ${index === quickState.order.length - 1 ? 'disabled' : ''}>↓</button><label class="tg"><input type="checkbox" data-quick-visible="${id}" ${quickState.hidden.includes(id) ? '' : 'checked'}> Show</label></div>`; }).join('');
    const monitorRoot = $('#monitorSettings');
    if (monitorRoot) monitorRoot.innerHTML = MET.map(([id, name]) => `<label class="tg qa-monitor">${name}<input type="checkbox" data-monitor-visible="${id}" ${monitorEnabled(id) ? 'checked' : ''}></label>`).join('');
  }
  function pinnedApps() {
    try {
      const saved = JSON.parse(localStorage.getItem('hexos.pinned-apps') || 'null');
      if (Array.isArray(saved)) return saved;
    } catch {}
    return ['files', 'browser', 'settings'];
  }
  function renderStartMenu() {
    const input = $('#osStartSearch'), query = (input?.value || '').trim().toLowerCase();
    const pinned = pinnedApps();
    const visible = APPS.filter(a => !query || (a[1] + ' app').toLowerCase().includes(query));
    const appButton = ([id,name,icon]) => `<div class="os-app-row"><button class="it" data-act="app" data-app="${id}">${ic(icon)}<span>${name}</span></button><button class="os-pin" data-pin-app="${id}" title="${pinned.includes(id) ? 'Unpin' : 'Pin'} ${name}" aria-label="${pinned.includes(id) ? 'Unpin' : 'Pin'} ${name}">${pinned.includes(id) ? '★' : '＋'}</button></div>`;
    $('#osPinned').innerHTML = visible.filter(a => pinned.includes(a[0])).map(appButton).join('') || '<small class="os-empty">Pin an app from All apps.</small>';
    $('#osAllApps').innerHTML = visible.map(appButton).join('') || '<small class="os-empty">No matching apps.</small>';
    let recent = []; try { recent = JSON.parse(localStorage.getItem('hexos.recent-apps') || '[]'); } catch {}
    $('#osRecommended').innerHTML = recent.slice(0, 3).map(id => APPS.find(a => a[0] === id)).filter(Boolean).map(([id,name,icon]) => `<button class="it" data-act="app" data-app="${id}">${ic(icon)}${name}</button>`).join('') || '<small class="os-empty">Your recently used apps will appear here.</small>';
  }
  function toggleStart(button) {
    togglePop('osStartMenu');
    const menu = $('#osStartMenu');
    if (menu.hidden) return;
    renderStartMenu();
    const rect = button.getBoundingClientRect();
    menu.style.inset = 'auto';
    menu.style.left = Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 4)) + 'px';
    const below = rect.bottom + menu.offsetHeight + 4 <= innerHeight;
    menu.style.top = (below ? rect.bottom + 4 : Math.max(4, rect.top - menu.offsetHeight - 4)) + 'px';
  }
  function launchHexApp(id) {
    if (id === 'search') { closePops(); const q = $('#osQ'); q?.focus(); q?.select(); return; }
    try { const recent = JSON.parse(localStorage.getItem('hexos.recent-apps') || '[]'); localStorage.setItem('hexos.recent-apps', JSON.stringify([id, ...recent.filter(x => x !== id)].slice(0, 8))); } catch {}
    if (window.__hexosAccount) window.__hexosAccount.barPosition = prefs.bar;
    if (['files', 'browser', 'terminal'].includes(id) && window.HexOSBridge?.launchApp?.(id)) return;
    if (id === 'terminal') return;
    openWin(id);
  }"""),
    ("const MET = [['cpu', 'CPU'], ['mem', 'Memory'], ['disk', 'Disk'], ['net', 'Network'], ['gpu', 'GPU']];", """Object.assign(ICON, { fps: 'M3 12h4l3-8 4 16 3-8h4' });
  const MET = [['cpu', 'CPU'], ['mem', 'Memory'], ['disk', 'Disk'], ['net', 'Network'], ['gpu', 'GPU'], ['fps', 'FPS / frame time']];
  function monitorPrefs() { try { return JSON.parse(localStorage.getItem('hexos.task-monitors') || '{}'); } catch { return {}; } }
  function monitorEnabled(id) { return monitorPrefs()[id] !== false; }
  function applyMonitorVisibility() {
    const task = view.querySelector('.win[data-id="monitor"]'); if (!task) return;
    const visible = MET.filter(([id]) => monitorEnabled(id));
    task.querySelectorAll('.tk-rs').forEach(button => { button.closest('.tk-r').hidden = !monitorEnabled(button.dataset.m); });
    if (visible.length && !visible.some(([id]) => id === TM.sel)) tkSel(visible[0][0]);
    window.HexOSFrameSampler?.(monitorEnabled('fps'));
  }
  let fpsRaf = 0, fpsStart = 0, fpsFrames = 0;
  window.__hexosFrameStats = { available: false, fps: null, frameTime: null };
  window.HexOSFrameSampler = enabled => {
    if (!enabled) { if (fpsRaf) cancelAnimationFrame(fpsRaf); fpsRaf = 0; window.__hexosFrameStats = { available: false, fps: null, frameTime: null }; return; }
    if (fpsRaf) return;
    fpsStart = 0; fpsFrames = 0;
    const frame = now => {
      if (!fpsStart) fpsStart = now;
      else fpsFrames++;
      const elapsed = now - fpsStart;
      if (elapsed >= 1000 && fpsFrames) {
        window.__hexosFrameStats = { available: true, fps: fpsFrames * 1000 / elapsed, frameTime: elapsed / fpsFrames, source: 'HexOS desktop renderer' };
        fpsStart = now;
        fpsFrames = 0;
      }
      fpsRaf = requestAnimationFrame(frame);
    };
    fpsRaf = requestAnimationFrame(frame);
  };"""),
    ("g = r.gpu || {};", "g = r.gpu || {}, f = r.fps || window.__hexosFrameStats || {};"),
    ("gpu: { v: num(g.total) }, up: num(r.uptime)", "gpu: { v: g.available === false || !Number.isFinite(Number(g.total)) ? null : num(g.total) }, fps: { v: f.available ? num(f.fps, null) : null, frameTime: f.available ? num(f.frameTime, null) : null }, up: num(r.uptime)"),
    ("gpu: { v: S.gpu }, up: (Date.now() - T0) / 1000 + 5025", "gpu: { v: S.gpu }, fps: { v: 60, frameTime: 16.7 }, up: (Date.now() - T0) / 1000 + 5025"),
    ("const MV = { cpu: (s) => Math.round(s.cpu.v) + '%', mem: (s) => Math.round(s.mem.pct) + '%', disk: (s) => fmtMBs(s.disk.r + s.disk.w), net: (s) => fmtRate(s.net.d + s.net.u), gpu: (s) => Math.round(s.gpu.v) + '%' };", "const MV = { cpu: (s) => Math.round(s.cpu.v) + '%', mem: (s) => Math.round(s.mem.pct) + '%', disk: (s) => fmtMBs(s.disk.r + s.disk.w), net: (s) => fmtRate(s.net.d + s.net.u), gpu: (s) => s.gpu.v == null ? 'Unavailable' : Math.round(s.gpu.v) + '%', fps: (s) => s.fps.v == null ? 'Unavailable' : Math.round(s.fps.v) + ' FPS' };"),
    ("const MS = { cpu: (s) => s.procs.length + ' processes', mem: (s) => fmtMB(s.mem.used) + ' of ' + fmtMB(s.mem.total), disk: (s) => 'Read ' + fmtMBs(s.disk.r) + ', write ' + fmtMBs(s.disk.w), net: (s) => 'Down ' + fmtRate(s.net.d) + ', up ' + fmtRate(s.net.u), gpu: () => 'Compositor' };", "const MS = { cpu: (s) => s.procs.length + ' processes', mem: (s) => fmtMB(s.mem.used) + ' of ' + fmtMB(s.mem.total), disk: (s) => 'Read ' + fmtMBs(s.disk.r) + ', write ' + fmtMBs(s.disk.w), net: (s) => 'Down ' + fmtRate(s.net.d) + ', up ' + fmtRate(s.net.u), gpu: (s) => s.gpu.v == null ? 'Guest GPU telemetry unavailable' : 'Guest GPU telemetry', fps: (s) => s.fps.v == null ? 'Open Task Manager to measure the HexOS shell' : 'Frame time ' + s.fps.frameTime.toFixed(1) + ' ms' };"),
    ("push('gpu', snap.gpu.v);", "push('gpu', snap.gpu.v || 0); push('fps', snap.fps.v || 0);"),
    ("gpu: `<div class=\"tk-sts\">${stT('a1', 'Utilization')}${stT('a2', 'Wallpaper motion')}${stT('a3', 'Open windows')}${stT('a4', 'Floating meters')}</div>`", "gpu: `<div class=\"tk-sts\">${stT('a1', 'Utilization')}${stT('a2', 'Guest telemetry')}${stT('a3', 'Open windows')}${stT('a4', 'Floating meters')}</div>`,\n      fps: `<div class=\"tk-sts\">${stT('a1', 'Frames per second')}${stT('a2', 'Average frame time')}${stT('a3', 'Measurement source')}${stT('a4', 'Status')}</div>`"),
    ("set('gmax', m === 'disk' ? fmtMBs(mx) : m === 'net' ? fmtRate(mx) : '100%');", "set('gmax', m === 'disk' ? fmtMBs(mx) : m === 'net' ? fmtRate(mx) : m === 'fps' ? '100 FPS' : '100%');"),
    ("} else {\n      set('sub', 'Compositor'); set('a1', Math.round(s.gpu.v) + '%'); set('a2', calm() ? 'Off' : 'On'); set('a3', String(view.querySelectorAll('.win').length)); set('a4', String(Object.keys(prefs.mtr).length));\n    }", "} else if (m === 'gpu') {\n      set('sub', s.gpu.v == null ? 'Guest GPU telemetry unavailable' : 'Guest GPU telemetry'); set('a1', MV.gpu(s)); set('a2', s.gpu.v == null ? 'Unavailable' : 'Live'); set('a3', String(view.querySelectorAll('.win').length)); set('a4', String(Object.keys(prefs.mtr).length));\n    } else {\n      set('sub', s.fps.v == null ? 'No frame sample yet' : 'HexOS desktop renderer'); set('a1', MV.fps(s)); set('a2', s.fps.frameTime == null ? 'Unavailable' : s.fps.frameTime.toFixed(1) + ' ms'); set('a3', 'Guest desktop'); set('a4', s.fps.v == null ? 'Open Task Manager' : 'Live sample');\n    }"),
    ("const savePrefs = () =>", """const widgets = [
      ['#osStart','Start'], ['#osSrch','Search'], ['#osTrayBtn','Tray'],
      ['#osConnBtn','Connections and sound'], ['#osClock','Clock'],
      ['#osWx','Weather'], ['#osPf','Profile'], ['.dock','App dock']
    ];
    function applyWidgets() {
      for (const [selector] of widgets) {
        view.querySelector(selector)?.classList.toggle('widget-off', prefs.hiddenWidgets.includes(selector));
      }
    }
    const savePrefs = () =>"""),
    ("return { tz, off:", "return { hiddenWidgets: Array.isArray(o.hiddenWidgets) ? o.hiddenWidgets.filter(k => typeof k === 'string') : [], tz, off:"),
    ('<span class="sp sp0"></span>', '''<button class="tb" id="osStart" data-act="start" type="button" aria-label="HexOS Start" title="HexOS Start" aria-controls="osStartMenu"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5 M12 12v10 M3 17l9-15 9 15Z"/></svg></button><span class="sp sp0"></span>'''),
    ('<div id="wins"></div>', '''<div id="wins"></div><nav class="pop os-start" id="osStartMenu" aria-label="Start" hidden>
      <header class="os-start-head"><b>Start</b><span>${esc(p.name)}</span></header><label class="os-start-search">${ic('search')}<input id="osStartSearch" type="search" placeholder="Find apps and settings" aria-label="Search Start"></label>
      <section class="os-start-section"><h2>Pinned</h2><div id="osPinned"></div></section><section class="os-start-section"><h2>All apps</h2><div id="osAllApps"></div></section>
      <section class="os-start-section"><h2>Recommended</h2><div id="osRecommended"></div></section><div class="sep"></div><button class="it" data-act="appearance">${ic('sliders')}Appearance</button></nav>'''),
    ("else if (a === 'profile')", "else if (a === 'start') toggleStart(b); else if (a === 'profile')"),
    ("[data-act=tray],[data-act=conn],[data-act=profile],[data-act=clock]", "[data-act=tray],[data-act=conn],[data-act=profile],[data-act=clock],[data-act=start],[data-app=home]"),
    ("settings: () => `<label", """settings: () => `<details><summary>Desktop items</summary>${widgets.map(([selector,name]) => `<label class="tg">${name}<input type="checkbox" data-widget="${selector}" ${prefs.hiddenWidgets.includes(selector) ? '' : 'checked'}></label>`).join('')}<small>Ctrl + Alt + S opens Settings even with all items hidden.</small></details><details><summary>Workspace and quick actions</summary><label class="tg">Workspace<select id="hexWorkspace"><option value="everyday">Everyday</option><option value="developer">Developer / Agent</option></select></label><small>Choose a default pinned set, then show, hide, or reorder actions below.</small><div id="quickActionSettings"></div></details><label"""),
    ("<div id=\"quickActionSettings\"></div></details><label", "<div id=\"quickActionSettings\"></div></details><details><summary>Task Manager monitors</summary><div id=\"monitorSettings\"></div></details><div id=\"hexGuestTools\"></div><label"),
    ("if (id === 'monitor') mountTaskMgr(wb); else wb.innerHTML = BODY[id]();", "if (id === 'monitor') mountTaskMgr(wb); else { wb.innerHTML = BODY[id](); if (id === 'settings') { renderQuickSettings(); window.HexOSGuestTools?.mount($('#hexGuestTools')); } }"),
    ("    { t: 'Date & time', s: 'Settings', i: 'pulse', k: 'clock time date zone 24-hour', run: () => togglePop('osTime') },", """    { t: 'Desktop items', s: 'Settings', i: 'sliders', k: 'desktop items widgets clock weather profile tray dock customize organize show hide', run: () => openWin('settings') },
    { t: 'Workspace', s: 'Settings', i: 'sliders', k: 'everyday developer agent workspace', run: () => openWin('settings') },
    { t: 'Quick actions', s: 'Settings', i: 'sliders', k: 'quick actions rearrange reorder taskbar home search browser settings', run: () => openWin('settings') },
    { t: 'Agent sandbox permissions', s: 'Settings', i: 'terminal', k: 'guest agent terminal browser grant revoke', run: () => openWin('settings') },
    { t: 'Task Manager monitors', s: 'Settings', i: 'pulse', k: 'task manager monitors cpu memory disk network gpu fps frame time', run: () => openWin('settings') },
    { t: 'Date & time', s: 'Settings', i: 'pulse', k: 'clock time date zone 24-hour', run: () => togglePop('osTime') },"""),
    ("let hits = [], cur = 0;", """let hits = [], cur = 0, fileHits = [], fileTimer = 0, fileRequest = 0;
    window.addEventListener('hexos:file-search-results', event => {
      const detail = event.detail || {};
      if (String(detail.requestId) !== String(fileRequest)) return;
      fileHits = (Array.isArray(detail.results) ? detail.results : []).map(file => ({ t: file.name, s: file.kind || 'File', i: 'folder', k: file.name.toLowerCase(), run: () => window.HexOSBridge?.openFile?.(file.path) }));
      hits = [...hits.slice(0, 5), ...fileHits].slice(0, 7); cur = 0; paint();
    });"""),
    ("      hits = !v ? all.filter((h) => h.s === 'App') : all.map((h) => ({ h, sc: h.t.toLowerCase().startsWith(v) ? 0 : h.t.toLowerCase().includes(v) ? 1 : h.k.includes(v) ? 2 : 9 })).filter((x) => x.sc < 9).sort((a, b) => a.sc - b.sc).map((x) => x.h);\n      hits = hits.slice(0, 7); cur = 0; paint();", """      clearTimeout(fileTimer); fileHits = []; fileRequest++;
      const request = fileRequest;
      hits = !v ? all.filter((h) => h.s === 'App') : all.map((h) => ({ h, sc: h.t.toLowerCase().startsWith(v) ? 0 : h.t.toLowerCase().includes(v) ? 1 : h.k.includes(v) ? 2 : 9 })).filter((x) => x.sc < 9).sort((a, b) => a.sc - b.sc).map((x) => x.h);
      hits = hits.slice(0, 7); cur = 0; paint();
      if (v.length >= 2) fileTimer = setTimeout(() => window.HexOSBridge?.searchFiles?.(v, request), 180);"""),
    ("  function paintG(svg) {\n    const m = svg.dataset.g, h = Stats.hist[m], mx = gMax(m), l = gPath(h.a, mx);", """  function paintG(svg) {
    const m = svg.dataset.g;
    if ((m === 'gpu' && Stats.snap?.gpu?.v == null) || (m === 'fps' && Stats.snap?.fps?.v == null)) {
      svg.querySelector('.gl').setAttribute('d', ''); svg.querySelector('.ga').setAttribute('d', '');
      const second = svg.querySelector('.gl2'); if (second) second.setAttribute('d', '');
      return 100;
    }
    const h = Stats.hist[m], mx = gMax(m), l = gPath(h.a, mx);"""),
    ("const t = !prefs.tms ? 'Paused' : s.live ? 'Live data' : 'Preview data'", "const t = !prefs.tms ? 'Paused' : s.live ? 'Live data' : 'Simulated preview'"),
    ("TM.rail = {}; wb.querySelectorAll('.tk-rs').forEach((b) => { TM.rail[b.dataset.m] = { v: b.querySelector('.tk-rv'), g: b.querySelector('.tk-g') }; });", "TM.rail = {}; wb.querySelectorAll('.tk-rs').forEach((b) => { TM.rail[b.dataset.m] = { v: b.querySelector('.tk-rv'), g: b.querySelector('.tk-g') }; }); applyMonitorVisibility();"),
    ("else if (a === 'close') { const w = b.closest('.win'), d = view.querySelector(`.dock [data-app=\"${w.dataset.id}\"]`); if (d) d.classList.remove('on'); w.remove(); }", "else if (a === 'close') { const w = b.closest('.win'), d = view.querySelector(`.dock [data-app=\"${w.dataset.id}\"]`); if (w.dataset.id === 'monitor') window.HexOSFrameSampler?.(false); if (d) d.classList.remove('on'); w.remove(); }"),
    (
        "<span class=\"grip\" title=\"Drag to move the dock\" aria-hidden=\"true\"></span>${APPS.map(([id, nm, i]) => `<button data-act=\"app\" data-app=\"${id}\" data-t=\"${nm}\" aria-label=\"${nm}\">${ic(i)}</button>`).join('')}</nav>",
        "<span class=\"grip\" title=\"Drag to move the dock\" aria-hidden=\"true\"></span>${QUICK_ACTIONS.map(([id, nm, i]) => `<button data-act=\"app\" data-app=\"${id}\" data-t=\"${nm}\" aria-label=\"${nm}\" title=\"${nm}\">${ic(i)}</button>`).join('')}</nav>",
    ),
    ("if (t.id === 'zIn')", """if (widgets.some(([id]) => id === t.dataset.widget)) {
      prefs.hiddenWidgets = prefs.hiddenWidgets.filter(id => id !== t.dataset.widget);
      if (!t.checked) prefs.hiddenWidgets.push(t.dataset.widget);
      savePrefs(); applyWidgets();
    } else if (t.id === 'zIn')"""),
    ("clockTick(); bindSearch();", "applyWidgets(); applyQuickState(); renderStartMenu(); clockTick(); bindSearch();"),
    ("function placePop(id, btn)", """view.addEventListener('input', e => {
      if (e.target.id === 'osStartSearch') renderStartMenu();
    });
    view.addEventListener('click', e => {
      const pin = e.target.closest('[data-pin-app]');
      if (pin) {
        const id = pin.dataset.pinApp;
        const saved = pinnedApps();
        const next = saved.includes(id) ? saved.filter(x => x !== id) : [...saved, id];
        localStorage.setItem('hexos.pinned-apps', JSON.stringify(next));
        renderStartMenu();
        return;
      }
      const move = e.target.closest('[data-quick-move]');
      if (move) { const at = quickState.order.indexOf(move.dataset.quickId), next = at + Number(move.dataset.quickMove); if (next >= 0 && next < quickState.order.length) { [quickState.order[at],quickState.order[next]] = [quickState.order[next],quickState.order[at]]; saveQuickState(); applyQuickState(); renderQuickSettings(); } return; }
    });
    view.addEventListener('change', e => {
      if (e.target.id === 'hexWorkspace') { localStorage.setItem('hexos.workspace', e.target.value); const pins = e.target.value === 'developer' ? ['files','monitor','browser','terminal'] : ['files','browser','settings']; localStorage.setItem('hexos.pinned-apps', JSON.stringify(pins)); renderStartMenu(); }
      if (e.target.dataset.quickVisible) { const id = e.target.dataset.quickVisible; quickState.hidden = e.target.checked ? quickState.hidden.filter(x => x !== id) : [...new Set([...quickState.hidden,id])]; saveQuickState(); applyQuickState(); renderQuickSettings(); renderStartMenu(); }
      if (e.target.dataset.monitorVisible) { const monitors = monitorPrefs(); monitors[e.target.dataset.monitorVisible] = e.target.checked; localStorage.setItem('hexos.task-monitors', JSON.stringify(monitors)); applyMonitorVisibility(); }
    });
    view.addEventListener('keydown', e => {
      if (e.target.id === 'osStartSearch' && e.key === 'Enter') $('#osAllApps [data-app]')?.click();
    });
    function placePop(id, btn)"""),
    ("function placePop(id, btn)", """document.addEventListener('keydown', e => {
      if (user && e.ctrlKey && e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault(); closePops(); openWin('settings');
      }
    });
    view.addEventListener('contextmenu', e => {
      if (user && !e.target.closest('.win,.pop,input,button')) {
        e.preventDefault(); closePops(); openWin('settings');
      }
    });
    function placePop(id, btn)"""),
    ("</head>", """<style>#os .widget-off{display:none!important}#os #osStart{color:rgb(var(--btn-hi))}#os #osStartMenu{position:fixed;width:min(390px,calc(100vw - 12px));max-height:85vh;overflow:auto}#os details summary{cursor:pointer;padding:8px 0}#os .os-start-head,#os .os-start-section h2{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;color:rgb(var(--mist));font-size:11px;letter-spacing:.12em;text-transform:uppercase}#os .os-start-search{display:flex;gap:8px;align-items:center;margin:4px 8px 10px;padding:8px 10px;border-radius:999px;background:rgb(var(--bg-e)/.7)}#os .os-start-search input{width:100%;border:0;background:transparent;color:rgb(var(--text));outline:0}#os .os-app-row{display:flex;align-items:center}.os-app-row .it{flex:1}.os-pin{width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:rgb(var(--mist))}.os-pin:hover{background:rgb(var(--text)/.08)}.os-empty{display:block;padding:9px;color:rgb(var(--mist))}.qa-row{display:flex;align-items:center;gap:6px;padding:5px 0}.qa-row>span{flex:1}.qa-row button{border:1px solid rgb(var(--text)/.12);border-radius:6px;background:rgb(var(--panel));color:rgb(var(--text));padding:3px 8px}.qa-row .tg{font-size:11px}</style></head>"""),
    (
        "window.HexOSShell = { mount() { os.classList.toggle('calm', calm()); os.classList.add('on'); route(); } };",
        """window.HexOSShell = { setWindowFocused(focused) {
          window.__hexosDesktopFocused = focused;
          if (focused) wallStart();
        }, mount(account) {
          const profile = profiles.find(p => p.id === account) || { id: account, name: account, color: AVC[0] };
          if (!profiles.includes(profile)) profiles.push(profile);
          window.__hexosAccount = { id: String(profile.id), name: String(profile.name), barPosition: prefs.bar };
          os.classList.toggle('calm', calm()); os.classList.add('on');
          desktop(profile); finish();
        } };""",
    ),
    ("if (document.hidden || (o && o.classList.contains('calm'))) return;", "if (document.hidden || window.__hexosDesktopFocused === false || (o && o.classList.contains('calm'))) return;"),
    ("else if (a === 'lock') route();", "else if (a === 'lock') window.HexOSBridge.lock();"),
    ("run: () => route() }", "run: () => window.HexOSBridge.lock() }"),
    (
        "else if (a === 'app') { closePops(); openWin(b.dataset.app); }",
        "else if (a === 'app') { if (b.dataset.app === 'home') toggleStart(b); else { closePops(); launchHexApp(b.dataset.app); } }",
    ),
    (
        "run: () => openWin(id)",
        "run: () => launchHexApp(id)",
    ),
    (
        "run: () => openWin('files')",
        "run: () => { if (!window.HexOSBridge?.launchApp?.('files')) openWin('files'); }",
    ),
    (
        "else if (a === 'restart') { closePops(); Loading.overlay('Restarting', 1300).then(() => location.reload()); }",
        "else if (a === 'restart') { closePops(); Loading.overlay('Restarting', 1300).then(() => { if (!window.HexOSBridge?.restart?.()) location.reload(); }); }",
    ),
    (
        "run: () => Loading.overlay('Restarting', 1300).then(() => location.reload())",
        "run: () => Loading.overlay('Restarting', 1300).then(() => { if (!window.HexOSBridge?.restart?.()) location.reload(); })",
    ),
    (
        "Colors, aurora, lattice, tracers, grain and photo for the whole system.</p>",
        "Colors, aurora, lattice, tracers, grain and photo for the whole system.</p><button type=\"button\" class=\"btn\" data-act=\"system-settings\">System appearance</button>",
    ),
    (
        "else if (a === 'appearance') { closePops(); openPanel(); }",
        "else if (a === 'appearance') { closePops(); openPanel(); } else if (a === 'system-settings') { window.HexOSBridge?.launchApp?.('settings'); }",
    ),
)
for before, after in replacements:
    if html.count(before) != 1:
        raise SystemExit(f"Expected exactly one HexOS shell hook, found {html.count(before)}: {before}")
    html = html.replace(before, after, 1)
review_harness = re.compile(r"<script>\s*// Front-end review harness only\..*?</script>", re.DOTALL)
if len(review_harness.findall(html)) != 1:
    raise SystemExit("Expected exactly one front-end-only review harness in the HexOS reference.")
html = review_harness.sub("", html, count=1)
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(html.replace('</body>', '<script src="./guest-tools.js"></script></body>', 1), encoding="utf-8")
# Only the local greeter can submit credentials. Block networking, frames, and form navigation.
policy = """<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' file:; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; base-uri 'none'">"""
greeter = html.replace('<head>', '<head>' + policy, 1).replace(
    '</body>', '<script src="./startup.js"></script></body>', 1,
)
# The native lock screen hides the bar but still uses its beat for lattice tracers.
greeter = greeter.replace("      monitor.draw();\n      const hb", "      const hb", 1)
# Read the clock, logo, wordmark and effects on the same display cadence.
# Leave the softer aurora on a slower cadence to limit full-window repaints.
greeter = greeter.replace("const logoGap = lowPower ? 50 : coarse ? 40 : 33;", "const logoGap = lowPower ? 33 : 1000 / 60;")
greeter = greeter.replace("const wordGap = lowPower ? 66 : 42;", "const wordGap = lowPower ? 50 : 33;")
greeter = greeter.replace("    backdrop.trace(now);\n    if (s.done)", """    if (!lastTrace || now - lastTrace >= 29) {
      lastTrace = now;
      backdrop.trace(now);
    }
    if (s.done)""", 1).replace("  function tick(now) {\n    frame", "  let lastTrace = 0;\n  function tick(now) {\n    frame", 1)
target.with_name("greeter.html").write_text(greeter, encoding="utf-8")
