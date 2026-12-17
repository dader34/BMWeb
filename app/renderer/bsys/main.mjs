/**
 * @file B-Sys: E-Sys run in the page by a Java runtime for browsers.
 *
 * - The program comes as one pack from the mirrors and is kept in the browser.
 * - Its settings and data folder live in the storage Java can write (/files).
 * - The series data is listed whole and fetched file by file (datafolder.mjs).
 * - Its TCP connections go through BMWeb's gateway program (bridge.mjs).
 */
import { bridgeNatives, gatewayLink, restartAsked } from './bridge.mjs';
import { mountSeriesData, workingFolder } from './datafolder.mjs';

const options = new URLSearchParams(location.search);

/** The program's pack in a data folder, the browser storage it is kept in, and the entry naming the pack kept. */
const PROGRAM_PACK = 'program-2.zip';
const PROGRAM_STORE = 'bmweb-bsys-program-v1';
const PROGRAM_MARK = 'program-kept';
/** The storage key the Apps hub leaves the data folders under. */
const DATA_KEY = 'bmweb-bsys-data';
/** The Java runtime's loader, and the Java version E-Sys is built for. */
const RUNTIME = 'https://cjrtnc.leaningtech.com/5.0/loader.js';
const JAVA_VERSION = 11;
/** Where the Java version last run is kept, and the runtime's storage for /files. */
const JAVA_RAN_KEY = 'bmweb-bsys-java';
const JAVA_STORAGE = 'cjFS_/files/';
/** A series' job library, the class file version it is built as (Java 17), and the one this Java takes (11). */
const JOB_LIBRARY = /\/PSDZ_JOBS\.jar$/;
const JOBS_BUILT_AS = 61;
const JOBS_READ_AS = 55;
/** Where Java sees the pack's files, and the file that marks this pack's home folder as in place. */
const PACK_ROOT = '/str/';
const HOME_MARK = `/files/bsys-home-${PROGRAM_PACK}.txt`;
/** The pack's folder that is copied to where Java can write. */
const HOME = 'home/';
const MAIN = 'com.bmw.esys.gui.control.Framework';
/** E-Sys's working folder, the pack's series data files, its list of every such file, and where Java sees them. */
const WORK = '/files/esys/lib/environment';
const SEED = 'psdzdata/';
const DATA_INDEX = 'psdz-index.json';
const DATA_MOUNT = '/files/data/psdzdata/';
/** The folder the program's explorer for software units shows, and a unit's description in the series data: name, version. */
const UNITS_MOUNT = '/files/data/SWE/';
const UNIT = /^(.+)\.xml\.(\d+_\d+_\d+)$/;
/** What a zip of one unpacked file adds to it, besides its name twice. */
const ZIP_AROUND = 98;

/** The part of the loading bar that fetching and unpacking fill; the program's own start fills the rest. */
const FETCH_SHARE = 0.25;
/** How long the program's start is taken to last before one has been timed, in ms. */
const START_MS = 100000;
/** Where the time the last start took is kept. */
const START_MS_KEY = 'bmweb-bsys-start-ms';

/** The XML parser classes, named so Java does not search every jar for them at each parse. */
const XML_PARSERS = [
  'javax.xml.parsers.DocumentBuilderFactory=org.apache.xerces.jaxp.DocumentBuilderFactoryImpl',
  'javax.xml.parsers.SAXParserFactory=org.apache.xerces.jaxp.SAXParserFactoryImpl',
  'org.apache.xerces.xni.parser.XMLParserConfiguration=org.apache.xerces.parsers.XIncludeAwareParserConfiguration',
];

/** How long the program waits on series data before the loading note shows, ms. */
const FETCH_NOTE_MS = 400;
/** How long the note stays once nothing waits, so it does not blink between files, ms. */
const FETCH_NOTE_HIDE_MS = 1200;

/** The loading note, in the look the other programs are shown in. */
const loading = (() => {
  const LOOKS = {
    classic: {
      note: 'width:286px;padding:1px;background:#d4d0c8;border:1px solid;border-color:#d4d0c8 #404040 #404040 #d4d0c8;box-shadow:inset 1px 1px 0 #fff,inset -1px -1px 0 #808080;font:11px Tahoma,sans-serif;color:#000',
      title:
        'margin:2px;padding:2px 3px 3px;background:linear-gradient(to right,#0a246a,#a6caf0);color:#fff;font-weight:bold',
      track:
        'height:16px;background:#fff;border:1px solid;border-color:#808080 #fff #fff #808080;padding:1px',
      bar: 'height:100%;width:0;background:repeating-linear-gradient(to right,#0a246a 0 8px,transparent 8px 10px)',
    },
    modern: {
      note: 'width:286px;background:#f3f3f3;border:1px solid #bcbcbc;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:12px "Segoe UI",system-ui,sans-serif;color:#1a1a1a',
      title: 'padding:7px 10px;color:#1a1a1a',
      track: 'height:6px;background:#d9d9d9;border-radius:3px;overflow:hidden',
      bar: 'height:100%;width:0;background:#0067c0;border-radius:3px',
    },
    dark: {
      note: 'width:286px;background:#202020;border:1px solid #454545;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:12px "Segoe UI",system-ui,sans-serif;color:#f0f0f0',
      title: 'padding:7px 10px;color:#f0f0f0',
      track: 'height:6px;background:#3d3d3d;border-radius:3px;overflow:hidden',
      bar: 'height:100%;width:0;background:#0067c0;border-radius:3px',
    },
  };
  const L = LOOKS[options.get('look')] || LOOKS.modern;
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:radial-gradient(circle at 50% 40%,#1a212b,#090c10 70%)';
  box.innerHTML =
    `<div role="status" style='${L.note}'><div style='${L.title}'>B-Sys</div>` +
    `<div style="padding:20px 14px 18px"><div style='${L.track}'><div data-bar style='${L.bar}'></div></div>` +
    '<div data-note style="margin-top:10px;text-align:center;font-size:12px">0%</div></div></div>';
  document.body.append(box);
  const bar = box.querySelector('[data-bar]');
  const note = box.querySelector('[data-note]');
  // each stage fills the bar up to its share; within a stage it creeps towards the next one
  let shown = 0;
  let floor = 0;
  let ceiling = 5 * FETCH_SHARE;
  /** The program's own start: when it began and how long it is expected to take. */
  let starting = null;
  const timer = setInterval(() => {
    if (starting) {
      // most of the way in the expected time, then ever slower
      const through = (Date.now() - starting.at) / starting.ms;
      shown = floor + (99 - floor) * (1 - Math.exp(-3 * through));
    } else
      shown =
        Math.max(shown, floor) + (ceiling - Math.max(shown, floor)) * 0.02;
    bar.style.width = `${shown.toFixed(1)}%`;
    note.textContent = `${Math.floor(shown)}%`;
  }, 100);
  return {
    /** A stage of fetching and unpacking has begun: the bar is at least at `from` and creeps towards `to`. */
    stage(from, to) {
      floor = Math.max(floor, from * FETCH_SHARE);
      ceiling = Math.max(ceiling, to * FETCH_SHARE);
    },
    /** The program itself starts: the rest of the bar fills over the time the last start took. */
    start() {
      floor = Math.max(shown, floor);
      starting = {
        at: Date.now(),
        ms: Number(localStorage.getItem(START_MS_KEY)) || START_MS,
      };
    },
    /** Part of a stage's work is done: its share of the way from `from` to `to`. */
    part(from, to, done, total) {
      if (total > 0) this.stage(from + ((to - from) * done) / total, to);
    },
    /** The program's window is up. */
    done() {
      if (starting)
        localStorage.setItem(START_MS_KEY, String(Date.now() - starting.at));
      clearInterval(timer);
      box.remove();
    },
    /** Start-up failed: the note says why and stays. */
    fail(why) {
      clearInterval(timer);
      note.textContent = why;
    },
  };
})();

/** The pack's files by name, from the kept copy or fetched now from the first data folder that has it. */
async function programFiles(folders) {
  const store = await caches.open(PROGRAM_STORE);
  const at = (name) => new URL('pack/' + name, location.href).href;
  const mark = await store.match(at(PROGRAM_MARK));
  if (!mark || (await mark.text()) !== PROGRAM_PACK) {
    for (const old of await store.keys()) await store.delete(old);
    let pack = null;
    for (const folder of folders) {
      try {
        const r = await fetch(folder + PROGRAM_PACK);
        if (!r.ok) continue;
        const total = Number(r.headers.get('Content-Length')) || 0;
        const parts = [];
        let loaded = 0;
        for (const reader = r.body.getReader(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          loaded += value.length;
          loading.part(0, 45, loaded, total);
        }
        pack = new Uint8Array(await new Blob(parts).arrayBuffer());
        break;
      } catch {
        // the next folder
      }
    }
    if (!pack) throw new Error('B-Sys could not be downloaded.');
    loading.stage(45, 55);
    await script('../vendor/fflate.min.js', 'B-Sys could not be unpacked.');
    for (const [name, bytes] of Object.entries(
      globalThis.fflate.unzipSync(pack)
    ))
      await store.put(at(name), new Response(bytes));
    await store.put(at(PROGRAM_MARK), new Response(PROGRAM_PACK));
  }
  loading.stage(55, 62);
  const files = new Map();
  const prefix = at('');
  for (const request of await store.keys()) {
    const name = decodeURIComponent(request.url.slice(prefix.length));
    if (name === PROGRAM_MARK) continue;
    files.set(
      name,
      new Uint8Array(await (await store.match(request)).arrayBuffer())
    );
  }
  return files;
}

/**
 * Where Java sees a pack file: the runtime's in-memory folder has no
 * subfolders, so the path is written into one flat name.
 */
const javaPath = (name) => PACK_ROOT + 'bsys~' + name.replaceAll('/', '~');

/** Loads a script into the page. */
function script(src, failure) {
  return new Promise((loaded, failed) => {
    const tag = document.createElement('script');
    tag.src = src;
    tag.onload = loaded;
    tag.onerror = () => failed(new Error(failure));
    document.head.append(tag);
  });
}

/**
 * Puts the pack's home folder where Java can write, once per pack: a new
 * pack brings its own settings.
 */
async function homeInPlace(files) {
  const java = await globalThis.cheerpjRunLibrary('');
  const File = await java.java.io.File;
  const Files = await java.java.nio.file.Files;
  const Paths = await java.java.nio.file.Paths;
  const replace = [
    await (await java.java.nio.file.StandardCopyOption).REPLACE_EXISTING,
  ];
  const mark = await new File(HOME_MARK);
  if (await mark.exists()) return;
  const names = [...files.keys()].filter((n) => n.startsWith(HOME));
  let n = 0;
  for (const name of names) {
    loading.part(70, 92, ++n, names.length);
    const to = '/files/' + name.slice(HOME.length);
    if (name.endsWith('/')) {
      await (await new File(to)).mkdirs();
      continue;
    }
    await (await (await new File(to)).getParentFile()).mkdirs();
    // a file with nothing in it is made, not copied
    if (!files.get(name).length) await (await new File(to)).createNewFile();
    else
      await Files.copy(
        await Paths.get(javaPath(name), []),
        await Paths.get(to, []),
        replace
      );
  }
  await mark.createNewFile();
}

/**
 * Starts Java's storage afresh when another Java version last ran: this
 * version does not start on what that one left. The storage is dropped
 * whole; its entries are never removed one by one.
 */
async function javaStorageFresh() {
  if (localStorage.getItem(JAVA_RAN_KEY) === String(JAVA_VERSION)) return;
  if (localStorage.getItem(JAVA_RAN_KEY) !== null)
    await new Promise((done) => {
      const r = indexedDB.deleteDatabase(JAVA_STORAGE);
      r.onsuccess = r.onerror = r.onblocked = done;
    });
  localStorage.setItem(JAVA_RAN_KEY, String(JAVA_VERSION));
}

/** Job libraries already rewritten, by name. */
const jobLibraries = new Map();

/**
 * A job library as this Java can load it: its class files marked as the
 * older version. Every other file is passed through.
 */
function asJavaReads(name, bytes) {
  if (!JOB_LIBRARY.test(name)) return bytes;
  if (!jobLibraries.has(name)) {
    const files = globalThis.fflate.unzipSync(bytes);
    for (const [entry, data] of Object.entries(files))
      // a class file: magic number, minor version, major version
      if (
        entry.endsWith('.class') &&
        data[7] === JOBS_BUILT_AS &&
        data[6] === 0
      )
        data[7] = JOBS_READ_AS;
    jobLibraries.set(name, globalThis.fflate.zipSync(files, { level: 0 }));
  }
  return jobLibraries.get(name);
}

/**
 * The series data's software units as the program's explorer for them reads
 * them: a folder per kind with "swe" in its name, and per unit a container
 * <unit>_<version>.bsw holding the unit's description.
 * @param {{packs: string[], tree: object}} index
 * @returns {{packs: string[], tree: object}}
 */
function unitsIndex(index) {
  const tree = {};
  for (const [kind, files] of Object.entries(index.tree.swe || {})) {
    const shown = {};
    for (const [name, entry] of Object.entries(files)) {
      const unit = Array.isArray(entry) && UNIT.exec(name);
      if (!unit) continue;
      const inside = `${unit[1]}_${unit[2]}.xml`;
      const [size, ...where] = entry;
      shown[`${unit[1]}_${unit[2]}.bsw`] = [
        size + ZIP_AROUND + 2 * inside.length,
        ...where,
      ];
    }
    if (Object.keys(shown).length) tree[`${kind}_swe`] = shown;
  }
  return { packs: index.packs, tree };
}

/** A unit's container, from its description's bytes. */
function asContainer(name, bytes) {
  const inside = name.slice(name.lastIndexOf('/') + 1).replace(/bsw$/, 'xml');
  return globalThis.fflate.zipSync({ [inside]: bytes }, { level: 0 });
}

/**
 * A note with a bar while the program waits on series data from the mirrors,
 * so a slow fetch does not look like a hang. Shown after a short wait.
 */
function fetchingNote() {
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;inset:0;z-index:40;display:none;place-items:center;pointer-events:none;background:rgba(0,0,0,.18)';
  box.innerHTML =
    '<div role="status" style=\'width:320px;background:#f3f3f3;border:1px solid #bcbcbc;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.45);font:12px "Segoe UI",system-ui,sans-serif;color:#1a1a1a\'>' +
    '<div style="padding:7px 10px">Loading vehicle data</div>' +
    '<div style="padding:14px 14px 16px"><div style="height:6px;background:#d9d9d9;border-radius:3px;overflow:hidden">' +
    '<div data-bar style="height:100%;width:0;background:#0067c0;border-radius:3px;transition:width .2s"></div></div>' +
    '<div data-count style="margin-top:10px;text-align:center"></div>' +
    '<div data-name style="margin-top:4px;text-align:center;color:#606060;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div></div></div>';
  document.body.append(box);
  const bar = box.querySelector('[data-bar]');
  const count = box.querySelector('[data-count]');
  const name = box.querySelector('[data-name]');
  let showing = 0;
  let hiding = 0;
  return ({ waiting, done, total, name: file }) => {
    if (total) {
      bar.style.width = `${Math.round((100 * done) / total)}%`;
      count.textContent = `${done} of ${total} files`;
    }
    if (!waiting) {
      // stays up across the short gaps between one file and the next
      clearTimeout(showing);
      showing = 0;
      if (!hiding)
        hiding = setTimeout(() => {
          hiding = 0;
          box.style.display = 'none';
        }, FETCH_NOTE_HIDE_MS);
      return;
    }
    clearTimeout(hiding);
    hiding = 0;
    name.textContent = file.slice(file.lastIndexOf('/') + 1);
    if (box.style.display === 'none' && !showing)
      showing = setTimeout(() => {
        showing = 0;
        box.style.display = 'grid';
      }, FETCH_NOTE_MS);
  };
}

/**
 * BMWeb's Apps screen, where closing the program leads: in the app page
 * where the site has one beside its front page.
 * @returns {Promise<string>}
 */
async function appsScreen() {
  const app = await fetch('../app.html', { method: 'HEAD' })
    .then((r) => r.ok)
    .catch(() => false);
  return new URL(`../${app ? 'app' : 'index'}.html#apps`, location.href).href;
}

async function start() {
  gatewayLink();
  const folders = (options.get('data') || localStorage.getItem(DATA_KEY) || '')
    .split(',')
    .filter(Boolean);
  const files = await programFiles(folders);
  loading.stage(62, 70);
  await javaStorageFresh();
  await script(RUNTIME, 'The Java runtime could not be loaded.');
  await globalThis.cheerpjInit({
    version: JAVA_VERSION,
    status: 'none',
    // copy and paste go to and from the computer's clipboard
    clipboardMode: 'system',
    natives: {
      ...bridgeNatives,
      Java_bmweb_esys_Start_shown: () => loading.done(),
    },
    javaProperties: [
      'user.language=en',
      'user.country=US',
      `user.dir=${WORK}`,
      'sun.java2d.uiScale.enabled=true',
      'maxHttpThroughput=10000000',
      ...XML_PARSERS,
      // ?log=full: the program logs as its own settings say
      ...(options.get('log') === 'full' ? ['bmweb.log=full'] : []),
    ],
  });
  workingFolder(WORK);
  const seed = new Map();
  for (const [name, bytes] of files) {
    if (name.startsWith(SEED)) seed.set(name.slice(SEED.length), bytes);
    else if (!name.endsWith('/') && bytes.length && name !== DATA_INDEX)
      globalThis.cheerpOSAddStringFile(javaPath(name), bytes);
  }
  await homeInPlace(files);
  await script('../vendor/fzstd.js', 'The series data could not be set up.');
  await script(
    '../vendor/fflate.min.js',
    'The series data could not be set up.'
  );
  const index = JSON.parse(new TextDecoder().decode(files.get(DATA_INDEX)));
  const fetching = fetchingNote();
  mountSeriesData(DATA_MOUNT, index, seed, fetching, asJavaReads);
  mountSeriesData(
    UNITS_MOUNT,
    unitsIndex(index),
    new Map(),
    fetching,
    asContainer
  );
  loading.start();
  const classpath = new TextDecoder()
    .decode(files.get('classpath.txt'))
    .split('\n')
    .filter(Boolean)
    .map(javaPath)
    .join(':');
  globalThis.cheerpjCreateDisplay(-1, -1, document.getElementById('display'));
  await globalThis.cheerpjRunMain('bmweb.esys.Start', classpath, MAIN);
  // the program was closed, or restarts itself
  if (restartAsked) location.reload();
  else location.assign(await appsScreen());
}

start().catch((e) => {
  console.error(e);
  // a Java exception has no text of its own here
  loading.fail(
    typeof e?.message === 'string' ? e.message : 'B-Sys could not start.'
  );
});
