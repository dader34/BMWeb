/**
 * @file The fetch shim over window.fetch: answers /api/* in the page (static
 * files from the chassis archives, job runs through the VM) and routes real
 * file reads through the offline folder or packs.
 */
/* exported WEB_API_BASE, WEB_BASE, installWebShim, webChassisPacked, webChassisArchive */

/** The static API directory. */
const WEB_API_BASE = 'api';

/** The page's base path, for sites served from a subpath; empty at a domain root. */
const WEB_BASE = (
  typeof location !== 'undefined'
    ? location.pathname.replace(/\/[^/]*$/, '')
    : ''
).replace(/\/$/, '');

/**
 * One chassis's ECUs: from its archive, or by number in the ECU packs.
 * @typedef {object} ChassisData
 * @property {any} config - Its config.json.
 * @property {Map<string, Uint8Array|number>} ecuZips - sgbd (lowercased) to
 *   .ecu bytes, or the ECU's number in the packs' index.
 * @property {EcuPacks} [packs]
 */

/**
 * The ECU packs of a build that has them.
 * @typedef {object} EcuPacks
 * @property {{packs: string[], raw: number[], ecus: number[][],
 *   chassis: Record<string, {config: number[], ecus: Record<string, number>}>}} index
 *   - each ECU as [pack, offset, length, crc32].
 * @property {{member: (name: string, rawLength: number, at: number[]) =>
 *   Promise<Uint8Array>}} read - The pack reader (core/packs.js).
 */

/**
 * Loaded chassis by id.
 * @type {Map<string, ChassisData>}
 */
const CHASSIS_CACHE = new Map();

/**
 * Chassis archives being fetched, by id, so callers share one fetch.
 * @type {Map<string, Promise<ChassisData>>}
 */
const CHASSIS_LOADING = new Map();

/** The sgbd to chassis index, fetched once. @type {Promise<Record<string,string>|null>|null} */
let ECU_INDEX_LOADING = null;

/** The ECU packs, looked for once. @type {Promise<EcuPacks|null>|null} */
let ECU_PACKS_LOADING = null;

/**
 * Parsed ECU files: sgbd (lowercased) to Map(filename to content).
 * @type {Map<string, Map<string, any>>}
 */
const ECU_CACHE = new Map();

/**
 * A fetch that reaches the file rather than the shim's answer.
 * @callback RealFetch
 * @param {RequestInfo|string} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */

/**
 * The offline export's inlined base64 archives, when this page has them.
 * @returns {Record<string, any>|null}
 */
function inlineData() {
  return typeof BMWEB_INLINE === 'object' && BMWEB_INLINE ? BMWEB_INLINE : null;
}

/**
 * The offline build's ECU packs (each ECU stored once); null means use the
 * chassis archives.
 * @param {RealFetch} realFetch
 * @returns {Promise<EcuPacks|null>}
 */
function loadEcuPacks(realFetch) {
  if (ECU_PACKS_LOADING) return ECU_PACKS_LOADING;
  if (
    typeof bmwebPacks === 'undefined' ||
    typeof fzstd === 'undefined' ||
    !bmwebPacks.wanted()
  ) {
    ECU_PACKS_LOADING = Promise.resolve(null);
    return ECU_PACKS_LOADING;
  }
  const dir = `${WEB_BASE}/${WEB_API_BASE}/ecu-packs`;
  ECU_PACKS_LOADING = realFetch(`${dir}/index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((index) => {
      if (!index || !Array.isArray(index.packs) || !index.chassis) return null;
      const read = bmwebPacks.reader({
        fetchPack: async (name) => {
          const r = await realFetch(`${dir}/${name}`);
          if (!r.ok)
            throw new Error(`ECU pack ${name}: ${r.statusText || r.status}`);
          return new Uint8Array(await r.arrayBuffer());
        },
        decompress: fzstd.decompress,
      });
      return { index, read };
    })
    .catch(() => null);
  return ECU_PACKS_LOADING;
}

/**
 * One member of the ECU packs.
 * @param {EcuPacks} packs
 * @param {number[]} at - [pack, offset, length, crc32].
 * @returns {Promise<Uint8Array>}
 * @throws {Error} When the pack is unreadable or fails its check.
 */
function ecuPackMember(packs, at) {
  const { index } = packs;
  return packs.read.member(index.packs[at[0]], index.raw[at[0]], at.slice(1));
}

/**
 * Whether this build has a car's ECUs in its packs.
 * @param {string} chassisId - any case
 * @returns {Promise<boolean>}
 */
async function webChassisPacked(chassisId) {
  const packs = await loadEcuPacks(window.webRealFetch);
  return !!(packs && packs.index.chassis[String(chassisId).toUpperCase()]);
}

/**
 * Rebuild a car's .chassis archive from the packs, for the offline exporter. Slow.
 * @param {string} chassisId - any case
 * @returns {Promise<Uint8Array|null>} null when the packs do not hold the car
 * @throws {Error} When a pack is unreadable or fails its check.
 */
async function webChassisArchive(chassisId) {
  const packs = await loadEcuPacks(window.webRealFetch);
  const packed = packs && packs.index.chassis[String(chassisId).toUpperCase()];
  if (!packed) return null;
  const files = {
    'config.json': [await ecuPackMember(packs, packed.config), { level: 6 }],
  };
  // By name (the packs' order), so each pack is opened once.
  for (const sgbd of Object.keys(packed.ecus).sort()) {
    const stored = await ecuPackMember(
      packs,
      packs.index.ecus[packed.ecus[sgbd]]
    );
    files[`ecu/${sgbd}.ecu`] = [
      fflate.zipSync(fflate.unzipSync(stored), { level: 6 }),
      { level: 0 },
    ];
  }
  return fflate.zipSync(files, { level: 0 });
}

/**
 * Load a chassis: inlined data, then the packs, then the network.
 * @param {string} chassisId - any case
 * @param {RealFetch} realFetch
 * @returns {Promise<ChassisData>}
 * @throws {Error} When the archive cannot be fetched.
 */
async function loadChassis(chassisId, realFetch) {
  const upperId = chassisId.toUpperCase();
  if (CHASSIS_CACHE.has(upperId)) return CHASSIS_CACHE.get(upperId);
  if (CHASSIS_LOADING.has(upperId)) return CHASSIS_LOADING.get(upperId);

  const inline = inlineData();
  if (inline && inline[upperId]) {
    const bin = atob(inline[upperId]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return cacheChassis(upperId, bytes);
  }

  const fileUrl = `${WEB_BASE}/api/chassis/${upperId}.chassis`;
  const loading = (async () => {
    // Packed ECUs are fetched only when opened.
    const packs = await loadEcuPacks(realFetch);
    const packed = packs && packs.index.chassis[upperId];
    if (packed) {
      const config = JSON.parse(
        new TextDecoder('utf-8').decode(
          await ecuPackMember(packs, packed.config)
        )
      );
      const data = {
        config,
        ecuZips: new Map(Object.entries(packed.ecus)),
        packs,
      };
      CHASSIS_CACHE.set(upperId, data);
      return data;
    }
    const res = await realFetch(fileUrl);
    if (!res.ok)
      throw new Error(`Failed to load chassis ${upperId}: ${res.statusText}`);
    const buffer = await res.arrayBuffer();
    return cacheChassis(upperId, new Uint8Array(buffer));
  })();
  CHASSIS_LOADING.set(upperId, loading);
  try {
    return await loading;
  } finally {
    CHASSIS_LOADING.delete(upperId);
  }
}

/**
 * Unpack one .chassis archive and cache it.
 * @param {string} upperId
 * @param {Uint8Array} bytes - The zip archive.
 * @returns {ChassisData}
 * @throws {Error} Without fflate, or when config.json is missing.
 */
function cacheChassis(upperId, bytes) {
  if (typeof fflate === 'undefined') {
    throw new Error('fflate decompression library not loaded');
  }
  const unzipped = fflate.unzipSync(bytes);

  const configBytes = unzipped['config.json'];
  if (!configBytes)
    throw new Error(`Missing config.json in chassis ${upperId}`);
  const config = JSON.parse(new TextDecoder('utf-8').decode(configBytes));

  const ecuZips = new Map();
  for (const [name, b] of Object.entries(unzipped)) {
    if (name.startsWith('ecu/') && name.endsWith('.ecu')) {
      ecuZips.set(name.slice(4, -4).toLowerCase(), b);
    }
  }

  const data = { config, ecuZips };
  CHASSIS_CACHE.set(upperId, data);
  return data;
}

/**
 * Every chassis config by id, from one small shared fetch; a failed fetch is forgotten.
 * @type {Promise<Record<string, any>|null>|null}
 */
let chassisConfigsP = null;

/**
 * A chassis config without downloading its large archive.
 * @param {string} chassisId - any case
 * @param {RealFetch} realFetch
 * @returns {Promise<any|null>} null when only the archive has it
 */
async function loadChassisConfig(chassisId, realFetch) {
  const upperId = chassisId.toUpperCase();
  const cached = CHASSIS_CACHE.get(upperId);
  if (cached) return cached.config;
  const inline = inlineData();
  if (inline && inline._configs) return inline._configs[upperId] || null;
  if (!chassisConfigsP) {
    chassisConfigsP = realFetch(
      `${WEB_BASE}/${WEB_API_BASE}/chassis-configs.json`
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    chassisConfigsP.then((v) => {
      if (!v) chassisConfigsP = null;
    });
  }
  const all = await chassisConfigsP;
  return (all && all[upperId]) || null;
}

/**
 * The sgbd to owning chassis index, inlined or fetched once.
 * @param {RealFetch} realFetch
 * @returns {Promise<Record<string, string>|null>}
 */
async function loadEcuIndex(realFetch) {
  const inline = inlineData();
  if (inline && inline._index) return inline._index;
  if (!ECU_INDEX_LOADING)
    ECU_INDEX_LOADING = realFetch(`${WEB_BASE}/${WEB_API_BASE}/ecu-index.json`)
      .then((r) => r.json())
      .catch(() => {
        ECU_INDEX_LOADING = null; // allow a retry
        return null;
      });
  return ECU_INDEX_LOADING;
}

/**
 * Load one ECU's files, loading its owning chassis when needed.
 * @param {string} sgbd - any case
 * @param {RealFetch} realFetch
 * @returns {Promise<Map<string, any>>} filename to parsed JSON or text
 * @throws {Error} When no archive holds the SGBD, or fflate is absent.
 */
async function loadEcu(sgbd, realFetch) {
  const lowerSgbd = sgbd.toLowerCase();
  if (ECU_CACHE.has(lowerSgbd)) return ECU_CACHE.get(lowerSgbd);

  let ecuZipBytes = null;
  let from = null;
  for (const chassisData of CHASSIS_CACHE.values()) {
    if (chassisData.ecuZips.has(lowerSgbd)) {
      ecuZipBytes = chassisData.ecuZips.get(lowerSgbd);
      from = chassisData;
      break;
    }
  }

  // Not loaded yet: load the chassis that owns it.
  if (ecuZipBytes === null) {
    const idx = await loadEcuIndex(realFetch);
    const cid = idx && idx[lowerSgbd];
    if (cid) {
      const data = await loadChassis(cid, realFetch);
      ecuZipBytes = data.ecuZips.has(lowerSgbd)
        ? data.ecuZips.get(lowerSgbd)
        : null;
      from = data;
    }
  }
  // A number means the bytes are in a pack.
  if (typeof ecuZipBytes === 'number')
    ecuZipBytes = await ecuPackMember(
      from.packs,
      from.packs.index.ecus[ecuZipBytes]
    );

  if (!ecuZipBytes) {
    throw new Error(`ECU archive not found for ${lowerSgbd}`);
  }

  if (typeof fflate === 'undefined') {
    throw new Error('fflate decompression library not loaded');
  }
  const unzipped = fflate.unzipSync(ecuZipBytes);
  const ecuFiles = new Map();
  const decoder = new TextDecoder('utf-8');

  for (const [name, bytes] of Object.entries(unzipped)) {
    try {
      const text = decoder.decode(bytes);
      const parsed = JSON.parse(text);
      ecuFiles.set(name, parsed);
    } catch (e) {
      ecuFiles.set(name, decoder.decode(bytes));
    }
  }

  ECU_CACHE.set(lowerSgbd, ecuFiles);
  return ecuFiles;
}

/**
 * A 200 JSON Response.
 * @param {any} body
 * @returns {Response}
 */
function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * An error Response with a {error} JSON body.
 * @param {string} msg
 * @param {number} [status]
 * @returns {Response}
 */
function errorResponse(msg, status = 503) {
  return new Response(JSON.stringify({ error: msg }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The SGBD a data/<kind>/<sgbd>.json path names, lowercased.
 * @param {string} rel - query allowed
 * @returns {string}
 */
function sgbdOfDataPath(rel) {
  return rel
    .split('?')[0]
    .split('/')
    .pop()
    .replace(/\.json$/, '')
    .toLowerCase();
}

/**
 * A fetch that reads same-origin files from the picked offline folder when one is active.
 * @param {RealFetch} nativeFetch - bound to window
 * @returns {RealFetch}
 */
function offlineAwareFetch(nativeFetch) {
  return async (input, init) => {
    if (
      typeof offlineFsActive === 'function' &&
      offlineFsActive() &&
      typeof offlineFsReady === 'function' &&
      offlineFsReady()
    ) {
      const url =
        typeof input === 'string' ? input : (input && input.url) || '';
      // Remote URLs still go to the network.
      const isRemote = /^https?:\/\//i.test(url);
      if (!isRemote) {
        let rel = url.replace(/^file:\/\/[^/]*/, '');
        if (WEB_BASE && rel.startsWith(WEB_BASE))
          rel = rel.slice(WEB_BASE.length);
        rel = rel.replace(/^\/+/, '');
        if (rel) return offlineReadFile(rel);
      }
    }
    return nativeFetch(input, init);
  };
}

/**
 * A fetch that serves this site's data/ files from an offline build's packs;
 * anything not packed goes to `inner`.
 * @param {RealFetch} inner
 * @returns {RealFetch}
 */
function packedFilesFetch(inner) {
  return async (input, init) => {
    const method = String((init && init.method) || 'GET').toUpperCase();
    if (
      (method !== 'GET' && method !== 'HEAD') ||
      typeof bmwebPacks === 'undefined' ||
      typeof fzstd === 'undefined' ||
      typeof fflate === 'undefined' ||
      !bmwebPacks.wanted()
    )
      return inner(input, init);
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const here = typeof location !== 'undefined' ? `${location.origin}/` : '';
    if (/^https?:\/\//i.test(url) && !(here && url.startsWith(here)))
      return inner(input, init);
    const rel = siteRelativePath(url.replace(/^file:\/\/[^/]*/, ''))
      .split(/[?#]/)[0]
      .slice(1);
    if (!rel.startsWith('data/') || rel.includes('/packs/'))
      return inner(input, init);
    const dir = rel.startsWith('data/etk/') ? 'data/etk/packs' : 'data/packs';
    const folder = bmwebPacks.folder(
      `${WEB_BASE}/${dir}`,
      inner,
      fzstd.decompress
    );
    let hit;
    try {
      hit = await folder.file('site', rel);
    } catch (e) {
      // Fail rather than answer with the wrong file.
      console.error(`${rel}: ${e.message}`);
      return errorResponse(`${rel}: ${e.message}`);
    }
    if (!hit) return inner(input, init);
    if (method === 'HEAD') return new Response(null, { status: 200 });
    return new Response(
      hit.gz ? fflate.gzipSync(hit.bytes, { level: 0 }) : hit.bytes,
      { status: 200 }
    );
  };
}

/**
 * A fetched URL as a site-relative path with a leading slash.
 * @param {RequestInfo|string} input
 * @returns {string}
 */
function siteRelativePath(input) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  let rel = url.replace(/^https?:\/\/[^/]+/, '');
  if (WEB_BASE && rel.startsWith(WEB_BASE)) {
    rel = rel.slice(WEB_BASE.length);
  }
  if (!rel.startsWith('/')) rel = '/' + rel;
  return rel;
}

/**
 * Serve one file out of an ECU's archive.
 * @param {string} rel
 * @param {RealFetch} real
 * @param {string} file - e.g. 'job-code.json'
 * @param {string} what - label for the 404
 * @returns {Promise<Response>}
 */
async function serveEcuMember(rel, real, file, what) {
  const sgbd = sgbdOfDataPath(rel);
  try {
    const ecu = await loadEcu(sgbd, real);
    const body = ecu.get(file);
    if (!body) return errorResponse(`${what} not found for ${sgbd}`, 404);
    return jsonResponse(body);
  } catch (e) {
    return errorResponse(e.message, 404);
  }
}

/**
 * /api/state: battery and ignition from the cable.
 * @returns {Promise<Response>}
 */
async function routeState() {
  if (webBus.connected && webBus.readState) {
    try {
      const st = await webBus.readState();
      return jsonResponse({
        battery: st.battery,
        ignition: st.ignition,
        connected: true,
        derived: !!st.derived,
        detail: st.sensed
          ? 'ignition (KL15) read from the cable’s DSR line, as INPA does'
          : st.derived
            ? 'nominal: this cable does not report its KL15 line'
            : null,
      });
    } catch {
      /* report disconnected below */
    }
  }
  return jsonResponse({
    battery: null,
    ignition: null,
    connected: webBus.connected,
    detail: webBus.connected ? null : 'no cable connected',
  });
}

/** A group SGBD name (D_0044, D_MOTOR). */
const GROUP_SGBD_RE = /^d_[a-z0-9_]+$/i;

/**
 * /api/ecu/<sgbd>/run/<job>?arg=...: run the job in the VM over the bus.
 * Returns the data sets plus the system record (OBJECT, VARIANTE, ...) beside them.
 * @param {string} rel - with its query
 * @param {string} sgbd
 * @param {string} jobRaw - still URL-encoded
 * @returns {Promise<Response>}
 */
async function routeRun(rel, sgbd, jobRaw) {
  const q = new URLSearchParams(rel.split('?')[1] || '');
  const arg = q.get('arg');
  const job = decodeURIComponent(jobRaw);
  // OBJECT is what was loaded, VARIANTE what answered.
  const systemSet = (sets, variant) => ({
    OBJECT: sgbd.toLowerCase(),
    VARIANTE: String(variant || sgbd).toUpperCase(),
    JOBNAME: job.toUpperCase(),
    SAETZE: (sets || []).length,
  });
  if (!webBus.connected) {
    const pa = typeof pasoftBusRefusal === 'function' && pasoftBusRefusal();
    return errorResponse(pa ? pa.message : 'no cable connected', 503);
  }
  try {
    // A group SGBD resolves to the variant that answers on the wire.
    let variant = null;
    if (GROUP_SGBD_RE.test(sgbd)) {
      variant = await webResolveVariant(sgbd);
      if (!variant) {
        apiTrace.add({ sgbd, job, arg, error: 'no module answered' });
        return errorResponse(`${sgbd}: no module answered on the wire`);
      }
    }
    // Hold the bus lock across the session switch and the job.
    const r = await withBusLock(async () => {
      const exchange = (out, comm) => webBusRawExchange(out, comm);
      await switchSession(variant || sgbd, exchange);
      return webRunJob(variant || sgbd, job, arg, { exchange });
    });
    apiTrace.add({
      sgbd,
      job,
      arg,
      sets: r.sets,
      status: (r.sets[0] && r.sets[0].JOB_STATUS) || '',
    });
    return jsonResponse({
      job: jobRaw,
      sets: r.sets,
      system: systemSet(r.sets, variant),
    });
  } catch (e) {
    apiTrace.add({ sgbd, job, arg, error: e.message });
    // On a wire error, dump the recent telegrams to the console.
    if (e && e.ifh) busTrace.dumpRecent(`${e.ifh} on ${sgbd}/${jobRaw}`);
    return errorResponse(e.message);
  }
}

/** The per-ECU files served from the archive. */
const ECU_FILE_KINDS = new Set([
  'jobs',
  'ir',
  'tables',
  'ipoexec',
  'screens',
]);
/** The per-ECU kinds that take a sub-name. */
const ECU_SUB_KINDS = new Set(['results', 'arguments', 'table']);

/**
 * /api/ecu/<sgbd>/<kind>[/<name>]: one file from the ECU's archive.
 * @param {string} sgbd - lowercased
 * @param {string[]} m - path segments after /api/
 * @param {RealFetch} real
 * @returns {Promise<Response|null>} null when the kind is unknown.
 */
async function routeEcuFile(sgbd, m, real) {
  const kind = m[2];
  try {
    const ecu = await loadEcu(sgbd, real);
    // The variant's own config record.
    if (kind === 'ecu') {
      const info = ecu.get('ecu.json');
      return info
        ? jsonResponse(info)
        : errorResponse(`No record for ${sgbd}`, 404);
    }
    if (ECU_FILE_KINDS.has(kind)) {
      const res = ecu.get(`${kind}.json`);
      if (!res) {
        if (kind === 'jobs') return jsonResponse([]);
        return errorResponse(`${kind} not found for ${sgbd}`, 404);
      }
      return jsonResponse(res);
    }
    if (ECU_SUB_KINDS.has(kind) && m[3]) {
      const subName = decodeURIComponent(m[3]).toUpperCase();
      const res = ecu.get(`${kind}/${subName}.json`);
      if (!res)
        return errorResponse(`${kind}/${subName} not found for ${sgbd}`, 404);
      return jsonResponse(res);
    }
  } catch (e) {
    // A missing or broken archive, not an empty job list.
    return errorResponse(e.message, 404);
  }
  return null;
}

/**
 * Every /api/ static file route, served from the archives.
 * @param {string} rel
 * @param {RealFetch} real
 * @param {RequestInit|undefined} init
 * @returns {Promise<Response>}
 */
async function routeStatic(rel, real, init) {
  const m = rel
    .split('?')[0]
    .replace(/^\/api\//, '')
    .split('/')
    .filter(Boolean);
  if (!m.length) return errorResponse('not found', 404);

  if (m[0] === 'chassis') {
    if (m.length === 1) {
      // The bare path is a directory, so name the list file.
      const inline = inlineData();
      if (inline) {
        // _SGBD counts as a chassis; only the side tables are skipped.
        return jsonResponse(
          Object.keys(inline).filter((k) => k !== '_index' && k !== '_configs')
        );
      }
      return real(`${WEB_BASE}/${WEB_API_BASE}/chassis.json`, init);
    }
    const cid = m[1];
    try {
      // The archive only when no separate config exists.
      const config = await loadChassisConfig(cid, real);
      if (config) return jsonResponse(config);
      const data = await loadChassis(cid, real);
      return jsonResponse(data.config);
    } catch (e) {
      return errorResponse(e.message, 404);
    }
  }

  // The owner index is a static file, not a route.
  if (m[0] === 'ecu-index.json') {
    const inline = inlineData();
    if (inline && inline._index) return jsonResponse(inline._index);
    return real(`${WEB_BASE}/${WEB_API_BASE}/ecu-index.json`, init);
  }

  if (m[0] === 'ecu' && m.length >= 3) {
    const served = await routeEcuFile(m[1].toLowerCase(), m, real);
    if (served) return served;
  }

  return errorResponse(`no static route for ${rel}`, 404);
}

/**
 * Install the shim over window.fetch; window.webRealFetch reaches the real files.
 */
function installWebShim() {
  const nativeFetch = window.fetch.bind(window);
  const real = packedFilesFetch(offlineAwareFetch(nativeFetch));
  window.webRealFetch = real;
  window.fetch = async (input, init) => {
    const rel = siteRelativePath(input);

    // VM bytecode and SGBD tables come from the ECU archives.
    if (
      rel.startsWith('/data/job-code/') &&
      rel !== '/data/job-code/index.json'
    ) {
      return serveEcuMember(rel, real, 'job-code.json', 'Job code');
    }
    if (rel.startsWith('/data/sgbd-tables/')) {
      return serveEcuMember(rel, real, 'sgbd-tables.json', 'SGBD tables');
    }

    if (!rel.startsWith('/api/')) return real(input, init);

    if (/^\/api\/health/.test(rel))
      return jsonResponse({ ok: true, web: true });
    if (/^\/api\/port/.test(rel)) {
      return jsonResponse({
        port: webBus.connected ? webBus.portLabel() : null,
      });
    }
    if (/^\/api\/state/.test(rel)) return routeState();

    // Write jobs pass through the VM's write gate.
    const run = /^\/api\/ecu\/([^/]+)\/run\/([^/?]+)/.exec(rel);
    if (run) return routeRun(rel, run[1], run[2]);

    return routeStatic(rel, real, init);
  };
}
