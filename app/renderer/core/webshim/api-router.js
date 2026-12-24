/**
 * @file The fetch shim, installed over window.fetch: answers /api/* locally
 * (static routes from the chassis archives, job runs through the VM) and sends
 * file reads through the packs or the offline folder when there is one.
 */
/* exported WEB_API_BASE, WEB_BASE, installWebShim */

/** The static API directory (written by tools/web_export.py). */
const WEB_API_BASE = 'api';

/** The path this site is served from; '' at a domain root. */
const WEB_BASE = (
  typeof location !== 'undefined'
    ? (typeof document !== 'undefined' && document.baseURI
        ? new URL(document.baseURI).pathname
        : location.pathname
      ).replace(/\/[^/]*$/, '')
    : ''
).replace(/\/$/, '');

/**
 * One chassis's config and ECUs, from its archive or the ECU packs.
 * @typedef {object} ChassisData
 * @property {any} config - Its config.json.
 * @property {Map<string, Uint8Array|number>} ecuZips - sgbd (lowercased) ->
 *   .ecu bytes, or the ECU's number in the packs' index.
 * @property {EcuPacks} [packs] - The packs those numbers are in.
 */

/**
 * The ECU packs of a build that has them.
 * @typedef {object} EcuPacks
 * @property {{packs: string[], raw: number[], ecus: number[][],
 *   chassis: Record<string, {config: number[], ecus: Record<string, number>}>}} index
 *   - api/ecu-packs/index.json: each ECU as [pack, offset, length, crc32].
 * @property {{member: (name: string, rawLength: number, at: number[]) =>
 *   Promise<Uint8Array>}} read - The pack reader (core/packs.js).
 */

/**
 * Loaded chassis by id.
 * @type {Map<string, ChassisData>}
 */
const CHASSIS_CACHE = new Map();

/**
 * Chassis being loaded, by id, so callers at the same time share one download.
 * @type {Map<string, Promise<ChassisData>>}
 */
const CHASSIS_LOADING = new Map();

/** The sgbd -> chassis index, fetched once. @type {Promise<Record<string,string>|null>|null} */
let ECU_INDEX_LOADING = null;

/** The ECU packs, looked for once. @type {Promise<EcuPacks|null>|null} */
let ECU_PACKS_LOADING = null;

/**
 * Cache of parsed ECU files: sgbd (lowercased) -> Map(filename -> content).
 * @type {Map<string, Map<string, any>>}
 */
const ECU_CACHE = new Map();

/**
 * A fetch that reaches the file rather than the shim's answer.
 * @callback RealFetch
 * @param {RequestInfo|string} input - The URL.
 * @param {RequestInit} [init] - Fetch options.
 * @returns {Promise<Response>}
 */

/**
 * The ECU packs of an offline build, or null when it has none and the
 * .chassis archives are used.
 * @param {RealFetch} realFetch - The unshimmed fetch.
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
 * @param {EcuPacks} packs - The packs.
 * @param {number[]} at - [pack, offset, length, crc32].
 * @returns {Promise<Uint8Array>}
 * @throws {Error} When the pack cannot be read or the member does not check.
 */
function ecuPackMember(packs, at) {
  const { index } = packs;
  return packs.read.member(index.packs[at[0]], index.raw[at[0]], at.slice(1));
}

/**
 * Load and unpack a chassis archive.
 * @param {string} chassisId - The chassis id (any case).
 * @param {RealFetch} realFetch - The unshimmed fetch.
 * @returns {Promise<ChassisData>}
 * @throws {Error} When the archive cannot be fetched.
 */
async function loadChassis(chassisId, realFetch) {
  const upperId = chassisId.toUpperCase();
  if (CHASSIS_CACHE.has(upperId)) return CHASSIS_CACHE.get(upperId);
  if (CHASSIS_LOADING.has(upperId)) return CHASSIS_LOADING.get(upperId);

  const fileUrl = `${WEB_BASE}/api/chassis/${upperId}.chassis`;
  const loading = (async () => {
    // packed ECUs: only the car's list is read here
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
 * Unpack one .chassis archive and remember it.
 * @param {string} upperId - The chassis id, upper-cased.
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
 * Every chassis config by id, loaded once; null when the build has no such file.
 * @type {Promise<Record<string, any>|null>|null}
 */
let chassisConfigsP = null;

/**
 * A chassis config without downloading its archive.
 * @param {string} chassisId - The chassis id (any case).
 * @param {RealFetch} realFetch - The unshimmed fetch.
 * @returns {Promise<any|null>} The config, or null when only the archive has it.
 */
async function loadChassisConfig(chassisId, realFetch) {
  const upperId = chassisId.toUpperCase();
  const cached = CHASSIS_CACHE.get(upperId);
  if (cached) return cached.config;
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
 * Which chassis archive holds each SGBD, loaded once.
 * @param {RealFetch} realFetch - The unshimmed fetch.
 * @returns {Promise<Record<string, string>|null>}
 */
async function loadEcuIndex(realFetch) {
  if (!ECU_INDEX_LOADING)
    ECU_INDEX_LOADING = realFetch(`${WEB_BASE}/${WEB_API_BASE}/ecu-index.json`)
      .then((r) => r.json())
      .catch(() => {
        ECU_INDEX_LOADING = null; // a failed fetch may be retried
        return null;
      });
  return ECU_INDEX_LOADING;
}

/**
 * Load one ECU's files, fetching the chassis archive that has it if needed.
 * @param {string} sgbd - The SGBD name (any case).
 * @param {RealFetch} realFetch - The unshimmed fetch.
 * @returns {Promise<Map<string, any>>} filename -> parsed JSON or text.
 * @throws {Error} When no archive holds the SGBD, or fflate is absent.
 */
async function loadEcu(sgbd, realFetch) {
  const lowerSgbd = sgbd.toLowerCase();
  if (ECU_CACHE.has(lowerSgbd)) return ECU_CACHE.get(lowerSgbd);

  // Search cached chassis first
  let ecuZipBytes = null;
  let from = null;
  for (const chassisData of CHASSIS_CACHE.values()) {
    if (chassisData.ecuZips.has(lowerSgbd)) {
      ecuZipBytes = chassisData.ecuZips.get(lowerSgbd);
      from = chassisData;
      break;
    }
  }

  // not in a loaded chassis: load the one that has it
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
  // packed: the map holds the ECU's number in the index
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
 * @param {any} body - Serialised as JSON.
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
 * @param {string} msg - The error text.
 * @param {number} [status] - HTTP status (503 by default).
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
 * @param {string} rel - The site-relative path (query allowed).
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
 * A fetch that reads this site's files from the picked offline folder when
 * there is one.
 * @param {RealFetch} nativeFetch - The browser's own fetch, bound to window.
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
      // another host's URL still goes to the network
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
 * A fetch that reads this site's data files out of an offline build's packs
 * (scripts/build/pack_offline.py). A file that was gzipped comes back gzipped;
 * anything not packed goes to `inner`.
 * @param {RealFetch} inner - The fetch that reaches the files.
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
    // this site's own files only
    const here = typeof location !== 'undefined' ? `${location.origin}/` : '';
    if (/^https?:\/\//i.test(url) && !(here && url.startsWith(here)))
      return inner(input, init);
    const rel = siteRelativePath(url.replace(/^file:\/\/[^/]*/, ''))
      .split(/[?#]/)[0]
      .slice(1);
    if (!rel.startsWith('data/') || rel.includes('/packs/'))
      return inner(input, init);
    // the parts catalogue has packs of its own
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
      // fail rather than answer with the wrong bytes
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
 * @param {RequestInfo|string} input - What fetch was given.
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
 * Serve one file out of an ECU's archive, for data/job-code/* and
 * data/sgbd-tables/*.
 * @param {string} rel - The requested path.
 * @param {RealFetch} real - The unshimmed fetch.
 * @param {string} file - The archive member, e.g. 'job-code.json'.
 * @param {string} what - The label for the 404 ('Job code', 'SGBD tables').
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
 * /api/state: battery and ignition, from the cable's modem lines.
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
      /* adapter went away; report disconnected below */
    }
  }
  return jsonResponse({
    battery: null,
    ignition: null,
    connected: webBus.connected,
    detail: webBus.connected ? null : 'no cable connected',
  });
}

/**
 * /api/ecu/<sgbd>/run/<job>?arg=...: run the job in the VM over the bus.
 * `system` in the answer is EDIABAS's result set 0 (OBJECT, VARIANTE, ...),
 * which scripts read to see which ECU file is loaded.
 * @param {string} rel - The requested path with its query.
 * @param {string} sgbdRaw - The SGBD from the path, still URL-encoded.
 * @param {string} jobRaw - The job name from the path, still URL-encoded.
 * @returns {Promise<Response>}
 */
async function routeRun(rel, sgbdRaw, jobRaw) {
  const q = new URLSearchParams(rel.split('?')[1] || '');
  const arg = q.get('arg');
  let sgbd;
  let job;
  try {
    sgbd = decodeURIComponent(sgbdRaw);
    job = decodeURIComponent(jobRaw);
  } catch {
    return errorResponse(`${sgbdRaw}/${jobRaw} is not a job name`, 400);
  }
  // OBJECT is what the caller asked for, VARIANTE what answered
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
    // a group SGBD runs the job on the variant that answers
    const isGroup = await webIsGroup(sgbd);
    let variant = null;
    // Hold the bus lock across the variant probe, the session switch and the
    // job, so another job cannot send in between or end this session halfway.
    const r = await withBusLock(async () => {
      const exchange = (out, comm) => webBusRawExchange(out, comm);
      if (isGroup) {
        variant = await webResolveVariant(sgbd, exchange);
        if (!variant) return null;
      }
      await switchSession(variant || sgbd, exchange);
      return webRunJob(variant || sgbd, job, arg, { exchange });
    });
    if (!r) {
      apiTrace.add({ sgbd, job, arg, error: 'no module answered' });
      return errorResponse(`${sgbd}: no module answered on the wire`);
    }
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
      // each set's result formats (APIFORMAT_*), where the job gave them
      types: r.sets.map((set) => set.$types || {}),
      system: systemSet(r.sets, variant),
    });
  } catch (e) {
    apiTrace.add({ sgbd, job, arg, error: e.message });
    // a wire error prints the recent telegrams
    if (e && e.ifh) busTrace.dumpRecent(`${e.ifh} on ${sgbd}/${jobRaw}`);
    return errorResponse(e.message);
  }
}

/**
 * The per-ECU files served from the archive. 'ipoexec' is the runnable script;
 * an ECU may lack it.
 */
const ECU_FILE_KINDS = new Set([
  'jobs',
  'ir',
  'tables',
  'ipoexec',
  // the decoded screens, with each gauge's allowed range
  'screens',
]);
/** The per-ECU kinds that take a sub-name: results/<JOB>, arguments/<JOB>, table/<NAME>. */
const ECU_SUB_KINDS = new Set(['results', 'arguments', 'table']);

/**
 * /api/ecu/<sgbd>/<kind>[/<name>]: one file from the ECU's archive.
 * @param {string} sgbd - The SGBD (lowercased).
 * @param {string[]} m - The path segments after /api/.
 * @param {RealFetch} real - The unshimmed fetch.
 * @returns {Promise<Response|null>} null when the kind is unknown.
 */
async function routeEcuFile(sgbd, m, real) {
  const kind = m[2];
  try {
    const ecu = await loadEcu(sgbd, real);
    // the ECU's own config record (label, section, group)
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
    // the archive did not load; do not answer as an ECU without jobs
    return errorResponse(e.message, 404);
  }
  return null;
}

/**
 * The static /api/ routes, served from the archives. The query is ignored.
 * @param {string} rel - The requested path.
 * @param {RealFetch} real - The unshimmed fetch.
 * @param {RequestInit|undefined} init - The caller's fetch options.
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
      // name the file: the bare path is a directory
      return real(`${WEB_BASE}/${WEB_API_BASE}/chassis.json`, init);
    }
    const cid = m[1];
    try {
      // the archive is only downloaded when there is no separate config
      const config = await loadChassisConfig(cid, real);
      if (config) return jsonResponse(config);
      const data = await loadChassis(cid, real);
      return jsonResponse(data.config);
    } catch (e) {
      return errorResponse(e.message, 404);
    }
  }

  // a static file; loadEcu needs the real one, not an error body
  if (m[0] === 'ecu-index.json') {
    return real(`${WEB_BASE}/${WEB_API_BASE}/ecu-index.json`, init);
  }

  if (m[0] === 'ecu' && m.length >= 3) {
    const served = await routeEcuFile(m[1].toLowerCase(), m, real);
    if (served) return served;
  }

  return errorResponse(`no static route for ${rel}`, 404);
}

/**
 * Install the shim over window.fetch, and publish window.webRealFetch for
 * reading the file itself.
 */
function installWebShim() {
  const nativeFetch = window.fetch.bind(window);
  const real = packedFilesFetch(offlineAwareFetch(nativeFetch));
  window.webRealFetch = real;
  window.fetch = async (input, init) => {
    const rel = siteRelativePath(input);

    // files kept in the ECU archives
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

    // This route does not gate writes: webRunJob runs with allowWrites on.
    const run = /^\/api\/ecu\/([^/]+)\/run\/([^/?]+)/.exec(rel);
    if (run) return routeRun(rel, run[1], run[2]);

    return routeStatic(rel, real, init);
  };
}
