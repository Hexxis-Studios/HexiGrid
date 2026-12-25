import { DestinationError } from './destination-http.mjs';
import { scanContinuitySecrets } from './continuity-security.mjs';

export function repositoryName(input) {
  const value = String(input || '').trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/, '');
  if (!/^[\w-]+\/[\w.-]+$/.test(value) || /^\.{1,2}$/.test(value.split('/')[1])) {
    throw new DestinationError('Paste a GitHub repository URL or enter owner/repository.');
  }
  return value;
}

const unsafePath = /^(?:\.git(?:hub\/workflows|modules)?|\.env(?:\..*)?|\.ssh|\.aws|\.codex|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.docker|\.gnupg|\.android|agent-files|credentials?(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|pfx|p12|jks|keystore|kdbx))$/i;
function checkForSecrets(value) {
  if (scanContinuitySecrets(value).length || /[\w-]{20,32}\.[\w-]{6,8}\.[\w-]{24,}/.test(value)) {
    throw new DestinationError('This change looks like it contains a credential. Remove it before publishing.');
  }
}

export function publishFiles(files, message) {
  if (!Array.isArray(files) || !files.length) throw new DestinationError('Choose the files you want to publish.');
  const paths = new Set();
  let bytes = 0;
  const changes = files.map(file => {
    const path = typeof file?.path === 'string' ? file.path.trim().replace(/^\//, '') : '';
    if (!path || path.length > 512 || /[\\:\x00-\x1F\x7F]/.test(path) || path.split('/').some(part =>
      !part || part === '.' || part === '..' || /[. ]$/.test(part) || unsafePath.test(part)) ||
      /^\.github\/workflows\//i.test(path)) {
      throw new DestinationError('Choose a project file with a safe relative path. Credentials and workflow files stay on this device.');
    }
    const key = path.normalize('NFC').toLowerCase();
    if (paths.has(key)) throw new DestinationError('Choose a different name for each file.');
    paths.add(key);
    if (typeof file.content !== 'string' || file.content.includes('\0')) throw new DestinationError('Select text or source files.');
    bytes += new TextEncoder().encode(file.content).length;
    if (bytes > 1024 * 1024) throw new DestinationError('Publish up to 1 MiB of text per commit.');
    checkForSecrets(path);
    checkForSecrets(file.content);
    return { path, content:file.content };
  });
  if (typeof message !== 'string' || !message.trim() || message.length > 256 || /[\r\n]/.test(message)) {
    throw new DestinationError('Enter a short description for this commit.');
  }
  checkForSecrets(message);
  return changes;
}

export async function githubAccount(api, input) {
  const name = repositoryName(input);
  const { data:account } = await api('/user');
  const { data:repo } = await api('/repos/' + name);
  if (!account.login || !account.id || !repo.id || !repo.default_branch || repo.full_name?.toLowerCase() !== name.toLowerCase()) {
    throw new DestinationError('Check the owner and repository name and reconnect.');
  }
  if (repo.archived || repo.disabled || repo.permissions?.push === false) {
    throw new DestinationError('This repository is read-only. Choose one you can publish to.', 403);
  }
  return { login:account.login, userId:String(account.id), repoId:String(repo.id), name:repo.full_name,
    branch:repo.default_branch, private:repo.private === true };
}

const segment = value => value.split('/').map(encodeURIComponent).join('/');
const oid = value => {
  if (!/^[a-f0-9]{40,64}$/.test(value)) throw new DestinationError('GitHub returned an incomplete Git record.', 502);
  return value;
};

export async function githubHead(api, saved) {
  const current = await githubAccount(api, saved.name);
  if (['repoId','userId','branch','private'].some(field => current[field] !== saved[field])) {
    throw new DestinationError('The repository, account, visibility or default branch changed. Reconnect to review the new destination.', 409);
  }
  const root = '/repos/' + current.name;
  const { status, data } = await api(root + '/git/ref/heads/' + segment(current.branch), { accept:[409,404] });
  if (status !== 200) {
    // Only GitHub's explicit empty-repository response permits the first file.
    const check = await api(root + '/commits?per_page=1', { accept:[409] });
    if (check.status === 409 && /empty/i.test(check.data?.message)) return '';
    throw new DestinationError('The default branch was not found. Check repository access and reconnect.', 409);
  }
  return oid(data.object?.sha);
}

export async function publishGithub(api, saved, { files, message, head }) {
  const changes = publishFiles(files, message);
  const current = await githubHead(api, saved);
  if (current !== head) throw new DestinationError('Someone updated the repository. Review the latest version before publishing.', 409);
  const root = '/repos/' + saved.name;
  const ref = '/heads/' + segment(saved.branch);
  let sha;
  if (!current) {
    if (changes.length !== 1) throw new DestinationError('This repository is empty. Publish one file to start the branch, then select the remaining files.');
    const file = changes[0];
    let raw = '';
    for (const byte of new TextEncoder().encode(file.content)) raw += String.fromCharCode(byte);
    const result = await api(root + '/contents/' + segment(file.path), { method:'PUT', body:{ message, content:btoa(raw) } });
    sha = oid(result.data.commit?.sha);
  } else {
    const base = (await api(root + '/git/commits/' + current)).data;
    const baseTree = oid(base.tree?.sha);
    // Reuse existing file modes and never replace a directory, link or submodule with text.
    const trees = new Map();
    async function lookup(tree, path) {
      for (const [index, part] of path.split('/').entries()) {
        if (!trees.has(tree)) trees.set(tree, (await api(root + '/git/trees/' + tree)).data);
        const entries = trees.get(tree);
        if (entries.truncated) throw new DestinationError('This folder is too large to check safely.');
        const entry = entries.tree.find(item => item.path === part);
        if (!entry) return '100644';
        if (index === path.split('/').length - 1 && ['100644','100755'].includes(entry.mode)) return entry.mode;
        if (entry.type !== 'tree' || index === path.split('/').length - 1) throw new DestinationError('Choose a regular file path, outside links and submodules.');
        tree = oid(entry.sha);
      }
    }
    const tree = [];
    for (const change of changes) tree.push({ ...change, type:'blob', mode:await lookup(baseTree, change.path) });
    const created = await api(root + '/git/trees', { method:'POST', body:{ base_tree:baseTree, tree } });
    const nextTree = oid(created.data.sha);
    if (nextTree === baseTree) return { unchanged:true, sha:current, url:'https://github.com/' + saved.name + '/commit/' + current };
    const commit = await api(root + '/git/commits', { method:'POST', body:{ message, tree:nextTree, parents:[current] } });
    sha = oid(commit.data.sha);
    await api(root + '/git/refs' + ref, { method:'PATCH', body:{ sha, force:false } });
  }
  const url = 'https://github.com/' + saved.name + '/commit/' + sha;
  const verified = await api(root + '/git/ref' + ref);
  if (verified.data.object?.sha !== sha) throw new DestinationError('GitHub accepted the commit but the branch changed. Check the repository before publishing again.', 409);
  return { sha, url };
}
