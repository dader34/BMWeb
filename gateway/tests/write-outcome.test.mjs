// A write counts as passed only when the engine answered it, and as refused only when the gateway refused it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeOutcome } from './write-outcome.mjs';

test('the engine answered: passed, whatever it said', () => {
  assert.equal(writeOutcome({ ok: true, status: 200, body: {} }), 'passed');
  assert.equal(writeOutcome({ ok: false, status: 500, body: 'no' }), 'passed');
});

test('the gateway refused: refused', () => {
  const error =
    'refused POST /vcm/writefa/c1: it executes or writes, and writes are off';
  assert.equal(writeOutcome({ ok: false, error }), 'refused');
});

test('no answer, or a failed relay: neither passed nor refused', () => {
  assert.equal(
    writeOutcome({ ok: false, error: 'no answer in 120 s' }),
    'unanswered'
  );
  assert.equal(
    writeOutcome({ ok: false, error: 'error sending request' }),
    'unanswered'
  );
  assert.equal(
    writeOutcome({
      ok: false,
      error: 'this gateway has no programming engine',
    }),
    'unanswered'
  );
  assert.equal(writeOutcome({ ok: false }), 'unanswered');
  assert.equal(writeOutcome(undefined), 'unanswered');
});
