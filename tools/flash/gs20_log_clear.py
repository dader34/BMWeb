"""Builds the GS20 read-patch program with a programming-log clear (service 06, sub 9)."""
import struct

BASE = 0x0A0000
AT = 0x0AD400            # routine, in the filler after the read stub
HOOK = 0x0CFFFC          # JMPS the read patch already has
READ_STUB = 0x0AD34C
STOCK_REFUSE = 0x0C9E7C
MAGIC = b"AIFC"
SUM_FROM, SUM_TO = 0x0200, 0x1600   # boot routines used, in segment 8
TABLE_CHUNK = 0x088100            # holds the table at 0x08812A
BUF, CHUNK = 0xDA04, 0x80           # the diagnostic receive buffer, as the boot block writes from it

CC = {"uc": 0, "eq": 2, "ne": 3}

class Asm:
    def __init__(self, org):
        self.org, self.out, self.labels, self.fix = org, bytearray(), {}, []
    def b(self, *bs): self.out += bytes(bs)
    def here(self): return self.org + len(self.out)
    def label(self, n): self.labels[n] = self.here()
    def w(self, v): self.b(v & 0xFF, (v >> 8) & 0xFF)
    # moves
    def movi(self, n, v):
        if 0 <= v <= 15: self.b(0xE0, (v << 4) | n)
        else: self.b(0xE6, 0xF0 | n); self.w(v)
    def mov(self, n, m): self.b(0xF0, (n << 4) | m)
    def push0(self, n): self.b(0x88, n << 4)               # MOV [-R0],Rn
    def ld(self, n, m): self.b(0xA8, (n << 4) | m)         # MOV Rn,[Rm]
    def ldd(self, n, m, d): self.b(0xD4, (n << 4) | m); self.w(d)
    def ldm(self, n, mem): self.b(0xF2, 0xF0 | n); self.w(mem)
    def addm(self, n, mem): self.b(0x02, 0xF0 | n); self.w(mem)
    def addcm(self, n, mem): self.b(0x12, 0xF0 | n); self.w(mem)
    def add(self, n, m): self.b(0x00, (n << 4) | m)
    def addi(self, n, v):
        if 0 <= v <= 7: self.b(0x08, (n << 4) | v)
        else: self.b(0x06, 0xF0 | n); self.w(v)
    def cmp(self, n, m): self.b(0x40, (n << 4) | m)
    def cmpi(self, n, v):
        if 0 <= v <= 7: self.b(0x48, (n << 4) | v)
        else: self.b(0x46, 0xF0 | n); self.w(v)
    def cmpb_rl4_0(self): self.b(0x49, 0x80)
    def cmpb_rl3(self, v): self.b(0x47, 0xF6, v, 0x00)
    def exts(self, m): self.b(0xDC, m)                      # EXTS Rm,#1
    def calls(self, addr): self.b(0xDA, addr >> 16); self.w(addr & 0xFFFF)
    def jmps(self, addr): self.b(0xFA, addr >> 16); self.w(addr & 0xFFFF)
    def srst(self): self.b(0xB7, 0x48, 0xB7, 0xB7)
    def jr(self, cc, label):
        self.fix.append((len(self.out), label)); self.b((CC[cc] << 4) | 0x0D, 0)
    def done(self):
        for at, label in self.fix:
            rel = (self.labels[label] - (self.org + at + 2)) // 2
            assert -128 <= rel <= 127, label
            self.out[at + 1] = rel & 0xFF
        return bytes(self.out)

ERASE_CHECKED, WRITE, COPY, IRQ_OFF, RAM_CALL = 0x0811C6, 0x080FB2, 0x080EC2, 0x0814CA, 0x080208
WDT, EXT_WDT, CONDITIONS = 0x0812A4, 0x0812A0, 0x0CA1C6

def routine(boot_sum):
    a = Asm(AT)
    cp_fix = []
    a.cmpb_rl3(9); a.jr("eq", "mine"); a.jmps(READ_STUB)
    a.label("refuse"); a.jmps(STOCK_REFUSE)
    a.label("mine")
    a.ldm(1, 0xDA00); a.cmpi(1, struct.unpack("<H", MAGIC[:2])[0]); a.jr("ne", "refuse")
    a.ldm(1, 0xDA02); a.cmpi(1, struct.unpack("<H", MAGIC[2:])[0]); a.jr("ne", "refuse")
    # the boot routines must be the ones this was built for
    a.movi(6, SUM_FROM); a.movi(1, 0); a.movi(2, 8)
    a.label("sum"); a.exts(2); a.ld(3, 6); a.add(1, 3); a.addi(6, 2); a.cmpi(6, SUM_TO); a.jr("ne", "sum")
    a.cmpi(1, boot_sum); a.jr("ne", "refuse")
    a.calls(CONDITIONS); a.cmpi(4, 0); a.jr("eq", "refuse")
    # from here the only way out is a reset
    a.calls(IRQ_OFF)
    a.movi(12, 9); a.calls(ERASE_CHECKED); a.cmpb_rl4_0(); a.jr("ne", "reset")
    def copy(dst, src, n):
        a.movi(6, src & 0xFFFF); a.movi(7, src >> 16); a.movi(8, dst & 0xFFFF); a.movi(9, dst >> 16)
        a.movi(10, n); a.calls(0); cp_fix.append(len(a.out) - 4)
    copy(0x0E0000, 0x088000, 0x7000); a.cmpi(4, 0); a.jr("ne", "reset")
    copy(0x0E7F00, 0x08FF00, 0x0100); a.cmpi(4, 0); a.jr("ne", "reset")
    a.calls(AT_VERIFY := 0); verify_fix1 = len(a.out) - 4
    a.cmpi(4, 0); a.jr("ne", "reset")
    a.jr("uc", "commit")
    a.label("reset"); a.srst()
    a.label("commit")
    a.ldm(4, 0xF684); a.ldm(5, 0xF686); a.addm(4, 0xF64A); a.addcm(5, 0xF64C)
    a.push0(5); a.push0(4)
    a.calls(COPY); a.calls(IRQ_OFF)
    a.movi(12, 3); a.ld(4, 0); a.ldd(5, 0, 2); a.calls(RAM_CALL); a.addi(0, 4)
    # the chunk with the boot block's protected-range table goes back last: once it is there the rest is refused
    copy(0x088000, 0x0E0000, TABLE_CHUNK - 0x088000)
    copy(TABLE_CHUNK + CHUNK, 0x0E0000 + (TABLE_CHUNK + CHUNK - 0x088000), 0x08F000 - (TABLE_CHUNK + CHUNK))
    copy(0x08FF00, 0x0E7F00, 0x0100)
    copy(TABLE_CHUNK, 0x0E0000 + (TABLE_CHUNK - 0x088000), CHUNK)
    a.calls(0); verify_fix2 = len(a.out) - 4
    a.cmpi(4, 0); a.jr("ne", "commit")
    a.movi(12, 9); a.calls(ERASE_CHECKED)
    a.srst()
    # cp: copy R10 bytes (a multiple of CHUNK) from R7:R6 to R9:R8 through the RAM buffer; R4 = 0 when written
    a.label("cp")
    a.movi(1, BUF); a.mov(2, 6); a.movi(3, CHUNK // 2)
    a.label("fill"); a.exts(7); a.ld(4, 2); a.b(0xB8, 0x41); a.addi(1, 2); a.addi(2, 2); a.b(0x28, 0x31); a.jr("ne", "fill")
    for r in (6, 7, 8, 9, 10): a.push0(r)
    a.push0(9); a.push0(8)
    a.movi(12, CHUNK); a.movi(13, 0); a.movi(14, BUF); a.movi(15, 0)
    a.calls(WRITE); a.addi(0, 4)
    for r in (10, 9, 8, 7, 6): a.b(0x98, r << 4)
    a.cmpb_rl4_0(); a.jr("ne", "cpbad")
    a.addi(6, CHUNK); a.addi(8, CHUNK); a.b(0x26, 0xFA); a.w(CHUNK); a.jr("ne", "cp")
    a.movi(4, 0); a.b(0xDB, 0x00)
    a.label("cpbad"); a.movi(4, 1); a.b(0xDB, 0x00)
    # verify: R4 = 0 when the staged copy equals the boot sector outside the log
    a.label("verify")
    a.movi(6, 0); a.movi(7, 0x0E); a.movi(8, 0x08)
    a.label("v")
    a.cmpi(6, 0x7000); a.jr("ne", "v1"); a.movi(6, 0x7F00)
    a.label("v1")
    a.mov(2, 6); a.addi(2, 0x8000)
    a.exts(8); a.ld(1, 2)
    a.exts(7); a.ld(3, 6)
    a.cmp(1, 3); a.jr("ne", "vbad")
    a.push0(6); a.push0(7); a.push0(8)
    a.calls(WDT); a.calls(EXT_WDT)
    a.b(0x98, 0x80); a.b(0x98, 0x70); a.b(0x98, 0x60)      # MOV R8/R7/R6,[R0+]
    a.addi(6, 2); a.cmpi(6, 0x8000); a.jr("ne", "v")
    a.movi(4, 0); a.b(0xDB, 0x00)                           # RETS
    a.label("vbad"); a.movi(4, 1); a.b(0xDB, 0x00)
    code = bytearray(a.done())
    v = a.labels["verify"]
    for at in (verify_fix1, verify_fix2):
        code[at:at + 4] = bytes([0xDA, v >> 16, v & 0xFF, (v >> 8) & 0xFF])
    c = a.labels["cp"]
    for at in cp_fix:
        code[at:at + 4] = bytes([0xDA, c >> 16, c & 0xFF, (c >> 8) & 0xFF])
    return bytes(code), a.labels

def crc16(data, start, end, crc):
    for i in range(start, end + 1):
        crc ^= data[i]
        for _ in range(8): crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc & 0xFFFF

def program_checksum(p):
    return crc16(p, 0x280, 0x3FDFF, crc16(p, 0, 0x1FF, 0))

def boot_sum(boot):
    return sum(struct.unpack_from("<H", boot, o)[0] for o in range(SUM_FROM, SUM_TO, 2)) & 0xFFFF

def build(read_patch_program, boot):
    p = bytearray(read_patch_program)
    code, labels = routine(boot_sum(boot))
    o = AT - BASE
    assert all(c == 0xF8 for c in p[o:o + len(code)]), "not filler"
    assert bytes(p[HOOK - BASE:HOOK - BASE + 4]) == bytes([0xFA, 0x0A, 0x4C, 0xD3]), "no read patch hook"
    p[o:o + len(code)] = code
    p[HOOK - BASE:HOOK - BASE + 4] = bytes([0xFA, AT >> 16, AT & 0xFF, (AT >> 8) & 0xFF])
    struct.pack_into("<H", p, 0x3FECC, program_checksum(p))
    return bytes(p), code, labels


if __name__ == "__main__":
    import json, sys
    # The boot routines' sum on every module read so far.
    code, _ = routine(0x0ADE)
    json.dump({"at": AT, "hook": HOOK, "request": [0x06, 0x09, *MAGIC], "code": code.hex()},
              open(sys.argv[1], "w") if len(sys.argv) > 1 else sys.stdout, indent=1)
