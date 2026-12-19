// ui.js — all UI panels, buttons, buddy chips, search, context inject
// Exposes: UI object (namespace, not a class)

const UI = (() => {
  let _ns, _cam, _fluid, _renderer;
  let _editingBuddyId = null;
  let _confirmCb      = null;
  let _mapActionFeedbackTimer = 0;
  let _queryPulseTimer = 0;
  let refreshSearch;
  let typeDraft = [];
  let typeDraftRevision = 0;
  const coreTypes = ['AGENT', 'MEMORY', 'SKILL', 'RULE', 'GOAL'];

  function init(ns, cam, fluid, renderer) {
    _ns = ns; _cam = cam; _fluid = fluid; _renderer = renderer;

    const legend = document.getElementById('legend');
    if (legend && matchMedia('(max-width:700px)').matches) legend.open = false;
    const compactActions = matchMedia('(max-width:700px)');
    const syncActionGroups = () => {
      document.querySelectorAll('.map-action-details').forEach((group) => { group.open = !compactActions.matches; });
    };
    syncActionGroups();
    compactActions.addEventListener('change', syncActionGroups);
    const actionGroups = [...document.querySelectorAll('.map-action-details')];
    actionGroups.forEach((group) => {
      group.addEventListener('toggle', () => {
        if (!compactActions.matches || !group.open) return;
        actionGroups.forEach((other) => { if (other !== group) other.open = false; });
      });
      group.querySelectorAll('.map-action-items button').forEach((button) => {
        button.addEventListener('click', () => { if (compactActions.matches) group.open = false; });
      });
    });

    _bindButtons();
    _bindSearch();
    _bindPanel();
    _bindBuddyEdit();
    _bindConfirm();
    _bindNodeTypes();
    renderBuddyChips(ns);
    refreshHUD(ns);
  }

  function renderLegend() {
    const types = new Set([...coreTypes, ..._ns.displayNodes().map(node => node.type),
      ...neuralMapTypeConfig.types.filter(type => !type.archived).map(type => type.id)]);
    const edges = new Set(_ns.displayEdges().map(edge => edge.type || 'RELATED'));
    const container = document.getElementById('legend-content');
    if (!container) return;
    const content = document.createDocumentFragment();
    for (const [key,type] of Object.entries(NODE_TYPES)) {
      if (!types.has(key) || (type.archived && !_ns.displayNodes().some(node => node.type === key))) continue;
      const row = document.createElement('div');
      row.className = 'leg';
      const dot = document.createElement('div');
      dot.className = 'leg-dot';
      dot.style.background = nodeDisplayColor(type);
      dot.style.boxShadow = `0 0 5px ${nodeDisplayColor(type)}`;
      const label = document.createElement('div');
      label.className = 'leg-lbl';
      label.textContent = type.label;
      row.append(dot, label);
      content.appendChild(row);
    }
    const divider = document.createElement('div');
    divider.className = 'leg-divider';
    content.appendChild(divider);
    for (const [key, edge] of Object.entries(EDGE_TYPES)) {
      if (!edges.has(key)) continue;
      const row = document.createElement('div');
      row.className = 'leg leg-edge';
      const line = document.createElement('div');
      line.className = 'leg-line';
      if (key === 'PROPOSED') line.classList.add('leg-dashed-pending');
      else if (key === 'CONTRADICTS') line.classList.add('leg-dashed');
      else line.style.background = edge.color;
      const label = document.createElement('div');
      label.className = 'leg-lbl';
      label.textContent = key === 'RELATED' ? 'RELATED'
        : key === 'PROPOSED' ? 'PENDING LINK' : edge.label.toUpperCase();
      row.append(line, label);
      content.appendChild(row);
    }
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'node-types-edit'; edit.textContent = 'Edit map types';
    edit.addEventListener('click', openNodeTypes);
    content.appendChild(edit);
    container.replaceChildren(content);
  }

  function renderNodeTypeControls() {
    for (const id of ['MEMORY', 'SKILL', 'RULE', 'GOAL']) {
      const button = document.getElementById('btn-' + (id === 'MEMORY' ? 'mem' : id.toLowerCase()));
      if (!button) continue;
      button.textContent = '+ ' + NODE_TYPES[id].label;
      button.style.setProperty('--node-color', nodeDisplayColor(NODE_TYPES[id]));
      button.hidden = NODE_TYPES[id].archived === true;
    }
    const container = document.querySelector('#hud-bl .map-action-items');
    container.querySelectorAll('[data-custom-node-type]').forEach(button => button.remove());
    for (const [id, type] of Object.entries(NODE_TYPES)) {
      if (!id.startsWith('CUSTOM_') || type.archived) continue;
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'type-btn'; button.dataset.customNodeType = id;
      button.textContent = '+ ' + type.label;
      button.style.setProperty('--node-color', nodeDisplayColor(type));
      button.onclick = () => {
        createMemoryDraft(id);
        if (window.matchMedia('(max-width: 700px)').matches) button.closest('details')?.removeAttribute('open');
      };
      container.appendChild(button);
    }
    const filter = document.getElementById('search-type');
    const selected = filter.value;
    filter.replaceChildren(new Option('All types', ''));
    for (const [id, type] of Object.entries(NODE_TYPES)) {
      if (!type.archived || _ns.displayNodes().some(node => node.type === id)) filter.add(new Option(type.label, id));
    }
    filter.value = [...filter.options].some(option => option.value === selected) ? selected : '';
  }

  function openNodeTypes() {
    typeDraftRevision = neuralMapTypeConfig.revision;
    const ids = new Set([...coreTypes, ..._ns.displayNodes().map(node => node.type), ...neuralMapTypeConfig.types.map(type => type.id)]);
    typeDraft = [...ids].filter(id => NODE_TYPES[id]).map(id => ({ id, label:NODE_TYPES[id].label,
      color:NODE_TYPES[id].color, archived:NODE_TYPES[id].archived === true }));
    document.getElementById('node-types-feedback').textContent = '';
    renderNodeTypeDraft();
    document.getElementById('node-types-dialog').showModal();
  }

  function renderNodeTypeDraft() {
    const list = document.getElementById('node-types-list');
    list.replaceChildren();
    for (const type of typeDraft) {
      const row = document.createElement('div'); row.className = 'node-type-row' + (type.archived ? ' is-archived' : '');
      const color = document.createElement('input'); color.type = 'color'; color.value = type.color;
      color.setAttribute('aria-label', `${type.label} color`); color.oninput = () => { type.color = color.value; };
      const label = document.createElement('input'); label.type = 'text'; label.maxLength = 40; label.value = type.label;
      label.setAttribute('aria-label', 'Type name'); label.oninput = () => { type.label = label.value; };
      row.append(color, label);
      if (type.id.startsWith('CUSTOM_')) {
        const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = type.archived ? 'Restore' : 'Remove';
        toggle.onclick = () => { type.archived = !type.archived; renderNodeTypeDraft(); };
        row.append(toggle);
      }
      list.append(row);
    }
  }

  function _bindNodeTypes() {
    const dialog = document.getElementById('node-types-dialog');
    document.getElementById('node-types-close').onclick = () => dialog.close();
    document.getElementById('node-types-add').onclick = () => {
      typeDraft.push({ id:'CUSTOM_' + crypto.randomUUID().replaceAll('-', '').toUpperCase(), label:'New type', color:'#6b56b3', archived:false });
      renderNodeTypeDraft();
      document.querySelector('#node-types-list .node-type-row:last-child input[type="text"]')?.focus();
    };
    document.getElementById('node-types-save').onclick = () => {
      if (typeDraft.some(type => !type.label.trim())) { document.getElementById('node-types-feedback').textContent = 'Give each type a name.'; return; }
      document.getElementById('node-types-save').disabled = true;
      document.getElementById('node-types-feedback').textContent = 'Saving…';
      window.parent?.postMessage({ type:'neural-map-save-types', revision:typeDraftRevision,
        types:typeDraft.map(type => ({ ...type, label:type.label.trim() })) }, window.location.origin);
    };
  }

  function handleNodeTypesResult(message) {
    document.getElementById('node-types-save').disabled = false;
    if (message.saved) document.getElementById('node-types-dialog').close();
    else document.getElementById('node-types-feedback').textContent = message.error || 'Could not save map types.';
  }

  function searchNodes(query, type = '') {
    return _ns && (query || type) ? _ns.searchNodes(query, type) : [];
  }

  function navigateToNode(node) {
    openPanel(node);
    _cam.focusNode(node);
    const panel = document.getElementById('npanel');
    panel.scrollTop = 0;
    panel.focus({ preventScroll: true });
  }

  function appendBatches(list, items, size, noun, renderItem, status) {
    let shown = 0;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'map-show-more';
    list.appendChild(more);
    function appendNext(moveFocus) {
      const end = Math.min(shown + size, items.length);
      let first;
      while (shown < end) {
        const button = renderItem(items[shown++]);
        first ??= button;
        list.insertBefore(button, more);
      }
      if (status && items.length > size) status.textContent = `Showing ${shown} of ${items.length} ${noun}`;
      if (moveFocus) first.focus();
      if (shown < items.length) more.textContent = `Show more ${noun} (${items.length - shown} left)`;
      else more.remove();
    }
    more.onclick = () => appendNext(true);
    appendNext(false);
    list.scrollTop = 0;
  }

  function showMapActionFeedback(message, duration = 2600) {
    const status = document.getElementById('map-action-status');
    if (!status) return;
    window.clearTimeout(_mapActionFeedbackTimer);
    status.textContent = message;
    status.dataset.visible = 'true';
    _mapActionFeedbackTimer = window.setTimeout(() => {
      status.dataset.visible = 'false';
    }, duration);
  }

  function downloadFile(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ── HUD counts ────────────────────────────────────────────
  function refreshHUD(ns) {
    renderNodeTypeControls();
    renderLegend();
    refreshSearch?.();
    const activeBuddy = ns.activeBuddy ? ns.buddyDB[ns.activeBuddy] : null;
    const emptyTitle = document.getElementById('map-empty-title');
    if (emptyTitle) {
      emptyTitle.textContent = activeBuddy?.name
        ? `Give ${activeBuddy.name} a first anchor.`
        : 'Give this mind its first anchor.';
    }
    const emptyState = document.getElementById('map-empty-state');
    // HexiGrid owns the loading and empty states for its embedded agent maps.
    if (emptyState) emptyState.hidden = window.parent !== window || Boolean(activeBuddy?.bboBuddyId) || ns.displayNodes().length > 0;
    const wireButton = document.getElementById('btn-wire');
    if (wireButton) {
      wireButton.disabled = ns.nodes.length < 2;
      wireButton.title = ns.nodes.length < 2
        ? 'Add at least two map-authored nodes to find proximity links.'
        : 'Add missing proximity links between authored nodes. Existing typed links and live HexiGrid links are preserved.';
    }
  }

  // ── Buddy chips ───────────────────────────────────────────
  function renderBuddyChips(ns) {
    const container = document.getElementById('buddy-chips');
    container.replaceChildren();
    const buddyEntries = Object.entries(ns.buddyDB)
      .filter(([, buddy]) => !buddy.bboBuddyId || !ns.currentProfileIds || ns.currentProfileIds.has(buddy.bboBuddyId))
      .sort(([leftId], [rightId]) => Number(rightId === ns.activeBuddy) - Number(leftId === ns.activeBuddy));
    for (const [id, b] of buddyEntries) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'buddy-chip' + (id === ns.activeBuddy ? ' active' : '');
      chip.style.borderColor  = id === ns.activeBuddy ? b.hex : 'rgba(255,255,255,.15)';
      chip.style.boxShadow    = id === ns.activeBuddy ? `0 0 10px ${b.hex}55` : 'none';
      chip.setAttribute('aria-current', id === ns.activeBuddy ? 'true' : 'false');
      chip.setAttribute('aria-label', id === ns.activeBuddy
        ? `Current map for ${b.name}. Activate to edit its profile.`
        : `Switch to ${b.name}'s map.`);
      const avatar = document.createElement(b.avatarImage ? 'img' : 'span');
      avatar.className = b.avatarImage ? 'buddy-chip-avatar' : 'chip-dot';
      if (b.avatarImage) {
        avatar.src = b.avatarImage;
        avatar.alt = '';
        avatar.addEventListener('error', () => {
          avatar.removeAttribute('src');
          avatar.className = 'chip-dot';
          avatar.style.background = b.hex;
          avatar.style.boxShadow = `0 0 5px ${b.hex}`;
        }, { once: true });
      } else {
        avatar.style.background = b.hex;
        avatar.style.boxShadow = `0 0 5px ${b.hex}`;
      }
      avatar.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = b.name;
      label.title = b.name;
      chip.addEventListener('click', () => {
        if (id === ns.activeBuddy) openBuddyEdit(id);
        else {
          ns.switchBuddy(id, (newB) => {
            // Flash overlay
            const ov = document.getElementById('transition-overlay');
            ov.style.background  = `hsla(${newB.hue},65%,16%,1)`;
            ov.style.transition  = 'opacity 0.08s';
            ov.style.opacity     = '1';
            setTimeout(() => {
              ov.style.transition = 'opacity 0.45s';
              ov.style.opacity    = '0';
              renderBuddyChips(ns);
              refreshHUD(ns);
            }, 80);
          });
        }
      });
      chip.append(avatar, label);
      container.appendChild(chip);
    }
  }

  // ── Node panel ────────────────────────────────────────────
  function refreshNodeMeta(n, connections = _ns.connectionsFor(n)) {
    const d         = new Date(n.created);
    const firedStr  = n.lastFired ? new Date(n.lastFired).toLocaleTimeString() : 'NEVER';
    const scopeStr  = n.scope?.includes('ALL') ? 'ALL BUDDIES' :
      (n.scope||[]).map(s => _ns.buddyDB[s]?.name || s).join(', ');
    const confStr   = `${Math.round((n.confidence??1)*100)}%`;
    const meta = document.getElementById('np-meta');
    meta.replaceChildren();
    let lineCount = 0;
    const addLine = (label, value) => {
      if (lineCount++) meta.appendChild(document.createElement('br'));
      meta.appendChild(document.createTextNode(`${label}: ${String(value ?? '')}`));
    };

    addLine('ID', n.id);
    if (n.type === 'GOAL') {
      const status = n.status || (Number(n.progress) >= 1 ? 'complete' : 'active');
      addLine('STATUS', status);
      addLine('PROGRESS', `${Math.round(Math.max(0, Math.min(1, Number(n.progress) || 0)) * 100)}%`);
      if (n.completedAt) addLine('COMPLETED', new Date(n.completedAt).toLocaleString());
    }
    if (n.aiGenerated) {
      meta.appendChild(document.createTextNode(' · '));
      const generated = document.createElement('span');
      generated.style.color = '#ff9944';
      generated.textContent = 'AI GENERATED';
      meta.appendChild(generated);
    }
    addLine('TYPE', n.ti.desc);
    addLine('CONFIDENCE', confStr);
    addLine('SCOPE', scopeStr);
    addLine('CREATED', `${d.toLocaleDateString()} ${d.toLocaleTimeString()}`);
    addLine('LAST FIRED', firedStr);
    addLine('ACTIVATIONS', n.acts);
    addLine('CONNECTIONS', connections.length);
    if (n.hexigridSource) addLine('SOURCE', 'LIVE HEXIGRID DATA · EDIT IN ITS ORIGINAL VIEW');
    if (n.triggers?.length) addLine('TRIGGERS', n.triggers.join(', '));
    if (n.contradictions?.length) addLine('⚠ CONFLICTS', n.contradictions.join(', '));
  }

  function openPanel(n) {
    discardMemoryDraft(_ns._selected === n ? null : _ns._selected);
    _ns._selected = n;
    const panel = document.getElementById('npanel');
    panel.style.display = 'block';

    const title = document.getElementById('np-title');
    title.textContent = `${n.ti.label} · ${n.hexigridSource ? 'HexiGrid source' : n.id}`;
    title.style.color = n.ti.color;
    document.getElementById('np-label').value   = n.label;
    document.getElementById('np-summary').value = n.summary || '';
    document.getElementById('np-detail').value  = n.detail  || '';
    const linkedSource = n.hexigridSource || null;
    const memoryDraft = Boolean(n.hexigridDraft);
    document.getElementById('wrap').classList.toggle('memory-draft-open', memoryDraft);
    panel.classList.toggle('memory-draft', memoryDraft);
    document.getElementById('np-memory-project').value = n.hexigridProjectId || '';
    document.getElementById('np-memory-topic').value = n.hexigridTopicId || '';
    document.getElementById('np-memory-scope-group').hidden = !memoryDraft;
    const connections = _ns.connectionsFor(n);
    document.getElementById('np-label').readOnly = Boolean(linkedSource);
    document.getElementById('np-summary').readOnly = Boolean(linkedSource);
    document.getElementById('np-detail').readOnly = Boolean(linkedSource);
    document.getElementById('np-save').hidden = Boolean(linkedSource);
    document.getElementById('np-save').disabled = Boolean(n.hexigridSaving);
    document.getElementById('np-save').textContent = n.hexigridSaving ? 'SAVING…' : n.hexigridDraft ? 'SAVE MEMORY' : 'SAVE';
    document.getElementById('np-del').hidden = Boolean(linkedSource) || memoryDraft;
    document.getElementById('np-fire').hidden = memoryDraft;
    document.getElementById('np-connections-heading').hidden = memoryDraft;
    document.getElementById('np-conns-list').hidden = memoryDraft;
    document.getElementById('np-open-source').hidden = !linkedSource;
    document.getElementById('np-label-label').textContent = memoryDraft ? 'TITLE' : 'LABEL';
    document.getElementById('np-label').placeholder = memoryDraft ? 'Short title for this memory' : '';
    document.getElementById('np-scope-group').hidden = Boolean(linkedSource) || memoryDraft;
    document.getElementById('np-detail-group').hidden = memoryDraft;
    const summaryLabel = document.getElementById('np-summary-label');
    summaryLabel.replaceChildren();
    if (memoryDraft) {
      summaryLabel.textContent = 'MEMORY CONTENT';
    } else {
      summaryLabel.appendChild(document.createTextNode('SUMMARY '));
      const summaryHint = document.createElement('span');
      summaryHint.style.cssText = 'color:rgba(100,180,100,.5);font-size:9px;';
      summaryHint.textContent = linkedSource ? '· from the linked record' : '';
      summaryLabel.appendChild(summaryHint);
    }
    document.getElementById('np-summary').placeholder = memoryDraft
      ? 'Write the complete memory you want this agent to remember...'
      : 'One sentence: what this node is or does...';
    document.getElementById('np-summary-hint').textContent = memoryDraft
      ? 'The full text is saved as one HexiGrid memory for this agent.'
      : '';

    // Scope buttons
    _renderScopeRow(n);
    document.getElementById('np-scope-group').hidden = Boolean(linkedSource) || memoryDraft;

    refreshNodeMeta(n, connections);

    // Connection list
    const list = document.getElementById('np-conns-list');
    list.replaceChildren();
    if (!connections.length) {
      const empty = document.createElement('div');
      empty.className = 'conn-empty';
      empty.textContent = 'NONE';
      list.appendChild(empty);
    } else {
      appendBatches(list, connections, 32, 'connections', ({ node: cn, relationship }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'conn-item';
        button.setAttribute('aria-label', `${cn.label}, ${cn.ti.label}, ${relationship}`);
        const dot = document.createElement('span');
        dot.className = 'conn-dot';
        dot.style.backgroundColor = nodeDisplayColor(cn.ti);
        dot.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'conn-lbl';
        label.textContent = cn.label;
        const type = document.createElement('span');
        type.className = 'conn-type';
        type.textContent = `${cn.ti.label} · ${relationship}`;
        button.append(dot, label, type);
        button.onclick = () => navigateToNode(cn);
        return button;
      });
    }
  }

  function closePanel() {
    discardMemoryDraft(_ns._selected);
    _ns._selected = null;
    document.getElementById('npanel').style.display = 'none';
    document.getElementById('wrap').classList.remove('memory-draft-open');
  }

  function discardMemoryDraft(n) {
    if (!n?.hexigridDraft) return;
    _ns.nodes = _ns.nodes.filter(item => item !== n);
    _ns.edges = _ns.edges.filter(edge => edge.aId !== n.id && edge.bId !== n.id);
    _ns.nodes.forEach(item => { item.conns = item.conns.filter(id => id !== n.id); });
    if (_ns._laneCount[n.type] > 0) _ns._laneCount[n.type]--;
    _ns.saveToBuddy();
    refreshHUD(_ns);
  }

  function _renderScopeRow(n) {
    const row = document.getElementById('np-scope-row');
    row.replaceChildren();

    const allBtn = document.createElement('button');
    allBtn.className = 'scope-btn' + (n.scope?.includes('ALL') ? ' active' : '');
    allBtn.textContent = 'ALL BUDDIES';
    allBtn.onclick = () => {
      n.scope = n.scope?.includes('ALL') ? n.scope.filter(s => s !== 'ALL') : ['ALL'];
      _renderScopeRow(n);
    };
    row.appendChild(allBtn);

    for (const [bid, b] of Object.entries(_ns.buddyDB)) {
      const isAll = n.scope?.includes('ALL');
      const has   = n.scope?.includes(bid);
      const btn   = document.createElement('button');
      btn.className = 'scope-btn' + (isAll || has ? ' active' : '');
      btn.style.cssText = `border-left:2px solid ${b.hex};${isAll?'opacity:0.5':''}`;
      btn.textContent = b.name.toUpperCase();
      btn.onclick = () => {
        if (isAll) return;
        n.scope = has ? (n.scope||[]).filter(s=>s!==bid) : [...(n.scope||[]), bid];
        _renderScopeRow(n);
      };
      row.appendChild(btn);
    }
  }

  // ── Buddy edit ────────────────────────────────────────────
  function openBuddyEdit(id) {
    _editingBuddyId = id;
    const b = _ns.buddyDB[id];
    const linked = Boolean(b.bboBuddyId);
    document.getElementById('be-title').textContent = linked
      ? (id === _ns.activeBuddy ? 'ACTIVE AGENT MAP' : 'AGENT MAP')
      : (id === _ns.activeBuddy ? 'ACTIVE BUDDY' : 'BUDDY PROFILE');
    const name = document.getElementById('be-name');
    const persona = document.getElementById('be-persona');
    name.value = b.name;
    persona.value = b.persona || '';
    name.readOnly = linked;
    persona.readOnly = linked;
    document.getElementById('be-linked-note').hidden = !linked;
    document.getElementById('be-open-profile').hidden = !linked;
    document.getElementById('be-save').hidden = linked;
    document.getElementById('be-del').hidden = linked;

    const sw = document.getElementById('be-swatches');
    sw.replaceChildren();
    BUDDY_COLORS.forEach((c, i) => {
      const s = document.createElement('div');
      s.className = 'swatch' + (b.colorIdx === i ? ' sel' : '');
      s.style.cssText = `background:${c.hex};box-shadow:0 0 5px ${c.hex}88`;
      s.onclick = () => {
        sw.querySelectorAll('.swatch').forEach(x => x.classList.remove('sel'));
        s.classList.add('sel');
        b.colorIdx = i; b.hue = c.hue; b.hex = c.hex;
        if (id === _ns.activeBuddy) _ns.activeHue = c.hue;
        renderBuddyChips(_ns);
        _ns.saveToBuddy();
      };
      sw.appendChild(s);
    });
    document.getElementById('buddy-edit').style.display = 'block';
  }

  function _bindBuddyEdit() {
    document.getElementById('be-close').onclick = () => {
      document.getElementById('buddy-edit').style.display = 'none';
    };
    document.getElementById('be-open-profile').onclick = () => {
      const buddy = _ns.buddyDB[_editingBuddyId];
      if (!buddy?.bboBuddyId) return;
      window.parent?.postMessage({
        type: 'neural-map-open-source',
        kind: 'agent-profile',
        id: buddy.bboBuddyId,
        agentId: buddy.bboBuddyId
      }, window.location.origin);
      document.getElementById('buddy-edit').style.display = 'none';
    };
    document.getElementById('be-save').onclick = () => {
      if (!_editingBuddyId || !_ns.buddyDB[_editingBuddyId]) return;
      const b = _ns.buddyDB[_editingBuddyId];
      b.name    = document.getElementById('be-name').value.trim() || b.name;
      b.persona = document.getElementById('be-persona').value.trim();
      renderBuddyChips(_ns);
      _ns.saveToBuddy();
      if (_editingBuddyId === _ns.activeBuddy)
        document.title = `Buddy · ${b.name} · Neural Map`;
      document.getElementById('buddy-edit').style.display = 'none';
    };
    document.getElementById('be-del').onclick = () => {
      if (!_editingBuddyId) return;
      const name = _ns.buddyDB[_editingBuddyId]?.name || 'this buddy';
      showConfirm(`DELETE BUDDY\n"${name.toUpperCase()}"?`, () => {
        document.getElementById('buddy-edit').style.display = 'none';
        _ns.deleteBuddy(_editingBuddyId);
        renderBuddyChips(_ns);
        refreshHUD(_ns);
      });
    };
    document.getElementById('btn-new-buddy').onclick = () => {
      const used  = Object.values(_ns.buddyDB).map(b => b.colorIdx);
      let free    = 0;
      for (let i = 0; i < BUDDY_COLORS.length; i++) { if (!used.includes(i)) { free=i; break; } }
      const id    = _ns.createBuddy('New Buddy', free, '');
      _ns.switchBuddy(id, (newB) => {
        const ov = document.getElementById('transition-overlay');
        ov.style.background = `hsla(${newB.hue},65%,16%,1)`;
        ov.style.transition = 'opacity 0.08s'; ov.style.opacity = '1';
        setTimeout(() => {
          ov.style.transition = 'opacity 0.45s'; ov.style.opacity = '0';
          renderBuddyChips(_ns); refreshHUD(_ns);
          setTimeout(() => openBuddyEdit(id), 300);
        }, 80);
      });
    };
  }

  // ── Panel buttons ─────────────────────────────────────────
  function _bindPanel() {
    document.getElementById('np-close').onclick = closePanel;
    document.getElementById('np-open-source').onclick = () => {
      const source = _ns._selected?.hexigridSource;
      if (source) window.parent?.postMessage({ type: 'neural-map-open-source', ...source }, window.location.origin);
    };

    document.getElementById('np-save').onclick = () => {
      const n = _ns._selected; if (!n) return;
      if (n.hexigridDraft) {
        if (n.hexigridSaving) return;
        const buddy = _ns.buddyDB[_ns.activeBuddy];
        const requestId = n.id;
        const label = document.getElementById('np-label').value.trim();
        const summary = document.getElementById('np-summary').value.trim();
        const detail = document.getElementById('np-detail').value.trim();
        const projectId = document.getElementById('np-memory-project').value.trim();
        const topicId = document.getElementById('np-memory-topic').value.trim();
        if (!buddy?.bboBuddyId) {
          document.getElementById('np-meta').textContent = 'This map is not linked to a HexiGrid agent profile.';
          return;
        }
        if (!label || (!summary && !detail)) {
          document.getElementById('np-meta').textContent = 'Add a title and memory text, then save it to HexiGrid Memory.';
          return;
        }
        const button = document.getElementById('np-save');
        n.hexigridSaving = true;
        button.disabled = true;
        button.textContent = 'SAVING…';
        window.parent?.postMessage({
          type: 'neural-map-create-memory', requestId, agentId: buddy.bboBuddyId,
          memoryId: n.hexigridMemoryId, nodeType:n.type, label, summary, detail, projectId, topicId
        }, window.location.origin);
        return;
      }
      n.label   = document.getElementById('np-label').value   || n.label;
      n.summary = document.getElementById('np-summary').value;
      n.detail  = document.getElementById('np-detail').value;
      n.flash   = 0.6;
      _ns.saveToBuddy();
    };

    document.getElementById('np-fire').onclick = () => {
      if (_ns._selected) {
        _ns.firePulse(_ns._selected);
        _fluid.pulse();
        refreshNodeMeta(_ns._selected);
      }
    };

    document.getElementById('np-del').onclick = () => {
      const n = _ns._selected; if (!n) return;
      showConfirm(`DELETE NODE\n"${n.label}"?`, () => {
        const id = n.id;
        _ns.nodes = _ns.nodes.filter(x => x.id !== id);
        _ns.edges = _ns.edges.filter(e => e.aId !== id && e.bId !== id);
        _ns.nodes.forEach(x => { x.conns = x.conns.filter(c => c !== id); });
        if (_ns._laneCount[n.type] > 0) _ns._laneCount[n.type]--;
        closePanel(); _ns.saveToBuddy(); refreshHUD(_ns);
      });
    };
  }

  // ── Bottom buttons ────────────────────────────────────────
  function createMemoryDraft(type = 'MEMORY') {
    const buddy = _ns.buddyDB[_ns.activeBuddy];
    if (!buddy?.bboBuddyId) {
      const title = document.getElementById('map-empty-title');
      if (title) title.textContent = 'Add a HexiGrid agent before saving memory.';
      return;
    }
    const node = _ns.makeNode(type, `New ${NODE_TYPES[type].label.toLowerCase()}`, '', '', _ns.activeBuddy, { transient: true });
    node.hexigridDraft = true;
    node.hexigridMemoryId = `memory-${crypto.randomUUID()}`;
    openPanel(node);
    const name = _ns.buddyDB[_ns.activeBuddy]?.name || 'This agent';
    document.getElementById('np-meta').textContent = `This saves one real HexiGrid memory for ${name}. Chat can use it when memory is on and the chat can access the same project or topic.`;
    document.getElementById('np-label').focus();
  }

  function _bindButtons() {
    document.getElementById('btn-import').onclick = () => {
      const hostImport = window.parent?._nmImport;
      if (typeof hostImport === 'function') hostImport();
    };
    document.getElementById('btn-mem').onclick = () => createMemoryDraft();
    const createForLinkedAgent = (sourceType, localType) => {
      const buddy = _ns.buddyDB[_ns.activeBuddy];
      if (buddy?.bboBuddyId) {
        window.parent?.postMessage({
          type: 'neural-map-create-source',
          agentId: buddy.bboBuddyId,
          sourceType
        }, window.location.origin);
        return;
      }
      _ns.makeNode(localType);
    };
    document.getElementById('btn-skill').onclick = () => createForLinkedAgent('SKILL', 'SKILL');
    document.getElementById('btn-rule').onclick  = () => createForLinkedAgent('RULE', 'RULE');
    document.getElementById('btn-goal').onclick  = () => createForLinkedAgent('GOAL', 'GOAL');

    document.getElementById('btn-query').onclick = () => {
      const input = document.getElementById('search-input');
      const button = document.getElementById('btn-query');
      const query = input.value.trim();
      const type = document.getElementById('search-type').value;
      if (!query && !type) {
        showMapActionFeedback('Enter a search term or choose a node type first.');
        input.focus();
        return;
      }
      const matches = searchNodes(query, type);
      if (!matches.length) {
        showMapActionFeedback('No map nodes match that search.');
        return;
      }
      const targets = matches.slice(0, 4);
      targets.forEach((node, index) => setTimeout(() => {
        _ns.firePulse(node);
        _fluid.pulse();
      }, index * 260));
      button.classList.add('is-querying');
      button.disabled = true;
      window.clearTimeout(_queryPulseTimer);
      _queryPulseTimer = window.setTimeout(() => {
        button.classList.remove('is-querying');
        button.disabled = false;
      }, (targets.length - 1) * 260 + 850);
      showMapActionFeedback(`Pulsing ${targets.length} of ${matches.length} matching nodes.`,
        (targets.length - 1) * 260 + 1500);
    };

    document.getElementById('btn-wire').onclick = () => {
      const result = _ns.smartWireAll();
      if (!result.addedEdgeCount) {
        showMapActionFeedback('No new proximity links found. Existing connections were left intact.');
        return;
      }
      const endpoints = result.nodeIds.slice(0, 4).map(id => _ns.getNode(id)).filter(Boolean);
      endpoints.forEach((node, index) => setTimeout(() => {
        _ns.firePulse(node);
        _fluid.pulse();
      }, index * 160));
      showMapActionFeedback(`${result.addedEdgeCount} new proximity link${result.addedEdgeCount === 1 ? '' : 's'} added. Existing connections were preserved.`);
    };

    document.getElementById('btn-reset').onclick = () => _cam.resetView();

    document.getElementById('btn-ctx').onclick = () => {
      const panel = document.getElementById('ctx-panel');
      const hasMapNodes = _ns.nodes.length > 0;
      const out = hasMapNodes ? _ns.buildContextString() : '';
      document.getElementById('ctx-output').value = out;
      const tokens = out ? Math.round(out.split(/\s+/).length * 1.3) : 0;
      document.getElementById('ctx-tokens').textContent = out ? `~${tokens} tokens estimated` : 'No map-authored nodes to preview yet.';
      document.getElementById('ctx-copy').disabled = !out;
      document.getElementById('ctx-copy-status').textContent = '';
      panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
    };
    document.getElementById('ctx-copy').onclick = async () => {
      const output = document.getElementById('ctx-output');
      const status = document.getElementById('ctx-copy-status');
      if (!output.value) {
        status.textContent = 'There is no map-authored context to copy.';
        return;
      }
      try {
        await navigator.clipboard.writeText(output.value);
        status.textContent = 'Copied to the clipboard. HexiGrid did not send it to chat.';
      } catch {
        output.focus();
        output.select();
        status.textContent = 'Clipboard access is unavailable. The preview text is selected for manual copying.';
      }
    };
    document.getElementById('ctx-close').onclick = () => {
      document.getElementById('ctx-panel').style.display = 'none';
    };

    document.getElementById('btn-export').onclick = () => {
      downloadFile(`hexigrid-neural-map-${Date.now()}.json`, _ns.ai.serialize(), 'application/json');
    };
    document.getElementById('btn-export-csv').onclick = () => {
      downloadFile(`hexigrid-neural-map-${Date.now()}.csv`, _ns.exportCSV(), 'text/csv');
    };

    document.getElementById('btn-clear').onclick = () => {
      showConfirm('CLEAR AUTHORED MAP NODES?\nLinked HexiGrid memories and records will stay.', () => {
        _ns.clearAll();
        closePanel();
        document.getElementById('ctx-panel').style.display = 'none';
        refreshHUD(_ns);
      });
    };

    document.getElementById('btn-empty-add').onclick = () => document.getElementById('btn-mem').click();
    document.getElementById('btn-empty-import').onclick = () => document.getElementById('btn-import').click();
  }

  function handleMemorySaveResult(message) {
    const node = _ns.nodes.find(item => item.id === message.requestId && item.hexigridDraft);
    if (!node) return;
    node.hexigridSaving = false;
    const selected = _ns._selected === node;
    if (selected) {
      const save = document.getElementById('np-save');
      save.disabled = false;
      save.textContent = 'SAVE MEMORY';
    }
    if (!message.saved) {
      if (selected) document.getElementById('np-meta').textContent = message.error || 'HexiGrid could not save this memory. Your draft is still here.';
      return;
    }
    const nodeId = node.id;
    _ns.nodes = _ns.nodes.filter(item => item.id !== nodeId);
    _ns.edges = _ns.edges.filter(edge => edge.aId !== nodeId && edge.bId !== nodeId);
    _ns.nodes.forEach(item => { item.conns = item.conns.filter(id => id !== nodeId); });
    _ns.saveToBuddy();
    if (message.warning) showMapActionFeedback(message.warning);
    if (selected) closePanel();
    refreshHUD(_ns);
  }

  // ── Search ────────────────────────────────────────────────
  function _bindSearch() {
    const input   = document.getElementById('search-input');
    const results = document.getElementById('search-results');
    const typeFilter = document.getElementById('search-type');
    const wrapper = document.getElementById('search-wrap');
    for (const [key, type] of Object.entries(NODE_TYPES)) {
      typeFilter.add(new Option(type.label, key));
    }

    function renderResults() {
      const q = input.value.trim();
      const type = typeFilter.value;
      results.replaceChildren();
      if (!q && !type) { results.style.display = 'none'; return; }

      const matches = searchNodes(q, type);
      const status = document.createElement('div');
      status.className = 'node-search-status';
      status.setAttribute('role', 'status');
      status.textContent = matches.length ? `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}` : 'No matching nodes';
      results.appendChild(status);

      appendBatches(results, matches, 12, 'matches', n => {
        const div = document.createElement('button');
        div.type = 'button';
        div.className = 'sr-item';
        div.setAttribute('aria-label', `${n.label}, ${n.ti.label}`);
        const dot = document.createElement('div');
        dot.className = 'sr-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.style.background = nodeDisplayColor(n.ti);
        dot.style.boxShadow = `0 0 4px ${nodeDisplayColor(n.ti)}`;
        const label = document.createElement('span');
        label.className = 'sr-label';
        label.textContent = n.label;
        const type = document.createElement('span');
        type.className = 'sr-type';
        type.textContent = n.ti.label;
        div.append(dot, label, type);
        div.onclick = () => {
          results.style.display = 'none';
          navigateToNode(n);
        };
        return div;
      });
      results.style.display = 'block';
    }
    input.addEventListener('input', renderResults);
    refreshSearch = () => {
      if (results.style.display === 'block') renderResults();
    };
    input.addEventListener('focus', renderResults);
    typeFilter.addEventListener('change', renderResults);
    wrapper.addEventListener('focusout', (event) => {
      if (!wrapper.contains(event.relatedTarget)) results.style.display = 'none';
    });
    wrapper.addEventListener('keydown', (event) => {
      if (event.isComposing || results.style.display !== 'block') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        input.focus();
        results.style.display = 'none';
      } else if (event.target !== typeFilter && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const buttons = [...results.querySelectorAll('button')];
        const index = buttons.indexOf(event.target);
        const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
        (next < 0 ? input : buttons[next])?.focus();
      } else if (event.target === input && event.key === 'Enter') {
        event.preventDefault();
        results.querySelector('.sr-item')?.click();
      }
    });
  }

  // ── Confirm dialog ────────────────────────────────────────
  function showConfirm(msg, cb) {
    document.getElementById('confirm-msg').textContent = msg;
    document.getElementById('confirm-overlay').style.display = 'flex';
    _confirmCb = cb;
  }

  function _bindConfirm() {
    document.getElementById('confirm-yes').onclick = () => {
      document.getElementById('confirm-overlay').style.display = 'none';
      if (_confirmCb) _confirmCb();
      _confirmCb = null;
    };
    document.getElementById('confirm-no').onclick = () => {
      document.getElementById('confirm-overlay').style.display = 'none';
      _confirmCb = null;
    };
  }

  return { init, openPanel, closePanel, refreshHUD, renderBuddyChips, handleMemorySaveResult, handleNodeTypesResult, showMapActionFeedback };
})();
