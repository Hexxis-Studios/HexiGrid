import test from 'node:test';
import { npmPackFiles } from './helpers/npm-pack-files.mjs';
import { checkPrivateReferences } from '../scripts/private-source-review.mjs';

test('distribution excludes personal setup references', async () => {
  const root = new URL('../', import.meta.url);
  await checkPrivateReferences(import.meta.dirname + '/..', await npmPackFiles(root));
});
