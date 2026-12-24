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
 * The CP1252 codec job results are decoded with.
 * @returns {typeof import('../bestvm/codec.js').Best2Codec}
 */
function ipoCodec() {
  return typeof Best2Codec !== 'undefined'
    ? Best2Codec
    : require('../bestvm/codec.js').Best2Codec;
}

/**
 * A string's CP1252 bytes, the encoding job results arrive in.
 * @param {string} s
 * @returns {number[]}
 */
function ipoStringBytes(s) {
  return Array.from(ipoCodec().strBytesCp1252(String(s || '')));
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
 * Run a structure builtin: a byte buffer behind a nonzero handle. Arguments
 * are taken by position: (handle, offset, value) or, for StructureString,
 * (handle, offset, length, value).
 * @param {IpoVm} vm
 * @param {string} name - one of IPO_STRUCT_FNS
 * @param {IpoValue[]} stack
 * @returns {void}
 */
function ipoStructureCall(vm, name, stack) {
  if (!vm.structs) vm.structs = new Map();
  // an argument's value, read through a reference
  const arg = (pos) => {
    const x = pos < stack.length ? stack[pos] : null;
    return isRef(x) ? ipoRefValue(vm, x) : x;
  };
  const int = (pos) => Math.trunc(structNum(arg(pos)));
  if (name === 'CreateStructure') {
    const size =
      stack.length > 1 ? Math.max(1, int(1)) : IPO_STRUCT_DEFAULT_SIZE;
    const h = vm.structs.size + 1;
    vm.structs.set(h, { buf: new Uint8Array(size), mode: IPO_STRUCT_WRITE });
    storeOut(vm, stack, h);
    return;
  }
  if (name === 'SetStructureMode') {
    vm._structMode = stack.length ? int(0) : IPO_STRUCT_WRITE;
    return;
  }
  const st = vm.structs.get(int(0));
  if (!st) return;
  const off = int(1);
  const width = IPO_STRUCT_WIDTH[name] || 0;
  const mode = vm._structMode || IPO_STRUCT_WRITE;
  const valueAt = width ? 2 : 3;
  const dest = valueAt < stack.length && isRef(stack[valueAt]);
  if (width) {
    if (mode === IPO_STRUCT_WRITE) {
      const v = structNum(arg(valueAt));
      for (let i = 0; i < width; i++) {
        if (off + i < st.buf.length) st.buf[off + i] = (v >>> (8 * i)) & 0xff;
      }
    } else if (dest) {
      let v = 0;
      for (let i = width - 1; i >= 0; i--) v = v * 256 + (st.buf[off + i] || 0);
      storeOut(vm, [stack[valueAt]], v);
    }
    return;
  }
  // length 0 = to NUL
  const len = int(2) > 0 ? int(2) : st.buf.length - off;
  if (mode === IPO_STRUCT_WRITE) {
    const bytes = ipoStringBytes(asStr(arg(valueAt)));
    for (let i = 0; i < Math.min(len, bytes.length); i++) {
      if (off + i < st.buf.length) st.buf[off + i] = bytes[i];
    }
  } else if (dest) {
    const end = Math.min(off + len, st.buf.length);
    storeOut(vm, [stack[valueAt]], ipoCodec().cstr(st.buf.subarray(off, end)));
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
    if (m[1] !== '0') body = body.padStart(width, ' ');
    else if (body[0] === '-')
      body = '-' + body.slice(1).padStart(width - 1, '0');
    else body = body.padStart(width, '0');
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
