(() => {
  const page = document.getElementById('view-virtual-computer');
  const steamOsPanel = document.getElementById('steamOsPanel');
  const steamOsPage = document.getElementById('view-steamos');
  const status = document.getElementById('vmHostStatus');
  const actionStatus = document.getElementById('vmActionStatus');
  const steamOsHostStatus = document.getElementById('steamOsHostStatus');
  const steamOsActionStatus = document.getElementById('steamOsVmStatus');
  const start = document.getElementById('startHexos');
  const stop = document.getElementById('stopHexos');
  let timer;
  let pendingRoute = null;
  const vmOsName = { windows: 'Windows', linux: 'Linux', android: 'Android', steamos: 'SteamOS', custom: 'Custom system' };
  const picker = window.hexigridDesktop?.chooseVmImage;
  const importButton = document.getElementById('importVmImage');
  const imageFile = document.getElementById('vmImageFile');
  const importStatus = document.getElementById('vmImportStatus');
  const requirementForm = document.getElementById('vmAppRequirementForm');
  const requirementList = document.getElementById('vmAppRequirements');
  const routeStatus = document.getElementById('vmRouteStatus');
  const androidRemote = document.getElementById('vmAndroidRemote');
  const androidNative = window.Capacitor?.getPlatform?.() === 'android';
  function showSteamOsRequirements() {
    if (!steamOsHostStatus) return;
    steamOsHostStatus.textContent = 'SteamOS needs a Windows host to run the virtual machine. Game files and disk images stay on that host.';
    const instructions = steamOsHostStatus.nextElementSibling;
    if (instructions?.tagName === 'P') instructions.hidden = true;
    if (!steamOsPanel.querySelector('[data-guide="games"]')) {
      steamOsHostStatus.insertAdjacentHTML('afterend', '<button type="button" class="secondary-button" data-action="open-guide-topic" data-guide="games">SteamOS setup guide</button>');
    }
  }
  if (androidNative) {
    showSteamOsRequirements();
    start.hidden = stop.hidden = true;
    document.getElementById('vmImportControls').hidden = true;
    document.getElementById('vmLibraryPanel').hidden = true;
    requirementForm.closest('section').hidden = true;
    document.getElementById('vmSetupSources').hidden = true;
    document.getElementById('vmGuestTools').hidden = true;
    androidRemote.hidden = false;
    document.getElementById('vmIntegrationHeading').textContent = 'Your PC-hosted virtual machine';
    document.querySelector('#vmIntegrationHeading + p').textContent = 'This phone opens the HexiGrid workspace on your PC through its Tailscale Serve HTTPS address.';
    const plugin = window.Capacitor?.Plugins?.HexiGridComputersOpenUrl;
    const heading = document.getElementById('vmIntegrationHeading');
    const details = heading.parentElement.querySelector('dl');
    details?.remove();
    document.getElementById('hexosResourceSettings')?.remove();
    const local = document.createElement('button');
    local.type = 'button';
    local.textContent = 'Open Android’s Linux VM';
    local.hidden = true;
    heading.parentElement.append(local);
    status.textContent = 'Checking the options for this phone…';
    async function detectLocalVm() {
      try {
        const host = await plugin.localVmStatus();
        local.hidden = !host.available;
        heading.textContent = host.available ? 'Linux on this phone' : 'Virtual machines';
        heading.nextElementSibling.textContent = host.available
          ? 'Android opens its Linux environment and guides the first download. HexOS is available on your PC.'
          : 'You can also manage a virtual machine on a connected computer.';
        status.textContent = host.available ? 'On-device Linux VM available' : host.avf
          ? 'If your device offers Linux development environment in Developer options, enable it for local Linux.'
          : 'This device does not offer Android’s Linux VM.';
      } catch {
        local.hidden = true;
        status.textContent = 'Local VM support could not be checked. You can still use a PC on your tailnet.';
      }
    }
    local.onclick = async () => {
      try { await plugin.openLocalVm(); }
      catch (error) { status.textContent = error.message; }
    };
    window.addEventListener('focus', detectLocalVm);
    detectLocalVm();
    const computerList = document.getElementById('vmAndroidComputers');
    let renderedComputers;
    function refreshAndroid(event) {
      if (event?.type !== 'hexigrid:workspace-computers' && !page.getClientRects().length) return;
      let computers = [];
      try { computers = window.HexiGridAndroidComputers?.list?.() || []; } catch { }
      const view = JSON.stringify(computers.map(({name,url}) => [name,url]));
      if (view === renderedComputers) return;
      renderedComputers = view;
      const rows = computers.map(computer => {
        const row = document.createElement('li');
        const label = document.createElement('span'); label.textContent = `${computer.name} · ${computer.url}`;
        const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Open PC virtual machines';
        open.onclick = async () => {
          open.disabled = true;
          try { await window.HexiGridAndroidComputers.open(computer.url, { virtualMachines: true }); }
          catch (error) { status.textContent = error.message || 'Android could not open that PC workspace.'; }
          finally { open.disabled = false; }
        };
        row.append(label,' ',open);
        return row;
      });
      if (!rows.length) {
        const empty = document.createElement('li');
          empty.textContent = 'No PC saved yet. Set up a PC connection above to save its Tailscale Serve HTTPS address.';
        rows.push(empty);
      }
      computerList.replaceChildren(...rows);
    }
    new MutationObserver(refreshAndroid).observe(page,{attributes:true,attributeFilter:['class','hidden']});
    window.addEventListener('hexigrid:rendered',refreshAndroid);
    window.addEventListener('hexigrid:workspace-computers',refreshAndroid);
    refreshAndroid();
    return;
  }
  const screenPanel = document.getElementById('vmScreenPanel');
  const screenAfter = screenPanel.nextElementSibling;
  const steamOsScreenOutlet = document.getElementById('steamOsScreenOutlet');
  const screenSurface = document.getElementById('vmScreenSurface');
  const screenTitle = document.getElementById('vmScreenTitle');
  const screenStatus = document.getElementById('vmScreenStatus');
  const screenPower = document.getElementById('vmScreenPower');
  let selectedScreenVmId = 'hexos';
  let selectedScreenName = 'HexOS';
  let screenClient = null;
  let failedScreenId = '';
  let pendingShutdown = null;
  const pendingPower = new Set();
  let startupTimer = 0;
  let startupMotion = 0;
  let startupStarted = 0;
  let readySince = null;
  const startup = document.getElementById('vmStartup');
  const startupArtwork = startup.querySelector('.vm-startup-assembly');
  const diagnostics = document.getElementById('vmStartupDiagnostics');
  const startupFpsControl = document.getElementById('vmStartupFps');
  const screenScaleControl = document.getElementById('vmScreenScale');
  const startupFrameCount = 256;
  const startupDurationMs = 8500;
  const startupSheetColumns = 16;
  const startupFrameWidth = 192;
  const startupFrameHeight = 224;
  let startupAtlas = null;
  let startupRotation = null;
  let startupAtlasFailed = false;
  const startupContext = startupArtwork.getContext('2d', { alpha: true });
  let startupDraw = null;
  let startupLastDraw = 0;
  let startupCanvasSize = '';
  try {
    startupFpsControl.value = localStorage.getItem('hexos-startup-fps') === '60' ? '60' : '30';
    screenScaleControl.value = localStorage.getItem('hexos-screen-scale') === 'native' ? 'native' : 'fit';
  } catch { }
  function saveStartupPreference(key, value) { try { localStorage.setItem(key, value); } catch { } }
  function resizeStartupCanvas() {
    const bounds = startupArtwork.getBoundingClientRect();
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(bounds.width * pixelRatio));
    const height = Math.max(1, Math.round(bounds.height * pixelRatio));
    const size = `${width}x${height}`;
    if (size === startupCanvasSize) return;
    startupCanvasSize = size;
    startupArtwork.width = width;
    startupArtwork.height = height;
    startupLastDraw = 0;
  }
  function scheduleStartupFrame() {
    if (startupDraw && !startupMotion && !document.hidden) startupMotion = requestAnimationFrame(startupDraw);
  }
  const startupResizeObserver = new ResizeObserver(() => {
    if (startup.hidden) return;
    resizeStartupCanvas();
    scheduleStartupFrame();
  });
  startupResizeObserver.observe(startupArtwork);
  function drawAssemblyFrame(value, interpolate) {
    if (!startupContext || !startupAtlas?.complete || !startupAtlas.naturalWidth) return;
    const bounded = Math.max(0, Math.min(startupFrameCount - 1, value));
    const first = Math.floor(bounded);
    const second = Math.min(startupFrameCount - 1, first + 1);
    const draw = (frame, opacity) => {
      const sourceX = (frame % startupSheetColumns) * startupFrameWidth;
      const sourceY = Math.floor(frame / startupSheetColumns) * startupFrameHeight;
      startupContext.globalAlpha = opacity;
      startupContext.drawImage(startupAtlas, sourceX, sourceY, startupFrameWidth, startupFrameHeight, 0, 0, startupArtwork.width, startupArtwork.height);
    };
    startupContext.clearRect(0, 0, startupArtwork.width, startupArtwork.height);
    if (interpolate && second !== first) {
      const fraction = bounded - first;
      draw(first, 1 - fraction);
      draw(second, fraction);
    } else draw(first, 1);
    startupContext.globalAlpha = 1;
  }
  function drawStartupRotation(elapsed) {
    const image = startupRotation;
    if (!image?.naturalWidth) return;
    const frame = 10 + elapsed / 145;
    const first = Math.floor(frame);
    const fraction = frame - first;
    const width = startupArtwork.width;
    const height = startupArtwork.height * 320 / 448;
    startupContext.clearRect(0, 0, width, height);
    function draw(index, alpha) {
      const tile = index % 48;
      startupContext.globalAlpha = alpha;
      startupContext.drawImage(image, (tile % 8) * 160, Math.floor(tile / 8) * 160, 160, 160, width / 12, 0, width * 5 / 6, height);
    }
    draw(first, 1);
    draw(first + 1, fraction);
    startupContext.globalAlpha = 1;
  }
  function applyScreenScale() {
    const fit = screenScaleControl.value !== 'native';
    screenSurface.classList.toggle('vm-screen-native', !fit);
    if (screenClient?.rfb) screenClient.rfb.scaleViewport = fit;
  }
  startupFpsControl.addEventListener('change', () => {
    const value = startupFpsControl.value === '60' ? '60' : '30';
    startupFpsControl.value = value;
    saveStartupPreference('hexos-startup-fps', value);
    startupLastDraw = 0;
  });
  screenScaleControl.addEventListener('change', () => {
    saveStartupPreference('hexos-screen-scale', screenScaleControl.value === 'native' ? 'native' : 'fit');
    applyScreenScale();
  });
  applyScreenScale();
  function revealGuest() {
    if (startup.hidden) return;
    clearTimeout(startupTimer);
    cancelAnimationFrame(startupMotion);
    startupMotion = 0;
    startupDraw = null;
    startupAtlas = null;
    startupRotation = null;
    startupArtwork.width = 1;
    startupArtwork.height = 1;
    startupCanvasSize = '';
    startup.hidden = true;
    diagnostics.hidden = true;
  }
  diagnostics.onclick = revealGuest;
  function showStartup() {
    cancelAnimationFrame(startupMotion);
    startupMotion = 0;
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    startupStarted = performance.now();
    startupLastDraw = 0;
    readySince = null;
    startup.hidden = false;
    startup.classList.remove('vm-startup-assembled');
    startupAtlasFailed = false;
    const rotation = new Image();
    rotation.src = '/hexos-rotation.webp';
    startupRotation = rotation;
    let assembledAt = null;
    let assemblyCanvasSize = '';
    const atlas = new Image();
    startupAtlas = atlas;
    atlas.onload = () => { if (startupAtlas === atlas) scheduleStartupFrame(); };
    atlas.onerror = () => {
      if (startupAtlas !== atlas) return;
      startupAtlasFailed = true;
      if (readySince !== null) revealGuest();
    };
    function draw(now) {
      startupMotion = 0;
      if (startupAtlasFailed || !atlas.naturalWidth) return;
      const fps = Number(startupFpsControl.value) === 60 ? 60 : 30;
      const frameInterval = 1000 / fps;
      if (!startupLastDraw || now - startupLastDraw >= frameInterval - 1) {
        const waiting = Math.min(startupFrameCount - 1, (now - startupStarted) * (startupFrameCount - 1) / startupDurationMs);
        const frame = reduceMotion ? startupFrameCount - 1 : readySince === null ? waiting : Math.min(startupFrameCount - 1, readySince.frame + (now - readySince.time) * .25);
        const finished = frame >= startupFrameCount - 1;
        if (!finished || assembledAt === null || assemblyCanvasSize !== startupCanvasSize) {
          drawAssemblyFrame(fps === 60 ? frame : Math.floor(frame), fps === 60);
          assemblyCanvasSize = startupCanvasSize;
        }
        // Carry fractional time across refreshes on 90/120/144 Hz displays.
        startupLastDraw = startupLastDraw && now - startupLastDraw < frameInterval * 2
          ? startupLastDraw + frameInterval : now;
        if (finished) {
          assembledAt ??= now;
          startup.classList.add('vm-startup-assembled');
          if (!reduceMotion) drawStartupRotation(now - assembledAt);
          if (readySince !== null && (reduceMotion || now - assembledAt >= 250)) { revealGuest(); return; }
        }
        if (reduceMotion) return;
      }
      scheduleStartupFrame();
    }
    startupDraw = draw;
    resizeStartupCanvas();
    atlas.src = '/hexos-assembly.webp?v=hexos-boot-256';
  }
  function waitForGuestGraphics(session) {
    const sample = document.createElement('canvas');
    sample.width = 48;
    sample.height = 30;
    const context = sample.getContext('2d', { willReadFrequently: true });
    const started = performance.now();
    function check() {
      if (screenClient !== session || startup.hidden) return;
      const frame = screenSurface.querySelector('canvas');
      try {
        if (frame?.width && frame.height && context) {
          context.drawImage(frame, 0, 0, sample.width, sample.height);
          const { data } = context.getImageData(0, 0, sample.width, sample.height);
          let sides = [0, 0];
          for (let y = 4; y < 26; y++) {
            for (const [side, offset] of [0, 43].entries()) {
              for (let x = offset; x < offset + 5; x++) {
                const i = (y * sample.width + x) * 4;
                if (Math.max(data[i], data[i + 1], data[i + 2]) > 13) sides[side]++;
              }
            }
          }
          // The lock screen fills both margins. The boot artwork stays centered.
          if (sides.every(count => count > 65)) {
            const now = performance.now();
            if (startupAtlasFailed || matchMedia('(prefers-reduced-motion: reduce)').matches) revealGuest();
            else {
              const frame = Math.min(startupFrameCount - 1, (now - startupStarted) * (startupFrameCount - 1) / startupDurationMs);
              readySince = { time: now, frame };
              scheduleStartupFrame();
            }
            return;
          }
        }
      } catch { }
      const slow = performance.now() - started > 20000;
      diagnostics.hidden = !slow;
      startupTimer = setTimeout(check, slow ? 500 : 140);
    }
    check();
  }
  function disconnectVmScreen() {
    const previous = screenClient;
    screenClient = null;
    clearTimeout(previous?.timeout);
    previous?.rfb?.disconnect();
    screenSurface.replaceChildren();
  }
  async function connectVmScreen(vmId, name, { retry = false } = {}) {
    if (failedScreenId === vmId && !retry) return;
    if (screenClient?.vmId === vmId && (screenClient.connecting || screenClient.connected)) return;
    disconnectVmScreen();
    failedScreenId = '';
    if (vmId !== 'hexos') revealGuest();
    const session = {vmId,connecting:true,connected:false,rfb:null};
    screenClient = session;
    screenPanel.hidden = false;
    screenTitle.textContent = name;
    screenStatus.textContent = `Connecting to ${name}…`;
    startupFpsControl.closest('label').hidden = vmId !== 'hexos';
    const fail = message => {
      if (screenClient !== session) return;
      failedScreenId = vmId;
      disconnectVmScreen();
      revealGuest();
      screenStatus.textContent = message;
    };
    session.timeout = setTimeout(() => fail('The VM screen did not connect. Reconnect or shut down the VM from this panel.'), 12_000);
    try {
      const {default:RFB} = await import('/vendor/novnc/core/rfb.js');
      if (screenClient !== session) return;
      const address = new URL(`/api/vms/${encodeURIComponent(vmId)}/screen`,location.href);
      address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      session.rfb = new RFB(screenSurface,address.toString(),{wsProtocols:['binary']});
      session.rfb.background = '#080b10';
      applyScreenScale();
      session.rfb.resizeSession = false;
      session.rfb.qualityLevel = 5;
      session.rfb.compressionLevel = 5;
      session.rfb.addEventListener('connect',() => {
        if (screenClient !== session) return;
        clearTimeout(session.timeout);
        session.connecting = false;
        session.connected = true;
        screenStatus.textContent = 'Connected · click the screen to use this virtual computer.';
        if (vmId === 'hexos' && !startup.hidden) waitForGuestGraphics(session);
      });
      session.rfb.addEventListener('disconnect',event => {
        fail(event.detail?.clean ? 'The VM screen disconnected. Select Reconnect to reopen it.' : 'Screen connection lost. Select Reconnect to try again.');
      });
      session.rfb.addEventListener('securityfailure',() => {
        fail('HexiGrid could not verify the virtual computer screen connection.');
      });
      session.rfb.focus();
    } catch (error) {
      fail(error.message || 'The VM screen could not be opened.');
    }
  }
  const screenReconnect = document.getElementById('vmScreenReconnect');
  screenReconnect.onclick = () => {
    disconnectVmScreen();
    return connectVmScreen(selectedScreenVmId, selectedScreenName, { retry: true });
  };
  const fullscreenButton = document.getElementById('vmScreenFullscreen');
  function closeExpandedScreen() {
    if (screenPanel.hasAttribute('popover')) {
      screenPanel.hidePopover?.();
      screenPanel.removeAttribute('popover');
    }
    screenPanel.classList.remove('vm-expanded');
  }
  function updateFullscreenButton() {
    const expanded = document.fullscreenElement === screenPanel || screenPanel.classList.contains('vm-expanded');
    fullscreenButton.textContent = expanded ? 'Exit full screen' : 'Full screen';
    fullscreenButton.setAttribute('aria-pressed', String(expanded));
  }
  fullscreenButton.onclick = async () => {
    if (document.fullscreenElement === screenPanel) await document.exitFullscreen();
    else if (screenPanel.classList.contains('vm-expanded')) closeExpandedScreen();
    else {
      try { await screenPanel.requestFullscreen(); }
      catch {
        screenPanel.classList.add('vm-expanded');
        screenPanel.setAttribute('popover', 'manual');
        screenPanel.showPopover?.();
      }
    }
    updateFullscreenButton();
  };
  document.addEventListener('fullscreenchange', updateFullscreenButton);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && screenPanel.classList.contains('vm-expanded')) {
      closeExpandedScreen();
      updateFullscreenButton();
      fullscreenButton.focus();
    }
  }, true);
  document.getElementById('vmImportControls').hidden = !picker && !imageFile;
  if (!picker && imageFile) imageFile.hidden = false;
  function showFeedback(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }
  const steamOsImport = document.getElementById('importSteamOs');
  const steamOsFile = document.getElementById('steamOsImageFile');
  if (!picker) steamOsFile.hidden = false;
  function currentVmPage() {
    if (document.hidden) return null;
    if (page.getClientRects().length) {
      if (!isStandaloneBrowser()) return page;
      // A standalone PWA has no VM server. Do not poll a nonexistent endpoint or offer dead import buttons.
      status.textContent = 'Computer required';
      document.getElementById('vmIntegrationHeading').textContent = 'Open HexOS on your computer';
      document.querySelector('#vmIntegrationHeading + p').textContent =
        'On your Windows computer, open HexiGrid → Work → HexOS. This browser workspace cannot run virtual machines.';
      for (const section of [page.querySelector('.vm-integration-details'), document.getElementById('hexosResourceSettings'),
        document.getElementById('vmLibraryPanel'), requirementForm.closest('section'), document.getElementById('vmGuestTools')]) {
        if (section) section.hidden = true;
      }
      return null;
    }
    if (steamOsPage.getClientRects().length) {
      if (!isStandaloneBrowser()) return steamOsPage;
      showSteamOsRequirements();
    }
    return null;
  }
  function actionFeedback(vmPage) {
    return vmPage === steamOsPage ? steamOsActionStatus : actionStatus;
  }
  async function importVmImage(os, button, fileInput, feedback) {
    button.disabled = true;
    try {
      const choice = picker ? await picker() : null;
      if (choice?.canceled) return;
      const file = picker ? null : fileInput.files?.[0];
      if (!picker && !file) { fileInput.click(); return; }
      if (os === 'steamos' && !/\.qcow2$/i.test(picker ? choice.imagePath : file.name)) {
        showFeedback(feedback, 'SteamOS needs a bootable standalone QCOW2 made for a virtual machine. Valve’s hardware recovery image cannot be imported here.');
        return;
      }
      showFeedback(feedback, 'Importing image into this workspace…');
      const imported = picker
        ? await api('/api/vms/import', { method:'POST', body:JSON.stringify({ imagePath:choice.imagePath, os }) })
        : await api('/api/vms/upload', { method:'POST', headers:{
          'content-type':'application/octet-stream',
          'x-hexigrid-vm-os':os,
          'x-hexigrid-vm-filename':encodeURIComponent(file.name)
        }, body:file });
      fileInput.value = '';
      showFeedback(feedback, `${imported.guest.name} was added to your virtual machines.`);
      await refresh();
      const importPage = os === 'steamos' ? steamOsPage : page;
      if (currentVmPage() === importPage && pendingRoute && imported.guest?.os === pendingRoute.os) {
        const target = pendingRoute;
        pendingRoute = null;
        const power = guestRows.get(imported.guest.id)?.power;
        if (power) {
          showFeedback(feedback, `Starting the ${vmOsName[target.os]} virtual machine for ${target.name}…`);
          await changePower(power, 'start', imported.guest.id, imported.guest.name);
        }
      }
    } catch (error) { showFeedback(feedback, error.message); }
    finally { button.disabled = false; }
  }
  importButton.onclick = () => importVmImage(document.getElementById('vmGuestOs').value, importButton, imageFile, importStatus);
  steamOsImport.onclick = () => importVmImage('steamos', steamOsImport, steamOsFile, steamOsActionStatus);
  const cancelRequirement = document.getElementById('cancelVmRequirementEdit');
  const requirementSave = requirementForm?.querySelector('button[type="submit"]');
  function resetRequirementForm() {
    requirementForm.reset();
    delete requirementForm.dataset.requirementId;
    cancelRequirement.hidden = true;
  }
  cancelRequirement?.addEventListener('click', () => {
    resetRequirementForm();
    requirementForm.elements.namedItem('name').focus();
  });
  requirementForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (requirementSave.disabled) return;
    const form = event.currentTarget;
    const id = form.dataset.requirementId;
    const nameInput = form.elements.namedItem('name');
    const osInput = form.elements.namedItem('os');
    const payload = { name:nameInput.value, os:osInput.value, ...(id ? { id } : {}) };
    requirementSave.disabled = true;
    cancelRequirement.disabled = true;
    try {
      const { requirement } = await api('/api/vms/requirements',{method:'POST',body:JSON.stringify(payload)});
      if (pendingRoute?.id === requirement.id) pendingRoute = null;
      if (nameInput.value === payload.name && osInput.value === payload.os) resetRequirementForm();
      showFeedback(routeStatus, `Saved the OS requirement for ${requirement.name}.`);
      await loadRequirements();
    } catch (error) { showFeedback(routeStatus, error.message); }
    finally { requirementSave.disabled = false; cancelRequirement.disabled = false; }
  });
  async function loadRequirements() {
    if (!requirementList) return;
    try {
      const result = await api('/api/vms/requirements');
      requirementList.replaceChildren(...(result.requirements || []).map(requirement => {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `${requirement.name} · ${vmOsName[requirement.os] || requirement.os}`;
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'secondary-button';
        open.textContent = 'Open matching VM';
        open.onclick = async () => {
          open.disabled = true;
          try {
            const route = await api('/api/vms/route',{method:'POST',body:JSON.stringify({requirementId:requirement.id})});
            if (route.status === 'setup-required') {
              pendingRoute = requirement;
              if (requirement.os === 'steamos') {
                showView('steamos');
                showFeedback(steamOsActionStatus, `${requirement.name} needs a SteamOS VM. Import a compatible image to continue.`);
                return;
              }
              showFeedback(routeStatus, requirement.os === 'android'
                ? `${requirement.name} needs Android. Android Studio manages its AVD images; HexiGrid imports compatible ISO or QCOW2 images. Add one to continue.`
                : `${requirement.name} needs a ${vmOsName[requirement.os] || requirement.os} VM. Use the setup links below or import a compatible image.`);
              document.getElementById('vmSetupSources').open = true;
              document.getElementById('vmGuestOs').value = requirement.os;
              return;
            }
            const guest = route.guest;
            if (!guest) throw new Error('No matching VM is available.');
            pendingRoute = null;
            if (guest.os === 'steamos') showView('steamos');
            await changePower(open,guest.running ? 'open' : 'start',guest.id,guest.name);
          } catch (error) { showFeedback(routeStatus, error.message); }
          finally { open.disabled = false; }
        };
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'ghost-button';
        edit.textContent = 'Edit';
        edit.setAttribute('aria-label', `Edit ${requirement.name} OS requirement`);
        edit.onclick = () => {
          if (requirementSave.disabled) return;
          const name = requirementForm.elements.namedItem('name');
          name.value = requirement.name;
          requirementForm.elements.namedItem('os').value = requirement.os;
          requirementForm.dataset.requirementId = requirement.id;
          cancelRequirement.hidden = false;
          name.focus();
        };
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'secondary-button';
        remove.textContent = 'Remove';
        remove.onclick = async () => {
          if (requirementSave.disabled) return;
          if (!confirm(`Remove the saved OS requirement for ${requirement.name}?`)) return;
          remove.disabled = true;
          try {
            await api(`/api/vms/requirements/${encodeURIComponent(requirement.id)}`,{method:'DELETE'});
            if (pendingRoute?.id === requirement.id) pendingRoute = null;
            if (requirementForm.dataset.requirementId === requirement.id) resetRequirementForm();
            showFeedback(routeStatus, `Removed the OS requirement for ${requirement.name}.`);
            await loadRequirements();
          } catch (error) { showFeedback(routeStatus, error.message); }
          finally { remove.disabled = false; }
        };
        row.append(label,open,edit,remove);
        return row;
      }));
    } catch { showFeedback(routeStatus, 'Could not load saved OS requirements.'); }
  }
  async function changePower(button, action, id = 'hexos', name = 'HexOS') {
    if (pendingPower.has(id)) return;
    const force = action === 'force-stop';
    const shuttingDown = action === 'stop' || force;
    const vmPage = currentVmPage();
    const feedback = actionFeedback(vmPage);
    pendingPower.add(id);
    button.dataset.busy = 'true';
    button.disabled = true;
    let submitted = false;
    async function confirmPower(title, message, accept, danger) {
      if (document.fullscreenElement === screenPanel) await document.exitFullscreen().catch(() => {});
      if (screenPanel.classList.contains('vm-expanded')) { closeExpandedScreen(); updateFullscreenButton(); }
      return userConfirm(title, message, accept, danger);
    }
    try {
      if (force && !(await confirmPower(`Force power off ${name}?`,
        'Unsaved work inside this virtual machine may be lost.', 'Force power off', true))) return;
      showFeedback(feedback, shuttingDown ? `Requesting shutdown for ${name}…` : `${action === 'start' ? 'Starting' : 'Opening'} ${name}…`);
      if (action === 'start' || action === 'open') {
        selectedScreenVmId = id;
        selectedScreenName = name;
        failedScreenId = '';
      }
      await api('/api/vms/' + encodeURIComponent(id) + '/' + action, { method: 'POST',
        ...(shuttingDown ? { body: JSON.stringify({ confirmForce: force }) } : {}) });
      submitted = true;
      pendingPower.delete(id);
      delete button.dataset.busy;
      button.disabled = shuttingDown;
      if (!shuttingDown && currentVmPage() === vmPage) {
        selectedScreenVmId = id;
        selectedScreenName = name;
      }
      if (action === 'start' && id === 'hexos') showStartup();
      if (shuttingDown) pendingShutdown = {id,name,feedback};
      showFeedback(feedback, shuttingDown ? `${name} is shutting down.` : '');
      await refresh();
      if ((action === 'start' || action === 'open') && currentVmPage() === vmPage && !screenPanel.hidden) {
        screenPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (error) {
      showFeedback(feedback, error.message);
      if (button === screenPower) screenStatus.textContent = error.message;
    }
    finally {
      pendingPower.delete(id);
      delete button.dataset.busy;
      if (!submitted) button.disabled = false;
    }
  }
  function updatePowerButton(button, vm, canStart = true) {
    button.textContent = vm.forceStopAvailable ? 'Force power off'
      : vm.shutdownRequested ? 'Shutting down…' : vm.running ? 'Shut down' : 'Start';
    button.disabled = button.dataset.busy === 'true' || pendingPower.has(vm.id || 'hexos')
      || (vm.shutdownRequested && !vm.forceStopAvailable)
      || (!vm.running && !canStart);
  }
  start.onclick = () => changePower(start, 'start');
  const openHexos = document.getElementById('openHexos');
  openHexos.onclick = () => changePower(openHexos, 'open');
  function formatResourceGiB(value) {
    const amount = Number(value) || 0;
    return `${Number.isInteger(amount) ? amount : amount.toFixed(1)} GiB`;
  }
  function createResourceControl(form, name, labelText, min, max, step, value, unit) {
    const control = document.createElement('div'); control.className = 'vm-resource-control';
    const fieldId = `${form.id}-${name}`;
    const label = document.createElement('label'); label.htmlFor = fieldId; label.append(document.createTextNode(labelText + ' '));
    const output = document.createElement('output'); output.dataset.resourceValue = name; label.append(output);
    const row = document.createElement('div'); row.className = 'vm-resource-input-row';
    const range = document.createElement('input'); range.type = 'range'; range.dataset.resourceRange = name; range.min = String(min); range.max = String(max); range.step = String(step); range.setAttribute('aria-label',labelText + ' slider');
    const number = document.createElement('input'); number.id = fieldId; number.name = name; number.type = 'number'; number.min = String(min); number.max = String(max); number.step = String(step); number.required = true; number.value = String(value); number.setAttribute('aria-label',labelText);
    row.append(range,number);
    const hint = document.createElement('small'); hint.dataset.resourceHint = name;
    control.append(label,row,hint); form.append(control);
    return {number,range,output,hint,unit};
  }
  function readResourceValues(form) {
    return {
      cpuCount:Number(form.elements.namedItem('cpuCount').value),
      memoryMiB:Math.round(Number(form.elements.namedItem('memoryGiB').value) * 1024),
      diskGiB:Number(form.elements.namedItem('diskGiB').value)
    };
  }
  function configureResourceEditor(form, host, options = {}) {
    const {resources, diskAllocatedBytes = 0, minDiskGiB = 4, storageKind = 'qcow2'} = options;
    const disabled = options.disabled || form.dataset.saving === 'true';
    if (resources && form.dataset.dirty !== 'true') {
      form.elements.namedItem('cpuCount').value = resources.cpuCount;
      form.elements.namedItem('memoryGiB').value = (resources.memoryMiB / 1024).toString();
      form.elements.namedItem('diskGiB').value = resources.diskGiB;
    }
    const caps = host.hostResources || {};
    const cpuInput = form.elements.namedItem('cpuCount');
    const memoryInput = form.elements.namedItem('memoryGiB');
    const diskInput = form.elements.namedItem('diskGiB');
    const cpuAvailable = Math.max(0,Number(caps.availableVcpus ?? caps.cpuCount ?? 1));
    const cpuLimit = Math.max(1,Number(caps.maxVcpusPerVm || caps.cpuCount || 1));
    const memoryAvailableMiB = Math.max(0,Number(caps.availableMemoryMiB || 0));
    const memoryLimitGiB = Math.max(0.5,Math.floor(memoryAvailableMiB / 512) * 0.5);
    const allocated = Math.max(0,Number(diskAllocatedBytes || 0));
    const diskGrowthGiB = Math.max(0,Number(caps.availableDiskGrowthGiB || 0));
    const diskCapacityLimit = Math.min(2048,Math.floor((allocated + diskGrowthGiB * 1024 ** 3) / 1024 ** 3));
    const diskLimitGiB = Math.max(minDiskGiB,diskCapacityLimit);
    const cpuRange = form.querySelector('[data-resource-range="cpuCount"]');
    const memoryRange = form.querySelector('[data-resource-range="memoryGiB"]');
    const diskRange = form.querySelector('[data-resource-range="diskGiB"]');
    for (const [input,range,min,max] of [[cpuInput,cpuRange,1,cpuLimit],[memoryInput,memoryRange,0.5,memoryLimitGiB],[diskInput,diskRange,minDiskGiB,diskLimitGiB]]) {
      input.min = range.min = String(min); input.max = range.max = String(Math.max(min,max));
      if (Number(input.value) >= min && Number(input.value) <= Number(range.max)) range.value = input.value;
      else range.value = Number(input.value) > Number(range.max) ? range.max : String(min);
    }
    const updateValueLabels = () => {
      form.querySelector('[data-resource-value="cpuCount"]').textContent = `${cpuInput.value} vCPU`;
      form.querySelector('[data-resource-value="memoryGiB"]').textContent = formatResourceGiB(memoryInput.value);
      form.querySelector('[data-resource-value="diskGiB"]').textContent = formatResourceGiB(diskInput.value);
    };
    updateValueLabels();
    const cpuHint = form.querySelector('[data-resource-hint="cpuCount"]');
    const activeVcpus = Math.max(0,Number(caps.allocatedVcpus || 0));
    const wouldOvercommitCpu = activeVcpus + (disabled ? 0 : Number(cpuInput.value)) > Number(caps.cpuCount || 1);
    cpuHint.dataset.state = wouldOvercommitCpu ? 'warning' : '';
    cpuHint.textContent = `${caps.cpuCount || 1} host logical processors · ${caps.recommendedVcpusPerVm || Math.max(1,Math.floor((caps.cpuCount || 1)/2))} recommended per VM · ${activeVcpus} vCPU active, ${cpuAvailable} available before overcommit` +
      (wouldOvercommitCpu ? ' · several busy guests may slow down' : ' · light workloads may share more than this total');
    const memoryHint = form.querySelector('[data-resource-hint="memoryGiB"]');
    const memoryTooHigh = Number(memoryInput.value) * 1024 > memoryAvailableMiB;
    memoryHint.dataset.state = memoryTooHigh || memoryAvailableMiB < 512 ? 'warning' : '';
    memoryHint.textContent = `${formatResourceGiB(Number(caps.memoryTotalMiB || 0) / 1024)} total · ${formatResourceGiB(Number(caps.memoryAvailableMiB || 0) / 1024)} free · ${formatResourceGiB(memoryAvailableMiB / 1024)} safely available now · keeps ${formatResourceGiB(Number(caps.hostReserveMiB || 0) / 1024)} for host` +
      (memoryTooHigh ? ' · lower this value or free host memory' : memoryAvailableMiB < 512 ? ' · free host memory before saving' : '');
    const diskHint = form.querySelector('[data-resource-hint="diskGiB"]');
    const diskTooHigh = Number(diskInput.value) > diskCapacityLimit;
    const diskReserveOk = Number(caps.diskAvailableBytes || 0) >= 1024 ** 3;
    diskHint.dataset.state = diskTooHigh || !diskReserveOk ? 'warning' : '';
    const diskStorageBehavior = storageKind === 'raw' ? 'HexOS raw disk; it can expand but cannot shrink.' : 'The QCOW2 disk expands as data is written.';
    diskHint.textContent = `${formatResourceGiB(diskGrowthGiB)} available for disk growth · ${formatResourceGiB(Number(caps.diskAvailableGiB || 0))} free on host · ${formatResourceGiB(diskAllocatedBytes / 1024 ** 3)} already used · ${diskStorageBehavior}` +
      (diskTooHigh ? ' Lower the maximum or free host storage.' : !diskReserveOk ? ' Keep at least 1 GiB free on the host drive.' : '');
    const capacityAvailable = memoryAvailableMiB >= 512 && diskCapacityLimit >= minDiskGiB && diskReserveOk;
    const canSave = !disabled && capacityAvailable && [cpuInput,memoryInput,diskInput].every(input => input.checkValidity());
    form.querySelector('button[type="submit"]').disabled = !canSave;
    for (const input of [cpuInput,memoryInput,diskInput,cpuRange,memoryRange,diskRange]) input.disabled = disabled;
  }
  function wireResourceEditor(form) {
    form.addEventListener('input',event => {
      const input = event.target;
      const name = input.dataset.resourceRange || input.name;
      if (!['cpuCount','memoryGiB','diskGiB'].includes(name)) return;
      const number = form.elements.namedItem(name);
      const range = form.querySelector(`[data-resource-range="${name}"]`);
      if (input.type === 'range') number.value = input.value;
      else if (Number.isFinite(Number(number.value))) range.value = String(Math.min(Number(range.max),Math.max(Number(range.min),Number(number.value))));
      form.dataset.dirty = 'true';
      const context = form._resourceContext;
      if (context) configureResourceEditor(form,context.host,context.options);
    });
  }
  function addResourceEditor(root, vmId, resources, host, note, minDiskGiB) {
    const details = document.createElement('details');
    details.className = 'vm-resource-settings vm-guest-resources';
    const summary = document.createElement('summary');
    summary.textContent = 'Configure resources';
    const form = document.createElement('form');
    form.className = 'vm-resource-form';
    form.id = `vmResource-${vmId}`;
    form.dataset.vmConfig = vmId;
    createResourceControl(form,'cpuCount','Virtual processors',1,Math.max(1,host.hostResources?.maxVcpusPerVm || 1),1,resources.cpuCount,'vCPU');
    createResourceControl(form,'memoryGiB','Memory (fixed)',0.5,Math.max(0.5,Number(host.hostResources?.availableMemoryMiB || 512)/1024),0.5,resources.memoryMiB/1024,'GiB');
    createResourceControl(form,'diskGiB','Virtual disk maximum',minDiskGiB,minDiskGiB,1,resources.diskGiB,'GiB');
    const save = document.createElement('button'); save.className = 'secondary-button'; save.type = 'submit'; save.textContent = 'Save resources';
    const message = document.createElement('p'); message.className = 'vm-resource-note'; message.textContent = note;
    const result = document.createElement('p'); result.className = 'vm-flow-note'; result.setAttribute('role','status'); result.hidden = true;
    form.append(save);
    details.append(summary,form,message,result);
    root.append(details);
    wireResourceEditor(form);
    return {form,summary,message};
  }
  async function saveVmResources(form) {
    const id = form.dataset.vmConfig;
    const result = form.nextElementSibling?.nextElementSibling;
    if (result) { result.hidden = false; result.textContent = 'Saving…'; }
    const payload = {
      resources: readResourceValues(form)
    };
    form.dataset.saving = 'true';
    configureResourceEditor(form,form._resourceContext.host,form._resourceContext.options);
    try {
      await api(`/api/vms/${encodeURIComponent(id)}/config`,{method:'POST',body:JSON.stringify(payload)});
      form.dataset.dirty = 'false';
      if (result) result.textContent = 'Saved. Changes apply after the next start.';
      await refresh();
    } catch(error) { if (result) { result.hidden = false; result.textContent = error.message; } }
    finally {
      delete form.dataset.saving;
      configureResourceEditor(form,form._resourceContext.host,form._resourceContext.options);
    }
  }
  function submitVmResources(event) {
    const form = event.target.closest('form[data-vm-config]');
    if (!form?._resourceContext) return;
    event.preventDefault();
    if (form.dataset.saving !== 'true') void saveVmResources(form);
  }
  page.addEventListener('submit', submitVmResources);
  steamOsPanel.addEventListener('submit', submitVmResources);
  const guestLibrary = document.getElementById('vmGuestLibrary');
  const steamOsGuestLibrary = document.getElementById('steamOsGuestLibrary');
  const guestRows = new Map();
  function updateGuestLibrary(guests, host) {
    const displayed = new Set(guests.map(guest => guest.id));
    for (const [id, entry] of guestRows) {
      if (displayed.has(id)) continue;
      entry.row.remove();
      guestRows.delete(id);
    }
    for (const guest of guests) {
      const resources = guest.resources;
      const minDiskGiB = guest.diskCurrentGiB || (guest.file === 'install.iso' ? 8 : resources.diskGiB);
      let entry = guestRows.get(guest.id);
      if (!entry) {
        const row = document.createElement('li');
        row.dataset.vmId = guest.id;
        const title = document.createElement('strong');
        const actions = document.createElement('div');
        actions.className = 'vm-action-row';
        const power = document.createElement('button');
        power.type = 'button';
        power.className = 'secondary-button';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'secondary-button';
        open.textContent = 'Open in HexiGrid';
        open.onclick = () => changePower(open,'open',guest.id,row.dataset.vmName);
        actions.append(power,open);
        row.append(title,actions);
        entry = {row,title,power,open,...addResourceEditor(row,guest.id,resources,host,'',minDiskGiB)};
        guestRows.set(guest.id,entry);
        (guest.os === 'steamos' ? steamOsGuestLibrary : guestLibrary).append(row);
      }
      entry.title.textContent = guest.unavailable ? `${guest.name} · Image or settings unavailable` : `${guest.name} · ${vmOsName[guest.os] || guest.os}`;
      entry.row.dataset.vmName = guest.name;
      entry.power.onclick = () => changePower(entry.power,guest.forceStopAvailable ? 'force-stop' : guest.running ? 'stop' : 'start',guest.id,guest.name);
      updatePowerButton(entry.power, guest, host.runtimeInstalled && !host.starting && !guest.unavailable);
      entry.open.hidden = !guest.screenAvailable;
      entry.form.parentElement.hidden = Boolean(guest.unavailable);
      entry.summary.textContent = `${resources.cpuCount} vCPU · ${formatResourceGiB(resources.memoryMiB / 1024)} memory · ${formatResourceGiB(resources.diskGiB)} disk`;
      entry.message.textContent = guest.diskCurrentGiB
        ? 'The disk can grow. Extend the partition inside the guest to use the extra space.'
        : 'Set the maximum disk size before starting. The disk grows as data is written.';
      const options = {resources,minDiskGiB,diskAllocatedBytes:guest.diskAllocatedBytes || 0,disabled:guest.running || host.starting};
      entry.form._resourceContext = {host,options};
      configureResourceEditor(entry.form,host,options);
    }
  }
  let statusRequest;
  async function refresh() {
    clearTimeout(timer);
    statusRequest?.abort();
    const vmPage = currentVmPage();
    if (!vmPage) return;
    const steamOs = vmPage === steamOsPage;
    const request = new AbortController();
    statusRequest = request;
    try {
      const response = await fetch('/api/vms/status', {cache:'no-store', signal:request.signal});
      if (!response.ok) throw new Error();
      const host = await response.json();
      if (request.signal.aborted || currentVmPage() !== vmPage) return;
      const guests = host.guests || [];
      const hexosForm = document.getElementById('hexosResourceForm');
      if (hexosForm && host.hexosResources) {
        if (!hexosForm._resourceWired) { wireResourceEditor(hexosForm); hexosForm._resourceWired = true; }
        const options = {resources:host.hexosResources,diskAllocatedBytes:host.hexosDiskAllocatedBytes || 0,
          minDiskGiB:Math.max(4,host.hexosDiskCurrentGiB || 0),disabled:Boolean(host.running || host.starting),storageKind:'raw'};
        hexosForm._resourceContext = {host,options};
        configureResourceEditor(hexosForm,host,options);
      }
      updateGuestLibrary(guests,host);
      const runningGuests = [
        ...(host.running ? [{id:'hexos',name:'HexOS',running:true,screenAvailable:host.screenAvailable,shutdownRequested:host.shutdownRequested,forceStopAvailable:host.forceStopAvailable}] : []),
        ...guests.filter(guest => guest.running)
      ];
      if (pendingShutdown && !runningGuests.some(guest => guest.id === pendingShutdown.id)) {
        showFeedback(pendingShutdown.feedback, `${pendingShutdown.name} has shut down.`);
        pendingShutdown = null;
      }
      const shutdownTimeout = pendingShutdown && runningGuests.find(guest => guest.id === pendingShutdown.id && guest.forceStopAvailable);
      if (shutdownTimeout) {
        const alternative = shutdownTimeout.os === 'steamos' ? ' If the guest responds, use its own Shut Down command.' : '';
        showFeedback(pendingShutdown.feedback, `${pendingShutdown.name} has not shut down.${alternative} Force power off is available.`);
        pendingShutdown = null;
      }
      const visibleGuests = runningGuests.filter(guest => (guest.os === 'steamos') === steamOs);
      if (!visibleGuests.some(guest => guest.id === selectedScreenVmId)) {
        const active = visibleGuests.find(guest => guest.id === 'hexos') || visibleGuests[0];
        selectedScreenVmId = active?.id || (steamOs ? '' : 'hexos');
        selectedScreenName = active?.name || (steamOs ? 'SteamOS' : 'HexOS');
      }
      const activeScreen = visibleGuests.find(guest => guest.id === selectedScreenVmId);
      start.hidden = !host.runtimeInstalled || !host.hexosInstalled || host.running || host.starting;
      stop.hidden = !host.running;
      stop.onclick = () => changePower(stop, host.forceStopAvailable ? 'force-stop' : 'stop');
      updatePowerButton(stop, host);
      openHexos.hidden = !host.screenAvailable;
      if (visibleGuests.length || host.starting || pendingShutdown) timer = setTimeout(refresh, 3000);
      const runtimeLabel = host.hostOs === 'win32'
        ? (host.runtimeInstalled ? 'QEMU installed' : 'QEMU unavailable')
        : 'Windows host required for local VMs';
      const label = [runtimeLabel,
        host.running ? 'HexOS running' : host.starting ? 'HexOS starting' : host.hexosInstalled ? 'HexOS image available' : 'HexOS image unavailable'].join(' · ');
      if (status.textContent !== label) status.textContent = label;
      document.getElementById('steamOsImportControls').hidden = !host.runtimeInstalled;
      steamOsHostStatus.textContent = !host.runtimeInstalled ? runtimeLabel : guests.some(guest => guest.os === 'steamos')
        ? 'SteamOS images are ready to manage here.' : 'No SteamOS VM has been imported.';
      screenPanel.hidden = !activeScreen;
      screenReconnect.disabled = !activeScreen?.screenAvailable;
      if (activeScreen) {
        updatePowerButton(screenPower, activeScreen);
        screenPower.onclick = () => changePower(screenPower, activeScreen.forceStopAvailable ? 'force-stop' : 'stop', activeScreen.id, activeScreen.name);
      }
      if (activeScreen?.screenAvailable) void connectVmScreen(activeScreen.id,activeScreen.name);
      else if (activeScreen) screenStatus.textContent = 'The VM screen is not available on this host.';
      else {
        failedScreenId = '';
        disconnectVmScreen();
        revealGuest();
        if (document.fullscreenElement === screenPanel) void document.exitFullscreen().catch(() => {});
        closeExpandedScreen();
        updateFullscreenButton();
      }
    } catch {
      if (request.signal.aborted) return;
      (steamOs ? steamOsHostStatus : status).textContent = 'Host status unavailable. Retrying…';
      timer = setTimeout(refresh,5000);
    } finally {
      if (statusRequest === request) statusRequest = null;
    }
  }
  let visible;
  function updateVisibility() {
    const next = currentVmPage();
    if (next === visible) return;
    visible = next;
    clearTimeout(timer);
    statusRequest?.abort();
    disconnectVmScreen();
    revealGuest();
    if (document.fullscreenElement === screenPanel) void document.exitFullscreen().catch(() => {});
    closeExpandedScreen();
    updateFullscreenButton();
    screenPanel.hidden = true;
    if (next === steamOsPage) steamOsScreenOutlet.append(screenPanel);
    else if (next === page) screenAfter.before(screenPanel);
    if (next) void refresh();
    if (next === page) void loadRequirements();
  }
  const vmVisibility = new MutationObserver(updateVisibility);
  for (const target of [page, steamOsPage]) vmVisibility.observe(target, {attributes:true,attributeFilter:['class','hidden']});
  document.addEventListener('visibilitychange',updateVisibility);
  window.addEventListener('hexigrid:refresh-hexos', () => {
    if (visible === page) { void refresh(); void loadRequirements(); }
  });
  window.addEventListener('hexigrid:refresh-steamos', () => { if (visible === steamOsPage) void refresh(); });
  updateVisibility();
})();
