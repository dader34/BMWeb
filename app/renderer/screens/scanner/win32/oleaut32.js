/**
 * @file oleaut32 stand-ins: BSTR strings, VARIANT copy, clear and type
 * conversion, and safe arrays, laid out in program memory as Windows does.
 */

const VT = {
  empty: 0,
  null: 1,
  i2: 2,
  i4: 3,
  r4: 4,
  r8: 5,
  cy: 6,
  date: 7,
  bstr: 8,
  dispatch: 9,
  error: 10,
  bool: 11,
  variant: 12,
  unknown: 13,
  i1: 16,
  ui1: 17,
  ui2: 18,
  ui4: 19,
  i8: 20,
  int: 22,
  uint: 23,
  array: 0x2000,
  byref: 0x4000,
};

const DISP_E_TYPEMISMATCH = 0x80020005 | 0;
const DISP_E_OVERFLOW = 0x8002000a | 0;
const DISP_E_BADINDEX = 0x8002000b | 0;
/** Largest single-precision and currency values. */
const R4_MAX = 3.4028234663852886e38;
const CY_MAX = 2 ** 63 / 10000;

/**
 * Install oleaut32 stand-ins.
 * @param {Win32Host} host
 */
function win32OleAut32(host) {
  const m = host.mem;
  const heap = host.heap;
  const dv = new DataView(m.buf);

  const bstrAlloc = (s, len) => {
    const p = heap.alloc(4 + 2 * len + 2);
    m.w32(p, 2 * len);
    if (s) m.write(p + 4, m.read(s, 2 * len));
    m.w16(p + 4 + 2 * len, 0);
    return p + 4;
  };
  const bstrFromString = (str) => {
    const p = heap.alloc(4 + 2 * str.length + 2);
    m.w32(p, 2 * str.length);
    for (let i = 0; i < str.length; i++)
      m.w16(p + 4 + 2 * i, str.charCodeAt(i));
    m.w16(p + 4 + 2 * str.length, 0);
    return p + 4;
  };
  const bstrString = (b) => {
    if (!b) return '';
    const n = (m.r32(b - 4) >>> 0) >> 1;
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(m.r16(b + 2 * i));
    return s;
  };
  const bstrFree = (b) => {
    if (b) heap.free(b - 4);
  };

  /** The JavaScript value of a variant: {vt, v}. */
  const readVar = (p) => {
    let vt = m.r16(p);
    let at = p + 8;
    if (vt & VT.byref) {
      at = m.r32(p + 8) >>> 0;
      vt &= ~VT.byref;
      if (vt === VT.variant) return readVar(at);
    }
    switch (vt) {
      case VT.empty:
      case VT.null:
        return { vt, v: null };
      case VT.i1:
        return { vt, v: (m.r8(at) << 24) >> 24 };
      case VT.ui1:
        return { vt, v: m.r8(at) };
      case VT.i2:
        return { vt, v: (m.r16(at) << 16) >> 16 };
      case VT.ui2:
        return { vt, v: m.r16(at) };
      case VT.i4:
      case VT.int:
      case VT.error:
        return { vt, v: m.r32(at) };
      case VT.ui4:
      case VT.uint:
        return { vt, v: m.r32(at) >>> 0 };
      case VT.r4:
        return { vt, v: dv.getFloat32(at, true) };
      case VT.r8:
      case VT.date:
        return { vt, v: dv.getFloat64(at, true) };
      case VT.cy:
        return { vt, v: Number(dv.getBigInt64(at, true)) / 10000 };
      case VT.i8:
        return { vt, v: Number(dv.getBigInt64(at, true)) };
      case VT.bool:
        return { vt, v: m.r16(at) ? -1 : 0 };
      case VT.bstr:
        return { vt, v: bstrString(m.r32(at) >>> 0) };
      default:
        return { vt, v: m.r32(at) >>> 0, raw: true };
    }
  };

  /** Format a number the way VarBstrFromR8 does. */
  const numText = (x) => {
    if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
    let s = x.toPrecision(15);
    if (s.includes('e')) {
      const [mant, exp] = s.split('e');
      const mm = mant.includes('.')
        ? mant.replace(/0+$/, '').replace(/\.$/, '')
        : mant;
      return `${mm}E${exp[0] === '-' ? '-' : '+'}${exp.replace(/^[+-]/, '').padStart(2, '0')}`;
    }
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  };

  const ranges = {
    [VT.i1]: [-128, 127],
    [VT.ui1]: [0, 255],
    [VT.i2]: [-32768, 32767],
    [VT.ui2]: [0, 65535],
    [VT.i4]: [-2147483648, 2147483647],
    [VT.int]: [-2147483648, 2147483647],
    [VT.ui4]: [0, 4294967295],
    [VT.uint]: [0, 4294967295],
  };

  /** Convert a value to a type; returns {ok, v} or an HRESULT. */
  const convert = (src, vt, flags) => {
    let x = src.v;
    if (src.vt === VT.null)
      return vt === VT.null ? { v: null } : DISP_E_TYPEMISMATCH;
    if (vt === VT.empty || vt === VT.null) return { v: null };
    if (vt === VT.bstr) {
      if (src.vt === VT.empty) return { v: '' };
      if (src.vt === VT.bstr) return { v: x };
      if (src.vt === VT.bool)
        return { v: flags & 2 ? (x ? 'True' : 'False') : x ? '-1' : '0' };
      if (src.vt === VT.date) {
        // whole days are signed; the time of day is always added on
        const frac = Math.abs(x % 1);
        const days = Math.trunc(x) + frac;
        const d = new Date(
          Date.UTC(1899, 11, 30) + Math.round(days * 86400000)
        );
        const st = winSystemTime(d, true);
        const date = `${st.month}/${st.day}/${st.year}`;
        if (!frac) return { v: date };
        const h12 = st.hour % 12 || 12;
        const time = `${h12}:${String(st.min).padStart(2, '0')}:${String(st.sec).padStart(2, '0')} ${st.hour < 12 ? 'AM' : 'PM'}`;
        return { v: Math.trunc(x) ? `${date} ${time}` : time };
      }
      if (src.raw) return DISP_E_TYPEMISMATCH;
      // a single-precision value has seven significant digits
      return { v: numText(src.vt === VT.r4 ? Number(x.toPrecision(7)) : x) };
    }
    if (src.vt === VT.bstr) {
      const t = x.trim();
      if (vt === VT.bool) {
        if (/^true$/i.test(t)) return { v: -1 };
        if (/^false$/i.test(t)) return { v: 0 };
      }
      const s = t.replace(/,/g, '');
      if (
        !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) &&
        !/^&H[0-9A-F]+$/i.test(s)
      )
        return DISP_E_TYPEMISMATCH;
      x = /^&H/i.test(s) ? parseInt(s.slice(2), 16) : Number(s);
    } else if (src.vt === VT.empty) x = 0;
    if (src.raw) return DISP_E_TYPEMISMATCH;
    if (vt === VT.bool) return { v: x ? -1 : 0 };
    if (vt === VT.r4 && Math.abs(x) > R4_MAX && Number.isFinite(x))
      return DISP_E_OVERFLOW;
    if (vt === VT.r4 || vt === VT.r8 || vt === VT.date) return { v: x };
    // a value that does not fit the type is refused
    if (vt === VT.cy)
      return Math.abs(x) <= CY_MAX
        ? { v: Math.round(x * 10000) / 10000 }
        : DISP_E_OVERFLOW;
    if (vt === VT.i8)
      return Math.abs(x) < 2 ** 63 ? { v: Math.round(x) } : DISP_E_OVERFLOW;
    const r = ranges[vt];
    if (!r) return DISP_E_TYPEMISMATCH;
    // banker's rounding, as the conversion functions round
    const f = Math.floor(x);
    const d = x - f;
    let n = d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
    if (n < r[0] || n > r[1]) return DISP_E_OVERFLOW;
    return { v: n };
  };

  /** Store a JavaScript value into a variant of a type. */
  const writeVar = (p, vt, v) => {
    m.fill(p, 16, 0);
    m.w16(p, vt);
    const at = p + 8;
    switch (vt) {
      case VT.i1:
      case VT.ui1:
        m.w8(at, v & 0xff);
        break;
      case VT.i2:
      case VT.ui2:
      case VT.bool:
        m.w16(at, v & 0xffff);
        break;
      case VT.i4:
      case VT.ui4:
      case VT.int:
      case VT.uint:
      case VT.error:
        m.w32(at, v | 0);
        break;
      case VT.r4:
        dv.setFloat32(at, v, true);
        break;
      case VT.r8:
      case VT.date:
        dv.setFloat64(at, v, true);
        break;
      case VT.cy:
        dv.setBigInt64(at, BigInt(Math.round(v * 10000)), true);
        break;
      case VT.i8:
        dv.setBigInt64(at, BigInt(Math.round(v)), true);
        break;
      case VT.bstr:
        m.w32(at, bstrFromString(v));
        break;
    }
  };

  const clearVar = (p) => {
    const vt = m.r16(p);
    if (vt === VT.bstr) bstrFree(m.r32(p + 8) >>> 0);
    else if (vt & VT.array && !(vt & VT.byref)) saFree(m.r32(p + 8) >>> 0);
    m.fill(p, 16, 0);
    return 0;
  };

  const copyVar = (dst, src) => {
    if (dst === src) return 0;
    clearVar(dst);
    const vt = m.r16(src);
    m.write(dst, m.read(src, 16));
    if (vt === VT.bstr) {
      const b = m.r32(src + 8) >>> 0;
      m.w32(dst + 8, b ? bstrAlloc(b, (m.r32(b - 4) >>> 0) >> 1) : 0);
    } else if (vt & VT.array && !(vt & VT.byref))
      m.w32(dst + 8, saCopy(m.r32(src + 8) >>> 0));
    return 0;
  };

  // safe arrays: cDims(2) fFeatures(2) cbElements(4) cLocks(4) pvData(4) bounds[] {count, lbound}, last dimension first
  const saSizes = {
    [VT.i1]: 1,
    [VT.ui1]: 1,
    [VT.i2]: 2,
    [VT.ui2]: 2,
    [VT.bool]: 2,
    [VT.i4]: 4,
    [VT.ui4]: 4,
    [VT.int]: 4,
    [VT.uint]: 4,
    [VT.r4]: 4,
    [VT.r8]: 8,
    [VT.cy]: 8,
    [VT.date]: 8,
    [VT.bstr]: 4,
    [VT.variant]: 16,
    [VT.error]: 4,
    [VT.dispatch]: 4,
    [VT.unknown]: 4,
    [VT.i8]: 8,
  };
  const saDims = (psa) => {
    const n = m.r16(psa);
    const dims = [];
    for (let k = 0; k < n; k++) {
      const at = psa + 16 + 8 * (n - 1 - k);
      dims.push({ count: m.r32(at) >>> 0, lbound: m.r32(at + 4) });
    }
    return dims;
  };
  const saOffset = (psa, idxp) => {
    const dims = saDims(psa);
    let off = 0;
    let mul = 1;
    for (let k = 0; k < dims.length; k++) {
      const i = m.r32(idxp + 4 * k) - dims[k].lbound;
      if (i < 0 || i >= dims[k].count) return -1;
      off += i * mul;
      mul *= dims[k].count;
    }
    return off * (m.r32(psa + 4) >>> 0);
  };

  const saCount = (psa) => saDims(psa).reduce((n, d) => n * d.count, 1);
  /** A copy of a safe array with its own strings and values; 0 for none. */
  const saCopy = (psa) => {
    if (!psa) return 0;
    const head = 16 + 8 * m.r16(psa);
    const size = m.r32(psa + 4) >>> 0;
    const n = saCount(psa);
    const feat = m.r16(psa + 2);
    const copy = heap.alloc(head);
    m.write(copy, m.read(psa, head));
    m.w32(copy + 8, 0);
    const from = m.r32(psa + 12) >>> 0;
    const to = heap.alloc(Math.max(n * size, 1));
    m.fill(to, Math.max(n * size, 1), 0);
    m.w32(copy + 12, to);
    for (let i = 0; i < n; i++) {
      const a = from + i * size;
      if (feat & 0x800) copyVar(to + i * size, a);
      else if (feat & 0x100) {
        const b = m.r32(a) >>> 0;
        m.w32(to + 4 * i, b ? bstrAlloc(b, (m.r32(b - 4) >>> 0) >> 1) : 0);
      } else m.write(to + i * size, m.read(a, size));
    }
    return copy;
  };
  /** Free a safe array, its strings and its values. */
  const saFree = (psa) => {
    if (!psa) return;
    const size = m.r32(psa + 4) >>> 0;
    const n = saCount(psa);
    const feat = m.r16(psa + 2);
    const data = m.r32(psa + 12) >>> 0;
    for (let i = 0; i < n; i++) {
      if (feat & 0x800) clearVar(data + i * size);
      else if (feat & 0x100) bstrFree(m.r32(data + 4 * i) >>> 0);
    }
    heap.free(data);
    heap.free(psa);
  };
  /** Copy a value, following a reference to what it points at. */
  const copyInd = (d, s) => {
    const vt = m.r16(s);
    if (!(vt & VT.byref)) return copyVar(d, s);
    const at = m.r32(s + 8) >>> 0;
    // a reference to a whole value copies that value, itself followed
    if ((vt & ~VT.byref) === VT.variant) return copyInd(d, at);
    if (vt & VT.array) {
      const copy = saCopy(m.r32(at) >>> 0);
      clearVar(d);
      m.w16(d, vt & ~VT.byref);
      m.w32(d + 8, copy);
      return 0;
    }
    const val = readVar(s);
    clearVar(d);
    writeVar(d, vt & ~VT.byref, val.v);
    return 0;
  };
  const changeType = (d, s, lcid, flags, vt) => {
    const src = readVar(s);
    if (vt === src.vt && !(m.r16(s) & VT.byref)) return copyVar(d, s);
    const r = convert(src, vt, flags);
    if (typeof r === 'number') return r;
    clearVar(d);
    writeVar(d, vt, r.v);
    return 0;
  };

  host.define('oleaut32.dll', {
    SysAllocString: [
      1,
      (s) => {
        if (!s) return 0;
        let n = 0;
        while (m.r16(s + 2 * n)) n++;
        return bstrAlloc(s, n);
      },
    ],
    SysAllocStringLen: [2, (s, len) => bstrAlloc(s, len)],
    SysFreeString: [
      1,
      (b) => {
        bstrFree(b);
        return 0;
      },
    ],
    SysReAllocStringLen: [
      3,
      (pb, s, len) => {
        const nb = bstrAlloc(s, len);
        bstrFree(m.r32(pb) >>> 0);
        m.w32(pb, nb);
        return 1;
      },
    ],
    VariantInit: [
      1,
      (p) => {
        m.fill(p, 16, 0);
        return 0;
      },
    ],
    VariantClear: [1, (p) => clearVar(p)],
    VariantCopy: [2, (d, s) => copyVar(d, s)],
    VariantCopyInd: [2, (d, s) => copyInd(d, s)],
    VariantChangeTypeEx: [5, changeType],
    VariantChangeType: [4, (d, s, flags, vt) => changeType(d, s, 0, flags, vt)],
    SafeArrayCreate: [
      3,
      (vt, n, bounds) => {
        const size = saSizes[vt] || 4;
        const psa = heap.alloc(16 + 8 * n);
        m.w16(psa, n);
        m.w16(psa + 2, vt === VT.bstr ? 0x100 : vt === VT.variant ? 0x800 : 0);
        m.w32(psa + 4, size);
        let total = 1;
        for (let k = 0; k < n; k++) {
          const count = m.r32(bounds + 8 * k) >>> 0;
          const lb = m.r32(bounds + 8 * k + 4);
          const at = psa + 16 + 8 * (n - 1 - k);
          m.w32(at, count);
          m.w32(at + 4, lb);
          total *= count;
        }
        m.w32(psa + 12, heap.alloc(Math.max(total * size, 1)));
        return psa;
      },
    ],
    SafeArrayGetLBound: [
      3,
      (psa, dim, out) => {
        const dims = saDims(psa);
        if (dim < 1 || dim > dims.length) return DISP_E_BADINDEX;
        m.w32(out, dims[dim - 1].lbound);
        return 0;
      },
    ],
    SafeArrayGetUBound: [
      3,
      (psa, dim, out) => {
        const dims = saDims(psa);
        if (dim < 1 || dim > dims.length) return DISP_E_BADINDEX;
        m.w32(out, dims[dim - 1].lbound + dims[dim - 1].count - 1);
        return 0;
      },
    ],
    SafeArrayPtrOfIndex: [
      3,
      (psa, idx, out) => {
        const off = saOffset(psa, idx);
        if (off < 0) return DISP_E_BADINDEX;
        m.w32(out, (m.r32(psa + 12) >>> 0) + off);
        return 0;
      },
    ],
    SafeArrayGetElement: [
      3,
      (psa, idx, out) => {
        const off = saOffset(psa, idx);
        if (off < 0) return DISP_E_BADINDEX;
        const at = (m.r32(psa + 12) >>> 0) + off;
        const feat = m.r16(psa + 2);
        if (feat & 0x800) {
          m.fill(out, 16, 0);
          return copyVar(out, at);
        }
        if (feat & 0x100) {
          const b = m.r32(at) >>> 0;
          m.w32(out, b ? bstrAlloc(b, (m.r32(b - 4) >>> 0) >> 1) : 0);
          return 0;
        }
        m.write(out, m.read(at, m.r32(psa + 4) >>> 0));
        return 0;
      },
    ],
    SafeArrayPutElement: [
      3,
      (psa, idx, v) => {
        const off = saOffset(psa, idx);
        if (off < 0) return DISP_E_BADINDEX;
        const at = (m.r32(psa + 12) >>> 0) + off;
        const feat = m.r16(psa + 2);
        if (feat & 0x800) return copyVar(at, v);
        if (feat & 0x100) {
          bstrFree(m.r32(at) >>> 0);
          m.w32(at, v ? bstrAlloc(v, (m.r32(v - 4) >>> 0) >> 1) : 0);
          return 0;
        }
        m.write(at, m.read(v, m.r32(psa + 4) >>> 0));
        return 0;
      },
    ],
    SafeArrayRedim: [
      2,
      (psa, nb) => {
        const dims = saDims(psa);
        const size = m.r32(psa + 4) >>> 0;
        let oldTotal = 1;
        for (const d of dims) oldTotal *= d.count;
        const last = psa + 16;
        const count = m.r32(nb) >>> 0;
        m.w32(last, count);
        m.w32(last + 4, m.r32(nb + 4));
        let total = 1;
        for (const d of saDims(psa)) total *= d.count;
        const old = m.r32(psa + 12) >>> 0;
        const p = heap.alloc(Math.max(total * size, 1));
        m.write(p, m.read(old, Math.min(oldTotal, total) * size));
        heap.free(old);
        m.w32(psa + 12, p);
        return 0;
      },
    ],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32OleAut32, VT };
