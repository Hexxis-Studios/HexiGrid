(() => {
  const plugin = window.Capacitor?.Plugins?.HexiCallSession || window.Capacitor?.registerPlugin?.('HexiCallSession');
  if (!plugin) return;
  let sessionId = '';
  let active = false;
  let muted = true;
  let revision = 0;
  let starting;
  const dispatch = event => window.dispatchEvent(new CustomEvent('hexigrid:android-call-action', { detail: event }));
  Promise.resolve(plugin.addListener('callAction', event => {
    if (!sessionId || event.sessionId !== sessionId) return;
    revision++;
    if (event.action === 'end') { sessionId = ''; active = false; muted = true; }
    else if (event.action === 'mute') { active = true; muted = event.muted === true; }
    dispatch(event);
  })).catch(() => {});
  const state = () => ({ active, muted, sessionId });
  const start = ({ sessionId: id, agentName, muted: nextMuted = false } = {}) => {
    if (starting?.id === id) return starting.promise;
    if (active && sessionId === id) return Promise.resolve(state());
    sessionId = id;
    active = false;
    muted = nextMuted === true;
    const current = ++revision;
    const promise = plugin.start({ sessionId: id, agentName: String(agentName || 'Agent').slice(0, 80), muted }).then(result => {
      if (sessionId === id) {
        active = result?.active === true && result.sessionId === id;
        if (active && current === revision) muted = result.muted === true;
      }
      return { ...result, ...state() };
    }).finally(() => { if (starting?.promise === promise) starting = undefined; });
    starting = { id, promise };
    return promise;
  };
  const update = async ({ sessionId: id, agentName, muted: nextMuted } = {}) => {
    if (sessionId !== id) return state();
    return plugin.update({ sessionId: id, agentName: String(agentName || 'Agent').slice(0, 80), muted: nextMuted === true });
  };
  const stop = async ({ sessionId: id = sessionId } = {}) => {
    if (!id || id === sessionId) { revision++; sessionId = ''; active = false; muted = true; }
    if (!id || starting?.id === id) starting = undefined;
    return plugin.stop({ sessionId: id });
  };
  const status = async () => {
    const current = revision;
    const result = await plugin.status();
    if (current === revision) {
      active = result?.active === true && Boolean(result.sessionId);
      sessionId = active ? result.sessionId : '';
      muted = active ? result.muted === true : true;
    }
    return { ...result, ...state() };
  };
  window.HexiGridAndroidCall = Object.freeze({ start, update, stop, status, isActive: id => active && (!id || id === sessionId), isMuted: () => muted });
})();
