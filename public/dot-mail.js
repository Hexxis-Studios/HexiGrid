import { requestDotRelay, dotInviteMail, dotSetupProgress } from './dot-setup.mjs';

(() => {
  let starting = false;
  window.hexigridDotRelayRequest = async (request, valid, anchor) => {
    if (starting) throw Error('A Dot connection is already in progress.');
    const session = () => document.cookie.split(';').map(item => item.trim()).find(item => item.startsWith('hexigrid_csrf='));
    const original = session();
    const view = state.activeView;
    const current = () => state.data && state.activeView === view && session() === original && anchor?.isConnected &&
      document.getElementById('authGate')?.classList.contains('hidden') && valid();
    starting = true;
    try { return await requestDotRelay(request, current); }
    finally { starting = false; }
  };
  const el = name => document.getElementById('dot' + name);
  const status = text => { el('Status').textContent = text; };
  const post = fields => api('/api/chat-email', { method: 'POST', body: JSON.stringify(fields) });
  let connecting = false;
  async function connectSender(email, current, progress, agentId) {
    if (connecting) throw Error('Finish connecting the Gmail sender already in progress.');
    const desktop = window.hexigridDesktop?.openGmailAuthorization;
    connecting = true;
    try {
      const flow = await post({action:agentId ? 'connect-sender' : 'connect-dot-sender', agentId, desktop:!!desktop, email});
      if (!current()) return;
      const url = new URL(flow.authorizationUrl);
      if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' ||
          url.username || url.password) throw Error('Invalid Google authorization link.');
      if (!desktop) return location.assign(url.href);
      await desktop(url.href);
      progress('Finish connecting Gmail in your browser. Check the box to allow sending email.');
      while (current()) {
        const result = await api('/api/chat-email?' + new URLSearchParams({ senderChallenge:flow.challenge, account:flow.account }));
        if (!current()) return;
        if (result.status === 'ready') return flow.account;
        if (!['waiting','connecting'].includes(result.status)) throw Error(result.error || 'Google sign-in expired. Connect Gmail again.');
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    } finally { connecting = false; }
  }
  async function connectBeforePairing(button, feedback, email) {
    const view = state.activeView;
    const current = () => button.isConnected && feedback.isConnected && state.data && state.activeView === view &&
      button.closest('#connectionPageExtras') && document.getElementById('authGate')?.classList.contains('hidden');
    const account = await connectSender(email,current,text => { feedback.textContent = text; });
    if (!account || !current()) return;
    const setup = await api('/api/chat-email?dotSetup=1');
    if (!current()) return;
    const selected = setup.accounts.find(item => item.account === account && item.sender.toLowerCase() === email.toLowerCase());
    if (!selected) throw Error('Gmail did not confirm this address. Check the sending account and try again.');
    feedback.dataset.dotSender = selected.account;
    feedback.textContent = 'Gmail connected. Select Connect a Dot over HTTPS to create your invitation.';
    return selected;
  }
  window.addEventListener('hexigrid:rendered', () => {
    const url = new URL(location.href);
    const result = url.searchParams.get('dotSender');
    if (!result || url.hash !== '#connect-dots') return;
    const feedback = document.querySelector('#connectionPageExtras [data-dot-feedback]');
    if (!feedback) return;
    url.searchParams.delete('dotSender');
    history.replaceState(history.state, '', url);
    feedback.textContent = result === 'ready'
      ? 'Check the Gmail sender in Connect a Dot over HTTPS, then create your invitation.'
      : 'Gmail did not connect. Try again and allow sending email on the Google screen.';
  });
  let draft;
  function render() {
    const method = el('Method').value;
    const account = el('Sender').value;
    const watch = method === 'gmail';
    el('MailFields').hidden = !method;
    el('AddSender').hidden = !!account;
    el('RemoveSender').hidden = !account.startsWith('dot-mail-');
    el('OwnerField').hidden = watch;
    el('RecipientLabel').textContent = watch ? 'Gmail inbox connected to this Dot' : 'Dotmail address';
    el('Copy').hidden = !watch;
    el('Help').textContent = watch
      ? 'In ChatGPT, check Plugins → Gmail for the inbox this Dot can read. Enter that address, copy the instructions into its private chat, then save when it confirms the watch. Send a test message here in HexiGrid.'
      : 'Use the same sender as the ChatGPT sign-in email. Find the address in your Dot’s Customize panel under Contact info.';
  }
  async function load(d, selected) {
    const data = await api('/api/chat-email?dot=' + encodeURIComponent(d.id));
    if (d !== draft) return;
    Object.assign(d, data);
    const sender = el('Sender');
    sender.replaceChildren(...data.accounts.map(a => new Option(a.sender, a.account)), new Option('Add Gmail account…', ''));
    const preferred = selected || data.wake?.account;
    if (preferred) sender.value = data.accounts.some(a => a.account === preferred) ? preferred : '';
    el('Method').disabled = false;
    if (!selected) {
      el('Method').value = data.wake?.method || '';
      el('Owner').value = data.wake?.ownerEmail || '';
      el('Recipient').value = data.wake?.recipient || '';
      d.dirty = false;
    }
    render();
    status(!data.available ? 'Gmail is unavailable on this host.' : preferred && !sender.value ? 'Reconnect your sender or turn wake off.' :
      data.wake && data.wake.linkId !== data.linkId ? 'This Link changed. Update the watch and save again.' : '');
  }
  function open(item, error) {
    const linked = item && state.data.agentLinks?.some(l => l.agentId === item.id && l.authorizationStatus === 'connected' &&
      l.identity?.framework?.toLowerCase() === 'dot' && l.purpose !== 'profile-return' && l.capabilities?.includes('messages'));
    el('MailSetup').hidden = !linked;
    draft = null;
    if (!linked) return;
    const d = draft = { id: item.id };
    el('Method').disabled = true;
    el('Method').value = el('NewSender').value = el('Recipient').value = el('Owner').value = '';
    el('Connect').disabled = false;
    render();
    status('Checking connected senders…');
    load(d).then(() => { if (draft === d && error) status(error); }).catch(e => { if (draft === d) status(e.message); });
  }
  function config() {
    const method = el('Method').value;
    if (!method) return null;
    const selected = draft.accounts.find(a => a.account === el('Sender').value);
    if (!selected) throw new Error('Connect or choose a Gmail sender.');
    const recipient = el('Recipient').value.trim().toLowerCase();
    const ownerEmail = el('Owner').value.trim().toLowerCase();
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient)) throw new Error('Enter the Dot’s email address.');
    if (method === 'dotmail' && selected.sender.toLowerCase() !== ownerEmail) throw new Error('Choose the sender that matches the ChatGPT sign-in email.');
    if ((method === 'dotmail') !== /@(?:.*\.)?dotmail\.com$/.test(recipient)) throw new Error('Choose the wake method for this address.');
    return { ...selected, recipient, ownerEmail, method, linkId: draft.linkId };
  }
  el('MailSetup').addEventListener('input', () => { if (draft) draft.dirty = true; });
  el('Sender').onchange = render;
  el('Method').onchange = render;
  el('Copy').onclick = async () => {
    try {
      const d = draft;
      const selected = config();
      const {prompt} = await post({action:'dot-watch-prompt',agentId:d.id,...selected});
      if (draft !== d || JSON.stringify(config()) !== JSON.stringify(selected)) return;
      await navigator.clipboard.writeText(prompt);
      d.copied = JSON.stringify(selected);
      d.dirty = true;
      status('Copied. Paste in the private Dot chat, then save this profile.');
    } catch (e) { status(e.message); }
  };
  el('Connect').onclick = async () => {
    const d = draft;
    if (!d?.id) return;
    el('Connect').disabled = true;
    try {
      const current = () => draft === d && !document.getElementById('agentModal').classList.contains('hidden');
      const account = await connectSender(el('NewSender').value.trim(), current, status, d.id);
      if (account && current()) await load(d,account);
    } catch (e) { if (draft === d) status(e.message); }
    finally { if (draft === d) el('Connect').disabled = false; }
  };
  el('RemoveSender').onclick = async () => {
    const d = draft;
    if (!confirm('Disconnect this Gmail sender and turn off wake for every Dot using it?')) return;
    try {
      await post({ action:'disconnect-dot-sender', account:el('Sender').value });
      if (draft === d) await load(d);
    } catch (e) { if (draft === d) status(e.message); }
  };
  window.hexigridDotMail = { open, connectBeforePairing, dotInviteMail, dotSetupProgress, save(item, payload) {
    if (draft?.id && draft.id === item?.id && draft.dirty) {
      const wake = config();
      const copied = draft.copied === JSON.stringify(wake);
      const sameWatch = ['sender','recipient','account','linkId','method'].every(key => wake?.[key] === draft.wake?.[key]);
      if (wake?.method === 'gmail' && draft.dotRelay && (copied || (sameWatch && draft.wake?.routeVersion === 1))) {
        wake.routeVersion = 1;
      }
      payload.dotWake = wake;
    }
  } };
})();
