import { randomUUID } from 'node:crypto';

// Requests belong to one open desktop tab. Losing the tab cancels its
// requests. Neither a reconnect nor a lost reply replays a browser action.
import { resourceCoordinator } from './resource-coordinator.mjs';
export function desktopWorkbench(timeoutMs = 8000) {
  const clients = new Map();
  const pending = new Map();
  function attach(id, send, authorized, sessionId, browser = false, inference = false) {
    const client = { id, send, authorized, sessionId, browser, inference };
    if (clients.has(id)) throw new Error('Desktop already connected.');
    clients.set(id, client);
    return () => {
      if (clients.get(id) === client) clients.delete(id);
      for (const job of pending.values()) if (job.client === client) job.fail(new Error('Desktop disconnected.'));
    };
  }
  function run(tool, input, authorize, signal) {
    authorize();
    const browser = tool.startsWith('browser.');
    if (tool === 'device.sessions' || tool === 'browser.sessions') {
      return [...clients.values()].filter(c => (!browser || c.browser) && c.authorized()).map(c => ({ id: c.id }));
    }
    const client = clients.get(input.device);
    if (browser && !client?.browser) throw new Error('Open HexiGrid for desktop and read browser.sessions again.');
    if (!client?.authorized()) throw new Error('Open the HexiGrid desktop and read device.sessions again.');
    if (pending.size >= 32) throw new Error('Desktop is busy. Try again after the pending actions finish.');
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      let claimed = false;
      const abort = () => {
        if (claimed) { try { client.send('cancel-'+id); } catch {} }
        fail(Error('Independent work stopped.'));
      };
      const clear = () => { clearTimeout(timer); signal?.removeEventListener('abort',abort); pending.delete(id); };
      const fail = error => { clear(); reject(error); };
      const timer = setTimeout(() => fail(new Error(claimed ? 'Desktop did not confirm completion. Inspect before retrying.' : 'Desktop did not claim the action.')), tool === 'internal.inference' ? 120000 : timeoutMs);
      pending.set(id, { client, fail, handle(stage, body) {
        if (!client.authorized()) throw new Error('Desktop session ended.');
        try { authorize(); } catch (error) { fail(error); throw error; }
        if (stage === 'claim' && !claimed) { claimed = true; return { tool, input }; }
        if (stage !== 'result' || !claimed) throw new Error('Desktop action is no longer available.');
        if (body.error) fail(new Error(String(body.error).slice(0, 240)));
        else { clear(); resolve(body.result); }
        return { ok: true };
      } });
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort',abort,{once:true});
      try { client.send(id); } catch (error) { fail(error); }
    });
  }
  const exclusive = resourceCoordinator();
  return { attach,
    inferenceDevice() { return [...clients.values()].find(c=>c.inference && c.authorized())?.id; },
    infer(input,authorize,signal) {
      if (!clients.get(input.device)?.inference) throw Error('Open the signed-in desktop to run this model.');
      return run('internal.inference',input,authorize,signal);
    },
    run(tool,input,authorize) {
    if (tool === 'internal.inference') throw Error('Internal inference is unavailable to tools.');
    if (tool.endsWith('.sessions')) return run(tool,input,authorize);
    const current = clients.get(input.device);
    const key = JSON.stringify([input.device,tool.startsWith('browser.') ? input.actor : null]);
    return exclusive(key, () => {
      if (current !== clients.get(input.device)) throw Error('Desktop session changed.');
      return run(tool,input,authorize);
    });
  }, handle(device, id, stage, body, sessionId) {
    const job = pending.get(id);
    if (!job || job.client.id !== device || job.client.sessionId !== sessionId) throw new Error('Unknown desktop action.');
    return job.handle(stage, body);
  } };
}
