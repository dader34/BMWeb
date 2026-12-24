/**
 * @file Whole-vehicle identification sweep: names every module on the car
 * and its build. Reads only.
 */

/* exported quickIdentSweep */

/**
 * An identified module, for the report.
 * @typedef {object} IdentFound
 * @property {string} label
 * @property {string} section
 * @property {string} sgbd
 * @property {string} variant
 * @property {string|null} build
 */

/** Variant result names, first present wins. */
const IDENT_FIELDS = [
  'SG_VARIANTE',
  'VARIANTE',
  'AIF_SG_VARIANTE',
  'ID_SG_VARIANTE',
  'AIF_TYP',
  'ID_TYP',
  'HARDWARE_NUMMER',
  'ID_HW_NR',
];
/** Build number result names, first present wins. */
const IDENT_BUILD = [
  'AIF_SW_NR',
  'ID_SW_NR',
  'SOFTWARE_NUMMER',
  'AIF_DATEN_NR',
  'ID_DATEN_NR',
  'AIF_ZB_NR',
  'ID_ZB_NR',
  'BMW_NUMMER',
];

/** Max status cell length. */
const IDENT_STATUS_MAX = 40;

/**
 * The first present value among `keys` across the data sets.
 * @param {object[]|null|undefined} sets
 * @param {string[]} keys - in preference order
 * @returns {string|null} trimmed
 */
const identValue = (sets, keys) => {
  for (const s of dataSets(sets)) {
    for (const k of keys) {
      const v = s[k];
      if (v != null && String(v).trim() && !String(v).startsWith('_'))
        return String(v).trim();
    }
  }
  return null;
};

/** Identification job names. */
const IDENT_JOB_RE = /^(IDENT|IDENTIFIKATION)(_|$)/i;
/**
 * Write verbs in ident-shaped names, which isWriteJob lets through.
 * The identification sweep must never write.
 */
const IDENT_WRITE_RE = /(SCHREIBEN|_SETZEN|_WRITE|PROGRAMMIER)/i;
/**
 * Whether a job name is an identification read.
 * @param {string} n
 * @returns {boolean}
 */
const isIdentReadJob = (n) =>
  IDENT_JOB_RE.test(n) && !IDENT_WRITE_RE.test(n) && !isWriteJob(n);

/**
 * The SGBD's ident job: IDENT, else the shortest ident read job.
 * @param {string} sgbd
 * @returns {Promise<string|null>}
 */
async function identJobFor(sgbd) {
  const names = await jobNamesFor(sgbd);
  const cands = names.filter(isIdentReadJob);
  if (!cands.length) return null;
  return cands.includes('IDENT')
    ? 'IDENT'
    : cands
        .slice()
        .sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
}

/**
 * Resolve every module, then read its variant and build.
 * @param {string|null|undefined} chassisId - E46 when absent
 * @returns {Promise<void>}
 */
async function quickIdentSweep(chassisId) {
  const id = chassisId || 'E46';
  const title = 'Identification';
  if (await sweepNeedsCable(id, title, () => showSections(id))) return;
  const { out, alive, leave } = sweepScreen(
    id,
    title,
    `Identifying every module on the ${dispChassis(id)}…`
  );
  const ch = await tryApi(`/api/chassis/${id}`, null, out);
  if (!ch || !alive()) return;
  const targets = sweepPlan(ch);
  const resolve = variantResolver();

  const { rows, headEl } = sweepBar(
    out,
    `${targets.length} modules · identifying…`,
    `<button class="quick-pdf" id="quick-print" disabled>Print</button>`
  );
  let present = 0,
    absent = 0,
    unbuilt = 0,
    dupes = 0;
  /** @type {IdentFound[]} */
  const found = [];
  const seenSgbds = new Map(); // resolved sgbd -> row name
  const progress = () => {
    headEl.textContent = `${present} present · ${absent} absent`;
  };

  for (const t of targets) {
    if (!alive()) return;
    const row = addSweepRow(rows, targetLabel(t));
    const status = row.querySelector('.quick-status');
    const r = await resolveTargetSafe(t, resolve);
    if (!alive()) return;

    if (r.state === 'absent') {
      absent++;
      setRowNoResponse(row, absentLabel(t));
      progress();
      continue;
    }
    if (r.state === 'unbuilt') {
      // Present but not in this build: still identified.
      unbuilt++;
      present++;
      row.classList.add('clean');
      setRowLabel(row, r.via);
      status.textContent = `${r.via} · not in build`;
      found.push({
        label: r.via,
        section: t.section,
        sgbd: r.via,
        variant: r.via,
        build: null,
      });
      progress();
      continue;
    }

    const key = String(r.sgbd).toLowerCase();
    if (seenSgbds.has(key)) {
      dupes++;
      setRowLabel(row, r.sgbd);
      setRowNoResponse(row, `same module as ${seenSgbds.get(key)}`);
      progress();
      continue;
    }
    seenSgbds.set(key, await nameFor(t, r));
    setRowLabel(row, await nameFor(t, r), r.strict ? null : 'direct read');

    // After a strict resolve the ident job only adds build detail.
    let variant = r.strict ? r.sgbd.toUpperCase() : null;
    let build = null;
    try {
      const job = await identJobFor(r.sgbd);
      if (!alive()) return;
      if (job) {
        const d = await api(`/api/ecu/${r.sgbd}/run/${job}`, {
          method: 'POST',
        });
        variant = identValue(d.sets, IDENT_FIELDS) || variant;
        build = identValue(d.sets, IDENT_BUILD);
      } else if (!r.strict) {
        // Nothing was asked, so presence is unknown.
        setRowNoResponse(row, 'no ident job');
        progress();
        continue;
      }
    } catch (e) {
      if (!r.strict) {
        absent++;
        setRowNoResponse(row, isMissingJob(e) ? 'no ident job' : 'no response');
        progress();
        continue;
      }
      // Strict: presence is proven; only the detail is lost.
    }

    present++;
    row.classList.add('clean');
    status.textContent = [variant || r.sgbd, build]
      .filter(Boolean)
      .join(' · ')
      .slice(0, IDENT_STATUS_MAX);
    found.push({
      label: await nameFor(t, r),
      section: t.section,
      sgbd: r.sgbd,
      variant: variant || r.sgbd,
      build,
    });
    progress();
  }
  // left during the last module: leave the next screen alone
  if (!alive()) return;

  const printBtn = out.querySelector('#quick-print');
  if (printBtn) {
    printBtn.disabled = false;
    printBtn.onclick = () => printIdentReport(id, found, { present, absent });
    setActions([
      {
        key: 'Escape',
        keyLabel: 'Esc',
        label: 'Back',
        kind: 'back',
        fn: leave,
      },
      {
        key: 'p',
        keyLabel: 'P',
        label: 'Print report',
        kind: 'print',
        fn: () => printIdentReport(id, found, { present, absent }),
      },
    ]);
  }

  headEl.textContent =
    `Done · ${present} present, ${absent} absent` +
    (unbuilt ? ` · ${unbuilt} not in build` : '') +
    (dupes ? ` · ${dupes} duplicate address${dupes === 1 ? '' : 'es'}` : '');
  sbLeft.textContent = `identification · ${present} present`;
}
