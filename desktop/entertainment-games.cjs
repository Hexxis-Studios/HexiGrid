const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const systems = {
  gba: ['Game Boy Advance', ['gba', 'zip', '7z']],
  nds: ['Nintendo DS', ['nds', 'zip', '7z']],
  gamecube: ['GameCube', ['iso', 'gcm', 'rvz', 'gcz', 'ciso', 'dol']],
  switch: ['Nintendo Switch', ['xci', 'nsp', 'nro', 'nsz', 'xcz']],
  ps4: ['PS4', ['bin', 'elf', 'self', 'pkg']],
  xbox360: ['Xbox 360', ['xex', 'iso', 'xcp']],
};
const validId = /^[a-zA-Z0-9._-]{1,130}$/;
const maxEntries = 2000;

function cleanTitle(value) { return typeof value === 'string' ? value.trim().slice(0, 180) : ''; }
function describeFile(filename) { return path.basename(filename, path.extname(filename)); }
function executableEnvironment() {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|HOME|HOMEDRIVE|HOMEPATH|TEMP|TMP|TMPDIR|USER|LANG|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|PULSE_SERVER|DBUS_SESSION_BUS_ADDRESS)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)));
}

function createGameLibrary({ dataDirectory, chooseFile, authorize, spawnProcess = spawn }) {
  const storage = path.join(dataDirectory, 'entertainment-games.json');
  let pending = Promise.resolve();
  let active = null;
  let playMessage = '';

  async function loadLibrary() {
    const source = await fs.readFile(storage, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (!source) return { version: 1, games: [], engines: {} };
    const saved = JSON.parse(source);
    if (saved?.version !== 1 || !Array.isArray(saved.games) || !saved.engines || Array.isArray(saved.engines)) {
      throw new Error('The saved game library could not be read. Your library file is still on this device.');
    }
    return saved;
  }

  async function saveLibrary(library) {
    await fs.mkdir(dataDirectory, { recursive: true });
    const temporary = `${storage}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(library), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, storage);
    } finally {
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  function snapshot(library) {
    return {
      games: library.games.map(({ id, title, system, file, fileName }) => ({
        id, title, system, fileName: file ? path.basename(file) : fileName, attached: Boolean(file),
      })),
      engines: Object.fromEntries(Object.entries(systems).map(([system, [label]]) => {
        const engine = library.engines[system];
        return [system, { label, executable: engine?.executable ? path.basename(engine.executable) : '',
          type: engine?.type || '', core: engine?.core ? path.basename(engine.core) : '' }];
      })),
      active: active ? { gameId: active.gameId } : null,
      message: playMessage,
    };
  }

  async function selectedFile(event, { title, extensions, executable = false }) {
    const filename = await chooseFile(event, {
      title, properties: ['openFile'],
      ...(extensions ? { filters: [{ name: 'Supported files', extensions }] } : {}),
    });
    if (!filename) return null;
    const selected = await fs.realpath(filename);
    if (extensions && !extensions.includes(path.extname(selected).slice(1).toLowerCase())) throw new Error('Choose a supported file type.');
    const stat = await fs.stat(selected);
    if (!stat.isFile()) throw new Error('Choose a file.');
    if (executable && process.platform !== 'win32' && !(stat.mode & 0o111)) throw new Error('This file is not executable.');
    return selected;
  }

  async function requireFile(filename, message) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error(message);
    const file = await fs.stat(filename).catch(() => null);
    if (!file?.isFile()) throw new Error(message);
  }

  async function launch(event, game, engine) {
    if (active) throw new Error('Close the running game before starting another.');
    await requireFile(game.file, 'Attach the original game file before playing.');
    await requireFile(engine?.executable, 'Choose the installed emulator for this system first.');
    const args = [game.file];
    if (engine.type === 'retroarch') {
      await requireFile(engine.core, 'Choose an installed RetroArch core for this system.');
      args.unshift('-L', engine.core);
    }
    await authorize(event);
    await new Promise((resolve, reject) => {
      const child = spawnProcess(engine.executable, args, {
        cwd: path.dirname(engine.executable), env: executableEnvironment(), stdio: 'ignore',
        shell: false,
      });
      const session = { child, gameId: game.id };
      active = session;
      child.once('spawn', () => { playMessage = ''; resolve(); });
      child.once('error', () => {
        if (active === session) active = null;
        reject(new Error('The emulator could not start. Select its installed executable and try again.'));
      });
      child.once('exit', (code, signal) => {
        if (active === session) active = null;
        playMessage = signal ? 'The emulator stopped.'
          : code ? 'The emulator closed with an error. Check the game and emulator in its own window.' : 'Game closed.';
      });
    });
  }

  async function run(event, action, input = {}) {
    await authorize(event);
    const library = await loadLibrary();
    const system = Object.hasOwn(systems, input?.system) ? input.system : '';
    const game = library.games.find(item => item.id === input?.id);
    if (action === 'list') return snapshot(library);
    if (action === 'play' && game) {
      await launch(event, game, library.engines[game.system]);
      return snapshot(library);
    }
    if (action === 'stop' && game && active?.gameId === game.id) {
      if (!active.child.kill()) throw new Error('Close the emulator from its own window.');
      return snapshot(library);
    }
    if (action === 'save-engine' && system) {
      const type = input.type === 'retroarch' ? 'retroarch' : 'standalone';
      const executable = await selectedFile(event, {
        title: `Choose the ${type === 'retroarch' ? 'RetroArch' : systems[system][0] + ' emulator'} executable`,
        extensions: process.platform === 'win32' ? ['exe'] : null,
        executable: true,
      });
      if (!executable) return { ...snapshot(library), canceled: true };
      const current = library.engines[system];
      library.engines[system] = { executable, type,
        core: type === 'retroarch' && executable === current?.executable && current.type === type ? current.core : '' };
    } else if (action === 'save-core' && library.engines[system]?.type === 'retroarch') {
      const extensions = process.platform === 'win32' ? ['dll'] : process.platform === 'darwin' ? ['dylib'] : ['so'];
      const core = await selectedFile(event, { title: `Choose a RetroArch core for ${systems[system][0]}`, extensions });
      if (!core) return { ...snapshot(library), canceled: true };
      library.engines[system].core = core;
    } else if (action === 'add' && system) {
      if (library.games.length >= maxEntries) throw new Error('The game library is full.');
      const file = await selectedFile(event, { title: `Choose your ${systems[system][0]} game`, extensions: systems[system][1] });
      if (!file) return { ...snapshot(library), canceled: true };
      if (library.games.some(item => item.system === system && item.file === file)) throw new Error('This game file is already in your library.');
      library.games.push({ id: randomUUID(), title: cleanTitle(input.title) || describeFile(file), system, file });
    } else if (action === 'attach' && game && Object.hasOwn(systems, game.system)) {
      if (active?.gameId === game.id) throw new Error('Close the game before changing its file.');
      const file = await selectedFile(event, { title: `Locate ${game.title}`, extensions: systems[game.system][1] });
      if (!file) return { ...snapshot(library), canceled: true };
      if (library.games.some(item => item.id !== game.id && item.system === game.system && item.file === file)) throw new Error('This game file is already in your library.');
      game.file = file;
    } else if (action === 'remove' && game) {
      if (active?.gameId === game.id) throw new Error('Close the game first.');
      library.games = library.games.filter(item => item.id !== game.id);
    } else if (action === 'import' && Array.isArray(input.entries) && input.entries.length <= maxEntries) {
      const existing = new Set(library.games.map(item => item.id));
      let added = 0;
      for (const item of input.entries) {
        if (!item || typeof item.id !== 'string' || !validId.test(item.id) || !Object.hasOwn(systems, item.target)) continue;
        const id = `hexos-${item.id}`;
        const fileName = cleanTitle(item.fileName).split(/[\\/]/).pop();
        const title = cleanTitle(item.title) || fileName;
        if (!title || existing.has(id) || library.games.length >= maxEntries) continue;
        library.games.push({ id, title, system: item.target, fileName, file: null });
        existing.add(id);
        added++;
      }
      await authorize(event);
      if (added) await saveLibrary(library);
      return { ...snapshot(library), added };
    } else throw new Error('Choose a game or an emulator in the library.');
    await authorize(event);
    await saveLibrary(library);
    return snapshot(library);
  }

  return (event, action, input) => {
    if (action === 'list') return run(event, action, input);
    const operation = pending.then(() => run(event, action, input));
    pending = operation.catch(() => {});
    return operation;
  };
}

module.exports = { createGameLibrary };
