// Development-only acceptance runner. This file is not included in the desktop shell.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { startDesktop } = require('../desktop/main.cjs');

(async () => {
  const signInOnly = process.argv.includes('--sign-in-only');
  const only = process.argv.find(arg => arg.startsWith('--view='))?.slice(7);
  const navigation = process.argv.includes('--navigation') || only;
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-desktop-visual-'));
  console.log(JSON.stringify({ output, pid: process.pid }));
  const profile = path.join(output, 'profile');
  await fs.mkdir(profile);
  const quitDuringStart = process.argv.includes('--quit-during-start');
  let quitRequested = false;
  if (quitDuringStart) {
    app.once('browser-window-created', (_, win) => {
      win.webContents.once('did-start-navigation', () => {
        quitRequested = true;
        app.quit();
        app.quit();
      });
    });
  }
  const desktop = await startDesktop({ userData: profile, port: 0, reuse: false,
    node: process.env.HEXIGRID_DESKTOP_TEST_NODE });
  if (quitDuringStart) {
    assert.ok(quitRequested);
    assert.equal(desktop, null, 'Quit during navigation must cancel startup without a launch error');
    return;
  }
  const { window, engine } = desktop;
  if (navigation) {
    const runtime = JSON.parse(await fs.readFile(path.join(profile, 'workspace', '.runtime.json'), 'utf8'));
    console.log(JSON.stringify({ engine: runtime.pid, origin: engine.origin }));
    const errors = [];
    window.webContents.on('console-message', details => {
      if (details.level === 'error' && /Uncaught|ReferenceError|TypeError/.test(details.message)) errors.push(details.message.slice(0, 180));
    });
    const result = await window.webContents.executeJavaScript(`(async () => {
      const byId = id => document.getElementById(id);
      const wait = async condition => {
        if (condition()) return;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { watcher.disconnect(); reject(new Error('Waiting for ' + condition)); }, 18000);
          const watcher = new MutationObserver(() => {
            if (condition()) { watcher.disconnect(); clearTimeout(timer); resolve(); }
          });
          watcher.observe(document.body, {childList: true, attributes: true, subtree: true});
        });
      };
      byId('bootLoader')?.click();
      await wait(() => byId('authPassword')?.getClientRects().length > 0);
      byId('authPassword').value = byId('authPasswordConfirm').value = 'public-disposable-QA-fixture-only';
      byId('authForm').requestSubmit();
      await wait(() => byId('hexigridModal')?.getClientRects().length || byId('onboarding')?.getClientRects().length);
      if (byId('hexigridModal')?.getClientRects().length) {
        const saved = byId('hexigridModal').querySelector('.modal-actions .primary-button');
        if (saved.textContent !== 'I saved it') throw new Error('Unexpected confirmation in QA profile');
        const rect = saved.getBoundingClientRect();
        if (!saved.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) throw Error('Recovery confirmation is covered');
        saved.click();
      }
      await wait(() => byId('authGate').classList.contains('hidden'));
      if (!state.data) throw Error('Workspace became interactive before startup completed');
      await wait(() => byId('onboarding')?.getClientRects().length);
      document.querySelector('[data-action="skip-onboarding"]').click();
      await wait(() => byId('onboarding').classList.contains('hidden') && document.querySelector('.view.active-view'));
      const {navigationGroups} = await import('/workspace-navigation.mjs');
      const failed = [], opened = [];
      for (const {view} of navigationGroups.flatMap(group => group.views)) {
        if (${JSON.stringify(only)} && view !== ${JSON.stringify(only)}) continue;
        const control = document.querySelector('[data-view="' + view + '"]');
        if (!control || control.disabled || control.closest('[inert]')) {failed.push(view + ' missing or blocked entry');continue;}
        control.click();
        await new Promise(resolve => setTimeout(resolve, 80));
        const page = byId('view-' + view);
        if (!page?.classList.contains('active-view') || !page.getClientRects().length || !page.innerText.trim())
          failed.push([view, page?.className, page?.getClientRects().length, page?.innerText.length,
            page?.firstElementChild?.className, page?.firstElementChild?.childElementCount, typeof renderSync]);
        else opened.push(view);
      }
      return {opened, failed};
    })()`);
    console.log(JSON.stringify({ ...result, errors }));
    assert.ok(result.opened.length || result.failed.length, 'No views checked');
    assert.deepEqual(result.failed, []);
    assert.deepEqual(errors, []);
    app.quit();
    return;
  }
  if (signInOnly) {
    const runtime = JSON.parse(await fs.readFile(path.join(profile, 'workspace', '.runtime.json'), 'utf8'));
    console.log(JSON.stringify({ engine: runtime.pid, origin: engine.origin }));
    const waitForGate = target => target.webContents.executeJavaScript(`(async () => {
      document.querySelector('#bootLoader')?.click();
      const gate = document.querySelector('#authGate');
      if (!gate) throw new Error('No sign-in gate');
      if (gate.classList.contains('hidden')) await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Sign-in did not open')); }, 12000);
        const observer = new MutationObserver(() => {
          if (!gate.classList.contains('hidden')) { clearTimeout(timer); observer.disconnect(); resolve(); }
        });
        observer.observe(gate, { attributes: true });
      });
      return document.querySelector('#authKeepLocalChoice').getClientRects().length > 0;
    })()`);
    assert.equal(await waitForGate(window), true);
    const choice = await window.webContents.executeJavaScript(`(async () => {
      const button = document.querySelector('#authGoogle');
      button.click();
      const feedback = document.querySelector('#authFeedback').textContent;
      const personal = document.querySelector('#authKeepLocal');
      personal.click();
      const shared = document.querySelector('#authShared');
      shared.click();
      return [feedback, personal.checked, shared.checked, button.disabled];
    })()`);
    assert.deepEqual(choice, ['Choose Personal or Shared to continue.', false, true, false]);
    await window.webContents.executeJavaScript(`document.querySelector('#authGoogle').click()`);
    const guest = BrowserWindow.getAllWindows().find(item => item !== window);
    assert.ok(guest, 'Shared must open the isolated guest window');
    guest.hide();
    if (guest.webContents.isLoadingMainFrame()) await require('node:events').once(guest.webContents, 'did-finish-load');
    assert.equal(await waitForGate(guest), false, 'Guest should not ask twice');
    assert.notEqual(guest.webContents.session, window.webContents.session);
    assert.equal(guest.webContents.session.isPersistent(), false);
    assert.equal(await guest.webContents.executeJavaScript(`Boolean(window.hexigridGuest && window.HexiGridStandalone.isActive() &&
      !window.hexigridDesktop && document.querySelector('#authForm').classList.contains('hidden') &&
      document.querySelector('#authGoogle').getClientRects().length)`), true);
    assert.equal(await window.webContents.executeJavaScript(`fetch('/api/auth/status').then(r => r.json()).then(s => s.authenticated)`), false);
    console.log('PASS desktop sign-in choice, isolated Shared window, locked owner workspace');
    app.quit();
    return;
  }
  await window.webContents.executeJavaScript(`new Promise(resolve => { const end = Date.now()+15000; const timer=setInterval(()=>{if(document.querySelector('h1') || Date.now()>end){clearInterval(timer);resolve();}},150); })`);
  await window.webContents.executeJavaScript(`document.querySelector('#bootLoader')?.click(); document.querySelector('.boot-loader')?.click();`);
  await window.webContents.executeJavaScript(`new Promise(resolve => { const end=Date.now()+15000; const timer=setInterval(()=>{ if(!document.body.classList.contains('booting') || Date.now()>end){clearInterval(timer);resolve();}},150); })`);
  await new Promise(resolve => setTimeout(resolve, 500));
  const inspected = await window.webContents.executeJavaScript(`({title:document.title,text:document.body.innerText.slice(0,1600),nodeAvailable:typeof window.require !== 'undefined',url:location.href})`);
  assert.match(inspected.title, /HexiGrid/);
  assert.equal(inspected.nodeAvailable, false);
  assert.ok(inspected.url.startsWith(engine.origin));
  await fs.writeFile(path.join(output, 'desktop.png'), (await window.webContents.capturePage()).toPNG());
  const created = await window.webContents.executeJavaScript(`fetch('/api/auth/setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'public-disposable-QA-fixture-only'})}).then(r=>r.status)`);
  assert.equal(created, 200);
  await window.loadURL(`${engine.origin}/#agents`);
  await window.webContents.executeJavaScript(`document.querySelector('#bootLoader')?.click()`);
  await window.webContents.executeJavaScript(`new Promise(resolve=>{const end=Date.now()+15000;const t=setInterval(()=>{if(!document.body.classList.contains('booting')||Date.now()>end){clearInterval(t);resolve();}},150)})`);
  await fs.writeFile(path.join(output, 'agents.png'), (await window.webContents.capturePage()).toPNG());
  window.close();
  assert.equal(window.isDestroyed(), false, 'closing hides the app instead of terminating calls or the Door');
  assert.equal(window.isVisible(), false);
  assert.equal((await fetch(`${engine.origin}/api/system/identity`)).status, 200);
  window.show();
  assert.equal(window.isVisible(), true);
  const prefs = window.webContents.getLastWebPreferences();
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  const result = { isolatedProfile: true, nativeWindowLoaded: true, rendererSandboxed: true, hiddenWindowPreservesEngine: true,
    screenshot: path.join(output, 'desktop.png'), origin: engine.origin };
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
  app.quit();
})().catch(error => { console.error(error.stack); app.once('will-quit', () => app.exit(1)); app.quit(); });
