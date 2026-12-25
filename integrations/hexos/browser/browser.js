(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const THEME = {
    Aurora: '#9670ff', Ember: '#ff5a6e', Nebula: '#ff5ad2',
    Verdant: '#19c2a0', Glacier: '#8fa3c7', Sunset: '#7a5cff',
  };
  // Browser chrome also ships inside the offline VM. The palette parity test checks these against public/themes.css.
  const WORKSPACE_THEMES = {
    'system-dark': ['Dark', '#111318', '#15181e', '#191d24', '#f7f8fa', '#b1b7c2', '#8fa5ff', '#66d6bd'],
    'system-light': ['Light', '#f4f6f8', '#ffffff', '#ffffff', '#17202a', '#52606e', '#435fc2', '#087d6c'],
    'aurora-dark': ['Prism', '#101017', '#15151f', '#1b1b28', '#f5f4fa', '#b9b8c7', '#b7a0ff', '#67ddce'],
    'aurora-light': ['Parchment', '#f4f1eb', '#fbf9f5', '#fffdfa', '#292630', '#5e5a66', '#6b56b3', '#0e7c70'],
    'ember-dark': ['Ember', '#150c0a', '#241511', '#1f120e', '#f5e3d7', '#cfac96', '#fb923c', '#fbbf24'],
    'sakura-light': ['Sakura', '#fbeff3', '#fef4f8', '#fff7fa', '#33202b', '#6e4e5d', '#a61e5d', '#7435a7'],
    'moss-light': ['Moss', '#edf1e7', '#f2f5ec', '#f6f8f1', '#222b1f', '#535f4b', '#3f6b3a', '#0f6b60'],
    'storybook-light': ['Storybook', '#eee3c9', '#f8eed8', '#fff8e9', '#442c1d', '#6e5039', '#895519', '#774637'],
    'christmas-dark': ['Christmas', '#081918', '#0c2421', '#102c28', '#fffaf0', '#bfd2c8', '#ffcf79', '#7de3b5'],
  };
  let workspaceTheme;
  const SYSTEM_THEME_TOKENS = { aTop: 'at', aMid: 'am', aRim: 'ar', btn: 'btn', accent: 'acc',
    text: 'tx', mist: 'ms', bgEdge: 'bg-e', bgMid: 'bg-m', bgCore: 'bg-c' };
  const query = new URLSearchParams(location.search);
  const embedded = query.get('embedded') === '1';
  const phone = window.HexOSAndroid;
  if (phone) {
    document.documentElement.dataset.android = 'true';
    workspaceTheme = query.get('theme');
    $('#closeWindow').setAttribute('aria-label', 'Close browser');
    $('#closeWindow').title = 'Close browser';
    $('#newTabQuery').enterKeyHint = $('#urlbar').enterKeyHint = 'go';
    $('#urlbar').autocapitalize = $('#newTabQuery').autocapitalize = 'none';
    $('#urlbar').addEventListener('focus', () => elements.urlbar.select());
  }
  const PARTITION = (embedded && query.get('partition')) || `persist:hexos-${query.get('profile') || 'default'}`;
  if (embedded) document.documentElement.dataset.embedded = 'true';
  const KEYS = {
    settings: 'hexos-browser.settings.v1', bookmarks: 'hexos-browser.bookmarks.v1',
    shortcuts: 'hexos-browser.shortcuts.v1', history: 'hexos-browser.history.v1',
    tabs: 'hexos-browser.tabs.v1', closed: 'hexos-browser.closed.v1', downloads: 'hexos-browser.downloads.v1',
    bookmarkTombstones: 'hexos-browser.bookmark-tombstones.v1',
  };
  if (phone) {
    // Keep personal and in-chat tabs distinct within an Android workspace.
    const scope = query.get('window') === 'work' ? 'work' : 'chat.' + query.get('room');
    for (const key of ['tabs', 'closed', 'history']) KEYS[key] += '.' + scope;
  }
  const LEGACY_DEMO_LINKS = [
    { title: 'Gmail', url: 'https://mail.google.com', icon: 'M', color: '#ea4335' },
    { title: 'Google', url: 'https://www.google.com', icon: 'G', color: '#4285f4' },
    { title: 'Drive', url: 'https://drive.google.com', icon: 'D', color: '#34a853' },
    { title: 'YouTube', url: 'https://www.youtube.com', icon: '▶', color: '#ff0000' },
  ];
  const PREVIEW_RECENTS = [
    ['r-gmail', 'Inbox (12) – Gmail', 'https://mail.google.com/mail/u/0/#inbox'],
    ['r-search', 'hexos browser custom linux – Google Search', 'https://google.com/search?q=hexos+browser+custom+linux'],
    ['r-electron', 'electron/electron: Build cross-platform apps', 'https://github.com/electron/electron'],
  ];
  const read = (key, fallback) => {
    try { const value = JSON.parse(localStorage.getItem(KEYS[key])); return value ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => { try { localStorage.setItem(KEYS[key], JSON.stringify(value)); } catch { toast('Browser data could not be saved in this profile.'); } };
  function userLinks(key) {
    const saved = read(key, []);
    if (!Array.isArray(saved)) return [];
    const links = saved.filter(item => item?.id || item?.updatedAt || !LEGACY_DEMO_LINKS.some(example =>
      Object.keys(example).every(field => item?.[field] === example[field])));
    if (links.length !== saved.length) write(key, links);
    return links;
  }
  function userVisits(key) {
    const saved = read(key, []);
    if (!Array.isArray(saved)) return [];
    const visits = saved.filter(item => item && typeof item.url === 'string' && !PREVIEW_RECENTS.some(([id, title, url]) =>
      item.id === id && item.title === title && bookmarkAddress(item.url) === url));
    if (visits.length !== saved.length) write(key, visits);
    return visits;
  }
  const state = {
    settings: { search: 'Google', startPage: 'newtab', restoreSession: false, barPosition: 'follow', theme: 'Follow HexOS', addressPill: true,
      newTabSearch: true, showBookmarks: true, showShortcuts: true, showRecents: true, showHome: false,
      compactTabs: false, glass: true, suggestions: true, ...(read('settings', {})) },
    bookmarks: [], shortcuts: [],
    history: [], closed: [], downloads: read('downloads', []),
    bookmarkTombstones: read('bookmarkTombstones', []),
    tabs: [], active: null, lastSite: null, profile: null, profileList: [], tabContext: null, findOrdinal: 0, zoom: 1,
  };
  const elements = {
    win: $('#win'), tabs: $('#tabs'), views: $$('[data-view]'), webviews: $('#webviews'),
    urlbar: $('#urlbar'), back: $('#back'), forward: $('#forward'), reload: $('#reload'), loading: $('#loadingBar'),
    profileMenu: $('#profileMenu'), menu: $('#menu'), tabMenu: $('#tabMenu'), toast: $('#toast'),
  };
  document.body.append(elements.profileMenu, elements.menu, elements.tabMenu);
  let toastTimer = 0;
  let paintedTabs = '';
  state.bookmarks = userLinks('bookmarks');
  state.shortcuts = userLinks('shortcuts');
  state.history = userVisits('history');
  state.closed = userVisits('closed');

  function toast(message) {
    elements.toast.textContent = String(message || '');
    elements.toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elements.toast.classList.remove('on'), 2600);
  }
  function pageNameFor(url) {
    return url === 'hexos://history' ? 'history' : url === 'hexos://downloads' ? 'downloads' : url === 'hexos://bookmarks' ? 'bookmarks' : url === 'hexos://passwords' ? 'passwords' : url === 'hexos://settings' ? 'settings' : url === 'hexos://newtab' ? 'newtab' : 'site';
  }
  function currentTab() { return state.tabs.find(tab => tab.id === state.active) || null; }
  // Android renders each website in its own native WebView behind this trusted
  // interface. Only the bundled browser can send navigation and layout events.
  function phoneCommand(action, args) {
    phone.postMessage(JSON.stringify({ action, ...args }));
  }
  let lastLayout;
  function updatePhonePage() {
    const tab = currentTab();
    const rect = elements.webviews.getBoundingClientRect();
    const popup = document.querySelector('.pop.open,dialog[open],#addressSuggestions:not([hidden])');
    const find = $('#findBar');
    const offset = find.hidden ? 0 : find.offsetHeight;
    const layout = { id: tab?.native ? tab.id : '', blocked: !!popup, viewport: [innerWidth, innerHeight],
      left: rect.left, top: rect.top + offset, width: rect.width, height: Math.max(0, rect.height - offset), scale: devicePixelRatio };
    const key = JSON.stringify(layout);
    if (lastLayout !== key) { lastLayout = key; phoneCommand('layout', layout); }
    $('#menuFind').hidden = !tab?.native;
    $('.zoom-row').hidden = !tab?.native;
  }
  function phoneBack() {
    const dialog = $('dialog[open]');
    if (dialog) dialog.querySelector('button[type="button"]')?.click();
    else if ($('.pop.open')) hidePopups();
    else if (!$('#findBar').hidden) toggleFind();
    else if (!suggestions.hidden) { clearSuggestions(); elements.urlbar.blur(); }
    else if (currentTab()?.native?.back) phoneCommand('back', { id: state.active });
    else if (currentTab()?.native) navigate('hexos://newtab');
    else if (currentTab()?.url !== 'hexos://newtab' && state.tabs.length > 1) closeTab(state.active);
    else closeBrowserWindow();
  }
  function setupPhone() {
    const find = el('button', 'pi', 'Find in page');
    find.id = 'menuFind';
    find.onclick = () => { hidePopups(); toggleFind(); };
    $('#menuBookmark').after(find);
    new ResizeObserver(updatePhonePage).observe(elements.webviews);
    const popupChange = new MutationObserver(updatePhonePage);
    for (const popup of [elements.menu, elements.profileMenu, elements.tabMenu, suggestions, $('#findBar')]) {
      popupChange.observe(popup, { attributes: true, attributeFilter: ['hidden'] });
    }
    popupChange.observe(document.body, { childList: true });
    window.addEventListener('resize', updatePhonePage);
    window.addEventListener('storage', ({ key, newValue }) => {
      if (!newValue) return;
      if (key === KEYS.bookmarks) { state.bookmarks = userLinks('bookmarks'); paintBookmarks(); }
      if (key === KEYS.shortcuts) { state.shortcuts = userLinks('shortcuts'); paintShortcuts(); }
      if (key === KEYS.settings) { Object.assign(state.settings, read('settings', {})); applyAppearance(); }
    });
    phone.onmessage = event => {
      const info = JSON.parse(event.data);
      if (info.action === 'back') return phoneBack();
      if (info.action === 'theme') { workspaceTheme = info.theme; applyAppearance(); return; }
      if (info.action === 'error') { toast(info.text); return; }
      const tab = state.tabs.find(row => row.id === info.id);
      if (!tab?.native) return;
      if (info.action === 'open') {
        const target = webAddress(info.url);
        if (target && tab.id === state.active) openTab(target);
        return;
      }
      if (info.action === 'find') {
        if (tab.id === state.active && !findTimer && $('#findQuery').value && !$('#findBar').hidden)
          $('#findCount').textContent = info.count ? (info.match + 1) + ' of ' + info.count : 'No matches';
        return;
      }
      if (info.action !== 'page') return;
      tab.ready = true;
      tab.native = { back: info.back, forward: info.forward };
      tab.url = webAddress(info.url) || tab.url;
      tab.title = info.title || new URL(tab.url).hostname;
      tab.loading = info.loading;
      tab.failed = info.failed;
      if (!tab.loading) {
        if (!tab.failed && !tab.restoring && info.visit) addHistory(tab.url, tab.title);
        tab.restoring = false;
        persistTabs();
      }
      if (tab.id === state.active) syncActive();
      else paintTabs();
    };
  }
  function publishGuest() {
    if (phone) return updatePhonePage();
    if (!state.profile?.offscreen) return;
    const tab = currentTab();
    if (!tab?.ready || !tab.webview) { window.hexosBrowser.embeddedGuest(null); return; }
    try { window.hexosBrowser.embeddedGuest(tab.webview.getWebContentsId(), tab.webview.getBoundingClientRect().toJSON()); }
    catch { window.hexosBrowser.embeddedGuest(null); }
  }
  function webAddress(value) {
    try {
      const url = new URL(value);
      if (typeof phone !== 'undefined' && phone && (url.protocol !== 'https:' || !url.hostname.replace(/\.+$/, '').includes('.')
        || /(?:^|\.)(?:local|localhost|invalid)\.*$|^[0-9.]+$|^\[/i.test(url.hostname))) return '';
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }
  function externalUrl(input) {
    const value = String(input || '').trim();
    if (!value) return '';
    const mobile = typeof phone !== 'undefined' && phone;
    if (mobile) {
      const domainWithPort = /^[\w.-]+\.[\w-]+:\d+(?:\/|$)/.test(value);
      const scheme = /^[a-z][\w+.-]*:/i.test(value) && !/^https:\/\//i.test(value);
      if ((scheme && !domainWithPort) || /^[/\\]|^[^/]*@|\\|^localhost(?:[/:]|$)/i.test(value)) {
        toast('Enter an HTTPS website or search words.');
        return '';
      }
    }
    const explicit = /^https?:\/\//i.test(value);
    if (/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)) return webAddress(`http://${value}`);
    if (explicit || /^[^\s/]+\.[^\s/]+(?::\d+)?(?:\/.*)?$/.test(value)) {
      const address = webAddress(explicit ? value : 'https://' + value);
      if (!address && mobile) toast('Enter a public HTTPS website.');
      return address;
    }
    const engine = state.settings.search || 'Google';
    const base = engine === 'Bing' ? 'https://www.bing.com/search?q=' : engine === 'DuckDuckGo' ? 'https://duckduckgo.com/?q=' : 'https://www.google.com/search?q=';
    return base + encodeURIComponent(value);
  }
  function persistTabs() {
    write('tabs', state.tabs.filter(tab => !tab.partition).map(tab => ({ id: tab.id, url: tab.url, title: tab.title, pinned: !!tab.pinned, active: tab.id === state.active })).slice(-30));
  }
  function createWebview(tab) {
    if (tab.webview || pageNameFor(tab.url) !== 'site') return;
    if (phone) {
      tab.native ||= {};
      tab.loading = true;
      phoneCommand('load', { id: tab.id, url: tab.url });
      return;
    }
    const webview = document.createElement('webview');
    webview.className = 'browser-webview';
    webview.setAttribute('partition', tab.partition || PARTITION);
    webview.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes,webSecurity=yes');
    webview.setAttribute('allowpopups', 'true');
    webview.setAttribute('aria-label', 'Web page');
    webview.src = tab.url;
    tab.webview = webview;
    tab.ready = false;
    tab.loading = true;
    webview.addEventListener('did-attach', () => {
      tab.ready = true;
      syncActive();
    });
    webview.addEventListener('did-start-loading', () => { tab.loading = true; tab.failed = false; paintTabs(); syncActive(); });
    webview.addEventListener('did-stop-loading', () => {
      tab.loading = false;
      if (tab.ready) {
        tab.url = webAddress(webview.getURL()) || tab.url;
        tab.title = webview.getTitle() || tab.title;
      }
      tab.restoring = false;
      syncActive();
      persistTabs();
    });
    webview.addEventListener('page-title-updated', event => { tab.title = String(event.title || tab.title).slice(0, 240); paintTabs(); persistTabs(); });
    webview.addEventListener('page-favicon-updated', event => {
      if (!tab.partition) tab.fav = (event.favicons || []).find(url => /^https?:\/\//i.test(url)) || '';
      paintTabs();
    });
    webview.addEventListener('did-navigate', event => {
      tab.url = webAddress(event.url) || tab.url;
      if (tab.ready) tab.title = webview.getTitle() || tab.title;
      if (!tab.restoring && !tab.partition) addHistory(tab.url, tab.title);
      syncActive();
      persistTabs();
    });
    webview.addEventListener('did-navigate-in-page', event => {
      if (!event.isMainFrame) return;
      tab.url = webAddress(event.url) || tab.url;
      syncActive();
      persistTabs();
    });
    webview.addEventListener('did-fail-load', event => {
      if (!event.isMainFrame || event.errorCode === -3) return;
      tab.failed = true;
      if (tab.id === state.active) toast(`Could not load this page (${event.errorDescription || event.errorCode}).`);
    });
    webview.addEventListener('found-in-page', event => {
      const result = event.result || {};
      $('#findCount').textContent = result.matches ? `${result.activeMatchOrdinal || 0} of ${result.matches}` : 'No matches';
    });
    webview.addEventListener('dom-ready', () => {
      try { webview.setZoomFactor(state.zoom); } catch { /* Chromium may not be ready to apply zoom yet. */ }
      syncActive();
    });
    elements.webviews.appendChild(webview);
  }
  function openTab(url = 'hexos://newtab', options = {}) {
    const target = pageNameFor(url) === 'site' ? webAddress(url) || 'hexos://newtab' : url;
    const tab = { id: crypto.randomUUID(), url: target, title: options.title || (target === 'hexos://newtab' ? 'New tab' : 'Loading…'), pinned: !!options.pinned, fav: '', loading: false, ready: false, webview: null };
    tab.partition = options.partition;
    tab.restoring = !!options.restoring;
    const currentIndex = Math.max(0, state.tabs.findIndex(item => item.id === state.active));
    const pinnedCount = state.tabs.filter(item => item.pinned).length;
    const index = options.index ?? (tab.pinned ? pinnedCount : Math.max(pinnedCount, currentIndex + 1));
    state.tabs.splice(Math.min(index, state.tabs.length), 0, tab);
    if (options.partition) { createWebview(tab); paintTabs(); }
    else if (!options.restoring) selectTab(tab.id);
    if (options.focusAddress) focusAddress();
    return tab;
  }
  function newTab(focus = false) {
    openTab(state.settings.startPage === 'google' ? 'https://www.google.com' : 'hexos://newtab', { focusAddress: focus });
  }
  function restoreTab(tab) { if (tab && typeof tab.url === 'string') openTab(tab.url, { title: tab.title, pinned: tab.pinned }); }
  function closeTab(id, { forget = false } = {}) {
    const index = state.tabs.findIndex(tab => tab.id === id);
    if (index < 0) return;
    const [tab] = state.tabs.splice(index, 1);
    if (forget && !tab.partition) {
      state.closed = state.closed.filter(item => item.url !== tab.url);
      state.history = state.history.filter(item => item.url !== tab.url);
      write('history', state.history);
    } else if (!tab.partition) state.closed.unshift({ url: tab.url, title: tab.title, pinned: tab.pinned });
    state.closed = state.closed.slice(0, 20); write('closed', state.closed);
    if (phone) phoneCommand('discard', { id: tab.id });
    if (tab.webview) { try { tab.webview.remove(); } catch { /* Chromium may already have destroyed it. */ } }
    if (state.active === id) {
      state.active = state.tabs[Math.max(0, index - 1)]?.id || state.tabs[0]?.id || null;
      if (!state.active) openTab();
    }
    syncActive(true); persistTabs();
  }
  function duplicateTab(id) { const tab = state.tabs.find(item => item.id === id); if (tab) openTab(tab.url, { title: tab.title }); }
  function moveTab(from, to) {
    if (from === to || from < 0 || to < 0 || from >= state.tabs.length || to >= state.tabs.length) return;
    const [tab] = state.tabs.splice(from, 1);
    const pinnedCount = state.tabs.filter(item => item.pinned).length;
    const destination = tab.pinned ? Math.min(to, pinnedCount) : Math.max(to, pinnedCount);
    state.tabs.splice(destination, 0, tab); paintTabs(); persistTabs();
  }
  function setPinned(id, value) {
    const tab = state.tabs.find(item => item.id === id); if (!tab) return;
    tab.pinned = !!value;
    state.tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    paintTabs(); persistTabs();
  }
  function paintTabs() {
    const snapshot = JSON.stringify([state.active, state.tabs.map(tab => [tab.id, tab.title, tab.fav, tab.loading, tab.pinned])]);
    if (snapshot === paintedTabs) return;
    paintedTabs = snapshot;
    elements.tabs.replaceChildren();
    for (const [index, tab] of state.tabs.entries()) {
      const node = document.createElement('div');
      node.className = `tab${tab.id === state.active ? ' on' : ''}${tab.pinned ? ' pinned' : ''}`;
      node.dataset.id = tab.id; node.draggable = true; node.setAttribute('role', 'tab');
      node.setAttribute('aria-selected', String(tab.id === state.active)); node.tabIndex = 0;
      if (tab.partition) { node.dataset.agentTab = ''; node.setAttribute('aria-label', `Agent tab: ${tab.title}`); }
      const icon = document.createElement('span'); icon.className = `fav${tab.loading ? ' spin' : ''}`;
      if (phone && !tab.loading && !tab.fav && (tab.pinned || state.settings.compactTabs)) {
        icon.textContent = Array.from(tab.title || 'H')[0].toUpperCase();
        icon.setAttribute('aria-hidden', 'true');
      }
      if (tab.fav && !tab.loading) { const img = document.createElement('img'); img.alt = ''; img.src = tab.fav; img.onerror = () => { img.remove(); }; icon.appendChild(img); }
      const title = document.createElement('span'); title.className = 't'; title.textContent = tab.title || 'New tab';
      const close = document.createElement('button'); close.className = 'x'; close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', `Close ${tab.title || 'tab'}`); close.hidden = tab.pinned;
      close.addEventListener('click', event => { event.stopPropagation(); closeTab(tab.id); });
      node.append(icon, title, close);
      node.addEventListener('click', () => selectTab(tab.id));
      node.addEventListener('keydown', event => {
        if (event.target !== node || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        selectTab(tab.id);
      });
      node.addEventListener('contextmenu', event => { event.preventDefault(); showTabMenu(event.clientX, event.clientY, tab.id); });
      node.addEventListener('dragstart', event => { event.dataTransfer.setData('text/plain', String(index)); event.dataTransfer.effectAllowed = 'move'; });
      node.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; });
      node.addEventListener('drop', event => { event.preventDefault(); moveTab(Number(event.dataTransfer.getData('text/plain')), index); });
      elements.tabs.appendChild(node);
    }
    if (phone) $('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function selectTab(id) {
    state.active = id;
    syncActive(true);
    persistTabs();
  }
  function syncActive(forceAddress = false) {
    const tab = currentTab(); if (!tab) return;
    const page = pageNameFor(tab.url);
    if (page === 'site') { state.lastSite = tab.id; if (!phone || !tab.native) createWebview(tab); }
    for (const view of elements.views) view.classList.toggle('on', view.dataset.view === page);
    for (const item of state.tabs) if (item.webview) item.webview.classList.toggle('active', item.id === state.active && page === 'site');
    publishGuest();
    const shownUrl = page === 'site' ? tab.url : '';
    if (forceAddress || document.activeElement !== elements.urlbar) elements.urlbar.value = shownUrl;
    $('#statusUrl').textContent = shownUrl;
    elements.back.disabled = phone ? !tab.native : !tab.ready || !tab.webview.canGoBack();
    elements.forward.disabled = phone ? !tab.native?.forward : !tab.ready || !tab.webview.canGoForward();
    elements.reload.disabled = !tab.ready;
    elements.reload.title = tab.loading ? 'Stop loading · Esc' : 'Reload · Ctrl+R';
    $('#reload').dataset.stop = String(tab.loading);
    elements.loading.classList.toggle('on', !!tab.loading);
    if (phone) {
      document.documentElement.classList.toggle('showing-site', page === 'site');
      if (tab.failed) toast('This page could not load. Check the address and try Reload.');
    }
    if (page === 'newtab') paintShortcuts();
    if (page === 'history') paintHistory();
    if (page === 'downloads') paintDownloads();
    if (page === 'bookmarks') paintBookmarks();
    if (page === 'passwords') paintPasswords();
    paintTabs();
  }
  function navigate(url, tab = currentTab()) {
    if (!tab || !url) return;
    if (phone) document.activeElement?.blur();
    tab.restoring = false;
    if (pageNameFor(url) !== 'site') {
      if (phone && tab.native) {
        phoneCommand('discard', { id: tab.id });
        tab.native = null;
        tab.ready = false;
      }
      if (tab.webview) { tab.ready = false; tab.webview.remove(); tab.webview = null; }
      tab.url = url; tab.title = ({ 'hexos://newtab': 'New tab', 'hexos://history': 'History', 'hexos://downloads': 'Downloads', 'hexos://bookmarks': 'Bookmarks', 'hexos://passwords': 'Saved logins', 'hexos://settings': 'Settings' })[url] || 'HexOS Browser';
      tab.loading = false; syncActive(true); persistTabs(); return;
    }
    const target = webAddress(url);
    if (!target) { toast('Enter a valid web address.'); return; }
    tab.url = target; tab.title = 'Loading…'; tab.loading = true;
    if (tab.webview) { tab.webview.src = target; } else createWebview(tab);
    syncActive(true); persistTabs();
  }
  function focusAddress() {
    elements.win.classList.add('address-active');
    $('#addressPill').hidden = false;
    elements.urlbar.focus();
    elements.urlbar.select();
  }
  const suggestions = $('#addressSuggestions');
  let suggestionIndex = -1;
  function clearSuggestions() {
    suggestions.hidden = true;
    suggestions.replaceChildren();
    suggestionIndex = -1;
    elements.urlbar.setAttribute('aria-expanded', 'false');
    elements.urlbar.removeAttribute('aria-activedescendant');
  }
  function paintSuggestions() {
    clearSuggestions();
    const query = elements.urlbar.value.trim().toLowerCase();
    if (!state.settings.suggestions || !query) return;
    const seen = new Set();
    for (const item of [...state.bookmarks, ...state.history]) {
      const url = webAddress(item.url);
      if (!url || seen.has(url) || !`${item.title} ${url}`.toLowerCase().includes(query)) continue;
      seen.add(url);
      const option = el('button', '', `${item.title} · ${new URL(url).hostname}`);
      option.type = 'button'; option.role = 'option'; option.tabIndex = -1; option.id = `address-match-${seen.size}`;
      option.dataset.url = url;
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => submitAddress(url));
      suggestions.appendChild(option);
      if (seen.size === 6) break;
    }
    suggestions.hidden = seen.size === 0;
    elements.urlbar.setAttribute('aria-expanded', String(seen.size > 0));
  }
  function submitAddress(url) {
    if (!url) return;
    clearSuggestions();
    elements.urlbar.blur();
    navigate(url);
  }
  function addHistory(url, title) {
    if (!/^https?:\/\//i.test(url || '')) return;
    state.history = [{ url, title: title || url, at: Date.now() }, ...state.history.filter(item => item.url !== url)].slice(0, 800);
    write('history', state.history);
  }
  async function bookmarkId(url) {
    const canonical = new URL(url).href;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  }
  function el(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = String(text); return node; }
  function editFields(title, fields, submitText = 'Save', detail = '') {
    return new Promise(resolve => {
      const dialog = el('dialog', 'browser-dialog');
      dialog.setAttribute('aria-label', title);
      const form = el('form', 'browser-edit');
      form.method = 'dialog';
      form.appendChild(el('h2', '', title));
      if (detail) form.appendChild(el('p', '', detail));
      for (const field of fields) {
        const label = el('label', '', field.label);
        const control = el(field.options ? 'select' : 'input');
        control.name = field.name;
        control.required = !field.optional;
        if (field.name === 'url') {
          control.inputMode = 'url';
          control.autocapitalize = 'none';
          control.spellcheck = false;
        }
        if (field.options) {
          for (const choice of field.options) control.appendChild(new Option(choice, choice));
        } else {
          control.type = 'text';
          control.maxLength = field.maxLength;
        }
        control.value = field.value || '';
        label.appendChild(control);
        if (field.validate) {
          const hint = el('small');
          hint.id = 'browser-error-' + field.name;
          hint.setAttribute('role', 'alert');
          control.setAttribute('aria-describedby', hint.id);
          control.addEventListener('input', () => {
            control.removeAttribute('aria-invalid');
            hint.textContent = '';
          });
          label.appendChild(hint);
        }
        form.appendChild(label);
      }
      const actions = el('div', 'browser-edit-actions');
      const cancel = el('button', 'btn', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', () => finish(null));
      const save = el('button', 'btn p', submitText);
      save.type = 'submit';
      save.value = 'save';
      actions.append(cancel, save);
      form.appendChild(actions);
      dialog.appendChild(form);
      document.body.appendChild(dialog);
      function finish(value) {
        if (!dialog.open) return;
        dialog.close();
        dialog.remove();
        resolve(value);
      }
      form.addEventListener('submit', event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        for (const field of fields) {
          if (!field.validate) continue;
          const error = field.validate(values[field.name]);
          if (error) {
            const input = form.elements.namedItem(field.name);
            input.setAttribute('aria-invalid', 'true');
            input.nextElementSibling.textContent = error;
            input.focus();
            return;
          }
        }
        finish(values);
      });
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
      dialog.showModal();
      form.elements[0]?.select?.();
    });
  }
  function paintHistory() {
    const list = $('#historyList'); list.replaceChildren();
    $('#clearHistory').disabled = state.history.length === 0;
    if (!state.history.length) list.appendChild(el('div', 'empty-state', 'Pages you visit will appear here.'));
    for (const item of state.history) {
      const row = el('div', 'histi'); row.append(el('span', 'hfav', '◉'));
      const meta = el('div', 'hm'); meta.append(el('b', '', item.title), el('small', '', item.url));
      const time = el('span', 'ht', new Date(item.at).toLocaleString());
      const open = el('button', 'rb row-open', 'Open'); open.type = 'button'; open.addEventListener('click', () => openTab(item.url));
      const remove = el('button', 'hx', '×'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${item.title}`); remove.addEventListener('click', () => { state.history = state.history.filter(entry => entry !== item); write('history', state.history); paintHistory(); });
      row.append(meta, time, open, remove); list.appendChild(row);
    }
    const closed = $('#closedTabList');
    closed.replaceChildren();
    $('#closedTabs').hidden = !state.closed.length;
    for (const item of state.closed) {
      const row = el('div', 'histi');
      const meta = el('div', 'hm'); meta.append(el('b', '', item.title), el('small', '', item.url));
      const open = el('button', 'rb row-open', 'Reopen'); open.type = 'button';
      const remove = el('button', 'hx', '×'); remove.type = 'button';
      remove.setAttribute('aria-label', `Forget closed tab ${item.title}`);
      const forgetClosed = () => {
        state.closed = state.closed.filter(entry => entry !== item);
        write('closed', state.closed);
        paintHistory();
      };
      open.addEventListener('click', () => { forgetClosed(); restoreTab(item); });
      remove.addEventListener('click', forgetClosed);
      row.append(meta, open, remove);
      closed.append(row);
    }
  }
  function paintDownloads() {
    const list = $('#downloadList'); list.replaceChildren();
    if (!state.downloads.length) { list.appendChild(el('div', 'empty-state', 'Downloads from this profile will appear here.')); return; }
    for (const item of [...state.downloads].reverse()) {
      const row = el('div', `dli${item.state === 'completed' ? ' dl-done' : ''}`);
      const icon = el('div', 'dl-ic', '↓'); const meta = el('div', 'dl-meta');
      const name = el('b', '', item.filename || 'Download');
      const pct = item.total ? Math.min(100, Math.round(100 * item.received / item.total)) : 0;
      const statusText = item.state === 'completed' ? 'Complete' : item.state === 'interrupted' || item.state === 'cancelled' ? 'Interrupted' : `${formatBytes(item.received)} of ${item.total ? formatBytes(item.total) : 'unknown size'} · ${pct}%`;
      meta.append(name, el('small', '', statusText));
      const progress = el('div', 'prog'); const bar = el('div', 'prog-b'); bar.style.width = `${item.state === 'completed' ? 100 : pct}%`; progress.appendChild(bar); meta.appendChild(progress);
      row.append(icon, meta); list.appendChild(row);
    }
  }
  function formatBytes(value) {
    const n = Number(value) || 0;
    if (n < 1024) return `${n} B`;
    const unit = n < 1024 ** 2 ? 'KB' : n < 1024 ** 3 ? 'MB' : 'GB';
    return `${(n / (unit === 'KB' ? 1024 : unit === 'MB' ? 1024 ** 2 : 1024 ** 3)).toFixed(1)} ${unit}`;
  }
  function paintBookmarks() {
    const bar = $('#bookmarkBar'); bar.replaceChildren();
    $('#bookmarkList').replaceChildren();
    for (const [index, mark] of state.bookmarks.entries()) {
      const item = el('div', 'bm'); item.title = mark.url;
      const link = el('button', 'bml', mark.title); link.type = 'button';
      const icon = el('span', 'fav', mark.icon || mark.title.slice(0, 1)); icon.style.background = mark.color || '#9670ff';
      link.prepend(icon); link.addEventListener('click', () => openTab(mark.url)); item.appendChild(link);
      bar.appendChild(item);
      const row = el('div', 'histi'); row.append(el('span', 'hfav', mark.icon || '◉'));
      const info = el('div', 'hm'); info.append(el('b', '', mark.title), el('small', '', mark.url));
      const open = el('button', 'rb row-open', 'Open'); open.type = 'button'; open.addEventListener('click', () => openTab(mark.url));
      const edit = el('button', 'hx', 'Edit'); edit.type = 'button'; edit.addEventListener('click', () => editBookmark(index));
      const remove = el('button', 'hx', '×'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${mark.title}`); remove.addEventListener('click', async () => {
        try {
          const id = mark.id || await bookmarkId(mark.url);
          state.bookmarkTombstones = [...state.bookmarkTombstones.filter(item => item.id !== id), { id, deletedAt: new Date().toISOString() }].slice(-5000);
          state.bookmarks = state.bookmarks.filter(item => item !== mark);
          write('bookmarkTombstones', state.bookmarkTombstones); write('bookmarks', state.bookmarks); paintBookmarks();
        } catch { toast('This bookmark could not be prepared for removal.'); }
      });
      row.append(info, open, edit, remove); $('#bookmarkList').appendChild(row);
    }
    if (state.bookmarks.length === 0) {
      bar.append(el('span', 'bm-empty', 'Bookmarks you add will appear here.'));
      $('#bookmarkList').append(el('div', 'empty-state', 'Select the star beside a website’s address to save it here.'));
    }
  }
  let passwordRender = 0;
  async function paintPasswords() {
    const renderId = ++passwordRender;
    const form = $('#passwordForm'), note = $('#passwordVaultNote'), root = $('#passwordList');
    root.replaceChildren();
    try {
      const status = await window.hexosBrowser.vaultStatus();
      if (renderId !== passwordRender) return;
      if (form) for (const control of form.elements) control.disabled = !status.secure;
      note.textContent = status.secure
        ? 'Saved passwords are encrypted by the HexOS system keyring. Fill is available only on the exact saved website.'
        : 'The HexOS system keyring is unavailable in this session. Saved passwords are disabled until secure local storage is available.';
      if (!status.secure) return;
      const current = passwordTarget()?.webview.getURL() || '';
      try { const parsed = new URL(current); if ($('#passwordOrigin') && !$('#passwordOrigin').value) $('#passwordOrigin').value = parsed.origin; } catch { }
      const entries = await window.hexosBrowser.listPasswords();
      if (renderId !== passwordRender) return;
      if (!entries.length) { root.appendChild(el('div', 'empty-state', 'Saved logins for this browser profile will appear here.')); return; }
      let currentOrigin = '';
      try { currentOrigin = new URL(current).origin; } catch { }
      for (const entry of entries) {
        const row = el('div', 'histi'); const info = el('div', 'hm'); info.append(el('b', '', entry.origin), el('small', '', entry.username));
        const fill = el('button', 'rb row-open', 'Fill'); fill.type = 'button'; fill.disabled = !currentOrigin || currentOrigin !== entry.origin; fill.title = fill.disabled ? 'Open the exact saved website before filling this login.' : 'Fill this login on the current website';
        fill.addEventListener('click', () => fillPassword(entry));
        const remove = el('button', 'hx', 'Remove'); remove.type = 'button'; remove.addEventListener('click', async () => {
          try { await window.hexosBrowser.removePassword(entry.id); paintPasswords(); }
          catch (error) { toast(error.message || 'This saved login could not be removed.'); }
        });
        row.append(info, fill, remove); root.appendChild(row);
      }
    } catch (error) { note.textContent = error.message || 'Saved logins could not be opened in this profile.'; }
  }
  function passwordTarget() {
    const site = state.tabs.find(tab => tab.id === state.lastSite);
    return site?.ready ? site : null;
  }
  async function fillPassword(entry) {
    const target = passwordTarget();
    const webview = target?.webview;
    let origin = '';
    try { origin = new URL(webview?.getURL() || '').origin; } catch { }
    if (!webview || origin !== entry.origin) { toast('Open the exact saved website before filling this login.'); return; }
    try {
      const login = await window.hexosBrowser.getPasswordForOrigin(entry.id, origin);
      if (!login || !webview.isConnected || new URL(webview.getURL()).origin !== origin) {
        toast('This saved login does not match the current website.');
        return;
      }
      const username = JSON.stringify(login.username), password = JSON.stringify(login.password);
      selectTab(target.id);
      const script = `(()=>{
        if (location.origin !== ${JSON.stringify(origin)}) return false;
        const visible = field => field && !field.disabled && field.getClientRects().length;
        const password = [...document.querySelectorAll('input[type="password"]')].find(visible);
        if (!password) return false;
        const username = [...document.querySelectorAll('input:not([type="password"]):not([type="hidden"])')]
          .find(field => visible(field) && /username|email|login|user/i.test([field.autocomplete, field.name, field.id, field.type].join(' ')));
        const set = (field, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        };
        if (username) set(username, ${username});
        set(password, ${password});
        return true;
      })()`;
      const filled = await webview.executeJavaScript(script, true);
      toast(filled ? 'Saved login filled on this website.' : 'No visible password field was found on this page.');
    } catch { toast('HexOS could not fill this login on the current page.'); }
  }
  async function editLink(action, title, url, bookmarks = false) {
    const input = await editFields(action, [
      { label: 'Name (optional)', name: 'title', value: title, maxLength: 80, optional: true },
      { label: 'Website address', name: 'url', value: url, maxLength: 2048, validate(value) {
        const address = bookmarkAddress(value);
        if (!address) return phone ? 'Enter a public HTTPS address, such as example.org.' : 'Enter a website address, such as example.org.';
        if (bookmarks && address !== bookmarkAddress(url) && state.bookmarks.some(item => webAddress(item.url) === address)) return 'That website is already bookmarked.';
      } },
    ]);
    if (input) input.url = bookmarkAddress(input.url);
    return input;
  }
  function bookmarkAddress(input) {
    const address = input.trim();
    // Chromium can accept a space in the host. Paths may still contain spaces.
    const host = address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0];
    if (!host || /\s|%20/i.test(host)) return '';
    return webAddress(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
  }
  async function editBookmark(index) {
    const mark = state.bookmarks[index]; if (!mark) return;
    const input = await editLink('Edit bookmark', mark.title, mark.url, true);
    if (!input) return;
    const nextUrl = input.url;
    const oldId = mark.id || await bookmarkId(mark.url), nextId = await bookmarkId(nextUrl);
    if (oldId !== nextId) state.bookmarkTombstones = [...state.bookmarkTombstones.filter(item => item.id !== oldId), { id: oldId, deletedAt: new Date().toISOString() }].slice(-5000);
    state.bookmarkTombstones = state.bookmarkTombstones.filter(item => item.id !== nextId);
    const currentIndex = state.bookmarks.findIndex(item => item === mark);
    if (currentIndex < 0) return;
    state.bookmarks[currentIndex] = { ...mark, id: nextId, updatedAt: new Date().toISOString(), title: input.title.trim() || mark.title, url: nextUrl };
    write('bookmarkTombstones', state.bookmarkTombstones); write('bookmarks', state.bookmarks); paintBookmarks();
  }
  async function addBookmark() {
    const tab = currentTab();
    const currentUrl = webAddress(tab?.url);
    const existing = state.bookmarks.findIndex(item => webAddress(item.url) === currentUrl);
    if (existing >= 0) { editBookmark(existing); return; }
    const input = await editLink('Add bookmark', currentUrl ? tab.title : '', currentUrl, true);
    if (!input) return;
    const url = input.url;
    const title = input.title.trim() || new URL(url).hostname;
    const id = await bookmarkId(url);
    state.bookmarkTombstones = state.bookmarkTombstones.filter(item => item.id !== id);
    state.bookmarks.push({ id, updatedAt: new Date().toISOString(), title: title.slice(0, 80), url, icon: title[0].toUpperCase(), color: '#9670ff' });
    write('bookmarkTombstones', state.bookmarkTombstones); write('bookmarks', state.bookmarks); paintBookmarks(); toast('Bookmark added to this profile.');
  }
  function paintShortcuts() {
    const root = $('#shortcuts'); root.replaceChildren();
    for (const [index, item] of state.shortcuts.entries()) {
      const tile = el('div', 'tile'); const open = el('button', 'tl'); open.type = 'button';
      const icon = el('span', 'tile-ic', item.icon || item.title.slice(0, 1)); icon.style.background = item.color || '#9670ff';
      const details = el('div'); details.append(el('b', '', item.title), el('small', '', new URL(item.url).host));
      open.append(icon, details); open.addEventListener('click', () => openTab(item.url));
      const remove = el('button', 'xbtn', '×'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove shortcut: ${item.title}`); remove.addEventListener('click', () => { state.shortcuts.splice(index, 1); write('shortcuts', state.shortcuts); paintShortcuts(); });
      tile.append(open, remove); root.appendChild(tile);
    }
    $('#recentList').replaceChildren();
    const recent = state.history.slice(0, 5);
    $('#recentSection').hidden = !state.settings.showRecents || recent.length === 0;
    for (const item of recent) {
      const row = el('div', 'ri'); const open = el('button', 'rl'); open.type = 'button'; open.append(el('span', 'rfav', '◉'));
      const detail = el('div', 'rm'); detail.append(el('b', '', item.title), el('small', '', item.url)); open.appendChild(detail); open.addEventListener('click', () => openTab(item.url)); $('#recentList').appendChild(row).appendChild(open);
    }
  }
  function paintProfileMenu() {
    const menu = elements.profileMenu; menu.replaceChildren();
    const title = el('div', 'profile-pop-head', 'Browser profiles'); menu.appendChild(title);
    for (const profile of state.profileList) {
      const button = el('button', `pi${profile.id === state.profile.id ? ' current' : ''}`);
      const avatar = el('span', 'av', profile.name.slice(0, 1).toUpperCase()); avatar.style.setProperty('--ring', THEME[profile.color] || THEME.Aurora);
      const name = el('span', 'pis', profile.name); button.append(avatar, name);
      if (profile.id === state.profile.id) button.appendChild(el('span', 'spill', 'Current'));
      button.addEventListener('click', () => {
        if (profile.id !== state.profile.id) openProfile(profile.id);
        hidePopups();
      });
      menu.appendChild(button);
    }
    if (!embedded) {
      const add = el('button', 'pi', '+ Add profile'); add.addEventListener('click', addProfile); menu.appendChild(add);
    }
    $('#profileAvatar').textContent = state.profile.name.slice(0, 1).toUpperCase();
    $('#profileAvatar').style.setProperty('--ring', THEME[state.profile.color] || THEME.Aurora);
    $('#profileName').textContent = state.profile.name;
    $('#statusProfile').textContent = state.profile.name;
  }
  async function openProfile(id) {
    try { await window.hexosBrowser.openProfile(id); }
    catch (error) { toast(error.message || 'Could not open the profile.'); }
  }
  async function toggleProfileMenu() {
    if (!elements.profileMenu.hidden) { hidePopups(); return; }
    try {
      state.profileList = await window.hexosBrowser.profiles();
      paintProfileMenu();
      showPopup(elements.profileMenu, $('#profileButton'));
      elements.profileMenu.querySelector('button')?.focus();
    } catch (error) { toast(error.message || 'Could not load profiles.'); }
  }
  async function addProfile() {
    hidePopups();
    const input = await editFields('Add browser profile', [
      { label: 'Profile name', name: 'name', maxLength: 40 },
      { label: 'Color ring', name: 'color', options: Object.keys(THEME), value: 'Aurora' },
    ], 'Create profile');
    if (!input?.name.trim()) return;
    try {
      const profile = await window.hexosBrowser.addProfile({ name: input.name.trim(), color: input.color });
      state.profileList = await window.hexosBrowser.profiles();
      paintProfileMenu();
      if (pageNameFor(currentTab()?.url) === 'settings') paintSettings('profiles');
      await openProfile(profile.id);
    }
    catch (error) { toast(error.message || 'Could not add the profile.'); }
  }
  let settingsRender = 0;
  async function paintSettings(section = 'general') {
    const renderId = ++settingsRender;
    const content = $('#settingsContent'); content.replaceChildren();
    $$('.ssi', $('.set-side')).forEach(button => button.classList.toggle('on', button.dataset.settings === section));
    if (section === 'sync') {
      const block = el('div', 'set-sec'); block.append(el('div', 'set-hd', 'Google sync'));
      const status = await window.hexosBrowser.syncStatus();
      if (renderId !== settingsRender) return;
      const note = el('div', 'note-box');
      if (!status.configured) note.textContent = 'Sync is optional. Add a Google API key and a Desktop OAuth client ID to enable bookmark and saved-login sync.';
      else if (!status.secure) note.textContent = 'Google settings are saved, but HexOS needs its system keyring unlocked before it can protect Google access or saved passwords.';
      else if (status.connected) note.textContent = `Connected to Google${status.email ? ` as ${status.email}` : ''}. This profile syncs through Google Drive app data; its contents are encrypted before upload.`;
      else note.textContent = 'Google settings are saved. Connect this profile to Google to enable sync.';
      block.appendChild(note);
      const form = el('form', 'sync-form');
      const apiLabel = el('label', '', 'Google API key'); const apiInput = el('input'); apiInput.id = 'syncApiKey'; apiInput.autocomplete = 'off'; apiInput.spellcheck = false; apiInput.value = status.apiKey || ''; apiInput.placeholder = 'AIza…'; apiLabel.appendChild(apiInput);
      const clientLabel = el('label', '', 'Desktop OAuth client ID'); const clientInput = el('input'); clientInput.id = 'syncClientId'; clientInput.autocomplete = 'off'; clientInput.spellcheck = false; clientInput.value = status.clientId || ''; clientInput.placeholder = '…apps.googleusercontent.com'; clientLabel.appendChild(clientInput);
      const save = el('button', 'btn p', 'Save Google settings'); save.type = 'submit'; form.append(apiLabel, clientLabel, save); block.appendChild(form);
      form.addEventListener('submit', async event => {
        event.preventDefault(); save.disabled = true;
        try { await window.hexosBrowser.saveSyncConfig({ apiKey: apiInput.value, clientId: clientInput.value }); toast('Google sync settings saved for this profile.'); await paintSettings('sync'); }
        catch (error) { note.textContent = error.message || 'Google sync settings could not be saved.'; }
        finally { save.disabled = false; }
      });
      const actions = el('div', 'sync-actions');
      const connect = el('button', 'btn', status.connected ? 'Reconnect Google' : 'Connect Google'); connect.type = 'button'; connect.disabled = !status.configured || !status.secure;
      connect.addEventListener('click', async () => { connect.disabled = true; note.textContent = 'Complete Google sign-in in the system browser, then return here.'; try { await window.hexosBrowser.connectGoogleSync(); toast('Google connected to this browser profile.'); await paintSettings('sync'); } catch (error) { note.textContent = error.message || 'Google sign-in did not finish.'; } finally { connect.disabled = false; } });
      const phrase = el('input', 'sync-passphrase'); phrase.type = 'password'; phrase.autocomplete = 'new-password'; phrase.placeholder = 'Sync passphrase · 12+ characters'; phrase.setAttribute('aria-label', 'Sync passphrase');
      const sync = el('button', 'btn p', 'Sync now'); sync.type = 'button'; sync.disabled = !status.configured || !status.connected || !status.secure;
      sync.addEventListener('click', async () => {
        const passphrase = phrase.value; if (passphrase.length < 12) { toast('Use a sync passphrase of at least 12 characters.'); phrase.focus(); return; }
        sync.disabled = true;
        try {
          const result = await window.hexosBrowser.syncGoogleData({ passphrase, bookmarks: state.bookmarks, bookmarkTombstones: state.bookmarkTombstones });
          state.bookmarks = result.bookmarks || []; state.bookmarkTombstones = result.bookmarkTombstones || [];
          write('bookmarks', state.bookmarks); write('bookmarkTombstones', state.bookmarkTombstones); paintBookmarks(); phrase.value = '';
          note.textContent = `Synced ${state.bookmarks.length} bookmarks and ${result.passwordCount} saved logins${result.email ? ` for ${result.email}` : ''}. Data was encrypted before upload.`;
          toast('This browser profile is up to date.');
        } catch (error) { note.textContent = error.message || 'Google sync could not finish.'; }
        finally { phrase.value = ''; sync.disabled = !status.configured || !status.connected || !status.secure; }
      });
      actions.append(connect, phrase, sync);
      if (status.connected) { const disconnect = el('button', 'btn', 'Disconnect Google'); disconnect.type = 'button'; disconnect.addEventListener('click', async () => { try { await window.hexosBrowser.disconnectGoogleSync(); toast('Google disconnected from this profile.'); await paintSettings('sync'); } catch (error) { note.textContent = error.message || 'Google could not be disconnected.'; } }); actions.appendChild(disconnect); }
      block.appendChild(actions);
      const how = el('div', 'note-box', 'Create a Google Cloud API key and Desktop OAuth client ID with the Drive API enabled. Sync uses Google Drive app data only. Choose one 12-character-or-longer passphrase and enter it on every device; HexOS does not save it. The encrypted sync file contains bookmarks and saved logins.'); block.appendChild(how);
      if (!status.secure) { const secure = el('div', 'warn-box', 'Passwords and Google access tokens require the HexOS system keyring. They will not be saved in plain text.'); block.appendChild(secure); }
      content.appendChild(block); return;
    }
    if (section === 'drm') {
      const block = el('div', 'set-sec'); block.append(el('div', 'set-hd', 'Protected video'));
      const note = el('div', 'warn-box'); note.textContent = 'Widevine is not included in this open Chromium build. Netflix and similar DRM services may not play. Standard web video works when the site allows it.';
      block.appendChild(note); content.appendChild(block); return;
    }
    if (section === 'profiles') {
      const block = el('div', 'set-sec'); block.append(el('div', 'set-hd', 'Separate profiles'));
      const note = el('div', 'note-box', 'Each profile has its own Chromium session, cookies, history, bookmarks, downloads, and data folder. Open multiple profiles in separate windows to use different Google accounts.'); block.appendChild(note);
      for (const profile of state.profileList) { const row = el('div', 'set-row'); row.append(el('span', '', profile.name)); const button = el('button', 'btn', profile.id === state.profile.id ? 'Current' : 'Open window'); button.disabled = profile.id === state.profile.id; button.addEventListener('click', () => openProfile(profile.id)); row.appendChild(button); block.appendChild(row); }
      const add = el('button', 'btn p', 'Add profile'); add.addEventListener('click', addProfile); block.appendChild(add); content.appendChild(block); return;
    }
    if (section === 'appearance') {
      const block = el('div', 'set-sec'); block.append(el('div', 'set-hd', 'Appearance and layout'));
      const themes = el('select', 'sel browser-theme');
      const follow = el('option', '', embedded ? 'Follow HexiGrid' : 'Follow HexOS');
      follow.value = 'Follow HexOS';
      themes.append(follow);
      for (const [id, [name]] of Object.entries(WORKSPACE_THEMES)) {
        const option = el('option', '', name);
        option.value = id;
        themes.append(option);
      }
      const legacy = el('optgroup');
      legacy.label = 'HexOS presets';
      for (const name of Object.keys(THEME)) legacy.append(el('option', '', name));
      themes.append(legacy);
      themes.value = state.settings.theme;
      if (!themes.value) themes.value = follow.value;
      themes.addEventListener('change', () => saveSetting('theme', themes.value));
      preferenceRow(block, 'Browser theme', 'Match the app or choose a theme for this browser.', themes);
      addSettingRow(block, 'Toolbar position', phone ? 'Place the address bar above or below the page.' : 'Follow the HexOS taskbar or place the toolbar above or below the page.', 'barPosition', ['Follow HexOS', 'Top', 'Bottom']);
      for (const [field, label, detail] of [
        ['addressPill', 'Show address bar', phone ? 'When hidden, select Search or enter an address in the browser menu.' : 'When hidden, open it with Ctrl+L or from the browser menu.'],
        ['newTabSearch', 'Show new-tab search', 'Show the centered search pill on the new tab page.'],
        ['showBookmarks', 'Show bookmarks bar', 'Your bookmarks are always available in Bookmark manager.'],
        ['showHome', 'Show Home button', 'Add a button that opens the new tab page.'],
        ['showShortcuts', 'Show shortcuts', 'Only shows shortcuts you added.'],
        ['showRecents', 'Show recent pages', 'Only shows pages visited in this profile.'],
        ['compactTabs', 'Compact tabs', 'Keep the active tab title visible and show icons for inactive tabs.'],
        ['glass', 'Glass effects', 'Turn off live backdrop blur while keeping the colors and layout.'],
        ['suggestions', 'Suggest from bookmarks and history', 'Address suggestions use this profile’s local data.'],
      ]) {
        const input = el('input'); input.type = 'checkbox'; input.checked = state.settings[field];
        input.addEventListener('change', () => saveSetting(field, input.checked));
        preferenceRow(block, label, detail, input);
      }
      const wallpaper = el('input'); wallpaper.type = 'file'; wallpaper.accept = 'image/png,image/jpeg,image/webp';
      wallpaper.addEventListener('change', async () => {
        const file = wallpaper.files[0];
        if (!file) return;
        try {
          if (file.size > 15 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error();
          const bitmap = await createImageBitmap(file);
          const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
          const canvas = el('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          bitmap.close();
          saveSetting('wallpaper', canvas.toDataURL('image/jpeg', .85));
        } catch { toast('Choose a PNG, JPEG, or WebP image under 15 MB.'); }
        finally { wallpaper.value = ''; }
      });
      preferenceRow(block, 'New-tab wallpaper', 'Choose a local image for this browser profile.', wallpaper);
      const clear = el('button', 'btn', 'Restore default wallpaper'); clear.type = 'button';
      clear.addEventListener('click', () => saveSetting('wallpaper', ''));
      block.append(clear); content.append(block); return;
    }
    const block = el('div', 'set-sec'); block.append(el('div', 'set-hd', 'Browser preferences'));
    addSettingRow(block, 'Default search engine', 'Used when you type search terms in the address bar.', 'search', ['Google', 'Bing', 'DuckDuckGo']);
    addSettingRow(block, 'Start page', 'Choose what opens in a new tab.', 'startPage', ['HexOS new tab', 'Google']);
    const restore = el('input', 'tgl');
    restore.type = 'checkbox';
    restore.checked = state.settings.restoreSession;
    restore.addEventListener('change', () => saveSetting('restoreSession', restore.checked));
    preferenceRow(block, 'Restore tabs on launch', 'Reopen the previous window’s unpinned tabs.', restore);
    content.appendChild(block);
    if (phone) {
      const about = el('div', 'set-sec');
      about.append(el('div', 'set-hd', 'About'), el('div', 'note-box', 'HexOS Browser uses Android System WebView. Pages open on this device.'));
      content.appendChild(about);
      return;
    }
    const sync = el('div', 'set-sec'); sync.append(el('div', 'set-hd', 'Sync and protected media'));
    const note = el('div', 'note-box', 'Google sync is inactive until Google API keys and OAuth client IDs are configured. Widevine is not included. Google controls whether it accepts web sign-in from this browser.'); sync.appendChild(note); content.appendChild(sync);
    const about = el('div', 'set-sec'); about.append(el('div', 'set-hd', 'About')); about.append(el('div', 'note-box', 'HexOS Browser · Electron and Chromium. Electron is MIT licensed; Chromium and its bundled components carry the licenses included with the runtime. HexOS Browser is not affiliated with Google LLC.')); content.appendChild(about);
  }
  function preferenceRow(parent, label, description, control) {
    const row = el('label', 'set-row'); const copy = el('span', 'sr-l'); copy.append(el('b', '', label), el('small', '', description));
    row.append(copy, control); parent.append(row);
  }
  function addSettingRow(parent, label, description, field, values) {
    const select = el('select', 'sel');
    for (const value of values) {
      const option = el('option', '', phone && value === 'Follow HexOS' ? 'Default (top)' : value);
      option.value = value;
      select.appendChild(option);
    }
    const stored = state.settings[field] || values[0];
    select.value = field === 'startPage' ? (stored === 'google' ? 'Google' : 'HexOS new tab') : field === 'barPosition' ? (stored === 'follow' ? 'Follow HexOS' : stored[0].toUpperCase() + stored.slice(1)) : stored;
    select.addEventListener('change', () => {
      const value = select.value;
      saveSetting(field, field === 'startPage' ? (value === 'Google' ? 'google' : 'newtab') : field === 'barPosition' ? (value === 'Follow HexOS' ? 'follow' : value.toLowerCase()) : value);
    });
    preferenceRow(parent, label, description, select);
  }
  function saveSetting(field, value) {
    state.settings[field] = value;
    write('settings', state.settings);
    applyAppearance();
    if (phone && field === 'compactTabs') { paintedTabs = ''; paintTabs(); }
  }
  const narrowBrowser = matchMedia('(max-width: 560px)');
  function updateSearchHints() {
    const search = state.settings.search || 'Google';
    $('#newTabQuery').placeholder = 'Search ' + search + ' or type a URL';
    elements.urlbar.placeholder = narrowBrowser.matches ? 'Search or URL' : phone ? 'Search or type URL' : $('#newTabQuery').placeholder;
  }
  narrowBrowser.addEventListener('change', updateSearchHints);
  function applyAppearance() {
    const stored = state.settings.barPosition;
    const position = stored === 'follow' ? (state.profile?.systemBar === 'bottom' ? 'bottom' : 'top') : stored;
    elements.win.classList.toggle('bar-bottom', position === 'bottom');
    elements.win.classList.toggle('address-hidden', !state.settings.addressPill);
    elements.win.classList.toggle('compact-tabs', state.settings.compactTabs);
    $('#addressPill').hidden = !state.settings.addressPill && !elements.win.classList.contains('address-active');
    $('#bookmarkBar').hidden = !state.settings.showBookmarks;
    $('#newTabSearch').hidden = !state.settings.newTabSearch;
    updateSearchHints();
    $('#browserHome').hidden = !state.settings.showHome;
    $('#shortcuts').hidden = $('#addShortcut').hidden = !state.settings.showShortcuts;
    const root = document.documentElement;
    const following = state.settings.theme === 'Follow HexOS';
    const theme = following && embedded ? workspaceTheme : state.settings.theme;
    const palette = Object.hasOwn(WORKSPACE_THEMES, theme) ? WORKSPACE_THEMES[theme] : null;
    root.dataset.theme = palette || Object.hasOwn(THEME, theme) ? theme : 'Aurora';
    root.style.colorScheme = palette ? (theme.endsWith('-light') ? 'light' : 'dark') : '';
    root.classList.toggle('effects-off', !state.settings.glass);
    const system = following && !embedded ? state.profile?.systemTheme : null;
    for (const [field, token] of Object.entries(SYSTEM_THEME_TOKENS)) {
      const value = system?.[field];
      if (typeof value === 'string' && /^\d{1,3} \d{1,3} \d{1,3}$/.test(value)) root.style.setProperty(`--${token}`, value);
      else root.style.removeProperty(`--${token}`);
    }
    for (const token of ['bhi', 'bhi2', 'log']) root.style.removeProperty('--' + token);
    if (palette) {
      const [, background, sidebar, surface, text, muted, accent, highlight] = palette;
      const colors = { 'bg-e': background, 'bg-m': sidebar, 'bg-c': surface, tx: text, ms: muted,
        acc: accent, at: accent, am: accent, btn: highlight, ar: highlight, bhi: highlight, bhi2: text, log: accent };
      for (const [token, hex] of Object.entries(colors)) {
        root.style.setProperty('--' + token, hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(' '));
      }
    }
    const wallpaper = state.settings.wallpaper;
    const hasWallpaper = typeof wallpaper === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(wallpaper);
    $('.ntp').classList.toggle('with-wallpaper', hasWallpaper);
    if (hasWallpaper) root.style.setProperty('--browser-wallpaper', `url("${wallpaper}")`);
    else root.style.removeProperty('--browser-wallpaper');
    paintShortcuts();
    if (phone) requestAnimationFrame(updatePhonePage);
  }
  function showTabMenu(x, y, id) {
    state.tabContext = id;
    const menu = elements.tabMenu; menu.replaceChildren();
    const tab = state.tabs.find(item => item.id === id); if (!tab) return;
    const index = state.tabs.findIndex(item => item.id === id);
    const items = [
      ['New tab', newTab], ['Duplicate tab', () => duplicateTab(id)],
      [tab.pinned ? 'Unpin tab' : 'Pin tab', () => setPinned(id, !tab.pinned)],
      ...(index > 0 ? [['Move tab left', () => moveTab(index, index - 1)]] : []),
      ...(index >= 0 && index < state.tabs.length - 1 ? [['Move tab right', () => moveTab(index, index + 1)]] : []),
      ['Restore closed tab', () => restoreClosed()], ['Close tab', () => closeTab(id)],
      ...(pageNameFor(tab.url) === 'site' ? [['Close and forget this page', async () => {
        const url = tab.url;
        const forget = await editFields('Close and forget this page?', [], 'Close and forget',
          'This removes the address from history and recently closed tabs.');
        if (forget && tab.url === url) closeTab(id, { forget: true });
      }]] : []),
    ];
    for (const [label, run] of items) { const button = el('button', 'pi', label); button.type = 'button'; button.addEventListener('click', () => { hidePopups(); run(); }); menu.appendChild(button); }
    hidePopups();
    menu.hidden = false;
    menu.classList.add('open');
    menu.style.inset = 'auto';
    menu.style.left = `${Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6))}px`;
  }
  function restoreClosed() { const tab = state.closed.shift(); if (!tab) { toast('There are no recently closed tabs.'); return; } write('closed', state.closed); restoreTab(tab); }
  function showPopup(menu, button) {
    const open = menu.hidden;
    hidePopups(); if (!open) return;
    menu.hidden = false;
    menu.classList.add('open');
    button?.setAttribute('aria-expanded', 'true');
    const rect = button?.getBoundingClientRect();
    if (rect) {
      menu.style.inset = 'auto';
      menu.style.left = `${Math.max(6, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 6))}px`;
      menu.style.top = `${rect.bottom + menu.offsetHeight + 6 <= innerHeight ? rect.bottom + 5 : Math.max(6, rect.top - menu.offsetHeight - 5)}px`;
    }
  }
  function hidePopups() {
    for (const [menu, button] of [[elements.profileMenu, $('#profileButton')], [elements.menu, $('#menuButton')], [elements.tabMenu, null]]) {
      menu.hidden = true; menu.classList.remove('open'); button?.setAttribute('aria-expanded', 'false');
    }
  }
  function activeWebview() {
    const tab = currentTab();
    if (phone && tab?.native) {
      const send = (action, args) => phoneCommand(action, { id: tab.id, ...args });
      return {
        goBack: phoneBack, goForward: () => send('forward'), reload: () => send('reload'), stop: () => send('stop'),
        findInPage: (text, options) => send('find', { text, ...options }),
        stopFindInPage: () => send('clearFind')
      };
    }
    return tab?.ready ? tab.webview : null;
  }
  function applyZoom(value) {
    state.zoom = Math.min(2, Math.max(.5, value));
    $('#zoomLabel').textContent = `${Math.round(state.zoom * 100)}%`;
    if (phone) return phoneCommand('zoom', { value: state.zoom });
    for (const tab of state.tabs) if (tab.ready) tab.webview.setZoomFactor(state.zoom);
  }
  let findTimer;
  function runFind(backward = false) {
    clearTimeout(findTimer);
    findTimer = null;
    const webview = activeWebview(); const text = $('#findQuery').value;
    if (!webview || !text) { webview?.stopFindInPage('clearSelection'); $('#findCount').textContent = ''; return; }
    webview.findInPage(text, { forward: !backward, findNext: state.findOrdinal > 0 }); state.findOrdinal++;
  }
  function toggleFind() {
    clearTimeout(findTimer);
    findTimer = null;
    const bar = $('#findBar');
    bar.hidden = !bar.hidden;
    if (!bar.hidden) {
      $('#findQuery').focus();
      $('#findQuery').select();
      state.findOrdinal = 0;
      runFind();
    } else {
      activeWebview()?.stopFindInPage('clearSelection');
    }
  }
  function setPage(url) {
    const existing = state.tabs.find(tab => tab.url === url);
    if (existing) selectTab(existing.id);
    else openTab(url, { title: ({ history: 'History', downloads: 'Downloads', bookmarks: 'Bookmarks', passwords: 'Saved logins', settings: 'Settings' })[pageNameFor(url)] });
  }

  $('#addressForm').addEventListener('submit', event => {
    event.preventDefault();
    submitAddress(suggestions.children[suggestionIndex]?.dataset.url || externalUrl(elements.urlbar.value));
  });
  elements.urlbar.addEventListener('input', paintSuggestions);
  elements.urlbar.addEventListener('blur', () => {
    clearSuggestions();
    elements.win.classList.remove('address-active');
    $('#addressPill').hidden = !state.settings.addressPill;
  });
  elements.urlbar.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.stopPropagation(); elements.urlbar.blur(); return; }
    if (suggestions.hidden || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const count = suggestions.children.length;
    suggestionIndex = suggestionIndex < 0 ? (event.key === 'ArrowDown' ? 0 : count - 1)
      : (suggestionIndex + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
    for (const [index, option] of [...suggestions.children].entries()) {
      option.setAttribute('aria-selected', String(index === suggestionIndex));
    }
    const selected = suggestions.children[suggestionIndex];
    elements.urlbar.setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  });
  $('#newTabSearch').addEventListener('click', () => $('#newTabQuery').focus());
  $('#newTabSearch').addEventListener('submit', event => {
    event.preventDefault();
    const query = $('#newTabQuery');
    const address = externalUrl(query.value);
    if (!address || !currentTab()) return;
    query.value = '';
    navigate(address);
  });
  $('#newTab').addEventListener('click', () => newTab(true));
  elements.back.addEventListener('click', () => activeWebview()?.goBack());
  elements.forward.addEventListener('click', () => activeWebview()?.goForward());
  elements.reload.addEventListener('click', () => { const webview = activeWebview(); if (!webview) return; $('#reload').dataset.stop === 'true' ? webview.stop() : webview.reload(); });
  $('#bookmarkCurrent').addEventListener('click', () => addBookmark());
  $('#browserHome').addEventListener('click', () => navigate('hexos://newtab'));
  $('#addBookmark').addEventListener('click', () => addBookmark());
  $('#passwordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const origin = $('#passwordOrigin').value, username = $('#passwordUsername').value, password = $('#passwordValue').value;
    try {
      await window.hexosBrowser.savePassword({ origin, username, password });
      $('#passwordValue').value = ''; toast('Login saved in this profile’s system keyring.'); paintPasswords();
    } catch (error) { toast(error.message || 'This login could not be saved.'); }
  });
  $('#clearHistory').addEventListener('click', async () => {
    if (!await editFields('Clear browsing history?', [], 'Clear history',
      'This removes recent pages from this browser. Your open tabs and bookmarks stay.')) return;
    state.history = [];
    write('history', state.history);
    paintHistory();
    paintShortcuts();
  });
  $('#clearRecent').addEventListener('click', () => saveSetting('showRecents', false));
  $('#addShortcut').addEventListener('click', async () => {
    const input = await editLink('Add shortcut', '', '');
    if (!input) return;
    const url = input.url;
    const title = input.title.trim() || new URL(url).hostname;
    state.shortcuts.push({ title: title.slice(0, 48), url, icon: title.slice(0, 1).toUpperCase(), color: '#9670ff' });
    write('shortcuts', state.shortcuts);
    paintShortcuts();
  });
  $('#openDownloads').addEventListener('click', () => window.hexosBrowser.openDownloads());
  $('#findClose').addEventListener('click', toggleFind);
  $('#findNext').addEventListener('click', () => runFind(false));
  $('#findPrev').addEventListener('click', () => runFind(true));
  $('#findQuery').addEventListener('input', () => {
    state.findOrdinal = 0;
    if (!phone || !$('#findQuery').value) return runFind();
    clearTimeout(findTimer);
    $('#findCount').textContent = '';
    findTimer = setTimeout(runFind, 150);
  });
  $('#findQuery').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); runFind(event.shiftKey); }
  });
  $('#profileButton').addEventListener('click', toggleProfileMenu);
  $('#menuButton').addEventListener('click', () => showPopup(elements.menu, $('#menuButton')));
  $('#menuAddress').addEventListener('click', () => { hidePopups(); focusAddress(); });
  $('#menuBookmark').addEventListener('click', () => { hidePopups(); addBookmark(); });
  $('#menu').addEventListener('click', event => {
    const button = event.target.closest('[data-page]'); if (!button) return;
    hidePopups(); setPage(`hexos://${button.dataset.page}`);
  });
  $('#zoomOut').addEventListener('click', () => applyZoom(state.zoom - .1));
  $('#zoomIn').addEventListener('click', () => applyZoom(state.zoom + .1));
  $('#bookmarkList').addEventListener('click', event => { const link = event.target.closest('.bml'); if (link) { const index = $$('.bml', $('#bookmarkList')).indexOf(link); if (state.bookmarks[index]) openTab(state.bookmarks[index].url); } });
  $('.set-side').addEventListener('click', event => { const button = event.target.closest('[data-settings]'); if (button) paintSettings(button.dataset.settings); });
  document.addEventListener('pointerdown', event => { if (!event.target.closest('.pop,.pchip-wrap,#menuButton,.tab')) hidePopups(); });
  function handleShortcut(event) {
    const key = event.key.toLowerCase(); const webview = activeWebview();
    if (document.querySelector('dialog[open]')) return;
    if (key === 'escape') {
      if (!$('#findBar').hidden) toggleFind(); else if (webview && currentTab()?.loading) webview.stop(); else hidePopups();
      return;
    }
    if (event.altKey && key === 'arrowleft') { event.preventDefault(); webview?.goBack(); return; }
    if (event.altKey && key === 'arrowright') { event.preventDefault(); webview?.goForward(); return; }
    if (!event.ctrlKey && !event.metaKey) return;
    if (key === 't' && !event.shiftKey) { event.preventDefault(); newTab(true); }
    else if (key === 'w') { event.preventDefault(); if (!event.shiftKey) closeTab(state.active); else if (!embedded) void closeBrowserWindow(); }
    else if (key === 't' && event.shiftKey) { event.preventDefault(); restoreClosed(); }
    else if (key === 'l') { event.preventDefault(); focusAddress(); }
    else if (key === 'm' && event.shiftKey && !phone) { event.preventDefault(); toggleProfileMenu(); }
    else if (key === 'r') { event.preventDefault(); webview?.reload(); }
    else if (key === 'j' && !phone) { event.preventDefault(); setPage('hexos://downloads'); }
    else if (key === 'h') { event.preventDefault(); setPage('hexos://history'); }
    else if (key === 'd') { event.preventDefault(); addBookmark(); }
    else if (key === 'f' && (!phone || currentTab()?.native)) { event.preventDefault(); toggleFind(); }
    else if (key === 'tab' && state.tabs.length) { event.preventDefault(); const i = state.tabs.findIndex(tab => tab.id === state.active); const next = (i + (event.shiftKey ? state.tabs.length - 1 : 1)) % state.tabs.length; selectTab(state.tabs[next].id); }
    else if (key === '+' || key === '=') { event.preventDefault(); applyZoom(state.zoom + .1); }
    else if (key === '-') { event.preventDefault(); applyZoom(state.zoom - .1); }
    else if (key === '0') { event.preventDefault(); applyZoom(1); }
  }
  document.addEventListener('keydown', handleShortcut);
  $('#minimize').addEventListener('click', () => window.hexosBrowser.minimize());
  $('#maximize').addEventListener('click', () => window.hexosBrowser.toggleMaximize());
  async function closeBrowserWindow() {
    hidePopups();
    persistTabs();
    if (phone) return phoneCommand('close');
    try { await window.hexosBrowser.closeWindow(); }
    catch { toast('Could not close this window. Use Alt+F4 to close it.'); }
  }
  $('#closeWindow').addEventListener('click', closeBrowserWindow);
  $('#closeWindowMenu').addEventListener('click', closeBrowserWindow);
  window.hexosBrowser?.onOpenUrl(url => { if (/^https?:\/\//i.test(url)) openTab(url); });
  window.hexosBrowser?.onGuestShortcut(input => handleShortcut({ ...input, preventDefault() {} }));
  window.hexosBrowser?.onSystemAppearance(({ bar, theme, workspaceTheme: selected }) => {
    if (embedded && Object.hasOwn(WORKSPACE_THEMES, selected)) workspaceTheme = selected;
    else if (!embedded && state.profile) Object.assign(state.profile, { systemBar: bar, systemTheme: theme });
    applyAppearance();
  });
  window.hexosBrowser?.onDownload(update => {
    const index = state.downloads.findIndex(item => item.id === update.id);
    if (index >= 0) state.downloads[index] = update; else state.downloads.push(update);
    state.downloads = state.downloads.slice(-200); write('downloads', state.downloads); paintDownloads();
    if (update.state === 'completed') toast(`Downloaded ${update.filename}`);
  });
  window.hexosBrowser?.onWindowState(({ maximized }) => {
    const label = maximized ? 'Restore' : 'Maximize';
    $('#maximize').title = label;
    $('#maximize').setAttribute('aria-label', label);
  });
  async function embeddedAgentAction(operation, input) {
    const { partition, tabId } = input;
    const tabs = state.tabs.filter(tab => tab.partition === partition);
    const summary = tab => ({ id: tab.id, title: tab.title.slice(0, 120), url: tab.url.slice(0, 480),
      status: tab.failed ? 'failed' : tab.loading || !tab.ready ? 'loading' : 'ready' });
    if (operation === 'browser.tabs') return { tabs: tabs.map(summary) };
    if (operation === 'browser.finish') {
      for (const tab of tabs) closeTab(tab.id);
      return { closed: tabs.length };
    }
    if (operation === 'browser.open') {
      if (tabs.length >= 6) throw new Error('Close one of your six browser tabs before opening another.');
      return summary(openTab(input.url, { partition }));
    }
    const tab = tabs.find(item => item.id === tabId);
    if (!tab) throw new Error('That tab is closed or belongs to another browser session.');
    if (operation === 'browser.present') { selectTab(tab.id); return summary(tab); }
    if (operation === 'browser.close') { closeTab(tab.id); return { closed: tab.id }; }
    if (tab.failed) throw new Error('The page did not load. Open it again to retry.');
    if (!tab.ready || tab.loading || !tab.webview) throw new Error('The page is still loading. Check browser.tabs before reading it.');
    return window.hexosBrowser.pageAction(tab.webview.getWebContentsId(), partition, operation, input.snapshot, input.ref);
  }
  window.hexosBrowser?.onAgentRequest(async ({ id, operation, tabId, input }) => {
    if (!state.profile || !currentTab()) { window.hexosBrowser.replyToAgent(id, { error: 'The browser is starting.' }); return; }
    if (embedded) {
      try { window.hexosBrowser.replyToAgent(id, await embeddedAgentAction(operation, input)); }
      catch (error) { window.hexosBrowser.replyToAgent(id, { error: error.message }); }
      return;
    }
    if (operation === 'new-tab') openTab('hexos://newtab');
    if (operation === 'select-tab') {
      if (!state.tabs.some(tab => tab.id === tabId)) { window.hexosBrowser.replyToAgent(id, { error: 'That tab is closed or belongs to another profile.' }); return; }
      selectTab(tabId);
    }
    const tabs = state.tabs.map(tab => ({ id: tab.id, title: tab.title, active: tab.id === state.active }));
    window.hexosBrowser.replyToAgent(id, { profile: state.profile.id, activeTab: state.active, tabs });
  });

  async function start() {
    if (phone) {
      setupPhone();
      state.profile = { name: query.get('window') === 'work' ? 'Work' : 'Chat', color: 'Aurora' };
      state.profileList = [state.profile];
    } else {
      state.profile = await window.hexosBrowser.currentProfile();
      state.profileList = await window.hexosBrowser.profiles();
    }
    if (state.profile.offscreen) {
      $('#openDownloads').hidden = true;
      new ResizeObserver(publishGuest).observe(elements.webviews);
    }
    paintProfileMenu(); paintBookmarks(); paintSettings(); applyAppearance();
    const now = new Date(); $('#clock').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('#date').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    setInterval(() => { const date = new Date(); $('#clock').textContent = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }, 60_000);
    window.hexosBrowser?.downloads().then(items => { if (Array.isArray(items)) { for (const item of items) { const index = state.downloads.findIndex(old => old.id === item.id); if (index < 0) state.downloads.push(item); else state.downloads[index] = item; } paintDownloads(); } });
    const saved = userVisits('tabs').filter(tab => state.settings.restoreSession || tab.pinned);
    if (saved.length) {
      const tabs = saved.slice(-30);
      let active;
      for (const saved of tabs) {
        const tab = openTab(saved.url || 'hexos://newtab', { title: saved.title, pinned: saved.pinned, index: state.tabs.length, restoring: true });
        if (saved.active) active = tab.id;
      }
      if (state.settings.restoreSession) selectTab(active || state.tabs.at(-1).id);
      else newTab();
    } else newTab();
    if (state.profile.showPicker && state.profileList.length > 1) toggleProfileMenu();
    const openDownloads = $('#openDownloads'); openDownloads.title = embedded ? 'Open the desktop Downloads folder' : 'Downloads for this browser profile';
  }
  window.addEventListener('beforeunload', () => { if (state.tabs.length) persistTabs(); });
  start().then(() => {
    if (phone) phoneCommand('ready');
    else if (embedded) window.hexosBrowser.embeddedReady();
  }).catch(error => {
    const message = error.message || 'HexOS Browser could not start.';
    if (phone) phoneCommand('failed');
    else if (embedded) window.hexosBrowser.embeddedReady(message);
    else toast(message);
  });
})();
