import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentLinkSkillBundle } from '../../lib/agent-link-skill-bundle.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, '../..');
const assets = path.join(directory, 'assets');
const files = [
  'agent-link-connect.html', 'agent-link-connect.js', 'agent-link-connect.css',
  'agent-link-media.css', 'agent-link-browser-client.js', 'agent-link-relay-client.js',
  'agent-link-actions.js', 'brand-icosahedron.svg'
];

await fs.mkdir(assets, { recursive: true });
for (const file of files) await fs.copyFile(path.join(root, 'public', file), path.join(assets, file));
const bundle = await agentLinkSkillBundle(path.join(root, 'integrations', 'hexigrid-link'), root);
await fs.writeFile(path.join(assets, 'agent-link-skill.json'), JSON.stringify(bundle));
