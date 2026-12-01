import json
import zlib
import base64
import urllib.request
from collections import OrderedDict

# URL = "https://raw.githubusercontent.com/MrJuaumBR/Projectium/main/examples/projectium-demo.json"
URL = "https://raw.githubusercontent.com/MrJuaumBR/Projectium-library/refs/heads/main/projects/Gear-Modular-System/Gear-Modular-System-2026-11-30T01-15-40-943Z.projectium.json"
# URL = "projectium-demo.json"

if URL.startswith("http"):
    with urllib.request.urlopen(URL) as r:
        obj = json.loads(r.read().decode("utf-8"))
else:
    with open(URL, "r", encoding="utf-8") as f:
        obj = json.load(f)

raw_json = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
tam_json = len(raw_json)

schema_map = OrderedDict()   # frozenset(keys) -> id
next_schema_id = 0

def collect_schem(x):
    global next_schema_id
    if isinstance(x, dict):
        sig = frozenset(x.keys())
        if sig not in schema_map:
            schema_map[sig] = next_schema_id
            next_schema_id += 1
        for v in x.values():
            collect_schem(v)
    elif isinstance(x, list):
        for item in x:
            collect_schem(item)

collect_schem(obj)
print(f"Schemas found: {len(schema_map)}")
for sig, sid in schema_map.items():
    print(f"  ID {sid:3d} -> {sorted(sig)}")

def varint_unsigned(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def zigzag(n):
    if n >= 0:
        return n << 1
    else:
        return (-n << 1) - 1

def varint_int(n):
    return varint_unsigned(zigzag(n))

# Type tags:
# 0x00 null
# 0x01 false
# 0x02 true
# 0x03 int (zigzag varint)
# 0x04 float (8 bytes little-endian double)
# 0x05 string (varint len + UTF-8)
# 0x06 array (varint len + elementos)
# 0x07 object (varint schema_id + valores na ordem do schema)

def bos_serialize(x):
    buf = bytearray()
    _bos_write(x, buf)
    return bytes(buf)

def _bos_write(x, buf):
    if x is None:
        buf.append(0x00)
    elif x is False:
        buf.append(0x01)
    elif x is True:
        buf.append(0x02)
    elif isinstance(x, int):
        buf.append(0x03)
        buf.extend(varint_int(x))
    elif isinstance(x, float):
        buf.append(0x04)
        buf.extend(struct.pack("<d", x))  # double 8 bytes
    elif isinstance(x, str):
        data = x.encode("utf-8")
        buf.append(0x05)
        buf.extend(varint_unsigned(len(data)))
        buf.extend(data)
    elif isinstance(x, list):
        buf.append(0x06)
        buf.extend(varint_unsigned(len(x)))
        for item in x:
            _bos_write(item, buf)
    elif isinstance(x, dict):
        sig = frozenset(x.keys())
        sid = schema_map[sig]
        buf.append(0x07)
        buf.extend(varint_unsigned(sid))
        for k in sorted(x.keys()):
            _bos_write(x[k], buf)
    else:
        raise TypeError(f"Tipo não suportado: {type(x)}")

import struct

bos_bytes = bos_serialize(obj)
tam_bos = len(bos_bytes)

def deflate(data):
    return zlib.compress(data, level=9)

def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

def hex_str(data):
    return data.hex()

def_json = deflate(raw_json)
final_a = b64url(def_json)

def_bos = deflate(bos_bytes)
final_b = b64url(def_bos)

final_c = hex_str(def_bos)


final_d = hex_str(def_json)

print("\n" + "=" * 90)
print(f"{'Pipeline':<50} {'Final Size':>15} {'Chars':>20}")
print("=" * 90)
print(f"{'original JSON (minified)':<50} {tam_json:>15,} bytes {len(raw_json):>10} chars")
print(f"{'binary BOS (before deflate)':<50} {tam_bos:>15,} bytes {len(bos_bytes):>10} chars")
print("-" * 90)
print(f"{'A) JSON -> Deflate -> Base64':<50} {len(final_a):>15,} chars")
print(f"{'B) JSON -> BOS -> Deflate -> Base64':<50} {len(final_b):>15,} chars")
print(f"{'C) JSON -> BOS -> Deflate -> Hex':<50} {len(final_c):>15,} chars")
print(f"{'D) JSON -> Deflate -> Hex':<50} {len(final_d):>15,} chars")
print("=" * 90)


print("\nReduction relative to original JSON:")
for nome, tam in [
    ("A) Deflate + Base64", len(final_a)),
    ("B) BOS + Deflate + Base64", len(final_b)),
    ("C) BOS + Deflate + Hex", len(final_c)),
    ("D) Deflate + Hex", len(final_d)),
]:
    print(f"  {nome:<30} {100 * tam / tam_json:6.2f}% of original JSON ({tam:,} chars)")


schema_dict = b"|".join(
    ",".join(sorted(sig)).encode("utf-8") for sig in schema_map.keys()
)

schema_dict = schema_dict[:32768]

def dict_deflate(data, zdict):
    c = zlib.compressobj(
        9, zlib.DEFLATED, -15, 9,
        zlib.Z_DEFAULT_STRATEGY, zdict
    )
    return c.compress(data) + c.flush()

try:
    def_dict = dict_deflate(raw_json, schema_dict)
    final_e = b64url(def_dict)
    print(f"\nE) JSON -> Deflate(dict=schema) -> Base64: {len(final_e):,} chars")
except Exception as e:
    print(f"\nE) Deflate with dictionary failed: {e}")