import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

function signature(stat) {
  return [stat.dev, stat.ino, stat.isDirectory() ? 'dir' : stat.size,
    stat.isDirectory() ? '' : stat.mtimeNs, stat.mode].join(':');
}

// Only the two freshly generated inputs of this invocation. Never sweep releases.
export function inventory(dir) {
  const files = new Map();
  function visit(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()) ||
        /\.(qcow2?|vhdx?|vmdk|raw|img|sqlite3?|db)$/i.test(file)) {
      throw new Error(`Unexpected staging entry: ${file}`);
    }
    files.set(file, signature(stat));
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name));
    }
  }
  if (fs.realpathSync.native(dir) !== dir) throw new Error(`Redirected staging path: ${dir}`);
  visit(dir);
  return files;
}

export function trackWindowsStaging(root, version, stamp) {
  if (!/^\d+\.\d+\.\d+[-.\w]*$/.test(version) || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(stamp)) {
    throw new Error('Invalid Windows staging identifier');
  }
  const releases = path.resolve(root, 'releases');
  const output = path.join(releases, `windows-${version}-${stamp}`);
  const engine = path.join(releases, `desktop-engine-win32-${stamp}`);
  const report = path.join(output, 'build-report.json');
  if (fs.existsSync(report)) throw new Error('Cannot claim an existing Windows build');
  const inputs = [engine, path.join(output, 'build')];
  const snapshots = inputs.map(inventory);
  if (fs.readdirSync(path.join(engine, 'data'), { withFileTypes: true }).some(entry => entry.name !== '.gitkeep' || !entry.isFile())) {
    throw new Error('Workspace data found in the staged engine');
  }
  return async function retireStaging() {
    const result = JSON.parse(fs.readFileSync(report, 'utf8'));
    const setup = result.artifacts?.find(item => item.file.endsWith('.exe'));
    if (result.platform !== 'win32' || result.version !== version || !result.sourceDigest ||
        result.sourceDigest !== result.packagedSourceDigest || !setup || !(setup.bytes > 0) ||
        path.dirname(path.resolve(root, setup.file)) !== path.join(output, 'artifacts')) {
      throw new Error('Unverified Windows build');
    }
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(path.resolve(root, setup.file))) hash.update(chunk);
    if (hash.digest('hex') !== setup.sha256) throw new Error('Windows installer checksum mismatch');
    const errors = [];
    for (const [index, dir] of inputs.entries()) {
      try {
        const before = snapshots[index];
        const after = inventory(dir);
        if (after.size !== before.size || [...before].some(([file, signature]) => after.get(file) !== signature)) {
          throw new Error('Contents changed during packaging');
        }
        // A later addition must survive, even if it arrives during cleanup.
        for (const file of [...before.keys()].reverse()) {
          const stat = fs.lstatSync(file, { bigint: true });
          if (signature(stat) !== before.get(file) || fs.realpathSync.native(file) !== file) {
            throw new Error(`Changed staging entry: ${file}`);
          }
          if (stat.isDirectory()) fs.rmdirSync(file);
          else fs.unlinkSync(file);
        }
        console.log(`Removed verified build staging: ${dir}`);
      } catch (error) {
        errors.push(new Error(`Staging cleanup incomplete for ${dir}: ${error.message}`));
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Windows package saved. Review remaining staging.');
  };
}
