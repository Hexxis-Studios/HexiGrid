const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');

const { HEXIGRID_RULE_FIXTURE_ORIGIN: origin, HEXIGRID_RULE_FIXTURE_COOKIES: cookies,
  HEXIGRID_RULE_FIXTURE_PROFILE: profile, HEXIGRID_RULE_FIXTURE_AGENT: agent,
  HEXIGRID_RULE_FIXTURE_PREVIOUS: previous, HEXIGRID_RULE_FIXTURE_UPDATED: updated,
  HEXIGRID_RULE_FIXTURE_GOAL: goal, HEXIGRID_RULE_FIXTURE_MEMORY: memoryId,
  HEXIGRID_RULE_FIXTURE_SKILL: skillId, HEXIGRID_RULE_FIXTURE_SKILL_NAME: skillName,
  HEXIGRID_RULE_FIXTURE_PROCEDURE: procedure, HEXIGRID_MAP_TYPE_FIXTURE: mapTypeFixture } = process.env;
if (!profile || new URL(origin).hostname !== '127.0.0.1') throw Error('A loopback fixture and disposable profile are required.');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
const timeout = setTimeout(() => { console.error('Rule views fixture timed out.'); app.exit(2); }, 24000);

async function until(run, expression, label) {
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    try { if (await run(expression)) return; } catch { /* the views are still mounting */ }
    await new Promise(resolve => setTimeout(resolve, 55));
  }
  throw Error('Timed out waiting for ' + label);
}

async function checkMapTypeViews(editor, observer, makeWindow) {
  const memory = makeWindow();
  assert.equal(memory.webContents.session,editor.webContents.session);
  const streams = new Map();
  editor.webContents.session.webRequest.onHeadersReceived({ urls:[origin + '/api/rooms/events*',origin + '/api/desktop-workbench/*'] }, (details,callback) => {
    if (details.resourceType === 'xhr' || details.resourceType === 'other') {
      const path = new URL(details.url);
      if (path.pathname.endsWith('/events')) {
        const seen = streams.get(details.webContentsId) || [];
        seen.push(path.pathname + path.search);
        streams.set(details.webContentsId,seen);
      }
    }
    callback({});
  });
  const edit = script => editor.webContents.executeJavaScript(script);
  const observe = script => observer.webContents.executeJavaScript(script);
  const readMemory = script => memory.webContents.executeJavaScript(script);
  const frame = "document.querySelector('#neuralMapFrame').contentDocument";
  const dialog = `${frame}.querySelector('#node-types-dialog')`;
  const feedback = `${frame}.querySelector('#node-types-feedback').textContent`;
  const save = `${frame}.querySelector('#node-types-save').click()`;
  const openTypes = `${frame}.querySelector('#legend').open = true; ${frame}.querySelector('.node-types-edit').click()`;
  const ready = `document.querySelector('#authGate').classList.contains('hidden') &&
    document.querySelector('#neuralMapFrame').dataset.ready === 'true' && Boolean(${frame}.querySelector('.node-types-edit'))`;
  const first = 'QA Map notes by Codex';
  const updated = 'QA Map evidence by Codex';
  const stale = 'QA stale map draft by Codex';
  const firstColor = '#3267ab';
  const updatedColor = '#386164';
  await Promise.all([editor.loadURL(origin + '/#neural'), observer.loadURL(origin + '/#neural')]);
  await Promise.all([until(edit, ready, 'editor map'), until(observe, ready, 'second map')]);

  const setType = (label, color, previous = '') => `(() => {
    const doc = ${frame};
    const rows = [...doc.querySelectorAll('#node-types-list .node-type-row')];
    const row = ${previous ? `rows.find(row => row.querySelector('[type=text]').value === ${JSON.stringify(previous)})` : 'rows.at(-1)'};
    for (const [kind, value] of [['text',${JSON.stringify(label)}],['color',${JSON.stringify(color)}]]) {
      const input = row.querySelector('[type='+kind+']');
      input.value = value;
      input.dispatchEvent(new doc.defaultView.Event('input',{ bubbles:true }));
    }
  })()`;
  const nav = label => `[...document.querySelectorAll('[data-map-type-id]')].find(button => button.getAttribute('aria-label') === ${JSON.stringify(label)})`;
  const action = label => `[...${frame}.querySelectorAll('[data-custom-node-type]')].find(button => button.textContent === '+ ' + ${JSON.stringify(label)})`;
  await edit(openTypes);
  await edit(`${frame}.querySelector('#node-types-add').click(); ${setType(first,firstColor)}`);
  await edit(save);
  await until(edit, `!${dialog}.open && Boolean(${nav(first)})`, 'saved map type');
  await until(observe, `Boolean(${action(first)})`, 'new type in the already-open second map');
  const typeId = await observe(`${action(first)}.dataset.customNodeType`);
  assert.match(typeId,/^CUSTOM_[A-F0-9]{32}$/);
  await memory.loadURL(origin + '/#map-type-' + typeId.slice(7).toLowerCase());
  await until(readMemory, `document.querySelector('#view-memory').classList.contains('active-view') &&
    document.querySelector('#viewTitle').textContent === ${JSON.stringify(first)}`, 'custom Memory view');
  await until(readMemory,'roomEventStream?.readyState === 1','same-profile Memory event stream');

  await observe(openTypes);
  await observe(setType(stale,'#744b91',first));
  await edit(openTypes);
  await edit(setType(updated,updatedColor,first));
  const started = performance.now();
  await edit(save);
  await until(edit, `!${dialog}.open || !${frame}.querySelector('#node-types-save').disabled`, 'edited type save response');
  assert.equal(await edit(`${dialog}.open`),false,await edit(feedback));
  await until(observe, `Boolean(${action(updated)})`, 'updated type in the second map');
  await until(readMemory, `document.querySelector('#viewTitle').textContent === ${JSON.stringify(updated)} &&
    ${nav(updated)}?.querySelector('svg').getAttribute('stroke') === ${JSON.stringify(updatedColor)}`, 'updated title and icon in open Memory view');
  console.log(`Map type Save to updated second Map and Memory views: ${Math.round(performance.now() - started)} ms.`);
  assert.equal(await observe(`${action(updated)}.dataset.customNodeType`),typeId);
  await observe(save);
  await until(observe, `!${dialog}.open || /changed/.test(${feedback})`, 'stale save response');
  assert.equal(await observe(`${dialog}.open`),true,'the open draft must not use the latest background revision');
  assert.equal(await observe(`[...${dialog}.querySelectorAll('input[type=text]')].some(input => input.value === ${JSON.stringify(stale)})`),true);
  await observe(`${frame}.querySelector('#node-types-close').click(); ${openTypes}`);
  assert.ok(await observe(`[...${dialog}.querySelectorAll('.node-type-row')].some(row =>
    row.querySelector('[type=text]').value === ${JSON.stringify(updated)} && row.querySelector('[type=color]').value === ${JSON.stringify(updatedColor)})`));
  const subscriptions = [editor,observer,memory].map(window => {
    const seen = streams.get(window.webContents.id);
    assert.equal(seen?.length,1,JSON.stringify([...streams]));
    assert.match(seen[0],/^\/api\/rooms\/events\?desktop=[a-f0-9-]{36}$/);
    return seen[0];
  });
  assert.equal(new Set(subscriptions).size,3);
  console.log('Three windows shared one Chromium profile and used three live connections.');
  memory.destroy();
  editor.destroy();
  observer.destroy();
}

async function main() {
  await app.whenReady();
  const makeWindow = () => new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false
  } });
  const editor = makeWindow();
  const observer = makeWindow();
  observer.webContents.on('console-message', details => {
    if (details.level === 'error' && details.sourceId?.includes('/neural-map-core/')) console.error(details.message);
  });
  for (const [name, value] of JSON.parse(cookies)) {
    await editor.webContents.session.cookies.set({ url: origin, name, value });
  }
  if (mapTypeFixture) return checkMapTypeViews(editor, observer, makeWindow);
  const edit = script => editor.webContents.executeJavaScript(script);
  const observe = script => observer.webContents.executeJavaScript(script);
  await Promise.all([editor.loadURL(origin + '/#rules'), observer.loadURL(origin + '/#rules')]);
  const ready = `document.querySelector('#authGate')?.classList.contains('hidden') &&
    [...document.querySelector('#rulesAgent').options].some(option => option.value === ${JSON.stringify(agent)})`;
  await Promise.all([until(edit, ready, 'owner editor bootstrap'), until(observe, ready, 'Neural Map tab bootstrap')]);
  const selectRule = `(() => {
    const picker = document.querySelector('#rulesAgent');
    picker.value = ${JSON.stringify(agent)};
    picker.dispatchEvent(new Event('change'));
  })()`;
  await Promise.all([edit(selectRule), observe(selectRule)]);
  const rulesContain = text => `document.querySelector('#selectedAgentRules').textContent.includes(${JSON.stringify(text)})`;
  if (!memoryId) assert.equal(await edit(rulesContain(previous)), true);
  await observe("showView('neural')");
  const mapReady = "document.querySelector('#neuralMapFrame')?.contentDocument?.querySelector('#search-input')";
  await until(observe, `document.querySelector('#neuralMapFrame').dataset.ready === 'true' &&
    document.querySelector('#neuralMapStatus').dataset.state === 'synced' && Boolean(${mapReady})`, 'Neural Map search and sources');
  const searchFor = text => observe(`(() => {
    const search = ${mapReady};
    search.value = ${JSON.stringify(text)};
    search.dispatchEvent(new search.ownerDocument.defaultView.Event('input'));
  })()`);
  await searchFor(previous);
  const detail = "document.querySelector('#neuralMapFrame').contentDocument.querySelector('#np-summary')";
  if (memoryId) {
    await until(observe, `Boolean(document.querySelector('#neuralMapFrame').contentDocument.querySelector('#search-results .sr-item'))`,
      'saved memory in Neural Map search');
    await observe("document.querySelector('#neuralMapFrame').contentDocument.querySelector('#search-results .sr-item').click()");
    await until(observe, `${detail}.value === ${JSON.stringify(previous)}`, 'previous fact in the open inspector');
    await edit("showView('memory')");
    const focused = await edit(`state.memoryRecall.focusRecord({ agentId:${JSON.stringify(agent)}, store:'facts', id:${JSON.stringify(memoryId)} })`);
    assert.equal(focused, true);
    await edit(`document.querySelector(${JSON.stringify(`[data-fact-edit="${memoryId}"]`)}).click()`);
    await until(edit, "document.querySelector('#confirmModalTitle').textContent === 'Edit versioned fact' && !document.querySelector('#hexigridModal').classList.contains('hidden')", 'fact editor');
    const input = "document.querySelector('#confirmModalFields [aria-label=Fact]')";
    assert.equal(await edit(`${input}.value`), previous);
    await edit(`(() => {
      ${input}.value = ${JSON.stringify(updated)};
      document.querySelector('#confirmModalFields [data-modal-field="8"]').value = 'Correct the synthetic count.';
      window.qaMemoryEvent = false;
      window.addEventListener('hexigrid:memory-changed', () => { window.qaMemoryEvent = true; }, { once:true });
    })()`);
    await observe(`api('/api/agents/' + ${JSON.stringify(agent)} + '/memories', {
      method:'POST', body:JSON.stringify({ content:'QA unrelated note during an edit by Codex', category:'General' })
    })`);
    await until(edit, 'window.qaMemoryEvent === true', 'real memory invalidation during draft edit');
    assert.equal(await edit(`${input}.value`), updated);
    const started = performance.now();
    await edit("document.querySelector('#confirmModalAccept').click()");
    await until(edit, "!state.memoryRecall.isEditing() && !document.querySelector('#memoryRecallRefresh').disabled && document.querySelector('#memoryRecallStatus').textContent.includes('Fact revision saved')",
      'revision and feedback survived the deferred list refresh');
    await until(observe, `${detail}.value === ${JSON.stringify(updated)}`, 'same fact revision shown in the open Neural Map inspector');
    console.log(`Memory Save to updated Neural Map inspector: ${Math.round(performance.now() - started)} ms.`);
    await searchFor(skillName);
    const skillResult = `document.querySelector('#neuralMapFrame').contentDocument.querySelector(${JSON.stringify(`#search-results button[aria-label="${skillName}, SKILL"]`)})`;
    await until(observe, `Boolean(${skillResult})`, 'saved skill in Neural Map search');
    await observe(`${skillResult}.click()`);
    await edit("showView('skills')");
    assert.equal(await edit(`state.memoryRecall.focusRecord({ agentId:${JSON.stringify(agent)}, store:'skills', id:${JSON.stringify(skillId)} })`), true);
    await edit(`document.querySelector(${JSON.stringify(`[data-skill-edit="${skillId}"]`)}).click()`);
    await until(edit, "document.querySelector('#confirmModalTitle').textContent === 'Edit versioned skill' && !document.querySelector('#hexigridModal').classList.contains('hidden')", 'skill editor');
    const procedureInput = "document.querySelector('#confirmModalFields [aria-label=Procedure]')";
    await edit(`(() => {
      ${procedureInput}.value = ${JSON.stringify(procedure)};
      document.querySelector('#confirmModalFields [aria-label=Reason]').value = 'Use the revised synthetic count.';
      window.qaSkillEvent = false;
      window.addEventListener('hexigrid:skills-changed', () => { window.qaSkillEvent = true; }, { once:true });
    })()`);
    await observe(`api('/api/agents/' + ${JSON.stringify(agent)} + '/skills', {
      method:'POST', body:JSON.stringify({ name:'QA unrelated skill by Codex', whenToUse:'For a fixture.',
        procedure:'Check a different fixture record.', successCheck:'Read its result.', why:'Exercise live invalidation.', approved:true })
    })`);
    await until(edit, 'window.qaSkillEvent === true', 'real skill invalidation during draft edit');
    assert.equal(await edit(`${procedureInput}.value`), procedure);
    const skillStarted = performance.now();
    await edit("document.querySelector('#confirmModalAccept').click()");
    await until(edit, "!state.memoryRecall.isEditing() && !document.querySelector('#memoryRecallRefresh').disabled && document.querySelector('#memoryRecallStatus').textContent.includes('Skill version saved')",
      'skill revision and feedback survived the deferred list refresh');
    await until(observe, `document.querySelector('#neuralMapFrame').contentDocument.querySelector('#np-detail').value.includes(${JSON.stringify(procedure)})`, 'same skill revision shown in the open Neural Map inspector');
    console.log(`Skill Save to updated Neural Map inspector: ${Math.round(performance.now() - skillStarted)} ms.`);
    editor.destroy();
    observer.destroy();
    return;
  }
  const ruleResult = `document.querySelector('#neuralMapFrame').contentDocument.querySelector('#search-results button[aria-label="Rules and boundaries, RULE"]')`;
  await until(observe, `Boolean(${ruleResult})`, 'saved rule in Neural Map search');
  await observe(`${ruleResult}.click()`);
  await until(observe, `${detail}.value === ${JSON.stringify(previous)}`, 'previous rule in the open inspector');
  await edit("document.querySelector('#editSelectedAgentRules').click()");
  assert.equal(await edit("document.querySelector('#rules').value"), previous);
  const ruleStarted = performance.now();
  await edit(`(() => {
    const rules = document.querySelector('#rules');
    rules.value = ${JSON.stringify(updated)};
    rules.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#agentProfileSave').click();
  })()`);
  await until(edit, `document.querySelector('#agentModal').classList.contains('hidden') && ${rulesContain(updated)}`,
    'profile Save and refreshed Rules view');
  await until(observe, `${detail}.value === ${JSON.stringify(updated)}`, 'open Neural Map inspector refreshed by server event');
  console.log(`Rule Save to updated Neural Map inspector: ${Math.round(performance.now() - ruleStarted)} ms.`);
  assert.equal(await observe(`${detail}.readOnly`), true);
  await edit("document.querySelector('#editSelectedAgentRules').click()");
  assert.equal(await edit("document.querySelector('#rules').value"), updated);
  await edit("closeAgentModal(); showView('goals')");
  const goalStarted = performance.now();
  await edit(`(() => {
    document.querySelector('#goalInput').value = ${JSON.stringify(goal)};
    document.querySelector('#goalForm').requestSubmit();
  })()`);
  await until(edit, `document.querySelector('#goalInput').defaultValue === ${JSON.stringify(goal)}`, 'saved Goals form');
  await searchFor(goal);
  const goalResult = `[...document.querySelector('#neuralMapFrame').contentDocument.querySelectorAll('#search-results button')]
    .find(button => button.querySelector('.sr-label')?.textContent === ${JSON.stringify(goal)})`;
  await until(observe, `Boolean(${goalResult})`, 'saved goal in the already-open Neural Map');
  await observe(`${goalResult}.click()`);
  assert.equal(await observe(`${detail}.value`), 'active');
  console.log(`Goal Save to current Neural Map search result: ${Math.round(performance.now() - goalStarted)} ms.`);
  editor.destroy();
  observer.destroy();
}

main().then(() => {
  clearTimeout(timeout);
  console.log(mapTypeFixture ? 'Verified mounted type edits, live Memory and Neural Map refresh, and stale draft rejection.'
    : memoryId ? 'Verified mounted memory and skill editing, draft protection during invalidation and live Neural Map refresh.'
    : 'Verified mounted owner Rule and Goal saves and live refresh of both canonical records in Neural Map.');
  app.exit(0);
}).catch(error => { console.error(error.stack); app.exit(1); });
