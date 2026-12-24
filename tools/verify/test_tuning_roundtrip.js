// Applying what an editor shows changes no byte, for every constant, table and axis of the definition library.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { El, page } = require('./lib/tuning_page');

// The library is fetched at build time; TUNING_XDF_DIR names another copy.
const DIR =
  process.env.TUNING_XDF_DIR ||
  path.join(__dirname, '../../dist-web/data/tuning/xdf');
const files = fs.existsSync(DIR)
  ? fs.readdirSync(DIR).filter((f) => /\.xdf$/i.test(f))
  : [];
if (!files.length) {
  console.log(`tuning-roundtrip: SKIPPED, no definitions in ${DIR}`);
  process.exit(0);
}

const totals = { constants: 0, tables: 0, axes: 0, unparsed: 0 };
for (const file of files) {
  const p = page();
  p.run('tnRecountChanges = () => {}'); // counts the whole image on every write
  const text = fs.readFileSync(path.join(DIR, file), 'latin1');
  const def = p.ctx.XDF.parseXdf(text);
  const image = new Uint8Array(0x100000);
  for (let i = 0; i < image.length; i++)
    image[i] = (i * 73 + (i >> 8) * 11) & 0xff;
  p.run('tnAdoptImage')(image, 'a.bin');
  p.run('tnAdoptDefinition')(def, text, file);
  const h = def.header;
  const changed = [];
  const check = (item, what) => {
    if (!Buffer.compare(p.st.bin, p.st.orig) && !p.st.history.length) return;
    changed.push(`${what} ${item.title}`);
    p.st.bin.set(p.st.orig);
    p.st.history.length = 0;
  };
  const parses = (equation) => {
    try {
      p.ctx.XDF.parseMath(equation);
      return true;
    } catch (e) {
      return false;
    }
  };
  for (const item of def.items) {
    // An item whose equation does not parse has no editor.
    const equations = item.axes
      ? item.axes.map((a) => a.mathEquation)
      : [item.mathEquation || 'X'];
    if (!equations.every(parses)) {
      totals.unparsed++;
      continue;
    }
    if (item.kind === 'constant') {
      const now = p.ctx.XDF.decodeConstant(item, image, h);
      if (now == null || !p.ctx.XDF.invertLinear(item.mathEquation)) continue;
      const box = new El();
      p.run('tnRenderEditor')(p.ed, item, box);
      const edit = box.children[box.children.length - 1];
      const dp = item.decimalpl != null ? item.decimalpl : h.defaults.sigdigits;
      edit.querySelector('.tn-num').value = p.run('fmtNum')(now, dp);
      edit.querySelector('.tn-apply').onclick();
      totals.constants++;
      check(item, 'constant');
    }
    if (item.kind === 'table') {
      p.run('tnOpenTableModal')(p.ed, item);
      const m = p.run('tnOpenTable');
      if (!m) continue;
      if (m.invertible) {
        const all = { r0: 0, r1: m.t.rows - 1, c0: 0, c1: m.t.cols - 1 };
        const tsv = p.run('tnCellsTsv')(m.t.cells, all, m.dp).text;
        m.sel.add('0,0');
        p.run('tnTablePasteTsv')(m, tsv);
        totals.tables++;
        check(item, 'table');
      }
      for (const input of m.gridWrap.querySelectorAll('.tn-axis-cell')) {
        input.onblur();
        totals.axes++;
      }
      check(item, 'axis of');
      m.close();
    }
  }
  assert.deepStrictEqual(changed.slice(0, 5), [], `${file}: ${changed.length}`);
}
console.log(
  `tuning-roundtrip: ${files.length} definitions, ${totals.constants} constants, ` +
    `${totals.tables} tables, ${totals.axes} axis points unchanged` +
    (totals.unparsed
      ? `, ${totals.unparsed} items without a usable equation`
      : '')
);
