(() => {
  function shelfProject(item) {
    const parts = item.project.split('/');
    const title = item.title || parts.at(-1).replace(/[-_]+/g, ' ');
    const folder = parts.slice(0, -1).join(' / ');
    const count = `${item.files} ${item.files === 1 ? 'file' : 'files'}`;
    return {
      ...item, title,
      description: item.agent || [folder, count].filter(Boolean).join(' · '),
      searchText: [title, item.project, item.agent].join('\n').toLocaleLowerCase()
    };
  }

  function matchingProjects(projects, query) {
    if (!query.trim()) return projects;
    const terms = query.trim().replaceAll('\\', '/').toLocaleLowerCase().split(/\s+/);
    return projects.filter(item => terms.every(term => item.searchText.includes(term)));
  }

  function visibleProjects(shown, index, list) {
    if (list) return shown.map((project, position) => ({ project, position, offset: 0 }));
    if (!shown.length) return [];
    // Only the center and its two neighbors need a preview, even on large shelves.
    const offsets = shown.length === 1 ? [0] : shown.length === 2 ? [0, index ? -1 : 1] : [-1, 0, 1];
    return offsets.map(offset => {
      const position = (index + offset + shown.length) % shown.length;
      return { project: shown[position], position, offset };
    });
  }

  function reusableMedia(previous, next, tagName) {
    if (!previous || previous.project !== next.project ||
        previous.landing !== next.landing || previous.cover !== next.cover) return false;
    if (next.landing || next.cover) {
      // Retry failed requests (canvas fallbacks) and synced files without a revision.
      return tagName !== 'CANVAS' && !!next.previewRevision && previous.previewRevision === next.previewRevision;
    }
    // Generated art uses the revision as its seed and the file names for the motif.
    return previous.coverRevision === next.coverRevision &&
      JSON.stringify(previous.coverFiles) === JSON.stringify(next.coverFiles);
  }

  window.HexiGridDimensionShelf = (root, { open, loadPreview }) => {
    const find = selector => root.querySelector(selector);
    const track = find('[data-shelf-track]');
    const search = find('[data-shelf-search]');
    const listButton = find('[data-shelf-list]');
    const status = find('[data-shelf-status]');
    const nav = find('[data-shelf-nav]');
    const motion = window.HexiGridDimensionZone(find('canvas'), find('[data-shelf-motion]'));
    let projects = [], shown = [], index = 0, revision = 0;
    let list = false, active = false, drag, suppressClickUntil = 0;
    let media = new Map();

    function mediaFor(project) {
      const key = project.project;
      if (media.has(key)) return media.get(key);
      const cover = !project.landing && project.cover;
      if (!project.landing && !cover) {
        const canvas = window.HexiGridDimensionCover(project);
        media.set(key, canvas);
        return canvas;
      }
      const node = document.createElement(cover ? 'img' : 'iframe');
      node.className = 'dimension-shelf-cover';
      node.setAttribute('aria-hidden', 'true');
      node.inert = true;
      if (cover) node.alt = '';
      else {
        node.title = `Landing preview of ${project.title}`;
        node.setAttribute('sandbox', 'allow-scripts');
        node.tabIndex = -1;
      }
      node.referrerPolicy = 'no-referrer';
      media.set(key, node);
      const params = new URLSearchParams({ project: key, ...(cover ? { file: cover } : { thumbnail: '1' }) });
      const operation = cover ? 'cover' : 'preview';
      const stillCurrent = media;
      const fallback = () => {
        if (media !== stillCurrent || media.get(key) !== node || !active) return;
        const canvas = window.HexiGridDimensionCover(project);
        media.set(key, canvas);
        node.replaceWith(canvas);
      };
      node.addEventListener('error', fallback, { once: true });
      void api(`/api/dimensions/${operation}?${params}`, { method: 'POST', body: '{}' }).then(result => {
        if (media !== stillCurrent || !active || media.get(key) !== node) return;
        if (cover) node.src = result.url;
        else loadPreview(node, result);
      }).catch(fallback);
      return node;
    }

    function render(moveFocus = false) {
      const current = shown[index];
      const visible = visibleProjects(shown, index, list);
      const keep = new Set(visible.map(({ project }) => project.project));
      for (const key of media.keys()) if (!keep.has(key) || list || !active) media.delete(key);
      const existing = new Map([...track.children].map(card => [card.dataset.project, card]));
      for (const [key, card] of existing) if (!keep.has(key)) card.remove();
      for (const { project, position, offset } of visible) {
        let card = existing.get(project.project);
        if (!card) {
          card = document.createElement('button');
          card.type = 'button';
          card.className = 'dimension-shelf-card';
          card.dataset.project = project.project;
          const details = document.createElement('span');
          details.className = 'dimension-shelf-card-copy';
          details.append(document.createElement('strong'), document.createElement('small'));
          card.append(details);
          track.append(card);
        }
        card.querySelector('strong').textContent = project.title;
        card.querySelector('small').textContent = project.description;
        card.title = `${project.title} · ${project.description}`;
        card.tabIndex = list || project === current ? 0 : -1;
        card.dataset.position = position;
        card.style.setProperty('--turn', `${offset * 55}deg`);
        card.style.zIndex = String(2 - Math.abs(offset));
        card.classList.toggle('active', project === current);
        if (project === current) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
        const previous = card.querySelector('.dimension-shelf-cover');
        const cover = list || !active ? null : mediaFor(project);
        if (previous && previous !== cover) previous.remove();
        if (cover && cover.parentElement !== card) card.prepend(cover);
        if (list && track.children[position] !== card) track.insertBefore(card, track.children[position] || null);
      }
      track.classList.toggle('list', list);
      track.hidden = !shown.length;
      nav.hidden = list || shown.length < 2;
      find('[data-shelf-count]').textContent = current ? `${index + 1} / ${shown.length}` : '';
      status.textContent = !projects.length ? 'Projects appear here when you or an agent adds them to Dimensions.'
        : !shown.length ? 'No matching projects.'
        : list || (search.value.trim() && shown.length === 1) ? `${shown.length} ${shown.length === 1 ? 'project' : 'projects'}` : '';
      if (moveFocus) track.querySelector('[aria-current=true]')?.focus({ preventScroll: !list });
    }

    function filter(keepProject) {
      shown = matchingProjects(projects, search.value);
      index = Math.max(0, shown.findIndex(item => item.project === keepProject));
      render();
    }
    function cycle(step, moveFocus = false) {
      if (shown.length < 2 || list) return;
      index = (index + step + shown.length) % shown.length;
      render(moveFocus);
    }
    async function refresh(force = false) {
      const attempt = ++revision;
      if (!projects.length) status.textContent = 'Loading projects…';
      try {
        const result = await api('/api/dimensions/shelf');
        if (attempt !== revision || !active) return;
        const focused = shown[index]?.project;
        const cached = new Map();
        for (const item of projects) if (media.has(item.project)) cached.set(item.project, item);
        projects = result.projects.map(shelfProject);
        for (const item of projects) {
          const node = media.get(item.project);
          if (node && (force || !reusableMedia(cached.get(item.project), item, node.tagName))) media.delete(item.project);
        }
        filter(focused);
      } catch (error) {
        if (attempt === revision && active) {
          if (projects.length) render();
          status.textContent = error.message;
        }
      }
    }
    search.addEventListener('input', () => filter(shown[index]?.project));
    search.addEventListener('keydown', event => {
      if (event.isComposing || !shown.length || !['Enter','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const card = track.querySelector('[aria-current=true]');
      if (event.key === 'Enter') card?.click();
      else card?.focus();
    });
    listButton.addEventListener('click', () => {
      list = !list;
      listButton.setAttribute('aria-pressed', String(list));
      listButton.textContent = list ? 'Shelf view' : 'List view';
      render();
      if (list) track.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
    });
    find('[data-shelf-prev]').addEventListener('click', () => cycle(-1));
    find('[data-shelf-next]').addEventListener('click', () => cycle(1));
    track.addEventListener('click', event => {
      const card = event.target.closest('[data-project]');
      if (!card || performance.now() < suppressClickUntil) return;
      const position = Number(card.dataset.position);
      const project = shown[position];
      if (!project) return;
      if (!list && position !== index) { index = position; render(true); return; }
      index = position;
      open(project, card);
    });
    track.addEventListener('keydown', event => {
      if (list || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Home' || event.key === 'End') {
        index = event.key === 'Home' ? 0 : shown.length - 1;
        render(true);
      } else cycle(event.key === 'ArrowRight' ? 1 : -1, true);
    });
    track.addEventListener('pointerdown', event => {
      if (!list && event.button === 0) drag = { id:event.pointerId, x:event.clientX, y:event.clientY };
    });
    window.addEventListener('pointerup', event => {
      if (!drag || drag.id !== event.pointerId) return;
      const x = event.clientX - drag.x, y = event.clientY - drag.y;
      drag = null;
      if (Math.abs(x) > 35 && Math.abs(x) > Math.abs(y)) {
        suppressClickUntil = performance.now() + 350;
        cycle(x < 0 ? 1 : -1);
      }
    });
    track.addEventListener('pointercancel', () => { drag = null; });
    new MutationObserver(() => {
      if (!active) return;
      for (const [key, node] of media) if (node instanceof HTMLCanvasElement) media.delete(key);
      render();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return {
      visible(show) {
        if (active === show) return;
        active = show;
        motion(show);
        // Cards survive hiding. Request their media once the fresh listing arrives.
        if (show) void refresh();
        else {
          ++revision;
          media.clear();
          track.querySelectorAll('.dimension-shelf-cover').forEach(node => node.remove());
        }
      },
      refresh(force) { if (active) return refresh(force); },
      reset() {
        ++revision;
        projects = []; shown = []; index = 0;
        media = new Map();
        search.value = '';
        track.replaceChildren();
        nav.hidden = true;
        status.textContent = '';
        find('[data-shelf-count]').textContent = '';
        if (active) void refresh();
      }
    };
  };
})();
