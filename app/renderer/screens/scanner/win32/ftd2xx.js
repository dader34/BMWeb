/**
 * @file ftd2xx.dll stand-ins: the FTDI D2XX driver calls the scanner uses
 * to reach its cable, passed to the page's cable through `host.ftdi`.
 *
 * `host.ftdi` is {devices(): [{serial, description, location}],
 * open(index): Promise<port>}, and a port has write(bytes), read(max, ms)
 * resolving to the bytes that came, available(), setBaud(n),
 * setLine({bits, stop, parity}), setDtr(on), setRts(on), purge(rx, tx) and
 * close(). Without `host.ftdi` no cable is plugged in.
 */

const FT = {
  ok: 0,
  invalidHandle: 1,
  notFound: 2,
  notOpened: 3,
  ioError: 4,
  invalidParameter: 6,
};

/**
 * Install the ftd2xx stand-ins and make the DLL loadable.
 * @param {Win32Host} host
 */
function win32Ftd2xx(host) {
  if (host.addModule) host.addModule('ftd2xx.dll');
  const m = host.mem;
  const devices = () => (host.ftdi ? host.ftdi.devices() || [] : []);
  const dev = (h) => host.obj(h, 'ftdi');
  /** Call a port method, turning a thrown error into FT_IO_ERROR. */
  const io = function* (d, fn) {
    try {
      const r = fn(d.port);
      if (r && typeof r.then === 'function') yield r;
      return FT.ok;
    } catch (err) {
      if (host.onCableError) host.onCableError(err);
      return FT.ioError;
    }
  };
  const open = function* (index, out) {
    if (out) m.w32(out, 0);
    if (index < 0 || !host.ftdi) return FT.notFound;
    let port;
    try {
      port = yield host.ftdi.open(index);
    } catch (err) {
      if (host.onCableError) host.onCableError(err);
      return FT.notOpened;
    }
    if (!port) return FT.notOpened;
    const d = { kind: 'ftdi', port, index, readMs: 0, writeMs: 0, latency: 16 };
    m.w32(out, host.newHandle(d));
    return FT.ok;
  };
  const find = (arg, flags) => {
    const list = devices();
    if (flags & 2 || flags & 1) {
      const s = host.str(arg);
      return list.findIndex(
        (x) => (flags & 2 ? x.description : x.serial) === s
      );
    }
    if (flags & 4) return list.findIndex((x) => x.location === arg);
    return -1;
  };

  host.define('ftd2xx.dll', {
    FT_CreateDeviceInfoList: [
      1,
      (p) => {
        m.w32(p, devices().length);
        return FT.ok;
      },
    ],
    FT_ListDevices: [
      3,
      function (a1, a2, flags) {
        const list = devices();
        if (flags & 0x80000000) {
          m.w32(a1, list.length);
          return FT.ok;
        }
        const field = (x) => (flags & 2 ? x.description : x.serial) || '';
        if (flags & 0x20000000) {
          list.forEach((x, i) =>
            this.putStr(m.r32(a1 + 4 * i) >>> 0, field(x), 64)
          );
          if (a2) m.w32(a2, list.length);
          return FT.ok;
        }
        if (flags & 0x40000000) {
          const x = list[a1];
          if (!x) return FT.notFound;
          this.putStr(a2, field(x), 64);
          return FT.ok;
        }
        return FT.invalidParameter;
      },
    ],
    FT_Open: [
      2,
      function* (index, out) {
        return yield* open(index < devices().length ? index : -1, out);
      },
    ],
    FT_OpenEx: [
      3,
      function* (arg, flags, out) {
        return yield* open(find(arg, flags), out);
      },
    ],
    FT_Close: [
      1,
      function* (h) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        const r = yield* io(d, (p) => p.close());
        this.closeHandle(h);
        return r;
      },
    ],
    FT_GetDeviceInfo: [
      6,
      function (h, type, id, serial, desc) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        const x = devices()[d.index] || {};
        if (type) m.w32(type, 5);
        if (id) m.w32(id, 0x04036001);
        if (serial) this.putStr(serial, x.serial || '', 16);
        if (desc) this.putStr(desc, x.description || '', 64);
        return FT.ok;
      },
    ],
    FT_Read: [
      4,
      function* (h, buf, n, got) {
        const d = dev(h);
        if (got) m.w32(got, 0);
        if (!d) return FT.invalidHandle;
        let data;
        try {
          const r = d.port.read(n, d.readMs);
          data = r && typeof r.then === 'function' ? yield r : r;
        } catch (err) {
          if (host.onCableError) host.onCableError(err);
          return FT.ioError;
        }
        const k = Math.min(n, data ? data.length : 0);
        if (k) m.write(buf, data.subarray(0, k));
        if (got) m.w32(got, k);
        return FT.ok;
      },
    ],
    FT_Write: [
      4,
      function* (h, buf, n, put) {
        const d = dev(h);
        if (put) m.w32(put, 0);
        if (!d) return FT.invalidHandle;
        const bytes = m.read(buf, n).slice();
        const r = yield* io(d, (p) => p.write(bytes));
        if (!r && put) m.w32(put, n);
        return r;
      },
    ],
    FT_GetQueueStatus: [
      2,
      function (h, p) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        m.w32(p, d.port.available ? d.port.available() : 0);
        return FT.ok;
      },
    ],
    FT_GetStatus: [
      4,
      function (h, rx, tx, ev) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        if (rx) m.w32(rx, d.port.available ? d.port.available() : 0);
        if (tx) m.w32(tx, 0);
        if (ev) m.w32(ev, 0);
        return FT.ok;
      },
    ],
    FT_GetModemStatus: [
      2,
      function (h, p) {
        if (!dev(h)) return FT.invalidHandle;
        m.w32(p, 0x30);
        return FT.ok;
      },
    ],
    FT_SetBaudRate: [
      2,
      function* (h, baud) {
        const d = dev(h);
        return d ? yield* io(d, (p) => p.setBaud(baud)) : FT.invalidHandle;
      },
    ],
    FT_SetDivisor: [
      2,
      function* (h, div) {
        const d = dev(h);
        return d
          ? yield* io(d, (p) =>
              p.setBaud(Math.round(3000000 / Math.max(div, 1)))
            )
          : FT.invalidHandle;
      },
    ],
    FT_SetDataCharacteristics: [
      4,
      function* (h, bits, stop, parity) {
        const d = dev(h);
        // stop: 0 one bit, 2 two bits; parity: 0 none, 1 odd, 2 even, 3 mark, 4 space
        const line = {
          bits: bits & 0xff,
          stop: (stop & 0xff) === 2 ? 2 : 1,
          parity:
            ['none', 'odd', 'even', 'mark', 'space'][parity & 0xff] || 'none',
        };
        return d ? yield* io(d, (p) => p.setLine(line)) : FT.invalidHandle;
      },
    ],
    FT_SetFlowControl: [4, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
    FT_SetDtr: [
      1,
      function* (h) {
        const d = dev(h);
        return d ? yield* io(d, (p) => p.setDtr(true)) : FT.invalidHandle;
      },
    ],
    FT_ClrDtr: [
      1,
      function* (h) {
        const d = dev(h);
        return d ? yield* io(d, (p) => p.setDtr(false)) : FT.invalidHandle;
      },
    ],
    FT_SetRts: [
      1,
      function* (h) {
        const d = dev(h);
        return d ? yield* io(d, (p) => p.setRts(true)) : FT.invalidHandle;
      },
    ],
    FT_ClrRts: [
      1,
      function* (h) {
        const d = dev(h);
        return d ? yield* io(d, (p) => p.setRts(false)) : FT.invalidHandle;
      },
    ],
    FT_Purge: [
      2,
      function* (h, mask) {
        const d = dev(h);
        return d
          ? yield* io(d, (p) => p.purge(!!(mask & 1), !!(mask & 2)))
          : FT.invalidHandle;
      },
    ],
    FT_SetTimeouts: [
      3,
      function (h, readMs, writeMs) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        d.readMs = readMs >>> 0;
        d.writeMs = writeMs >>> 0;
        return FT.ok;
      },
    ],
    FT_SetLatencyTimer: [
      2,
      function (h, ms) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        d.latency = ms & 0xff;
        return FT.ok;
      },
    ],
    FT_GetLatencyTimer: [
      2,
      function (h, p) {
        const d = dev(h);
        if (!d) return FT.invalidHandle;
        m.w8(p, d.latency);
        return FT.ok;
      },
    ],
    FT_SetUSBParameters: [3, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
    FT_SetChars: [5, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
    FT_ResetDevice: [1, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
    FT_SetBreakOn: [1, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
    FT_SetBreakOff: [1, (h) => (dev(h) ? FT.ok : FT.invalidHandle)],
  });
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { win32Ftd2xx, FT };
