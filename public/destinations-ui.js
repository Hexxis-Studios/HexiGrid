(() => {
  const panels = { github:document.querySelector('#view-github'), discord:document.querySelector('#view-discord') };
  if (!panels.github || !panels.discord) return;
  const h = value => escapeHtml(String(value ?? ''));
  const label = kind => kind === 'discord' ? 'Discord' : 'GitHub';
  const currentAgent = id => state.data?.agents?.find(item => item.id === id);
  const unlocked = () => state.data && document.querySelector('#authGate')?.classList.contains('hidden') !== false;
  const call = (action,body) => api('/api/destinations/' + action, action === 'list' ? {} :
    { method:'POST', body:JSON.stringify({ ...body, approved:true }) });
  const external = (url,text) => '<a class="text-button" href="' + h(url) + '" target="_blank" rel="noopener noreferrer">' + h(text) + '</a>';
  const guide = '<button type="button" class="text-button" data-action="open-guide-topic" data-guide="destinations">Simple steps</button>';
  const options = (values,chosen) => values.map(item => '<option value="' + h(item.id) + '"' + (item.id === chosen ? ' selected' : '') + '>' + h(item.name) + '</option>').join('');
  let snapshot, draft, editor, generation = 0, resumed = false, requestVersion = 0, watch;
  function lock() {
    generation++;
    snapshot = draft = editor = null;
    resumed = false;
    clearTimeout(watch);
    Object.values(panels).forEach(panel => panel.replaceChildren());
  }
  function connected(kind) { return snapshot?.connections.filter(row => row.kind === kind) || []; }
  function showStatus(panel,text,failed = false) {
    const target = panel.querySelector('[data-result]');
    if (!target) return;
    target.textContent = text;
    target.classList.toggle('is-error',failed);
    if (failed) target.scrollIntoView({ block:'nearest' });
  }
  async function perform(panel,button,task) {
    if (button.disabled) return;
    const session = generation;
    button.disabled = true;
    try { await task(() => session === generation && unlocked()); }
    catch (cause) { if (session === generation) showStatus(panel,cause.message || 'Try again.',true); }
    finally { button.disabled = false; }
  }
  function accountForm(kind, agents, rows) {
    const git = kind === 'github';
    const selected = draft?.agentId || rows[0]?.agentId || agents[0]?.id;
    const help = git ? external('https://github.com/settings/personal-access-tokens/new?name=HexiGrid&contents=write','Create a repository token')
      : external('https://discord.com/developers/applications','Open Discord Developer Portal');
    return `<details class="panel destination-add" ${rows.length ? '' : 'open'}>
      <summary>${rows.length ? 'Add or reconnect a ' + (git ? 'repository' : 'bot') : git ? 'Connect a repository' : 'Connect your own bot'}</summary>
      <form data-connect="${kind}" class="stack-form compact-form" autocomplete="off">
        <p class="panel-copy">${git ? 'Choose an existing repository. Create a fine-grained token for just that repo with Contents set to Read and write.' :
          'Create an application in Discord, open Bot and copy its bot token. Use a different bot for each agent.'} ${help}</p>
        <div class="form-grid two-col">
          <label>Agent<select name="agentId" required>${options(agents,selected)}</select></label>
          ${git ? '<label>Repository<input name="repository" placeholder="owner/repository or GitHub URL" required></label>' : ''}
          <label>${git ? 'GitHub token' : 'Discord bot token'}<input name="token" type="password" autocomplete="new-password" spellcheck="false" maxlength="1024" required></label>
        </div>
        <p class="microcopy">${snapshot.persistent ? 'The key stays in this device’s protected storage.' : 'This session keeps the key in memory. Reconnect after you close or lock this workspace.'} Never paste it into chat.</p>
        <button class="primary-button" type="submit">${git ? 'Connect GitHub' : 'Connect bot'}</button>
      </form>
    </details>`;
  }
  function invitation(row) {
    return external('https://discord.com/oauth2/authorize?client_id=' + encodeURIComponent(row.botId) + '&scope=bot&permissions=68608','Invite to your server');
  }
  function rowMarkup(row) {
    const github = row.kind === 'github';
    const agent = currentAgent(row.agentId);
    return `<section class="panel destination-account" data-connection="${h(row.id)}">
      <header class="module-header"><div><div class="eyebrow">${h(agent?.name || 'Agent unavailable')}</div>
        <h3>${h(row.name)}</h3></div><span class="status-badge" data-status>${h(row.status)}</span></header>
      <p class="panel-copy">${github ? h(row.login) + ' · ' + (row.private ? 'Private' : 'Public') + ' · ' + h(row.branch)
        : (row.dms ? 'DMs on' : 'DMs off') + ' · ' + (row.channels.length ? row.channels.map(item => '#' + h(item.name)).join(', ') : 'No channel mentions')}</p>
      <p class="form-feedback" data-issue>${h(row.issue)}</p>
      <div class="module-actions">
        ${github ? (agent ? '<button class="primary-button" type="button" data-dest="prepare">Publish files</button>' : '') +
          external('https://github.com/' + row.name,'View repository') :
          (agent ? '<button type="button" class="primary-button" data-dest="configure">' + (row.enabled ? 'Edit replies' : 'Set up replies') + '</button>' : '') +
          (row.enabled ? '<button type="button" class="secondary-button" data-dest="pause">Pause</button>' : '') + invitation(row)}
        <button type="button" class="text-button" data-dest="disconnect">Disconnect</button>
      </div>
    </section>`;
  }
  function draw(kind) {
    const panel = panels[kind];
    const git = kind === 'github';
    const agents = (state.data?.agents || []).filter(item => !item.archived && !item.disabled);
    const rows = connected(kind);
    panel.innerHTML = `<div class="destination-stack">
      <section class="panel destination-intro">
        <header class="module-header"><h2>${label(kind)}</h2>${guide}</header>
        <p class="panel-copy">${git ? 'Publish selected files from chat or Workspace as a Git commit on the default branch.' :
          'Give each agent a bot in your Discord. It replies to DMs and direct @mentions in the channels you choose while HexiGrid is open and unlocked on this device.'}</p>
      </section>
      <div data-edit></div>
      ${rows.map(rowMarkup).join('')}
      ${agents.length ? accountForm(kind,agents,rows) : '<div class="panel"><p>Choose or add an agent first.</p><button type="button" class="secondary-button" data-view-target="agents">Open Agents</button></div>'}
      <div role="status" aria-live="polite" data-result></div>
    </div>`;
    if (git && draft && !editor) {
      const choices = rows.filter(row => row.status === 'connected' && (!draft.agentId || row.agentId === draft.agentId));
      if (choices.length === 1) prepare(choices[0]);
      else if (!choices.length) {
        panel.querySelector('details')?.setAttribute('open','');
        showStatus(panel,'Connect a repository for ' + (currentAgent(draft.agentId)?.name || 'this file') + ' to continue.');
      } else showStatus(panel,'Choose Publish files on the repository you want.');
    }
  }
  async function resume() {
    if (resumed || !unlocked() || !(isHostBrowser() || isStandaloneBrowser())) return;
    resumed = true;
    const seq = generation;
    try {
      const result = await call('resume');
      if (seq === generation) snapshot = result;
    } catch { if (seq === generation) resumed = false; }
  }
  async function open(kind) {
    const panel = panels[kind];
    if (!panel || !unlocked()) return;
    const version = ++requestVersion;
    const seq = generation;
    if (!(isHostBrowser() || isStandaloneBrowser())) {
      panel.innerHTML = '<section class="panel">Open this connection in your standalone app or in the workspace owner’s window.</section>';
      return;
    }
    panel.innerHTML = '<p class="panel-copy">Loading connections…</p>';
    try {
      const data = await call('list');
      if (seq !== generation || version !== requestVersion || !unlocked()) return;
      snapshot = data;
      draw(kind);
      if (kind === 'discord') refreshStatus();
    } catch (cause) {
      if (seq === generation) panel.textContent = cause.message;
    }
  }
  function refreshStatus() {
    clearTimeout(watch);
    if (!connected('discord').some(row => row.enabled) || state.activeView !== 'discord' || !unlocked() || document.hidden) return;
    const seq = generation;
    watch = setTimeout(async () => {
      try {
        const data = await call('list');
        if (seq !== generation || state.activeView !== 'discord') return;
        for (const element of panels.discord.querySelectorAll('[data-connection]')) {
          const row = data.connections.find(row => row.id === element.dataset.connection);
          if (!row) continue;
          element.querySelector('[data-status]').textContent = row.status;
          element.querySelector('[data-issue]').textContent = row.issue || '';
        }
        if (data.connections.some(row => row.kind === 'discord' && ['connecting','reconnecting'].includes(row.status))) refreshStatus();
      } catch {}
    },2500);
  }
  function controls(panel,html) {
    const root = panel.querySelector('[data-edit]');
    root.innerHTML = html;
    root.scrollIntoView({ block:'nearest' });
    return root;
  }
  function configure(row) {
    const panel = panels.discord;
    const selected = new Map(row.channels.map(channel => [channel.id,channel]));
    const form = controls(panel,`<form class="panel stack-form destination-bot">
      <header class="module-header"><h3>Replies from ${h(row.name)}</h3></header>
      <p class="panel-copy">Uses ${h(currentAgent(row.agentId)?.name)}’s selected chat model and its quota. Only the public description and the sender’s Discord conversation go to the model.</p>
      <label class="destination-check"><input type="checkbox" name="dms" ${row.dms ? 'checked' : ''}> Answer direct messages</label>
      <label>Server<select name="server"><option value="">Direct messages only</option></select></label>
      <div class="module-actions">${invitation(row)}<button type="button" class="text-button" data-refresh>Refresh servers</button></div>
      <div data-channels></div><div data-selected></div>
      <label>Public bot description (optional)<textarea name="introduction" maxlength="1200" rows="3" placeholder="How should this agent introduce itself and help people?">${h(row.introduction)}</textarea></label>
      <p class="microcopy" data-help></p>
      <div class="module-actions"><button type="submit" class="primary-button">${row.enabled ? 'Save replies' : 'Start replies'}</button>
      <button type="button" class="secondary-button" data-cancel>Cancel</button></div>
    </form>`).querySelector('form');
    const server = form.elements.server;
    const help = form.querySelector('[data-help]');
    const channels = form.querySelector('[data-channels]');
    function summary() {
      const target = form.querySelector('[data-selected]');
      target.replaceChildren();
      for (const item of selected.values()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary-button';
        button.textContent = '#' + item.name + ' ×';
        button.setAttribute('aria-label','Remove #' + item.name);
        button.onclick = () => {
          selected.delete(item.id);
          const box = channels.querySelector('[value="' + CSS.escape(item.id) + '"]');
          if (box) box.checked = false;
          summary();
        };
        target.append(button);
      }
    }
    summary();
    async function loadServers() {
      try {
        const { servers } = await call('servers',{id:row.id});
        server.innerHTML = '<option value="">Choose a server for @mentions</option>' + options(servers);
        channels.replaceChildren();
        help.textContent = servers.length ? 'Only selected channels can receive replies. No need to enable Discord’s Message Content intent.' : 'For mentions, invite the bot to a server you manage, then refresh servers.';
      } catch (cause) { help.textContent = cause.message; }
    }
    form.querySelector('[data-refresh]').onclick = loadServers;
    void loadServers();
    server.onchange = async () => {
      const chosen = server.value;
      channels.replaceChildren();
      if (!chosen) return;
      try {
        const data = await call('channels',{id:row.id,server:chosen});
        if (server.value !== chosen) return;
        if (!data.channels.length) channels.textContent = 'No text channels found. Check this bot’s server access.';
        for (const item of data.channels) {
          const line = document.createElement('label');
          line.className = 'destination-check';
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.value = item.id;
          box.checked = selected.has(item.id);
          box.onchange = () => { box.checked ? selected.set(item.id,item) : selected.delete(item.id); summary(); };
          line.append(box,' #' + item.name);
          channels.append(line);
        }
      } catch (cause) { help.textContent = cause.message; }
    };
    form.querySelector('[data-cancel]').onclick = () => form.remove();
    form.onsubmit = event => {
      event.preventDefault();
      void perform(panel,form.querySelector('[type=submit]'), async valid => {
        const data = await call('enable',{id:row.id,dms:form.elements.dms.checked,channels:[...selected.values()],introduction:form.elements.introduction.value});
        if (!valid()) return;
        snapshot = data;
        draw('discord');
        refreshStatus();
      });
    };
  }

  function prepare(row) {
    const panel = panels.github;
    const fromChat = draft?.agentId === row.agentId ? draft : undefined;
    const files = draft && (!draft.agentId || fromChat) ? draft.files.slice() : [];
    const origin = fromChat?.roomId ? { roomId:fromChat.roomId, messageId:fromChat.messageId } : {};
    const form = controls(panel,`<form class="panel stack-form destination-publish">
      <header class="module-header"><h3>Publish to ${h(row.name)}</h3><span class="status-badge">${row.private ? 'Private' : 'Public'}</span></header>
      <p class="panel-copy">${h(currentAgent(row.agentId)?.name)} · ${h(row.branch)} · ${external('https://github.com/' + row.name + '/tree/' + row.branch,'View current files')}</p>
      <p class="microcopy">Only the files below will be added or replaced. Other files stay in the repository.</p>
      <div data-files></div>
      <div class="module-actions"><button type="button" data-browse class="secondary-button">Add from Workspace</button>
      <label class="secondary-button destination-local">Add from device<input type="file" multiple data-local></label></div>
      <div data-browser></div>
      <label>Commit message<input name="description" maxlength="256" required value="Update project files"></label>
      <p data-head class="form-feedback" role="status"></p>
      <div class="module-actions"><button type="submit" class="primary-button" disabled>Publish to GitHub</button>
      <button type="button" class="secondary-button" data-cancel>Cancel</button></div>
    </form>`).querySelector('form');
    editor = form;
    const filesRoot = form.querySelector('[data-files]');
    const publish = form.querySelector('[type=submit]');
    const status = form.querySelector('[data-head]');
    const browser = form.querySelector('[data-browser]');
    let head;
    const update = () => { publish.disabled = head === undefined || !files.length || files.some(file => !file.path.trim()); };
    function showFiles() {
      filesRoot.replaceChildren();
      files.forEach((file,index) => {
        const item = document.createElement('div');
        item.className = 'destination-file';
        item.innerHTML = '<div><label>Repository path<input maxlength="512" required></label><button type="button" class="text-button">Remove</button></div>' +
          '<details><summary>Review contents</summary><pre dir="ltr"></pre></details>';
        const path = item.querySelector('input');
        path.value = file.path;
        path.oninput = () => { file.path = path.value; update(); };
        item.querySelector('pre').textContent = file.content;
        item.querySelector('button').onclick = () => { files.splice(index,1); showFiles(); };
        filesRoot.append(item);
      });
      update();
    }
    function addFiles(values) {
      const next = files.concat(values);
      if (next.reduce((total,item) => total + new TextEncoder().encode(item.content).length,0) > 1048576) throw new Error('Choose up to 1 MiB of text per commit.');
      files.push(...values);
      showFiles();
    }
    async function browse(path = '/', after = '') {
      const data = await api('/api/workspace/tree?path=' + encodeURIComponent(path) + '&after=' + encodeURIComponent(after));
      if (!after) browser.replaceChildren();
      browser.querySelector('[data-more]')?.remove();
      const link = (name,handle) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary-button';
        button.textContent = name;
        button.onclick = () => perform(panel,button,handle);
        browser.append(button);
        return button;
      };
      if (data.path !== '/' && !after) link('Back to files', () => browse());
      for (const entry of data.entries || []) {
        if (entry.path.startsWith('/agent-files')) continue;
        if (entry.type === 'directory') link(entry.name + '/', () => browse(entry.path));
        else link('+ ' + entry.name, async () => {
          const file = await api('/api/workspace/file?path=' + encodeURIComponent(entry.path));
          if (file.documentType || file.truncated || typeof file.content !== 'string') throw new Error('Choose a complete text file.');
          addFiles([{ path:entry.path.startsWith('/@phone/') ? entry.name : entry.path.replace(/^\//,''), content:file.content }]);
          browser.replaceChildren();
        });
      }
      if (data.nextCursor) link('More files',() => browse(data.path,data.nextCursor)).dataset.more = '';
      if (!browser.childElementCount) browser.textContent = 'No project files here. Add a file from this device.';
    }
    form.querySelector('[data-browse]').onclick = event => perform(panel,event.currentTarget,() => browse());
    form.querySelector('[data-local]').onchange = async event => {
      const selected = [...event.target.files];
      event.target.value = '';
      try {
        const added = [];
        if (selected.reduce((total,file) => total + file.size,0) > 1048576) throw new Error('Choose up to 1 MiB of text per commit.');
        for (const file of selected) {
          const content = new TextDecoder('utf-8',{ fatal:true,ignoreBOM:true }).decode(await file.arrayBuffer());
          if (content.includes('\0')) throw new Error('Choose text files.');
          added.push({ path:file.name, content });
        }
        addFiles(added);
      } catch (cause) { status.textContent = cause instanceof TypeError ? 'Choose UTF-8 text files.' : cause.message; }
    };
    form.querySelector('[data-cancel]').onclick = () => { editor = draft = null; form.remove(); };
    async function checkHead() {
      head = undefined;
      update();
      status.textContent = 'Checking the current branch…';
      try {
        const result = await call('head',{id:row.id,...origin});
        head = result.head;
        status.textContent = head ? 'Current commit · ' + head.slice(0,10) : 'Empty repository · choose one file for the first commit.';
      } catch (cause) {
        status.textContent = cause.message + ' ';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'text-button';
        retry.textContent = 'Check again';
        retry.onclick = checkHead;
        status.append(retry);
      }
      update();
    }
    form.onsubmit = event => {
      event.preventDefault();
      if (publish.disabled || editor !== form) return;
      void perform(panel,publish,async valid => {
        status.textContent = 'Publishing…';
        const inputs = [...form.querySelectorAll('button,input')];
        inputs.forEach(input => { input.disabled = true; });
        try {
          const result = await call('publish',{ id:row.id,...origin, files, head, message:form.elements.description.value.trim() });
          if (!valid()) return;
          draft = editor = null;
          controls(panel,'<div class="panel" role="status"><strong>' + (result.unchanged ? 'Already up to date' : 'Published to ' + h(row.name)) +
            '</strong> · ' + external(result.url,'View commit ' + result.sha.slice(0,10)) + '</div>');
        } catch (cause) {
          status.textContent = cause.message;
          if (cause.status === 409) {
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'text-button';
            retry.textContent = 'Review latest version';
            retry.onclick = checkHead;
            status.append(retry);
            head = undefined;
          }
        } finally { inputs.forEach(input => { input.disabled = false; }); }
      }).finally(update);
    };
    showFiles();
    void checkHead();
  }

  for (const [kind,panel] of Object.entries(panels)) {
    panel.addEventListener('submit',event => {
      if (event.target.dataset.connect !== kind) return;
      event.preventDefault();
      const form = event.target;
      void perform(panel,form.querySelector('[type=submit]'),async valid => {
        const data = Object.fromEntries(new FormData(form));
        form.elements.token.value = '';
        showStatus(panel,'Checking ' + label(kind) + '…');
        const result = await call('connect',{ kind,...data });
        if (!valid()) return;
        snapshot = result;
        draw(kind);
        if (kind === 'discord') configure(connected(kind).find(item => item.id === result.id));
        else if (draft) prepare(connected(kind).find(item => item.id === result.id));
      });
    });
    panel.addEventListener('click',event => {
      const button = event.target.closest('[data-dest]');
      if (!button) return;
      const id = button.closest('[data-connection]').dataset.connection;
      const row = connected(kind).find(item => item.id === id);
      if (!row) return;
      const action = button.dataset.dest;
      if (action === 'configure') return configure(row);
      if (action === 'prepare') return prepare(row);
      void perform(panel,button,async valid => {
        if (action === 'disconnect' && !await userConfirm('Disconnect ' + row.name + '?','This removes the saved connection from this device. Your account and online content stay in place.','Disconnect')) return;
        if (!valid()) return;
        const result = await call(action,{id});
        if (!valid()) return;
        editor = null;
        snapshot = result;
        draw(kind);
        showStatus(panel,action === 'pause' ? 'Replies paused.' : 'Disconnected.');
      });
    });
  }
  function chatFiles(text) {
    // Use only explicit output blocks. Never send an entire chat transcript or automatically scan folders.
    const files = [];
    const suffix = { javascript:'js', js:'js', typescript:'ts', ts:'ts', python:'py', py:'py', html:'html', css:'css', json:'json',
      md:'md', markdown:'md', rust:'rs', go:'go', sql:'sql', ruby:'rb', sh:'sh', java:'java', cpp:'cpp', c:'c' };
    for (const match of String(text || '').matchAll(/^\x60{3}([^\r\n]*)\r?\n([\s\S]*?)^\x60{3}[ \t]*\r?$/gm)) {
      const info = match[1].trim();
      const possible = info.replace(/^(?:\w+\s+)?(?:file(?:name)?|path)=/i,'').replace(/^(\w+)\s+(?=[^\s]+\.\w+$)/,'').replace(/^["']|["']$/g,'');
      const path = /\.[\w-]{1,12}$/.test(possible) ? possible : 'file' + (files.length + 1) + '.' + (suffix[info] || 'txt');
      files.push({ path, content:match[2] });
    }
    return files;
  }
  function chatButton(message,room) {
    if (message.role !== 'agent' || !message.agentId || !message.id) return '';
    const containsFile = /^\x60{3}/m.test(message.content || '');
    if (!containsFile) {
      const request = room.messages?.findLast(item => item.role === 'user');
      if (!request || !/\b(?:publish|push|commit|upload)\b.*\bgithub\b/i.test(request.content) || room.messages.at(-1)?.id !== message.id) return '';
    }
    return '<button type="button" class="text-button" data-publish-reply="' + h(message.id) + '" data-publish-room="' + h(room.id) + '">Publish to GitHub</button>';
  }
  document.addEventListener('click',event => {
    const button = event.target.closest('[data-publish-reply],#workspacePublishGitHub');
    if (!button) return;
    if (button.dataset.publishReply) {
      const room = state.data?.rooms.find(item => item.id === button.dataset.publishRoom);
      const message = room?.messages.find(item => item.id === button.dataset.publishReply && item.role === 'agent');
      if (!message) return;
      draft = { agentId:message.agentId,roomId:room.id,messageId:message.id,files:chatFiles(message.content) };
    } else {
      const path = document.querySelector('#workspacePathInput').value.trim().replace(/^\//,'').replace(/^@phone\/.*\//,'');
      const content = document.querySelector('#workspaceEditor').value;
      draft = { files:content && !workspaceReadOnly ? [{path,content}] : [] };
    }
    editor = null;
    showView('github');
  });
  window.addEventListener('hexigrid:view-change',event => {
    clearTimeout(watch);
    if (event.detail.previousView === 'github' && event.detail.view !== 'github') editor = draft = null;
    if (panels[event.detail.view]) void open(event.detail.view);
    else requestVersion++;
  });
  window.addEventListener('hexigrid:workspace-unlocked',() => {
    void resume();
    if (panels[state.activeView]) void open(state.activeView);
  });
  window.addEventListener('hexigrid:rendered',() => {
    if (unlocked() && !resumed) void resume();
  });
  document.addEventListener('visibilitychange',() => { if (!document.hidden) refreshStatus(); });
  window.HexiGridDestinations = Object.freeze({ lock, chatButton });
})();
