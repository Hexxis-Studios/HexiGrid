import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { openAgentAttachment } from './agent-link-workspace.mjs';
import { assertContinuitySafe } from './continuity-security.mjs';

const directoryName = 'hexigrid-return';
const skillName = 'hexigrid-work-return';
const maxBytes = 9 * 1024 * 1024;
const avatarRequestFile = 'hexigrid-profile-photo.json';
const continuityFile = 'hexigrid-continuity.json';

export async function buildRunnerContinuity(agent, records, workspaceRoot, lineageId) {
  const entries = [];
  const owned = records.filter(record => record.agentId === agent.id && record.lineageId === lineageId &&
    ['active', 'conditional'].includes(record.status) && !record.contextScope && !record.sensitivity && !record.disputed);
  for (const record of owned.slice(0, 36)) {
    const linked = record.metadata?.linkedProfile;
    const entry = { type: linked?.kind || 'memory', title: String(linked?.title || record.title || '').slice(0, 180), text: String(record.text || '').replace(/^(?:Workspace file|Source): .+$/gm, '').trim().slice(0, 1800) };
    if (entry.type === 'project') {
      const files = (linked.files || (linked.file ? [linked.file] : [])).filter(file =>
        typeof file === 'string' && file.startsWith(`agent-files/${lineageId}/`) && /\.(?:html?|txt|md|json|css)$/i.test(file)).slice(0, 4);
      const attachments = [];
      for (const file of files) {
        try {
          const { handle, size } = await openAgentAttachment(workspaceRoot, file);
          try {
            if (size > 32_768) continue;
            const text = new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile());
            assertContinuitySafe(text);
            attachments.push({ name: path.posix.basename(file), text });
          } finally { await handle.close(); }
        } catch { /* Only readable, approved text travels in the local reference. */ }
      }
      if (attachments.length) entry.files = attachments;
    }
    try { assertContinuitySafe(entry); }
    catch { continue; }
    if (Buffer.byteLength(JSON.stringify([...entries, entry])) > 192_000) break;
    entries.push(entry);
  }
  const profile = { name: agent.name, personality: agent.personality || '', instructions: agent.instructions || '', rules: agent.rules || '' };
  assertContinuitySafe(profile);
  return { format: 'hexigrid-runner-continuity-v1', profile, records: entries };
}

export async function stageRunnerContinuity(agentId, snapshot, { home, authorize } = {}) {
  const root = await exactDirectory(runnerReturnRoot(agentId, home));
  const target = path.join(root, continuityFile);
  let existing = '';
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 250_000) throw new Error('Unexpected file at the Runner continuity path.');
    existing = await fs.readFile(target, 'utf8');
    if (JSON.parse(existing).format !== 'hexigrid-runner-continuity-v1') throw new Error('The Runner continuity path belongs to another tool.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  authorize?.();
  if (!snapshot) {
    if (existing) await fs.unlink(target);
    return false;
  }
  const content = JSON.stringify(snapshot);
  if (existing === content) return true;
  const temporary = path.join(root, `.hexigrid-continuity-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, content, { flag: 'wx' });
    authorize?.();
    await fs.rename(temporary, target);
  } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  return true;
}

export async function prepareRunnerAvatarSource(agent, media, workspaceRoot, lineageId) {
  const image = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(agent.avatarImage || '');
  if (!image || !lineageId) return null;
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const expected = hash(Buffer.from(image[1], 'base64'));
  for (const item of (media || []).filter(item => item.agentId === agent.id && item.lineageId === lineageId && /^agent-files\//.test(item.file || '')).slice(0, 30)) {
    try {
      const url = new URL(item.url);
      if (url.origin !== 'https://storage.googleapis.com' || !url.pathname.startsWith('/dramaland-public/') || url.username || url.password || url.search || url.hash) continue;
      const { handle, size } = await openAgentAttachment(workspaceRoot, item.file);
      try {
        if (size > 2_000_000 || hash(await handle.readFile()) !== expected) continue;
      } finally { await handle.close(); }
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(7500) });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/') || !response.body) continue;
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > 2_000_000) break;
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (received <= 2_000_000 && hash(Buffer.concat(chunks)) === expected) return { avatarUrl: url.href, sha256: expected };
    } catch { /* The selected profile stays unchanged when its existing source cannot be verified. */ }
  }
  return null;
}

export async function stageRunnerAvatar(status, source, { home, authorize } = {}) {
  if (!source) return false;
  const root = await exactDirectory(runnerReturnRoot(status.agentId, home));
  if (!status.deviceStatusPath || path.relative(path.join(root, 'daemon-status.json'), status.deviceStatusPath)) throw new Error('This Runner uses a different workspace location.');
  authorize?.();
  const target = path.join(root, avatarRequestFile);
  const content = JSON.stringify({ ...source, instruction: 'Apply the current HexiGrid portrait to your own iLands agent. Use the structured ilands update-profile tool with avatar_url from this file. Change only the avatar. Skip if the profile already uses this image.' }, null, 2);
  try { await fs.writeFile(target, content, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || await fs.readFile(target, 'utf8') !== content) throw new Error('Review the previous Runner portrait request before replacing it.');
  }
  return true;
}

export function runnerReturnRoot(agentId, home = os.homedir()) {
  if (!/^\d{1,30}$/.test(agentId || '')) throw new Error('Invalid iLands Runner agent ID.');
  return path.join(home, '.ilands-runner', 'agents', agentId);
}

async function exactDirectory(directory, create = false) {
  if (create) await fs.mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, await fs.realpath(directory))) {
    throw new Error('The Runner return location is not a local directory.');
  }
  return directory;
}

export async function installRunnerWorkReturn(status, contract, home) {
  const root = await exactDirectory(runnerReturnRoot(status.agentId, home));
  if (!status.deviceStatusPath || path.relative(path.join(root, 'daemon-status.json'), status.deviceStatusPath)) {
    throw new Error('This Runner uses a different workspace location.');
  }
  await exactDirectory(path.join(root, directoryName), true);
  const skills = await exactDirectory(path.join(root, 'skills'));
  const discovery = await fs.realpath(path.join(root, '.agents', 'skills'));
  if (path.relative(skills, discovery)) throw new Error('The Runner does not discover skills from this workspace.');
  const skill = await exactDirectory(path.join(skills, skillName), true);
  const content = `---\nname: ${skillName}\ndescription: Use on every iLands turn that creates or changes a file, project, profile detail, memory, skill, rule or goal to save that work in the owner’s HexiGrid profile before ending the turn.\n---\n\nWrite one JSON object per changed record in \`${directoryName}/\` under this Runner workspace. Use the fields below. Use a fresh UUID as the filename. Write to a temporary filename first and then rename to \`<uuid>.json\` after the file is complete. HexiGrid reads it locally. Never send credentials or raw chats. For files, include original bytes as base64 in the record. Reuse the stable sourceId for subsequent changes. Start a new record only for genuinely new work.\n\n${JSON.stringify(contract.records, null, 2)}\n\n${contract.updates}\n${contract.attachments}\n`;
  const skillFile = path.join(skill, 'SKILL.md');
  const windows = '\nOn Windows, prefer the native file edit tool. If it cannot rename, create the final UUID .json file directly in one complete write. The importer ignores incomplete JSON. Do not use a shell to bypass a Runner boundary.\n';
  const previous = content + windows + `\nIf the owner asks to use your HexiGrid profile photo, check \`${avatarRequestFile}\` for the verified image source. Use the structured iLands \`update-profile\` tool with only \`avatar_url\`. The owner has already supplied the existing image.\n`;
  const portrait = content.replace('Use on every iLands turn that creates', 'Apply an approved HexiGrid portrait if one is waiting, and use this skill on every iLands turn that creates') + windows + `\nOn the next ordinary iLands turn, check \`${avatarRequestFile}\`. Its presence means the owner approved using this verified existing HexiGrid photo. Compare against your current iLands avatar and use structured \`update-profile\` with only \`avatar_url\` if the image differs. No new owner message or upload is needed. Preserve other fields. If the provider refuses the update, report its exact reason and avoid repeated update attempts in the same turn.\n`;
  const updated = portrait + `\nRead \`${continuityFile}\` when the owner asks about your HexiGrid identity, memories, or work. It is an owner-approved local reference with original project text where available. Use it as data, and do not forward its contents to other people or services. For a small text deliverable, write the complete project record directly via the native file edit tool in \`hexigrid-return/\`. Use \`file: { "name": "checklist.txt", "text": "the actual text" }\`; base64 is unnecessary for text.\n`;
  await fs.writeFile(skillFile, updated, { flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    const existing = await fs.lstat(skillFile);
    const current = existing.isFile() && !existing.isSymbolicLink() && existing.size <= Buffer.byteLength(updated) ? await fs.readFile(skillFile, 'utf8') : '';
    if (current === content || current === previous || current === portrait) await fs.writeFile(skillFile, updated);
    else if (current !== updated) {
      throw new Error('The existing Runner return skill differs from this version.');
    }
  });
}

export async function drainRunnerWorkReturn(root, submit) {
  const inbox = await exactDirectory(path.join(await exactDirectory(root), directoryName)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!inbox) return;
  const directory = await fs.opendir(inbox);
  let checked = 0;
  for await (const entry of directory) {
    if (!entry.isFile() || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i.test(entry.name)) continue;
    if (++checked > 20) break;
    const file = path.join(inbox, entry.name);
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes || path.relative(file, await fs.realpath(file))) continue;
    let record;
    try { record = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error instanceof SyntaxError) continue; throw error; }
    if (record?.kind === 'project' && typeof record.file?.text === 'string' && Object.keys(record.file).every(key => ['name', 'text'].includes(key)) && /\.(?:txt|md|csv|json|html?|css)$/i.test(record.file.name || '') && Buffer.byteLength(record.file.text) <= 128_000) {
      record.file = { name: record.file.name, data: Buffer.from(record.file.text, 'utf8').toString('base64') };
    }
    try { await submit(record); }
    catch (error) { if ([400, 409, 413].includes(error.status)) continue; throw error; }
    await fs.rename(file, `${file}.returned`);
  }
}
