(() => {
  if (document.documentElement.classList.contains('hexispace-live-embed')) {
    document.body.classList.remove('booting');
    window.hexigridBoot = { complete() {}, dismissForAuth() {} };
    return;
  }

  const loader = document.querySelector('#bootLoader');
  if (!loader) {
    document.body.classList.remove('booting');
    window.hexigridBoot = { complete() {}, dismissForAuth() {} };
    return;
  }

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fadeDuration = reducedMotion ? 0 : 200;
  let finished = false;
  let fallbackTimer = 0;
  let pending = 0;
  let completionRequested = false;
  let resolveReveal;
  const revealed = new Promise(resolve => { resolveReveal = resolve; });

  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(fallbackTimer);
    loader.setAttribute('aria-busy', 'false');
    loader.setAttribute('aria-label', 'Opening HexiGrid');
    loader.classList.add('leaving');

    const revealApp = () => {
      document.body.classList.remove('booting');
      resolveReveal();
      setTimeout(() => loader.remove(), fadeDuration + 40);
    };

    if (reducedMotion) revealApp();
    else setTimeout(revealApp, fadeDuration);
  }

  function complete() {
    completionRequested = true;
    if (!pending) finish();
  }
  function hold() {
    if (finished) return () => {};
    pending++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      pending--;
      if (!pending && completionRequested) finish();
    };
  }
  function dismissForAuth() {
    finish();
    return revealed;
  }
  window.hexigridBoot = Object.freeze({ complete, hold, dismissForAuth });
  fallbackTimer = setTimeout(finish, 8000);
})();
