/**
 * @file Expert tree review and the only screen-side path that writes coding
 * to a car. Never skip or reorder these checks:
 *
 * 1. The user confirms every listed change.
 * 2. Refuse a layout not proven to be this ECU's (assertResolvedForWrite).
 * 3. Back up the ECU's current bytes before sending.
 * 4. Read the module back to prove the bytes landed.
 *
 * Apply edits onto a fresh read of the ECU, never onto zeros.
 */

/**
 * One module's outcome in the write results dialog.
 * @typedef {Object} WriteOutcome
 * @property {string} sgbd
 * @property {boolean} ok - written and verified
 * @property {string} [err]
 * @property {boolean} [backup] - previous coding backed up
 * @property {Uint8Array} [netto] - what the module holds after a good write
 */

/**
 * Gather the staged edits per module.
 * @param {BuiltModule[]} built
 * @param {Map<string, FunctionState>} state
 * @returns {Map<string, StagedEdit[]>} sgbd -> edits
 */
function treeStagedEdits(built, state) {
  const byMod = new Map();
  for (const m of built) {
    for (const f of m.fns) {
      const s = state.get(`${m.sgbd}:${f.name}`);
      if (!s || s.staged == null) continue;
      if (!byMod.has(m.sgbd)) byMod.set(m.sgbd, []);
      // keep the hex as is; a number round-trip would swap multi-byte values
      byMod.get(m.sgbd).push({ rule: f, hex: s.staged });
    }
  }
  return byMod;
}

/**
 * Review rows for every staged change.
 * @param {BuiltModule[]} built
 * @param {Map<string, FunctionState>} state
 * @param {(name: string) => string} label - keyword labeller
 * @returns {string[]}
 */
function treeReviewRows(built, state, label) {
  const rows = [];
  for (const m of built) {
    for (const f of m.fns) {
      const s = state.get(`${m.sgbd}:${f.name}`);
      if (!s || s.staged == null) continue;
      rows.push(
        codingReviewRow(
          label(f.name),
          `${m.sgbd}.prg · ${f.name}`,
          `0x${s.current}`,
          `0x${s.staged}`
        )
      );
    }
  }
  return rows;
}

/**
 * Write one module's staged edits: read, splice, back up, write, verify.
 * @param {BuiltModule} mod
 * @param {StagedEdit[]} edits
 * @param {Map<string, FunctionState>} state
 * @param {(text: string) => void} [onStage] - progress text
 * @param {{needBackup?: boolean}} [opts] - needBackup: send nothing unless the backup was saved
 * @returns {Promise<WriteOutcome>} never throws
 */
async function treeWriteModule(mod, edits, state, onStage, opts = {}) {
  const sgbd = mod.sgbd;
  try {
    // refuse before anything is sent
    assertResolvedForWrite(sgbd, mod.fns, mod);
    // A function kept in several places has one value per place; one staged value fits only one.
    for (const e of edits) {
      const places = mod.fns.filter((f) => f.name === e.rule.name).length;
      if (places > 1)
        return {
          sgbd,
          ok: false,
          err: `${e.rule.name} is stored in ${places} places with a value for each; it is not written from here`,
        };
    }

    // write the same way it was read
    const src = mod.source;
    if (!src || src.route !== 'script') {
      return {
        sgbd,
        ok: false,
        err:
          src && src.route === 'blob'
            ? 'This module numbers its coding blocks, and writing those is not supported yet'
            : `No way to write this module${src && src.why ? ': ' + src.why : ''}`,
      };
    }
    // refuse a block-addressed module whose blocks cannot be told apart
    const blockOk =
      !src.blocked ||
      (typeof webCodingBlockProven === 'function' &&
        (await webCodingBlockProven(src.sgbd, codingBlocks(src.cabd))));
    if (src.blocked && !blockOk) {
      return {
        sgbd,
        ok: false,
        err: 'This module numbers its coding blocks, and its own read and write jobs cannot tell them all apart on the wire; it is not written',
      };
    }
    // stop unless it is settled which of two scripts is this car's
    if (!src.decided) {
      return {
        sgbd,
        ok: false,
        err: "Could not tell which of the two coding scripts for this module is this car's",
      };
    }
    if (
      typeof webReadCoding !== 'function' ||
      typeof webWriteCoding !== 'function'
    ) {
      return { sgbd, ok: false, err: 'The coding write path is not loaded' };
    }

    // fresh read: apply edits to what the module holds now
    const fresh = await webReadCoding(src.sgbd, {
      dispatchKey: src.dispatchKey,
      cabd: src.cabd,
      fa: mod.fa || src.fa || undefined,
    });
    const nettoHex = codingNettoHex(fresh.netto);
    const CodingEncode =
      typeof window !== 'undefined' && window.CodingEncode
        ? window.CodingEncode
        : require('../../core/coding/encode.js');
    const modified = CodingEncode.spliceEdits(
      Uint8Array.from(fresh.netto),
      src.blocked && typeof codingFlatRule === 'function'
        ? edits.map((e) => ({ ...e, rule: codingFlatRule(e.rule) }))
        : edits
    );
    const modHex = codingNettoHex(modified);

    // back up before sending; without one the caller decides whether to go on
    const backup =
      typeof saveCodingBackup === 'function'
        ? saveCodingBackup(sgbd, nettoHex, {
            chassis: mod.chassisId || null,
            ci: mod.fns ? mod.fns.codingIndex : null,
            note: `pre-write (coding, ${src.sgbd} via ${src.script})`,
          })
        : null;
    if (opts.needBackup && !backup) {
      return {
        sgbd,
        ok: false,
        err:
          'nothing was written: the coding it holds now could not be saved in ' +
          'this browser (storage full or unavailable)',
      };
    }

    // only bytes that differ from `base` are written
    await webWriteCoding(src.sgbd, modHex, {
      confirmed: true,
      dispatchKey: src.dispatchKey,
      base: nettoHex,
      cabd: src.cabd,
      vin: mod.vin || undefined,
      fa: mod.fa || src.fa || undefined,
      onStage,
    });

    // what was sent becomes current; a change staged since then stays staged
    for (const e of edits) {
      const s = state.get(`${sgbd}:${e.rule.name}`);
      if (!s) continue;
      s.current = e.hex;
      if (s.staged === e.hex) s.staged = null;
    }
    return { sgbd, ok: true, backup: !!backup, netto: modified };
  } catch (err) {
    return { sgbd, ok: false, err: String(err.message || err) };
  }
}

/**
 * The results dialog body.
 * @param {WriteOutcome[]} results
 * @returns {string} HTML
 */
function treeWriteResultsHtml(results) {
  return results
    .map((r) => {
      const icon = r.ok ? '✓' : '✗';
      const msg = r.ok
        ? r.backup
          ? 'Written and verified by reading it back (previous coding backed up)'
          : 'Written and verified by reading it back — NO BACKUP SAVED'
        : `Failed: ${r.err}`;
      return (
        `<div class="cod-result-row">` +
        `<span class="cod-result-icon ${r.ok ? 'ok' : 'err'}">${icon}</span>` +
        `<span class="cod-result-sgbd mono">${esc(r.sgbd)}.prg</span>` +
        `<span class="cod-result-msg">${esc(msg)}</span></div>`
      );
    })
    .join('');
}

/**
 * Review staged changes, then write each module and report per module.
 * @param {BuiltModule[]} built
 * @param {Map<string, FunctionState>} state
 * @param {(name: string) => string} label - keyword labeller
 * @param {(results: WriteOutcome[]) => void} [after] - called once the writes are done
 * @returns {Promise<void>}
 */
async function treeReview(built, state, label, after) {
  const byMod = treeStagedEdits(built, state);
  const rows = treeReviewRows(built, state, label);

  const foot =
    `<b>Ready to write.</b> This will send the changes to the car's ECUs. ` +
    `Each module is written, then re-read to verify the write succeeded.`;

  const ok = await confirmDialog({
    title: 'Review coding changes',
    body:
      `<div class="cod-rev-list">${rows.join('')}</div>` +
      `<div class="cod-rev-foot">${foot}</div>`,
    confirmLabel: 'Write to car',
    cancelLabel: 'Cancel',
    danger: true,
  });

  if (!ok) return;

  // show which module is being written
  /** @type {WriteOutcome[]} */
  const results = [];
  const progress =
    typeof progressDialog === 'function'
      ? progressDialog({
          title: 'Writing coding',
          text: 'Starting',
          // hides the popup; the write continues
          cancelLabel: 'Hide',
        })
      : null;
  try {
    for (const [sgbd, edits] of byMod.entries()) {
      const mod = built.find((m) => m.sgbd === sgbd);
      if (!mod) continue;
      const name = mod.label || sgbd;
      results.push(
        await treeWriteModule(mod, edits, state, (text) => {
          if (progress) progress.update(`${name}: ${text}`);
        })
      );
    }
  } finally {
    if (progress) progress.close();
    // the screen shows what was written, not what was staged before
    if (typeof after === 'function') after(results);
  }

  const allOk = results.length > 0 && results.every((r) => r.ok);
  const title = allOk ? 'Coding written' : 'Write completed with errors';
  const body = `<div class="cod-result-list">${treeWriteResultsHtml(results)}</div>`;
  if (typeof messageDialog === 'function') {
    await messageDialog({ title, body, danger: !allOk });
  } else {
    await confirmDialog({
      title,
      body,
      confirmLabel: 'OK',
      cancelLabel: 'Close',
    });
  }
}

/**
 * Put what each good write left in the module into the scan's images.
 * @param {ScanCache|null} scan
 * @param {WriteOutcome[]} results
 * @returns {void}
 */
function treeKeepWritten(scan, results) {
  for (const r of results || []) {
    const image =
      r.ok && r.netto && scan && scan.images && scan.images.get(r.sgbd);
    if (image) image.bytes = r.netto;
  }
}

// Shared with the other coding screens.
if (typeof window !== 'undefined') {
  window.treeReview = treeReview;
  window.treeKeepWritten = treeKeepWritten;
}
