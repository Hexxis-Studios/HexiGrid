// Only used by the opt-in signed Link test in its own disposable Windows workspace.
const { app, BrowserWindow } = require('electron');
const { join, dirname, basename } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
const { base, port, agentId, model, disconnected, chat } = JSON.parse(process.env.HEXIGRID_EDITOR_QA);
assert.equal(dirname(base), tmpdir());
assert.match(basename(base), /^hexigrid-continue-live-[a-zA-Z0-9_-]+$/);
assert.ok(Number.isInteger(port) && port > 0 && port !== 4318);
app.setPath('userData', join(base, 'editor'));
const deadline = setTimeout(() => { console.error('Editor timeout'); app.exit(2); }, 30000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1152, height: 900, webPreferences: { backgroundThrottling: false } });
  const origin = 'http://127.0.0.1:' + port;
  await win.loadURL(origin + (chat ? '/#room' : '/#agents'));
  await win.webContents.executeJavaScript('(' + exercise.toString() + ')(' +
    JSON.stringify({ origin, agentId, model, disconnected, chat }) + ')');
  clearTimeout(deadline);
  console.log(chat ? 'Composer passed' : 'Editor saved the selected model');
  app.quit();
}).catch(error => { console.error(error.message); app.exit(1); });

async function exercise({ origin, agentId, model, disconnected, chat }) {
  if (location.origin !== origin) throw Error('Unexpected QA host');
  const el = selector => document.querySelector(selector);
  const visible = selector => el(selector)?.getClientRects().length;
  const click = selector => el(selector).click();
  async function check(label, predicate, attempts = 100) {
    for (let i = 0; i < attempts; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 45));
    }
    throw Error(label + ' failed. ' + location.hash + ' ' + document.body.innerText.slice(0,250) + ' ' + ['#authFeedback','#agentProfileSaveStatus','#confirmModalTitle','#confirmModalMessage']
      .map(selector => el(selector)?.textContent?.trim()).join(' '));
  }
  await check('Unlock', () => visible('#authPassword'));
  el('#authPassword').value = 'public-disposable-QA-fixture-only';
  click('#authSubmit');
  await check('Authenticated', () => !visible('#authPassword'));
  if (chat) {
    const entry = '[data-action="select-room"][data-room-id="' + CSS.escape(chat.roomId) + '"]';
    await check('Chat loaded', () => el(entry));
    if (visible('[data-action="skip-onboarding"]')) click('[data-action="skip-onboarding"]');
    if (!visible('#chatForm')) click('[data-view-target="room"]');
    click(entry);
    await check('Composer', () => visible('#chatInput') && !el('#chatInput').disabled);
    const picker = el('#chatFilePicker');
    // Supply the files through the real file input without opening the system dialog.
    picker.addEventListener('click', event => event.preventDefault());
    const files = new DataTransfer();
    files.items.add(new File(['remove this draft'], 'discard.txt', {type:'text/plain'}));
    files.items.add(new File([chat.word], 'original.txt', {type:'text/plain'}));
    click('#chatActions summary');
    if (!visible('#chatAttachFiles')) throw Error('Attach button hidden');
    click('#chatAttachFiles');
    picker.files = files.files;
    picker.dispatchEvent(new Event('change', {bubbles:true}));
    await check('Draft files', () => visible('[data-remove-chat-file="0"]'));
    click('[data-remove-chat-file="0"]');
    if (el('#chatPendingFiles').textContent.includes('discard.txt')) throw Error('Remove left a file');
    el('#chatInput').value = 'What exact word and number are in original.txt? Reply with just the file contents.';
    el('#chatInput').dispatchEvent(new Event('input', {bubbles:true}));
    click('#chatForm button[type="submit"]');
    const link = '.message.user a[download="original.txt"]';
    await check('Download available', () => visible(link));
    const response = await fetch(el(link).href);
    if (!response.ok || await response.text() !== chat.word || el('a[download="discard.txt"]')) throw Error('Original mismatch');
    await check('Model received original', () => el('.message.agent .message-content')?.textContent.includes(chat.word), 390);
    await check('Next message', () => !el('#chatInput').disabled && !el('#chatInput').value);
    el('#chatInput').value = 'Please save this fact to your private HexiGrid memory now. ' + chat.note + '.';
    el('#chatInput').dispatchEvent(new Event('input', {bubbles:true}));
    click('#chatForm button[type="submit"]');
    await check('Memory receipt', () => [...document.querySelectorAll('.message.agent .message-content')]
      .some(node => node.textContent.includes('Saved to my HexiGrid memory.')));
    return;
  }
  const edit = '#agentsList [data-action="edit-agent"][data-agent-id="' + CSS.escape(agentId) + '"]';
  await check('Agent data', () => el(edit));
  if (visible('[data-action="skip-onboarding"]')) click('[data-action="skip-onboarding"]');
  if (!visible(edit)) el('[data-view-target="agents"]').click();
  await check('Agent row', () => visible(edit));
  click(edit);
  await check('Choose model', () => visible('#agentContinueHere'));
  if (disconnected && el('#agentConnectionSummary').textContent !== 'No active link') throw Error('Stale pairing label');
  const pick = '#confirmModalFields select';
  click('#agentContinueHere');
  await check('Review', () => visible(pick));
  click('#confirmModalCancel');
  await check('Cancel', () => !el('#agentContinueHere').disabled && visible('#agentContinueHere'));
  click('#agentContinueHere');
  await check('Review again', () => visible(pick));
  el(pick).value = model;
  if (el(pick).value !== model) throw Error('Missing real model');
  el(pick).dispatchEvent(new Event('change', { bubbles:true }));
  click('#confirmModalFields input[type="checkbox"]');
  click('#confirmModalAccept');
  await check('Apply switch', () => visible('#agentModel') && el('#agentModel').value === model && !el('#agentProfileSave').disabled);
  click('#agentProfileSave');
  await check('Save', () => !visible('#agentProfileSave'));
  click(edit);
  await check('Reopen', () => visible('#agentModel') && el('#agentModel').value === model && !visible('#agentContinueHere'));
}
