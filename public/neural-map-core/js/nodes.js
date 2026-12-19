// nodes.js — Node system, buddy profiles, smart wiring, pulses
//
// NODE TYPES:
//   MEMORY — facts, events, preferences. Has confidence + decay.
//   SKILL  — how to do things. Has proficiency level.
//   RULE   — hard behaviors, persona, boundaries. Highest priority.
//   GOAL   — active objectives + status. Has progress.
//   META   — instructions for how the AI uses this brain. AI reads first.
//   CALL   — saved live-call conversations linked to their HexiGrid transcript.
//
// EDGE TYPES (AI-managed):
//   RELATED    — general connection
//   CAUSES     — A leads to B
//   REQUIRES   — A depends on B
//   SUPPORTS   — A reinforces B
//   CONTRADICTS — A conflicts with B (flagged in context)
//   EXAMPLE_OF — A is an instance of B
//
// AI API (call from your LLM integration):
//   nodeSystem.ai.observe(text, buddyId)     — AI learns from a message
//   nodeSystem.ai.buildContext(message)      — smart context for current message
//   nodeSystem.ai.reinforce(nodeId)          — mark node as confirmed/used
//   nodeSystem.ai.decay()                    — age all memories (call periodically)
//   nodeSystem.ai.detectContradictions()     — flag conflicting nodes
//   nodeSystem.ai.serialize()               — full brain export for AI storage
//   nodeSystem.ai.deserialize(json)          — restore brain from storage

const NODE_TYPES = {
  AGENT:  { label:'AGENT',  color:'#7ef9e3', hue:174, desc:'Agent profile and point of view' },
  MEMORY: { label:'MEMORY', color:'#44ffaa', hue:150, desc:'Facts, events, user preferences' },
  ENTITY: { label:'ENTITY', color:'#d4f06a', hue:75, desc:'People and projects recognized in the memory registry' },
  SKILL:  { label:'SKILL',  color:'#ffdd44', hue:52,  desc:'How to do a specific task' },
  RULE:   { label:'RULE',   color:'#ff44aa', hue:320, desc:'Hard behaviors, persona, boundaries' },
  GOAL:   { label:'GOAL',   color:'#44aaff', hue:210, desc:'Active objectives + status' },
  TASK:   { label:'TASK',   color:'#ffb15e', hue:34,  desc:'Assigned work and background jobs' },
  CONVERSATION: { label:'CHAT', color:'#64a3ff', hue:215, desc:'Chat rooms and conversation context' },
  CALL:   { label:'CALL',   color:'#42d7cf', hue:176, desc:'Saved live-call conversations' },
  EVALUATION: { label:'EVALUATION', color:'#ff8fc7', hue:326, desc:'Recorded checks of agent behavior' },
  MEMORY_CHECK: { label:'MEMORY CHECK', color:'#ffb86b', hue:32, desc:'Recorded consistency checks for saved memories' },
  CONTINUITY: { label:'CONTINUITY', color:'#83c7ff', hue:204, desc:'Agent identity lineage and encrypted continuity records' },
  APPROVAL: { label:'APPROVAL', color:'#ff758f', hue:348, desc:'Pending owner decisions for this agent' },
  MODEL:  { label:'MODEL',  color:'#b792ff', hue:270, desc:'Assigned model and inference route' },
  CONNECTOR: { label:'CONNECTOR', color:'#ff6b8a', hue:342, desc:'Agent links, tools, and provider connections' },
  WORKSPACE: { label:'WORKSPACE', color:'#65d7ff', hue:193, desc:'Shared workspace and project resources' },
  USAGE: { label:'USAGE', color:'#d0a5ff', hue:282, desc:'Recorded model usage for this agent' },
  ACTIVITY: { label:'ACTIVITY', color:'#9be575', hue:103, desc:'Recent work and system events' },
  META:   { label:'META',   color:'#ff9944', hue:30,  desc:'How the AI should use this brain' }
};

const DEFAULT_NODE_TYPES = structuredClone(NODE_TYPES);
let neuralMapTypeConfig = { revision: 0, types: [] };

function nodeTypeHue(color) {
  const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255);
  const max = Math.max(...rgb), min = Math.min(...rgb), delta = max - min;
  if (!delta) return 0;
  const hue = max === rgb[0] ? ((rgb[1] - rgb[2]) / delta) % 6
    : max === rgb[1] ? (rgb[2] - rgb[0]) / delta + 2 : (rgb[0] - rgb[1]) / delta + 4;
  return (hue * 60 + 360) % 360;
}

function nodeDisplayColor(type) {
  const color = /^#[0-9a-f]{6}$/i.test(type?.color || '') ? type.color : '#44ffaa';
  if (document.documentElement.dataset.themeMode !== 'light') return color;
  return '#' + [1, 3, 5].map(index => Math.round(parseInt(color.slice(index, index + 2), 16) * 0.62).toString(16).padStart(2, '0')).join('');
}

function applyNeuralMapTypes(config) {
  neuralMapTypeConfig = { revision: Number.isSafeInteger(config?.revision) ? config.revision : 0,
    types: Array.isArray(config?.types) ? config.types : [] };
  for (const [id, defaults] of Object.entries(DEFAULT_NODE_TYPES)) Object.assign(NODE_TYPES[id], defaults, { archived:false });
  for (const [id, type] of Object.entries(NODE_TYPES)) if (id.startsWith('CUSTOM_')) type.archived = true;
  for (const item of neuralMapTypeConfig.types) {
    if (!item || !/^#[0-9a-f]{6}$/i.test(item.color || '') || typeof item.label !== 'string') continue;
    if (!NODE_TYPES[item.id] && !/^CUSTOM_[A-F0-9]{32}$/.test(item.id || '')) continue;
    NODE_TYPES[item.id] ||= { desc:'A custom category of agent memory.' };
    Object.assign(NODE_TYPES[item.id], { label:item.label, color:item.color, hue:nodeTypeHue(item.color), archived:item.archived === true });
  }
}

const emptyLaneCounts = () => Object.fromEntries(Object.keys(NODE_TYPES).map(type => [type, 0]));

const EDGE_TYPES = {
  RELATED:     { color:'rgba(180,180,255,0.4)', label:'related to'   },
  PROPOSED:    { color:'rgba(212,240,106,0.7)', label:'pending link' },
  CAUSES:      { color:'rgba(255,200,80,0.5)',  label:'causes', reverse:'caused by' },
  REQUIRES:    { color:'rgba(100,200,255,0.5)', label:'requires', reverse:'required by' },
  SUPPORTS:    { color:'rgba(100,255,150,0.5)', label:'supports', reverse:'supported by' },
  CONTRADICTS: { color:'rgba(255,80,80,0.6)',   label:'contradicts'  },
  SUPERSEDES:  { color:'rgba(255,166,77,0.65)', label:'supersedes', reverse:'superseded by' },
  EXAMPLE_OF:  { color:'rgba(200,150,255,0.4)', label:'example of', reverse:'has example' }
};

const BUDDY_COLORS = [
  { hue:210, hex:'#44aaff', name:'Blue'   },
  { hue:150, hex:'#44ffaa', name:'Green'  },
  { hue:275, hex:'#cc88ff', name:'Purple' },
  { hue:25,  hex:'#ff8844', name:'Orange' },
  { hue:320, hex:'#ff44cc', name:'Pink'   },
  { hue:52,  hex:'#ffdd44', name:'Gold'   },
  { hue:185, hex:'#44ffee', name:'Cyan'   },
  { hue:0,   hex:'#ff4455', name:'Red'    }
];

const MAP_BRAIN_STORAGE_KEY = 'hexigrid-neural-map-brain-v1';

class NodeSystem {
  constructor() {
    this.nodes        = [];
    this.edges        = [];
    this.pulses       = [];
    this._nodeCount   = 0;
    this._laneCount   = emptyLaneCounts();

    this.buddyDB      = {};
    this._buddySeq    = 0;
    this.activeBuddy  = null;
    this.transitioning= false;
    // Harness records are projected read-only from their owning HexiGrid systems.
    // They render alongside authored map nodes but never enter brain exports.
    this.sourceNodes  = [];
    this.sourceEdges  = [];

    this.activation      = 0;
    this.activationTarget= 0;
    this.activeHue       = 220;
    this._selected       = null;

    this.onActivationChange = null;
    this.onBuddyChange      = null;
    this.onRefreshHUD       = null;
    this.onPersistenceError = null;
    this.localPersistenceEnabled = false;
    this.localBrainRestored = false;

    // AI interface — everything an LLM integration needs
    this.ai = new AIBrainInterface(this);

    const id = this.createBuddy('Buddy', 0, '');
    this.loadBuddy(id);
  }

  // ── Buddy management ──────────────────────────────────────
  createBuddy(name, colorIdx, persona) {
    const id = 'B' + String(++this._buddySeq).padStart(3,'0');
    this.buddyDB[id] = {
      id, name, colorIdx,
      hue: BUDDY_COLORS[colorIdx].hue,
      hex: BUDDY_COLORS[colorIdx].hex,
      persona: persona || '',
      nodes: [], edges: [],
      nodeCount: 0,
      laneCount: emptyLaneCounts()
    };
    return id;
  }

  deleteBuddy(id) {
    if (Object.keys(this.buddyDB).length <= 1) return false;
    delete this.buddyDB[id];
    if (this.activeBuddy === id) this.switchBuddy(Object.keys(this.buddyDB)[0]);
    this.persistLocalBrain();
    return true;
  }

  saveToBuddy() {
    if (!this.activeBuddy || !this.buddyDB[this.activeBuddy]) return false;
    const b = this.buddyDB[this.activeBuddy];
    const savedNodes = this.nodes.filter(n => !n.hexigridDraft);
    const savedIds = new Set(savedNodes.map(n => n.id));
    b.nodes     = savedNodes.map(n => JSON.parse(JSON.stringify(n)));
    b.edges     = this.edges.filter(e => savedIds.has(e.aId) && savedIds.has(e.bId)).map(e => JSON.parse(JSON.stringify(e)));
    b.nodeCount = this._nodeCount;
    b.laneCount = emptyLaneCounts();
    for (const node of savedNodes) {
      if (Object.prototype.hasOwnProperty.call(b.laneCount, node.type)) b.laneCount[node.type]++;
    }
    this.refreshSourceEdges();
    this.persistLocalBrain();
    return true;
  }

  persistLocalBrain() {
    if (!this.localPersistenceEnabled) return true;
    try {
      localStorage.setItem(MAP_BRAIN_STORAGE_KEY, this.ai.serialize({ localOnly: true }));
      return true;
    } catch (error) {
      this.onPersistenceError?.(error);
      return false;
    }
  }

  restoreLocalBrain() {
    if (!this.localPersistenceEnabled) return false;
    try {
      const saved = localStorage.getItem(MAP_BRAIN_STORAGE_KEY);
      if (!saved) return false;
      if (this.ai.deserialize(saved, { notify: false })) return true;
      this.localPersistenceEnabled = false;
      this.onPersistenceError?.({ kind: 'restore' });
      return false;
    } catch (error) {
      this.localPersistenceEnabled = false;
      this.onPersistenceError?.({ kind: 'restore', error });
      return false;
    }
  }

  loadBuddy(id) {
    if (!this.buddyDB[id]) return;
    this.activeBuddy = id;
    const b = this.buddyDB[id];

    const globalNodes = [];
    for (const bid of Object.keys(this.buddyDB)) {
      if (bid === id) continue;
      for (const n of this.buddyDB[bid].nodes) {
        if (n.scope?.includes('ALL') && !b.nodes.some(bn => bn.id === n.id))
          globalNodes.push(JSON.parse(JSON.stringify(n)));
      }
    }

    this.nodes      = b.nodes.map(n => JSON.parse(JSON.stringify(n))).concat(globalNodes);
    this.edges      = b.edges.map(e => JSON.parse(JSON.stringify(e)));
    const highestNodeId = b.nodes.reduce((highest, node) => Math.max(highest, Number(String(node.id || '').match(/^N(\d+)$/)?.[1]) || 0), 0);
    this._nodeCount = Math.max(Number(b.nodeCount) || 0, highestNodeId);
    const laneCounts = this.nodes.reduce((counts, node) => {
      if (Object.prototype.hasOwnProperty.call(NODE_TYPES, node.type)) counts[node.type]++;
      return counts;
    }, Object.fromEntries(Object.keys(NODE_TYPES).map(type => [type, 0])));
    this._laneCount = laneCounts;
    this.pulses     = [];
    this.activeHue  = b.hue;

    this.nodes.forEach(n => { n.ti = NODE_TYPES[n.type] || n.ti || NODE_TYPES.MEMORY; n.op=0; n.spawnT=0; n.flash=0.3+Math.random()*0.5; });
    this.refreshSourceEdges();
    if (this.onBuddyChange) this.onBuddyChange(b);
    if (this.onRefreshHUD)  this.onRefreshHUD();
  }

  switchBuddy(newId, onComplete) {
    if (newId === this.activeBuddy) return;
    if (!this.buddyDB[newId]) return;
    this.saveToBuddy();
    this.loadBuddy(newId);
    this.saveToBuddy();
    onComplete?.(this.buddyDB[newId]);
  }

  // ── Node creation ──────────────────────────────────────────
  makeNode(type, label, summary, detail, buddyId, aiMeta={}) {
    const ti  = NODE_TYPES[type] || NODE_TYPES.MEMORY;
    const TIR = 3.2;

    const verts = TIGeometry.VERTS;
    const edges = TIGeometry.EDGES;
    const edge  = edges[Math.floor(Math.random()*edges.length)];
    const ft    = Math.random();
    const ex    = verts[edge[0]][0]+(verts[edge[1]][0]-verts[edge[0]][0])*ft;
    const ey    = verts[edge[0]][1]+(verts[edge[1]][1]-verts[edge[0]][1])*ft;
    const ez    = verts[edge[0]][2]+(verts[edge[1]][2]-verts[edge[0]][2])*ft;

    // Outward radial direction from TI center through the edge point,
    // with a small angular jitter (±18°) so nodes fan out naturally
    // but can never spawn inside the TI.
    const elen = Math.sqrt(ex*ex + ey*ey + ez*ez) || 1;
    const onx = ex/elen, ony = ey/elen, onz = ez/elen;
    const jitter = (Math.random()-0.5)*0.32; // ±0.32 rad ≈ ±18°
    const jPhi   = Math.acos(Math.max(-1, Math.min(1, onz))) + jitter;
    const jTheta = Math.atan2(ony, onx) + (Math.random()-0.5)*0.32;
    const nx = Math.sin(jPhi)*Math.cos(jTheta);
    const ny = Math.sin(jPhi)*Math.sin(jTheta);
    const nz = Math.cos(jPhi);
    const dist  = TIR*(0.35+Math.random()*0.55);

    const bx = ex+nx*dist;
    const by = ey+ny*dist;
    const bz = ez+nz*dist;

    const wpts = [];
    const nw = 2+Math.floor(Math.random()*3);
    for (let i=1;i<=nw;i++) {
      const f=i/(nw+1);
      wpts.push([
        ex+(bx-ex)*f+(Math.random()-0.5)*1.5,
        ey+(by-ey)*f+(Math.random()-0.5)*1.5,
        ez+(bz-ez)*f+(Math.random()-0.5)*1.5
      ]);
    }

    const n = {
      id:       'N'+String(++this._nodeCount).padStart(4,'0'),
      type, ti,
      label:    label   || ti.label+' '+this._nodeCount,
      summary:  summary || '',
      detail:   detail  || '',
      scope:    [buddyId || this.activeBuddy || 'ALL'],
      x:bx, y:by, z:bz, baseY:by,
      rootX:ex, rootY:ey, rootZ:ez,
      wpts,
      phase:    Math.random()*Math.PI*2,
      dspd:     0.12+Math.random()*0.18,
      spawnT:0, op:0, flash:0,
      created:  new Date().toISOString(),
      lastFired:null,
      conns:[], acts:0,

      // AI-managed fields
      ...(type === 'GOAL' ? { status: 'active', progress: 0, completedAt: null } : {}),
      confidence:      aiMeta.confidence      ?? 1.0,   // 0..1 how certain
      reinforcements:  aiMeta.reinforcements  ?? 0,     // how many times confirmed
      decayRate:       aiMeta.decayRate       ?? 0.02,  // per day memory fades
      triggers:        aiMeta.triggers        ?? [],    // keywords that activate this node
      priority:        aiMeta.priority        ?? 0.5,   // 0..1 injection priority
      aiGenerated:     aiMeta.aiGenerated     ?? false, // true = AI created this
      contradictions:  []                               // IDs of conflicting nodes
    };

    if (!this._laneCount[type]) this._laneCount[type] = 0;
    this._laneCount[type]++;

    this.nodes.push(n);
    this._smartWireNode(n);
    this.refreshSourceEdges();
    if (!aiMeta.transient) this.saveToBuddy();
    if (this.onRefreshHUD) this.onRefreshHUD();
    return n;
  }

  // ── Edge management ────────────────────────────────────────
  _dist3(a,b) { return Math.sqrt((a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2); }

  _addEdge(a, b, type='RELATED', weight=0.5) {
    if (a.id===b.id) return;
    const existing = this.edges.find(e =>
      (e.aId===a.id&&e.bId===b.id)||(e.aId===b.id&&e.bId===a.id)
    );
    if (existing) {
      // Upgrade weight if stronger connection found
      if (weight > existing.weight) existing.weight = weight;
      if (type !== 'RELATED') existing.type = type;
      return;
    }
    this.edges.push({
      aId:a.id, bId:b.id,
      type:  type,
      weight: weight,
      op:0,
      created: new Date().toISOString()
    });
    if (!a.conns.includes(b.id)) a.conns.push(b.id);
    if (!b.conns.includes(a.id)) b.conns.push(a.id);

    // Flag contradictions visually
    if (type === 'CONTRADICTS') {
      if (!a.contradictions.includes(b.id)) a.contradictions.push(b.id);
      if (!b.contradictions.includes(a.id)) b.contradictions.push(a.id);
    }
    if (this.onRefreshHUD) this.onRefreshHUD();
  }

  _addEdgeIfMissing(a, b, type='RELATED', weight=0.5) {
    if (this.edges.some(e =>
      (e.aId===a.id&&e.bId===b.id)||(e.aId===b.id&&e.bId===a.id)
    )) return false;
    this._addEdge(a, b, type, weight);
    return true;
  }

  _smartWireNode(n) {
    if (this.nodes.length < 2) return;
    const others = this.nodes.filter(x => x.id!==n.id);
    const maxD   = 3.2*3.5;
    const same   = others.filter(x=>x.type===n.type).sort((a,b)=>this._dist3(a,n)-this._dist3(b,n));
    for (let i=0;i<Math.min(same.length,2);i++) {
      if (this._dist3(same[i],n)<maxD) this._addEdgeIfMissing(n,same[i],'RELATED',0.4);
    }
    const diff = others.filter(x=>x.type!==n.type).sort((a,b)=>this._dist3(a,n)-this._dist3(b,n));
    if (diff.length>0&&this._dist3(diff[0],n)<maxD*0.75) this._addEdgeIfMissing(n,diff[0],'RELATED',0.3);
  }

  smartWireAll() {
    if (this.nodes.length < 2) return { addedEdgeCount: 0, nodeIds: [] };
    const edgeKey = edge => [edge.aId, edge.bId].sort().join('\u0000');
    const existingEdges = new Set(this.edges.map(edgeKey));
    this.nodes.forEach(n=>this._smartWireNode(n));
    const addedEdges = this.edges.filter(edge => !existingEdges.has(edgeKey(edge)));
    if (addedEdges.length) this.saveToBuddy();
    if (this.onRefreshHUD) this.onRefreshHUD();
    return {
      addedEdgeCount: addedEdges.length,
      nodeIds: [...new Set(addedEdges.flatMap(edge => [edge.aId, edge.bId]))]
    };
  }

  displayNodes() { return this.nodes.concat(this.sourceNodes); }
  displayEdges() { return this.edges.concat(this.sourceEdges); }

  // Literal matches stay in map order within a rank. A broad type or summary
  // match should never bury an exact name, even on a large agent map.
  searchNodes(query, type = '') {
    const q = String(query || '').trim().toLocaleLowerCase();
    const ranks = [[], [], [], [], []];
    for (const node of this.displayNodes()) {
      if (node.hexigridDraft || (type && node.type !== type)) continue;
      if (!q) { ranks[0].push(node); continue; }
      const label = node.label.toLocaleLowerCase();
      if (label === q) ranks[0].push(node);
      else if (label.startsWith(q)) ranks[1].push(node);
      else if (label.includes(q)) ranks[2].push(node);
      else if ((node.summary || '').toLocaleLowerCase().includes(q)) ranks[3].push(node);
      else if (node.type.toLocaleLowerCase().includes(q) || node.ti.label.toLocaleLowerCase().includes(q)) ranks[4].push(node);
    }
    return ranks.flat();
  }

  connectionsFor(node) {
    if (!node?.id) return [];
    const neighbors = new Map((node.conns || []).map(id => [id, null]));
    for (const edge of this.displayEdges()) {
      const id = edge.aId === node.id ? edge.bId : edge.bId === node.id ? edge.aId : null;
      if (!id) continue;
      const type = EDGE_TYPES[edge.type];
      if (!type || neighbors.get(id) && edge.type === 'RELATED') continue;
      neighbors.set(id, edge.aId === node.id ? type.label : type.reverse || type.label);
    }
    // Resolve every neighbor once. The profile links to the entire projection
    // and should follow the actual record-to-record relationships.
    const nodes = new Map(this.displayNodes().map(n => [n.id, n]));
    const links = [];
    let profile;
    for (const [id, relationship] of neighbors) {
      const other = nodes.get(id);
      if (!other || other === node || other.hexigridDraft) continue;
      if (other.hexigridSource?.anchor) profile = { node: other, relationship: 'map profile' };
      else links.push({ node: other, relationship: node.hexigridSource?.anchor ? 'on this map' : relationship || EDGE_TYPES.RELATED.label });
    }
    if (profile) links.push(profile);
    return links;
  }

  connectionIds(node) {
    return this.connectionsFor(node).map(link => link.node.id);
  }

  setSourceNodes(nodes) {
    this.sourceNodes = Array.isArray(nodes) ? nodes : [];
    this.refreshSourceEdges();
    if (this.onRefreshHUD) this.onRefreshHUD();
  }

  refreshSourceEdges() {
    const anchor = this.sourceNodes.find(node => node.hexigridSource?.anchor);
    if (!anchor) { this.sourceEdges = []; return; }
    const sourceIndex = new Map(this.sourceNodes.map(node => [
      `${node.hexigridSource?.kind || ''}\u0000${node.hexigridSource?.id || ''}`, node
    ]));
    const related = this.sourceNodes.flatMap(node => {
      const targetRefs = Array.isArray(node.hexigridSource?.relatedTo)
        ? node.hexigridSource.relatedTo : [node.hexigridSource?.relatedTo].filter(Boolean);
      const seen = new Set();
      return targetRefs.flatMap(targetRef => {
        if (!targetRef || typeof targetRef.kind !== 'string' || typeof targetRef.id !== 'string') return [];
        const key = `${targetRef.kind}\u0000${targetRef.id}`;
        if (seen.has(key)) return [];
        seen.add(key);
        const target = sourceIndex.get(key);
        const type = Object.prototype.hasOwnProperty.call(EDGE_TYPES, targetRef.type) ? targetRef.type : 'RELATED';
        return target && target !== node && target !== anchor
          ? [type === 'SUPERSEDES'
            ? { aId: node.id, bId: target.id, type, weight: 0.68, op: 1 }
            : { aId: target.id, bId: node.id, type, weight: 0.68, op: 1 }]
          : [];
      });
    });
    this.sourceEdges = [
      ...this.sourceNodes.filter(node => node !== anchor).map(node =>
        ({ aId: anchor.id, bId: node.id, type: 'RELATED', weight: 0.36, op: 1 })),
      ...related,
      ...this.nodes.map(node =>
        ({ aId: anchor.id, bId: node.id, type: 'RELATED', weight: 0.48, op: 1 }))
    ];
  }

  getNode(id) { return this.nodes.find(n=>n.id===id) || this.sourceNodes.find(n=>n.id===id); }

  npos(n, t) {
    return { x:n.x, y:n.baseY+Math.sin(t*n.dspd+n.phase)*0.12, z:n.z };
  }

  tick(dt) {
    this.activationTarget = Math.max(0,this.activationTarget-dt*0.10);
    this.activation += (this.activationTarget-this.activation)*0.04;
    this.activation  = Math.max(0,Math.min(1,this.activation));
    for (const n of this.displayNodes()) {
      if (n.spawnT<1) { n.spawnT=Math.min(n.spawnT+dt*0.7,1); n.op=1-Math.pow(1-n.spawnT,3); }
    }
    for (const e of this.displayEdges()) { if(e.op<1) e.op=Math.min(1,e.op+dt*0.5); }
    for (let i=this.pulses.length-1;i>=0;i--) {
      this.pulses[i].t=Math.min(this.pulses[i].t+dt*0.55,1);
      if(this.pulses[i].t>=1) this.pulses.splice(i,1);
    }
  }

  firePulse(node, spread = true) {
    this.activationTarget=1;
    this.activation=Math.min(1,this.activation+0.9);
    this.activeHue=node.ti.hue;
    node.flash=1.0; node.acts++; node.lastFired=new Date().toISOString();
    const np=this.npos(node,performance.now()*0.001);
    this.pulses.push({
      pts:[[0,0,0],[node.rootX,node.rootY,node.rootZ],...node.wpts,[np.x,np.y,np.z]],
      hue:node.ti.hue, t:0, rev:false
    });
    if (!spread || node.hexigridSource?.anchor) return;
    const neighbors = this.connectionsFor(node).filter(({ node: connected }) => {
      // The map profile is a visual hub; pulsing it should not fan out into
      // hundreds of nodes. Source nodes pulse their direct data relationships,
      // and authored nodes retain their saved local connections.
      return !connected.hexigridSource?.anchor;
    }).slice(0, 24);
    const buddyId = this.activeBuddy;
    neighbors.forEach(({ node: { id: cid } })=>{
      setTimeout(()=>{
        if (this.activeBuddy !== buddyId) return;
        const cn=this.getNode(cid); if(!cn)return;
        cn.flash=0.65; cn.acts++;
        const np2=this.npos(cn,performance.now()*0.001);
        this.pulses.push({
          pts:[[cn.rootX,cn.rootY,cn.rootZ],...cn.wpts,[np2.x,np2.y,np2.z]],
          hue:cn.ti.hue, t:0, rev:true
        });
      },340+Math.random()*310);
    });
  }

  getPulsePos(p) {
    const pts=p.pts,tt=Math.min(p.t,0.999),total=pts.length-1;
    const ft=p.rev?1-tt:tt,seg=Math.min(Math.floor(ft*total),total-1),lt=ft*total-seg;
    const a=pts[seg],b=pts[seg+1];
    return[a[0]+(b[0]-a[0])*lt,a[1]+(b[1]-a[1])*lt,a[2]+(b[2]-a[2])*lt];
  }

  clearAll() {
    this.nodes=[]; this.edges=[]; this.pulses=[];
    this._nodeCount=0; this._laneCount=emptyLaneCounts();
    if(this.activeBuddy&&this.buddyDB[this.activeBuddy]){
      const b=this.buddyDB[this.activeBuddy];
      b.nodes=[]; b.edges=[]; b.nodeCount=0;
      b.laneCount=emptyLaneCounts();
    }
    this.persistLocalBrain();
    this.refreshSourceEdges();
    if(this.onRefreshHUD) this.onRefreshHUD();
  }

  // ── Context injection ──────────────────────────────────────
  // Smart context: bookend format, trigger-filtered, contradiction-flagged
  buildContextString(currentMessage='') {
    const b = this.buddyDB[this.activeBuddy];
    const msg = currentMessage.toLowerCase();

    // Score each node for relevance to current message
    const scored = this.nodes.map(n => {
      let score = n.priority || 0.5;

      // Trigger keyword match boosts score
      if (n.triggers && n.triggers.length) {
        const matched = n.triggers.some(trigger =>
          msg.includes(trigger.toLowerCase())
        );
        if (matched) score += 0.5;
      }

      // Recently activated nodes are more relevant
      if (n.lastFired) {
        const age = (Date.now()-new Date(n.lastFired).getTime())/1000/60; // minutes
        if (age < 5)  score += 0.4;
        else if (age < 30) score += 0.2;
      }

      // High confidence nodes preferred
      score *= (n.confidence ?? 1.0);

      // Type priority: RULE > META > GOAL > MEMORY > SKILL
      const typePriority = {RULE:0.5, META:0.4, GOAL:0.3, MEMORY:0.1, SKILL:0.0};
      score += typePriority[n.type] || 0;

      return { n, score };
    }).sort((a,b) => b.score - a.score);

    const lines = [];

    // ── HEADER ──
    lines.push(`// ═══════════════════════════════════════════════════`);
    lines.push(`// BUDDY NEURAL CONTEXT — ${(b?.name||'BUDDY').toUpperCase()}`);
    lines.push(`// Generated: ${new Date().toLocaleString()}`);
    if (b?.persona) lines.push(`// PERSONA: ${b.persona}`);
    lines.push(`// ═══════════════════════════════════════════════════`);
    lines.push('');
    lines.push('// HOW TO USE THIS CONTEXT:');
    lines.push('// 1. RULE nodes are absolute — they override everything else.');
    lines.push('// 2. META nodes tell you how to navigate this brain.');
    lines.push('// 3. Confidence < 0.5 means uncertain — verify before acting.');
    lines.push('// 4. CONTRADICTS edges mean two nodes conflict — resolve explicitly.');
    lines.push('// 5. High-score nodes (marked ★) matched the current message.');
    lines.push('');

    // ── RULES first (always injected, highest priority) ──
    const rules = this.nodes.filter(n=>n.type==='RULE');
    if (rules.length) {
      lines.push('## RULES [ABSOLUTE — READ FIRST]');
      rules.forEach(n => {
        lines.push(`[${n.id}] ${n.summary||n.label}`);
        if (n.detail) lines.push(`  → ${n.detail}`);
      });
      lines.push('');
    }

    // ── META nodes ──
    const metas = this.nodes.filter(n=>n.type==='META');
    if (metas.length) {
      lines.push('## META [HOW TO USE THIS BRAIN]');
      metas.forEach(n => {
        lines.push(`[${n.id}] ${n.summary||n.label}`);
        if (n.detail) lines.push(`  → ${n.detail}`);
      });
      lines.push('');
    }

    // ── GOALS ──
    const goals = this.nodes.filter(n=>n.type==='GOAL' && (n.status || 'active') === 'active' && Number(n.progress || 0) < 1);
    if (goals.length) {
      lines.push('## GOALS [ACTIVE OBJECTIVES]');
      goals.forEach(n => {
        const prog = n.progress != null ? ` [${Math.round(n.progress*100)}%]` : '';
        lines.push(`[${n.id}]${prog} ${n.summary||n.label}`);
      });
      lines.push('');
    }

    // ── MEMORIES (trigger-filtered, confidence-weighted) ──
    const memories = scored.filter(({n})=>n.type==='MEMORY').slice(0,20);
    if (memories.length) {
      lines.push('## MEMORY [FACTS & OBSERVATIONS]');
      memories.forEach(({n,score}) => {
        const conf   = n.confidence < 0.5 ? ` [UNCERTAIN:${Math.round(n.confidence*100)}%]` : '';
        const star   = score > 0.9 ? ' ★' : '';
        const contra = n.contradictions?.length ? ` ⚠ CONFLICTS WITH: ${n.contradictions.join(',')}` : '';
        lines.push(`[${n.id}]${star}${conf} ${n.summary||n.label}${contra}`);
      });
      lines.push('');
    }

    // ── SKILLS ──
    const skills = this.nodes.filter(n=>n.type==='SKILL');
    if (skills.length) {
      lines.push('## SKILLS [CAPABILITIES]');
      skills.forEach(n => {
        const prof = n.proficiency != null ? ` [${Math.round(n.proficiency*100)}%]` : '';
        lines.push(`[${n.id}]${prof} ${n.summary||n.label}`);
      });
      lines.push('');
    }

    // ── CONTRADICTION WARNINGS ──
    const conflicts = this.edges.filter(e=>e.type==='CONTRADICTS');
    if (conflicts.length) {
      lines.push('## ⚠ CONTRADICTIONS [RESOLVE BEFORE ACTING]');
      conflicts.forEach(e => {
        const a=this.getNode(e.aId), b2=this.getNode(e.bId);
        if(a&&b2) lines.push(`  [${a.id}] "${a.label}" CONTRADICTS [${b2.id}] "${b2.label}"`);
      });
      lines.push('');
    }

    // ── FOOTER (bookend — transformer attends to end too) ──
    lines.push('// ═══════════════════════════════════════════════════');
    lines.push(`// ACTIVE BUDDY: ${b?.name||'BUDDY'} | NODES: ${this.nodes.length} | EDGES: ${this.edges.length}`);
    const tokenEst = Math.round(lines.join('\n').split(/\s+/).length * 1.3);
    lines.push(`// ESTIMATED TOKENS: ~${tokenEst}`);
    lines.push('// Respond in character. RULES override all. Resolve contradictions explicitly.');
    lines.push('// ═══════════════════════════════════════════════════');

    return lines.join('\n');
  }

  exportCSV() {
    const rows = [['id','type','label','summary','detail','scope','confidence','triggers',
                   'priority','aiGenerated','created','lastFired','activations','connections','x','y','z']];
    this.nodes.forEach(n => rows.push([
      n.id, n.type,
      `"${n.label.replace(/"/g,'""')}"`,
      `"${(n.summary||'').replace(/"/g,'""')}"`,
      `"${(n.detail||'').replace(/"/g,'""')}"`,
      `"${(n.scope||[]).join('|')}"`,
      (n.confidence??1).toFixed(2),
      `"${(n.triggers||[]).join('|')}"`,
      (n.priority??0.5).toFixed(2),
      n.aiGenerated?'1':'0',
      n.created, n.lastFired||'', n.acts,
      `"${n.conns.join('|')}"`,
      n.x.toFixed(3),n.y.toFixed(3),n.z.toFixed(3)
    ]));
    rows.push([],['EDGES'],['nodeA','nodeB','type','weight','created']);
    this.edges.forEach(e=>rows.push([e.aId,e.bId,e.type||'RELATED',(e.weight||0.5).toFixed(2),e.created]));
    return rows.map(r=>r.join(',')).join('\n');
  }
}

// ══════════════════════════════════════════════════════════════
// AIBrainInterface — everything an LLM integration needs
// Call these methods from your AI backend, not from UI code.
// ══════════════════════════════════════════════════════════════

class AIBrainInterface {
  constructor(ns) { this._ns = ns; }

  // ── Create a node (AI-generated) ──────────────────────────
  // type is a NODE_TYPES key; memory and instruction types have priority in context.
  // confidence: 0..1 (how sure is the AI)
  // triggers: ['keyword1','keyword2'] — when to inject this node
  // priority: 0..1 — how important is this
  createNode(type, label, summary, detail='', options={}) {
    return this._ns.makeNode(type, label, summary, detail, null, {
      confidence:   options.confidence  ?? 0.8,
      triggers:     options.triggers    ?? [],
      priority:     options.priority    ?? 0.5,
      decayRate:    options.decayRate   ?? 0.02,
      aiGenerated:  true
    });
  }

  // ── Connect two nodes with a typed relationship ────────────
  // edgeType: 'RELATED'|'CAUSES'|'REQUIRES'|'SUPPORTS'|'CONTRADICTS'|'SUPERSEDES'|'EXAMPLE_OF'
  // weight: 0..1 strength of connection
  connect(nodeIdA, nodeIdB, edgeType='RELATED', weight=0.5) {
    const a = this._ns.getNode(nodeIdA);
    const b = this._ns.getNode(nodeIdB);
    if (!a || !b) return false;
    this._ns._addEdge(a, b, edgeType, weight);
    this._ns.saveToBuddy();
    return true;
  }

  // ── Mark a node as confirmed/used (boosts confidence) ─────
  reinforce(nodeId) {
    const n = this._ns.getNode(nodeId);
    if (!n) return;
    n.reinforcements = (n.reinforcements||0) + 1;
    n.confidence     = Math.min(1.0, (n.confidence||0.5) + 0.05);
    n.lastFired      = new Date().toISOString();
    this._ns.firePulse(n);
    this._ns.saveToBuddy();
  }

  // ── Age all memories (call once per session or daily) ──────
  // Memories fade if not reinforced. Rules and Meta never decay.
  decay() {
    for (const n of this._ns.nodes) {
      if (n.type === 'RULE' || n.type === 'META') continue;
      const rate = n.decayRate ?? 0.02;
      n.confidence = Math.max(0.05, (n.confidence||1.0) - rate);
    }
    this._ns.saveToBuddy();
  }

  // ── Detect contradictions between nodes ───────────────────
  // Compares MEMORY and RULE nodes for semantic conflicts.
  // In practice your LLM should call this and then call
  // connect(a, b, 'CONTRADICTS') when it finds conflicts.
  // This method returns pairs of potentially conflicting nodes
  // (same type, high activation, close in the 3D graph)
  // for the LLM to evaluate.
  detectContradictions() {
    const suspects = [];
    const nodes = this._ns.nodes.filter(n=>n.type==='MEMORY'||n.type==='RULE');
    for (let i=0;i<nodes.length;i++) {
      for (let j=i+1;j<nodes.length;j++) {
        const a=nodes[i], b=nodes[j];
        if (a.type!==b.type) continue;
        // Close in graph and both active = suspicious
        const dist = this._ns._dist3(a,b);
        if (dist < 3.2*2.5 && a.acts>0 && b.acts>0) {
          suspects.push({
            nodeA: a.id, labelA: a.label, summaryA: a.summary,
            nodeB: b.id, labelB: b.label, summaryB: b.summary,
            dist: dist.toFixed(2)
          });
        }
      }
    }
    return suspects;
  }

  // ── Smart context for current message ─────────────────────
  // Pass the user's current message — returns an optimized
  // context string that only includes relevant nodes.
  buildContext(currentMessage='') {
    return this._ns.buildContextString(currentMessage);
  }

  // ── Update node confidence ─────────────────────────────────
  setConfidence(nodeId, confidence) {
    const n = this._ns.getNode(nodeId);
    if (n) { n.confidence = Math.max(0,Math.min(1,confidence)); this._ns.saveToBuddy(); }
  }

  // ── Update node triggers ───────────────────────────────────
  setTriggers(nodeId, triggers) {
    const n = this._ns.getNode(nodeId);
    if (n) { n.triggers = triggers; this._ns.saveToBuddy(); }
  }

  // ── Update goal progress ───────────────────────────────────
  setProgress(nodeId, progress) {
    const n = this._ns.getNode(nodeId);
    if (n && this._ns.nodes.includes(n) && n.type==='GOAL') {
      n.progress = Math.max(0, Math.min(1, Number(progress) || 0));
      n.status = n.progress >= 1 ? 'complete' : 'active';
      n.completedAt = n.status === 'complete' ? n.completedAt || new Date().toISOString() : null;
      n.flash = 0.5;
      this._ns.saveToBuddy();
    }
  }

  // ── Full brain serialization (store between sessions) ─────
  serialize({ localOnly = false } = {}) {
    const activeBuddy = this._ns.buddyDB[this._ns.activeBuddy]
      ? this._ns.activeBuddy
      : Object.keys(this._ns.buddyDB)[0] || null;
    const activeBrain = activeBuddy ? this._ns.buddyDB[activeBuddy] : null;
    const buddyDB = localOnly
      ? Object.fromEntries(Object.entries(this._ns.buddyDB).map(([id, buddy]) => {
        const savedBuddy = { ...buddy };
        delete savedBuddy.avatarImage;
        delete savedBuddy.model;
        if (savedBuddy.bboBuddyId) savedBuddy.persona = '';
        return [id, savedBuddy];
      }))
      : this._ns.buddyDB;
    return JSON.stringify({
      version:  3,
      exported: new Date().toISOString(),
      activeBuddy,
      buddySeq: this._ns._buddySeq,
      buddyDB,
      nodes:    activeBrain?.nodes || this._ns.nodes.filter(node => !node.hexigridDraft),
      edges:    activeBrain?.edges || this._ns.edges,
      counts: {
        nodeCount: activeBrain?.nodeCount ?? this._ns._nodeCount,
        laneCount: activeBrain?.laneCount || this._ns._laneCount
      }
    }, null, 2);
  }

  // ── Restore brain from storage ─────────────────────────────
  deserialize(json, { notify = true } = {}) {
    try {
      const data = typeof json==='string' ? JSON.parse(json) : json;
      if (!Array.isArray(data?.nodes) || !data.buddyDB || typeof data.buddyDB !== 'object' || Array.isArray(data.buddyDB))
        throw new Error('Invalid brain data');
      const buddyDB = data.buddyDB;
      const activeBuddy = data.activeBuddy && buddyDB[data.activeBuddy]
        ? data.activeBuddy
        : Object.keys(buddyDB)[0] || null;
      if (!activeBuddy) throw new Error('Brain contains no agent maps');
      for (const [id, buddy] of Object.entries(buddyDB)) {
        if (!buddy || typeof buddy !== 'object' || Array.isArray(buddy)) throw new Error(`Invalid map profile: ${id}`);
        if (!Array.isArray(buddy.nodes)) buddy.nodes = id === activeBuddy ? data.nodes.filter(node => !node?.hexigridDraft) : [];
        if (!Array.isArray(buddy.edges)) buddy.edges = id === activeBuddy ? (data.edges || []) : [];
      }
      this._ns.buddyDB = buddyDB;
      const highestBuddySeq = Object.keys(buddyDB).reduce((highest, id) =>
        Math.max(highest, Number(String(id).match(/^B(\d+)$/)?.[1]) || 0), 0);
      this._ns._buddySeq = Math.max(Number(data.buddySeq) || 0, highestBuddySeq);
      const callbacks = { refresh: this._ns.onRefreshHUD, buddy: this._ns.onBuddyChange };
      if (!notify) {
        this._ns.onRefreshHUD = null;
        this._ns.onBuddyChange = null;
      }
      try {
        this._ns.loadBuddy(activeBuddy);
      } finally {
        this._ns.onRefreshHUD = callbacks.refresh;
        this._ns.onBuddyChange = callbacks.buddy;
      }
      return true;
    } catch(e) {
      console.error('Brain deserialize failed:', e);
      return false;
    }
  }

  // ── Wiring guide (expose to LLM as a system prompt snippet) ─
  static getSystemPromptSnippet() {
    return `
You have access to a persistent neural memory graph called Buddy Neural Map.
Use it to store, connect, and retrieve information across conversations.

READING MEMORY:
- Context is injected before each message. Read RULE nodes first — they are absolute.
- META nodes explain how to navigate the brain. Read them before acting.
- Nodes marked ★ matched the current message — they are most relevant.
- Nodes marked UNCERTAIN have confidence < 50% — verify before using.
- ⚠ CONTRADICTS warnings mean two nodes conflict — resolve explicitly in your response.

WRITING MEMORY (call these via the app API):
- nodeSystem.ai.createNode(type, label, summary, detail, options)
  type is a NODE_TYPES key; memory and instruction types have priority in context.
  options: { confidence, triggers, priority }
  Example: ai.createNode('MEMORY','User hates email','User prefers Slack over email','',{confidence:0.9,triggers:['email','contact','message']})

- nodeSystem.ai.connect(idA, idB, edgeType, weight)
  edgeType: 'RELATED'|'CAUSES'|'REQUIRES'|'SUPPORTS'|'CONTRADICTS'|'SUPERSEDES'|'EXAMPLE_OF'
  Example: ai.connect('N0001','N0002','CONTRADICTS',0.8)

- nodeSystem.ai.reinforce(nodeId) — call when you confirm a memory is correct
- nodeSystem.ai.setProgress(nodeId, 0..1) — update goal completion
- nodeSystem.ai.setConfidence(nodeId, 0..1) — update certainty of a memory
- nodeSystem.ai.decay() — call at session start to age old memories

BEST PRACTICES:
1. Store observations as MEMORY with triggers = keywords likely in future messages.
2. Stated preferences get confidence 0.9. Inferred ones get 0.6.
3. Connect related memories so the graph reveals patterns over time.
4. When you contradict yourself, call connect(old, new, 'CONTRADICTS') then resolve.
5. Create GOAL nodes for anything the user wants to accomplish.
6. Create META nodes to leave instructions for yourself across sessions.
`.trim();
  }
}

// Expose the system prompt snippet globally for easy access
window.getBrainSystemPrompt = () => AIBrainInterface.getSystemPromptSnippet();
