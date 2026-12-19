import { execFileSync } from 'node:child_process';
import { resolveNpmCli } from '../../scripts/prepare-local-release.mjs';

export async function npmPackFiles(cwd) {
  const output = execFileSync(process.execPath,
    [await resolveNpmCli(), 'pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const [packed] = JSON.parse(output);
  return packed.files.map(file => file.path);
}
