const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Script } = require('node:vm');
const { AsyncLocalStorage } = require('node:async_hooks');
const { app, BrowserWindow, session } = require('electron');

const scratch = process.env.HEXIGRID_WORKSPACE_EDITOR_FIXTURE;
if (!scratch) throw new Error('A disposable workspace and profile are required.');
app.setPath('userData', path.join(scratch, 'profile'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

const source = name => readFileSync(path.join(__dirname, '../..', name), 'utf8').replace(/\r\n/g, '\n');
function between(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Missing fixture source section: ${start}`);
  return text.slice(first, last);
}

async function until(check, label) {
  const deadline = Date.now() + 5500;
  do {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 35));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}.`);
}

async function main() {
  await app.whenReady();
  const { evaluatePolicy } = await import('../../lib/policy.mjs');
  const { chatApprovalPolicy } = await import('../../public/chat-work-mode.mjs');
  const activeChatPolicy = new AsyncLocalStorage();
  const { readAgentLinkWorkspaceFile, writeAgentLinkWorkspaceFile } = await import('../../lib/agent-link-workspace.mjs');
  const workspace = path.join(scratch, 'workspace');
  const fixtureName = 'QA editor conflict by Codex.txt';
  const file = path.join(workspace, fixtureName);
  const original = 'Original text\n';
  await fs.mkdir(workspace);
  await fs.writeFile(file, original);

  const server = source('server.mjs');
  const routing = new Script(`${between(server, 'function safeWorkspacePath(', 'function splitCommand(')}
    ${between(server, 'function effectiveWorkMode(', 'function requestConnectorPolicy(')}
    ${between(server, 'function authenticatedMemoryOwner(', 'function assertCurrentMemoryOwner(')}
    ${between(server, 'function authStatus(', '\n}')}\n}
    ${between(server, 'function cleanString(', '\n}')}\n}
    (async () => {${between(server, '  if (method === "GET" && pathname === "/api/workspace/tree")', '  if (method === "POST" && pathname === "/api/workspace/command")')}})()`);
  const appSource = source('public/app.js');
  const renderer = source('public/view-renderers.js');
  const style = source('public/styles.css');
  const markup = between(source('public/index.html'), '<section id="view-workspace"', '<section id="view-games"').trim()
    .replace('class="view workspace-view"', 'class="view workspace-view active-view"');
  const modalStart = renderer.lastIndexOf('(() => {', renderer.indexOf('  function create() {\n    const modalRoot'));
  assert.ok(modalStart >= 0);
  const shell = `<!doctype html><link rel="stylesheet" href="/workspace.css"><main>${markup}</main><output id="fixtureNotice"></output>
    <script src="/workspace-ui.js"></script><script src="/fixture.js"></script>`;
  const fixtureJs = `const $ = selector => document.querySelector(selector);
    const state = { workspaceFolder: '/' };
    const isStandaloneBrowser = () => false;
    const notify = message => { $('#fixtureNotice').textContent = message; };
    ${between(appSource, 'const escapeHtml =', '\n')}
    ${between(appSource, 'class ApiError extends Error', 'async function refreshIncomingVoiceCall(')}
    ${between(appSource, 'async function userConfirm(', 'async function userInput(')}
    ${renderer.slice(modalStart, renderer.indexOf('  window.HexiGridModal = { create };', modalStart))}
    window.hexigridModal = create();
    })();
    document.addEventListener('click', event => {
      const target = event.target.closest('[data-action]');
      const action = target?.dataset.action;
      ${between(appSource, '  if (action === "open-workspace-folder")', '  if (action === "configure-google")')}
    });
    void loadWorkspace('/');`;

  const origin = 'http://127.0.0.1';
  const assets = new Map([
    ['/', [shell, 'text/html']], ['/workspace.css', [style, 'text/css']],
    ['/workspace-ui.js', [source('public/workspace-ui.js'), 'text/javascript']], ['/fixture.js', [fixtureJs, 'text/javascript']],
  ]);
  const writes = [], receipts = [];
  let reads = 0, releaseFirstSave;
  const firstSave = new Promise(resolve => { releaseFirstSave = resolve; });
  await session.defaultSession.protocol.handle('http', async request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 403 });
    const asset = assets.get(url.pathname);
    if (asset) return new Response(asset[0], { headers: { 'content-type': asset[1] } });
    if (!['/api/workspace/tree', '/api/workspace/file'].includes(url.pathname)) return new Response(null, { status: 404 });
    const method = request.method;
    const body = method === 'PUT' ? await request.json() : null;
    if (url.pathname.endsWith('/file')) {
      if (method === 'PUT') {
        writes.push(body);
        await firstSave;
      } else reads++;
    }
    return routing.runInNewContext({ method, url, pathname: url.pathname, req: request, res: null,
      fs, path, Buffer, WORKSPACE_DIR: workspace, state: { settings: { approvalPolicy: 'full', workMode: 'build' } },
      activeChatPolicy, chatApprovalPolicy, evaluatePolicy, readAgentLinkWorkspaceFile, writeAgentLinkWorkspaceFile,
      sessionForRequest: current => current === request ? { id: 'local-editor', authMethod: 'local' } : null,
      readBody: async () => body, addActivity() {}, addReceipt: receipt => receipts.push(receipt), saveState: async () => {},
      json: (_res, status, data) => Response.json(data, { status }),
    });
  });

  const windows = Array.from({ length: 2 }, () => new BrowserWindow({ show: false, width: 1240, height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } }));
  for (const window of windows) window.webContents.on('console-message', details => {
    if (details.level === 'error' && !details.message.includes('Failed to load resource')) console.error(details.message);
  });
  const [first, second] = windows.map(window => script => window.webContents.executeJavaScript(script));
  const click = selector => `document.querySelector(${JSON.stringify(selector)}).click()`;
  const save = '[data-action="save-workspace-file"]';
  const reload = '[data-action="reload-workspace-file"]';
  const contents = 'document.querySelector("#workspaceEditor").value';
  const filePath = 'document.querySelector("#workspacePathInput").value';
  const changePath = value => `${filePath} = ${JSON.stringify(value)}; document.querySelector('#workspacePathInput').dispatchEvent(new Event('input', { bubbles: true }))`;
  const open = click('#workspaceFiles [data-action="open-workspace-file"]');
  const edit = text => `${contents} = ${JSON.stringify(text)}; document.querySelector('#workspaceEditor').dispatchEvent(new Event('input', { bubbles: true }))`;
  const status = name => `document.querySelector('#workspaceDraftStatus').dataset.state === ${JSON.stringify(name)}`;
  const disabled = `document.querySelector('${save}').disabled`;
  try {
    await Promise.all(windows.map(window => window.loadURL(origin)));
    await Promise.all([first, second].map(async run => {
      await until(() => run('!!document.querySelector("#workspaceFiles .file-item")'), 'Workspace file list');
      await run(open);
      await until(() => run(status('saved')), 'opened file');
      assert.equal(await run(contents), original);
    }));
    const firstText = 'First window saved this.\n';
    const secondText = 'Second window draft.\n';
    await Promise.all([first(edit(firstText)), second(edit(secondText))]);
    await first(`${click(save)}; ${click(save)}`);
    await until(() => writes.length, 'first write');
    const saveInFlightDisabled = await first(disabled);
    if (!saveInFlightDisabled) await until(() => writes.length > 1, 'duplicate write while the first is pending');
    assert.equal(writes.length, 1, 'a second click must not submit a duplicate write');
    assert.equal(saveInFlightDisabled, true, 'Save must be unavailable while the same write is pending');
    assert.equal(await first(status('saving')), true);
    const laterText = 'More typing while the first save is pending.\n';
    await first(edit(laterText));
    releaseFirstSave();
    await until(() => first(status('dirty')), 'new edits kept after the first save');
    assert.equal(await first(contents), laterText);
    assert.equal(await first(disabled), false);
    assert.equal(await fs.readFile(file, 'utf8'), firstText);
    assert.equal(receipts.length, 1);

    await second(click(save));
    await until(() => second(status('conflict')), 'real stale digest conflict');
    assert.equal(writes.length, 2);
    assert.equal(writes[1].expectedSha256, writes[0].expectedSha256);
    assert.equal(await second(contents), secondText);
    assert.equal(await second(disabled), true);
    assert.match(await second("document.querySelector('#workspaceDraftStatus').textContent"), /draft is kept/i);
    assert.equal(await fs.readFile(file, 'utf8'), firstText);
    assert.equal(receipts.length, 1);

    await second(click(reload));
    assert.equal(await second("document.querySelector('#confirmModalTitle').textContent"), 'Discard unsaved edits?');
    await second(click('#confirmModalCancel'));
    assert.equal(reads, 2);
    assert.equal(await second(contents), secondText);
    assert.equal(await second(status('conflict')), true);
    await second(click(reload));
    await second(click('#confirmModalAccept'));
    await until(() => second(status('saved')), 'confirmed conflict reload');
    assert.equal(await second(contents), firstText);
    assert.equal(reads, 3);
    await second(edit('Second window reconciled the file.\n'));
    await second(click(save));
    await until(() => second(status('saved')), 'save after reloading the updated revision');
    assert.notEqual(writes[2].expectedSha256, writes[1].expectedSha256);
    assert.equal(await fs.readFile(file, 'utf8'), 'Second window reconciled the file.\n');
    assert.equal(receipts.length, 2);

    // The first window still has newer typing based on the previous revision.
    await first(click(save));
    await until(() => first(status('conflict')), 'conflict in the first window');
    assert.equal(await first(contents), laterText);
    const occupiedName = 'QA occupied name by Codex.txt';
    const occupied = path.join(workspace, occupiedName);
    await fs.writeFile(occupied, 'Keep this file too.');
    await first(changePath(occupiedName));
    assert.equal(await first(`document.querySelector('${save}').textContent`), 'Save a copy');
    await first(click(save));
    await until(() => first(`${status('conflict')} && ${disabled}`), 'refused copy over another file');
    assert.equal(writes[4].createOnly, true);
    assert.equal(await fs.readFile(occupied, 'utf8'), 'Keep this file too.');
    assert.equal(await first(contents), laterText);
    assert.equal(receipts.length, 2);
    await first(changePath('/' + fixtureName));
    assert.equal(await first(disabled), true);
    const copyName = 'QA draft copy by Codex.txt';
    const copy = path.join(workspace, copyName);
    await first(changePath(copyName));
    await first(click(save));
    await until(() => first(status('saved')), 'saved copy using a relative name');
    assert.equal(await first(filePath), '/' + copyName);
    assert.equal(await first(contents), laterText);
    assert.equal(writes[5].createOnly, true);
    assert.equal(writes[5].expectedSha256, undefined);
    assert.equal(await fs.readFile(copy, 'utf8'), laterText);
    await first(edit('Continue editing the copy.'));
    await first(click(save));
    await until(() => first(status('saved')), 'subsequent save on the copy');
    assert.match(writes[6].expectedSha256, /^[a-f0-9]{64}$/);
    assert.equal(await fs.readFile(copy, 'utf8'), 'Continue editing the copy.');
    assert.equal(await fs.readFile(file, 'utf8'), 'Second window reconciled the file.\n');
    assert.equal(reads, 3, 'saving a copy must never reload the editor');
    assert.equal(receipts.length, 4);
    console.log('Two Chromium windows recovered conflicts through both explicit reload and saving a separate, editable copy.');
  } finally {
    releaseFirstSave();
    console.log('Chromium fixture PIDs:', app.getAppMetrics().map(process => process.pid).join(', '));
    windows.forEach(window => window.destroy());
  }
}

const timeout = setTimeout(() => { console.error('Workspace editor fixture timed out.'); app.exit(2); }, 24000);
main().then(() => { clearTimeout(timeout); app.exit(0); }, error => { console.error(error); app.exit(1); });
