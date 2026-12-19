// Only a rejected initial HTTP request can be retried. Stream failures and quota
// responses may represent work already performed and must never be replayed.
export function canRenewAccount(error) {
  return error?.code === 'OAUTH_ACCESS_REJECTED' && error.status === 401;
}

export async function withAccountRecovery({ access, recover, assertCurrent, check, signal }, send) {
  signal?.throwIfAborted();
  assertCurrent();
  try { return await send(access); }
  catch (error) {
    if (!recover || typeof check !== 'function' || !canRenewAccount(error)) throw error;
    signal?.throwIfAborted();
    await check();
    signal?.throwIfAborted();
    const next = await recover();
    signal?.throwIfAborted();
    await check();
    signal?.throwIfAborted();
    assertCurrent();
    if (!next || next === access) throw error;
    return send(next);
  }
}

export function createOAuthSessions({ read, write, remove, refresh, revoke, label, catalog, sameWorkspace }) {
  const pending = new Map();
  const generations = new Map();
  function change(id, action) {
    generations.delete(id);
    return serialize(id, async () => {
      generations.delete(id);
      return action();
    });
  }
  function serialize(id, action) {
    const task = (pending.get(id) || Promise.resolve()).catch(() => {}).then(action);
    pending.set(id, task);
    return task.finally(() => { if (pending.get(id) === task) pending.delete(id); });
  }
  function use(id, select, options, rejected) {
    return serialize(id, async () => {
      const stored = await read(id);
      if (!stored) throw new Error(`Connect this ${label} account on this device.`);
      const current = JSON.parse(stored);
      if (rejected && (rejected.generation !== generations.get(id) ||
          rejected.subject !== current.subject || rejected.clientId !== current.clientId ||
          rejected.workspaceRef !== current.workspaceRef)) {
        throw new Error(`The saved ${label} connection changed. Send the message again.`);
      }
      const updated = await refresh(current, rejected ? { force: current.accessToken === rejected.access } : options);
      if (updated !== current) await write(id, JSON.stringify(updated));
      return select(updated);
    });
  }
  return Object.freeze({
    add: (id, session) => change(id, async () => {
      if (await read(id)) throw new Error(`This ${label} connection already exists.`);
      await write(id, JSON.stringify(session));
    }),
    discard: id => change(id, () => remove(id)),
    forget: (id, commit) => change(id, async () => {
      const saved = await read(id);
      if (saved) await remove(id);
      try { return await commit(); }
      catch (error) {
        if (saved) await write(id, saved);
        throw error;
      }
    }),
    registration: id => serialize(id, async () => {
      const saved = await read(id);
      if (!saved) throw new Error(`This device has no saved ${label} authorization to reconnect.`);
      const { clientId, subject, useInstallationId, workspaceRef, chatGPTWorkspaceKey, plan, planReportedAt } = JSON.parse(saved);
      return { clientId, subject, useInstallationId, workspaceRef, chatGPTWorkspaceKey, plan, planReportedAt };
    }),
    replace: (id, session) => change(id, async () => {
      const stored = await read(id);
      const current = stored && JSON.parse(stored);
      if (current?.clientId !== session.clientId || current?.subject !== session.subject || (current?.workspaceRef && current.workspaceRef !== session.workspaceRef)) {
        throw new Error(`The saved ${label} connection changed. Start sign-in again.`);
      }
      await write(id, JSON.stringify(session));
    }),
    authorize: (id, session, commit) => change(id, async () => {
      const saved = await read(id);
      if (saved) {
        const previous = JSON.parse(saved);
        if (previous.subject !== session.subject) throw new Error(`The saved ${label} account changed.`);
        if (sameWorkspace && !sameWorkspace(previous, session)) throw new Error(`The saved ${label} workspace changed. Sign in again.`);
      }
      await write(id, JSON.stringify(session));
      try { return await commit?.(); }
      catch (error) {
        if (saved) await write(id, saved);
        else await remove(id);
        throw error;
      }
    }),
    access: id => use(id, session => session.accessToken),
    forRequest(id) {
      return use(id, session => {
        const generation = generations.get(id) || Symbol();
        generations.set(id, generation);
        const { accessToken: access, subject, clientId, workspaceRef } = session;
        const assertCurrent = () => {
          if (generation !== generations.get(id)) throw new Error(`The saved ${label} connection changed. Send the message again.`);
        };
        const rejected = { access, generation, subject, clientId, workspaceRef };
        return { access, assertCurrent, recover: () => use(id, value => value.accessToken, undefined, rejected) };
      });
    },
    ...(catalog ? { catalog: (id, options) => use(id, catalog, options) } : {}),
    disconnect: id => change(id, async () => {
      const stored = await read(id);
      const revoked = !stored || await revoke(JSON.parse(stored)).catch(() => false);
      await remove(id);
      return revoked;
    })
  });
}
