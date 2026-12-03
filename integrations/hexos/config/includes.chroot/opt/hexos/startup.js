(() => {
  if (location.hash !== '#lock') return;
  const loader = document.getElementById('bootLoader');
  const style = document.createElement('style');
  style.textContent = `
    .hexos-lock .center { display:none }
    .hexos-lock #status { visibility:hidden }
    .hexos-lock .boot-hologram { top:28%;width:min(48vmin,540px);height:min(48vmin,540px) }
    .hexos-lock .boot-wordmark { top:45%;width:min(68vw,420px);height:min(14vh,122px) }
    .hexos-lock .lock-stage { position:absolute;z-index:5;left:50%;top:55%;transform:translateX(-50%);
      width:min(390px,calc(100vw - 32px));max-height:calc(45vh - 16px);overflow:auto;text-align:center }
    .hexos-lock .lock-stage:has(form) { padding:16px;border-radius:18px;border:1px solid rgb(var(--text) / .18);
      background:linear-gradient(155deg,rgb(var(--bg-mid) / .92),rgb(var(--bg-edge) / .83));
      box-shadow:inset 0 1px rgb(var(--text) / .08),0 16px 50px rgb(0 0 0 / .26) }
    .lock-stage h1,.lock-stage p { margin:0 0 8px }
    .lock-stage h1 { font-size:clamp(18px,3.8vh,26px);font-weight:500 }
    .lock-stage p { color:rgb(var(--mist)) }
    .lock-stage time { display:block;font-size:clamp(32px,8vh,68px);font-weight:300;line-height:1.1 }
    .lock-stage form,.lock-stage label { display:grid;gap:8px;text-align:left }
    .lock-stage input,.lock-stage select { min-width:0;width:100%;min-height:40px;padding:7px 10px;border-radius:9px;
      background:rgb(var(--bg-edge));color:rgb(var(--text));border:1px solid rgb(var(--mist) / .3);font:inherit }
    .lock-stage input:focus,.lock-stage select:focus { outline:2px solid rgb(var(--btn-hi) / .65);outline-offset:1px }
    .lock-stage .lock-actions { display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap }
    .lock-stage button { min-height:40px;padding:6px 19px;border-radius:999px;color:rgb(var(--text));cursor:pointer;
      background:linear-gradient(130deg,rgb(var(--btn) / .16),rgb(var(--accent) / .18));border:1px solid rgb(var(--btn-hi) / .55) }
    .lock-stage button:disabled { opacity:.55;cursor:wait }
    .lock-stage [role=alert]:empty { display:none }
    .lock-stage [role=alert] { color:#ffc4d2 }
    .hexos-lock.provisioning .boot-hologram { top:19%;width:32vmin;height:32vmin }
    .hexos-lock.provisioning .boot-wordmark { top:33%;height:12vh }
    .hexos-lock.provisioning .lock-stage { top:41%;max-height:calc(59vh - 16px) }
  `;
  document.head.append(style);
  loader.classList.add('hexos-lock');
  loader.removeAttribute('role');
  loader.removeAttribute('aria-live');
  loader.setAttribute('aria-label', 'HexOS lock screen');
  const stage = document.createElement('section');
  stage.className = 'lock-stage';
  loader.append(stage);
  const post = data => window.webkit.messageHandlers.hexosStartup.postMessage(JSON.stringify(data));
  let accounts = [], setup = false, stageName = '', promptActive = false;
  function lock() {
    stageName = 'lock';
    promptActive = false;
    loader.classList.remove('provisioning');
    stage.innerHTML = '<time></time><p class="lock-date"></p><button type="button">Sign in</button>';
    const button = stage.querySelector('button');
    button.textContent = setup ? 'Get started' : 'Sign in';
    button.addEventListener('click', showSignIn);
    button.focus();
    updateClock();
  }
  function updateClock() {
    if (stageName !== 'lock') return;
    const now = new Date();
    const clock = stage.querySelector('time');
    const displayTime = now.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    if (clock.textContent === displayTime) return;
    clock.textContent = displayTime;
    stage.querySelector('.lock-date').textContent = now.toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' });
  }
  function showSignIn() {
    stageName = 'signin';
    loader.classList.toggle('provisioning', setup);
    stage.innerHTML = setup
      ? '<h1>Set up HexOS</h1><p>Create your local account.</p><form><label>Username<input id="lock-user" required maxlength="31" autocomplete="username" pattern="[a-z][a-z0-9_\\-]{0,30}"></label><label>Password<input id="lock-secret" type="password" required autocomplete="new-password"></label><label>Confirm password<input id="lock-confirm" type="password" required autocomplete="new-password"></label><p role="alert"></p><div class="lock-actions"><button type="button">Back</button><button>Create account</button></div></form>'
      : '<h1>Sign in to HexOS</h1><form><label>Account<select id="lock-user" required></select></label><label id="lock-caption">Password<input id="lock-secret" type="password" required autocomplete="current-password"></label><p role="alert"></p><div class="lock-actions"><button type="button">Back</button><button>Sign in</button></div></form>';
    const user = stage.querySelector('#lock-user');
    const secret = stage.querySelector('#lock-secret');
    const form = stage.querySelector('form');
    if (!setup) {
      for (const account of accounts) user.add(new Option(account.label, account.name, false, account.selected));
    }
    stage.querySelector('button[type=button]').addEventListener('click', () => {
      if (promptActive) post({action:'cancel'});
      lock();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = secret.value;
      if (setup && value !== stage.querySelector('#lock-confirm').value) {
        showError('Passwords do not match.');
        return;
      }
      form.querySelector('button:not([type])').disabled = true;
      secret.value = '';
      if (setup) stage.querySelector('#lock-confirm').value = '';
      post({ action: setup ? 'create' : promptActive ? 'respond' : 'sign-in', user:user.value, value });
    });
    (setup ? user : secret).focus();
  }
  function showError(message) {
    if (stageName !== 'signin') return;
    stage.querySelector('[role=alert]').textContent = message;
    stage.querySelector('button:not([type])').disabled = false;
    stage.querySelector('#lock-secret').focus();
  }
  window.HexOSStartup = {
    show(users, firstSetup, fromSetup = false) {
      accounts = users;
      setup = firstSetup;
      if (fromSetup) showSignIn();
      else lock();
    },
    prompt(message, secret) {
      if (stageName !== 'signin') return;
      promptActive = true;
      stage.querySelector('#lock-user').disabled = true;
      const field = stage.querySelector('#lock-secret');
      field.type = secret ? 'password' : 'text';
      field.previousSibling.textContent = message;
      showError('');
    },
    failed(message) {
      promptActive = false;
      if (stageName === 'signin' && !setup) {
        stage.querySelector('#lock-user').disabled = false;
        const field = stage.querySelector('#lock-secret');
        field.type = 'password';
        field.previousSibling.textContent = 'Password';
      }
      showError(message);
    },
  };
  setInterval(updateClock, 1000);
})();
