// Zips the loaded app in the browser into a folder that opens with no
// server, for one car or all cars.

// Keep in step with index.html: every <script src> and <link> must be here
// or in offlineSingleFile's OMIT set.
/** App files every export carries. @type {string[]} */
const OFFLINE_SHELL = [
  'index.html',
  'logo.svg',

  'css/styles.css',
  'css/etk.css',
  'css/ista.css',
  'css/wkfp.css',
  'css/t32.css',
  'css/wiring.css',
  'css/inpa.css',
  'css/wds.css',
  'css/garage.css',
  'css/flash.css',
  'css/scanner.css',
  'css/lookup.css',
  'css/tuning.css',
  'css/workspace.css',
  'css/themes.css',
  'css/ista-real.css',

  'vendor/fflate.min.js',
  'vendor/fzstd.js',

  'core/packs.js',

  'core/offline-fs.js',
  'core/webshim/timers.js',
  'core/webshim/pasoft-usb-port.js',
  'core/webshim/trace.js',
  'core/webshim/framing.js',
  'core/webshim/exchange.js',
  'core/webshim/transport-base.js',
  'core/webshim/gateway-port.js',
  'core/webshim/adapter-port.js',
  'core/webshim/web-serial-bus.js',
  'core/webshim/bus.js',
  'core/webshim/ds2-wire.js',
  'core/webshim/data-fetch.js',
  'core/webshim/job-runner.js',
  'core/webshim/variant-resolver.js',
  'core/webshim/coding.js',
  'core/webshim/api-router.js',
  'core/webshim/install.js',
  'core/bestvm/write-guard.js',
  'core/bestvm/codec.js',
  'core/bestvm/machine.js',
  'core/bestvm/registers.js',
  'core/bestvm/operands.js',
  'core/bestvm/environment.js',
  'core/bestvm/executor.js',
  'core/bestvm/index.js',
  'core/ipovm/values.js',
  'core/ipovm/operators.js',
  'core/ipovm/hosts.js',
  'core/ipovm/emissions.js',
  'core/ipovm/tape.js',
  'core/ipovm/builtin-helpers.js',
  'core/ipovm/builtins-screen.js',
  'core/ipovm/builtins-api.js',
  'core/ipovm/builtins-text.js',
  'core/ipovm/builtins-table.js',
  'core/ipovm/structures.js',
  'core/ipovm/suspensions.js',
  'core/ipovm/vm.js',
  'core/ipofile/pool.js',
  'core/ipofile/decls.js',
  'core/ipofile/walk.js',
  'core/ipofile/exec.js',
  'core/ipofile/encode.js',
  'core/ipofile/lex.js',
  'core/ipofile/parse.js',
  'core/ipofile/emit.js',
  'core/ipofile/compile.js',
  'core/settings.js',
  'core/ui.js',
  'core/nav-lock.js',
  'core/api.js',
  'core/errors.js',
  'core/actionbar.js',
  'core/dialogs.js',
  'core/print.js',
  'core/router.js',
  'core/translate.js',
  // freeze-frame field dictionary (loaded eagerly)
  'data/envmap.js',
  'data/i18n-shared.js',
  'core/nav.js',
  'core/flash/tuning-store.js',
  'core/xdf/xml.js',
  'core/xdf/math.js',
  'core/xdf/codec.js',
  'core/xdf/legacy.js',
  'core/xdf/checksum.js',
  'core/xdf/parser.js',
  'core/flash/flasher.js',
  'core/flash/gs20.js',
  'core/flash/gs20-program.js',
  'core/ms45/ms45.js',
  'core/generated/livetune-map.js',
  'core/ms45/livetune.js',
  'core/generated/ms45-cursor-map.js',
  'core/generated/ms45-value-map.js',
  'core/generated/bytes.js',
  'core/flash/nrv2b.js',
  'core/generated/fast-flasher-blob.js',
  'core/flash/fast-flasher.js',
  'core/flash/fast-flasher-wire.js',
  'core/flash/trigger.js',
  'core/flash/oneclick.js',
  'core/generated/relay-blob.js',
  'core/flash/relay.js',
  'core/flash/aif.js',
  'core/flash/eeprom.js',
  'core/flash/ews.js',
  'core/flash/isn-pairing.js',
  'core/flash/isn-flash.js',
  'core/flash/push-resume.js',
  'core/generated/bl-blob.js',
  'core/flash/bl.js',
  'core/generated/livetune-blob.js',
  'core/flash/livetune-patch.js',
  'core/ms45/livetune-cursor.js',
  'core/flash/mapswitch/maps.js',
  'core/flash/mapswitch/code.js',
  'core/flash/mapswitch/inspect.js',
  'core/flash/mapswitch/layout.js',
  'core/flash/mapswitch/build.js',
  'core/ms45/ms45-protect.js',
  'core/flash/flash-ops.js',
  'core/flash/flash-history.js',
  'core/journal.js',
  'core/feedback.js',
  'core/remote.js',
  'core/remote-ui.js',

  'ui/typed-block.js',
  'ui/dropdown.js',
  'ui/konami.js',
  'ui/listbox.js',

  'screens/sweep/plan.js',
  'screens/sweep/resolve.js',
  'screens/sweep/wire.js',
  'screens/sweep/rows.js',
  'screens/sweep/ident-sweep.js',
  'screens/sweep/autoscan.js',
  'screens/sweep/report.js',
  'screens/scanner/scanner-assets.js',
  'screens/scanner/scanner-data.js',
  'screens/scanner/scanner-carinfo.js',
  'screens/scanner/scanner-algorithm.js',
  'screens/scanner/scanner-words.js',
  'screens/scanner/scanner-proc.js',
  'screens/scanner/scanner-faults.js',
  'screens/scanner/scanner-scan.js',
  'screens/scanner/scanner-report.js',
  'screens/scanner/scanner-vcl.js',
  'screens/scanner/scanner-eeprom.js',
  'screens/scanner/scanner-reads.js',
  'screens/scanner/scanner-bluetooth.js',
  'screens/scanner/scanner-tyre.js',
  'screens/scanner/scanner-unit.js',
  'screens/scanner/scanner.js',
  'screens/module/ir.js',
  'screens/ipo-runtime/script-scan.js',
  'screens/ipo-runtime/translate-sets.js',
  'screens/ipo-runtime/wire-policy.js',
  'screens/ipo-runtime/program.js',
  'screens/ipo-runtime/cells.js',
  'screens/ipo-runtime/paint-modern.js',
  'screens/ipo-runtime/paint-grid.js',
  'screens/ipo-runtime/dialogs.js',
  'screens/ipo-runtime/print.js',
  'screens/ipo-runtime/protocol.js',
  'screens/ipo-runtime/ui.js',
  'screens/ipo-runtime/open.js',
  'screens/ipo-runtime/home.js',
  'screens/ipo-runtime/recovery.js',
  'screens/module/ecu.js',
  'screens/module/activations.js',

  'core/coding/encode.js',
  'core/coding/zcs.js',
  'core/coding/auftrag.js',
  'core/coding/custom.js',
  'core/coding/select.js',
  'core/coding/cvt.js',
  'core/vehicle-identity/tables.js',
  'core/vehicle-identity/zcs.js',
  'core/vehicle-identity/fa.js',
  'core/vehicle-identity/sa-names.js',
  'core/vehicle-identity/index.js',
  'core/coding/dispatch-host.js',
  'core/coding/dispatch.js',
  'core/kfp/daten.js',
  'core/kfp/host.js',
  'core/kfp/run.js',
  'core/coding/write-strategy.js',
  'core/coding/backup.js',
  'core/coding/write.js',

  'screens/coding/vocab.js',
  'screens/coding/daten-read.js',
  'screens/coding/review.js',
  'screens/coding/curated.js',
  'screens/coding/scan.js',
  'screens/coding/functions.js',
  'screens/coding/values.js',
  'screens/coding/expert-tree.js',
  'screens/coding/expert-mobile.js',
  'screens/coding/write-review.js',
  'screens/coding/hub.js',
  'screens/coding/ncs-files.js',
  'screens/coding/ncs-actions.js',
  'screens/coding/ncs-code.js',
  'screens/coding/ncs-dummy.js',
  'screens/coding/ncs-key.js',
  'screens/coding/ncs-slots.js',
  'screens/window-max.js',
  'screens/coding/ncs.js',
  'screens/coding/zcs-editor.js',
  'screens/module/identity.js',
  'screens/vehicle-identity/discovery.js',
  'screens/vehicle-identity/record.js',
  'screens/vehicle-identity/codes.js',
  'screens/vehicle-identity/column.js',
  'screens/vehicle-identity/render.js',
  'screens/module/special.js',
  'screens/module/measurements.js',
  'screens/module/live.js',
  'screens/module/faults.js',
  'screens/lookup/data.js',
  'screens/lookup/search.js',
  'screens/lookup/deeplink.js',
  'screens/lookup/detail.js',
  'screens/lookup/filters.js',
  'screens/lookup/screen.js',
  'core/generated/wiring.js',
  'core/generated/etk.js',
  'screens/garage/store.js',
  'screens/garage/diff.js',
  'screens/garage/warn.js',
  'screens/garage/env.js',
  'screens/garage/screen.js',
  'screens/garage/history.js',
  'screens/garage/diff-screen.js',
  'screens/garage/save.js',
  'screens/garage/share.js',
  'screens/search/data.js',
  'screens/search/match.js',
  'screens/search/open.js',
  'screens/search/render.js',
  'screens/search/screen.js',
  'screens/tree/data.js',
  'screens/tree/layout.js',
  'screens/tree/render.js',
  'screens/tree/scan.js',
  'screens/tree/treescan.js',
  'screens/tree/screen.js',
  'screens/service/data.js',
  'screens/service/open.js',
  'screens/service/screen.js',
  'screens/tool32.js',
  'screens/workspace.js',
  'screens/webkfp/store.js',
  'screens/webkfp/data.js',
  'screens/webkfp/dialogs.js',
  'screens/webkfp/screen.js',
  'screens/flashing/dme.js',
  'screens/flashing/tcu.js',
  'screens/flashing/options-protect.js',
  'screens/flashing/options-mapswitch.js',
  'screens/flashing/options.js',
  'screens/flashing/log-view.js',
  'screens/flashing/screen.js',
  'screens/flashing/dme-files.js',
  'screens/flashing/dme-flash.js',
  'screens/flashing/dme-fast.js',
  'screens/flashing/dme-oneclick.js',
  'screens/flashing/dme-relay.js',
  'screens/flashing/dme-backup.js',
  'screens/flashing/recovery.js',
  'screens/flashing/aif-editor.js',
  'screens/flashing/isn-ews.js',
  'screens/flashing/bootloader.js',
  'screens/flashing/livetune-install.js',
  'screens/flashing/fast-page.js',
  'screens/flashing/faults-page.js',
  'screens/tuning/state.js',
  'screens/tuning/helpers.js',
  'screens/tuning/hex-find.js',
  'screens/tuning/hex-inspector.js',
  'screens/tuning/hex-view.js',
  'screens/tuning/coverage.js',
  'screens/tuning/table-ops.js',
  'screens/tuning/edit-history.js',
  'screens/tuning/item-editors.js',
  'core/generated/comfort-live.js',
  'screens/tuning/comfort.js',
  'screens/tuning/definition-tree.js',
  'screens/tuning/table-grid.js',
  'screens/tuning/table-surface.js',
  'screens/tuning/table-actions.js',
  'screens/tuning/table-editor.js',
  'screens/tuning/xdf-library.js',
  'screens/tuning/session.js',
  'screens/tuning/live-pool.js',
  'screens/tuning/live-mode.js',
  'screens/tuning/live-faults.js',
  'screens/tuning/live-gauges.js',
  'screens/tuning/live-cursor.js',
  'screens/tuning/live-correct.js',
  'screens/tuning/live-adapt.js',
  'screens/tuning/read-tune.js',
  'screens/tuning/screen.js',
  'screens/logging/store.js',
  'screens/logging/scheduler.js',
  'screens/logging/charts.js',
  'screens/logging/picker.js',
  'screens/logging/presets.js',
  'screens/logging/packet.js',
  'screens/logging/comfort.js',
  'screens/logging/tracer.js',
  'screens/logging/replay.js',
  'screens/logging/screen.js',
  'screens/script-runner/load.js',
  'screens/script-runner/screen.js',
  'screens/techdata/data.js',
  'screens/techdata/render.js',
  'screens/techdata/screen.js',
  'screens/repair/data.js',
  'screens/repair/render.js',
  'screens/repair/browser.js',
  'screens/repair/screen.js',
  'screens/ista/model.js',
  'screens/ista/banner.js',
  'screens/ista/skin.js',
  'screens/ista/admin.js',
  'screens/ista/tables.js',
  'screens/ista/faults.js',
  'screens/ista/trees.js',
  'screens/ista/basic.js',
  'screens/ista/slots.js',
  'screens/ista/ecuwin.js',
  'screens/ista/details.js',
  'screens/ista/pages.js',
  'core/abl/engine.js',
  'screens/ista/plan.js',
  'screens/ista/ablwin.js',
  'screens/ista/screen.js',
  'screens/ista/shell-chrome.js',
  'screens/ista/ecu-windows.js',
  'screens/ista/test-plans.js',
  'screens/ista/wiring-docs.js',
  'screens/ista/ecu-tree.js',
  'screens/ista/info-tree.js',
  'screens/ista/text-search.js',
  'screens/ista/xaml.js',
  'screens/ista/xaml-pages.js',
  'screens/ista/draw.js',
  'screens/apps.js',
  'screens/tutorial.js',

  'app.js',

  // coding-value meanings and keyword labels
  'data/codingmap.js',
  'data/datenmap.js',
  // option (SA) names
  'data/sanames.js',
];

/** Opt-in fault text tables (80 MB); codes still read without them. @type {string[]} */
const OFFLINE_FAULTS = [
  'data/faultdb.js',
  'data/faultindex.js',
  'data/pcodes.js',
  'data/faultmeta.js',
  'data/faultinfo.js',
];

/** Fault tables in a single-file export: names and P-codes only. @type {string[]} */
const SINGLE_FAULTS = [
  'data/faultdb.js',
  'data/faultindex.js',
  'data/pcodes.js',
];

/**
 * The directory the app is served from, no trailing slash.
 * @returns {string}
 */
function offlineBase() {
  const p = location.pathname.replace(/\/[^/]*$/, '');
  return p.replace(/\/$/, '');
}

/**
 * Build stamp written into every export.
 * @returns {string}
 */
function offlineStamp() {
  const app = typeof APP_NAME === 'string' ? APP_NAME : 'BMWeb';
  const ver = window.BMWEB_VERSION ? `v${window.BMWEB_VERSION}` : 'web';
  return `${app} ${ver} · exported ${new Date().toISOString()}`;
}

/**
 * Show skipped export items in the console and a dismissable banner.
 * @param {string[]} warnings
 * @returns {void}
 */
function offlineWarn(warnings) {
  if (!warnings.length) return;
  warnings.forEach((w) => console.warn('offline export:', w));
  const box = document.createElement('div');
  box.className = 'offline-export-warning';
  box.style.cssText =
    'position:fixed;left:50%;bottom:24px;' +
    'transform:translateX(-50%);z-index:9999;max-width:min(560px,90vw);' +
    'padding:12px 16px;border-radius:8px;' +
    'background:var(--panel,#20242b);border:1px solid var(--red,#ef6b6b);' +
    'color:var(--ink,#eef2f5);font-size:12.5px;line-height:1.5;' +
    'box-shadow:0 8px 30px rgba(0,0,0,.45)';
  const title = document.createElement('div');
  title.style.cssText =
    'font-weight:800;color:var(--red,#ef6b6b);margin-bottom:6px';
  title.textContent = 'Export saved, but incomplete';
  box.appendChild(title);
  warnings.forEach((w) => {
    const d = document.createElement('div');
    d.textContent = `· ${w}`;
    box.appendChild(d);
  });
  const btn = document.createElement('button');
  btn.className = 'btn';
  btn.style.marginTop = '8px';
  btn.textContent = 'Dismiss';
  btn.onclick = () => box.remove();
  box.appendChild(btn);
  document.body.appendChild(box);
}

// Catch-all chassis holding SGBDs no chassis lists (web_export SGBD_CATCHALL);
// not in chassis.json, so an all-cars export adds it.
const OFFLINE_SGBD_CATCHALL = '_SGBD';

/**
 * Add the catch-all chassis to an all-cars export, if its archive exists.
 * @param {string[]} ids
 * @param {string} chassis - Requested chassis, or '*' for all.
 * @returns {Promise<string[]>}
 */
async function offlineWithCatchAll(ids, chassis) {
  if (chassis !== '*') return ids;
  if (
    typeof webChassisPacked === 'function' &&
    (await webChassisPacked(OFFLINE_SGBD_CATCHALL))
  )
    return [...ids, OFFLINE_SGBD_CATCHALL];
  try {
    const r = await OFFLINE_FETCH(
      `${offlineBase()}/api/chassis/${OFFLINE_SGBD_CATCHALL}.chassis`
    );
    if (r.ok) return [...ids, OFFLINE_SGBD_CATCHALL];
  } catch {
    /* no catch-all in this build */
  }
  return ids;
}

/**
 * Keep only ECU-index entries whose chassis this export inlines; in an
 * all-cars export, warn about the rest.
 * @param {Object<string,string>} idx - sgbd -> chassis.
 * @param {string[]} ids - Chassis inlined.
 * @param {boolean} allCars
 * @param {string[]} warnings - Appended to.
 * @returns {Object<string,string>}
 */
function offlineFilterIndex(idx, ids, allCars, warnings) {
  const have = new Set(ids.map((i) => String(i).toUpperCase()));
  const out = {};
  const dropped = {};
  for (const [sgbd, cid] of Object.entries(idx)) {
    if (have.has(String(cid).toUpperCase())) out[sgbd] = cid;
    else dropped[cid] = (dropped[cid] || 0) + 1;
  }
  const gone = Object.keys(dropped);
  if (allCars && gone.length) {
    warnings.push(
      'ECU index: dropped ' +
        gone
          .map(
            (c) =>
              `${dropped[c]} ECU${dropped[c] === 1 ? '' : 's'} mapped to ${c}`
          )
          .join(', ') +
        ' (no such chassis archive in this export)'
    );
  }
  return out;
}

// The real fetch, bypassing the shim's /api routes, to read files on disk.
const OFFLINE_FETCH =
  typeof webRealFetch === 'function' ? webRealFetch : window.fetch.bind(window);

/**
 * Fetch one file as bytes.
 * @param {string} path - Relative to {@link offlineBase}.
 * @returns {Promise<Uint8Array>}
 * @throws {Error} `missing ${path}` when the file is not there.
 */
async function offlineGet(path) {
  // Packed builds have no .chassis files: build the archive from the packs.
  const car = /^api\/chassis\/([^/]+)\.chassis$/.exec(path);
  if (
    car &&
    typeof webChassisPacked === 'function' &&
    (await webChassisPacked(car[1]))
  ) {
    const made = await webChassisArchive(car[1]);
    if (made) return made;
  }
  // Likewise for wiring and document archives.
  const arc = /^data\/(wiring|docs)\/([^/]+\.(?:wiring|docs))$/.exec(path);
  if (arc && typeof dataPackedFolder === 'function') {
    const folder = dataPackedFolder(arc[1]);
    const made = folder ? await folder.zip(arc[2], fflate) : undefined;
    if (made) return made;
  }
  const r = await OFFLINE_FETCH(`${offlineBase()}/${path}`);
  if (!r.ok) throw new Error(`missing ${path}`);
  return new Uint8Array(await r.arrayBuffer());
}

// Fault tables are not in the repo; hosted builds fetch them from Hugging Face.
const OFFLINE_FAULT_HF = hfFolderMirrors(HF_MIRRORS, 'faults/');

/**
 * Fetch a fault table, falling back to Hugging Face.
 * @param {string} path - data/ path.
 * @returns {Promise<Uint8Array>}
 * @throws {Error} The original miss when both sources fail.
 */
async function offlineGetFault(path) {
  try {
    return await offlineGet(path);
  } catch (e) {
    const name = path.split('/').pop();
    for (const base of OFFLINE_FAULT_HF) {
      const r = await OFFLINE_FETCH(base + name).catch(() => null);
      if (r && r.ok) return new Uint8Array(await r.arrayBuffer());
    }
    throw e; // the original miss
  }
}

/**
 * README for a zip export.
 * @param {string} chassis - Name, or a joined list for all cars.
 * @param {boolean} withFaults
 * @param {boolean} withWiring
 * @returns {string}
 */
function offlineReadme(chassis, withFaults, withWiring) {
  return `BMWeb offline copy - ${chassis}
${'='.repeat(21 + chassis.length)}

Built by ${offlineStamp()}

Everything needed to browse ${chassis} with no internet and no server
install: the app itself, ${chassis}'s ECU data, and the BEST2 VM that
decodes it.

RUNNING IT

Open index.html. That is the whole procedure: double-click it, or drag it
into a browser. No server, no install, no launcher script.

Everything this folder needs is inside it, and the ECU data is embedded in
data/inline.js rather than loaded as separate files, which is what lets a
page opened straight from disk read it at all.

WHAT WORKS OFFLINE

  reading screens, jobs, tables and coding data for ${chassis}
${withWiring ? `  the wiring diagrams, where WDS covers ${chassis}\n` : ''}${withFaults ? '  fault code lookup with full English descriptions\n' : '  fault codes read off a car (their English text is NOT included)\n'}
WHAT NEEDS A CABLE

Running a job against a real ECU needs a K+DCAN cable and a browser with
Web Serial (desktop Chrome or Edge). Nothing here talks to a car by itself.

Other chassis are not included. Export them separately from Settings.
`;
}

/**
 * Build a zip export of one car (or all cars) and download it.
 * @param {string} chassis - Chassis id, or '*' for every car.
 * @param {boolean} withFaults
 * @param {(text: string) => void} [onProgress]
 * @param {boolean} [withWiring=true] - Wiring diagrams and documents.
 * @returns {Promise<number>} Zip size in bytes.
 * @throws {Error} When fflate is missing or the save is cancelled.
 */
async function offlineExport(
  chassis,
  withFaults,
  onProgress,
  withWiring = true
) {
  if (typeof fflate === 'undefined') {
    throw new Error('fflate is not loaded');
  }
  const files = {};
  const enc0 = new TextEncoder();

  const say = (t) => {
    if (onProgress) onProgress(t);
  };
  const warnings = [];
  const stamp = offlineStamp();

  say('collecting the app');
  for (const f of OFFLINE_SHELL) {
    files[f] = await offlineGet(f);
  }
  // Inline data must load before the shim (timers.js is its first script).
  {
    const html = new TextDecoder()
      .decode(files['index.html'])
      .replace(
        '<script src="core/webshim/timers.js"></script>',
        '<script src="data/inline.js"></script>\n' +
          '  <script src="data/wiring.js"></script>\n' +
          '  <script src="data/docs.js"></script>\n' +
          '  <script src="core/webshim/timers.js"></script>'
      );
    files['index.html'] = enc0.encode(html);
  }

  let ids;
  if (chassis === '*') {
    const r = await OFFLINE_FETCH(`${offlineBase()}/api/chassis.json`);
    ids = await r.json();
  } else {
    ids = [chassis];
  }
  ids = await offlineWithCatchAll(ids, chassis);
  // Inline as base64 in a script: file:// pages cannot fetch().
  const b64 = (u8) => {
    let str = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) {
      str += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    }
    return btoa(str);
  };
  const inline = {};
  for (const id of ids) {
    say(`collecting ${id}`);
    inline[id] = b64(await offlineGet(`api/chassis/${id}.chassis`));
  }
  try {
    const idx = await offlineGet('api/ecu-index.json');
    inline._index = offlineFilterIndex(
      JSON.parse(new TextDecoder().decode(idx)),
      ids,
      chassis === '*',
      warnings
    );
  } catch (e) {
    warnings.push(`ECU index (cross-chassis lookup): ${e.message}`);
  }
  try {
    // configs alone, so reading one never unpacks an archive
    const all = JSON.parse(
      new TextDecoder().decode(await offlineGet('api/chassis-configs.json'))
    );
    inline._configs = Object.fromEntries(
      ids.filter((id) => all[id]).map((id) => [id, all[id]])
    );
  } catch (e) {
    warnings.push(
      `chassis configs (read from the archives instead): ${e.message}`
    );
  }
  files['data/inline.js'] = enc0.encode(
    `// ${stamp}\n` +
      `console.log(${JSON.stringify(`offline copy: ${stamp}`)});\n` +
      `window.BMWEB_OFFLINE=true;window.BMWEB_INLINE=${JSON.stringify(inline)};`
  );

  // Wiring diagrams (2-24 MB per car), inlined the same way.
  const wiring = {};
  if (withWiring) {
    for (const id of ids) {
      try {
        say(`collecting ${id} wiring`);
        wiring[id] = b64(await offlineGet(`data/wiring/${id}.wiring`));
      } catch (e) {
        // "missing" means no wiring for this car, which is fine
        if (!/^missing /.test(e.message))
          warnings.push(`${id} wiring: ${e.message}`);
      }
    }
  }
  if (Object.keys(wiring).length) {
    files['data/wiring.js'] = enc0.encode(
      `window.BMWEB_WIRING=${JSON.stringify(wiring)};`
    );
  }

  // ISTA documents, shipped with wiring (they share a screen).
  const docs = {};
  if (withWiring) {
    for (const id of ids) {
      try {
        say(`collecting ${id} documents`);
        docs[id] = b64(await offlineGet(`data/docs/${id}.docs`));
      } catch (e) {
        if (!/^missing /.test(e.message))
          warnings.push(`${id} documents: ${e.message}`);
      }
    }
  }
  if (Object.keys(docs).length) {
    files['data/docs.js'] = enc0.encode(
      `window.BMWEB_DOCS=${JSON.stringify(docs)};`
    );
  }

  if (withFaults) {
    for (const f of OFFLINE_FAULTS) {
      say(`collecting ${f.split('/').pop()}`);
      try {
        files[f] = await offlineGet(f);
      } catch (e) {
        warnings.push(`fault table ${f.split('/').pop()}: ${e.message}`);
      }
    }
  }

  const enc = new TextEncoder();
  files['README.txt'] = enc.encode(
    offlineReadme(
      chassis === '*' ? ids.join(', ') : chassis,
      withFaults,
      Object.keys(wiring).length > 0
    )
  );

  say('compressing');
  const opts = { level: 6 };
  const zipped = fflate.zipSync(files, opts);

  say('saving');
  const name =
    `bmweb-${chassis === '*' ? 'all' : chassis.toLowerCase()}` + '-offline.zip';

  const blob = new Blob([zipped], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  offlineWarn(warnings);
  return zipped.length;
}

/**
 * Build a single self-contained .html export and download it.
 * @param {string} chassis - Chassis id, or '*' for every car.
 * @param {boolean} withFaults - Names and P-codes tables.
 * @param {(text: string) => void} [onProgress]
 * @param {boolean} [withWiring=false] - Wiring diagrams and documents (large).
 * @returns {Promise<number>} Document size in bytes.
 * @throws {Error} When the app page or the data marker cannot be resolved, or the save is cancelled.
 */
async function offlineSingleFile(
  chassis,
  withFaults,
  onProgress,
  withWiring = false
) {
  const say = (t) => {
    if (onProgress) onProgress(t);
  };
  const dec = new TextDecoder();
  const warnings = [];
  const stamp = offlineStamp();

  say('collecting the app');
  const shell = {};
  for (const f of OFFLINE_SHELL) {
    if (f === 'index.html') continue; // fetched by name below
    shell[f] = await offlineGet(f);
  }
  // The app page may be app.html (published site) or index.html.
  for (const name of ['app.html', 'index.html']) {
    try {
      const doc = await offlineGet(name);
      const txt = new TextDecoder().decode(doc);
      if (txt.includes('core/webshim/')) {
        shell['index.html'] = doc;
        break;
      }
    } catch {
      /* try the next name */
    }
  }
  if (!shell['index.html']) {
    throw new Error('could not find the app page (app.html / index.html)');
  }

  let html = dec.decode(shell['index.html']);

  // Show boot errors and hangs on the splash and in alert() (phones have no console).
  html = html.replace(
    '</head>',
    `  <!-- ${stamp} -->
  <script>
  console.log(${JSON.stringify(`offline export: ${stamp}`)});
  (function () {
    var reported = false;
    var mark = function (s) {
      window.__bmwebStage = s;
      var el = document.getElementById('splash-status');
      if (el) el.textContent = s;
    };
    var show = function (msg) {
      var full = msg + ' [stage: ' + (window.__bmwebStage || 'start') + ']';
      var el = document.getElementById('splash-status');
      if (el) { el.textContent = full; el.style.color = '#ef6b6b'; }
      var bar = document.getElementById('splash-bar-fill');
      if (bar) bar.style.display = 'none';
      if (!reported) { reported = true; try { alert(full); } catch (e) {} }
    };
    window.__bmwebMark = mark;
    window.addEventListener('error', function (e) {
      show((e.message || 'script error') + (e.lineno ? ' @' + e.lineno : ''));
    });
    window.addEventListener('unhandledrejection', function (e) {
      show('' + ((e.reason && e.reason.message) || e.reason || 'promise rejected'));
    });
    // nothing thrown, nothing finished = a HANG; report it or the page just sits
    setTimeout(function () {
      if (!reported && !window.__bmwebBooted) {
        show('stuck after 12s');
      }
    }, 12000);
    mark('scripts loading');
  }());
  </script>
</head>`
  );

  // Inline styles in order; a sheet missing from the shell list fails the export.
  html = html.replace(
    /[ \t]*<link rel="stylesheet" href="([^"]+)"[^>]*>\n?/g,
    (m, href) => {
      if (!shell[href]) {
        throw new Error(
          `OFFLINE_SHELL is missing ${href} (the list must mirror index.html)`
        );
      }
      return `  <style>\n${dec.decode(shell[href])}\n  </style>\n`;
    }
  );

  // Inline scripts in place. MARK reserves the spot for the car data before
  // the shim's first script; it must not appear anywhere else.
  const MARK = '<!--BMWEB_DATA_HERE-->';
  const OMIT = new Set(['core/offline-export.js']);
  let sawWebshim = false;
  html = html.replace(
    /[ \t]*<script src="([^"]+)"><\/script>\n?/g,
    (m, src) => {
      if (OMIT.has(src)) return '';
      if (!shell[src]) {
        throw new Error(
          `OFFLINE_SHELL is missing ${src} (the list must mirror index.html)`
        );
      }
      // </script> inside a string literal would end the tag early
      const js = dec.decode(shell[src]).replace(/<\/script>/gi, '<\\/script>');
      // checkpoint before each file, to name where a boot stopped
      const tag =
        `  <script>window.__bmwebMark&&window.__bmwebMark('loading ${src}');</script>\n` +
        `  <script>\n${js}\n  </script>\n`;
      if (src === 'core/webshim/timers.js') {
        sawWebshim = true;
        return MARK + tag;
      }
      return tag;
    }
  );
  if (!sawWebshim) throw new Error('index.html has no core/webshim/ tag');

  // Car data, as the same globals the zip build sets.
  const b64 = (u8) => {
    let str = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) {
      str += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    }
    return btoa(str);
  };
  let ids;
  if (chassis === '*') {
    const r = await OFFLINE_FETCH(`${offlineBase()}/api/chassis.json`);
    ids = await r.json();
  } else {
    ids = [chassis];
  }
  ids = await offlineWithCatchAll(ids, chassis);
  // Build the literal in fragments, one car at a time, to save memory.
  const dataParts = ['window.BMWEB_OFFLINE=true;window.BMWEB_INLINE={'];
  let first = true;
  for (const id of ids) {
    say(`collecting ${id}`);
    const enc64 = b64(await offlineGet(`api/chassis/${id}.chassis`));
    dataParts.push(
      `${first ? '' : ','}${JSON.stringify(id)}:${JSON.stringify(enc64)}`
    );
    first = false;
  }
  try {
    // parsed so a bad file is reported here
    const idx = JSON.parse(dec.decode(await offlineGet('api/ecu-index.json')));
    dataParts.push(
      `,"_index":${JSON.stringify(
        offlineFilterIndex(idx, ids, chassis === '*', warnings)
      )}`
    );
  } catch (e) {
    warnings.push(`ECU index (cross-chassis lookup): ${e.message}`);
  }
  try {
    // configs alone, so reading one never unpacks an archive
    const all = JSON.parse(
      dec.decode(await offlineGet('api/chassis-configs.json'))
    );
    const mine = Object.fromEntries(
      ids.filter((id) => all[id]).map((id) => [id, all[id]])
    );
    dataParts.push(`,"_configs":${JSON.stringify(mine)}`);
  } catch (e) {
    warnings.push(
      `chassis configs (read from the archives instead): ${e.message}`
    );
  }
  dataParts.push('};');
  if (withWiring) {
    const parts = [];
    let wfirst = true;
    for (const id of ids) {
      try {
        say(`collecting ${id} wiring`);
        const w = b64(await offlineGet(`data/wiring/${id}.wiring`));
        parts.push(
          `${wfirst ? '' : ','}${JSON.stringify(id)}:${JSON.stringify(w)}`
        );
        wfirst = false;
      } catch (e) {
        // "missing" means no wiring for this car, which is fine
        if (!/^missing /.test(e.message))
          warnings.push(`${id} wiring: ${e.message}`);
      }
    }
    if (parts.length) {
      dataParts.push('\nwindow.BMWEB_WIRING={', ...parts, '};');
    }
    // ISTA documents alongside wiring
    const dparts = [];
    let dfirst = true;
    for (const id of ids) {
      try {
        say(`collecting ${id} documents`);
        const d = b64(await offlineGet(`data/docs/${id}.docs`));
        dparts.push(
          `${dfirst ? '' : ','}${JSON.stringify(id)}:${JSON.stringify(d)}`
        );
        dfirst = false;
      } catch (e) {
        if (!/^missing /.test(e.message))
          warnings.push(`${id} documents: ${e.message}`);
      }
    }
    if (dparts.length) {
      dataParts.push('\nwindow.BMWEB_DOCS={', ...dparts, '};');
    }
  }
  if (withFaults) {
    for (const f of SINGLE_FAULTS) {
      say(`collecting ${f.split('/').pop()}`);
      try {
        dataParts.push('\n', dec.decode(await offlineGetFault(f)));
      } catch (e) {
        warnings.push(`fault table ${f.split('/').pop()}: ${e.message}`);
      }
    }
  }
  // Lazily loaded data maps have no script tag: inline them with the data.
  for (const f of [
    'data/codingmap.js',
    'data/datenmap.js',
    'data/sanames.js',
  ]) {
    if (shell[f]) dataParts.push('\n', dec.decode(shell[f]));
    else
      warnings.push(
        `${f}: not in the app shell, coding labels will be missing`
      );
  }
  const dataJs = dataParts.join('');
  dataParts.length = 0;

  // The largest script, with its own checkpoints.
  html = html.replace(
    MARK,
    "  <script>window.__bmwebMark&&window.__bmwebMark('parsing car data');</script>\n" +
      `  <script>\n${dataJs.replace(/<\/script>/gi, '<\\/script>')}\n  </script>\n` +
      '  <script>window.__bmwebMark&&window.__bmwebMark(' +
      "'car data parsed: '+(window.BMWEB_INLINE?Object.keys(window.BMWEB_INLINE).join(\",\"):'MISSING'));</script>\n"
  );
  if (html.includes(MARK)) {
    throw new Error('single-file: the data marker survived the build');
  }

  say('saving');
  const name = `bmweb-${chassis === '*' ? 'all' : chassis.toLowerCase()}.html`;

  const size = html.length;
  const blob = new Blob([html], { type: 'text/html' });
  // free the string
  // eslint-disable-next-line no-useless-assignment
  html = '';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  offlineWarn(warnings);
  return size;
}

if (typeof window !== 'undefined') {
  window.offlineExport = offlineExport;
  window.offlineSingleFile = offlineSingleFile;
}
