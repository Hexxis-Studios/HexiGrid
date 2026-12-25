(() => {
  const byId = id => document.getElementById(id);
  const page = byId('view-games');
  if (!page) return;
  const local = !window.hexigridDesktop?.games && window.HexiGridStandalone?.isActive?.();
  const phone = local && (window.Capacitor?.Plugins?.HexiWorkspaceFile ||
    (window.Capacitor?.isPluginAvailable?.('HexiWorkspaceFile') && window.Capacitor.registerPlugin('HexiWorkspaceFile')));
  const games = window.hexigridDesktop?.games || (local ? deviceLibrary : null);
  const addForm = byId('gamesAddForm');
  const systemPicker = byId('gamesAddSystem');
  const rows = byId('gamesLibraryRows');
  const engines = byId('gamesEngineRows');
  const note = byId('gamesDeviceNote');
  const status = byId('gamesStatus');
  const retry = byId('gamesRetry');
  const systems = { gba: 'Game Boy Advance', nds: 'Nintendo DS', gamecube: 'GameCube', switch: 'Nintendo Switch', ps4: 'PS4', xbox360: 'Xbox 360' };
  let busy = false;
  let timer;
  let refreshVersion = 0;
  let readingVersion = 0;
  let readFailed = false;
  let renderedEngines;
  let renderedLibrary;
  let lastMessage;
  let gameActive = false;

  const formats = { gba:'gba,zip,7z', nds:'nds,zip,7z', gamecube:'iso,gcm,rvz,gcz,ciso,dol',
    switch:'xci,nsp,nro,nsz,xcz', ps4:'bin,elf,self,pkg', xbox360:'xex,iso,xcp' };
  async function deviceLibrary(action, input = {}) {
    const workspace = window.HexiGridStandalone;
    const snapshot = list => ({ games:list.map(({fileId,...entry}) => ({ ...entry, attached:Boolean(fileId && phone) })), engines:{} });
    if (action === 'list') return snapshot(await workspace.gameLibrary());
    let picked, released;
    const forget = fileId => phone.forgetGame({ fileId });
    let result;
    try {
      result = await workspace.gameLibrary(async (list, check) => {
        const game = list.find(item => item.id === input.id);
        if (action === 'import') {
          const ids = new Set(list.map(item => item.id));
          let added = 0;
          for (const item of input.entries) {
            const id = 'hexos-' + item.id;
            const title = String(item.title || item.fileName || '').trim().slice(0, 180);
            if (!title || ids.has(id) || !Object.hasOwn(systems, item.target)) continue;
            list.push({ id, title, system:item.target });
            ids.add(id);
            added++;
          }
          return { added, changed:added > 0 };
        }
        if (action !== 'add' && !game) throw new Error('This game was removed. Choose a game from the current list.');
        if (action === 'remove') {
          list.splice(list.indexOf(game), 1);
          released = game.fileId;
          return { changed:true };
        }
        if (action === 'play' && game.fileId && phone) {
          check();
          await phone.openGame({ fileId:game.fileId });
          return {};
        }
        if (!['add','attach'].includes(action)) throw new Error('Choose a file on this device first.');
        const system = game?.system || input.system;
        if (!Object.hasOwn(systems, system)) throw new Error('Choose a game system.');
        if (phone) {
          picked = await phone.chooseGame({ formats:formats[system], remember:!workspace.isTemporarySession() });
          if (!picked.selected) return { canceled:true };
          check();
          if (list.some(item => item !== game && item.fileId === picked.fileId)) throw new Error('This file is already in your library.');
        }
        const title = game?.title || input.title?.trim().slice(0,180) || picked?.fileName?.replace(/\.[^.]+$/, '');
        if (!title) throw new Error('Enter a title for this game.');
        const entry = game || { id:crypto.randomUUID(), title, system };
        if (picked) {
          if (entry.fileId !== picked.fileId) released = entry.fileId;
          Object.assign(entry, { fileId:picked.fileId, fileName:picked.fileName });
        }
        if (!game) list.push(entry);
        return { changed:true };
      });
    } catch (error) {
      if (picked?.fileId && !picked.known) await forget(picked.fileId);
      throw error;
    }
    if (released && phone && !result.games.some(item => item.fileId === released)) await forget(released);
    return { ...snapshot(result.games), canceled:result.canceled, added:result.added };
  }

  function append(parent, tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value || '';
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function action(parent, label, name, value, disabled = false) {
    const button = append(parent, 'button', label, 'secondary-button');
    button.type = 'button';
    button.dataset.gameAction = name;
    if (value) button.dataset.gameValue = value;
    button.disabled = disabled;
    return button;
  }

  function render(snapshot) {
    gameActive = Boolean(snapshot.active);
    const engineKey = JSON.stringify(snapshot.engines);
    if (!local && engineKey !== renderedEngines) {
      renderedEngines = engineKey;
      engines.replaceChildren();
      for (const [system, label] of Object.entries(systems)) {
        const engine = snapshot.engines[system] || {};
        const target = append(engines, 'article', '', 'game-engine-row');
        target.id = `game-engine-${system}`;
        target.tabIndex = -1;
        const detail = append(target, 'div');
        append(detail, 'strong', label);
        append(detail, 'small', engine.executable ? [engine.executable, engine.core].filter(Boolean).join(' · ') : 'No emulator selected');
        const controls = append(target, 'div', '', 'game-row-actions');
        const type = append(controls, 'select');
        type.setAttribute('aria-label', `${label} emulator type`);
        for (const [value, name] of [['standalone', 'Standalone emulator'], ['retroarch', 'RetroArch']]) {
          const option = append(type, 'option', name);
          option.value = value;
          option.selected = value === engine.type;
        }
        action(controls, engine.executable ? 'Change emulator' : 'Choose emulator', 'save-engine', system);
        if (engine.type === 'retroarch') action(controls, engine.core ? 'Change core' : 'Choose core', 'save-core', system);
      }
    }
    const libraryKey = JSON.stringify([snapshot.games, snapshot.active, engineKey]);
    if (libraryKey !== renderedLibrary) {
      renderedLibrary = libraryKey;
      rows.replaceChildren();
      for (const game of snapshot.games) {
        const row = append(rows, 'article', '', 'game-library-row');
        const detail = append(row, 'div');
        append(detail, 'strong', game.title);
        const engine = snapshot.engines[game.system] || {};
        const playing = snapshot.active?.gameId === game.id;
        const needsSetup = !local && (!engine.executable || (engine.type === 'retroarch' && !engine.core));
        const standing = local ? game.fileName || (phone ? 'Attach your game file' : 'Saved in this browser')
          : playing ? 'Playing' : !game.attached ? 'Original file needed'
          : !engine.executable ? 'Emulator needed' : needsSetup ? 'RetroArch core needed' : game.fileName;
        append(detail, 'small', `${systems[game.system]} · ${standing}`);
        const actions = append(row, 'div', '', 'game-row-actions');
        if (playing) action(actions, 'Stop game', 'stop', game.id);
        else {
          if (game.attached && needsSetup) action(actions, 'Set up emulator', 'show-engine', game.system);
          else if (game.attached) action(actions, 'Play', 'play', game.id, Boolean(snapshot.active));
          if (!local || phone) action(actions, game.attached ? 'Change file' : 'Attach file', 'attach', game.id);
          action(actions, 'Remove', 'remove', game.id);
        }
        for (const button of actions.querySelectorAll('button')) button.setAttribute('aria-label', `${button.textContent} · ${game.title}`);
      }
      if (!snapshot.games.length) append(rows, 'p', local && !phone ? 'Choose a system and enter a title, or import your game list.' : 'No games yet. Choose a system above and add your first game file.', 'media-library-empty');
    }
    if (snapshot.message && snapshot.message !== lastMessage) status.textContent = snapshot.message;
    lastMessage = snapshot.message;
    clearTimeout(timer);
    if (snapshot.active && location.hash === '#games' && !document.hidden) timer = setTimeout(refresh, 2000);
  }

  async function refresh() {
    if (!games || busy || location.hash !== '#games' || (readingVersion && readingVersion === refreshVersion)) return;
    const version = ++refreshVersion;
    readingVersion = version;
    retry.disabled = true;
    try {
      const snapshot = await games('list');
      if (version !== refreshVersion || location.hash !== '#games') return;
      if (snapshot.error) throw new Error(snapshot.error);
      if (readFailed || renderedLibrary === undefined) status.textContent = snapshot.message || '';
      readFailed = false;
      retry.hidden = true;
      render(snapshot);
    } catch (error) {
      if (version !== refreshVersion || location.hash !== '#games') return;
      status.textContent = error.message;
      readFailed = true;
      retry.hidden = false;
      if (gameActive && !document.hidden) { clearTimeout(timer); timer = setTimeout(refresh, 2000); }
    } finally {
      if (readingVersion === version) {
        readingVersion = 0;
        retry.disabled = false;
      }
    }
  }

  async function run(name, input, message) {
    if (busy) return;
    busy = true;
    refreshVersion++;
    clearTimeout(timer);
    const button = addForm.querySelector('button');
    button.disabled = true;
    try {
      const snapshot = await games(name, input);
      if (snapshot.error) throw new Error(snapshot.error);
      readFailed = false;
      retry.hidden = true;
      render(snapshot);
      if (snapshot.canceled) return;
      status.textContent = typeof message === 'function' ? message(snapshot) : message || '';
      return true;
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; button.disabled = false; void refresh(); }
  }

  note.textContent = games ? 'Game files stay where you keep them on this device.'
    : 'Use Entertainment → Games in the HexiGrid desktop app to add files, choose emulators, and play.';
  for (const [value, text] of Object.entries(systems)) {
    const option = append(systemPicker, 'option', text);
    option.value = value;
    if (!games) append(byId('gamesSupportedSystems'), 'li', text);
  }
  if (!games) return;
  byId('gamesSupportedSystems').hidden = true;
  byId('gamesSetupHeading').textContent = 'Set up emulators';
  byId('gamesSetupInstructions').hidden = false;
  if (local) {
    note.textContent = phone ? 'Choose a game you own. Play opens the Android app chooser so you can select your emulator.'
      : 'Keep your game list here. A web browser cannot launch installed emulators with local game files.';
    byId('gamesSetupHeading').textContent = phone ? 'Play on Android' : 'Playing your games';
    byId('gamesSetupInstructions').textContent = phone
      ? 'Install an emulator that can open your game file from Android. If it only supports opening games from inside the emulator, select your file there.'
      : 'To launch files, use the HexiGrid Android or desktop app with a compatible emulator.';
    const copy = byId('gamesImport').querySelector('p');
    if (copy) copy.textContent = 'Import titles from a HexOS library export. Files stay on their original device.';
    if (!phone) {
      const title = byId('gamesAddTitle');
      title.required = true;
      title.closest('label').firstChild.textContent = 'Title';
      addForm.querySelector('button').textContent = 'Add game';
    }
    window.addEventListener('hexigrid:keys-lock', () => {
      refreshVersion++;
      renderedLibrary = undefined;
      rows.replaceChildren();
      addForm.reset();
      status.textContent = '';
      if (phone) void phone.clearSessionGames().catch(() => {});
    });
  }
  status.textContent = 'Loading game library…';
  retry.addEventListener('click', refresh);
  addForm.hidden = byId('gamesImport').hidden = false;
  addForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (await run('add', { system: systemPicker.value, title: byId('gamesAddTitle').value }, 'Game added to your library.')) byId('gamesAddTitle').value = '';
  });
  page.addEventListener('click', async event => {
    const button = event.target.closest('[data-game-action]');
    if (!button || busy) return;
    const { gameAction, gameValue } = button.dataset;
    if (gameAction === 'show-engine') {
      const row = byId(`game-engine-${gameValue}`);
      row?.focus();
      return;
    }
    if (gameAction === 'save-engine') {
      const type = button.parentElement.querySelector('select').value;
      return run(gameAction, { system: gameValue, type }, 'Emulator saved.');
    }
    if (gameAction === 'save-core') return run(gameAction, { system: gameValue }, 'RetroArch core saved.');
    if (gameAction === 'stop') {
      const confirmed = await modalRequest({ title: 'Stop this game?', message: 'Save from the emulator first. Stopping can discard unsaved progress.', accept: 'Stop game', danger: true });
      if (!confirmed) return;
    }
    if (gameAction === 'remove') {
      const confirmed = await modalRequest({ title: 'Remove this game from the library?', message: 'The original game files stay on this device.', accept: 'Remove game' });
      if (!confirmed) return;
    }
    const message = { play: 'Game started.', stop: 'Stopping the emulator…', attach: 'Game file attached.', remove: 'Game removed from your library.' }[gameAction];
    return run(gameAction, { id: gameValue }, phone && gameAction === 'play' ? 'Choose your emulator in Android.' : message);
  });
  const importFile = byId('gamesImportFile');
  byId('gamesImportChoose').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    try {
      const { games: entries } = await window.HexiGridEntertainmentTransfer.readHexOSLibrary(file);
      await run('import', { entries }, result => `${result.added} new ${result.added === 1 ? 'game' : 'games'} copied.${local && !phone ? '' : ' Attach the original files to play.'}`);
    } catch (error) { status.textContent = error.message; }
  });
  window.addEventListener('hexigrid:view-change', () => { clearTimeout(timer); void refresh(); });
  window.addEventListener('hexigrid:refresh-entertainment', () => { void refresh(); });
  document.addEventListener('visibilitychange', () => { clearTimeout(timer); if (!document.hidden) void refresh(); });
  if (location.hash === '#games') void refresh();
})();
