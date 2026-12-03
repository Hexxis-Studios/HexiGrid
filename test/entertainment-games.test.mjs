import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import gamesModule from '../desktop/entertainment-games.cjs';

test('desktop games launch only an owner-selected emulator, core and game', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'hexigrid-games-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = [path.join(directory, 'emulator.exe'), path.join(directory, process.platform === 'win32' ? 'core.dll' : process.platform === 'darwin' ? 'core.dylib' : 'core.so'), path.join(directory, 'game.gba')];
  for (const filename of paths) await writeFile(filename, '', { mode: 0o700 });
  let allowed = false;
  let selections = 0;
  const launches = [];
  const child = new EventEmitter();
  child.kill = () => { child.emit('exit', null, 'SIGTERM'); return true; };
  const games = gamesModule.createGameLibrary({
    dataDirectory: directory,
    chooseFile: async () => paths[selections++],
    authorize: () => { if (!allowed) throw Error('Owner required'); },
    spawnProcess: (program, args, options) => {
      launches.push({ program, args, options });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  });
  await assert.rejects(games({}, 'save-engine', { system: 'gba', type: 'retroarch' }), /Owner required/);
  assert.equal(selections, 0);
  allowed = true;
  const imported = await games({}, 'import', { entries: [{ id: 'guest-game', title: 'QA game', target: 'gba', fileName: 'game.gba', file: paths[2] }] });
  assert.equal(imported.games[0].attached, false);
  assert.equal((await games({}, 'import', { entries: [{ id: 'guest-game', title: 'QA game 2', target: 'gba' }] })).added, 0);
  const id = imported.games[0].id;
  await assert.rejects(games({}, 'play', { id, file: paths[2] }), /Attach the original/);
  await games({}, 'save-engine', { system: 'gba', type: 'retroarch', executable: 'ignored' });
  await games({}, 'save-core', { system: 'gba', core: 'ignored' });
  await games({}, 'attach', { id });
  await games({}, 'play', { id, executable: 'ignored', args: ['ignored'] });
  assert.deepEqual(launches[0].args, ['-L', await realpath(paths[1]), await realpath(paths[2])]);
  assert.equal(launches[0].program, await realpath(paths[0]));
  assert.equal(launches[0].options.shell, false);
  await assert.rejects(games({}, 'play', { id }), /Close the running game/);
  await games({}, 'stop', { id });
  assert.equal((await games({}, 'list')).active, null);
  assert.equal(launches.length, 1);
});
