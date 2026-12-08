/**
 * @file Memory, processor and heap for a program made of real Windows
 * files (see pe.js), under the Windows host.
 */

if (typeof require === 'function' && typeof module !== 'undefined') {
  Object.assign(globalThis, require('../../../core/x86/index.js'));
}

/** Where the program, its libraries and our own regions sit. */
const WIN_PROGRAM_LAYOUT = {
  memory: 0x8000000,
  /** pages for VirtualAlloc */
  virt: 0x4000000,
  virtEnd: 0x8000000,
  /** code may run from here to the end of the libraries */
  codeLo: 0x400000,
  /** libraries are placed from here */
  dllLo: 0x600000,
  dllHi: 0xc00000,
  heap: 0xc00000,
  heapSize: 0x3000000,
  stackTop: 0x3ffff00,
  stackSize: 0x100000,
  /** thread block for fs: */
  teb: 0x3000,
  /** return address that ends a call */
  stop: 0x1ff0,
};

class Win32Engine {
  constructor() {
    const L = WIN_PROGRAM_LAYOUT;
    this.mem = new X86Memory(L.memory);
    this.cpu = new X86Cpu(this.mem, {
      codeLo: L.codeLo,
      codeHi: L.dllHi,
      stop: L.stop,
    });
    this.heap = new X86Heap(this.mem, L.heap, L.heapSize);
    this.virt = [L.virt, L.virtEnd];
    const c = this.cpu;
    c.r[ESP] = L.stackTop;
    c.r[EBP] = L.stackTop;
    c.fsBase = L.teb;
    c.setFlags(0x202, 0xffffffff);
    // thread block: SEH chain end, stack limits, self pointer
    this.mem.w32(L.teb, -1);
    this.mem.w32(L.teb + 4, L.stackTop);
    this.mem.w32(L.teb + 8, L.stackTop - L.stackSize);
    this.mem.w32(L.teb + 0x18, L.teb);
  }
}

if (typeof module !== 'undefined' && module.exports)
  module.exports = { Win32Engine, WIN_PROGRAM_LAYOUT };
