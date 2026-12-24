#!/usr/bin/env node
/**
 * @file Drives a running gateway as a BMWeb tab would, against the car
 * simulator (gateway/fake-car.mjs) on the same machine. Exits 1 when a check fails.
 *
 * - Point it only at a gateway whose car is the simulator: it sends a write call.
 *
 *   GATEWAY=ws://127.0.0.1:6802 CAR=127.0.0.1 WRITES=passed node gateway/tests/release-smoke.mjs
 *
 * CAR is the address the engine connects to (the simulator answers on
 * another address than 127.0.0.1 only when started with --host); WRITES is
 * what the gateway must do with a write on that connection: "passed" or "refused".
 */
import { writeOutcome } from './write-outcome.mjs';

const GATEWAY = process.env.GATEWAY || 'ws://127.0.0.1:6802';
const CAR = process.env.CAR || '127.0.0.1';
const WRITES = process.env.WRITES || 'passed';
if (WRITES !== 'passed' && WRITES !== 'refused') {
  console.error(`WRITES=${WRITES}: expected "passed" or "refused"`);
  process.exit(2);
}
/** The simulator's planning data, as the engine names it. */
const PROJECT = process.env.PROJECT || 'F020_26_07_530_V_004_000_000';
const SERIES = process.env.SERIES || 'F020';
const MODEL = process.env.MODEL || 'F032';
const TESTER = 0xf4,
  GATEWAY_UNIT = 0x10,
  DATA = 0x0001;
const MINUTE = 60_000;

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failed++;
};

const ws = new WebSocket(GATEWAY);
ws.binaryType = 'arraybuffer';
const waiting = new Map();
const events = [];
let fromCar = Buffer.alloc(0);
let onCar = null;
ws.addEventListener('message', (e) => {
  if (typeof e.data !== 'string') {
    fromCar = Buffer.concat([fromCar, Buffer.from(e.data)]);
    if (onCar) onCar();
    return;
  }
  const m = JSON.parse(e.data);
  if (m.event) events.push(m);
  const got = waiting.get(m.id);
  if (got) {
    waiting.delete(m.id);
    got(m);
  }
});

let nextId = 0;
/** One call to the gateway and its answer. */
const call = (req, ms = 10_000) =>
  new Promise((resolve) => {
    const id = ++nextId;
    const late = setTimeout(() => {
      waiting.delete(id);
      resolve({ ok: false, error: `no answer in ${ms / 1000} s` });
    }, ms);
    waiting.set(id, (m) => {
      clearTimeout(late);
      resolve(m);
    });
    ws.send(JSON.stringify({ id, ...req }));
  });
const psdz = (method, path, body, ms) =>
  call({ op: 'psdz', method, path, ...(body ? { body } : {}) }, ms);
const until = (ready, ms) =>
  new Promise((resolve) => {
    const started = Date.now();
    const look = setInterval(() => {
      if (ready() || Date.now() - started > ms) {
        clearInterval(look);
        resolve(ready());
      }
    }, 50);
  });

/** The car's data frames received so far, as [from, to, bytes]. */
function carFrames() {
  const frames = [];
  let at = 0;
  while (fromCar.length >= at + 6) {
    const end = at + 6 + fromCar.readUInt32BE(at);
    if (fromCar.length < end) break;
    if (fromCar.readUInt16BE(at + 4) === DATA)
      frames.push([
        fromCar[at + 6],
        fromCar[at + 7],
        fromCar.subarray(at + 8, end),
      ]);
    at = end;
  }
  return frames;
}

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', () =>
    reject(new Error(`no gateway at ${GATEWAY}`))
  );
});
check(
  'the gateway greets the tab',
  await until(() => events.some((e) => e.event === 'hello'), 5000)
);

const found = await call({ op: 'discover', ms: 3000 });
check(
  'the search finds the car',
  found.ok && found.cars.some((c) => c.vin),
  JSON.stringify((found.cars || []).map((c) => [c.address, c.vin])) +
    (found.error || '')
);

const opened = await call({ op: 'connect', host: '127.0.0.1' });
check('the diagnostic connection opens', opened.ok === true, opened.error);
const body = Buffer.from([TESTER, GATEWAY_UNIT, 0x22, 0xf1, 0x90]);
const head = Buffer.alloc(6);
head.writeUInt32BE(body.length, 0);
head.writeUInt16BE(DATA, 4);
ws.send(Buffer.concat([head, body]));
const vinRead = () =>
  carFrames().find(
    ([, , b]) => b[0] === 0x62 && b[1] === 0xf1 && b[2] === 0x90
  );
await until(vinRead, 5000);
const vin = vinRead();
check(
  'a read reaches the car and its answer comes back',
  !!vin,
  vin ? vin[2].subarray(3).toString('latin1') : 'no answer'
);
await call({ op: 'disconnect' });

const version = await psdz(
  'GET',
  '/configuration/getpsdzversion',
  null,
  10 * MINUTE
);
check(
  'the programming engine starts and answers',
  version.ok === true && version.status === 200,
  version.error || JSON.stringify(version.body).slice(0, 80)
);

const car = await psdz(
  'POST',
  '/connection/connectoverethernet',
  {
    project: PROJECT,
    vehicleInfo: SERIES,
    url: `tcp://${CAR}:6801`,
    baureihe: MODEL,
    bauIstufe: null,
    additionalTransmissionTimeout: 0,
    isTlsAllowed: false,
    shouldSetLinkPropertiesToDCan: false,
  },
  40 * MINUTE
);
const id = car.body && (car.body.data || car.body).id;
check(
  `the engine connects to the car at ${CAR}`,
  car.ok === true && !!id,
  car.error || `status ${car.status}`
);

if (id) {
  const levels = await psdz(
    'GET',
    `/vcm/requestistufen/${id}`,
    null,
    2 * MINUTE
  );
  check(
    'a read through the engine is answered',
    levels.ok === true,
    levels.error || `status ${levels.status}`
  );
  // an empty vehicle order: the gateway's answer is what is checked, the engine rejects it
  const write = await psdz('POST', `/vcm/writefa/${id}`, {}, 2 * MINUTE);
  const outcome = writeOutcome(write);
  check(
    WRITES === 'refused'
      ? 'a write is refused'
      : 'a write to this car is passed to the engine, which answers it',
    outcome === WRITES,
    `${outcome}: ${write.error || `status ${write.status}`}`
  );
  await psdz('POST', `/connection/close/${id}`, null, MINUTE);
}

ws.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
