"""Resume los volcados del emulador: dónde cayó y qué módulos aparecen en la pila del hilo que cayó."""
import glob, os, struct, sys
from minidump.minidumpfile import MinidumpFile
for f in glob.glob(sys.argv[1] + "/**/*.dmp", recursive=True):
    print("VOLCADO", f, os.path.getsize(f))
    try:
        m = MinidumpFile.parse(f)
        mods = [(x.baseaddress, x.size, os.path.basename(x.name)) for x in m.modules.modules]
        where = lambda a: next((f"{n}+0x{a - b:x}" for b, s, n in mods if b <= a < b + s), None)
        e = m.exception.exception_records[0]
        r = e.ExceptionRecord
        print("VOLCADO excepción", r.ExceptionCode_raw, "en", where(r.ExceptionAddress) or hex(r.ExceptionAddress), "hilo", e.ThreadId)
        t = next(t for t in m.threads.threads if t.ThreadId == e.ThreadId)
        with open(f, "rb") as h:
            h.seek(t.Stack.MemoryLocation.Rva)
            d = h.read(min(t.Stack.MemoryLocation.DataSize, 16384))
        n = 0
        for (a,) in struct.iter_unpack("<Q", d[: len(d) // 8 * 8]):
            w = where(a)
            if w and n < 40:
                n += 1
                print("VOLCADO   ", w)
    except Exception as x:
        print("VOLCADO no se pudo leer:", repr(x))
