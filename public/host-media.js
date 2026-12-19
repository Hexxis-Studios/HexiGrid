(() => {
  const byId = id => document.getElementById(id);
  const store = window.HexiGridMediaStore;
  const player = byId('hostMediaPlayer');
  const picker = byId('hostMediaFile');
  const coverPicker = byId('hostMediaCoverFile');
  const relinkPicker = byId('hostMediaRelinkFile');
  const status = byId('hostMediaStatus');
  const retry = byId('hostMediaRetry');
  const library = byId('hostMediaLibrary');
  if (!store || !player || !picker || !library) return;

  const SETTINGS_KEY = 'hexigrid.media.player.settings.v1';
  const SELECTED_KEY = 'hexigrid.media.player.selected.v1';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const FREQUENCIES = window.HexiGridAudioBandFrequencies;
  const PRESETS = {
    flat:       [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass:       [3, 4, 5, 4, 2, 0, 0, 1, 2, 2],
    vocal:      [-2, -1, 0, 2, 4, 4, 3, 1, -1, -2],
    electronic: [3, 3, 1, -1, -2, 1, 3, 4, 3, 2],
    rock:       [4, 3, 1, -1, -2, 1, 3, 4, 4, 3]
  };
  const DEFAULT_SETTINGS = { preset: 'flat', bands: PRESETS.flat.slice(), bass: 0, pan: 0, preamp: 0, compressor: false, pitch: true, visualizer: true, visualMode: 'bars', repeat: 'off', shuffle: false, speed: 1, volume: 1 };
  const temporaryLibrary = () => Boolean(window.HexiGridStandalone?.isTemporarySession?.());
  const storage = () => window.HexiGridStandalone?.workspaceStorage?.() ?? localStorage;
  let guestLibrary = false;
  let settings = readSettings();
  let records = [];
  let libraryReadError = '';
  let selectedId = '';
  try { selectedId = storage().getItem(SELECTED_KEY) || ''; } catch { /* Playback does not depend on selection history. */ }
  let playerController = null;
  let activeMedia = null;
  let activeEngine = null;
  let activeVisualizer = null;
  let activeObjectUrl = '';
  let activeCoverUrl = '';
  let activeItem = null;
  let scrubInProgress = false;
  let playerGeneration = 0;
  let libraryGeneration = 0;

  function readSettings() {
    try {
      const saved = JSON.parse(storage().getItem(SETTINGS_KEY) || '{}');
      const bands = Array.isArray(saved.bands) ? saved.bands.slice(0, 10).map(value => clamp(Number(value) || 0, -12, 12)) : PRESETS.flat.slice();
      const merged = { ...DEFAULT_SETTINGS, ...saved, bands: bands.length === 10 ? bands : PRESETS.flat.slice() };
      merged.bass = clamp(Number(merged.bass) || 0, 0, 12); merged.pan = clamp(Number(merged.pan) || 0, -1, 1);
      merged.preamp = clamp(Number(merged.preamp) || 0, -24, 12); merged.speed = clamp(Number(merged.speed) || 1, 0.5, 2);
      merged.volume = clamp(Number(merged.volume ?? 1), 0, 1);
      if (!['off', 'track', 'playlist'].includes(merged.repeat)) merged.repeat = 'off';
      if (!['bars', 'wave', 'radial'].includes(merged.visualMode)) merged.visualMode = 'bars';
      return merged;
    } catch { return { ...DEFAULT_SETTINGS, bands: PRESETS.flat.slice() }; }
  }

  function saveSettings() {
    try { storage().setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* Playback continues if browser preferences cannot be saved. */ }
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
  function createId() { return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; }
  function sameOrigin(value) { try { return new URL(value, location.href).origin === location.origin; } catch { return false; } }
  function extension(name) { return String(name || '').toLowerCase().split('?')[0].split('#')[0].split('.').pop(); }
  function kindForExtension(ext) {
    if (['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba'].includes(ext)) return 'audio';
    if (['mp4', 'webm', 'm4v', 'mov', 'ogv'].includes(ext)) return 'video';
    return '';
  }
  function mimeForExtension(ext, supplied = '') {
    const supported = {
      mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
      m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm',
      mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/mp4', mov: 'video/quicktime', ogv: 'video/ogg'
    };
    return supported[ext] || supplied || 'application/octet-stream';
  }
  function formatTime(value) {
    if (!Number.isFinite(value) || value < 0) return '--:--';
    const seconds = Math.floor(value); const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60); const remainder = seconds % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}` : `${minutes}:${String(remainder).padStart(2, '0')}`;
  }
  function sizeText(bytes) {
    if (!Number.isFinite(bytes)) return 'Stream';
    const units = ['B', 'KB', 'MB', 'GB']; let value = bytes; let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
  }
  function announce(message) { if (status) status.textContent = message; }
  function routeIsMedia() { return location.hash === '#media'; }
  function currentLibrary() { return records.filter(item => !item.removedAt); }
  function getFilteredItems({ trash = byId('hostMediaCollection')?.value === 'trash' } = {}) {
    const query = (byId('hostMediaFilter')?.value || '').trim().toLocaleLowerCase();
    const type = byId('hostMediaType')?.value || 'all';
    const sort = byId('hostMediaSort')?.value || 'recent';
    const result = records.filter(item => Boolean(item.removedAt) === trash)
      .filter(item => type === 'all' || item.type === type)
      .filter(item => !query || [item.title, item.artist, item.album, item.fileName, item.provider].some(value => String(value || '').toLocaleLowerCase().includes(query)));
    result.sort(sort === 'recent'
      ? (a, b) => String(b.createdAt).localeCompare(String(a.createdAt))
      : sort === 'artist'
        ? (a, b) => String(a.artist || '').localeCompare(String(b.artist || '')) || String(a.title || '').localeCompare(String(b.title || ''))
        : (a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    return result;
  }

  function renderLibrary() {
    const trash = byId('hostMediaCollection')?.value === 'trash';
    const items = getFilteredItems({ trash });
    const total = records.filter(item => Boolean(item.removedAt) === trash).length;
    library.replaceChildren();
    if (trash && total) {
      const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'media-empty-trash secondary-button';
      clear.dataset.mediaAction = 'empty-trash'; clear.textContent = `Permanently delete all ${total} removed item${total === 1 ? '' : 's'}`;
      library.append(clear);
    }
    if (!items.length) {
      const empty = document.createElement('p'); empty.className = 'media-library-empty';
      empty.textContent = total ? 'No items match the current filters.' : trash ? 'Trash is empty.' : 'No audio or video added. Find generated media under Creations.';
      library.append(empty); return;
    }
    for (const item of items) {
      const row = document.createElement('article'); row.className = `media-library-item${item.id === selectedId ? ' is-current' : ''}`;
      const main = document.createElement('button'); main.type = 'button'; main.className = 'media-library-select'; main.dataset.mediaAction = trash ? 'restore' : 'play'; main.dataset.mediaId = item.id;
      const verb = trash ? 'Restore' : item.kind === 'embed' || item.pendingFile ? 'Open' : 'Play';
      main.setAttribute('aria-label', `${verb} ${item.title || item.fileName || 'media item'}`);
      if (item.id === selectedId) main.setAttribute('aria-current', 'true');
      const kind = document.createElement('span'); kind.className = 'media-kind-badge'; kind.textContent = item.type === 'video' ? 'VIDEO' : item.type === 'audio' ? 'AUDIO' : 'MEDIA';
      const details = document.createElement('span'); details.className = 'media-library-details';
      const title = document.createElement('strong'); title.textContent = item.title || item.fileName || 'Untitled';
      if (trash) title.prepend('Restore · ');
      const subtitle = document.createElement('small'); subtitle.textContent = item.pendingFile ? `${item.fileName} · Original file needed`
        : item.artist ? `${item.artist}${item.album ? ` · ${item.album}` : ''}`
          : `${item.provider ? `${item.provider} · ` : ''}${item.fileName || 'Supported link'} · ${sizeText(item.size)}`;
      details.append(title, subtitle); main.append(kind, details); row.append(main);
      if (trash) {
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'media-list-action danger'; remove.textContent = 'Delete forever'; remove.dataset.mediaAction = 'delete-forever'; remove.dataset.mediaId = item.id; row.append(remove);
      } else {
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'media-list-action'; remove.textContent = 'Move to Trash'; remove.setAttribute('aria-label', `Move ${item.title || item.fileName} to Trash`); remove.dataset.mediaAction = 'remove'; remove.dataset.mediaId = item.id; row.append(remove);
      }
      library.append(row);
    }
  }

  function markSelection() {
    for (const button of library.querySelectorAll('.media-library-select')) {
      const current = button.dataset.mediaId === selectedId;
      if (current === button.hasAttribute('aria-current')) continue;
      button.parentElement.classList.toggle('is-current', current);
      if (current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  async function updateStorageSummary() {
    const output = byId('hostMediaStorage'); if (!output) return;
    try {
      const estimate = await store.estimate();
      const count = currentLibrary().length;
      if (estimate?.usage != null && estimate?.quota != null) output.textContent = `${count} item${count === 1 ? '' : 's'} saved on this device · ${sizeText(estimate.usage)} used by this site · ${sizeText(Math.max(0, estimate.quota - estimate.usage))} available`;
      else output.textContent = `${count} item${count === 1 ? '' : 's'} saved in this browser on this device`;
    } catch { output.textContent = `${currentLibrary().length} items saved in this browser on this device`; }
  }

  async function refresh() {
    const generation = ++libraryGeneration;
    try {
      const items = await store.list();
      if (generation !== libraryGeneration) return false;
      records = items;
    }
    catch (error) {
      if (generation !== libraryGeneration) return false;
      libraryReadError = error?.message || 'Could not read saved media.';
      announce(libraryReadError);
      const output = byId('hostMediaStorage');
      if (output) output.textContent = 'Library unavailable';
      retry.hidden = false;
      return false;
    }
    if (libraryReadError && status?.textContent === libraryReadError) announce('');
    libraryReadError = '';
    retry.hidden = true;
    reconcileSelection();
    renderLibrary();
    await updateStorageSummary();
    if (generation !== libraryGeneration) return false;
    if (!activeItem && selectedId && routeIsMedia()) await playItem(selectedId, { autoplay: false }).catch(error => announce(error.message));
    return generation === libraryGeneration;
  }

  function reconcileSelection() {
    if (!selectedId || records.some(item => item.id === selectedId && !item.removedAt)) return;
    selectedId = '';
    try { storage().removeItem(SELECTED_KEY); } catch { /* Selection is optional. */ }
    disposePlayer();
    showSelectionHint();
  }

  function showSelectionHint() {
    const empty = document.createElement('div'); empty.className = 'media-player-empty';
    const mark = document.createElement('span'); mark.className = 'media-empty-mark'; mark.setAttribute('aria-hidden', 'true'); mark.textContent = '▶';
    const message = document.createElement('div'); const title = document.createElement('strong'); title.textContent = 'No media selected';
    const hint = document.createElement('p'); hint.textContent = 'Choose a track or video below, or add your own file. Media stays in this browser on this device.';
    message.append(title, hint); empty.append(mark, message); player.replaceChildren(empty);
  }

  async function addFiles(files) {
    if (!files?.length) return;
    const persisted = await store.requestPersistentStorage();
    if (!persisted && !temporaryLibrary() && navigator.storage?.persist) announce('The browser may clear this local library when device storage is low.');
    let added = 0; const skipped = [];
    for (const file of Array.from(files)) {
      const ext = extension(file.name); const type = kindForExtension(ext);
      if (!type) { skipped.push(file.name); continue; }
      try {
        const id = createId();
        const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || file.name;
        const item = { id, type, kind: 'file', title, artist: '', album: '', fileName: file.name, mimeType: mimeForExtension(ext, file.type), size: file.size, createdAt: new Date().toISOString() };
        await store.save(item, file, null); added += 1;
      } catch (error) {
        skipped.push(`${file.name} (${error.name === 'QuotaExceededError' ? 'device storage is full' : error.message})`);
      }
    }
    picker.value = '';
    await refresh();
    if (added) announce(`${added} file${added === 1 ? '' : 's'} added to your local library.${skipped.length ? ` Could not add: ${skipped.join(', ')}` : ''}`);
    else announce(skipped.length ? `No files were added. ${skipped.join('; ')}` : 'Choose an audio or video file.');
  }

  function parseSupportedLink(input) {
    let url;
    try { url = new URL(input); } catch { throw new Error('Enter a valid HTTPS media link.'); }
    if (url.protocol !== 'https:') throw new Error('Only HTTPS media links are supported.');
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const ext = extension(url.pathname);
    const type = kindForExtension(ext);
    if (type) return { kind: 'link', type, mode: 'native', url: url.href, mimeType: mimeForExtension(ext), fileName: url.pathname.split('/').pop() || 'Media link', provider: host };
    if (['youtu.be', 'youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) {
      const videoId = host === 'youtu.be' ? url.pathname.split('/').filter(Boolean)[0] : url.searchParams.get('v') || url.pathname.match(/\/(?:embed|shorts|live)\/([\w-]+)/)?.[1];
      if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) throw new Error('That YouTube link does not contain a supported video.');
      return { kind: 'embed', type: 'video', mode: 'embed', url: `https://www.youtube-nocookie.com/embed/${videoId}`, sourceUrl: url.href, provider: 'YouTube', fileName: 'YouTube video' };
    }
    if (['vimeo.com', 'player.vimeo.com'].includes(host)) {
      const videoId = url.pathname.match(/\/(?:video\/)?(\d{5,12})(?:\/|$)/)?.[1];
      if (!videoId) throw new Error('That Vimeo link does not contain a supported video.');
      return { kind: 'embed', type: 'video', mode: 'embed', url: `https://player.vimeo.com/video/${videoId}`, sourceUrl: url.href, provider: 'Vimeo', fileName: 'Vimeo video' };
    }
    if (host === 'open.spotify.com') {
      const match = url.pathname.match(/^\/(track|album|playlist|episode|show)\/([A-Za-z0-9]+)\/?$/);
      if (!match) throw new Error('Use a Spotify track, album, playlist, episode, or show page.');
      const type = ['episode', 'show'].includes(match[1]) ? 'video' : 'audio';
      return { kind: 'embed', type, mode: 'embed', url: `https://open.spotify.com/embed/${match[1]}/${match[2]}`, sourceUrl: url.href, provider: 'Spotify', fileName: `Spotify ${match[1]}` };
    }
    throw new Error('Use a direct MP3, WAV, OGG, MP4, WebM, or MOV HTTPS link, or an official YouTube, Vimeo, or Spotify page.');
  }

  async function addLink(url, title) {
    const link = parseSupportedLink(url);
    const id = createId();
    const item = { id, ...link, title: String(title || '').trim().slice(0, 180) || link.fileName, artist: '', album: '', size: null, createdAt: new Date().toISOString() };
    await store.save(item, null, null); await refresh();
    byId('hostMediaLinkForm').hidden = true; byId('hostMediaLinkForm').reset();
    announce('Supported link added to the local library. The linked media stays at its original source.');
  }

  async function importLibrary(file) {
    const transfer = window.HexiGridEntertainmentTransfer;
    if (!transfer) throw new Error('Restart the local HexiGrid app to load the library import tool.');
    const { media } = await transfer.readHexOSLibrary(file);
    const items = [];
    for (const row of media) {
      const title = String(row.title || '').trim().slice(0, 180);
      const fileName = String(row.fileName || '').split(/[\\/]/).pop().slice(0, 255);
      const info = { id: `hexos-media-${row.id}`, title, artist: String(row.artist || '').slice(0, 180),
        album: String(row.album || '').slice(0, 180), summary: String(row.summary || '').slice(0, 600),
        createdAt: new Date().toISOString(), size: null };
      if (row.metadataProvider || row.seriesTitle) {
        const provider = String(row.metadataProvider || '').toLowerCase();
        info.metadataMatch = {
          provider: ['tvmaze', 'musicbrainz', 'wikipedia'].includes(provider) ? provider : '',
          source: /^https:\/\//i.test(row.metadataSource || '') ? String(row.metadataSource).slice(0, 1000) : '',
          seriesTitle: typeof row.seriesTitle === 'string' ? row.seriesTitle.slice(0, 180) : '',
          year: typeof row.year === 'string' ? row.year.slice(0, 10) : '',
          importedArtwork: typeof row.artworkUrl === 'string' ? row.artworkUrl.slice(0, 1000) : '',
          seasons: Array.isArray(row.seasons) ? row.seasons.slice(0, 20) : [],
          episodes: Array.isArray(row.episodes) ? row.episodes.slice(0, 100) : [],
        };
      }
      if (row.sourceUrl) {
        try { items.push({ ...parseSupportedLink(row.sourceUrl), ...info, title: title || 'Imported media link' }); }
        catch { /* Unsupported links remain available in the guest export. */ }
      } else {
        const type = kindForExtension(extension(fileName));
        if (type) items.push({ ...info, title: title || fileName, fileName, kind: 'file', type, pendingFile: true });
      }
    }
    const added = await store.importEntries(items);
    await refresh();
    const skipped = media.length - items.length;
    announce(`${added} new media ${added === 1 ? 'item' : 'items'} copied. Select a file entry to attach its original.${skipped ? ` ${skipped} unsupported ${skipped === 1 ? 'entry was' : 'entries were'} skipped.` : ''}`);
  }

  function addText(parent, tag, className, text) {
    const element = document.createElement(tag); if (className) element.className = className;
    element.textContent = text; parent.append(element); return element;
  }

  function setPlayButton(button) {
    const playing = Boolean(activeMedia && !activeMedia.paused);
    button.textContent = playing ? 'Pause' : 'Play'; button.setAttribute('aria-label', playing ? 'Pause playback' : 'Start playback');
    button.setAttribute('aria-pressed', String(playing));
  }

  function disposePlayer() {
    playerGeneration += 1;
    playerController?.abort(); playerController = null;
    activeVisualizer?.destroy(); activeVisualizer = null;
    activeEngine?.destroy(); activeEngine = null;
    if (activeMedia) {
      try { activeMedia.pause(); activeMedia.removeAttribute('src'); activeMedia.load(); } catch { /* A provider frame may not have an HTML media element. */ }
    }
    activeMedia = null; activeItem = null; scrubInProgress = false;
    if (activeObjectUrl) URL.revokeObjectURL(activeObjectUrl); activeObjectUrl = '';
    if (activeCoverUrl) URL.revokeObjectURL(activeCoverUrl); activeCoverUrl = '';
  }

  function makeControlButton(label, action, className = '') {
    const button = document.createElement('button'); button.type = 'button'; button.className = `media-control-button ${className}`.trim(); button.textContent = label;
    button.dataset.playerAction = action; return button;
  }

  async function startPlayback(media) {
    try {
      await activeEngine?.resume();
      if (media === activeMedia) await media.play();
    } catch {
      if (media === activeMedia) announce('Playback could not start. Check the media source and press Play to retry.');
    }
  }

  function createPlaybackControls(item, media, signal) {
    const root = document.createElement('div'); root.className = 'media-playback-controls';
    const transport = document.createElement('div'); transport.className = 'media-transport';
    const play = makeControlButton('Play', 'play', 'media-play-button');
    const previous = makeControlButton('Previous', 'previous'); const next = makeControlButton('Next', 'next');
    previous.setAttribute('aria-label', 'Previous item'); next.setAttribute('aria-label', 'Next item');
    const timeRow = document.createElement('div'); timeRow.className = 'media-time-row';
    const current = addText(timeRow, 'span', 'media-time', '0:00');
    const seek = document.createElement('input'); seek.type = 'range'; seek.className = 'media-seek'; seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.setAttribute('aria-label', 'Seek within media');
    const duration = addText(timeRow, 'span', 'media-time', '--:--');
    const volumeRow = document.createElement('div'); volumeRow.className = 'media-volume-row';
    const mute = makeControlButton('Mute', 'mute');
    const volume = document.createElement('input'); volume.type = 'range'; volume.className = 'media-volume'; volume.min = '0'; volume.max = '1'; volume.step = '0.01'; volume.value = String(settings.volume); volume.setAttribute('aria-label', 'Volume');
    const speedLabel = document.createElement('label'); speedLabel.className = 'media-speed-control'; speedLabel.textContent = 'Speed';
    const speed = document.createElement('select'); speed.setAttribute('aria-label', 'Playback speed');
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
      const option = document.createElement('option'); option.value = String(rate); option.textContent = `${rate}×`; option.selected = Number(settings.speed) === rate; speed.append(option);
    }
    speedLabel.append(speed);
    const repeat = document.createElement('select'); repeat.className = 'media-repeat-control'; repeat.setAttribute('aria-label', 'Repeat mode');
    for (const [value, label] of [['off', 'Repeat off'], ['track', 'Repeat track'], ['playlist', 'Repeat playlist']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; option.selected = settings.repeat === value; repeat.append(option);
    }
    const shuffle = makeControlButton(settings.shuffle ? 'Shuffle on' : 'Shuffle off', 'shuffle'); shuffle.setAttribute('aria-pressed', String(settings.shuffle));
    transport.append(previous, play, next);
    timeRow.append(current, seek, duration);
    volumeRow.append(mute, volume, speedLabel, repeat, shuffle);
    root.append(transport, timeRow, volumeRow);
    if (item.type === 'video') {
      const videoActions = document.createElement('div'); videoActions.className = 'media-video-actions';
      const fullscreen = makeControlButton('Full screen', 'fullscreen');
      const pictureInPicture = makeControlButton('Picture in picture', 'pip');
      pictureInPicture.hidden = !document.pictureInPictureEnabled || typeof media.requestPictureInPicture !== 'function';
      videoActions.append(fullscreen, pictureInPicture); root.append(videoActions);
    }
    const updateTime = () => {
      current.textContent = formatTime(media.currentTime);
      duration.textContent = formatTime(media.duration);
      seek.setAttribute('aria-valuetext', `${current.textContent} of ${duration.textContent}`);
      seek.disabled = !Number.isFinite(media.duration) || media.duration <= 0;
      if (!scrubInProgress && Number.isFinite(media.duration) && media.duration > 0) seek.value = String(Math.round(media.currentTime / media.duration * 1000));
    };
    const updatePlay = () => setPlayButton(play);
    media.addEventListener('error', () => announce('This browser could not play the selected file or link format.'), { signal });
    media.addEventListener('loadedmetadata', updateTime, { signal });
    media.addEventListener('durationchange', updateTime, { signal });
    media.addEventListener('timeupdate', updateTime, { signal });
    media.addEventListener('play', () => { updatePlay(); announce('Playing'); }, { signal });
    media.addEventListener('pause', () => { updatePlay(); activeEngine?.suspend(); announce(media.ended ? 'Playback finished' : 'Paused'); }, { signal });
    media.addEventListener('volumechange', () => {
      volume.value = String(media.volume);
      mute.textContent = media.muted ? 'Unmute' : 'Mute';
      mute.setAttribute('aria-pressed', String(media.muted));
    }, { signal });
    play.addEventListener('click', () => {
      if (media.paused) void startPlayback(media);
      else media.pause();
    }, { signal });
    previous.addEventListener('click', () => movePlaylist(-1, true), { signal }); next.addEventListener('click', () => movePlaylist(1, true), { signal });
    seek.addEventListener('pointerdown', () => { scrubInProgress = true; }, { signal });
    seek.addEventListener('input', () => { if (Number.isFinite(media.duration)) media.currentTime = media.duration * Number(seek.value) / 1000; }, { signal });
    for (const event of ['change', 'lostpointercapture', 'pointercancel', 'blur']) {
      seek.addEventListener(event, () => { scrubInProgress = false; }, { signal });
    }
    volume.addEventListener('input', () => { settings.volume = Number(volume.value); media.volume = settings.volume; saveSettings(); }, { signal });
    mute.addEventListener('click', () => { media.muted = !media.muted; }, { signal });
    speed.addEventListener('change', () => { settings.speed = Number(speed.value); media.playbackRate = settings.speed; applyPitchPreference(media); saveSettings(); }, { signal });
    repeat.addEventListener('change', () => { settings.repeat = repeat.value; media.loop = settings.repeat === 'track'; saveSettings(); }, { signal });
    shuffle.addEventListener('click', () => { settings.shuffle = !settings.shuffle; shuffle.textContent = settings.shuffle ? 'Shuffle on' : 'Shuffle off'; shuffle.setAttribute('aria-pressed', String(settings.shuffle)); saveSettings(); }, { signal });
    const full = root.querySelector('[data-player-action="fullscreen"]');
    if (full) document.addEventListener('fullscreenchange', () => {
      media.controls = document.fullscreenElement === media.parentElement;
    }, { signal });
    full?.addEventListener('click', async () => {
      try {
        const target = player.querySelector('.media-video-stage') || player;
        if (document.fullscreenElement) await document.exitFullscreen(); else await target.requestFullscreen();
      } catch { announce('Full screen is not available in this window.'); }
    }, { signal });
    const pip = root.querySelector('[data-player-action="pip"]');
    pip?.addEventListener('click', async () => {
      try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await media.requestPictureInPicture(); }
      catch { announce('Picture in picture is not available for this media.'); }
    }, { signal });
    media.addEventListener('ended', () => {
      if (settings.repeat === 'track') return;
      if (settings.repeat === 'playlist' || settings.shuffle) movePlaylist(1, true, true);
    }, { signal });
    media.volume = settings.volume; media.playbackRate = settings.speed; media.loop = settings.repeat === 'track';
    applyPitchPreference(media); updateTime(); updatePlay();
    return root;
  }

  function applyPitchPreference(media) {
    const property = ['preservesPitch', 'webkitPreservesPitch', 'mozPreservesPitch'].find(key => key in media);
    const checkbox = byId('hostMediaPitch');
    if (property) media[property] = Boolean(settings.pitch);
    if (checkbox) checkbox.disabled = !property;
  }

  function movePlaylist(direction, force = false, fromEnded = false) {
    const items = getFilteredItems({ trash: false });
    if (!items.length) return;
    const index = items.findIndex(item => item.id === selectedId);
    if (settings.shuffle && items.length > 1 && (direction > 0 || fromEnded)) {
      const choices = items.filter(item => item.id !== selectedId);
      void playItem(choices[Math.floor(Math.random() * choices.length)].id, { autoplay: force }); return;
    }
    let next = index + direction;
    if (next < 0) next = settings.repeat === 'playlist' ? items.length - 1 : 0;
    if (next >= items.length) {
      if (!force && !fromEnded) next = items.length - 1;
      else if (settings.repeat === 'playlist') next = 0;
      else return;
    }
    if (next === index && !fromEnded) { if (activeMedia) activeMedia.currentTime = 0; return; }
    void playItem(items[next].id, { autoplay: force || fromEnded });
  }

  async function playItem(id, { autoplay = false, linkedItem = null } = {}) {
    const item = linkedItem || records.find(row => row.id === id && !row.removedAt);
    if (!item) { announce('This media item is no longer in the library.'); return; }
    disposePlayer(); const generation = playerGeneration; selectedId = id; activeItem = item;
    if (!linkedItem) try { storage().setItem(SELECTED_KEY, id); } catch { /* Selection restoration is optional. */ }
    markSelection(); playerController = new AbortController();
    const signal = playerController.signal;
    const frame = document.createElement('article'); frame.className = 'media-player-frame';
    const heading = document.createElement('div'); heading.className = 'media-player-heading';
    const eyebrow = addText(heading, 'span', 'media-player-eyebrow', item.kind === 'embed' ? `OFFICIAL ${String(item.provider || 'MEDIA').toUpperCase()} PLAYER` : item.type.toUpperCase());
    const title = addText(heading, 'strong', 'media-player-title', item.title || item.fileName || 'Untitled media');
    frame.append(heading);

    if (item.kind === 'embed') {
      const stage = document.createElement('div'); stage.className = 'media-embed-stage';
      const iframe = document.createElement('iframe'); iframe.src = item.url; iframe.title = `${item.provider} player: ${item.title}`;
      iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
      iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture'); iframe.allowFullscreen = true;
      iframe.referrerPolicy = 'strict-origin-when-cross-origin'; stage.append(iframe); frame.append(stage);
      const note = addText(frame, 'p', 'media-source-note', 'Playback is provided by the official service. HexiGrid does not capture or download the stream.');
      appendMetadata(frame, item, signal);
      player.replaceChildren(frame); announce(`${item.provider} opened in its official embedded player.`); return;
    }

    const media = document.createElement(item.type === 'video' ? 'video' : 'audio');
    activeMedia = media; media.preload = 'metadata'; media.playsInline = true; media.setAttribute('aria-label', item.title || item.fileName || item.provider || 'Media player');
    if (linkedItem) {
      const source = new URL(item.url, location.href);
      if (source.protocol !== 'blob:') source.searchParams.set('play', '1');
      media.src = source.href;
    } else if (item.kind === 'link') {
      media.src = item.url;
    } else {
      let blob;
      try { blob = await store.file(item.id); }
      catch (error) { if (generation !== playerGeneration) return; disposePlayer(); showSelectionHint(); announce(error.message); return; }
      if (generation !== playerGeneration) return;
      if (!blob) {
        activeMedia = null;
        addText(frame, 'p', 'media-source-note', 'Attach the original file to play this library item on this device.');
        const relink = addText(frame, 'button', 'secondary-button media-relink-button', 'Attach original file');
        relink.type = 'button';
        relink.addEventListener('click', () => { relinkPicker.dataset.mediaId = item.id; relinkPicker.click(); }, { signal });
        appendMetadata(frame, item, signal);
        player.replaceChildren(frame);
        announce('Original file needed.');
        return;
      }
      activeObjectUrl = URL.createObjectURL(blob); media.src = activeObjectUrl;
    }
    let stage;
    if (item.type === 'video') {
      stage = document.createElement('div'); stage.className = 'media-video-stage';
      media.className = 'media-video-element'; stage.append(media);
    } else {
      stage = document.createElement('div'); stage.className = 'media-audio-stage';
      const art = document.createElement('div'); art.className = 'media-artwork';
      const artLabel = addText(art, 'span', 'media-artwork-wordmark', 'HEXIGRID');
      let cover;
      try { cover = await store.cover(item.id); }
      catch (error) { if (generation !== playerGeneration) return; disposePlayer(); showSelectionHint(); announce(error.message); return; }
      if (generation !== playerGeneration) return;
      if (cover) {
        activeCoverUrl = URL.createObjectURL(cover);
        const image = document.createElement('img'); image.src = activeCoverUrl; image.alt = `Artwork for ${item.title || 'audio track'}`; art.replaceChildren(image);
      } else art.append(artLabel);
      const spectrumWrap = document.createElement('div'); spectrumWrap.className = 'media-visualizer-wrap';
      const canvas = document.createElement('canvas'); canvas.className = 'media-visualizer-canvas'; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'Audio-reactive frequency visualizer');
      const metrics = document.createElement('div'); metrics.className = 'media-audio-metrics';
      const bands = addText(metrics, 'span', '', 'Sub 0 · Bass 0 · Mid 0 · High 0');
      const beat = addText(metrics, 'span', '', 'Tempo estimate —');
      spectrumWrap.append(canvas, metrics); stage.append(art, spectrumWrap);
      media.className = 'media-audio-element'; frame.append(media);
      const tools = document.createElement('div'); tools.className = 'media-audio-tools';
      const visualToggleLabel = document.createElement('label'); visualToggleLabel.className = 'media-toggle media-visualizer-toggle';
      const visualToggle = document.createElement('input'); visualToggle.type = 'checkbox'; visualToggle.checked = settings.visualizer; visualToggle.setAttribute('aria-label', 'Audio visualizer on');
      visualToggleLabel.append(visualToggle, document.createTextNode('Visualizer'));
      const visualMode = document.createElement('select'); visualMode.setAttribute('aria-label', 'Visualizer mode');
      for (const [value, label] of [['bars', 'Spectrum bars'], ['wave', 'Waveform'], ['radial', 'Radial']]) { const option = document.createElement('option'); option.value = value; option.textContent = label; option.selected = settings.visualMode === value; visualMode.append(option); }
      const coverButton = document.createElement('button'); coverButton.type = 'button'; coverButton.className = 'media-small-button'; coverButton.dataset.playerAction = 'cover'; coverButton.textContent = cover ? 'Change artwork' : 'Add artwork';
      tools.append(visualToggleLabel, visualMode);
      if (!linkedItem) tools.append(coverButton);
      stage.append(tools);
      if (item.kind === 'file' || sameOrigin(item.url)) {
        try {
          activeEngine = new window.HexiGridAudioEngine(media);
          activeVisualizer = new window.HexiGridMediaVisualizer(canvas, { onMetrics(value) {
            bands.textContent = `Sub ${Math.round(value.bands.subBass * 100)} · Bass ${Math.round(value.bands.bass * 100)} · Mid ${Math.round(value.bands.mid * 100)} · High ${Math.round(value.bands.treble * 100)} · RMS ${Math.round(value.rms * 100)}%`;
            beat.textContent = value.bpm ? `Tempo estimate ~${value.bpm} BPM` : 'Tempo estimate —';
          } });
          activeVisualizer.setMode(settings.visualMode);
          activeEngine.apply(settings);
          const syncVisualizer = () => {
            const enabled = settings.visualizer && !reducedMotion.matches;
            visualToggle.disabled = reducedMotion.matches;
            visualToggle.checked = enabled;
            visualToggleLabel.title = reducedMotion.matches ? 'Disabled by reduced motion preference' : '';
            visualMode.disabled = !enabled;
            spectrumWrap.hidden = !enabled || media.paused || media.ended;
            if (spectrumWrap.hidden || document.hidden || !routeIsMedia()) activeVisualizer.stop();
            else activeVisualizer.start(activeEngine);
          };
          visualToggle.addEventListener('change', () => {
            settings.visualizer = visualToggle.checked; saveSettings(); syncVisualizer();
          }, { signal });
          visualMode.addEventListener('change', () => { settings.visualMode = visualMode.value; saveSettings(); activeVisualizer.setMode(settings.visualMode); }, { signal });
          for (const event of ['play', 'pause', 'ended']) media.addEventListener(event, syncVisualizer, { signal });
          reducedMotion.addEventListener('change', syncVisualizer, { signal });
          document.addEventListener('visibilitychange', syncVisualizer, { signal });
          window.addEventListener('hexigrid:view-change', syncVisualizer, { signal });
          syncVisualizer();
        } catch (error) {
          canvas.hidden = true; tools.hidden = true;
          bands.textContent = 'Live spectrum unavailable in this browser.'; beat.textContent = error.message;
        }
      } else {
        canvas.hidden = true; tools.hidden = true;
        bands.textContent = 'Remote audio server does not allow live audio analysis.'; beat.textContent = 'Playback controls remain available.';
        announce('Remote playback is supported. Its server does not permit HexiGrid’s local visualizer or equalizer.');
      }
      coverButton.addEventListener('click', () => { coverPicker.dataset.mediaId = item.id; coverPicker.click(); }, { signal });
    }
    frame.append(stage);
    const controls = createPlaybackControls(item, media, signal); frame.append(controls);
    if (!linkedItem) appendMetadata(frame, item, signal);
    player.replaceChildren(frame);
    if (autoplay) await startPlayback(media);
    else announce(`${item.type === 'audio' ? 'Audio' : 'Video'} ready. Press Play to start.`);
  }

  window.HexiGridPlayAgentMedia = ({ id, title, fileName, url }) => {
    const type = kindForExtension(extension(fileName));
    if (!type || !sameOrigin(url)) return;
    void playItem(id, { linkedItem: { id, title, fileName, type, kind: 'file', url } })
      .then(() => player.scrollIntoView({ block: 'nearest' }))
      .catch(error => { if (error.name !== 'AbortError') announce(error.message); });
  };
  window.HexiGridPlayAgentMedia.supports = fileName => Boolean(kindForExtension(extension(fileName)));

  function createMetadataEditor(item, signal) {
    const form = document.createElement('form'); form.className = 'media-metadata-editor';
    const fields = [
      ['title', 'Title', item.title || item.fileName || ''],
      ['artist', 'Artist', item.artist || ''],
      ['album', 'Album', item.album || '']
    ];
    for (const [key, labelText, value] of fields) {
      const label = document.createElement('label'); label.textContent = labelText;
      const input = document.createElement('input'); input.type = 'text'; input.maxLength = 180; input.value = value; input.dataset.metadata = key; input.setAttribute('aria-label', labelText);
      label.append(input); form.append(label);
    }
    form.addEventListener('submit', event => event.preventDefault(), { signal });
    form.addEventListener('change', async event => {
      const input = event.target.closest('[data-metadata]'); if (!input) return;
      try {
        await saveMediaDetails(item.id, { [input.dataset.metadata]: input.value.trim().slice(0, 180) });
        announce('Track details saved on this device.');
      } catch (error) { announce(error.message); }
    }, { signal });
    return form;
  }

  function paintMatch(target, item) {
    target.replaceChildren();
    const match = item.metadataMatch;
    const episode = match?.episode;
    if (match?.seriesTitle || match?.year) {
      addText(target, 'strong', '', [match.seriesTitle, match.year].filter(Boolean).join(' · '));
    }
    if (episode) addText(target, 'strong', '', `Season ${episode.season}, episode ${episode.number} · ${episode.title}`);
    if (match?.seasons?.length) addText(target, 'p', 'media-source-note', `${match.seasons.length} seasons · ${match.episodes?.length || 0} episode details copied`);
    if (item.summary) addText(target, 'p', 'media-source-note', item.summary);
    if (match?.source && /^https:\/\//i.test(match.source)) {
      const link = addText(target, 'a', '', `View on ${{ tvmaze: 'TVmaze', musicbrainz: 'MusicBrainz', wikipedia: 'Wikipedia' }[match.provider] || 'source site'}`);
      link.href = match.source;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    target.hidden = !target.childElementCount;
  }

  function appendMetadata(frame, item, signal) {
    const editor = createMetadataEditor(item, signal);
    const matchNode = addText(frame, 'div', 'media-match-details', '');
    paintMatch(matchNode, item);
    frame.append(editor);
    const lookup = window.HexiGridMediaMetadata?.create(item, signal, {
      currentTitle: () => editor.elements[0].value,
      onArtwork: cover => saveMediaDetails(item.id, { coverMimeType: cover.type }, { cover }),
      onApply: async (match, cover) => {
        const changes = { summary: match.summary || '', metadataMatch: match };
        for (const key of ['title', 'artist', 'album']) if (match[key]) changes[key] = match[key];
        if (cover) changes.coverMimeType = cover.type;
        await saveMediaDetails(item.id, changes, { cover });
        for (const input of editor.elements) if (Object.hasOwn(changes, input.dataset.metadata)) input.value = changes[input.dataset.metadata];
      },
    });
    if (lookup) frame.append(lookup);
    if (item.type === 'video' || item.kind === 'embed') {
      const artwork = addText(matchNode, 'div', 'media-match-artwork', '');
      void store.cover(item.id).then(cover => {
        if (cover && !signal.aborted && !activeCoverUrl) paintArtwork(artwork, item, cover);
      }).catch(() => {});
    }
  }

  function paintArtwork(art, item, cover) {
    if (activeCoverUrl) URL.revokeObjectURL(activeCoverUrl);
    activeCoverUrl = URL.createObjectURL(cover);
    const image = document.createElement('img');
    image.src = activeCoverUrl;
    image.alt = `Artwork for ${item.title || item.fileName || 'media'}`;
    art.replaceChildren(image);
    if (art.classList.contains('media-match-artwork')) art.parentElement.hidden = false;
  }

  async function saveMediaDetails(id, changes, files) {
    const updated = await store.patch(id, changes, files);
    records = records.map(row => row.id === id ? updated : row);
    renderLibrary();
    if (activeItem?.id !== id) return updated;
    activeItem = updated;
    const title = player.querySelector('.media-player-title');
    if (title) title.textContent = updated.title || updated.fileName || 'Untitled media';
    const match = player.querySelector('.media-match-details');
    const separateArt = match?.querySelector('.media-match-artwork');
    if (match) {
      paintMatch(match, updated);
      if (separateArt) { match.append(separateArt); if (separateArt.childElementCount) match.hidden = false; }
    }
    const art = player.querySelector('.media-artwork, .media-match-artwork');
    if (art && files?.cover) paintArtwork(art, updated, files.cover);
    return updated;
  }

  function renderSettings() {
    byId('hostMediaEqPreset').value = settings.preset;
    byId('hostMediaCompressor').checked = Boolean(settings.compressor);
    byId('hostMediaPitch').checked = Boolean(settings.pitch);
    byId('hostMediaBass').value = String(settings.bass); byId('hostMediaBassValue').textContent = `${settings.bass} dB`;
    byId('hostMediaPan').value = String(settings.pan); byId('hostMediaPanValue').textContent = Math.abs(settings.pan) < 0.03 ? 'Center' : `${Math.round(Math.abs(settings.pan) * 100)}% ${settings.pan < 0 ? 'left' : 'right'}`;
    byId('hostMediaPreamp').value = String(settings.preamp); byId('hostMediaPreampValue').textContent = `${settings.preamp} dB`;
    const bands = byId('hostMediaEqBands'); bands.replaceChildren();
    FREQUENCIES.forEach((frequency, index) => {
      const label = document.createElement('label'); label.className = 'media-eq-band';
      const title = document.createElement('span'); title.textContent = frequency >= 1000 ? `${frequency / 1000}k` : String(frequency);
      const slider = document.createElement('input'); slider.type = 'range'; slider.min = '-12'; slider.max = '12'; slider.step = '1'; slider.value = String(settings.bands[index]); slider.dataset.bandIndex = String(index); slider.setAttribute('aria-label', `${frequency} hertz equalizer`);
      const value = document.createElement('output'); value.textContent = `${settings.bands[index]} dB`;
      label.append(title, slider, value); bands.append(label);
    });
  }

  function applyAudioSettings() { activeEngine?.apply(settings); }

  byId('hostMediaAddFiles').addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => void addFiles(picker.files));
  byId('hostMediaAddLink').addEventListener('click', () => {
    const form = byId('hostMediaLinkForm'); form.hidden = !form.hidden;
    if (!form.hidden) byId('hostMediaLinkUrl').focus();
  });
  byId('hostMediaLinkCancel').addEventListener('click', () => { const form = byId('hostMediaLinkForm'); form.hidden = true; form.reset(); });
  byId('hostMediaLinkForm').addEventListener('submit', event => {
    event.preventDefault();
    void addLink(byId('hostMediaLinkUrl').value, byId('hostMediaLinkTitle').value).catch(error => announce(error.message));
  });
  coverPicker.addEventListener('change', async () => {
    const file = coverPicker.files?.[0]; const item = records.find(row => row.id === coverPicker.dataset.mediaId);
    coverPicker.value = ''; if (!file || !item) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) { announce('Choose a PNG, JPEG, or WebP cover image under 8 MB.'); return; }
    try {
      await saveMediaDetails(item.id, { coverMimeType: file.type }, { cover: file });
      announce('Artwork saved in the local library.');
    } catch (error) { announce(error.message); }
  });
  byId('hostMediaImport').addEventListener('click', () => byId('hostMediaImportFile').click());
  byId('hostMediaImportFile').addEventListener('change', event => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importLibrary(file).catch(error => announce(error.message));
  });
  relinkPicker.addEventListener('change', async () => {
    const file = relinkPicker.files?.[0];
    const item = records.find(row => row.id === relinkPicker.dataset.mediaId && !row.removedAt);
    relinkPicker.value = '';
    if (!file || !item) return;
    const ext = extension(file.name);
    if (kindForExtension(ext) !== item.type) { announce(`Choose a supported ${item.type} file for this item.`); return; }
    try {
      await saveMediaDetails(item.id, { fileName: file.name, mimeType: mimeForExtension(ext, file.type), size: file.size, pendingFile: false }, { file });
      if (activeItem?.id === item.id) await playItem(item.id);
      announce('Original file attached.');
    } catch (error) { announce(error.message); }
  });
  library.addEventListener('click', async event => {
    const button = event.target.closest('[data-media-action]'); if (!button || button.disabled) return;
    const action = button.dataset.mediaAction; const id = button.dataset.mediaId;
    if (action === 'play') {
      if (activeItem?.id === id && activeMedia && !activeMedia.error && activeMedia.isConnected) {
        if (activeMedia.paused) await startPlayback(activeMedia);
      } else await playItem(id, { autoplay: true }).catch(error => announce(error.message));
      if (routeIsMedia() && activeItem?.id === id && activeItem.type === 'video') {
        const video = activeMedia || player.querySelector('iframe');
        const bounds = video?.getBoundingClientRect();
        if (bounds && (bounds.top < 0 || bounds.bottom > window.innerHeight)) {
          video.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      }
      return;
    }
    if (!['remove', 'restore', 'delete-forever', 'empty-trash'].includes(action)) return;
    const item = records.find(row => row.id === id);
    button.disabled = true;
    try {
      let message = 'The library changed. Nothing was changed by this action.';
      if (action === 'remove' || action === 'restore') {
        if (!item) return;
        const updated = action === 'remove' ? await store.moveToTrash(id) : await store.restore(item);
        if (updated) {
          records = records.map(row => row.id === id ? updated : row);
          message = action === 'remove' ? 'Item moved to Recently removed. Restore it or delete it permanently there.' : 'Item restored to the library.';
        }
      } else {
        const items = records.filter(row => row.removedAt && (action === 'empty-trash' || row.id === id));
        if (!items.length) return;
        const target = action === 'delete-forever' ? `“${item.title || item.fileName}”` : `${items.length} removed item${items.length === 1 ? '' : 's'}`;
        if (!window.confirm(`Permanently delete ${target} and free local storage? This cannot be undone.`)) return;
        const deleted = new Set(await store.deleteRemoved(items));
        records = records.filter(row => !deleted.has(row.id));
        if (deleted.size) message = `Permanently deleted ${deleted.size} removed item${deleted.size === 1 ? '' : 's'} and any local files and artwork.`;
      }
      reconcileSelection();
      if (await refresh()) announce(message);
      else renderLibrary();
    } catch (error) { announce(error.message); }
    finally { button.disabled = false; }
  });
  for (const id of ['hostMediaFilter', 'hostMediaCollection', 'hostMediaType', 'hostMediaSort']) byId(id).addEventListener('input', renderLibrary);

  byId('hostMediaEqPreset').addEventListener('change', event => {
    settings.preset = event.target.value;
    if (PRESETS[settings.preset]) settings.bands = PRESETS[settings.preset].slice();
    renderSettings(); applyAudioSettings(); saveSettings();
  });
  byId('hostMediaEqBands').addEventListener('input', event => {
    const input = event.target.closest('[data-band-index]'); if (!input) return;
    const index = Number(input.dataset.bandIndex); settings.bands[index] = Number(input.value); settings.preset = 'custom';
    input.parentElement.querySelector('output').textContent = `${input.value} dB`; byId('hostMediaEqPreset').value = 'custom'; applyAudioSettings(); saveSettings();
  });
  for (const [id, key] of [['hostMediaBass', 'bass'], ['hostMediaPan', 'pan'], ['hostMediaPreamp', 'preamp']]) {
    byId(id).addEventListener('input', event => {
      settings[key] = Number(event.target.value);
      const output = byId(`${id}Value`);
      output.textContent = key === 'pan' ? (Math.abs(settings.pan) < 0.03 ? 'Center' : `${Math.round(Math.abs(settings.pan) * 100)}% ${settings.pan < 0 ? 'left' : 'right'}`) : `${settings[key]} dB`;
      applyAudioSettings(); saveSettings();
    });
  }
  byId('hostMediaCompressor').addEventListener('change', event => { settings.compressor = event.target.checked; applyAudioSettings(); saveSettings(); });
  byId('hostMediaPitch').addEventListener('change', event => { settings.pitch = event.target.checked; if (activeMedia) applyPitchPreference(activeMedia); saveSettings(); });

  function syncLibrarySession() {
    if (guestLibrary === temporaryLibrary()) return;
    guestLibrary = temporaryLibrary();
    ++libraryGeneration;
    disposePlayer();
    records = [];
    selectedId = '';
    settings = readSettings();
    if (routeIsMedia()) void refresh();
  }
  window.addEventListener('hexigrid:workspace-unlocked', syncLibrarySession);
  window.addEventListener('hexigrid:temporary-workspace-closed', syncLibrarySession);
  window.addEventListener('hexigrid:view-change', event => {
    if (event.detail?.view === 'media') void refresh();
  });
  window.HexiGridMediaWorkbench = async (tool, { operation, value, offset = 0 }) => {
    if (tool === 'device.media-list') {
      const items = (await store.list()).filter(item => !item.removedAt);
      return { items: items.slice(offset, offset + 20).map(({ id, title, artist, kind }) => ({ id, title, artist, kind })),
        nextOffset: offset + 20 < items.length ? offset + 20 : null };
    }
    if (tool === 'device.media-control' && operation === 'select') {
      if (typeof value !== 'string') throw new Error('Select a media item by its library ID.');
      await refresh();
      await playItem(value);
      if (activeItem?.id !== value) throw new Error('Media item unavailable.');
    }
    const media = activeMedia;
    if (tool === 'device.media-control' && operation !== 'select') {
      if (!media) throw new Error('Select a local audio or video item first.');
      if (operation === 'pause') media.pause();
      else if (operation === 'play') { await activeEngine?.resume(); await media.play(); }
      else if (operation === 'seek' && Number.isFinite(value) && value >= 0 && value <= media.duration) media.currentTime = value;
      else if (operation === 'volume' && Number.isFinite(value) && value >= 0 && value <= 1) {
        settings.volume = media.volume = value;
        saveSettings();
      }
      else if (operation === 'mute' && typeof value === 'boolean') media.muted = value;
      else throw new Error('Use select (library ID), play, pause, seek (seconds), volume (0–1), or mute (boolean).');
      if (activeMedia !== media) throw new Error('The selected player changed.');
    }
    return { item: activeItem?.id || null, title: activeItem?.title || null, playing: Boolean(media && !media.paused),
      seconds: media?.currentTime ?? null, duration: Number.isFinite(media?.duration) ? media.duration : null,
      volume: media?.volume ?? null, muted: media?.muted ?? null };
  };
  window.addEventListener('pagehide', () => { disposePlayer(); });
  window.addEventListener('pageshow', event => { if (event.persisted && routeIsMedia()) void refresh(); });
  window.addEventListener('hexigrid:refresh-entertainment', () => { if (routeIsMedia()) void refresh(); });
  retry.addEventListener('click', () => { void refresh(); });

  renderSettings();
  showSelectionHint();
  if (routeIsMedia()) void refresh();
})();
