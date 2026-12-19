import { memoryExcerpt } from './bounded-memory-text.mjs';
import { memoryWords } from './memory-query-terms.mjs';

// Count the actual JSON sent to the model, including escapes and line breaks.
const encode = row => JSON.stringify(row).replaceAll('[', '\\u005b').replaceAll(']', '\\u005d');
const size = line => 1 + Buffer.byteLength(line);

// Mistake records have several interdependent fields. Never cut away the remedy.
export function fitWarningSection(rows) {
  const heading = '[RELEVANT PAST MISTAKES — RETAINED CLAIMS; VERIFY BEFORE ACTING]';
  let free = 4096 - Buffer.byteLength(heading);
  const lines = [];
  for (const row of rows) {
    const line = encode(row);
    const cost = size(line);
    if (cost > free) continue;
    free -= cost;
    lines.push(line);
  }
  return { text: lines.length ? [heading, ...lines].join('\n') : '', included: lines.length,
    omitted: rows.length - lines.length };
}

// Split at the strongest cluster of distinct query terms. Keep offsets in
// the original string even when matching needs accent or case folding.
function passageSplit(text, terms) {
  if (!terms.size) return 0;
  const recent = new Map();
  let best = 0, split = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)) {
    for (const word of memoryWords(match[0], true)) {
      if (!terms.has(word)) continue;
      recent.set(word, match.index);
      for (const [term, start] of recent) if (match.index - start > 80) recent.delete(term);
      if (recent.size > best) {
        best = recent.size;
        split = match.index + match[0].length;
        if (best === terms.size) return split;
      }
    }
  }
  return split;
}

function excerptLine(record, limit, split) {
  // Two head/tail excerpts retain the subject, matching passage and final
  // correction. Their adjacent inner edges join at the original word boundary.
  let text;
  if (split && limit >= 64) {
    const left = record.text.slice(0, split);
    const right = record.text.slice(split);
    // Return unused space when the match is near either edge.
    const leftBudget = Math.min(Buffer.byteLength(left), Math.max(Math.floor(limit / 2), limit - Buffer.byteLength(right)));
    text = memoryExcerpt(left, leftBudget) + memoryExcerpt(right, limit - leftBudget);
  } else text = memoryExcerpt(record.text, limit);
  return text ? encode({ ...record, text, text_truncated: true }) : '';
}

function fitLine(row, budget) {
  if (row.full && size(row.full) <= budget) return row.full;
  let best = row.preview;
  let low = row.minimum + 1;
  let high = Math.min(row.bytes - 1, budget);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const line = excerptLine(row.record, mid, row.split);
    if (line && size(line) <= budget) {
      best = line;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

// Accept only projected depth-zero records. Keep warnings, validity and provenance
// intact. Reserve useful excerpts in rank order before expanding the best matches.
export function fitSection(label, records, maxBytes, turnTerms = []) {
  const terms = new Set(turnTerms);
  const heading = '[' + label + ']';
  let free = maxBytes - Buffer.byteLength(heading);
  const rows = [];
  for (const record of records) {
    if (free < 64) break;
    const bytes = Buffer.byteLength(record.text);
    const full = bytes < free ? encode(record) : '';
    let minimum = Math.min(bytes, 160);
    const split = bytes > minimum ? passageSplit(record.text, terms) : 0;
    let preview = bytes > minimum ? excerptLine(record, minimum, split) : full;
    if (full && size(full) <= size(preview)) preview = full;
    // Give the highest-ranked fact a chance even in a very small section.
    if (!rows.length && (!preview || size(preview) > free) && bytes > 32) {
      minimum = 32;
      preview = excerptLine(record, minimum);
    }
    if (!preview || size(preview) > free) continue;
    rows.push({ record, bytes, minimum, preview, full, split });
    free -= size(preview);
  }
  const lines = rows.map(row => {
    const budget = free + size(row.preview);
    const line = free ? fitLine(row, budget) : row.preview;
    free = budget - size(line);
    return line;
  });
  return {
    text: lines.length ? [heading, ...lines].join('\n') : '',
    included: lines.length,
    omitted: records.length - lines.length,
    ids: rows.map(row => row.record.id)
  };
}
