import { buildAgentWorkspaceContext } from '../lib/agent-link-workspace.mjs';

const [query, ...files] = process.argv.slice(2);
if (!query || !files.length) {
  console.error('Usage: node scripts/project-context.mjs "search terms" path/to/file ...');
  process.exitCode = 2;
} else {
  const result = await buildAgentWorkspaceContext(process.cwd(), files, query, { maxBytes: 4096 });
  if (result.text) console.log(result.text);
  console.error(`${result.citations.length} excerpts, ${Buffer.byteLength(result.text)} UTF-8 bytes${result.truncated ? ' (limited)' : ''}`);
}
