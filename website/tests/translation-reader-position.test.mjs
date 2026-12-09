import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

// The public asset is an ES module in the browser. Loading those exact bytes as
// a data URL keeps this Node test independent of the app package's module type.
const code = await readFile(new URL('../public/translation-comparison/reader-position.js', import.meta.url), 'utf8');
const {locateReadingPosition, resolveReadingScroll, readingProgress} = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const approximately = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} should equal ${expected}`);

test('switching versions follows the same many-to-many passage rather than total scroll percentage', () => {
  // Human g2 is one short paragraph; AI g2 is two much longer paragraphs.
  const human = [{groupId: 'g1', top: 180, height: 360}, {groupId: 'g2', top: 540, height: 150}, {groupId: 'g3', top: 690, height: 600}];
  const ai = [{groupId: 'g1', top: 120, height: 300}, {groupId: 'g2', top: 420, height: 400}, {groupId: 'g3', top: 820, height: 300}];
  const place = locateReadingPosition(human, 570, 400, 1400);
  assert.equal(place.groupId, 'g2');
  approximately(place.fraction, .6);
  const target = resolveReadingScroll(ai, place, 400, 1300);
  approximately(target, 600);
  const afterSwitch = locateReadingPosition(ai, target, 400, 1300);
  assert.equal(afterSwitch.groupId, 'g2');
  approximately(afterSwitch.fraction, .6);
  assert.notEqual(target, (570 / 1000) * 900);
});

test('true beginning remains at the beginning despite different title heights', () => {
  const human = [{groupId: 'g1', top: 300, height: 400}];
  const ai = [{groupId: 'g1', top: 80, height: 500}];
  const start = locateReadingPosition(human, 0, 400, 1000);
  assert.equal(start.atStart, true);
  assert.equal(resolveReadingScroll(ai, start, 400, 1000), 0);
  // A reader who has moved through title space is distinct from exact top.
  const belowTitle = locateReadingPosition(human, 80, 400, 1000);
  assert.equal(belowTitle.atStart, false);
  assert.equal(belowTitle.groupId, 'g1');
  assert.equal(belowTitle.fraction, 0);
  assert.equal(resolveReadingScroll(ai, belowTitle, 400, 1000), 20);
});

test('a reading line exactly at a group boundary enters the next passage', () => {
  const groups = [{groupId: 'g1', top: 100, height: 200}, {groupId: 'g2', top: 300, height: 200}];
  const place = locateReadingPosition(groups, 240, 400, 1200);
  assert.equal(place.groupId, 'g2');
  assert.equal(place.fraction, 0);
  assert.equal(place.atStart, false);
  assert.equal(place.atEnd, false);
});

test('switching at the end shows the other version’s last page', () => {
  const human = [{groupId: 'g1', top: 100, height: 200}, {groupId: 'g2', top: 300, height: 600}];
  const ai = [{groupId: 'g1', top: 160, height: 500}, {groupId: 'g2', top: 660, height: 1000}];
  const end = locateReadingPosition(human, 520, 380, 900);
  assert.equal(end.atEnd, true);
  assert.equal(end.groupId, 'g2');
  assert.equal(resolveReadingScroll(ai, end, 380, 1740), 1360);
  assert.equal(readingProgress(end, ['g1', 'g2']), 1);
});

test('a short story that fits in the viewport starts another version at top', () => {
  const small = [{groupId: 'g1', top: 80, height: 120}];
  const place = locateReadingPosition(small, 0, 600, 200);
  assert.equal(place.atStart, true);
  assert.equal(place.atEnd, true);
  assert.equal(resolveReadingScroll([{groupId: 'g1', top: 100, height: 1200}], place, 600, 1400), 0);
});

test('a resize or font reflow preserves the passage and fraction with a different reading line', () => {
  const old = [{groupId: 'g1', top: 120, height: 300}, {groupId: 'g2', top: 420, height: 600}, {groupId: 'g3', top: 1020, height: 800}];
  const reflowed = [{groupId: 'g1', top: 210, height: 800}, {groupId: 'g2', top: 1010, height: 900}, {groupId: 'g3', top: 1910, height: 1200}];
  const before = locateReadingPosition(old, 536, 600, 1900);
  assert.equal(before.groupId, 'g2');
  approximately(before.fraction, .3);
  const newTop = resolveReadingScroll(reflowed, before, 250, 3200);
  approximately(newTop, 1242.5);
  const after = locateReadingPosition(reflowed, newTop, 250, 3200);
  assert.equal(after.groupId, before.groupId);
  approximately(after.fraction, before.fraction);
});

test('invalid or unavailable geometry stays finite and safe during loading', () => {
  const invalid = [null, {}, {groupId: 'x', top: Infinity, height: 50}, {groupId: 'y', top: 10, height: 0}, {groupId: 'z', top: NaN, height: -1}];
  const place = locateReadingPosition(invalid, Infinity, NaN, undefined);
  assert.equal(place.groupId, null);
  assert.equal(place.fraction, 0);
  assert.equal(resolveReadingScroll(invalid, place, 500, 1000), 0);
  assert.equal(resolveReadingScroll(null, null, NaN, Infinity), 0);
  const valid = [{groupId: 'g1', top: 100, height: 200}, {groupId: 'g2', top: 300, height: 200}];
  assert.equal(resolveReadingScroll(valid, {groupId: 'missing', fraction: .5}, 100, 600), 0);
  assert.equal(resolveReadingScroll(valid, {groupId: 'g1', fraction: -2}, 100, 600), 85);
  assert.equal(resolveReadingScroll(valid, {groupId: 'g1', fraction: 2}, 100, 600), 285);
  assert.ok(Number.isFinite(resolveReadingScroll(valid, {groupId: 'g2', fraction: NaN}, Infinity, NaN)));
});

test('progress uses shared group identity and inputs are not mutated', () => {
  const anchors = Object.freeze([Object.freeze({groupId: 'b', top: 300, height: 200}), Object.freeze({groupId: 'a', top: 100, height: 200})]);
  const original = JSON.stringify(anchors);
  const place = locateReadingPosition(anchors, 335, 100, 900);
  assert.equal(place.groupId, 'b');
  approximately(place.fraction, .25);
  approximately(readingProgress(place, ['a', 'b', 'b', 'c']), 1.25 / 3);
  assert.equal(readingProgress({...place, atStart: true}, ['a', 'b', 'c']), 0);
  assert.equal(readingProgress({groupId: 'missing', atEnd: true}, ['a', 'b']), 0);
  assert.equal(readingProgress(place, []), 0);
  assert.equal(JSON.stringify(anchors), original);
});
