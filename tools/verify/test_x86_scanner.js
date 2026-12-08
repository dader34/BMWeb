// The x86 engine runs the scanner program's own routines with the same sends and results as the recorded cases.
const fs = require('fs');
const C = require('./x86-scanner-cases.js');

if (!fs.existsSync(C.IMAGE)) {
  console.log(`SKIP: no program image at ${C.IMAGE}`);
  process.exit(0);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let failed = 0;
let total = 0;
let steps = 0;
const t0 = Date.now();
for (const kind of C.KINDS) {
  const e = C.engineFor(kind);
  C.cases(kind).forEach((c, i) => {
    total++;
    const p = C.prepare(kind, e, c);
    let got;
    try {
      e.call(p.fn, p.args);
      got = p.result();
    } catch (err) {
      got = String(err.message);
    }
    if (!same(got, p.want)) {
      failed++;
      if (failed <= 12)
        console.log(
          `DIFF ${kind} #${i}\n  want ${JSON.stringify(p.want)}\n  got  ${JSON.stringify(got)}`
        );
    }
  });
  steps += e.cpu.steps;
}
const ms = Date.now() - t0;
console.log(
  `${total} cases, ${failed} differ; ${steps} instructions in ${ms} ms`
);
if (failed) {
  console.log('FAIL');
  process.exit(1);
}
console.log('PASS');
