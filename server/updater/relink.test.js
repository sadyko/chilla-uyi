import test from 'node:test';
import assert from 'node:assert/strict';
import { knownVersion, relinkPick, relinkProblem, relinkAdvice } from './relink.js';

const st = (o = {}) => ({ pending: null, bad: [], last: null, notified: {}, ...o });

test('knownVersion: state.last (to after a confirm, from after a rollback), else state.installed', () => {
  assert.equal(knownVersion(st({ last: { ok: true, from: '1.0.0', to: '1.1.0' } })), '1.1.0');
  assert.equal(knownVersion(st({ last: { ok: false, from: '1.0.0', to: '1.1.0' } })), '1.0.0');
  assert.equal(knownVersion(st({ installed: { version: '1.0.0', at: 'x' } })), '1.0.0');
  assert.equal(knownVersion(st({ last: { ok: true, from: '1.0.0', to: '1.2.0' }, installed: { version: '1.0.0' } })), '1.2.0');
  assert.equal(knownVersion(st({ last: { ok: true, to: 'junk' }, installed: { version: '1.0.0' } })), '1.0.0');
  assert.equal(knownVersion(st()), null);
  assert.equal(knownVersion(null), null);
});

test('relinkPick with a known version: exactly that one, never older, never newer (review p12 cases)', () => {
  // A: the last confirmed 1.1.0 is gone, a staged 1.2.0 is there: nothing (setup can fetch 1.1.0)
  assert.deepEqual(relinkPick({ usable: ['1.2.0'], state: st({ last: { ok: true, from: '1.0.0', to: '1.1.0' } }) }),
    { version: null, known: '1.1.0', reason: 'known_missing' });
  // B: the last confirmed 1.2.0 is gone, older ones are there: nothing (old code on a newer database)
  assert.deepEqual(relinkPick({ usable: ['1.1.0', '1.0.0'], state: st({ last: { ok: true, from: '1.1.0', to: '1.2.0' } }) }),
    { version: null, known: '1.2.0', reason: 'known_missing' });
  // C: installed 1.0.0 gone, only a staged 1.1.0: nothing
  assert.deepEqual(relinkPick({ usable: ['1.1.0'], state: st({ installed: { version: '1.0.0' } }) }),
    { version: null, known: '1.0.0', reason: 'known_missing' });
  // D: the normal case
  assert.deepEqual(relinkPick({ usable: ['1.1.0', '1.0.0'], state: st({ installed: { version: '1.0.0' }, last: { ok: true, from: '1.0.0', to: '1.1.0' } }) }),
    { version: '1.1.0', known: '1.1.0' });
  // after a rollback: the version before it
  assert.deepEqual(relinkPick({ usable: ['1.1.0', '1.0.0'], state: st({ bad: ['1.1.0'], last: { ok: false, from: '1.0.0', to: '1.1.0' } }) }),
    { version: '1.0.0', known: '1.0.0' });
  // the known one marked bad: nothing
  assert.deepEqual(relinkPick({ usable: ['1.0.0'], state: st({ bad: ['1.0.0'], installed: { version: '1.0.0' } }) }),
    { version: null, known: '1.0.0', reason: 'known_bad' });
});

test('relinkPick without a known version: the only usable one; several, none, or an unreadable state -> nothing', () => {
  assert.deepEqual(relinkPick({ usable: ['1.0.0'], state: st() }), { version: '1.0.0', known: null });
  assert.deepEqual(relinkPick({ usable: ['1.1.0', '1.0.0'], state: st({ bad: ['1.1.0'] }) }), { version: '1.0.0', known: null });
  assert.deepEqual(relinkPick({ usable: ['1.1.0', '1.0.0'], state: st() }), { version: null, known: null, reason: 'no_history_many' });
  assert.deepEqual(relinkPick({ usable: [], state: st() }), { version: null, known: null, reason: 'nothing_usable' });
  // both state files damaged: readState gave defaults, so the history is lost, not empty
  assert.deepEqual(relinkPick({ usable: ['1.0.0'], state: st(), stateOk: false }), { version: null, known: null, reason: 'state_unreadable' });
});

test('relinkPick with a pending switch: nothing, whatever the history and the folders say (review u1)', () => {
  const pending = { from: '1.0.0', to: '1.1.0', backup: null, at: 'x', startedAt: 'y' };
  for (const usable of [['1.0.0'], ['1.0.0', '1.1.0'], []]) {
    for (const extra of [{}, { last: { ok: true, from: '0.9.0', to: '1.0.0' } }, { installed: { version: '1.0.0' } }]) {
      assert.deepEqual(relinkPick({ usable, state: st({ pending, ...extra }) }),
        { version: null, known: null, reason: 'pending_switch', from: '1.0.0', to: '1.1.0' }, JSON.stringify([usable, extra]));
    }
  }
  const r = relinkPick({ usable: ['1.0.0'], state: st({ pending }) });
  assert.equal(relinkProblem(r), 'the update from 1.0.0 to 1.1.0 is not finished, so it is not known which version the database belongs to');
  assert.match(relinkAdvice(r), /Call the developer/);
  // an unreadable state is reported first
  assert.equal(relinkPick({ usable: ['1.0.0'], state: st({ pending }), stateOk: false }).reason, 'state_unreadable');
});

test('relinkProblem and relinkAdvice: setup can fetch exactly the missing known version', () => {
  const r = relinkPick({ usable: [], state: st({ installed: { version: '1.0.0' } }) });
  assert.match(relinkProblem(r), /the folder of the version that ran last \(1\.0\.0\) is missing or incomplete/);
  assert.equal(relinkAdvice(r), 'Run setup again: it can fetch exactly version 1.0.0.');
  assert.match(relinkAdvice({ reason: 'no_history_many' }), /Call the developer/);
});
