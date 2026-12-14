/**
 * @file Runs the original BMW Scanner 1.4.0.9 program in the Scanner
 * screen: its own code on the x86 engine, its windows on a canvas, its
 * cable through WebUSB, or a K+DCAN cable standing in for it.
 *
 * - The program pack carries the program and its registry values; the
 *   values are never logged.
 * - Once the screen has been opened, later visits start the program in the
 *   background after the app has loaded.
 * - Without the pack, BMWeb's own scanner is shown.
 * - While the program holds the cable, BMWeb's own PA Soft link is closed.
 */

/* exported scannerProgramPacks, SCANNER_PROGRAM_BAR, scannerProgramLoader, scannerProgram, showScannerProgram, scannerProgramLook, ScannerProgramCable, ScannerProgramKline, scannerProgramPickFolder, scannerProgramZip */

/** The program pack's path under the data root. */
const SCANNER_PROGRAM_REL = 'scanner/program-1.4.0.9.bin.gz';
/** Set once the screen has been opened, so later visits start it early. */
const SCANNER_PROGRAM_USED = 'bmweb.scanner.program.used';
/** Where the settings the user changes in the program are kept in the browser. */
const SCANNER_PROGRAM_SETTINGS = 'bmweb.scanner.program.settings';
/** The program's settings file on its disk, and where the browser keeps a copy. */
const SCANNER_PROGRAM_INI = {
  path: 'C:\\BMWScan140\\bmwscan.ini',
  store: 'bmweb.scanner.program.ini',
};
/** The program's registry key. */
const SCANNER_PROGRAM_KEY =
  'HKEY_CURRENT_USER\\Software\\PASoft\\BMWScannerV14x';
/** Window class of the program's main window. */
const SCANNER_PROGRAM_MAIN = 'TForm1';
/** Instructions between yields to the page: while starting unseen, and while on screen. */
const SCANNER_PROGRAM_SLICE = { background: 300000, shown: 2000000 };
/** Wait after page load before starting in the background. */
const SCANNER_PROGRAM_START_MS = 2500;
/**
 * The program's texts as BMWeb shows them.
 * @param {string} s
 * @returns {string}
 */
const scannerProgramText = (s) =>
  s
    .replace(/BMW Scanner/g, 'BMWeb Scanner')
    .replace(
      /\s*-\s*P\.A\.Soft, \d{4}(\s*-\s*http:\/\/www\.bmw-scanner\.com\/?)?/g,
      ''
    )
    .replace(/P\.A\.Soft/g, 'BMWeb');

/** Words the cable answers itself with its "done" frame: handshake, bus timing, start-up setting. */
const SCANNER_PROGRAM_CABLE_WORDS = [0xa77a, 0x83f0, 0xb318];

/** How long the program is left to finish laying out before it is shown, ms. */
const SCANNER_PROGRAM_SETTLE_MS = 250;

/** Size of the maker's logo the unit windows show while they work. */
const SCANNER_PROGRAM_LOGO = { w: 238, h: 62 };

/** The program's own registry values, apart from the licence: {path, name, type, hex}[]. */
function scannerProgramSettings(reg) {
  const root = SCANNER_PROGRAM_KEY.toUpperCase();
  const out = [];
  for (const [path, key] of reg.keys) {
    if (path !== root && !path.startsWith(`${root}\\`)) continue;
    for (const v of key.values.values()) {
      if (path === root && v.name.toUpperCase() === 'STATUS') continue;
      out.push({
        path: key.name,
        name: v.name,
        type: v.type,
        hex: Array.from(v.data, (b) => b.toString(16).padStart(2, '0')).join(
          ''
        ),
      });
    }
  }
  return out;
}

/**
 * Fetch program packs, reporting how much of them is here.
 * @param {string[]} rels - paths under the data root
 * @param {(fraction: number|null) => void} onFraction - 0..1, or null while a size is unknown
 * @returns {Promise<(Uint8Array|null)[]>}
 */
function scannerProgramPacks(rels, onFraction) {
  const got = rels.map(() => ({ loaded: 0, total: 0 }));
  return Promise.all(
    rels.map((rel, i) =>
      hfFetchPack(rel, (loaded, total) => {
        got[i] = { loaded, total };
        const sum = (k) => got.reduce((n, g) => n + g[k], 0);
        onFraction(
          got.every((g) => g.total > 0) ? sum('loaded') / sum('total') : null
        );
      })
    )
  );
}

/** The bar and percentage of a program's loading note. */
const SCANNER_PROGRAM_BAR =
  '<div class="scn-program-bar"><div class="scn-program-bar-fill"></div></div>' +
  '<div class="scn-program-bar-pct">0%</div>';
/** The bar's share for the download; starting creeps through the rest. */
const SCANNER_PROGRAM_BAR_DOWNLOAD = 50;
/** How far the bar may creep while starting, and the share of the way left it takes per tick. */
const SCANNER_PROGRAM_BAR_CREEP = { to: 97, rate: 0.02, tickMs: 100 };

/**
 * Drives the loading bar shown inside an element.
 * @param {HTMLElement} box
 * @returns {{arrived: (fraction: number|null) => void, starting: () => void, done: () => void}}
 */
function scannerProgramLoader(box) {
  const C = SCANNER_PROGRAM_BAR_CREEP;
  let shown = 0;
  let floor = 0;
  let ceiling = SCANNER_PROGRAM_BAR_DOWNLOAD;
  const timer = setInterval(() => {
    if (!box.isConnected) return clearInterval(timer);
    const fill = box.querySelector('.scn-program-bar-fill');
    const pct = box.querySelector('.scn-program-bar-pct');
    if (!fill || !pct) return;
    const from = Math.max(shown, floor);
    shown = from + (ceiling - from) * C.rate;
    fill.style.width = `${shown.toFixed(1)}%`;
    pct.textContent = `${Math.floor(shown)}%`;
  }, C.tickMs);
  return {
    arrived(fraction) {
      if (fraction !== null && ceiling === SCANNER_PROGRAM_BAR_DOWNLOAD)
        floor = Math.max(floor, SCANNER_PROGRAM_BAR_DOWNLOAD * fraction);
    },
    starting() {
      floor = Math.max(floor, SCANNER_PROGRAM_BAR_DOWNLOAD);
      ceiling = C.to;
    },
    done() {
      clearInterval(timer);
    },
  };
}

/**
 * A program's Open dialog: the browser's file picker; the chosen file is put
 * on the program's disk and its path given back.
 * @param {Win32Host} host
 * @param {{filters: {spec: string}[], dir: string}} req
 * @param {string} folder - where the file goes when the dialog names none
 * @returns {Promise<{path: string}|null>}
 */
function scannerProgramPickFile(host, req, folder) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    const exts = req.filters
      .flatMap((f) => f.spec.split(';'))
      .map((x) => x.trim().replace(/^\*/, ''))
      .filter((x) => /^\.\w+$/.test(x));
    if (exts.length) input.accept = exts.join(',');
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(v);
    };
    input.addEventListener('cancel', () => finish(null));
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return finish(null);
      const path = `${req.dir || folder}\\${file.name.replace(/[\\/:*?"<>|]/g, '_')}`;
      host.files.writeFile(path, new Uint8Array(await file.arrayBuffer()));
      finish({ path });
    });
    input.style.display = 'none';
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * The browser's folder picker: the folder's files are written under `folder`
 * in the program's file system.
 * @param {Win32Host} host
 * @param {string} folder
 * @returns {Promise<{path: string}|null>} the picked folder's path there
 */
function scannerProgramPickFolder(host, folder) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(v);
    };
    input.addEventListener('cancel', () => finish(null));
    input.addEventListener('change', async () => {
      const list = [...(input.files || [])];
      if (!list.length) return finish(null);
      const clean = (n) => n.replace(/[\\:*?"<>|]/g, '_');
      for (const file of list) {
        const parts = clean(file.webkitRelativePath || file.name).split('/');
        let dir = folder;
        if (!host.files.get(dir)) host.files.mkdir(dir);
        for (const part of parts.slice(0, -1)) {
          dir += `\\${part}`;
          if (!host.files.get(dir)) host.files.mkdir(dir);
        }
        host.files.writeFile(
          `${dir}\\${parts[parts.length - 1]}`,
          new Uint8Array(await file.arrayBuffer())
        );
      }
      const top = clean(list[0].webkitRelativePath || '').split('/')[0];
      finish({ path: top ? `${folder}\\${top}` : folder });
    });
    input.style.display = 'none';
    document.body.appendChild(input);
    input.click();
  });
}

/** @private CRC-32 of bytes, as zip files carry it. */
function scannerProgramCrc(data) {
  let c = ~0;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/**
 * A zip file of the given files, stored without compression.
 * @param {Array<[string, Uint8Array]>} entries - [path with forward slashes, bytes]
 * @returns {Uint8Array}
 */
function scannerProgramZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let at = 0;
  for (const [path, data] of entries) {
    const name = enc.encode(path);
    const crc = scannerProgramCrc(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x800, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x800, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, at, true);
    cen.set(name, 46);
    parts.push(local, data);
    central.push(cen);
    at += local.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, at, true);
  const out = new Uint8Array(at + size + 22);
  let o = 0;
  for (const p of [...parts, ...central, end]) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Put back the settings the user changed last time, over the bundled ones. */
function scannerProgramLoadSettings(reg) {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(SCANNER_PROGRAM_SETTINGS) || '[]');
  } catch {
    return;
  }
  const root = SCANNER_PROGRAM_KEY.toUpperCase();
  for (const v of Array.isArray(saved) ? saved : []) {
    const path = String(v.path || '');
    const up = path.toUpperCase();
    if (up !== root && !up.startsWith(`${root}\\`)) continue;
    if (up === root && String(v.name).toUpperCase() === 'STATUS') continue;
    reg.set(
      path,
      String(v.name || ''),
      v.type | 0,
      Uint8Array.from(String(v.hex).match(/../g) || [], (h) => parseInt(h, 16))
    );
  }
}

const scannerProgramKeepTimers = new Map();
/**
 * Store a value in the browser shortly after the program last changed it;
 * its writes come in bursts.
 * @param {string} store - localStorage key
 * @param {() => string} value
 */
function scannerProgramKeep(store, value) {
  clearTimeout(scannerProgramKeepTimers.get(store));
  scannerProgramKeepTimers.set(
    store,
    setTimeout(() => {
      try {
        localStorage.setItem(store, value());
      } catch {
        // storage full or off: the settings last until the page closes
      }
    }, 300)
  );
}

/**
 * Put the kept session files back on the program's disk, and keep the ones
 * it writes from now on. The oldest sessions go when the room runs out.
 * @param {Win32Files} files
 * @returns {(full: string) => void} called with each file the program wrote
 */
function scannerProgramKeepFiles(files) {
  const K = SCANNER_PROGRAM_KEPT;
  const folderOf = (path) => path.slice(0, path.lastIndexOf('\\'));
  /** path -> the file's bytes as characters, oldest first */
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(K.store) || '{}') || {};
  } catch {
    saved = {};
  }
  for (const [path, text] of Object.entries(saved)) {
    files.mkdir(folderOf(path));
    files.writeFile(
      path,
      Uint8Array.from(String(text), (c) => c.charCodeAt(0) & 0xff)
    );
  }
  return (full) => {
    if (!SCANNER_PROGRAM_SESSION_FILE.test(full)) return;
    const data = files.readFile(full);
    delete saved[full];
    if (data && data.length <= K.file) {
      let text = '';
      for (let i = 0; i < data.length; i += 8192)
        text += String.fromCharCode(...data.subarray(i, i + 8192));
      saved[full] = text;
    }
    const size = () =>
      Object.values(saved).reduce((n, text) => n + text.length, 0);
    while (size() > K.all) {
      const oldest = folderOf(Object.keys(saved)[0]);
      if (oldest === folderOf(full)) break;
      for (const path of Object.keys(saved))
        if (folderOf(path) === oldest) delete saved[path];
    }
    scannerProgramKeep(K.store, () => JSON.stringify(saved));
  };
}

/** Keep the program's registry values once it changes them. */
function scannerProgramSaveSettings(reg) {
  scannerProgramKeep(SCANNER_PROGRAM_SETTINGS, () =>
    JSON.stringify(scannerProgramSettings(reg))
  );
}

/** The look the program is drawn in: classic with the app's classic layout, else modern. */
function scannerProgramLook() {
  return typeof inpaScreensNow === 'function' && inpaScreensNow() === 'on'
    ? 'classic'
    : 'modern';
}

/**
 * Hand a file to the browser to download.
 * @param {string} name
 * @param {Uint8Array} data
 */
function scannerProgramDownload(name, data) {
  const url = URL.createObjectURL(
    new Blob([data], { type: 'application/octet-stream' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * The program's pictures as BMWeb shows them: the maker's logo is left out,
 * so the panel behind it shows.
 * @param {object} s - a surface about to be drawn
 * @returns {false|null} false to leave it out, null to draw it
 */
function scannerProgramPicture(s) {
  return s.w === SCANNER_PROGRAM_LOGO.w &&
    s.h === SCANNER_PROGRAM_LOGO.h &&
    !s.mono
    ? false
    : null;
}

/** The BMWeb logo as the program's icon: a diamond like the original's. */
const SCANNER_PROGRAM_ICON = {
  fill: '#11161c',
  edge: '#9aa6b2',
  // the logo's B and bolt, in a 516 x 490 box
  b: 'M88 0 H400 C470 0 520 40 516 100 C512 160 480 196 432 214 C488 236 512 290 500 352 C486 440 420 490 320 490 H0 Z',
  bColor: '#ff9e2c',
  bolt: 'M318 26 L128 262 L230 262 L176 452 L384 210 L282 210 Z',
  boltColor: '#eef2f5',
};

/**
 * One size of the icon.
 * @param {number} n - width and height in pixels
 * @returns {{w: number, h: number, color: RgbSurface, mask: MonoSurface}|null}
 */
function scannerProgramIconAt(n) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const I = SCANNER_PROGRAM_ICON;
  const g = new OffscreenCanvas(n, n).getContext('2d', {
    willReadFrequently: true,
  });
  const c = n / 2;
  const r = c - 0.5;
  g.beginPath();
  g.moveTo(c, c - r);
  g.lineTo(c + r, c);
  g.lineTo(c, c + r);
  g.lineTo(c - r, c);
  g.closePath();
  g.fillStyle = I.fill;
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = I.edge;
  g.stroke();
  const k = (n * 0.58) / 516;
  g.translate(c - (516 * k) / 2, c - (490 * k) / 2);
  g.scale(k, k);
  g.fillStyle = I.bColor;
  g.fill(new Path2D(I.b));
  g.fillStyle = I.boltColor;
  g.fill(new Path2D(I.bolt));
  const px = g.getImageData(0, 0, n, n).data;
  const color = new RgbSurface(n, n);
  const mask = new MonoSurface(n, n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = 4 * (y * n + x);
      // icons have no partial transparency: half covered counts as covered
      if (px[i + 3] < 128) {
        mask.put(x, y, 0xffffff);
        color.put(x, y, 0);
        continue;
      }
      color.put(x, y, px[i] | (px[i + 1] << 8) | (px[i + 2] << 16));
    }
  return { w: n, h: n, color, mask };
}

/**
 * The program's own icon replaced by BMWeb's, with a 16-pixel size of its own.
 * @param {{w: number, h: number}} own - the icon as the program has it
 */
function scannerProgramIcon(own) {
  const big = scannerProgramIconAt(own.w);
  if (!big) return null;
  return { ...big, hot: null, small: scannerProgramIconAt(16) };
}

/**
 * The button panel's pictures on the dark look. `panel`: the colour the
 * program gives the panel. `inkMax`: their black has every channel at most
 * this. `lineRun`, `paleRun`: black, or pale grey, this long in a row is
 * a frame line, shown as `frame`. `paleMin`, `paleSpread`: a pale grey has every channel at least
 * `paleMin`, within `paleSpread` of each other. `rim`: how deep the pale rim
 * round a picture goes.
 */
const SCANNER_PROGRAM_PICTURES = {
  panel: 0xf0f0f0,
  inkMax: 0x1b,
  lineRun: 24,
  paleRun: 60,
  frame: 0x5a5a5a,
  paleMin: 0xb4,
  paleSpread: 0x20,
  rim: 2,
};
/** The button panel is narrower than this; the panels of the unit rows are not. */
const SCANNER_PROGRAM_PANEL_MAX_W = 140;

/**
 * Colours the program sets itself, as the dark look shows them (COLORREF):
 * the white of its panels, the grey of its unit rows, the black of its
 * frame lines.
 */
const SCANNER_PROGRAM_DARK = new Map([
  [0xffffff, 0x1e1e1e],
  [0xf0f0f0, 0x262626],
  [0x000000, 0x4a4a4a],
]);

/**
 * Session files kept in the browser: the store, the largest file kept and
 * the room for all of them, in bytes.
 */
const SCANNER_PROGRAM_KEPT = {
  store: 'bmweb-scanner-program-files-v1',
  file: 200000,
  all: 1500000,
};
/** A file in one of the program's session folders. */
const SCANNER_PROGRAM_SESSION_FILE = /^C:\\BMWSCAN140\\[^\\]+\\[^\\]+$/i;
/** Dumps the program saves in its session folder without asking where. */
const SCANNER_PROGRAM_OWN_SAVE = /^C:\\BMWSCAN140\\[^\\]+\\[^\\]+\.BIN$/i;
/** Quiet time after the program's last write to a file it is saving, before the download. */
const SCANNER_PROGRAM_SAVE_SETTLE_MS = 400;

/** Name the program asks the cable driver for. */
const SCANNER_PROGRAM_CABLE_NAME = 'BMW Scanner V14x';

/** One open cable for the program: raw bytes over the FT232R. */
class ScannerProgramPort {
  /** @param {USBDevice} dev */
  constructor(dev) {
    this.dev = dev;
    this.rx = [];
    this.waiter = null;
    this.reading = false;
  }

  /** Claim the cable and start collecting what it sends. */
  async start() {
    const dev = this.dev;
    if (dev.opened) {
      try {
        await dev.close();
      } catch {
        // closed already
      }
    }
    await dev.open();
    if (dev.configuration === null) await dev.selectConfiguration(1);
    await dev.claimInterface(0);
    await dev.selectAlternateInterface(0, 0);
    await this.ctrl(FTDI_REQ.reset, FTDI_RESET.sio);
    await this.ctrl(FTDI_REQ.latency, 2);
    await this.ctrl(FTDI_REQ.flowCtrl, 0);
    this.reading = true;
    this.done = (async () => {
      while (this.reading) {
        let r;
        try {
          r = await dev.transferIn(PASOFT_EP_IN, PASOFT_PACKET * 8);
        } catch {
          break;
        }
        if (!r || !r.data) continue;
        const bytes = ftdiStripStatus(
          new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength)
        );
        for (const b of bytes) this.rx.push(b);
        if (bytes.length && this.waiter) this.waiter();
      }
      this.reading = false;
    })();
  }

  /** @private */
  ctrl(request, value, index = 0) {
    return this.dev.controlTransferOut(
      { requestType: 'vendor', recipient: 'device', request, value, index },
      new Uint8Array(0)
    );
  }

  write(bytes) {
    return this.dev.transferOut(PASOFT_EP_OUT, bytes);
  }

  /**
   * Up to `n` bytes: at once if they are here, else after waiting at most `ms`.
   * @param {number} n
   * @param {number} ms
   * @returns {Uint8Array|Promise<Uint8Array>}
   */
  read(n, ms) {
    const take = () => Uint8Array.from(this.rx.splice(0, n));
    if (this.rx.length >= n || !(ms > 0)) return take();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(take());
      };
      const timer = setTimeout(end, ms);
      this.waiter = () => {
        if (this.rx.length >= n) end();
      };
    });
  }

  available() {
    return this.rx.length;
  }

  setBaud(baud) {
    const v = ftdiBaudValue(baud);
    return this.ctrl(FTDI_REQ.baud, v.value, v.index);
  }

  setLine({ bits, stop, parity }) {
    const code = { none: 0, odd: 1, even: 2, mark: 3, space: 4 }[parity] || 0;
    return this.ctrl(
      FTDI_REQ.data,
      bits | (code << 8) | ((stop === 2 ? 2 : 0) << 11)
    );
  }

  setDtr(on) {
    return this.ctrl(FTDI_REQ.modemCtrl, on ? 0x0101 : 0x0100);
  }

  setRts(on) {
    return this.ctrl(FTDI_REQ.modemCtrl, on ? 0x0202 : 0x0200);
  }

  async purge(rx, tx) {
    if (rx) {
      await this.ctrl(FTDI_REQ.reset, FTDI_RESET.purgeRx);
      this.rx.length = 0;
    }
    if (tx) await this.ctrl(FTDI_REQ.reset, FTDI_RESET.purgeTx);
  }

  async close() {
    this.reading = false;
    try {
      await this.dev.releaseInterface(0);
    } catch {
      // gone already
    }
    try {
      await this.dev.close();
    } catch {
      // gone already
    }
  }
}

/**
 * A stand-in for the PA Soft cable on a K+DCAN cable: it takes the
 * program's command words and sends the bus telegram each one stands for.
 *
 * - A word with no known telegram is not sent; the program sees no answer.
 * - The connect handshake is answered here, from the program's own settings.
 */
class ScannerProgramKline {
  /**
   * @param {Uint8Array|null} licence - the program's licence value
   * @param {ScannerLink} link - telegrams over the K+DCAN cable
   */
  constructor(licence, link) {
    this.licence = licence;
    this.link = link;
    this.rx = [];
    this.waiter = null;
    this.frame = [];
    this.key = 0;
    this.dtr = false;
    this.busy = Promise.resolve();
    /** Set when the unit asked did not answer: the program's next wait for it ends at once. */
    this.silent = false;
  }

  /** @private The 27 bytes the cable sends after a DTR pulse. */
  hello() {
    const plain = new Uint8Array(PASOFT_HELLO_LEN);
    for (let i = 0; i < 8; i++) plain[1 + i] = 0x30 + i;
    if (this.licence)
      for (let i = 0; i < 16; i++) plain[10 + i] = this.licence[i] ^ 0x99;
    const raw = new Uint8Array(PASOFT_HELLO_LEN);
    raw[0] = 0x5a;
    let x = raw[0];
    for (let i = 1; i < PASOFT_HELLO_LEN - 1; i++)
      x ^= raw[i] = plain[i] ^ raw[0];
    raw[PASOFT_HELLO_LEN - 1] = x;
    return raw;
  }

  /** @private */
  push(bytes) {
    for (const b of bytes) this.rx.push(b & 0xff);
    if (this.waiter) this.waiter();
  }

  /** @private Bytes with their XOR checksum on the end, unless it is there already. */
  static summed(bytes) {
    let x = 0;
    for (const b of bytes) x ^= b;
    return x ? [...bytes, x] : [...bytes];
  }

  /**
   * @private A unit's answer as the cable passes it on: always with an XOR
   * checksum. A KWP2000 answer comes off the bus with an added-up one, which
   * is replaced.
   */
  static answer(bytes, kwp) {
    let body = [...bytes];
    if (kwp && body.length > 1) {
      let sum = 0;
      for (let i = 0; i < body.length - 1; i++) sum = (sum + body[i]) & 0xff;
      if (sum === body[body.length - 1]) body = body.slice(0, -1);
    }
    return ScannerProgramKline.summed(body);
  }

  write(bytes) {
    for (const b of bytes) {
      this.frame.push((b ^ this.key) & 0xff);
      this.key = (this.key - PASOFT_KEY_STEP) & 0xff;
      // [length][word hi][word lo][address][payload...][sum]
      if (this.frame.length === this.frame[0] + 2) {
        const f = this.frame;
        this.frame = [];
        this.silent = false;
        this.busy = this.busy.then(() => this.command(f)).catch(() => {});
      }
    }
  }

  /** @private Carry out one command frame. */
  async command(f) {
    const word = (f[1] << 8) | f[2];
    const addr = f[3];
    const payload = f.slice(4, -1);
    // after a restart the cable takes nothing but the handshake, and says so
    if (word === PASOFT_CMD.hello) this.ready = true;
    else if (!this.ready)
      return this.push([0x7a, 0x07, 0x7a, 0x07, 0x7a, 0x07, 0x7d]);
    if (SCANNER_PROGRAM_CABLE_WORDS.includes(word))
      return this.push([0x77, 0x07, 0x77, 0x07, 0x77, 0x07, 0x70]);
    const t = scannerWordTelegram(word, payload);
    if (!t) {
      // this cable cannot send it: the program need not wait out its own timeout
      this.silent = true;
      if (this.waiter) this.waiter();
      return;
    }
    const kwp = t.kind === 'kwp';
    const echo = ScannerProgramKline.summed(
      kwp
        ? [0xb8, addr, 0xf1, t.pl.length, ...t.pl]
        : [addr, t.pl.length + 3, ...t.pl]
    );
    let reply = null;
    try {
      reply = await (kwp
        ? this.link.kwp(addr, t.pl)
        : this.link.ds2(addr, t.pl));
    } catch {
      // no answer
    }
    // only an answer from the unit asked counts; the request is echoed only with one,
    // so a silent unit reads as absent
    const from = kwp ? reply && reply[2] : reply && reply[0];
    if (
      !reply ||
      !reply.length ||
      from !== addr ||
      (kwp && reply[1] === addr)
    ) {
      // nothing will come: the program need not wait out its own timeout
      this.silent = true;
      if (this.waiter) this.waiter();
      return;
    }
    this.push(echo);
    this.push(ScannerProgramKline.answer(reply, kwp));
  }

  read(n, ms) {
    const take = () => {
      this.silent = false;
      return Uint8Array.from(this.rx.splice(0, n));
    };
    if (this.rx.length >= n || !(ms > 0) || this.silent) return take();
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(take());
      };
      const timer = setTimeout(end, ms);
      this.waiter = () => {
        if (this.rx.length >= n || this.silent) end();
      };
    });
  }

  available() {
    return this.rx.length;
  }

  setDtr(on) {
    // the falling edge restarts the cable
    if (this.dtr && !on) {
      this.ready = false;
      this.frame = [];
      this.rx.length = 0;
      const hello = this.hello();
      this.key = hello[0];
      this.push(hello);
    }
    this.dtr = on;
  }

  purge(rx) {
    if (rx) this.rx.length = 0;
  }

  setBaud() {}
  setLine() {}
  setRts() {}
  close() {}
}

/** The PA Soft cables this browser may use, as the program's cable driver sees them. */
class ScannerProgramCable {
  /** @param {Uint8Array|null} licence - the program's licence value, for the K+DCAN stand-in */
  constructor(licence) {
    this.licence = licence;
    /** @type {USBDevice[]} */
    this.list = [];
    const usb = typeof navigator !== 'undefined' ? navigator.usb : null;
    if (!usb) return;
    usb.addEventListener('connect', () => this.refresh());
    usb.addEventListener('disconnect', () => this.refresh());
    if (typeof window !== 'undefined')
      window.addEventListener('bmweb-cable', () => this.refresh());
    this.refresh();
  }

  /** Re-read the cables the user has allowed. */
  async refresh() {
    try {
      const devs = await navigator.usb.getDevices();
      this.list = devs.filter(
        (d) =>
          d.vendorId === PASOFT_USB.vendorId &&
          d.productId === PASOFT_USB.productId
      );
    } catch {
      this.list = [];
    }
  }

  /** Whether a K+DCAN cable stands in: one is connected and no PA Soft cable is. */
  kline() {
    return (
      !this.list.length &&
      typeof webBus !== 'undefined' &&
      !!webBus &&
      !!webBus.connected
    );
  }

  devices() {
    if (this.kline())
      return [
        {
          serial: 'KDCAN',
          description: SCANNER_PROGRAM_CABLE_NAME,
          location: 1,
        },
      ];
    return this.list.map((d, i) => ({
      serial: d.serialNumber || `PA${i}`,
      description: SCANNER_PROGRAM_CABLE_NAME,
      location: i + 1,
    }));
  }

  /**
   * Open a cable for the program, closing BMWeb's own link to it first.
   * @param {number} index
   * @returns {Promise<ScannerProgramPort|null>}
   */
  async open(index) {
    if (this.kline())
      return index === 0
        ? new ScannerProgramKline(
            this.licence,
            scannerProcLink(webBusRawExchange, withBusLock)
          )
        : null;
    const dev = this.list[index];
    if (!dev) return null;
    if (typeof pasoftCable !== 'undefined' && pasoftCable.connected)
      await pasoftCable.disconnect(false);
    const port = new ScannerProgramPort(dev);
    await port.start();
    return port;
  }
}

/** The running program: one per page. */
class ScannerProgram {
  constructor() {
    /** 'off', 'loading', 'starting', 'running' or 'failed' */
    this.state = 'off';
    /** why it failed, for the screen */
    this.error = '';
    this.host = null;
    this.display = null;
    this.canvas = null;
    this.run = { slice: SCANNER_PROGRAM_SLICE.background };
    this.started = null;
    /** called when `state` changes */
    this.onState = null;
    /** called when Esc is pressed in the program */
    this.onEscape = null;
  }

  /** Whether the screen has been opened here before. */
  used() {
    try {
      return localStorage.getItem(SCANNER_PROGRAM_USED) === '1';
    } catch {
      return false;
    }
  }

  /** @private */
  set(state, error = '') {
    this.state = state;
    this.error = error;
    if (state !== 'loading') this.loaded = null;
    if (this.onState) this.onState();
  }

  /** @private How much of the download is here: 0..1, or null when unknown. */
  load(fraction) {
    this.loaded = fraction;
    if (this.onLoad) this.onLoad(fraction);
  }

  /** Start the program once; later calls return the same promise. */
  start() {
    if (!this.started)
      this.started = this.boot().catch((e) =>
        this.set('failed', String((e && e.message) || e))
      );
    return this.started;
  }

  /** @private */
  async boot() {
    this.set('loading');
    const [gz] = await scannerProgramPacks([SCANNER_PROGRAM_REL], (f) =>
      this.load(f)
    );
    if (!gz) throw new Error('the program pack is not available');
    const pack = fflate.gunzipSync(gz);
    const headLen = new DataView(pack.buffer, pack.byteOffset, 4).getUint32(
      0,
      true
    );
    const head = JSON.parse(
      new TextDecoder().decode(pack.subarray(4, 4 + headLen))
    );
    const image = pack.subarray(4 + headLen);
    this.set('starting');
    // drawn at twice the size at least, so text stays smooth on a 1x screen
    RgbSurface.scale = Math.min(
      3,
      Math.max(2, Math.ceil(window.devicePixelRatio || 1))
    );
    const engine = new ScannerEngine(image, { wholeProgram: true });
    const host = new Win32Host(engine);
    const createCanvas = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    };
    const tail = Uint8Array.from(head.exe.tail.match(/../g), (h) =>
      parseInt(h, 16)
    );
    // the protector creates this mutex before the program starts
    win32Install(host, {
      image: engine.image,
      fonts: { createCanvas },
      namedObjects: [['aisiyou', 'mutex']],
      exeFile: { size: head.exe.size, tail },
      look: programLook(),
    });
    // the colours the program sets itself, as the dark look shows them
    host.lookColor = (c, use) => {
      if (host.look !== 'dark') return c;
      // black is its text and its frame lines: text stays readable
      if (c === 0 && use === 'text') return WIN_SYSCOLORS[18];
      return SCANNER_PROGRAM_DARK.get(c) ?? c;
    };
    host.bind(head.imports);
    win32Boot(host);
    for (const [name, v] of Object.entries(head.settings || {}))
      host.registry.set(
        SCANNER_PROGRAM_KEY,
        name,
        v.type,
        Uint8Array.from(v.hex.match(/../g) || [], (h) => parseInt(h, 16))
      );
    scannerProgramLoadSettings(host.registry);
    host.registry.onChange = () => scannerProgramSaveSettings(host.registry);
    const licence = head.settings && head.settings.Status;
    host.ftdi = new ScannerProgramCable(
      licence
        ? Uint8Array.from(licence.hex.match(/../g), (h) => parseInt(h, 16))
        : null
    );
    host.onShellExecute = (req) => this.open(req);
    host.onFileDialog = (req) =>
      req.save ? this.saveAs(req) : this.pickFile(req);
    const ini = localStorage.getItem(SCANNER_PROGRAM_INI.store);
    if (ini)
      host.files.writeFile(
        SCANNER_PROGRAM_INI.path,
        new TextEncoder().encode(ini)
      );
    const keep = scannerProgramKeepFiles(host.files);
    host.files.onChange = (full) => {
      this.written(full);
      keep(full);
      if (full.toUpperCase() === SCANNER_PROGRAM_INI.path.toUpperCase())
        scannerProgramKeep(SCANNER_PROGRAM_INI.store, () =>
          new TextDecoder().decode(
            host.files.readFile(full) || new Uint8Array(0)
          )
        );
    };
    host.textFilter = scannerProgramText;
    host.blitFilter = scannerProgramPicture;
    host.iconFilter = scannerProgramIcon;
    this.host = host;
    win32Run(host, head.entry, this.run).then(
      () => this.set('off'),
      (e) => this.set('failed', String((e && e.message) || e))
    );
    const main = await this.mainWindow();
    if (main) {
      this.kit = scannerProgramExtend(host);
      // closing the main window would end the program; leaving the screen is the way out
      main.noClose = true;
      // the maximise button shows the program full screen, scaled to fit
      main.onZoom = (on) => this.fullScreen(on);
      main.ncDirty = true;
      host.wm.wake();
      // shown once the window has taken the additions and stopped moving
      await this.settled();
    }
    if (this.state === 'starting') this.set('running');
  }

  /**
   * A promise for the program having drawn what is queued and gone quiet.
   * @returns {Promise<void>}
   * @private
   */
  settled() {
    const wm = this.host.wm;
    return new Promise((resolve) => {
      const was = wm.onIdle;
      const done = () => {
        if (wm.onIdle === idle) wm.onIdle = was;
        setTimeout(resolve, SCANNER_PROGRAM_SETTLE_MS);
      };
      const idle = () => {
        if (was) was();
        done();
      };
      wm.onIdle = idle;
      // a program that never idles is shown all the same
      setTimeout(done, 1000);
    });
  }

  /**
   * The program's Save dialog: it writes to its own disk under the name it
   * suggests, and the file is then handed to the browser to download.
   * @param {{file: string, dir: string, defExt: string}} req
   * @returns {{path: string}}
   * @private
   */
  saveAs(req) {
    const name =
      (req.file || 'file').replace(/^.*[\\/]/, '') +
      (req.defExt && !/\.[^.]+$/.test(req.file || '') ? `.${req.defExt}` : '');
    const path = `${req.dir || 'C:\\BMWScan140'}\\${name}`;
    this.saving = {
      full: this.host.files.full(path).toUpperCase(),
      name,
      timer: 0,
    };
    return { path };
  }

  /** @private A file the program wrote; a file it is saving goes to the browser once it settles. */
  written(full) {
    const s = this.saving;
    if (!s || full.toUpperCase() !== s.full) return this.ownSave(full);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (this.saving !== s) return;
      this.saving = null;
      const data = this.host.files.readFile(full);
      if (data) scannerProgramDownload(s.name, data);
    }, SCANNER_PROGRAM_SAVE_SETTLE_MS);
  }

  /** @private A dump the program saved in its session folder goes to the browser too, once it settles. */
  ownSave(full) {
    if (!SCANNER_PROGRAM_OWN_SAVE.test(full)) return;
    const key = full.toUpperCase();
    this.ownSaves ||= new Map();
    clearTimeout(this.ownSaves.get(key));
    this.ownSaves.set(
      key,
      setTimeout(() => {
        this.ownSaves.delete(key);
        const data = this.host.files.readFile(full);
        if (data && data.length)
          scannerProgramDownload(full.slice(full.lastIndexOf('\\') + 1), data);
      }, SCANNER_PROGRAM_SAVE_SETTLE_MS)
    );
  }

  /** @private The program's Open dialog: the browser's file picker. */
  pickFile(req) {
    return scannerProgramPickFile(this.host, req, 'C:\\BMWScan140');
  }

  /**
   * Open what the program asks Windows to open: a web address in a new
   * tab, a text file from its disk in a reader.
   * @param {{file: string}} req
   * @returns {number} 0, or the Windows error number
   * @private
   */
  open(req) {
    if (/^(https?:|mailto:)/i.test(req.file)) {
      window.open(req.file, '_blank', 'noopener');
      return 0;
    }
    const data = this.host.files.readFile(req.file);
    if (!data) return 2;
    const name = req.file.slice(req.file.lastIndexOf('\\') + 1);
    const text = scannerProgramText(
      new TextDecoder('windows-1252').decode(data)
    );
    // saved as shown, in the program's own code page
    const bytes = Uint8Array.from(
      [...text].map((c) => charToCp1252(c.charCodeAt(0)) & 0xff)
    );
    return {
      title: name,
      text,
      onSave: () => scannerProgramDownload(name, bytes),
    };
  }

  /**
   * Show the program full screen, scaled to fit, or back on the page.
   * @param {boolean} on
   */
  fullScreen(on) {
    const wrap = this.canvas && this.canvas.closest('.scn-program');
    if (!wrap || !wrap.requestFullscreen) return;
    if (on && document.fullscreenElement !== wrap)
      wrap.requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen();
  }

  /** @private Follow the browser's full screen: the window's button and the scale. */
  fitFullScreen() {
    const wrap = this.canvas && this.canvas.closest('.scn-program');
    const box = this.canvas && this.canvas.parentElement;
    const host = this.host;
    if (!wrap || !box || !host) return;
    const full = document.fullscreenElement === wrap;
    wrap.classList.toggle('scn-program-full', full);
    box.style.transform = '';
    if (full) {
      const k = Math.min(
        (window.innerWidth * 0.94) / box.offsetWidth,
        (window.innerHeight * 0.94) / box.offsetHeight
      );
      box.style.transform = `scale(${k})`;
    }
    const main = host.wm.desktop.children.find(
      (x) => x.cls.name === SCANNER_PROGRAM_MAIN
    );
    if (main && !!main.zoomed !== full) {
      main.zoomed = full;
      host.user.ncPaint(main, host.wm.active === main);
    }
  }

  /**
   * On the dark look, tidy the pictures on the button panel before a
   * change there shows: their black (captions, outlines) turns light, the frame round
   * a button stays a quiet line, and the pale rim left from the white they
   * were drawn for is taken off.
   * @private
   * @param {{l, t, r, b}|null} dirty - what changed on the screen; null for all of it
   */
  darkPictures(dirty) {
    const host = this.host;
    if (host.look !== 'dark') return;
    const wm = host.wm;
    const main = this.kit && this.kit.window;
    const w =
      main &&
      main.children.find(
        (c) =>
          c.cls.name === 'TPanel' &&
          wm.visible(c) &&
          c.w <= SCANNER_PROGRAM_PANEL_MAX_W &&
          c.h > c.w
      );
    if (!w) return;
    const rc = wm.clientRect(w);
    if (dirty && !rcAnd(dirty, rc)) return;
    const s = host.screen;
    const P = SCANNER_PROGRAM_PICTURES;
    const ink = WIN_SYSCOLORS[18];
    const back = host.lookColor(P.panel);
    const dark = (p) =>
      (p & 0xff) <= P.inkMax &&
      ((p >> 8) & 0xff) <= P.inkMax &&
      p >> 16 <= P.inkMax;
    const pale = (p) => {
      const r = p & 0xff;
      const g = (p >> 8) & 0xff;
      const b = p >> 16;
      const lo = Math.min(r, g, b);
      // the light the captions were given is not rim
      return (
        p !== ink && lo >= P.paleMin && Math.max(r, g, b) - lo <= P.paleSpread
      );
    };
    for (const v of wm.visRegion(w, { client: true })) {
      const x0 = Math.max(v.l, 0);
      const x1 = Math.min(v.r, s.w);
      const y0 = Math.max(v.t, 0);
      const y1 = Math.min(v.b, s.h);
      const at = (x, y) => y * s.w + x;
      // long straight runs are the frame round a button, the rest is picture
      const W = x1 - x0;
      const runs = (is, least) => {
        const line = new Uint8Array(W * (y1 - y0));
        for (let y = y0; y < y1; y++)
          for (let x = x0, run = 0; x <= x1; x++) {
            if (x < x1 && is(s.px[at(x, y)])) run++;
            else {
              if (run >= least)
                line.fill(
                  1,
                  (y - y0) * W + x - run - x0,
                  (y - y0) * W + x - x0
                );
              run = 0;
            }
          }
        for (let x = x0; x < x1; x++)
          for (let y = y0, run = 0; y <= y1; y++) {
            if (y < y1 && is(s.px[at(x, y)])) run++;
            else {
              if (run >= least)
                for (let k = y - run; k < y; k++)
                  line[(k - y0) * W + x - x0] = 1;
              run = 0;
            }
          }
        return line;
      };
      const darkLine = runs(dark, P.lineRun);
      const paleLine = runs(pale, P.paleRun);
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = at(x, y);
          const k = (y - y0) * W + x - x0;
          if (dark(s.px[i])) s.px[i] = darkLine[k] ? P.frame : ink;
          else if (paleLine[k]) s.px[i] = P.frame;
        }
      // pale pixels beside the panel's own colour are rim, a pixel or two deep
      for (let pass = 0; pass < P.rim; pass++) {
        const off = [];
        for (let y = y0 + 1; y < y1 - 1; y++)
          for (let x = x0 + 1; x < x1 - 1; x++) {
            const i = at(x, y);
            if (
              pale(s.px[i]) &&
              (s.px[i - 1] === back ||
                s.px[i + 1] === back ||
                s.px[i - s.w] === back ||
                s.px[i + s.w] === back)
            )
              off.push(i);
          }
        for (const i of off) s.px[i] = back;
      }
      const keep = s.keepFine;
      s.keepFine = true;
      s.touch(v.l, v.t, v.r, v.b);
      s.keepFine = keep;
    }
  }

  /**
   * Make the page tall enough to show program windows that reach below the
   * main window, such as a unit's window.
   * @private
   */
  reach() {
    const box = this.canvas.parentElement;
    const wrap = box && box.closest('.scn-program');
    if (!wrap) return;
    const wm = this.host.wm;
    let bottom = 0;
    for (const w of wm.desktop.children)
      if (wm.visible(w)) bottom = Math.max(bottom, wm.windowRect(w).b);
    const below = Math.max(0, bottom - this.display.oy - box.offsetHeight);
    // room on both sides keeps the main window centred
    const h = below ? `${box.offsetHeight + 2 * below}px` : '';
    if (wrap.style.getPropertyValue('--scn-program-reach') !== h)
      wrap.style.setProperty('--scn-program-reach', h);
  }

  /**
   * Redraw the running program in another look.
   * @param {string} look - 'modern', 'dark' or 'classic'
   */
  setLook(look) {
    if (!this.host) return;
    win32SwitchLook(this.host, look);
    if (this.display) {
      this.display.full = true;
      this.display.schedule();
    }
  }

  /** @private The program's main window once it is on screen. */
  mainWindow() {
    return new Promise((resolve) => {
      const look = () => {
        if (this.state === 'failed' || this.state === 'off')
          return resolve(null);
        const wm = this.host.wm;
        const w =
          wm &&
          wm.desktop.children.find(
            (x) => x.cls.name === SCANNER_PROGRAM_MAIN && wm.visible(x)
          );
        if (w) resolve(w);
        else setTimeout(look, 100);
      };
      look();
    });
  }

  /**
   * Put the program's windows in an element. The canvas is made once and
   * moved to wherever it is shown.
   * @param {HTMLElement} el
   */
  attach(el) {
    if (!this.canvas) {
      const wm = this.host.wm;
      const main = wm.desktop.children.find(
        (x) => x.cls.name === SCANNER_PROGRAM_MAIN
      );
      const at = main ? wm.windowRect(main) : { l: 0, t: 0 };
      this.canvas = document.createElement('canvas');
      document.addEventListener('fullscreenchange', () => this.fitFullScreen());
      window.addEventListener('resize', () => {
        if (document.fullscreenElement) this.fitFullScreen();
      });
      this.canvas.className = 'scn-program-screen';
      this.display = new Win32Display(this.host, this.canvas, {
        x: at.l,
        y: at.t,
        clearDesktop: true,
      });
      // the button panel's pictures, tidied for the dark look before they show
      this.display.beforeDraw = (dirty) => {
        this.darkPictures(dirty);
        this.reach();
      };
      // Esc leaves full screen, else the screen; no key typed into the program is one of the app's shortcuts
      this.display.onKey = (e) => {
        // F1 opens About, which is taken out of the Help menu
        if (e.key === 'F1') return true;
        if (e.key !== 'Escape') return false;
        if (document.fullscreenElement) {
          if (e.type === 'keydown') document.exitFullscreen();
          return true;
        }
        if (e.type === 'keydown' && this.onEscape) this.onEscape();
        return true;
      };
      for (const type of ['keydown', 'keyup'])
        this.canvas.addEventListener(type, (e) => e.stopPropagation());
    }
    // the element takes the main window's size, so centring it centres the window
    const main = this.host.wm.desktop.children.find(
      (x) => x.cls.name === SCANNER_PROGRAM_MAIN
    );
    if (main) {
      el.style.width = `${main.w}px`;
      el.style.height = `${main.h}px`;
    }
    el.appendChild(this.canvas);
    this.display.full = true;
    this.display.schedule();
    this.canvas.focus();
  }

  /** Run faster while on screen, gentler when not. */
  shown(on) {
    this.run.slice = on
      ? SCANNER_PROGRAM_SLICE.shown
      : SCANNER_PROGRAM_SLICE.background;
  }
}

const scannerProgram = new ScannerProgram();

/**
 * Show the Scanner screen with the original program in it.
 * @returns {void}
 */
function showScannerProgram() {
  lastScreen = showScannerProgram;
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'BMWeb Scanner' },
  ]);
  scannerProgram.setLook(programLook());
  document.body.classList.add('apps-section', 'scn-page', 'scn-program-page');
  programLookSwitch(showScannerProgram);
  sbLeft.textContent = 'scanner';
  view.innerHTML = '';
  const leave = () => {
    scannerProgram.onState = null;
    scannerProgram.shown(false);
    showApps();
  };
  setActions([
    { key: 'Escape', keyLabel: 'Esc', label: 'Back', kind: 'back', fn: leave },
    {
      key: 'b',
      label: "BMWeb's scanner",
      fn: () => {
        scannerProgram.onState = null;
        scannerProgram.shown(false);
        showScanner({ classic: true });
      },
    },
  ]);
  const wrap = document.createElement('div');
  wrap.className = 'scn-program';
  const box = document.createElement('div');
  box.className = `scn-program-window${programLookClass(programLook())}`;
  wrap.appendChild(box);
  view.appendChild(wrap);

  // a message window drawn like the program's own dialogs
  const note = (text, bar = '') => {
    box.style.width = '';
    box.style.height = '';
    box.innerHTML = `
      <div class="scn-program-note${programLookClass(programLook())}" role="status">
        <div class="scn-program-note-title">BMWeb Scanner</div>
        <div class="scn-program-note-body${bar ? ' scn-program-note-load' : ''}">${esc(text)}${bar}</div>
      </div>`;
  };
  const loader = scannerProgramLoader(box);
  const classic = () => {
    scannerProgram.onState = null;
    scannerProgram.shown(false);
    showScanner({ classic: true });
  };
  const paint = () => {
    if (!box.isConnected) return;
    const p = scannerProgram;
    if (p.state === 'starting') loader.starting();
    else if (p.state !== 'loading') loader.done();
    if (p.state === 'running') {
      box.innerHTML = '';
      p.shown(true);
      p.attach(box);
    } else if (p.state === 'failed') {
      // a program that was running and stopped says why; one that never started gives way to BMWeb's scanner
      if (p.canvas)
        note(
          `BMWeb Scanner stopped: ${p.error}. Reload the page to start it again.`
        );
      else classic();
    } else if (p.state === 'off' && p.started)
      note('BMWeb Scanner has closed. Reload the page to start it again.');
    else if (!box.querySelector('.scn-program-bar'))
      note('', SCANNER_PROGRAM_BAR);
  };
  scannerProgram.onLoad = (f) => loader.arrived(f);
  try {
    localStorage.setItem(SCANNER_PROGRAM_USED, '1');
  } catch {
    // storage blocked
  }
  scannerProgram.onState = paint;
  scannerProgram.onEscape = leave;
  scannerProgram.shown(true);
  scannerProgram.start();
  paint();
}

// Start unseen once the app has settled, for users who have opened the screen before.
if (typeof window !== 'undefined' && typeof document !== 'undefined')
  window.addEventListener('load', () => {
    setTimeout(() => {
      if (scannerProgram.used()) scannerProgram.start();
    }, SCANNER_PROGRAM_START_MS);
  });

if (typeof module !== 'undefined' && module.exports)
  module.exports = {
    SCANNER_PROGRAM_REL,
    ScannerProgramKline,
    ScannerProgramCable,
    scannerProgramKeepFiles,
  };
