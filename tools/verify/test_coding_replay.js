#!/usr/bin/env node
// Checks a replayed coding job starts each pass from the same shared data, and a failed write names only what the user can do.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cw = require(
  path.join(__dirname, '..', '..', 'app/renderer/core/coding/write.js')
);

let n = 0;
const ok = (m) => {
  n++;
  console.log(`  ok    ${m}`);
};

// A job that counts in shared data, then sends two telegrams.
class CountingVm {
  constructor(code, opts) {
    this.opts = opts;
    this.comm = null;
  }
  run() {
    const shared = this.opts.shared;
    shared.set('N', (shared.get('N') || 0) + 1);
    const first = this.opts.send([1], null);
    const second = this.opts.send([2], null);
    return [{ JOB_STATUS: 'OKAY', N: String(shared.get('N')), first, second }];
  }
}

(async () => {
  const session = { shared: new Map([['N', 10]]), inited: true, comm: null };
  const sent = [];
  const sets = await cw._runJobOverBus(
    {
      Best2Vm: CountingVm,
      code: {},
      session,
      exchange: async (out) => {
        sent.push(out[0]);
        return [out[0] + 100];
      },
    },
    'x',
    'JOB',
    ''
  );
  assert.deepStrictEqual(sent, [1, 2]);
  assert.strictEqual(sets[0].N, '11');
  ok('every replay of a coding job sees the shared data the job started with');
  assert.strictEqual(session.shared.get('N'), 11);
  ok('the finishing pass leaves its shared data in the session');

  // A pass that stops for an answer leaves the session as it was.
  const held = { shared: new Map([['N', 0]]), inited: true, comm: null };
  await assert.rejects(
    cw._runJobOverBus(
      {
        Best2Vm: CountingVm,
        code: {},
        session: held,
        exchange: async () => {
          throw new Error('no answer');
        },
      },
      'x',
      'JOB',
      ''
    ),
    /no answer/
  );
  assert.strictEqual(held.shared.get('N'), 0);
  ok('a job that never finishes changes no shared data');

  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'app/renderer/core/coding/write.js'),
    'utf8'
  );
  assert(!/write the saved backup\s+'?\s*\+?\s*'?back/.test(src));
  assert(/nothing here writes\s*'\s*\+\s*'a saved coding back/.test(src));
  ok('a half-finished write does not tell the user to restore a backup');

  console.log(`\nOK: ${n} checks`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
