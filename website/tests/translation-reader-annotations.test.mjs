import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const code = await readFile(new URL('../public/translation-comparison/reader-annotations.js', import.meta.url), 'utf8');
const {createAnnotationIndex, partitionAnnotatedRuns} = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const roles = ['source', 'human', 'azalea', 'direct'];
const textOf = (segments) => segments.flatMap((segment) => segment.runs).map((run) => run.text).join('');

function fixture() {
  const data = {fullSource: {paragraphs: []}, fullVersions: {}, alignmentGroups: []};
  const group = {id: 'g1'};
  const versions = {};
  for (const role of roles) {
    const id = role + '-p1';
    const row = {id, text: 'Before “keep a close eye” after.'};
    if (role === 'source') data.fullSource.paragraphs.push(row);
    else data.fullVersions[role] = {paragraphs: [row]};
    group[role === 'source' ? 'sourceParagraphIds' : role + 'ParagraphIds'] = [id];
    versions[role] = {paragraphId: id, quote: 'keep a close eye', note: 'An idiom for careful attention.'};
  }
  data.alignmentGroups.push(group);
  const payload = {schemaVersion: 1, notes: [{id: 'watchfulness', title: 'Watchfulness', groupId: 'g1', explanation: 'The warning uses an idiom.', versions}]};
  return {data, payload};
}

test('a quote spanning rich-text runs retains exact wording and each original style', () => {
  const paragraph = {text: 'Before keep a close eye after.', runs: [
    {text: 'Before keep ', bold: true, fontFamily: 'Georgia'},
    {text: 'a close', italic: true},
    {text: ' eye after.', underline: true}
  ]};
  const range = {noteId: 'watchfulness', start: 7, end: 23};
  const segments = partitionAnnotatedRuns(paragraph, [range]);
  assert.equal(textOf(segments), paragraph.text);
  assert.deepEqual(segments, [
    {noteId: null, runs: [{text: 'Before ', bold: true, fontFamily: 'Georgia'}]},
    {noteId: 'watchfulness', runs: [{text: 'keep ', bold: true, fontFamily: 'Georgia'}, {text: 'a close', italic: true}, {text: ' eye', underline: true}]},
    {noteId: null, runs: [{text: ' after.', underline: true}]}
  ]);
});

test('Unicode, punctuation and markup-like strings remain literal and exact', () => {
  const paragraph = {text: 'Женя: “Mom 👁️” — <b>stay</b>.'};
  const quote = '“Mom 👁️”';
  const start = paragraph.text.indexOf(quote);
  const segments = partitionAnnotatedRuns(paragraph, [{noteId: 'voice', start, end: start + quote.length}]);
  assert.equal(textOf(segments), paragraph.text);
  assert.equal(segments.find((segment) => segment.noteId)?.runs[0].text, quote);
  assert.equal(segments.at(-1).runs[0].text, ' — <b>stay</b>.');
});

test('unannotated runs, adjacent highlights and empty runs preserve their text', () => {
  const paragraph = {text: 'abcd', runs: [{text: ''}, {text: 'ab', bold: true}, {text: ''}, {text: 'cd', italic: true}]};
  assert.equal(textOf(partitionAnnotatedRuns(paragraph)), 'abcd');
  assert.deepEqual(partitionAnnotatedRuns(paragraph, [{noteId: 'a', start: 0, end: 2}, {noteId: 'b', start: 2, end: 4}]), [
    {noteId: 'a', runs: [{text: 'ab', bold: true}]}, {noteId: 'b', runs: [{text: 'cd', italic: true}]}
  ]);
  assert.deepEqual(partitionAnnotatedRuns({text: '', runs: []}), []);
});

test('the index binds each exact quote to its correct aligned role and paragraph', () => {
  const {payload, data} = fixture();
  const index = createAnnotationIndex(payload, data);
  assert.deepEqual([...index.keys()], roles);
  for (const role of roles) {
    assert.deepEqual(index.get(role).get(role + '-p1'), [{noteId: 'watchfulness', start: 8, end: 24}]);
  }
});

test('repeated or stale quotes are rejected instead of highlighting an arbitrary occurrence', () => {
  const {payload, data} = fixture();
  payload.notes[0].versions.source.quote = 'missing';
  assert.throws(() => createAnnotationIndex(payload, data), /missing or ambiguous/);
  payload.notes[0].versions.source.quote = 'eye';
  data.fullSource.paragraphs[0].text = 'eye and eye';
  assert.throws(() => createAnnotationIndex(payload, data), /missing or ambiguous/);
  payload.notes[0].versions.source.quote = 'aa';
  data.fullSource.paragraphs[0].text = 'aaa';
  assert.throws(() => createAnnotationIndex(payload, data), /missing or ambiguous/);
});

test('a stale alignment group, wrong paragraph, duplicate note or missing role is rejected', () => {
  for (const change of [
    ({payload}) => {payload.notes[0].groupId = 'missing';},
    ({data}) => {data.alignmentGroups[0].sourceParagraphIds = ['another-paragraph'];},
    ({payload}) => {payload.notes.push(structuredClone(payload.notes[0]));},
    ({payload}) => {delete payload.notes[0].versions.direct;}
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => createAnnotationIndex(f.payload, f.data));
  }
});

test('overlapping highlights are rejected while neighboring quotes are allowed', () => {
  const {payload, data} = fixture();
  const other = structuredClone(payload.notes[0]); other.id = 'attention';
  for (const role of roles) other.versions[role].quote = 'close eye';
  payload.notes.push(other);
  assert.throws(() => createAnnotationIndex(payload, data), /overlap/);
  assert.throws(() => partitionAnnotatedRuns({text: 'abcd'}, [
    {noteId: 'a', start: 0, end: 3}, {noteId: 'b', start: 2, end: 4}
  ]), /overlap/);
});

test('bad numeric offsets and mismatched formatted text fail safely', () => {
  for (const range of [{noteId: 'n', start: -1, end: 1}, {noteId: 'n', start: 0, end: Infinity},
    {noteId: 'n', start: .5, end: 2}, {noteId: 'n', start: 2, end: 2}, {noteId: 'n', start: 0, end: 5}]) {
    assert.throws(() => partitionAnnotatedRuns({text: 'abcd'}, [range]), /Invalid annotation range/);
  }
  assert.throws(() => partitionAnnotatedRuns({text: 'actual', runs: [{text: 'different'}]}), /formatting does not match/);
});

test('indexing and run partitioning never mutate editorial data, source text or input ranges', () => {
  const f = fixture();
  const before = JSON.stringify(f);
  const index = createAnnotationIndex(f.payload, f.data);
  index.get('source').get('source-p1')[0].start = 0;
  assert.equal(JSON.stringify(f), before);
  const paragraph = Object.freeze({text: 'abcd', runs: Object.freeze([Object.freeze({text: 'abcd', italic: true})])});
  const ranges = Object.freeze([Object.freeze({noteId: 'tail', start: 2, end: 4}), Object.freeze({noteId: 'head', start: 0, end: 2})]);
  const prior = JSON.stringify({paragraph, ranges});
  const result = partitionAnnotatedRuns(paragraph, ranges);
  result[0].runs[0].italic = false;
  assert.equal(JSON.stringify({paragraph, ranges}), prior);
});
