/**
 * @file INPA's binary-structure builtins and the DLL calls scripts make
 * (sprintf, save-as dialog). Live runs only.
 */

/** The builtin names a live run answers here. */
const IPO_STRUCT_FNS = new Set([
  'CreateStructure',
  'SetStructureMode',
  'StructureByte',
  'StructureInt',
  'StructureLong',
  'StructureString',
]);

/** Byte width per structure accessor. */
const IPO_STRUCT_WIDTH = {
  StructureByte: 1,
  StructureInt: 2,
  StructureLong: 4,
};

/** SetStructureMode: 0 writes into the buffer, 1 reads out of it. */
const IPO_STRUCT_WRITE = 0;

/** Default CreateStructure buffer size. */
const IPO_STRUCT_DEFAULT_SIZE = 1024;

/**
 * A structure the VM owns, behind a numeric handle.
 * @typedef {object} IpoStructure
 * @property {Uint8Array} buf
 * @property {number} mode - creation mode; the active mode is VM-wide
 */

/**
 * A string's CP1252 bytes, the encoding job results arrive in.
 * @param {string} s
 * @returns {number[]}
 */
function ipoStringBytes(s) {
  const text = String(s || '');
  const codec =
    typeof Best2Codec !== 'undefined'
      ? Best2Codec
      : require('../bestvm/codec.js').Best2Codec;
  return Array.from(codec.strBytesCp1252(text));
}

/**
 * A structure argument as a number (0 if not finite).
 * @param {IpoValue} v
 * @returns {number}
 */
function structNum(v) {
  if (isBound(v)) v = v.s;
  if (isFloat(v)) return v.v;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The current value behind a reference.
 * @param {IpoVm} vm
 * @param {IpoRef} r
 * @returns {*}
 */
function ipoRefValue(vm, r) {
  const { n, map } = vm._refTarget(r, vm.frame);
  return map.get(n);
}

/**
 * Run a structure builtin: a byte buffer behind a nonzero handle.
 * @param {IpoVm} vm
 * @param {string} name - one of IPO_STRUCT_FNS
 * @param {IpoValue[]} stack
 * @returns {void}
 */
function ipoStructureCall(vm, name, stack) {
  if (!vm.structs) vm.structs = new Map();
  const refs = stack.filter(isRef);
  const nums = stack
    .map((x) => (isPlainInt(x) ? x : isFloat(x) ? x.v : null))
    .filter((x) => x != null);
  if (name === 'CreateStructure') {
    const size = nums.length ? Math.max(1, nums[0]) : IPO_STRUCT_DEFAULT_SIZE;
    const h = vm.structs.size + 1;
    vm.structs.set(h, { buf: new Uint8Array(size), mode: IPO_STRUCT_WRITE });
    storeOut(vm, stack, h);
    return;
  }
  if (name === 'SetStructureMode') {
    vm._structMode = nums.length ? nums[0] : IPO_STRUCT_WRITE;
    return;
  }
  const handle = structNum(
    stack.find((x) => !isRef(x) && (isPlainInt(x) || isBound(x)))
  );
  const st = vm.structs.get(handle);
  if (!st) return;
  const off = nums.length > 1 ? nums[1] : nums.length ? nums[0] : 0;
  const width = IPO_STRUCT_WIDTH[name] || 0;
  const mode = vm._structMode || IPO_STRUCT_WRITE;
  if (width) {
    if (mode === IPO_STRUCT_WRITE) {
      // the value comes by value or by reference
      const vals = valueArgs(stack);
      const v = structNum(
        refs.length
          ? ipoRefValue(vm, refs[refs.length - 1])
          : vals[vals.length - 1]
      );
      for (let i = 0; i < width; i++) {
        if (off + i < st.buf.length) st.buf[off + i] = (v >>> (8 * i)) & 0xff;
      }
    } else {
      let v = 0;
      for (let i = width - 1; i >= 0; i--) v = v * 256 + (st.buf[off + i] || 0);
      storeOut(vm, refs.slice(-1), v);
    }
    return;
  }
  // StructureString(handle, offset, length, value | &text): length 0 = to NUL
  const len = nums.length > 2 && nums[2] > 0 ? nums[2] : st.buf.length - off;
  if (mode === IPO_STRUCT_WRITE) {
    let sv = stack.find((x) => isPlainStr(x) || (isBound(x) && !isRef(x)));
    if (sv == null && refs.length) sv = ipoRefValue(vm, refs[refs.length - 1]);
    const bytes = ipoStringBytes(asStr(sv == null ? '' : sv));
    for (let i = 0; i < Math.min(len, bytes.length); i++) {
      if (off + i < st.buf.length) st.buf[off + i] = bytes[i];
    }
  } else {
    let out = '';
    for (let i = 0; i < len && off + i < st.buf.length; i++) {
      const b = st.buf[off + i];
      if (b === 0) break;
      out += String.fromCharCode(b);
    }
    storeOut(vm, refs.slice(-1), out);
  }
}

/**
 * A DLL call: a sprintf when given a '%' format, else maybe the save-as dialog.
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack
 * @returns {IpoStep|null|undefined} a 'file' pause for the dialog
 */
function ipoDllCall(vm, stack) {
  const refs = stack.filter(isRef);
  const fmtArg = stack.find(
    (x) => (isPlainStr(x) || isBound(x)) && asStr(x).includes('%')
  );
  if (!fmtArg) return ipoDllFileDialog(vm, stack, refs);
  if (!refs.length) return;
  const fmt = asStr(fmtArg);
  let value = 0;
  if (refs.length > 1) {
    const raw = ipoRefValue(vm, refs[1]);
    const n = Number(isBound(raw) ? raw.s : isFloat(raw) ? raw.v : raw);
    const st = vm.structs && vm.structs.get(n);
    if (st) {
      for (let i = 3; i >= 0; i--) value = value * 256 + (st.buf[i] || 0);
    } else if (Number.isFinite(n)) value = n;
  }
  const m = fmt.match(/%(0?)(\d*)(l?)([xXdus])/);
  let text = fmt;
  if (m) {
    const width = m[2] ? Number(m[2]) : 0;
    let body;
    if (m[4] === 'x') body = (value >>> 0).toString(16);
    else if (m[4] === 'X') body = (value >>> 0).toString(16).toUpperCase();
    else if (m[4] === 'u') body = String(value >>> 0);
    else body = String(value);
    const pad = m[1] === '0' ? '0' : ' ';
    while (body.length < width) body = pad + body;
    text = fmt.replace(m[0], body);
  }
  storeOut(vm, [refs[0]], text);
  if (refs.length > 2) storeOut(vm, [refs[refs.length - 1]], text.length);
}

/**
 * The save-as dialog (filter, &buffer, length, &rc): pause for a file picker.
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack
 * @param {IpoRef[]} refs
 * @returns {object|null} a 'file' suspension
 */
function ipoDllFileDialog(vm, stack, refs) {
  const plain = valueArgs(stack);
  const isDialog =
    refs.length === 2 &&
    plain.length === 2 &&
    (isPlainStr(plain[0]) || isBound(plain[0])) &&
    isPlainInt(plain[1]);
  if (!isDialog) return null;
  return { kind: 'file', filter: asStr(plain[0]), stack, out: vm.out };
}

/**
 * Store the picked file name and its length (0 = cancelled).
 * @param {IpoVm} vm
 * @param {IpoValue[]} stack - the paused call's arguments
 * @param {string} name - '' when cancelled
 * @returns {void}
 */
function ipoDllFileAnswer(vm, stack, name) {
  const refs = stack.filter(isRef);
  const text = name == null ? '' : String(name);
  if (refs.length < 2) return;
  storeOut(vm, [refs[0]], text);
  storeOut(vm, [refs[1]], text.length);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IPO_STRUCT_FNS,
    ipoDllFileDialog,
    ipoDllFileAnswer,
    ipoStringBytes,
    ipoStructureCall,
    ipoDllCall,
  };
}
