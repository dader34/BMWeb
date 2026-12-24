// The car simulator answers on this machine only, unless --host names another address.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CAR = fileURLToPath(new URL('../fake-car.mjs', import.meta.url));

/** A TCP port nothing listens on. */
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Whether a TCP connection to host:port opens. */
const opens = (host, port) =>
  new Promise((resolve) => {
    const s = connect({ host, port, timeout: 2000 });
    s.on('connect', () => (s.destroy(), resolve(true)));
    s.on('timeout', () => (s.destroy(), resolve(false)));
    s.on('error', () => resolve(false));
  });

/** Starts a simulator on free ports; resolves once it listens. */
async function car(t, extra = []) {
  const [port, control] = [await freePort(), await freePort()];
  const child = spawn(
    process.execPath,
    [CAR, '--port', port, '--control-port', control, ...extra],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => /fake car/.test(d) && resolve());
    child.on('exit', () => reject(new Error('the simulator ended')));
  });
  return port;
}

/** An address of this machine other than 127.0.0.1, if it has one. */
const lan = Object.values(networkInterfaces())
  .flat()
  .find((a) => a.family === 'IPv4' && !a.internal)?.address;

test('by default it answers on 127.0.0.1 only', async (t) => {
  const port = await car(t);
  assert.equal(await opens('127.0.0.1', port), true);
  if (!lan) return t.diagnostic('no other address on this machine to try');
  assert.equal(await opens(lan, port), false, `it answers on ${lan}`);
});

test(
  '--host 0.0.0.0 answers on every address',
  { skip: !lan && 'no other address on this machine' },
  async (t) => {
    const port = await car(t, ['--host', '0.0.0.0']);
    assert.equal(await opens('127.0.0.1', port), true);
    assert.equal(await opens(lan, port), true);
  }
);
