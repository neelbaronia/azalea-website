/**
 * Track a place in the story by a shared semantic group, not by the percentage
 * of a version's total height. A group can contain different paragraph counts
 * in each translation. Geometry is measured in the pane's scroll coordinates.
 */

const EDGE_TOLERANCE = 1;
const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
const readingLine = (viewportHeight) => Math.min(64, Math.max(0, finite(viewportHeight)) * 0.15);

function measuredGroups(anchors) {
  if (!Array.isArray(anchors)) return [];
  const seen = new Set();
  return anchors.filter((anchor) => anchor && typeof anchor.groupId === 'string' && anchor.groupId.length &&
    Number.isFinite(anchor.top) && Number.isFinite(anchor.height) && anchor.height > 0 &&
    Number.isFinite(anchor.top + anchor.height))
    .map(({groupId, top, height}) => ({groupId, top: Math.max(0, top), height}))
    .sort((a, b) => a.top - b.top)
    .filter(({groupId}) => {
      if (seen.has(groupId)) return false;
      seen.add(groupId);
      return true;
    });
}

function scrollRange(viewportHeight, scrollHeight) {
  return Math.max(0, finite(scrollHeight) - Math.max(0, finite(viewportHeight)));
}

/**
 * The reading line is 15% below the viewport's top, capped at 64px. atStart
 * preserves true scroll-top even when the versions have different title space.
 * atEnd preserves the last page rather than switching to the middle of a long
 * last paragraph. Both can be true when the entire version fits in its pane;
 * resolving that position gives the beginning precedence.
 */
export function locateReadingPosition(anchors, scrollTop, viewportHeight, scrollHeight) {
  const groups = measuredGroups(anchors);
  const maximum = scrollRange(viewportHeight, scrollHeight);
  const top = clamp(finite(scrollTop), 0, maximum);
  const atStart = top <= EDGE_TOLERANCE;
  if (!groups.length) return {groupId: null, fraction: 0, atStart, atEnd: false};

  const atEnd = top >= maximum - EDGE_TOLERANCE;
  if (atStart) return {groupId: groups[0].groupId, fraction: 0, atStart: true, atEnd};
  if (atEnd) return {groupId: groups.at(-1).groupId, fraction: 1, atStart: false, atEnd: true};

  const y = top + readingLine(viewportHeight);
  let group = groups[0];
  for (const candidate of groups) {
    if (candidate.top > y) break;
    group = candidate;
  }
  return {
    groupId: group.groupId,
    fraction: clamp((y - group.top) / group.height, 0, 1),
    atStart: false,
    atEnd: false,
  };
}

/** Resolve a captured semantic place using another version's measured groups. */
export function resolveReadingScroll(anchors, position, viewportHeight, scrollHeight) {
  const groups = measuredGroups(anchors);
  if (!groups.length || !position || position.atStart === true) return 0;
  const maximum = scrollRange(viewportHeight, scrollHeight);
  const group = groups.find(({groupId}) => groupId === position.groupId);
  if (!group) return 0;
  if (position.atEnd === true) return maximum;
  const fraction = clamp(finite(position.fraction), 0, 1);
  return clamp(group.top + group.height * fraction - readingLine(viewportHeight), 0, maximum);
}

/** Approximate story progress in shared groups; deliberately independent of pixels. */
export function readingProgress(position, groupIds) {
  const ids = Array.isArray(groupIds) ? [...new Set(groupIds.filter((id) => typeof id === 'string' && id.length))] : [];
  const index = position ? ids.indexOf(position.groupId) : -1;
  if (index < 0 || position.atStart === true) return 0;
  if (position.atEnd === true) return 1;
  return (index + clamp(finite(position.fraction), 0, 1)) / ids.length;
}
