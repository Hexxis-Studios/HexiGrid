(() => {
  function append(parent, tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  async function request(module, input, signal) {
    if (isStandaloneBrowser()) return module.lookupMediaMetadata(input, { signal });
    return api('/api/media/metadata', { method: 'POST', body: JSON.stringify(input), signal });
  }

  async function artwork(module, image, signal) {
    if (isStandaloneBrowser()) return module.downloadMetadataArtwork(image, { signal });
    return api('/api/media/artwork', { method: 'POST', body: JSON.stringify({ image }), signal, imageBlob: true });
  }

  function create(item, signal, { currentTitle, onApply, onArtwork }) {
    const root = document.createElement('details');
    root.className = 'media-lookup';
    append(root, 'summary', 'Look up track or video details');
    const form = append(root, 'form', '', 'media-lookup-form');
    const provider = append(append(form, 'label', 'Provider'), 'select');
    const options = { local: 'Local only', musicbrainz: 'MusicBrainz · albums', tvmaze: 'TVmaze · shows and episodes', wikipedia: 'Wikipedia · films and other media' };
    for (const [value, title] of Object.entries(options)) {
      const option = append(provider, 'option', title);
      option.value = value;
      option.disabled = value === 'musicbrainz' && isStandaloneBrowser();
    }
    if (item.metadataMatch && !provider.querySelector(`option[value="${CSS.escape(item.metadataMatch.provider)}"]`)?.disabled) {
      if (Object.hasOwn(options, item.metadataMatch.provider)) provider.value = item.metadataMatch.provider;
    }
    const title = append(append(form, 'label', 'Search title'), 'input');
    title.type = 'search';
    title.maxLength = 160;
    const episodeFields = append(form, 'div', '', 'media-episode-fields');
    const season = append(append(episodeFields, 'label', 'Season (optional)'), 'input');
    const episode = append(append(episodeFields, 'label', 'Episode (optional)'), 'input');
    for (const field of [season, episode]) {
      field.type = 'number';
      field.min = '1';
      field.max = '10000';
      field.inputMode = 'numeric';
    }
    const button = append(form, 'button', 'Find matches', 'secondary-button');
    button.type = 'submit';
    const status = append(root, 'p', '', 'media-source-note');
    status.setAttribute('role', 'status');
    const results = append(root, 'div', '', 'media-lookup-results');
    const importedArtwork = item.metadataMatch?.importedArtwork;
    if (importedArtwork && !item.coverMimeType) {
      const restore = append(root, 'button', 'Restore imported artwork', 'secondary-button');
      restore.type = 'button';
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        status.textContent = 'Fetching artwork from its original provider…';
        try {
          const module = await import('/media-metadata.mjs');
          const cover = await artwork(module, importedArtwork, signal);
          if (signal.aborted) return;
          await onArtwork(cover);
          status.textContent = 'Artwork saved on this device.';
          restore.remove();
        } catch {
          if (signal.aborted) return;
          status.textContent = 'This artwork is unavailable. You can choose an image from this device.';
          restore.disabled = false;
        }
      }, { signal });
    }
    let busy = false;
    let requestController;
    function syncProvider() {
      episodeFields.hidden = provider.value !== 'tvmaze';
      button.disabled = busy || provider.value === 'local';
      title.disabled = provider.value === 'local';
      status.textContent = provider.value === 'local'
        ? 'Edit the fields above to keep details on this device.'
        : 'Only the search title is sent for a lookup. Pick a match before saving it.';
    }
    syncProvider();
    root.addEventListener('toggle', () => { if (root.open && !title.value) title.value = currentTitle().slice(0, 160); }, { signal });
    provider.addEventListener('change', () => {
      requestController?.abort();
      requestController = null;
      busy = false;
      results.replaceChildren();
      syncProvider();
    }, { signal });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const key = provider.value;
      if (busy || key === 'local') return;
      const titleQuery = title.value.trim();
      if (!titleQuery) { status.textContent = 'Enter a title to search.'; title.focus(); return; }
      const numbers = key === 'tvmaze' && (season.value || episode.value)
        ? { season: Number(season.value), episode: Number(episode.value) } : null;
      if (numbers && (!numbers.season || !numbers.episode)) {
        status.textContent = 'Enter both a season and an episode, or clear both for a show match.';
        return;
      }
      requestController?.abort();
      const current = new AbortController();
      requestController = current;
      const requestSignal = AbortSignal.any([signal, current.signal]);
      busy = true;
      button.disabled = true;
      results.replaceChildren();
      status.textContent = 'Looking up matches…';
      try {
        const module = await import('/media-metadata.mjs');
        const { matches } = await request(module, { provider: key, query: titleQuery }, requestSignal);
        if (requestSignal.aborted) return;
        status.textContent = matches.length ? 'Choose the correct match.' : 'No matches. Try a different title or provider.';
        for (const match of matches) {
          const row = append(results, 'article', '', 'media-lookup-result');
          const detail = append(row, 'div');
          append(detail, 'strong', [match.title, match.year].filter(Boolean).join(' · '));
          if (match.artist || match.summary) append(detail, 'p', match.artist || match.summary, 'media-source-note');
          const use = append(row, 'button', 'Use this match', 'secondary-button');
          use.type = 'button';
          use.setAttribute('aria-label', `Use match for ${match.title}${match.year ? `, ${match.year}` : ''}`);
          use.addEventListener('click', async () => {
            if (busy || requestSignal.aborted) return;
            busy = true;
            provider.disabled = button.disabled = use.disabled = true;
            status.textContent = 'Saving the selected match…';
            try {
              const episodeInfo = numbers ? (await request(module, { provider: key, showId: match.id, ...numbers }, requestSignal)).episode : null;
              const cover = match.image ? await artwork(module, match.image, requestSignal).catch(() => null) : null;
              if (requestSignal.aborted) return;
              await onApply({
                provider: key, title: match.title, artist: match.artist, album: match.album,
                summary: episodeInfo?.summary || match.summary, year: match.year, source: match.source, episode: episodeInfo
              }, cover);
              status.textContent = match.image && !cover ? 'Details saved. The provider’s artwork was unavailable.' : 'Match saved in your library.';
              results.replaceChildren();
            } catch (error) { if (!requestSignal.aborted) status.textContent = error.message; }
            finally {
              if (!requestSignal.aborted) {
                busy = false;
                provider.disabled = button.disabled = use.disabled = false;
              }
            }
          }, { signal });
        }
      } catch (error) { if (!requestSignal.aborted) status.textContent = error.message || 'Lookup unavailable. Try another provider.'; }
      finally {
        if (!requestSignal.aborted) { busy = false; button.disabled = false; }
      }
    }, { signal });
    return root;
  }

  window.HexiGridMediaMetadata = Object.freeze({ create });
})();
