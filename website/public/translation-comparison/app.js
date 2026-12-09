import {locateReadingPosition, resolveReadingScroll, readingProgress} from './reader-position.js';
import {createAnnotationIndex, partitionAnnotatedRuns} from './reader-annotations.js';

const ids = ['source', 'human', 'azalea', 'direct'];
const labels = {
  source: {name: 'Original', credit: 'Russian', region: 'Russian original'},
  human: {name: 'Human', credit: 'Yana Zlochistaya', region: 'Human translation by Yana Zlochistaya'},
  azalea: {name: 'Azalea AI', credit: '', region: 'Azalea AI translation'},
  direct: {name: 'Raw AI', credit: 'Inkling-2-Mini', region: 'Raw AI translation by Inkling-2-Mini'}
};
const byId = (id) => document.getElementById(id);
const deck = byId('story-deck');
const cards = new Map();
const panes = new Map();
const paragraphs = new Map();
const programmaticTops = new WeakMap();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let data;
let groupIds = [];
let groupSet;
let activeIndex = 0;
let position;
let measurements = new WeakMap();
let readingFrame = 0;
let resizeFrame = 0;
let saveTimer = 0;
let settleTimer = 0;
let requestedDeck = null;
let restoring = false;
let ready = false;
let storageKey = '';
let resizeObserver;
let annotationIndex = new Map();
const notes = new Map();
let highlightsEnabled = true;
let annotationTrigger = null;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function versionData(id, value = data) {
  return id === 'source' ? value.fullSource : value.fullVersions[id];
}

function validateParagraphs(rows) {
  assert(Array.isArray(rows) && rows.length > 0, 'Missing story paragraphs.');
  const seen = new Set();
  for (const row of rows) {
    assert(row && typeof row.id === 'string' && !seen.has(row.id) && typeof row.text === 'string' && row.text.trim(), 'Invalid story paragraph.');
    seen.add(row.id);
    if (row.runs !== undefined) {
      assert(Array.isArray(row.runs) && row.runs.length > 0 && row.runs.every((r) => r && typeof r.text === 'string') &&
        row.runs.map((r) => r.text).join('') === row.text, 'Paragraph formatting does not match its text.');
    }
  }
}

function validateData(value) {
  assert(value && value.story && value.fullVersions && Array.isArray(value.alignmentGroups) && value.alignmentGroups.length, 'The full story is unavailable.');
  for (const id of ids) {
    const version = versionData(id, value);
    assert(version && typeof version.title === 'string' && version.title.trim(), 'A story title is missing.');
    validateParagraphs(version.paragraphs);
  }
  assert(value.fullAzalea?.paragraphs?.length === value.story.sourceParagraphCount, 'The Azalea AI source coverage is incomplete.');
  const frozenBody = value.fullAzalea.paragraphs.filter((row) => row.kind === 'body');
  assert(JSON.stringify(frozenBody.map((row) => [row.id, row.text])) ===
    JSON.stringify(value.fullVersions.azalea.paragraphs.map((row) => [row.id, row.text])), 'The full Azalea AI text differs from the frozen translation.');
  const seen = new Set();
  for (const group of value.alignmentGroups) {
    assert(group && typeof group.id === 'string' && !seen.has(group.id), 'Invalid passage alignment.');
    seen.add(group.id);
    for (const key of ['sourceParagraphIds', 'humanParagraphIds', 'azaleaParagraphIds', 'directParagraphIds']) {
      assert(Array.isArray(group[key]) && group[key].length && group[key].every((id) => typeof id === 'string'), 'Incomplete passage alignment.');
    }
  }
  for (const role of ids) {
    const rows = versionData(role, value).paragraphs;
    const key = role === 'source' ? 'sourceParagraphIds' : role + 'ParagraphIds';
    const aligned = value.alignmentGroups.flatMap((group) => group[key]);
    assert(JSON.stringify(aligned) === JSON.stringify(rows.map((row) => row.id)) &&
      new Set(aligned).size === aligned.length, 'Passage alignment must cover every paragraph exactly once in source order.');
  }
}

function appendRuns(parent, runs) {
  for (const run of runs) {
    let node = document.createTextNode(run.text);
    for (const [condition, tag] of [
      [run.bold, 'strong'], [run.italic, 'em'], [run.underline, 'u'], [run.strike, 's'],
      [run.verticalAlign === 'superscript', 'sup'], [run.verticalAlign === 'subscript', 'sub']
    ]) {
      if (condition) {
        const wrapper = document.createElement(tag);
        wrapper.append(node);
        node = wrapper;
      }
    }
    parent.append(node);
  }
}

function makeParagraph(item, role) {
  const p = document.createElement('p');
  p.dataset.paragraphId = item.id;
  const ranges = annotationIndex.get(role)?.get(item.id) || [];
  for (const segment of partitionAnnotatedRuns(item, ranges)) {
    if (!segment.noteId) appendRuns(p, segment.runs);
    else {
      const mark = document.createElement('span');
      mark.className = 'translation-highlight';
      mark.dataset.noteId = segment.noteId;
      appendRuns(mark, segment.runs);
      p.append(mark);
    }
  }
  return p;
}

function makeGroups(role) {
  const fragment = document.createDocumentFragment();
  const key = role === 'source' ? 'sourceParagraphIds' : role + 'ParagraphIds';
  const map = paragraphs.get(role);
  for (const group of data.alignmentGroups) {
    const wrapper = document.createElement('div');
    wrapper.className = 'story-group';
    wrapper.dataset.groupId = group.id;
    for (const id of group[key]) wrapper.append(makeParagraph(map.get(id), role));
    fragment.append(wrapper);
  }
  return fragment;
}

function buildReader() {
  const fragment = document.createDocumentFragment();
  for (const [index, id] of ids.entries()) {
    const meta = labels[id];
    const card = document.createElement('article');
    card.className = 'story-card';
    card.dataset.version = id;
    card.setAttribute('aria-labelledby', 'version-label-' + id);
    const header = document.createElement('header');
    header.className = 'card-header';
    const heading = document.createElement('div');
    const label = document.createElement('div');
    label.className = 'card-label';
    label.id = 'version-label-' + id;
    label.textContent = meta.name;
    const credit = document.createElement('p');
    credit.className = 'card-credit';
    credit.textContent = meta.credit;
    if (!meta.credit) credit.setAttribute('aria-hidden', 'true');
    heading.append(label, credit);
    const counter = document.createElement('span');
    counter.className = 'card-counter';
    counter.textContent = (index + 1) + ' / ' + ids.length;
    header.append(heading, counter);
    const pane = document.createElement('div');
    pane.className = 'story-scroll prose';
    pane.dataset.version = id;
    pane.lang = id === 'source' ? 'ru' : 'en';
    pane.setAttribute('role', 'region');
    pane.setAttribute('aria-label', meta.region);
    pane.tabIndex = 0;
    const content = document.createElement('div');
    content.className = 'story-content';
    const opening = document.createElement('div');
    opening.className = 'story-opening';
    const title = document.createElement('h2');
    title.textContent = versionData(id).title;
    opening.append(title);
    const body = document.createElement('div');
    body.className = 'story-text';
    body.append(makeGroups(id));
    const ending = document.createElement('p');
    ending.className = 'story-ending';
    ending.textContent = id === 'source' ? 'Конец' : 'End';
    content.append(opening, body, ending);
    pane.append(content);
    card.append(header, pane);
    fragment.append(card);
    cards.set(id, card);
    panes.set(id, pane);
    pane.addEventListener('scroll', () => onReadingScroll(id), {passive: true});
  }
  deck.replaceChildren(fragment);
}

function anchorsFor(pane) {
  const cached = measurements.get(pane);
  if (cached) return cached;
  const rect = pane.getBoundingClientRect();
  // Cards are not transformed. Preserve fractional CSS pixels; offsetHeight is
  // rounded to an integer and must not be used as an apparent scale factor.
  const rows = [...pane.querySelectorAll('.story-group')].map((group) => {
    const bounds = group.getBoundingClientRect();
    return {groupId: group.dataset.groupId, top: bounds.top - rect.top + pane.scrollTop, height: bounds.height};
  });
  measurements.set(pane, rows);
  return rows;
}

function capturePosition() {
  const pane = panes.get(ids[activeIndex]);
  position = locateReadingPosition(anchorsFor(pane), pane.scrollTop, pane.clientHeight, pane.scrollHeight);
}

function applyPosition(pane) {
  const target = resolveReadingScroll(anchorsFor(pane), position, pane.clientHeight, pane.scrollHeight);
  if (Math.abs(pane.scrollTop - target) > 0.5) {
    programmaticTops.set(pane, target);
    pane.scrollTop = target;
  }
}

function syncPanes(includeActive = false) {
  for (const [id, pane] of panes) {
    if (includeActive || id !== ids[activeIndex]) applyPosition(pane);
  }
}

function updateProgress() {
  const percent = Math.round(readingProgress(position, groupIds) * 100);
  byId('story-progress').value = percent;
  byId('progress-text').textContent = percent + '%';
}

function onReadingScroll(id) {
  const pane = panes.get(id);
  const expected = programmaticTops.get(pane);
  if (expected !== undefined) {
    programmaticTops.delete(pane);
    if (Math.abs(pane.scrollTop - expected) < 1.5) return;
  }
  if (!ready || restoring || id !== ids[activeIndex]) return;
  if (readingFrame) return;
  readingFrame = requestAnimationFrame(() => {
    readingFrame = 0;
    capturePosition();
    syncPanes();
    updateProgress();
    queueSave();
  });
}

function flushReading() {
  if (readingFrame) {
    cancelAnimationFrame(readingFrame);
    readingFrame = 0;
  }
  if (ready && !restoring) capturePosition();
}

function cardCenter(index) {
  const card = cards.get(ids[index]);
  // offsetLeft includes the deck's actual leading padding and is untransformed.
  const left = card.offsetLeft + card.offsetWidth / 2 - deck.clientWidth / 2;
  return Math.max(0, Math.min(deck.scrollWidth - deck.clientWidth, left));
}

function updateVersionUI(announce = false) {
  for (const [index, id] of ids.entries()) {
    const selected = index === activeIndex;
    const card = cards.get(id);
    card.classList.toggle('is-active', selected);
    card.inert = !selected;
    card.setAttribute('aria-hidden', String(!selected));
    document.querySelector('.version-tabs [data-version="' + id + '"]').setAttribute('aria-pressed', String(selected));
  }
  byId('previous-version').disabled = activeIndex === 0;
  byId('next-version').disabled = activeIndex === ids.length - 1;
  const id = ids[activeIndex];
  document.title = versionData(id).title + ' · ' + labels[id].name + ' · Azalea';
  if (announce) byId('version-announcement').textContent = labels[id].name +
    (id === 'source' ? '.' : ' translation.') + ' Your place in the story is kept.';
}

function chooseVersion(index, {animate = true, push = true, focusPane = false} = {}) {
  if (!ready || index < 0 || index >= ids.length || index === activeIndex) return;
  flushReading();
  syncPanes();
  activeIndex = index;
  applyPosition(panes.get(ids[activeIndex]));
  updateVersionUI(true);
  updateProgress();
  requestedDeck = {index, until: performance.now() + 1000};
  deck.scrollTo({left: cardCenter(index), behavior: animate && !reducedMotion.matches ? 'smooth' : 'auto'});
  persist(push ? 'push' : 'replace');
  if (focusPane) panes.get(ids[index]).focus({preventScroll: true});
}

function settleDeck() {
  clearTimeout(settleTimer);
  if (!ready || restoring) return;
  let nearest = 0;
  for (let i = 1; i < ids.length; i++) {
    if (Math.abs(cardCenter(i) - deck.scrollLeft) < Math.abs(cardCenter(nearest) - deck.scrollLeft)) nearest = i;
  }
  if (requestedDeck && nearest !== requestedDeck.index && performance.now() < requestedDeck.until) {
    settleTimer = setTimeout(settleDeck, 100);
    return;
  }
  requestedDeck = null;
  if (nearest !== activeIndex) {
    // Inactive panes have already followed the active reading position during the swipe.
    activeIndex = nearest;
    applyPosition(panes.get(ids[activeIndex]));
    updateVersionUI(true);
    updateProgress();
    persist('push');
  }
}

function queueSettle() {
  if (!ready || restoring) return;
  syncPanes();
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settleDeck, 140);
}

function queueReflow() {
  if (!ready || resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    measurements = new WeakMap();
    syncPanes(true);
    deck.scrollTo({left: cardCenter(activeIndex), behavior: 'auto'});
    updateProgress();
  });
}

function beginning() {
  return {groupId: groupIds[0], fraction: 0, atStart: true, atEnd: false};
}

function validPosition(value) {
  return value && groupSet.has(value.groupId) && Number.isFinite(value.fraction) &&
    value.fraction >= 0 && value.fraction <= 1 &&
    typeof value.atStart === 'boolean' && typeof value.atEnd === 'boolean';
}

function readSaved() {
  // Preserve the previous public reader's bookmark through this branding change.
  const previousKeys = ['azalea:translation-reader:v3:1f72655f', 'azalea:translation-reader:v3:4829deaf'];
  for (const key of [storageKey, ...previousKeys]) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      if (value?.schemaVersion !== 1 || !validPosition(value.position)) continue;
      const version = ids.includes(value.version) ? value.version :
        key === previousKeys.at(-1) ? 'azalea' : null;
      if (version) return {...value, version};
    } catch {}
  }
  return null;
}

function readLocation() {
  const saved = readSaved();
  const params = new URLSearchParams(location.search);
  // Old links to our translation retain their passage and use the public name.
  const explicitVersion = ids.includes(params.get('version')) ? params.get('version') :
    params.has('version') || params.get('view') === 'story' ? 'azalea' : null;
  const version = explicitVersion || saved?.version || 'human';
  let nextPosition = saved?.position || beginning();
  if (params.has('at')) {
    const at = params.get('at');
    if (at === 'start') nextPosition = beginning();
    else if (at === 'end') nextPosition = {groupId: groupIds.at(-1), fraction: 1, atStart: false, atEnd: true};
    else if (groupSet.has(at)) {
      const fraction = Number(params.get('fraction') || 0);
      nextPosition = {groupId: at, fraction: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0, atStart: false, atEnd: false};
    } else nextPosition = beginning();
  } else if (params.has('excerpt')) {
    const number = Number(params.get('excerpt'));
    const groupNumber = Number.isInteger(number) && number > 0 ? data.examples?.[number - 1]?.alignmentGroupNumbers?.[0] : null;
    const group = Number.isInteger(groupNumber) ? data.alignmentGroups[groupNumber - 1] : null;
    nextPosition = group ? {groupId: group.id, fraction: 0, atStart: false, atEnd: false} : beginning();
  } else if (params.get('view') === 'story') nextPosition = beginning();
  return {version, position: nextPosition};
}

function fingerprint(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

function persist(mode = 'replace') {
  if (!ready || restoring || !validPosition(position)) return;
  clearTimeout(saveTimer);
  const snapshot = {schemaVersion: 1, version: ids[activeIndex], position};
  try {localStorage.setItem(storageKey, JSON.stringify(snapshot));} catch {}
  const url = new URL(location.href);
  url.searchParams.delete('view');
  url.searchParams.delete('excerpt');
  url.searchParams.set('version', snapshot.version);
  url.searchParams.set('at', position.atStart ? 'start' : position.atEnd ? 'end' : position.groupId);
  if (!position.atStart && !position.atEnd && position.fraction > 0) url.searchParams.set('fraction', position.fraction.toFixed(4));
  else url.searchParams.delete('fraction');
  const current = location.pathname + location.search + location.hash;
  const next = url.pathname + url.search + url.hash;
  if (next !== current) {
    // Browser history can be rate-limited or inactive during pagehide; the local
    // reading bookmark above remains useful even when the address cannot update.
    try {history[mode === 'push' ? 'pushState' : 'replaceState'](snapshot, '', next);} catch {}
  }
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persist('replace'), 250);
}

function restoreLocation() {
  clearTimeout(saveTimer);
  clearTimeout(settleTimer);
  if (readingFrame) cancelAnimationFrame(readingFrame);
  readingFrame = 0;
  requestedDeck = null;
  restoring = true;
  const state = readLocation();
  activeIndex = ids.indexOf(state.version);
  position = state.position;
  updateVersionUI();
  syncPanes(true);
  deck.scrollTo({left: cardCenter(activeIndex), behavior: 'auto'});
  updateProgress();
  requestAnimationFrame(() => {restoring = false; persist('replace');});
}

function setHighlights(enabled, save = true) {
  highlightsEnabled = Boolean(enabled);
  document.body.classList.toggle('highlights-on', highlightsEnabled);
  byId('toggle-highlights').setAttribute('aria-pressed', String(highlightsEnabled));
  byId('toggle-highlights').title = highlightsEnabled ? 'Hide phrase highlights' : 'Show phrase highlights';
  for (const mark of deck.querySelectorAll('.translation-highlight')) {
    if (highlightsEnabled) {
      mark.setAttribute('role', 'button');
      mark.tabIndex = 0;
      mark.setAttribute('aria-haspopup', 'dialog');
      mark.setAttribute('aria-controls', 'annotation-dialog');
      mark.setAttribute('aria-label', notes.get(mark.dataset.noteId).title + ': ' + mark.textContent);
    } else {
      for (const attribute of ['role', 'tabindex', 'aria-haspopup', 'aria-controls', 'aria-label']) mark.removeAttribute(attribute);
    }
  }
  if (save) {
    try {localStorage.setItem('azalea:translation-highlights:v1', String(highlightsEnabled));} catch {}
  }
}

function openAnnotation(trigger) {
  if (!highlightsEnabled) return;
  const note = notes.get(trigger.dataset.noteId);
  if (!note) return;
  annotationTrigger = trigger;
  byId('annotation-title').textContent = note.title;
  byId('annotation-explanation').textContent = note.explanation;
  const fragment = document.createDocumentFragment();
  for (const id of ids) {
    const version = note.versions[id];
    const section = document.createElement('section');
    section.className = 'annotation-version';
    section.classList.toggle('is-current', id === ids[activeIndex]);
    const label = document.createElement('h3');
    label.textContent = labels[id].name;
    const quote = document.createElement('blockquote');
    quote.lang = id === 'source' ? 'ru' : 'en';
    quote.textContent = version.quote;
    const explanation = document.createElement('p');
    explanation.textContent = version.note;
    section.append(label, quote, explanation);
    fragment.append(section);
  }
  byId('annotation-comparisons').replaceChildren(fragment);
  byId('annotation-dialog').showModal();
  byId('annotation-content').scrollTop = 0;
}

function wireAnnotations() {
  if (!notes.size) return;
  try {highlightsEnabled = localStorage.getItem('azalea:translation-highlights:v1') !== 'false';} catch {}
  setHighlights(highlightsEnabled, false);
  byId('toggle-highlights').hidden = false;
  byId('toggle-highlights').addEventListener('click', () => setHighlights(!highlightsEnabled));
  deck.addEventListener('click', (event) => {
    const mark = event.target.closest('.translation-highlight');
    if (mark && window.getSelection()?.isCollapsed !== false) openAnnotation(mark);
  });
  deck.addEventListener('keydown', (event) => {
    if (!highlightsEnabled || !['Enter', ' '].includes(event.key)) return;
    const mark = event.target.closest('.translation-highlight');
    if (!mark) return;
    event.preventDefault();
    openAnnotation(mark);
  });
  byId('annotation-dialog').addEventListener('close', () => {
    if (annotationTrigger?.isConnected) annotationTrigger.focus({preventScroll: true});
    annotationTrigger = null;
  });
}

function wireDialogs() {
  byId('open-about').addEventListener('click', () => byId('about-dialog').showModal());
  document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => byId(button.dataset.close).close()));
  document.querySelectorAll('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    }
  }));
  const downloads = document.querySelector('.downloads');
  document.addEventListener('click', (event) => {
    if (downloads.open && (!downloads.contains(event.target) || event.target.closest('a'))) downloads.open = false;
  });
  document.addEventListener('keydown', (event) => {if (event.key === 'Escape') downloads.open = false;});
}

function wireReader() {
  document.querySelectorAll('.version-tabs [data-version]').forEach((button) => {
    button.addEventListener('click', () => chooseVersion(ids.indexOf(button.dataset.version)));
  });
  byId('previous-version').addEventListener('click', () => chooseVersion(activeIndex - 1));
  byId('next-version').addEventListener('click', () => chooseVersion(activeIndex + 1));
  deck.addEventListener('scroll', queueSettle, {passive: true});
  deck.addEventListener('scrollend', settleDeck);
  deck.addEventListener('focus', (event) => {
    if (event.target === deck && ready) panes.get(ids[activeIndex]).focus({preventScroll: true});
  });
  deck.addEventListener('pointerdown', () => {if (ready) {flushReading(); syncPanes();}}, {passive: true});
  deck.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    chooseVersion(activeIndex + (event.key === 'ArrowRight' ? 1 : -1), {focusPane: true});
  });
  window.addEventListener('resize', queueReflow, {passive: true});
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(queueReflow);
    for (const pane of panes.values()) {
      resizeObserver.observe(pane);
      resizeObserver.observe(pane.firstElementChild);
    }
  }
  document.fonts?.ready.then(queueReflow).catch(() => {});
  window.addEventListener('popstate', restoreLocation);
  window.addEventListener('pagehide', () => {flushReading(); persist('replace');});
  document.addEventListener('visibilitychange', () => {if (document.hidden) {flushReading(); persist('replace');}});
}

async function init() {
  wireDialogs();
  try {
    const [response, annotationResponse] = await Promise.all([
      fetch('/translation-comparison/site-data.json'),
      fetch('/translation-comparison/annotations.json').catch(() => null)
    ]);
    assert(response.ok, 'Could not load translation data.');
    data = await response.json();
    validateData(data);
    try {
      assert(annotationResponse?.ok, 'Phrase notes are unavailable.');
      const payload = await annotationResponse.json();
      annotationIndex = createAnnotationIndex(payload, data);
      for (const note of payload.notes) notes.set(note.id, note);
    } catch {
      // An optional editorial overlay must not prevent reading the story.
      console.warn('Phrase notes are unavailable.');
    }
    groupIds = data.alignmentGroups.map((group) => group.id);
    groupSet = new Set(groupIds);
    for (const id of ids) paragraphs.set(id, new Map(versionData(id).paragraphs.map((row) => [row.id, row])));
    storageKey = 'azalea:translation-reader:v3:' + fingerprint(JSON.stringify([
      data.story.originalTitle, data.story.sourceUrl, data.fullVersions
    ]));
    buildReader();
    document.querySelector('.reader-shell').hidden = false;
    document.querySelector('.reading-toolbar').hidden = false;
    byId('load-status').hidden = true;
    ready = true;
    restoreLocation();
    wireReader();
    wireAnnotations();
  } catch (error) {
    byId('load-status').textContent = 'The reader could not load. Please refresh, or download the Word documents above.';
    byId('load-status').setAttribute('role', 'alert');
    document.querySelectorAll('.version-tabs button').forEach((button) => {button.disabled = true;});
    console.error(error);
  }
}

init();
