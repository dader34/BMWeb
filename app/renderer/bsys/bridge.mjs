/**
 * @file TCP connections for the Java program, carried by BMWeb's gateway
 * program: one WebSocket per connection, a connect call, then the bytes as
 * binary frames.
 */

import { gatewayDownloadLink } from '../core/gateway-download.mjs';

/** The gateway program's port unless set otherwise, and where another choice is kept. */
const GATEWAY_PORT = 6802;
const GATEWAY_PORT_KEY = 'bmweb-workshop-gateway-port';
/** How long after the gateway link is lost or refused the next try is made, ms. */
const GATEWAY_RETRY_MS = 10000;
/** The longest a search for cars lasts: the program waits on it, and a car on the local network answers at once. */
const SEARCH_MS = 400;
/** Where the choice not to see the gateway note again is kept. */
const NOTE_OFF_KEY = 'bmweb-bsys-gateway-note-off';
/** What a read answers when nothing came in time, and when the connection has ended. */
const TIMED_OUT = -2;
const ENDED = -1;

const links = new Map();
let next = 1;

/** The gateway program's address on this computer. */
function gateway() {
  const set = Number(localStorage.getItem(GATEWAY_PORT_KEY));
  const port =
    Number.isInteger(set) && set > 0 && set < 65536 ? set : GATEWAY_PORT;
  return `ws://127.0.0.1:${port}`;
}

/**
 * Opens a connection through the gateway.
 * @param {string} host
 * @param {number} port
 * @param {number} timeoutMs - 0 waits without limit
 * @returns {Promise<number>} the connection's number, or -1
 */
async function open(host, port, timeoutMs) {
  const ws = new WebSocket(gateway());
  ws.binaryType = 'arraybuffer';
  const link = { ws, chunks: [], ended: false, wake: null, answer: null };
  const woken = () => {
    const wake = link.wake;
    link.wake = null;
    if (wake) wake();
  };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') {
      link.chunks.push(new Uint8Array(e.data));
      woken();
      return;
    }
    const m = JSON.parse(e.data);
    if (m.id === 1 && link.answer) link.answer(m);
    if (m.event === 'closed') {
      link.ended = true;
      woken();
    }
  };
  ws.onclose = () => {
    link.ended = true;
    if (link.answer) link.answer({ ok: false, error: 'the gateway closed' });
    woken();
  };
  const opened = await new Promise((res) => {
    ws.onopen = () => res(true);
    ws.onerror = () => res(false);
  });
  if (!opened) return -1;
  const answer = await new Promise((res) => {
    link.answer = res;
    ws.send(JSON.stringify({ id: 1, op: 'connect', host, port }));
    if (timeoutMs > 0)
      setTimeout(() => res({ ok: false, error: 'timed out' }), timeoutMs);
  });
  link.answer = null;
  if (!answer.ok) {
    console.warn(
      `no connection to ${host}:${port}: ${answer.error || 'refused'}`
    );
    ws.close();
    return -1;
  }
  links.set(next, link);
  return next++;
}

/**
 * Reads the bytes that have arrived into a Java byte array, waiting for the first.
 * @returns {Promise<number>} how many, ENDED or TIMED_OUT
 */
async function read(id, buf, off, len, timeoutMs) {
  const link = links.get(id);
  if (!link) return ENDED;
  if (!link.chunks.length && !link.ended) {
    await new Promise((res) => {
      link.wake = res;
      if (timeoutMs > 0) setTimeout(res, timeoutMs);
    });
    link.wake = null;
  }
  if (!link.chunks.length) return link.ended ? ENDED : TIMED_OUT;
  let n = 0;
  while (n < len && link.chunks.length) {
    const chunk = link.chunks[0];
    const take = Math.min(len - n, chunk.length);
    // Java bytes are signed
    for (let i = 0; i < take; i++)
      buf[off + n + i] = chunk[i] > 127 ? chunk[i] - 256 : chunk[i];
    n += take;
    if (take === chunk.length) link.chunks.shift();
    else link.chunks[0] = chunk.subarray(take);
  }
  return n;
}

function write(id, buf, off, len) {
  const link = links.get(id);
  if (!link || link.ended) return;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = buf[off + i] & 0xff;
  link.ws.send(out);
}

const waiting = (id) =>
  (links.get(id)?.chunks || []).reduce((n, c) => n + c.length, 0);

function shut(id) {
  const link = links.get(id);
  links.delete(id);
  if (!link) return;
  link.ended = true;
  link.ws.close();
}

/**
 * Asks the gateway to search for cars.
 * @param {number} ms - how long to search
 * @returns {Promise<string>} one car a line: address, diagnostic address, VIN, tab-separated
 */
async function search(ms) {
  ms = Math.min(ms, SEARCH_MS);
  const ws = new WebSocket(gateway());
  const answer = await new Promise((res) => {
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, op: 'discover', ms }));
    ws.onmessage = (e) => {
      const said = typeof e.data === 'string' ? JSON.parse(e.data) : {};
      // the gateway greets first; the answer carries the request's id
      if (said.id === 1) res(said);
    };
    ws.onerror = ws.onclose = () => res({ cars: [] });
    setTimeout(() => res({ cars: [] }), ms + 5000);
  });
  ws.close();
  return (answer.cars || [])
    .map((car) =>
      [car.address, car.diagAddress || '', car.vin || ''].join('\t')
    )
    .join('\n');
}

/**
 * Keeps a link to the gateway open while the page is, so the gateway shows
 * BMWeb as connected. A gateway that is not running is tried again quietly.
 */
export function gatewayLink() {
  let ws = null;
  const open = () => {
    try {
      ws = new WebSocket(gateway());
    } catch {
      setTimeout(open, GATEWAY_RETRY_MS);
      return;
    }
    ws.onclose = () => setTimeout(open, GATEWAY_RETRY_MS);
    ws.onerror = () => {};
  };
  open();
}

/**
 * Says the gateway program must be running before a car is connected.
 * @returns {Promise<boolean>} whether to go on
 */
function gatewayPrompt() {
  if (localStorage.getItem(NOTE_OFF_KEY) === '1') return Promise.resolve(true);
  return new Promise((answered) => {
    const shade = document.createElement('div');
    shade.style.cssText =
      'position:fixed;inset:0;z-index:60;display:grid;place-items:center;background:rgba(0,0,0,.35)';
    shade.innerHTML =
      '<div role="dialog" aria-modal="true" style="width:360px;background:#f3f3f3;border:1px solid #bcbcbc;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:13px system-ui,sans-serif;color:#1a1a1a">' +
      '<div style="padding:16px 16px 6px">BMWeb gateway must be running, continue?</div>' +
      '<div style="padding:0 16px 6px"><a data-download>Download the BMWeb gateway</a></div>' +
      '<label style="display:flex;gap:6px;align-items:center;padding:6px 16px 12px"><input type="checkbox" data-off>Do not show this again</label>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;padding:0 12px 12px">' +
      '<button data-go style="min-width:84px;padding:5px 10px">Continue</button>' +
      '<button data-stop style="min-width:84px;padding:5px 10px">Cancel</button></div></div>';
    const done = (go) => {
      if (go && shade.querySelector('[data-off]').checked)
        localStorage.setItem(NOTE_OFF_KEY, '1');
      shade.remove();
      answered(go);
    };
    gatewayDownloadLink(shade.querySelector('[data-download]'));
    shade.querySelector('[data-go]').onclick = () => done(true);
    shade.querySelector('[data-stop]').onclick = () => done(false);
    document.body.append(shade);
    shade.querySelector('[data-go]').focus();
  });
}

/** The file last chosen on the computer. */
let picked = new Uint8Array(0);

/**
 * Lets the user choose a file on the computer.
 * @returns {Promise<?string>} its name, or null when none was chosen
 */
function pickFile() {
  return new Promise((chosen) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.oncancel = () => chosen(null);
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return chosen(null);
      try {
        picked = new Uint8Array(await file.arrayBuffer());
      } catch {
        // a file that cannot be read counts as none chosen
        return chosen(null);
      }
      chosen(file.name);
    };
    input.click();
  });
}

/** Copies the file last chosen into a Java byte array. */
function pickedRead(data) {
  // Java bytes are signed
  for (let i = 0; i < picked.length; i++)
    data[i] = picked[i] > 127 ? picked[i] - 256 : picked[i];
  picked = new Uint8Array(0);
}

/** Hands a Java byte array to the browser to download. */
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([Uint8Array.from(data, (b) => b & 0xff)])
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** Whether the program asked to be started again once it has closed. */
export let restartAsked = false;

/** The Java natives of bmweb.esys.BridgeSocketImpl, bmweb.esys.Cars and bmweb.esys.Page. */
export const bridgeNatives = {
  Java_bmweb_esys_BridgeSocketImpl_open: (lib, host, port, ms) =>
    open(host, port, ms),
  Java_bmweb_esys_BridgeSocketImpl_read: (lib, id, buf, off, len, ms) =>
    read(id, buf, off, len, ms),
  Java_bmweb_esys_BridgeSocketImpl_write: (lib, id, buf, off, len) =>
    write(id, buf, off, len),
  Java_bmweb_esys_BridgeSocketImpl_waiting: (lib, id) => waiting(id),
  Java_bmweb_esys_BridgeSocketImpl_shut: (lib, id) => shut(id),
  Java_bmweb_esys_Cars_search: (lib, ms) => search(ms),
  Java_bmweb_esys_Page_gatewayPrompt: () => gatewayPrompt(),
  Java_bmweb_esys_Page_pickFile: () => pickFile(),
  Java_bmweb_esys_Page_pickedSize: () => picked.length,
  Java_bmweb_esys_Page_pickedRead: (lib, data) => pickedRead(data),
  Java_bmweb_esys_Page_download: (lib, name, data) => download(name, data),
  Java_bmweb_esys_Page_openTab: (lib, url) => {
    window.open(url, '_blank', 'noopener');
  },
  Java_bmweb_esys_Page_restartOnExit: () => {
    restartAsked = true;
  },
};
