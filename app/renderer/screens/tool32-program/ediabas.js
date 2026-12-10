/**
 * @file Answers the EDIABAS jobs Tool32 asks for from what BMWeb knows of
 * an ECU description file: the jobs EDIABAS answers itself (the job list,
 * comments, arguments, results and tables of a file) are put together from
 * the exported description, every other job runs in BMWeb's own EDIABAS.
 */
/* exported tool32JobRunner */

/**
 * Where the answers come from. Each call may throw an Error whose message
 * starts with an EDIABAS error name (`SYS-0005: ...`).
 * @typedef {object} Tool32Backend
 * @property {(sgbd: string) => Promise<string[]|null>} jobs - Job names;
 *   null when the file is not known.
 * @property {(sgbd: string, job: string) => Promise<{name: string, type?: string, comment?: string}[]>} results
 * @property {(sgbd: string, job: string) => Promise<{name: string, type?: string, comments?: string[]}[]>} args
 * @property {(sgbd: string) => Promise<string[]>} tables
 * @property {(sgbd: string, name: string) => Promise<Array<object|string[]>|null>} table
 * @property {(sgbd: string, job: string) => Promise<string[]>} [comments]
 * @property {(sgbd: string) => Promise<object|null>} [info]
 * @property {(sgbd: string, job: string, para: string) => Promise<{sets: object[], system?: object, types?: object[]}>} run
 */

/**
 * Comment lines as numbered results: PREFIX0, PREFIX1, ...
 * @param {string} prefix
 * @param {string[]} lines
 * @returns {Object<string, string>}
 */
function tool32Numbered(prefix, lines) {
  const out = {};
  (lines || []).forEach((line, i) => {
    out[`${prefix}${i}`] = String(line);
  });
  return out;
}

/**
 * A comment as the lines EDIABAS keeps it in.
 * @param {string|string[]|undefined} c
 * @returns {string[]}
 */
function tool32Lines(c) {
  if (Array.isArray(c)) return c.map(String);
  const s = String(c || '');
  return s ? s.split(/\r?\n/) : [];
}

/**
 * The job function for `win32Api32`.
 * @param {Tool32Backend} backend
 * @returns {ApiJobFn}
 */
function tool32JobRunner(backend) {
  const notFound = (what) =>
    new Error(`SYS-0005: OBJECT FILE NOT FOUND${what}`);
  const noJob = () => new Error('SYS-0008: JOB NOT FOUND');
  /** The file's job names, or an error when BMWeb has no such file. */
  const jobsOf = async (sgbd) => {
    const jobs = await backend.jobs(sgbd);
    if (!jobs) throw notFound('');
    return jobs;
  };
  const known = async (sgbd, job) => {
    const want = job.trim().toUpperCase();
    const jobs = await jobsOf(sgbd);
    const name = jobs.find((j) => j.toUpperCase() === want);
    if (!name) throw noJob();
    return name;
  };
  const own = {
    _JOBS: async (sgbd) => ({
      sets: (await jobsOf(sgbd)).map((name) => ({ JOBNAME: name })),
    }),
    _JOBCOMMENTS: async (sgbd, para) => {
      const job = await known(sgbd, para);
      const lines = backend.comments ? await backend.comments(sgbd, job) : [];
      return { sets: [tool32Numbered('JOBCOMMENT', lines)] };
    },
    _ARGUMENTS: async (sgbd, para) => {
      const job = await known(sgbd, para);
      return {
        sets: (await backend.args(sgbd, job)).map((a) => ({
          ARG: a.name,
          ARGTYPE: a.type || 'string',
          ...tool32Numbered('ARGCOMMENT', a.comments),
        })),
      };
    },
    _RESULTS: async (sgbd, para) => {
      const job = await known(sgbd, para);
      return {
        sets: (await backend.results(sgbd, job)).map((r) => ({
          RESULT: r.name,
          RESULTTYPE: r.type || 'string',
          ...tool32Numbered('RESULTCOMMENT', tool32Lines(r.comment)),
        })),
      };
    },
    _VERSIONINFO: async (sgbd) => {
      await jobsOf(sgbd);
      const info = (backend.info && (await backend.info(sgbd))) || {};
      return {
        sets: [
          {
            BIP_VERSION: info.bipVersion || '7.2.0',
            AUTHOR: info.author || '',
            REVISION: info.revision || '',
            FROM: info.from || '',
            PACKAGE: info.package || '',
            ORIGIN: info.origin || '',
            LANGUAGE: info.language || '',
            ...tool32Numbered('COMMENT', tool32Lines(info.comment)),
            ...tool32Numbered('ECUCOMMENT', tool32Lines(info.ecu)),
            ...tool32Numbered('USES', info.uses),
          },
        ],
      };
    },
    _TABLES: async (sgbd) => {
      await jobsOf(sgbd);
      return {
        sets: (await backend.tables(sgbd)).map((name) => ({ TABLE: name })),
      };
    },
    _TABLE: async (sgbd, para) => {
      await jobsOf(sgbd);
      const rows = await backend.table(sgbd, para.trim());
      if (!rows) throw new Error('BIP-0010: CONSTANT DATA ACCESS ERROR');
      if (!rows.length) return { sets: [] };
      // rows come as objects keyed by column, or as arrays under a header row
      const asArrays = Array.isArray(rows[0]);
      const head = asArrays ? rows[0] : Object.keys(rows[0]);
      const body = asArrays
        ? rows.slice(1)
        : rows.map((r) => head.map((h) => r[h]));
      const line = (cells) => {
        const out = {};
        head.forEach((_, i) => {
          out[`COLUMN${i}`] = String(cells[i] ?? '');
        });
        return out;
      };
      return { sets: [line(head), ...body.map(line)] };
    },
  };
  return async (call) => {
    const sgbd = call.ecu.trim().replace(/\.(prg|grp)$/i, '');
    const job = call.job.trim().toUpperCase();
    // Tool32 starts with a job on a file that cannot exist, to learn the
    // interface is alive from the error it gets back
    if (!/^[A-Z0-9_]+$/i.test(sgbd)) throw notFound('');
    const system = { OBJECT: sgbd.toLowerCase(), VARIANTE: sgbd.toUpperCase() };
    if (own[job]) return { system, ...(await own[job](sgbd, call.para)) };
    const r = await backend.run(sgbd, job, call.para);
    // each result's format, which sizes the number shown
    const types = Object.assign({}, ...(r.types || []));
    return {
      sets: r.sets || [],
      system: { ...system, ...(r.system || {}) },
      types,
    };
  };
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { tool32JobRunner, tool32Numbered, tool32Lines };
