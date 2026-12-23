import test from 'node:test';
import assert from 'node:assert/strict';
import { inMorningWindow, localDay } from './schedule.js';

const at = (h, m) => new Date(2026, 11, 21, h, m);

test('the morning window is 07:30 up to (not including) 08:00, local time', () => {
  assert.equal(inMorningWindow(at(7, 29)), false);
  assert.equal(inMorningWindow(at(7, 30)), true);
  assert.equal(inMorningWindow(at(7, 59)), true);
  assert.equal(inMorningWindow(at(8, 0)), false);
  assert.equal(inMorningWindow(at(19, 45)), false);
});

test('localDay is the local calendar date', () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});
