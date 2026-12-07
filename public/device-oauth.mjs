const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';

export function createDeviceSignIn({ name, verificationOrigin, requestCode, requestToken, authorize }) {
  let current;
  return {
    async start(owner, providerId, clientId) {
      if (current && Date.now() < current.expiresAt) throw new Error(`Finish or cancel the current ${name} sign-in first.`);
      const attempt = { owner, providerId, clientId, id: crypto.randomUUID(), expiresAt: Date.now() + 15_000 };
      current = attempt;
      try {
        const response = await requestCode(clientId);
        if (!response.ok) throw new Error(`${name} could not start sign-in (HTTP ${response.status}).`);
        const info = await response.json();
        const url = new URL(info.verification_uri_complete || info.verification_uri);
        if (current !== attempt || url.origin !== verificationOrigin || url.username || url.password ||
            typeof info.device_code !== 'string' || !info.device_code || !/^[A-Za-z0-9-]{3,24}$/.test(info.user_code) ||
            !Number.isFinite(info.expires_in) || info.expires_in <= 0) throw new Error(`${name} returned an invalid sign-in request.`);
        const interval = Math.max(5, Number(info.interval) || 5) * 1000;
        Object.assign(attempt, { deviceCode: info.device_code, expiresAt: Date.now() + Math.min(1800, info.expires_in) * 1000, interval, nextPoll: Date.now() + interval });
        return { id: attempt.id, url: url.href, code: info.user_code, expiresAt: attempt.expiresAt };
      } catch (error) { if (current === attempt) current = undefined; throw error; }
    },
    cancel(owner, id) {
      if (current?.owner === owner && (!id || current.id === id)) current = undefined;
      return { cancelled: true };
    },
    async poll(owner, id, save) {
      const attempt = current;
      const assertActive = () => {
        if (!attempt || current !== attempt || attempt.owner !== owner || attempt.id !== id || Date.now() >= attempt.expiresAt) {
          throw new Error(`This ${name} sign-in expired or was cancelled. Start again.`);
        }
      };
      assertActive();
      if (attempt.polling || Date.now() < attempt.nextPoll) return { pending: true };
      attempt.polling = true;
      let finished = false;
      try {
        const response = await requestToken(attempt.clientId, { grant_type: deviceGrant, device_code: attempt.deviceCode });
        const tokens = await response.json().catch(() => ({}));
        assertActive();
        if (!response.ok && ['authorization_pending', 'slow_down'].includes(tokens.error)) {
          if (tokens.error === 'slow_down') attempt.interval += 5_000;
          return { pending: true };
        }
        finished = true;
        if (!response.ok) throw new Error(`${name} sign-in was declined, expired, or unavailable.`);
        const { provider, credential } = await authorize(tokens, attempt.clientId, attempt.providerId);
        assertActive();
        return { provider: await save(provider, credential, assertActive) };
      } finally {
        attempt.polling = false;
        attempt.nextPoll = Date.now() + attempt.interval;
        if (finished && current === attempt) current = undefined;
      }
    }
  };
}
