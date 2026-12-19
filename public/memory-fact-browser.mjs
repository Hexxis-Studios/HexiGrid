import { MEMORY_STATUSES, normalizeContextScope } from './dated-memory-schema.mjs';

const utf8Bytes = value => new TextEncoder().encode(value).byteLength;

const MAX_FACET_VALUES = 128;
const MISTAKE_ID = /^mistake-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function isCanonicalMemoryMistake(record) {
  const wrapper = record?.metadata?.memoryMistake;
  const mistake = wrapper?.record;
  if (!wrapper || wrapper.format !== 'hexigrid-memory-mistake' || wrapper.version !== 1 ||
    !mistake || typeof mistake !== 'object' || Array.isArray(mistake) ||
    mistake.format !== 'hexigrid-memory-mistake' || mistake.version !== 1 ||
    typeof mistake.id !== 'string' || typeof mistake.agentId !== 'string' || typeof mistake.lineageId !== 'string' ||
    typeof record?.id !== 'string' || typeof record.agentId !== 'string' || typeof record.lineageId !== 'string') return false;
  const idMatch = mistake.id.match(MISTAKE_ID);
  if (!idMatch || record.id.toLowerCase() !== `memory-${idMatch[1]}`.toLowerCase() ||
    record.agentId !== mistake.agentId || record.lineageId.toLowerCase() !== mistake.lineageId.toLowerCase()) return false;
  try {
    return JSON.stringify(normalizeContextScope(record.contextScope ?? null)) ===
      JSON.stringify(normalizeContextScope(mistake.contextScope ?? null));
  } catch { return false; }
}

function normalizeScopeFilter(value) {
  if (typeof value !== 'string') throw new Error('Fact scope filter must be a string.');
  if (value === '') return null;
  if (value === '__unscoped__') return { unscoped: true, value, label: 'Unscoped' };
  if (utf8Bytes(value) > 512) throw new Error('Fact scope filter is too large.');

  let parsed;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('Fact scope filter is invalid.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
    Object.keys(parsed).length !== 2 || !Object.hasOwn(parsed, 'projectId') || !Object.hasOwn(parsed, 'topicId') ||
    typeof parsed.projectId !== 'string' || typeof parsed.topicId !== 'string') {
    throw new Error('Fact scope filter is invalid.');
  }

  let normalized;
  try {
    normalized = normalizeContextScope(parsed.topicId === '' ? { projectId: parsed.projectId } : parsed);
  } catch {
    throw new Error('Fact scope filter is invalid.');
  }
  const scope = { projectId: normalized.projectId, topicId: normalized.topicId || '' };
  const canonical = JSON.stringify(scope);
  if (value !== canonical) throw new Error('Fact scope filter must use canonical JSON.');
  return { unscoped: false, value: canonical, scope: normalized,
    label: [scope.projectId, scope.topicId].filter(Boolean).join(' / ') };
}

function normalizeFactDate(value, label) {
  if (value === '') return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) ||
      new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} must be a real calendar date in YYYY-MM-DD format.`);
  }
  return value;
}

function scopeFacet(record) {
  if (!record.contextScope) return { value: '__unscoped__', label: 'Unscoped' };
  const scope = normalizeContextScope(record.contextScope);
  const value = JSON.stringify({ projectId: scope.projectId, topicId: scope.topicId || '' });
  return { value, label: [scope.projectId, scope.topicId].filter(Boolean).join(' / ') };
}

function compareFacetValues(left, right) {
  return left.localeCompare(right) || (left < right ? -1 : Number(left > right));
}

function boundedFacetValues(values, selectedValue = '') {
  const sorted = [...values.keys()].sort(compareFacetValues);
  const bounded = sorted.slice(0, MAX_FACET_VALUES);
  let retainedCount = bounded.length;
  if (selectedValue && !bounded.includes(selectedValue)) {
    if (bounded.length === MAX_FACET_VALUES) { bounded.pop(); retainedCount -= 1; }
    bounded.push(selectedValue);
    if (values.has(selectedValue)) retainedCount += 1;
    bounded.sort(compareFacetValues);
  }
  return { values: bounded, truncated: sorted.length > retainedCount };
}

function matchesScope(record, selected) {
  if (!selected) return true;
  if (selected.unscoped) return record.contextScope === null || record.contextScope === undefined;
  const actual = record.contextScope;
  return Boolean(actual) && actual.projectId === selected.scope.projectId &&
    (actual.topicId || '') === (selected.scope.topicId || '');
}

function categoryLabel(value) {
  if (typeof value !== 'string') return 'General';
  const label = value.trim();
  return label && utf8Bytes(label) <= 160 ? label : 'General';
}

/** Owner browsing uses the exact lineage and local text matching, without model calls. */
export async function pageMemoryFacts(store, { lineageId, query = '', kind = 'all', standing = 'current', depth = 0, limit = 30, after = null, category = '', mapType = '', scope = '', recordedFrom = '', recordedTo = '', order = 'id', typeLabels = new Map(), chatProjectId } = {}) {
  if (typeof query !== 'string' || query.length > 500) throw new Error('Fact search must be at most 500 characters.');
  if (!['all', 'mistakes'].includes(kind)) throw new Error('Fact kind is invalid.');
  const from = normalizeFactDate(recordedFrom, 'Recorded from');
  const to = normalizeFactDate(recordedTo, 'Recorded through');
  if (from && to && from > to) throw new Error('Recorded from must be on or before recorded through.');
  if (!['id', 'timeline-newest', 'timeline-oldest'].includes(order)) throw new Error('Fact order is invalid.');
  if (typeof category !== 'string' || utf8Bytes(category) > 160) throw new Error('Fact category filter must be a string of at most 160 bytes.');
  if (typeof mapType !== 'string' || (mapType && !/^CUSTOM_[A-F0-9]{32}$/.test(mapType))) throw new Error('Fact map type filter is invalid.');
  const selectedScope = normalizeScopeFilter(scope);
  if (!['current', 'all', ...MEMORY_STATUSES].includes(standing)) throw new Error('Fact standing is invalid.');
  if (![0, 1, 2].includes(depth)) throw new Error('Fact detail must be 0, 1, or 2.');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Fact page size must be 1 to 100.');
  if (after !== null && !/^memory-[0-9a-f-]{36}$/.test(after)) throw new Error('Fact cursor is invalid.');
  const text = query.trim().toLocaleLowerCase();
  const allRecords = await store.readRange({ lineageId, from: '0001-01-01', to: '9999-12-31', depth });
  let disputedCount = 0;
  const records = [];
  const categories = new Set();
  const scopesByValue = new Map();
  for (const record of allRecords) {
    // Also exclude unrelated projects from counts, labels and cursor positions.
    if (chatProjectId !== undefined && (record.contextScope?.projectId ?? null) !== chatProjectId) continue;
    if (record.status === 'disputed') disputedCount += 1;
    if ((from && !(record.date >= from)) || (to && !(record.date <= to))) continue;
    if (standing !== 'all' && (standing === 'current'
      ? record.status !== 'active' && record.status !== 'conditional'
      : record.status !== standing)) continue;
    if (kind === 'mistakes' && !isCanonicalMemoryMistake(record)) continue;
    if (text && ![record.text, record.id, record.valid_while, record.contextScope?.projectId, record.contextScope?.topicId]
      .some((value) => String(value || '').toLocaleLowerCase().includes(text))) continue;

    // Keep all available filter choices even when the selected category or scope narrows the page.
    const label = categoryLabel(typeLabels.get(record.metadata?.neuralMapType) || record.metadata?.category);
    categories.add(label);
    const facet = scopeFacet(record);
    scopesByValue.set(facet.value, facet);
    if ((!category || label === category) && (!mapType || record.metadata?.neuralMapType === mapType) &&
      matchesScope(record, selectedScope)) records.push(record);
  }
  const categoriesFacet = boundedFacetValues(categories, category);
  const scopesFacet = boundedFacetValues(scopesByValue, selectedScope?.value || '');
  if (selectedScope && !scopesByValue.has(selectedScope.value)) {
    scopesByValue.set(selectedScope.value, { value: selectedScope.value, label: selectedScope.label });
  }
  const facets = {
    categories: categoriesFacet.values,
    scopes: scopesFacet.values.map(value => scopesByValue.get(value)),
    truncated: { categories: categoriesFacet.truncated, scopes: scopesFacet.truncated }
  };
  const direction = order === 'timeline-newest' ? -1 : 1;
  records.sort(order === 'id' ? (a, b) => a.id.localeCompare(b.id) : (a, b) =>
    direction * (String(a.date || '').localeCompare(String(b.date || '')) ||
      String(a.createdAt || '').localeCompare(String(b.createdAt || ''))) || a.id.localeCompare(b.id));
  const start = after === null ? 0 : records.findIndex((record) => record.id === after) + 1;
  if (after !== null && start === 0) { const error = new Error('This fact page changed. Refresh to begin again.'); error.status = 409; throw error; }
  const page = records.slice(start, start + limit);
  const hasMore = start + page.length < records.length;
  return { facts: page, total: records.length, hasMore, nextCursor: hasMore ? page.at(-1).id : null,
    matchMethod: 'local-text', facets, disputedCount, timelineSupported: true };
}
