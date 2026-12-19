(() => {
  const reports = window.Capacitor?.Plugins?.HexiGridReplyReport ||
    window.Capacitor?.registerPlugin?.('HexiGridReplyReport');
  if (reports) window.openHexiGridReplyReport = () => reports.open();

  // Available before sign-in and after unlocking, including offline.
  function showPrivacy(anchor) {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Privacy and account deletion');
    dialog.style.cssText = 'width:min(43rem,94vw);padding:.75rem;border-radius:1rem;border:1px solid currentColor';
    const close = document.createElement('button');
    close.className = 'secondary-button';
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', () => dialog.close());
    const frame = document.createElement('iframe');
    frame.title = 'HexiGrid Android privacy policy and account deletion';
    frame.style.cssText = 'display:block;width:100%;height:72dvh;border:0';
    frame.src = '/privacy.html' + anchor;
    dialog.append(close, frame);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  for (const [selector, anchor, title] of [
    ['#authFeedback', '', 'Privacy and account deletion'],
    ['#settingsProfile .provider-actions', '', 'Privacy'],
    ['#settingsProfile .provider-actions', '#delete-account', 'Request account deletion']
  ]) {
    const parent = document.querySelector(selector);
    if (!parent) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost-button';
    button.textContent = title;
    button.addEventListener('click', () => showPrivacy(anchor));
    if (selector === '#authFeedback') parent.after(button);
    else parent.append(button);
  }
  const actions = document.querySelector('#settingsProfile .provider-actions');
  if (actions && reports) {
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'ghost-button';
    report.textContent = 'Report AI content';
    report.addEventListener('click', () => reports.open().catch(() => {
      report.textContent = 'Report unavailable. Try again';
    }));
    actions.append(report);
  }
})();
