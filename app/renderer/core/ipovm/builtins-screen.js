/**
 * @file Builtins for what the user sees: titles, menus, screens, printed
 * text, lamps and bars, message boxes and key actions.
 */

/* exported bUserboxOpen, bUserboxClose, bUserboxClear, bUserboxTextout, bClearRect, bFtextClear */

/** A unit result key. */
const IPO_UNIT_KEY_RE = /(_EINH|_EINHEIT)$/;

/** analogout's format: "<width>.<decimals>". */
const IPO_ANALOG_FMT_RE = /^(\d+)\.(\d+)$/;

/** Most decimals toFixed() accepts. */
const IPO_MAX_DECIMALS = 20;

/** Bytes per line of INPA's hexdump. */
const IPO_HEXDUMP_LINE = 16;

/** Fewest hex digits in a hexdump address. */
const IPO_HEXDUMP_ADDR_MIN = 4;

/**
 * settitle / setmenutitle.
 * @type {IpoBuiltin}
 */
function bSetTitle(vm, stack) {
  if (stack.length) vm.out.title = asStr(stack[0]);
}

/**
 * setitem(nr, caption[, shown]): a menu item declared by call.
 * @type {IpoBuiltin}
 */
function bSetitem(vm, stack) {
  const ints = allInts(stack);
  const nr = ints.length ? ints[0] : null;
  const cap = stack.find(isPlainStr);
  const on = ints.length > 1 ? ints[ints.length - 1] : null;
  if (nr != null) vm.out.items.push({ nr, label: cap, on, fromSetitem: true });
}

/**
 * setmenu(&menu): switch to a menu.
 * @type {IpoBuiltin}
 */
function bSetmenu(vm, stack, item) {
  const ref = stack.find(isRef);
  const tgt = vm.target(ref, 'menu');
  if (tgt) {
    vm.out.menu = tgt;
    if (item) item.menu = tgt;
  }
}

/**
 * setscreen(&screen, frequent): set the screen; `frequent` re-runs it on a timer.
 * @type {IpoBuiltin}
 */
function bSetscreen(vm, stack, item) {
  const ref = stack.find(isRef);
  const tgt = vm.target(ref, 'screen');
  if (tgt) {
    vm.out.screen = tgt;
    if (item) item.screen = tgt;
    const flags = stack.filter((x) => isPlainInt(x) || typeof x === 'boolean');
    vm.out.screenFrequent = flags.length ? !!flags[flags.length - 1] : false;
  }
}

/**
 * The line the next element lands on.
 * @param {IpoVm} vm
 * @returns {IpoLine}
 */
function currentLine(vm) {
  if (!vm.out.lines.length) vm.out.lines.push({ label: null, elements: [] });
  return vm.out.lines[vm.out.lines.length - 1];
}

/**
 * userboxopen(x, y, w, title): open the progress window.
 * @type {IpoBuiltin}
 */
function bUserboxOpen(vm, stack) {
  const strs = stack.filter((x) => isPlainStr(x) || isBound(x)).map(asStr);
  vm.userbox = { title: strs.find((s) => s.trim()) || '', lines: [] };
  if (vm.onUserbox) vm.onUserbox(vm.userbox);
}

/**
 * userboxclose().
 * @type {IpoBuiltin}
 */
function bUserboxClose(vm) {
  vm.userbox = null;
  if (vm.onUserbox) vm.onUserbox(null);
}

/**
 * userboxclear(): empty the progress window.
 * @type {IpoBuiltin}
 */
function bUserboxClear(vm) {
  if (!vm.userbox) return;
  vm.userbox.lines = [];
  if (vm.onUserbox) vm.onUserbox(vm.userbox);
}

/**
 * The foreground/background colours: the last two integer arguments.
 * @param {IpoValue[]} stack
 * @returns {{fg: number, bk: number}|null}
 */
function ipoColorArgs(stack) {
  const n = allInts(stack);
  if (n.length < 2) return null;
  return { fg: n[n.length - 2], bk: n[n.length - 1] };
}

/**
 * setcolor(FgColor, BkColor): colour for text printed after it.
 * @type {IpoBuiltin}
 */
function bSetcolor(vm, stack) {
  const c = ipoColorArgs(stack);
  if (c) vm.out.color = c;
}

/**
 * userboxsetcolor(BoxNum, FgColor, BkColor): the progress window's colours.
 * @type {IpoBuiltin}
 */
function bUserboxSetcolor(vm, stack) {
  const c = ipoColorArgs(stack);
  if (c && vm.userbox) vm.userbox.color = c;
}

/**
 * userboxftextout(text, row, col): a progress-window line, also printed.
 * @type {IpoBuiltin}
 */
function bUserboxTextout(vm, stack) {
  if (vm.userbox) {
    const t = firstText(stack);
    if (t != null && String(asStr(t)).trim()) {
      vm.userbox.lines.push(asStr(t));
      if (vm.onUserbox) vm.onUserbox(vm.userbox);
    }
  }
  bTextout(vm, stack);
}

/**
 * Blank a screen area and drop what was printed in it.
 * @param {IpoVm} vm
 * @param {{row: number, col: number, h: number, w: number}} rect
 */
function ipoClearRect(vm, rect) {
  vm.out.clears.push(rect);
  const inside = (el) =>
    el.row != null &&
    el.col != null &&
    el.row >= rect.row &&
    el.row < rect.row + rect.h &&
    el.col >= rect.col &&
    el.col < rect.col + rect.w;
  for (const ln of vm.out.lines) {
    if (ln.elements) ln.elements = ln.elements.filter((el) => !inside(el));
  }
}

/**
 * clearrect(row, col, height, width): blank a rectangle of the screen.
 * @type {IpoBuiltin}
 */
function bClearRect(vm, stack) {
  const n = allInts(stack);
  if (n.length < 4) return;
  ipoClearRect(vm, {
    row: n[0],
    col: n[1],
    h: Math.max(0, n[2]),
    w: Math.max(0, n[3]),
  });
}

/**
 * ftextclear(text, row, col, size, attr): erase text printed at that place.
 * @type {IpoBuiltin}
 */
function bFtextClear(vm, stack) {
  const t = firstText(stack);
  const n = allInts(stack);
  if (n.length < 2) return;
  const len = t == null ? 1 : Math.max(1, asStr(t).length);
  ipoClearRect(vm, { row: n[0], col: n[1], h: 1, w: len });
}

/**
 * ftextout(text, row, col): print a literal or a result value; a unit joins
 * its value.
 * @type {IpoBuiltin}
 */
function bTextout(vm, stack) {
  if (vm.onText) {
    const t = firstText(stack);
    if (t != null && String(t).trim()) vm.onText(asStr(t));
  }
  let key = null,
    also = [],
    liveText = null;
  for (const x of stack) {
    if (isBound(x) && x.key) {
      key = x.key;
      also = (x.extra || []).filter((k) => k !== key);
      liveText = x.s;
      break;
    }
    const sl = isBound(x) ? x.slot : isSlot(x) ? x : null;
    if (sl != null) {
      key = vm.bindKey(sl.sc, sl.n);
      if (key) break;
    }
  }
  const lit = firstStr(stack);
  if (key == null && lit == null) return;
  const ints = allInts(stack);
  const line = currentLine(vm);
  if (key && IPO_UNIT_KEY_RE.test(key.toUpperCase())) {
    for (let e = line.elements.length - 1; e >= 0; e--) {
      const el = line.elements[e];
      if (
        el.key &&
        baseKey(el.key) === baseKey(key) &&
        !IPO_UNIT_KEY_RE.test(el.key.toUpperCase())
      ) {
        el.unit = key;
        return;
      }
    }
  }
  /** @type {IpoElement} */
  let el;
  if (key) {
    el = { t: 'value', key };
    if (vm.wireJobs && liveText != null && liveText !== '') el.s = liveText;
    if (also.length) el.also = also;
    const amap = stack.map((x) => (isBound(x) ? x.amap : null)).find((m) => m);
    if (amap) el.map = amap;
  } else {
    el = { t: 'text', s: lit };
  }
  if (ints.length >= 2) {
    el.row = ints[0];
    el.col = ints[1];
  }
  if (vm.wireJobs && vm.out.color) el.color = vm.out.color;
  line.elements.push(el);
}

/**
 * Hexdump lines: address then 16 bytes each.
 * @param {string} startAdr - e.g. "0x1000"
 * @param {number[]} bytes
 * @returns {string[]}
 */
function ipoHexdumpLines(startAdr, bytes) {
  const digits = String(startAdr || '')
    .trim()
    .replace(/^0x/i, '');
  const base = /^[0-9a-f]+$/i.test(digits) ? parseInt(digits, 16) : 0;
  const width = Math.max(IPO_HEXDUMP_ADDR_MIN, digits.length);
  const out = [];
  for (let i = 0; i < bytes.length; i += IPO_HEXDUMP_LINE) {
    const addr = (base + i).toString(16).toUpperCase().padStart(width, '0');
    const hex = bytes
      .slice(i, i + IPO_HEXDUMP_LINE)
      .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'));
    out.push(`${addr}  ${hex.join(' ')}`);
  }
  return out;
}

/**
 * hexdump(StartAdr, numbytes, row, col): print the last binary result as hex.
 * Live only.
 * @type {IpoBuiltin}
 */
function bHexdump(vm, stack) {
  if (!vm.wireJobs) return;
  const key = vm._pendingBinary;
  if (!key || !vm.host || typeof vm.host.raw !== 'function') return;
  const set = vm._pendingBinarySet;
  const hex = ipoBinaryHex(
    vm.host.raw(key, { set: set == null ? undefined : set })
  );
  if (!hex) return;
  let bytes = (hex.match(/[0-9A-F]{2}/g) || []).map((h) => parseInt(h, 16));
  const args = valueArgs(stack);
  const count = args.length > 1 ? Math.trunc(num(args[1])) : bytes.length;
  if (count > 0) bytes = bytes.slice(0, count);
  const row = args.length > 2 ? Math.trunc(num(args[2])) : 0;
  const col = args.length > 3 ? Math.trunc(num(args[3])) : 0;
  const startAdr = args.length ? asStr(args[0]) : '';
  ipoHexdumpLines(startAdr, bytes).forEach((text, i) =>
    bTextout(vm, [text, row + i, col])
  );
}

/**
 * Add a lamp or bar element to the current line.
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack
 * @param {'analog'|'digital'} kind
 * @returns {IpoElement}
 */
function drawField(vm, stack, kind) {
  const ints = allInts(stack);
  const strs = allStrs(stack);
  /** @type {IpoElement} */
  const el = { t: kind === 'analog' ? 'gauge' : 'lamp' };
  if (ints.length >= 2) {
    el.row = ints[0];
    el.col = ints[1];
  }
  if (vm.wireJobs && stack.length >= 3) {
    const isInt = (x) => isPlainInt(x) && typeof x !== 'boolean';
    if (isInt(stack[1]) && isInt(stack[2])) {
      el.row = stack[1];
      el.col = stack[2];
    }
  }
  let key = keyed(stack);
  if (key == null) {
    let sl = null;
    for (const x of stack)
      if (isBound(x) && x.slot) {
        sl = x.slot;
        break;
      }
    if (sl == null) sl = stack.find(isSlot) || null;
    if (sl != null) key = vm.bindKey(sl.sc, sl.n);
  }
  if (key) el.key = key;
  if (kind === 'digital' && strs.length >= 2) {
    el.on = strs[strs.length - 2].trim();
    el.off = strs[strs.length - 1].trim();
  }
  if (vm.wireJobs && stack.length) {
    const v = stack[0];
    const n = isBound(v)
      ? parseFloat(v.s)
      : isFloat(v)
        ? v.v
        : typeof v === 'number' || typeof v === 'boolean'
          ? Number(v)
          : NaN;
    if (kind === 'digital') {
      const on = !Number.isNaN(n) ? n !== 0 : isBound(v) && !!v.s.trim();
      el.s = on ? (el.on != null ? el.on : '1') : el.off != null ? el.off : '0';
    } else {
      el.s = Number.isNaN(n) ? (isBound(v) ? v.s : '') : String(n);
    }
  }
  currentLine(vm).elements.push(el);
  return el;
}

/**
 * analogout(val, row, col, min, max, minvalid, maxvalid, fmt): a bar.
 * @type {IpoBuiltin}
 */
function bAnalogout(vm, stack) {
  const el = drawField(vm, stack, 'analog');
  const nums = stack
    .slice(3)
    .filter(
      (x) => isFloat(x) || (typeof x === 'number' && typeof x !== 'boolean')
    )
    .map(num);
  if (nums.length >= 2) {
    el.min = nums[0];
    el.max = nums[1];
  }
  if (nums.length >= 4) {
    el.warnLo = nums[2];
    el.warnHi = nums[3];
  }
  const fmt = stack.find(
    (x) => (isPlainStr(x) || isBound(x)) && asStr(x).trim()
  );
  if (fmt) el.fmt = asStr(fmt).trim();
  // the format is the last plain string; the first may be the reading
  if (vm.wireJobs && el.s != null) {
    let fmtStr = null;
    for (let k = stack.length - 1; k >= 0; k--) {
      if (isPlainStr(stack[k]) && stack[k].trim()) {
        fmtStr = stack[k].trim();
        break;
      }
    }
    const m = fmtStr ? IPO_ANALOG_FMT_RE.exec(fmtStr) : null;
    const n = Number(el.s);
    if (m && !Number.isNaN(n)) {
      const digits = Math.max(0, Math.min(IPO_MAX_DECIMALS, Number(m[2])));
      el.s = n.toFixed(digits);
    }
  }
}

/**
 * multianalogout: several analogouts, each ended by its format string.
 * @type {IpoBuiltin}
 */
function bMultiAnalogout(vm, stack) {
  let group = [],
    drawn = 0;
  for (const x of stack) {
    group.push(x);
    if (isPlainStr(x) && x.trim()) {
      bAnalogout(vm, group);
      drawn += 1;
      group = [];
    }
  }
  if (!drawn) bAnalogout(vm, stack);
}

/**
 * digitalout(val, row, col, TrueText, FalseText): a lamp.
 * @type {IpoBuiltin}
 */
function bDigitalout(vm, stack) {
  drawField(vm, stack, 'digital');
}

/**
 * messagebox(title, body).
 * @type {IpoBuiltin}
 */
function bMessage(vm, stack, item) {
  const strs = stack.filter((x) => isPlainStr(x) || isBound(x)).map(asStr);
  if (vm.onText && strs.length) vm.onText(strs.join(' — '));
  if (strs.length) {
    vm.out.messages.push({
      title: strs[0],
      body: strs.length > 1 ? strs[1] : null,
    });
    if (item) (item.messages = item.messages || []).push(strs[0]);
  }
}

/**
 * select(): the item is the Select key.
 * @type {IpoBuiltin}
 */
function bSelect(vm, stack, item) {
  if (item && !item.action) item.action = 'select';
}

/**
 * deselect(): the item is the Deselect key.
 * @type {IpoBuiltin}
 */
function bDeselect(vm, stack, item) {
  if (item && !item.action) item.action = 'deselect';
  if (vm.wireJobs) vm.out.deselect = true;
}

/**
 * exit(): the script ends itself.
 * @type {IpoBuiltin}
 */
function bExit(vm, stack, item) {
  if (item) item.action = 'exit';
  vm.out.exit = true;
}

/**
 * blankscreen: the next paint starts from an empty grid.
 * @type {IpoBuiltin}
 */
function bBlankscreen(vm) {
  vm.out.blank = true;
  vm.out.lines = [];
}

/**
 * printscreen: the item is the Print key.
 * @type {IpoBuiltin}
 */
function bPrint(vm, stack, item) {
  if (item) item.action = 'printscreen';
}

/**
 * scriptchange(name): hand over to another script.
 * @type {IpoBuiltin}
 */
function bScriptchange(vm, stack, item) {
  const name = firstText(stack);
  if (name != null && asStr(name)) vm.out.scriptChange = asStr(name);
  if (item) item.appTool = true;
}

/**
 * callwin: an external program; the item is an app-side tool.
 * @type {IpoBuiltin}
 */
function bCallwin(vm, stack, item) {
  if (item) item.appTool = true;
}

/**
 * viewclose(): close the file viewer.
 * @type {IpoBuiltin}
 */
function bViewclose(vm) {
  if (!vm.wireJobs) return;
  vm.out.view = null;
  vm.out.viewClose = true;
}

/**
 * A builtin with no effect.
 * @type {IpoBuiltin}
 */
function bNoop() {}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    bSetTitle,
    bSetitem,
    bSetmenu,
    bSetscreen,
    bTextout,
    ipoHexdumpLines,
    bHexdump,
    bSetcolor,
    bUserboxSetcolor,
    bViewclose,
    drawField,
    bAnalogout,
    bMultiAnalogout,
    bDigitalout,
    bMessage,
    bSelect,
    bDeselect,
    bExit,
    bBlankscreen,
    bPrint,
    bScriptchange,
    bCallwin,
    bNoop,
  };
}
