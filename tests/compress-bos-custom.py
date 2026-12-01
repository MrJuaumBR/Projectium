import base64
import json
import struct
import urllib.request
import zlib
from collections import OrderedDict

# Use a raw GitHub URL. The loader also accepts a local .deflate path.
URL = "https://raw.githubusercontent.com/MrJuaumBR/Projectium-library/refs/heads/main/projects/Gear-Modular-System/Gear-Modular-System-2026-12-01T14-07-53-409Z.projectium.json.deflate"


def load_projectium(source):
    is_remote = source.startswith(("http://", "https://"))
    if is_remote:
        with urllib.request.urlopen(source) as response:
            payload = response.read()
    else:
        with open(source, "rb") as file:
            payload = file.read()

    if source.lower().endswith(".deflate"):
        payload = zlib.decompress(payload)
    return json.loads(payload.decode("utf-8"))


obj = load_projectium(URL)
raw_json = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
tam_json = len(raw_json)

schema_map = OrderedDict()


def collect_schem(value):
    if isinstance(value, dict):
        signature = frozenset(value.keys())
        if signature not in schema_map:
            schema_map[signature] = len(schema_map)
        for child in value.values():
            collect_schem(child)
    elif isinstance(value, list):
        for item in value:
            collect_schem(item)


collect_schem(obj)
print(f"Schemas found: {len(schema_map)}")
for signature, schema_id in schema_map.items():
    print(f"  ID {schema_id:3d} -> {sorted(signature)}")


def varint_unsigned(number):
    output = bytearray()
    while True:
        byte = number & 0x7F
        number >>= 7
        if number:
            output.append(byte | 0x80)
        else:
            output.append(byte)
            return bytes(output)


def zigzag(number):
    return number << 1 if number >= 0 else (-number << 1) - 1


def varint_int(number):
    return varint_unsigned(zigzag(number))


def bos_serialize(value):
    buffer = bytearray()

    def write(item):
        if item is None:
            buffer.append(0x00)
        elif item is False:
            buffer.append(0x01)
        elif item is True:
            buffer.append(0x02)
        elif isinstance(item, int):
            buffer.append(0x03)
            buffer.extend(varint_int(item))
        elif isinstance(item, float):
            buffer.append(0x04)
            buffer.extend(struct.pack("<d", item))
        elif isinstance(item, str):
            data = item.encode("utf-8")
            buffer.append(0x05)
            buffer.extend(varint_unsigned(len(data)))
            buffer.extend(data)
        elif isinstance(item, list):
            buffer.append(0x06)
            buffer.extend(varint_unsigned(len(item)))
            for child in item:
                write(child)
        elif isinstance(item, dict):
            keys = sorted(item.keys())
            schema_id = schema_map[frozenset(keys)]
            buffer.append(0x07)
            buffer.extend(varint_unsigned(schema_id))
            for key in keys:
                write(item[key])
        else:
            raise TypeError(f"Tipo não suportado: {type(item)}")

    write(value)
    return bytes(buffer)


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def hex_str(data):
    return data.hex()


bos_bytes = bos_serialize(obj)
tam_bos = len(bos_bytes)
def_json = zlib.compress(raw_json, level=9)
def_bos = zlib.compress(bos_bytes, level=9)
final_a = b64url(def_json)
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
for name, size in [
    ("A) Deflate + Base64", len(final_a)),
    ("B) BOS + Deflate + Base64", len(final_b)),
    ("C) BOS + Deflate + Hex", len(final_c)),
    ("D) Deflate + Hex", len(final_d)),
]:
    print(f"  {name:<30} {100 * size / tam_json:6.2f}% of original JSON ({size:,} chars)")

schema_dict = b"|".join(
    ",".join(sorted(signature)).encode("utf-8") for signature in schema_map.keys()
)[:32768]
try:
    compressor = zlib.compressobj(9, zlib.DEFLATED, -15, 9, zlib.Z_DEFAULT_STRATEGY, schema_dict)
    def_dict = compressor.compress(raw_json) + compressor.flush()
    print(f"\nE) JSON -> Deflate(dict=schema) -> Base64: {len(b64url(def_dict)):,} chars")
except Exception as error:
    print(f"\nE) Deflate with dictionary failed: {error}")
