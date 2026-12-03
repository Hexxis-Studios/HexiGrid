(() => {
  const plugin = window.Capacitor?.Plugins?.HexiCallSession || window.Capacitor?.registerPlugin?.('HexiCallSession');
  if (!plugin) return;
  let active = false;
  let muted = false;
  const dispatch = event => window.dispatchEvent(new CustomEvent('hexigrid:android-call-action', { detail: event }));
  Promise.resolve(plugin.addListener('callAction', event => {
    if (event.action === 'end') { active = false; muted = true; }
    else if (event.action === 'mute') muted = event.muted === true;
    dispatch(event);
  })).catch(() => {});
  const start = async ({ agentName, muted: nextMuted = false } = {}) => {
    const result = await plugin.start({ agentName: String(agentName || 'Agent').slice(0, 80), muted: nextMuted === true });
    active = result?.active === true;
    muted = result?.muted === true;
    return { ...result };
  };
  const update = async ({ agentName, muted: nextMuted } = {}) => {
    const result = await plugin.update({ agentName: String(agentName || 'Agent').slice(0, 80), muted: nextMuted === true });
    active = result?.active === true;
    muted = result?.muted === true;
    return { ...result };
  };
  const stop = async () => {
    active = false;
    muted = true;
    return plugin.stop();
  };
  const status = async () => {
    const result = await plugin.status();
    active = result?.active === true;
    muted = result?.muted === true;
    return { ...result };
  };
  window.HexiGridAndroidCall = Object.freeze({ start, update, stop, status, isActive: () => active, isMuted: () => muted });
  window.addEventListener('beforeunload', () => { if (active) void stop().catch(() => {}); }, { once: true });
})();
