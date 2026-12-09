/** Text-only annotation helpers. Offsets use JavaScript's UTF-16 string indices. */
const ROLES = ['source', 'human', 'azalea', 'direct'];
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function sortedRanges(ranges, textLength) {
  requireValue(Array.isArray(ranges), 'Invalid annotation ranges.');
  const ordered = ranges.map((range) => {
    requireValue(range && nonempty(range.noteId) && Number.isInteger(range.start) &&
      Number.isInteger(range.end) && range.start >= 0 && range.end > range.start &&
      range.end <= textLength, 'Invalid annotation range.');
    return {noteId: range.noteId, start: range.start, end: range.end};
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < ordered.length; i++) {
    requireValue(ordered[i].start >= ordered[i - 1].end, 'Annotation ranges overlap.');
  }
  return ordered;
}

/**
 * Validate source-bound quotes before highlighting anything. The returned maps
 * contain new offset records, not references into the editorial payload.
 */
export function createAnnotationIndex(payload, data) {
  requireValue(payload?.schemaVersion === 1 && Array.isArray(payload.notes), 'Invalid annotation data.');
  requireValue(data && Array.isArray(data.alignmentGroups), 'Missing annotation alignment.');
  const index = new Map(ROLES.map((role) => [role, new Map()]));
  const paragraphMaps = new Map();
  for (const role of ROLES) {
    const rows = role === 'source' ? data.fullSource?.paragraphs : data.fullVersions?.[role]?.paragraphs;
    requireValue(Array.isArray(rows), 'Missing annotation paragraphs.');
    const map = new Map();
    for (const paragraph of rows) {
      requireValue(paragraph && nonempty(paragraph.id) && typeof paragraph.text === 'string' &&
        !map.has(paragraph.id), 'Invalid annotation paragraph.');
      map.set(paragraph.id, paragraph);
    }
    paragraphMaps.set(role, map);
  }
  const groups = new Map();
  for (const group of data.alignmentGroups) {
    requireValue(group && nonempty(group.id) && !groups.has(group.id), 'Invalid annotation alignment.');
    groups.set(group.id, group);
  }
  const seen = new Set();
  for (const note of payload.notes) {
    requireValue(note && nonempty(note.id) && !seen.has(note.id) && nonempty(note.title) &&
      nonempty(note.explanation) && nonempty(note.groupId), 'Invalid editorial note.');
    seen.add(note.id);
    const group = groups.get(note.groupId);
    requireValue(group, 'Editorial note refers to an unknown passage.');
    for (const role of ROLES) {
      const variant = note.versions?.[role];
      requireValue(variant && nonempty(variant.paragraphId) && nonempty(variant.quote) &&
        nonempty(variant.note), 'Editorial note is missing a version.');
      const paragraph = paragraphMaps.get(role).get(variant.paragraphId);
      const groupKey = role === 'source' ? 'sourceParagraphIds' : role + 'ParagraphIds';
      requireValue(paragraph && Array.isArray(group[groupKey]) &&
        group[groupKey].includes(variant.paragraphId), 'Editorial note does not match its passage.');
      const start = paragraph.text.indexOf(variant.quote);
      requireValue(start !== -1 && paragraph.text.indexOf(variant.quote, start + 1) === -1,
        'Editorial quote is missing or ambiguous.');
      const ranges = index.get(role).get(variant.paragraphId) || [];
      ranges.push({noteId: note.id, start, end: start + variant.quote.length});
      index.get(role).set(variant.paragraphId, ranges);
    }
  }
  for (const role of ROLES) {
    for (const [id, ranges] of index.get(role)) {
      index.get(role).set(id, sortedRanges(ranges, paragraphMaps.get(role).get(id).text.length));
    }
  }
  return index;
}

/**
 * Partition an exact paragraph into plain and highlighted segments. Each keeps
 * the original run properties so a quote crossing emphasis does not flatten it.
 * Callers must insert run.text as text nodes, never as HTML.
 */
export function partitionAnnotatedRuns(paragraph, ranges = []) {
  requireValue(paragraph && typeof paragraph.text === 'string', 'Invalid paragraph text.');
  const runs = paragraph.runs === undefined ? [{text: paragraph.text}] : paragraph.runs;
  requireValue(Array.isArray(runs) && runs.every((run) => run && typeof run.text === 'string') &&
    runs.map((run) => run.text).join('') === paragraph.text, 'Paragraph formatting does not match its text.');
  const ordered = sortedRanges(ranges, paragraph.text.length);
  const intervals = [];
  let cursor = 0;
  for (const range of ordered) {
    if (cursor < range.start) intervals.push({noteId: null, start: cursor, end: range.start});
    intervals.push(range);
    cursor = range.end;
  }
  if (cursor < paragraph.text.length) intervals.push({noteId: null, start: cursor, end: paragraph.text.length});
  const segments = [];
  let runIndex = 0;
  let runStart = 0;
  for (const interval of intervals) {
    const sliced = [];
    while (runIndex < runs.length) {
      const run = runs[runIndex];
      const runEnd = runStart + run.text.length;
      if (runEnd <= interval.start) {
        runStart = runEnd;
        runIndex++;
        continue;
      }
      if (runStart >= interval.end) break;
      const text = run.text.slice(Math.max(0, interval.start - runStart), Math.min(run.text.length, interval.end - runStart));
      if (text) sliced.push({...run, text});
      if (runEnd >= interval.end) break;
      runStart = runEnd;
      runIndex++;
    }
    segments.push({noteId: interval.noteId, runs: sliced});
  }
  return segments;
}
