/**
 * @file Shows and prints what changed between two scans.
 */

/* exported showGarageDiff */

/**
 * Compares two of a car's scans, by default the newest two.
 * @param {string} carId
 * @param {string} fromId - The older scan.
 * @param {string} toId - The newer scan.
 * @returns {Promise<void>}
 */
async function showGarageDiff(carId, fromId, toId) {
  const car = garageCar(carId);
  if (!car) return showGarage();
  const scans = garageScans(carId);
  if (scans.length < 2) return showGarageCar(carId);
  const to = garageScan(carId, toId) || scans[0];
  let from = garageScan(carId, fromId) || scans[1];
  // Compare only scans of the same kind.
  if (from.kind !== to.kind) {
    from = garagePrevSameKind(scans, to.id);
    if (!from) return showGarageCar(carId);
  }

  lastScreen = () => showGarageDiff(carId, from.id, to.id);
  setCrumbs([
    { label: 'Vehicles', fn: showChassis },
    { label: 'Apps', fn: showApps },
    { label: 'Garage', fn: showGarage },
    { label: garageCarLabel(car), fn: () => showGarageCar(carId) },
    { label: 'Changes' },
  ]);
  document.body.classList.add('apps-section');
  sbLeft.textContent = 'compare scans';
  view.innerHTML = head(
    'Garage',
    'What Changed',
    `${garageCarLabel(car)} · ${garageDateText(from.at)} → ${garageDateText(to.at)}`
  );

  const diff = garageDiffScans(from, to);
  const counts = garageDiffCounts(diff);
  sbRight.textContent = `${counts.added} new · ${counts.cleared} cleared`;

  view.appendChild(garageDiffPickers(carId, scans, from, to));

  const wrap = document.createElement('div');
  wrap.className = 'quick-sweep garage-diff';
  const headText =
    diff.kind === 'ident'
      ? `${counts.fields} field${counts.fields === 1 ? '' : 's'} changed`
      : `${counts.added} new · ${counts.cleared} cleared · ` +
        `${counts.same} still present`;
  wrap.innerHTML =
    `<div class="quick-bar"><div class="quick-head">${esc(headText)}</div>` +
    `<div class="quick-bar-btns"></div></div><div class="quick-rows"></div>`;
  const rowsEl = wrap.querySelector('.quick-rows');
  view.appendChild(wrap);

  const changed = diff.modules.filter((m) => m.changed);
  if (!changed.length) {
    const same = document.createElement('div');
    same.className = 'garage-empty';
    same.textContent =
      diff.kind === 'ident'
        ? 'Nothing changed: every module reports the same identification.'
        : 'Nothing changed: the same faults are stored in the same modules.';
    rowsEl.appendChild(same);
  }

  for (const m of changed)
    rowsEl.appendChild(garageDiffModuleRow(m, diff.kind));

  setActions([
    {
      key: 'p',
      label: 'Print',
      kind: 'print',
      fn: () => garagePrintDiff(car, diff, counts),
    },
    garageBackAction(() => showGarageCar(carId)),
  ]);
}

/**
 * The two scan pickers.
 * @param {string} carId
 * @param {GarageScan[]} scans - Newest first.
 * @param {GarageScan} from
 * @param {GarageScan} to
 * @returns {HTMLDivElement}
 */
function garageDiffPickers(carId, scans, from, to) {
  const box = document.createElement('div');
  box.className = 'garage-diff-pick';
  const opts = (sel) =>
    scans
      .filter((s) => s.kind === to.kind)
      .map(
        (s) =>
          `<option value="${esc(s.id)}"${s.id === sel ? ' selected' : ''}>${esc(
            `${garageDateText(s.at)} · ${s.kind === 'ident' ? 'ident' : `${s.summary.faults} faults`}`
          )}</option>`
      )
      .join('');
  box.innerHTML = `
    <label class="garage-diff-label">Compare
      <select class="garage-diff-from">${opts(from.id)}</select>
    </label>
    <span class="garage-diff-arrow">→</span>
    <label class="garage-diff-label">with
      <select class="garage-diff-to">${opts(to.id)}</select>
    </label>`;
  const f = box.querySelector('.garage-diff-from');
  const t = box.querySelector('.garage-diff-to');
  const go = () => showGarageDiff(carId, f.value, t.value);
  f.onchange = go;
  t.onchange = go;
  return box;
}

/**
 * One module's row with its changes under it.
 * @param {GarageDiffModule} m
 * @param {string} kind - 'faults' or 'ident'
 * @returns {DocumentFragment}
 */
function garageDiffModuleRow(m, kind) {
  const frag = document.createDocumentFragment();
  const row = document.createElement('div');
  row.className = 'quick-row ' + (m.added.length ? 'has-faults' : 'clean');
  const bits = [];
  if (m.added.length) bits.push(`${m.added.length} new`);
  if (m.cleared.length) bits.push(`${m.cleared.length} cleared`);
  if (m.fields.length) bits.push(`${m.fields.length} changed`);
  if (m.same.length) bits.push(`${m.same.length} unchanged`);
  row.innerHTML = `
    <span class="quick-ecu" title="${esc(m.sgbd)}">${esc(
      typeof ipoText === 'function' ? ipoText(m.label) : m.label
    )}</span>
    <span class="quick-status">${esc(bits.join(' · '))}</span>`;
  frag.appendChild(row);

  const detail = document.createElement('div');
  detail.className = 'quick-detail';
  const parts = [];
  if (kind === 'ident') {
    for (const f of m.fields)
      parts.push(
        garageDiffLine('changed', f.label, `${f.from || '—'} → ${f.to || '—'}`)
      );
  } else {
    for (const c of m.added) parts.push(garageDiffFault('new', c, m.sgbd));
    for (const c of m.cleared)
      parts.push(garageDiffFault('cleared', c, m.sgbd));
    for (const c of m.same) parts.push(garageDiffFault('unchanged', c, m.sgbd));
  }
  if (parts.length) {
    detail.innerHTML = parts.join('');
    frag.appendChild(detail);
  }
  return frag;
}

/**
 * One fault as a badged detail row with its freeze frame.
 * @param {'new'|'cleared'|'unchanged'} state
 * @param {object} code - The fault.
 * @param {string} sgbd
 * @returns {string} markup
 */
function garageDiffFault(state, code, sgbd) {
  const ff =
    typeof faultFields === 'function'
      ? faultFields(code, sgbd)
      : { code: '', name: '' };
  const env =
    typeof garageEnvRowHtml === 'function' ? garageEnvRowHtml(code) : '';
  return garageDiffLine(state, ff.code || '—', ff.name || '') + env;
}

/**
 * One badged detail row.
 * @param {string} state - The badge.
 * @param {string} left - Code or field name.
 * @param {string} right - Description or value change.
 * @returns {string} markup
 */
function garageDiffLine(state, left, right) {
  return (
    `<div class="quick-detail-row garage-diff-row garage-diff-${state}">` +
    `<span class="quick-detail-code">${esc(left)}</span>` +
    `<span class="quick-detail-name">${esc(right)}</span>` +
    `<span class="quick-detail-state garage-diff-badge">${esc(state)}</span>` +
    `</div>`
  );
}

/**
 * Prints the comparison.
 * @param {GarageCar} car
 * @param {GarageDiff} diff
 * @param {object} counts
 * @returns {Promise<void>}
 */
function garagePrintDiff(car, diff, counts) {
  if (typeof printDoc !== 'function') return Promise.resolve();
  const sections = [];
  const changed = diff.modules.filter((m) => m.changed);
  if (!changed.length) {
    sections.push(
      printHtml('<p class="pr-p">Nothing changed between the two reads.</p>')
    );
  }
  for (const m of changed) {
    sections.push(
      printHeading(
        `${typeof ipoText === 'function' ? ipoText(m.label) : m.label}  ·  ${m.sgbd}`
      )
    );
    if (diff.kind === 'ident') {
      sections.push({
        html: printTable(
          ['State', 'Field', 'Change'],
          m.fields.map((f) => [
            'changed',
            f.label,
            `${f.from || '—'} → ${f.to || '—'}`,
          ])
        ),
      });
      continue;
    }
    const rows = [
      ...m.added.map((c) => garageDiffPrintRow('new', c, m.sgbd)),
      ...m.cleared.map((c) => garageDiffPrintRow('cleared', c, m.sgbd)),
      ...m.same.map((c) => garageDiffPrintRow('unchanged', c, m.sgbd)),
    ];
    sections.push({
      html: printTable(['State', 'Code', 'Description', 'Freeze frame'], rows),
    });
  }
  return printDoc({
    title: garageCarLabel(car),
    subtitle: 'What changed between two reads',
    meta: [
      ['From', garageDateText(diff.from.at)],
      ['To', garageDateText(diff.to.at)],
      ['New', String(counts.added)],
      ['Cleared', String(counts.cleared)],
      ['VIN', car.vin || '—'],
    ],
    sections,
  });
}

/**
 * One fault as a printed table row.
 * @param {string} state
 * @param {object} code - The fault.
 * @param {string} sgbd
 * @returns {string[]}
 */
function garageDiffPrintRow(state, code, sgbd) {
  const ff =
    typeof faultFields === 'function'
      ? faultFields(code, sgbd)
      : { code: '', name: '' };
  // Freeze frame as text, flagged values marked (!).
  const env =
    typeof garageEnvChecks === 'function'
      ? garageEnvChecks(code)
          .map((f) => {
            const label =
              typeof envLabel === 'function' ? envLabel(f.label) : f.label;
            const value =
              typeof envValueText === 'function'
                ? envValueText(f.value, f.unit)
                : `${f.value} ${f.unit}`.trim();
            return `${label}: ${value}${f.warn ? ' (!)' : ''}`;
          })
          .join(', ')
      : '';
  return [state, ff.code || '—', ff.name || '', env];
}
