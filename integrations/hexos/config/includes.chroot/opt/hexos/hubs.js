(() => {
  'use strict';
  const SYSTEMS = [
    ['gba', 'Game Boy Advance'], ['nds', 'Nintendo DS'], ['gamecube', 'GameCube'],
    ['switch', 'Nintendo Switch'], ['ps4', 'PS4'], ['xbox360', 'Xbox 360'],
  ];
  const KEY = { games: 'hexos.library.games.v1', engines: 'hexos.library.engines.v1', media: 'hexos.library.media.v1', provider: 'hexos.library.metadata-provider.v1', selectedMedia: 'hexos.library.selected-media.v1', mediaView: 'hexos.library.media-view.v1', mediaSort: 'hexos.library.media-sort.v1' };
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(KEY[key])) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(KEY[key], JSON.stringify(value)); } catch { toast('The local library could not be saved.'); } };
  const $$ = selector => document.querySelectorAll(selector);
  function toast(message) {
    const hub = document.querySelector('.win:last-child .hexos-hub') || document.querySelector('.hexos-hub');
    if (!hub) return;
    let note = hub.querySelector('.hub-feedback');
    if (!note) {
      note = document.createElement('p');
      note.className = 'hub-feedback';
      note.setAttribute('role', 'status');
      hub.querySelector('.hub-head').after(note);
    }
    note.textContent = message;
    note.scrollIntoView({ block: 'nearest' });
  }
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const icon = name => ({ game: 'games', media: 'media', folder: 'folder' }[name] || 'hex');
  const extension = value => String(value).split(/[?#]/, 1)[0].split('.').pop().toLowerCase();
  const baseName = value => String(value).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || 'Untitled';
  const engineConfig = value => typeof value === 'string' ? { executable: value, core: '' } : { executable: String(value?.executable || ''), core: String(value?.core || '') };
  let selectedMediaId = read('selectedMedia', '');

  function gamesPanel() {
    const engines = read('engines', {}), games = read('games', []);
    return `<section class="hexos-hub"><header class="hub-head"><div><div class="eyebrow">LIBRARY · LOCAL FILES</div><h2>Games Hub</h2><p>Add games and an emulator you supply. HexOS includes no games, ROMs, BIOS files, or console firmware.</p></div><button class="btn p" data-hub="add-game">＋ Add game</button></header>
      <section class="hub-section"><h3>Optional game engines</h3><div class="hub-targets">
        <article class="hub-target"><div><b>RetroArch</b><small>Install the frontend, then select RetroArch and a compatible core for each system you play.</small></div><button class="btn" data-hub="gaming" data-operation="install-retroarch">Install RetroArch</button></article>
        <article class="hub-target"><div><b>Steam</b><small>Open the Steam client or use Steam Link to stream from a gaming PC.</small></div><div class="hub-target-actions"><button class="btn" data-hub="gaming" data-operation="steam">Open Steam</button><button class="btn" data-hub="gaming" data-operation="steam-link">Steam Link setup</button></div></article>
        <article class="hub-target"><div><b>SteamOS</b><small>Separate operating system for compatible PCs.</small></div><button class="btn" data-hub="gaming" data-operation="steamos">Official SteamOS setup</button></article>
      </div></section>
      <section class="hub-section"><h3>Compatibility targets</h3><div class="hub-targets">${SYSTEMS.map(([id, name]) => { const engine = engineConfig(engines[id]); return `<article class="hub-target"><div><b>${name}</b><small>${engine.executable ? esc(baseName(engine.executable)) : 'No emulator selected'}</small><small>${engine.core ? `RetroArch core · ${esc(baseName(engine.core))}` : 'Core optional for RetroArch-compatible emulators'}</small></div><div class="hub-target-actions"><button class="btn" data-hub="engine" data-target="${id}">${engine.executable ? 'Change emulator' : 'Add emulator'}</button><button class="btn" data-hub="core" data-target="${id}" ${engine.executable ? '' : 'disabled'}>${engine.core ? 'Change core' : 'Add core'}</button></div></article>`; }).join('')}</div></section>
      <section class="hub-section"><div class="hub-section-head"><h3>Your games</h3><span>${games.length} added</span></div><div class="hub-library" id="hexGamesList">${games.length ? games.map(game => gameRow(game, engines)).join('') : '<div class="hub-empty">Your games stay on this device. Add one above to connect it to an emulator you provide.</div>'}</div></section>
      <p class="hub-note">Emulators run only after you press Play. A game closes when its emulator exits. Compatibility depends on the engine and the files you provide.</p></section>`;
  }
  function gameRow(game, engines) {
    const engine = engineConfig(engines[game.target]);
    return `<article class="hub-item"><span class="hub-icon">${esc(game.title.slice(0, 1).toUpperCase())}</span><span class="hub-item-copy"><b>${esc(game.title)}</b><small>${esc(SYSTEMS.find(item => item[0] === game.target)?.[1] || 'Unassigned')} · ${esc(game.path)}</small></span><button class="btn p" data-hub="play-game" data-game="${esc(game.id)}" ${engine.executable ? '' : 'disabled'}>Play</button><button class="btn" data-hub="remove-game" data-game="${esc(game.id)}" aria-label="Remove ${esc(game.title)}">Remove</button></article>`;
  }
  function mediaPanel() {
    const media = read('media', []), provider = read('provider', 'local'), mediaView = read('mediaView', 'all'), mediaSort = read('mediaSort', 'recent');
    return `<section class="hexos-hub"><header class="hub-head"><div><div class="eyebrow">LIBRARY · ON THIS DEVICE</div><h2>Media Hub</h2><p>Import MP3 and MP4 files, organize your library, and play supported official embeds.</p></div><div class="hub-actions"><button class="btn" data-hub="add-media">＋ Add files</button><button class="btn p" data-hub="add-link">Add supported link</button></div></header>
      <section class="hub-section hub-player-wrap"><div id="hexMediaPlayer" class="hub-player"><div class="hub-empty">Select an item in your library to play it.</div></div></section>
      <section class="hub-section metadata-tools"><h3>Metadata lookup</h3><div class="metadata-row"><select id="hexMetadataProvider" aria-label="Metadata provider"><option value="local" ${provider === 'local' ? 'selected' : ''}>Local only</option><option value="musicbrainz" ${provider === 'musicbrainz' ? 'selected' : ''}>MusicBrainz · music</option><option value="tvmaze" ${provider === 'tvmaze' ? 'selected' : ''}>TVMaze · shows and episodes</option><option value="wikipedia" ${provider === 'wikipedia' ? 'selected' : ''}>Wikipedia · films and general media</option></select><input id="hexMetadataQuery" type="search" placeholder="Search title, album, or show"><button class="btn" data-hub="lookup">Find matches</button></div><div id="hexMetadataResults" class="metadata-results" aria-live="polite">Choose a provider and match to apply cover art, summary, and show details. Local only keeps metadata on this device.</div></section>
      <section class="hub-section"><div class="hub-section-head"><h3>Your library</h3><span id="hexMediaCount">${media.length} items</span></div><div class="metadata-row media-library-tools"><input id="hexMediaFilter" type="search" placeholder="Filter your library" aria-label="Filter media library"><select id="hexMediaType" aria-label="Filter media type"><option value="all" ${mediaView === 'all' ? 'selected' : ''}>All media</option><option value="audio" ${mediaView === 'audio' ? 'selected' : ''}>Audio</option><option value="video" ${mediaView === 'video' ? 'selected' : ''}>Video</option><option value="embed" ${mediaView === 'embed' ? 'selected' : ''}>Official embeds</option></select><select id="hexMediaSort" aria-label="Sort media library"><option value="recent" ${mediaSort === 'recent' ? 'selected' : ''}>Recently added</option><option value="title" ${mediaSort === 'title' ? 'selected' : ''}>Title</option></select></div><div class="hub-library" id="hexMediaList">${media.length ? media.map(mediaRow).join('') : '<div class="hub-empty">No media added yet. Your selected files remain where they are; the library keeps local references.</div>'}</div></section>
      <p class="hub-note">Remote links play only through supported official embeds. HexOS does not extract or download streams. Cover art and descriptions appear only when you choose and apply a metadata match.</p></section>`;
  }
  function mediaRow(item) {
    const type = item.type === 'audio' ? 'MP3' : item.type === 'video' ? 'MP4' : 'Official embed';
    return `<article class="hub-item${selectedMediaId === item.id ? ' is-selected' : ''}" data-media-row="${esc(item.id)}"><span class="hub-icon">${item.cover ? `<img src="${esc(item.cover)}" alt="">` : esc(item.type === 'audio' ? '♫' : item.type === 'video' ? '▶' : '↗')}</span><span class="hub-item-copy"><b>${esc(item.title)}</b><small>${type}${item.summary ? ` · ${esc(item.summary.slice(0, 80))}` : ''}</small></span><button class="btn p" data-hub="play-media" data-media="${esc(item.id)}">Play</button><button class="btn" data-hub="edit-media" data-media="${esc(item.id)}">Edit</button><button class="btn" data-hub="remove-media" data-media="${esc(item.id)}" aria-label="Remove ${esc(item.title)}">Remove</button></article>`;
  }
  function hubWindow(id) { return document.querySelector(`.win[data-id="${id}"] .wb`); }
  function renderMediaList() {
    const root = document.querySelector('#hexMediaList'); if (!root) return;
    const items = read('media', []);
    const query = (document.querySelector('#hexMediaFilter')?.value || '').trim().toLocaleLowerCase();
    const type = document.querySelector('#hexMediaType')?.value || read('mediaView', 'all');
    const sort = document.querySelector('#hexMediaSort')?.value || read('mediaSort', 'recent');
    const sorted = items.filter(item => (type === 'all' || item.type === type) && (!query || `${item.title} ${item.summary || ''}`.toLocaleLowerCase().includes(query)));
    if (sort === 'title') sorted.sort((a, b) => a.title.localeCompare(b.title));
    else sorted.reverse();
    root.innerHTML = sorted.length ? sorted.map(mediaRow).join('') : '<div class="hub-empty">No media matches this view. Change the filter or add files.</div>';
    const count = document.querySelector('#hexMediaCount'); if (count) count.textContent = `${items.length} items`;
  }
  function showPlayer(item) {
    const root = document.querySelector('#hexMediaPlayer'); if (!root) return;
    root.replaceChildren();
    if (!item) { root.innerHTML = '<div class="hub-empty">Select an item in your library to play it.</div>'; return; }
    const frame = document.createElement('div'); frame.className = 'media-now-playing';
    if (item.type === 'embed') {
      const embed = document.createElement('iframe'); embed.src = item.url; embed.title = `Official player: ${item.title}`;
      embed.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation'); embed.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture'); embed.allowFullscreen = true; embed.referrerPolicy = 'strict-origin-when-cross-origin'; frame.appendChild(embed);
    } else {
      const video = item.type === 'video';
      const art = document.createElement(video ? 'video' : 'audio'); art.id = 'hexMediaElement'; art.src = toFileUrl(item.path); art.preload = 'metadata'; art.playsInline = true; if (video) art.className = 'media-video';
      const metadata = document.createElement('div'); metadata.className = 'media-description';
      if (!video) { const cover = document.createElement('div'); cover.className = 'media-cover'; if (item.cover) cover.style.backgroundImage = `url("${item.cover.replace(/["\\]/g, '')}")`; else cover.textContent = 'HEXOS'; metadata.appendChild(cover); }
      metadata.append(Object.assign(document.createElement('b'), { textContent: item.title }));
      if (item.seriesTitle) metadata.append(Object.assign(document.createElement('small'), { textContent: `Series · ${item.seriesTitle}` }));
      if (item.summary) metadata.append(Object.assign(document.createElement('p'), { textContent: item.summary }));
      if (item.seasons?.length) {
        metadata.append(Object.assign(document.createElement('small'), { textContent: `${item.seasons.length} seasons · ${item.episodes?.length || 0} episode details` }));
        const episodeList = document.createElement('small');
        episodeList.textContent = (item.episodes || []).slice(0, 12).map(episode => `S${episode.season} E${episode.number} · ${episode.name || 'Episode'}`).join('  ·  ');
        if (episodeList.textContent) metadata.appendChild(episodeList);
      }
      const controls = document.createElement('div'); controls.className = 'media-controls';
      const play = document.createElement('button'); play.className = 'btn p'; play.textContent = 'Play'; play.addEventListener('click', () => art.paused ? art.play().catch(() => toast('This file could not be played.')) : art.pause());
      const seek = document.createElement('input'); seek.type = 'range'; seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.setAttribute('aria-label', 'Seek');
      const clock = document.createElement('span'); clock.className = 'media-time'; clock.textContent = '0:00';
      const mute = document.createElement('button'); mute.className = 'btn'; mute.textContent = 'Mute'; mute.addEventListener('click', () => { art.muted = !art.muted; mute.textContent = art.muted ? 'Unmute' : 'Mute'; });
      const volume = document.createElement('input'); volume.type = 'range'; volume.min = '0'; volume.max = '1'; volume.step = '.01'; volume.value = '1'; volume.setAttribute('aria-label', 'Volume'); volume.addEventListener('input', () => { art.volume = Number(volume.value); });
      art.addEventListener('play', () => play.textContent = 'Pause'); art.addEventListener('pause', () => play.textContent = 'Play');
      art.addEventListener('timeupdate', () => { if (Number.isFinite(art.duration) && art.duration > 0) seek.value = String(Math.round(art.currentTime / art.duration * 1000)); clock.textContent = `${timeText(art.currentTime)} / ${timeText(art.duration)}`; });
      seek.addEventListener('input', () => { if (Number.isFinite(art.duration) && art.duration > 0) art.currentTime = art.duration * Number(seek.value) / 1000; });
      controls.append(play, seek, clock, mute, volume); metadata.appendChild(controls); frame.append(art, metadata);
    }
    root.appendChild(frame);
  }
  function timeText(value) { const n = Number(value); if (!Number.isFinite(n)) return '0:00'; const seconds = Math.max(0, Math.floor(n)); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`; }
  function toFileUrl(file) { return 'file://' + String(file).split('/').map((segment, index) => index ? encodeURIComponent(segment) : '').join('/'); }
  function officialEmbed(input) {
    let url; try { url = new URL(input); } catch { return ''; }
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase();
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) {
      const id = host === 'youtu.be' ? url.pathname.slice(1) : url.pathname.startsWith('/embed/') ? url.pathname.split('/')[2] : url.searchParams.get('v');
      return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : '';
    }
    if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(host)) {
      const id = url.pathname.split('/').filter(Boolean).at(-1);
      return id && /^\d+$/.test(id) ? `https://player.vimeo.com/video/${id}` : '';
    }
    if (host === 'open.spotify.com') {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'embed' && parts.length >= 2) return url.toString();
      if (parts.length >= 2 && ['track','album','playlist','show','episode','artist'].includes(parts[0])) return `https://open.spotify.com/embed/${parts[0]}/${parts[1]}`;
    }
    return '';
  }
  function updateMetaResults(requestId, response) {
    const root = document.querySelector('#hexMetadataResults'); if (!root) return;
    if (String(root.dataset.request || '') !== String(requestId)) return;
    root.replaceChildren();
    if (!response || response.error || !response.results?.length) { root.textContent = response?.error || 'No matches found. Try another title or provider.'; return; }
    for (const [index, item] of response.results.entries()) {
      const card = document.createElement('article'); card.className = 'metadata-card';
      if (item.image) { const image = document.createElement('img'); image.src = item.image; image.alt = ''; card.appendChild(image); }
      const detail = document.createElement('div'); detail.className = 'metadata-card-copy'; detail.append(Object.assign(document.createElement('b'), { textContent: item.title || 'Untitled match' }));
      if (item.summary) detail.append(Object.assign(document.createElement('small'), { textContent: item.summary }));
      if (item.seasons?.length) {
        detail.append(Object.assign(document.createElement('small'), { textContent: `${item.seasons.length} seasons · ${(item.episodes || []).length} episode details` }));
        const episodes = (item.episodes || []).slice(0, 8).map(episode => `S${episode.season} E${episode.number} · ${episode.name || 'Episode'}`).join('  ·  ');
        if (episodes) detail.append(Object.assign(document.createElement('small'), { textContent: episodes }));
      }
      const choose = document.createElement('button'); choose.className = 'btn p'; choose.textContent = 'Use this match'; choose.addEventListener('click', () => applyMatch(item));
      card.append(detail, choose); root.appendChild(card);
    }
    root.dataset.request = requestId;
  }
  function applyMatch(meta) {
    const selected = document.querySelector('#hexMediaList .hub-item.is-selected')?.dataset.mediaRow;
    const items = read('media', []), item = items.find(entry => entry.id === selectedMediaId) || items.find(entry => entry.id === selected) || items[0];
    if (!item) { toast('Add or select a media item before applying metadata.'); return; }
    Object.assign(item, { metadataProvider: meta.provider || '', title: meta.seasons?.length ? item.title : (meta.title || item.title), seriesTitle: meta.seasons?.length ? (meta.title || '') : '', summary: meta.summary || '', cover: meta.image || '', year: meta.year || '', seasons: meta.seasons || [], episodes: meta.episodes || [], metadataSource: meta.url || '' });
    write('media', items); renderMediaList(); showPlayer(item); toast('Metadata saved in the local library.');
  }
  function lookupMetadata() {
    const provider = document.querySelector('#hexMetadataProvider')?.value || 'local';
    const query = document.querySelector('#hexMetadataQuery')?.value.trim() || '';
    const root = document.querySelector('#hexMetadataResults');
    if (provider === 'local') { if (root) root.textContent = 'Local-only mode is active. You can edit metadata by hand; no lookup request was sent.'; return; }
    if (!query) { if (root) root.textContent = 'Enter a title to search.'; return; }
    const requestId = crypto.randomUUID();
    if (root) { root.dataset.request = requestId; root.textContent = `Searching ${provider}…`; }
    window.HexOSBridge?.lookupMetadata?.({ provider, query, requestId });
  }
  function addMediaLinks(input) {
    const items = read('media', []), matches = input.filter(file => ['mp3','mp4'].includes(extension(file)));
    for (const file of matches) items.push({ id: crypto.randomUUID(), type: extension(file) === 'mp3' ? 'audio' : 'video', path: file, title: baseName(file), summary: '', cover: '' });
    if (matches.length) { selectedMediaId = items.at(-1).id; write('selectedMedia', selectedMediaId); }
    write('media', items); renderMediaList();
    if (matches.length < input.length) toast('Only MP3 audio and MP4 video files were added.');
  }
  function pickFile(detail) {
    if (!detail.paths?.length) return;
    if (detail.kind === 'game') {
      const title = prompt('Name this game', baseName(detail.paths[0])); if (!title) return;
      const targetNames = SYSTEMS.map(([id, name]) => `${id}: ${name}`).join('\n');
      const answer = prompt(`Choose a compatibility target by ID:\n${targetNames}`, 'gba');
      const target = SYSTEMS.find(([id]) => id === String(answer || '').toLowerCase().trim());
      if (!target) { toast('Choose one listed target ID to add this game.'); return; }
      const games = read('games', []); games.push({ id: crypto.randomUUID(), title: title.trim().slice(0, 80), path: detail.paths[0], target: target[0] }); write('games', games); refreshGames();
    } else if (detail.kind === 'media') addMediaLinks(detail.paths);
    else if (detail.kind === 'engine' || detail.kind === 'core') {
      const engines = read('engines', {}), engine = engineConfig(engines[detail.target]);
      if (detail.kind === 'engine') engine.executable = detail.paths[0]; else engine.core = detail.paths[0];
      engines[detail.target] = engine; write('engines', engines); refreshGames();
    }
  }
  function refreshGames() {
    const root = hubWindow('games'); if (!root) return;
    root.innerHTML = gamesPanel();
  }
  document.addEventListener('click', event => {
    const control = event.target.closest('[data-hub]'); if (!control) return;
    const action = control.dataset.hub;
    if (action === 'add-game') window.HexOSBridge?.chooseFile?.('game');
    else if (action === 'engine') {
      if (confirm('Use installed RetroArch for this target? Choose Cancel to select another emulator.')) {
        window.HexOSBridge?.gaming?.('use-retroarch', control.dataset.target);
      } else window.HexOSBridge?.chooseFile?.('engine', control.dataset.target);
    }
    else if (action === 'gaming') window.HexOSBridge?.gaming?.(control.dataset.operation);
    else if (action === 'core') window.HexOSBridge?.chooseFile?.('core', control.dataset.target);
    else if (action === 'add-media') window.HexOSBridge?.chooseFile?.('media');
    else if (action === 'add-link') {
      const input = prompt('Paste a YouTube, Vimeo, or Spotify page or official embed URL'); if (!input) return;
      const url = officialEmbed(input); if (!url) { toast('Use an HTTPS YouTube, Vimeo, or Spotify media page.'); return; }
      const items = read('media', []); items.push({ id: crypto.randomUUID(), type: 'embed', title: new URL(url).hostname, url, summary: '', cover: '' }); write('media', items); renderMediaList();
    } else if (action === 'lookup') lookupMetadata();
    else if (action === 'play-game') { const game = read('games', []).find(item => item.id === control.dataset.game), engine = engineConfig(read('engines', {})[game?.target]); if (!engine.executable) { toast('Add an emulator for this target first.'); return; } window.HexOSBridge?.launchGame?.(engine.executable, engine.core, game.path, game.title); }
    else if (action === 'remove-game') { write('games', read('games', []).filter(item => item.id !== control.dataset.game)); refreshGames(); }
    else if (action === 'play-media') {
      const item = read('media', []).find(entry => entry.id === control.dataset.media); if (!item) return;
      selectedMediaId = item.id; write('selectedMedia', selectedMediaId); $$('#hexMediaList .hub-item').forEach(row => row.classList.toggle('is-selected', row.dataset.mediaRow === item.id)); showPlayer(item);
    } else if (action === 'edit-media') {
      const items = read('media', []), item = items.find(entry => entry.id === control.dataset.media); if (!item) return;
      const title = prompt('Media title', item.title); if (title == null) return;
      const summary = prompt('Summary (kept in this local library)', item.summary || ''); if (summary == null) return;
      item.title = title.trim().slice(0, 100) || item.title; item.summary = summary.trim().slice(0, 1000); write('media', items); renderMediaList();
    } else if (action === 'remove-media') { write('media', read('media', []).filter(item => item.id !== control.dataset.media)); if (selectedMediaId === control.dataset.media) { selectedMediaId = ''; write('selectedMedia', ''); showPlayer(null); } renderMediaList(); }
  });
  document.addEventListener('input', event => { if (event.target.id === 'hexMediaFilter') renderMediaList(); });
  document.addEventListener('change', event => {
    if (event.target.id === 'hexMetadataProvider') { write('provider', event.target.value); if (event.target.value === 'local') document.querySelector('#hexMetadataResults').textContent = 'Local-only mode is active. No external lookup requests will be sent.'; }
    if (event.target.id === 'hexMediaType') { write('mediaView', event.target.value); renderMediaList(); }
    if (event.target.id === 'hexMediaSort') { write('mediaSort', event.target.value); renderMediaList(); }
  });
  document.addEventListener('click', event => {
    const row = event.target.closest('#hexMediaList .hub-item');
    if (row && !event.target.closest('button')) { selectedMediaId = row.dataset.mediaRow; write('selectedMedia', selectedMediaId); $$('#hexMediaList .hub-item').forEach(item => item.classList.toggle('is-selected', item === row)); }
  });
  window.addEventListener('hexos:file-selected', event => pickFile(event.detail || { kind: '', paths: [] }));
  window.addEventListener('hexos:metadata-results', event => updateMetaResults(event.detail?.requestId, event.detail?.response));
  window.HexOSApps = Object.freeze({ gamesPanel, mediaPanel });
})();
