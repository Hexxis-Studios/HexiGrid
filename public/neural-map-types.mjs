// Stable type IDs keep map presentation separate from the records it displays.
const BUILTIN_TYPES = new Set(['AGENT', 'MEMORY', 'ENTITY', 'SKILL', 'RULE', 'GOAL', 'TASK',
  'CONVERSATION', 'CALL', 'EVALUATION', 'MEMORY_CHECK', 'CONTINUITY', 'APPROVAL', 'MODEL',
  'CONNECTOR', 'WORKSPACE', 'USAGE', 'ACTIVITY', 'META']);

export const CORE_NEURAL_MAP_TYPES = Object.freeze([
  { id:'AGENT', label:'AGENT', color:'#7ef9e3' }, { id:'MEMORY', label:'MEMORY', color:'#44ffaa' },
  { id:'SKILL', label:'SKILL', color:'#ffdd44' }, { id:'RULE', label:'RULE', color:'#ff44aa' },
  { id:'GOAL', label:'GOAL', color:'#44aaff' }
]);

export function currentNeuralMapTypes(settings) {
  const saved = settings?.neuralMapTypes;
  return { revision: Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0,
    types: Array.isArray(saved?.types) ? saved.types : [] };
}

export function neuralMapTypeLabels(settings) {
  return new Map(currentNeuralMapTypes(settings).types.map(type => [type.id, type.label]));
}

export function validateNeuralMapTypes(types) {
  if (!Array.isArray(types)) throw new Error('Node types must be a list.');
  const seen = new Set();
  return types.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).some(key => !['id', 'label', 'color', 'archived'].includes(key))) throw new Error('A node type is invalid.');
    const id = typeof item.id === 'string' ? item.id : '';
    if ((!BUILTIN_TYPES.has(id) && !/^CUSTOM_[A-F0-9]{32}$/.test(id)) || seen.has(id)) throw new Error('Node type IDs must be unique and valid.');
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!label || label.length > 40 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error('Give each node type a name of up to 40 characters.');
    if (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color)) throw new Error('Choose a valid node color.');
    if (item.archived !== undefined && typeof item.archived !== 'boolean') throw new Error('Node type visibility is invalid.');
    seen.add(id);
    return { id, label, color: item.color.toLowerCase(), archived: item.archived === true };
  });
}

export function nextNeuralMapTypes(settings, expectedRevision, types) {
  const current = currentNeuralMapTypes(settings);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== current.revision) {
    throw Object.assign(new Error('Node types changed. Refresh and try again.'), { status: 409 });
  }
  const validated = validateNeuralMapTypes(types);
  // Removing a type from a submitted list archives it instead of losing the
  // name/color needed by existing memory records; it can be restored later.
  const included = new Set(validated.map(item => item.id));
  const retained = current.types.filter(item => !included.has(item.id)).map(item => ({ ...item, archived: true }));
  return { revision: current.revision + 1, types: [...validated, ...retained] };
}
