/* Projectium share compression: BOS schema table + deflate + base64url. */

const MAGIC = new Uint8Array([0x50, 0x4a, 0x42, 0x31]); // PJB1
const textEncoder = () => new TextEncoder();
const textDecoder = () => new TextDecoder("utf-8", { fatal: true });

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeVarint(value, output) {
  let number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new TypeError("BOS varint must be a non-negative safe integer.");
  while (number >= 0x80) {
    output.push((number & 0x7f) | 0x80);
    number = Math.floor(number / 128);
  }
  output.push(number);
}

function readVarint(bytes, cursor) {
  let value = 0;
  let multiplier = 1;
  let count = 0;
  while (cursor.offset < bytes.length && count++ < 8) {
    const byte = bytes[cursor.offset++];
    value += (byte & 0x7f) * multiplier;
    if (!(byte & 0x80)) return value;
    multiplier *= 128;
  }
  throw new Error("Invalid BOS varint.");
}

function collectSchemas(value, schemaMap, schemas) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectSchemas(item, schemaMap, schemas));
    return;
  }
  if (!isObject(value)) return;
  const keys = Object.keys(value).sort();
  const signature = JSON.stringify(keys);
  if (!schemaMap.has(signature)) {
    schemaMap.set(signature, schemas.length);
    schemas.push(keys);
  }
  Object.keys(value).forEach((key) => collectSchemas(value[key], schemaMap, schemas));
}

function writeValue(value, output, schemaMap) {
  if (value === null) { output.push(0x00); return; }
  if (value === false) { output.push(0x01); return; }
  if (value === true) { output.push(0x02); return; }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("BOS does not support non-finite numbers.");
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      output.push(0x03);
      const zigzag = value >= 0 ? value * 2 : -value * 2 - 1;
      writeVarint(zigzag, output);
    } else {
      output.push(0x04);
      const buffer = new ArrayBuffer(8);
      new DataView(buffer).setFloat64(0, value, true);
      output.push(...new Uint8Array(buffer));
    }
    return;
  }
  if (typeof value === "string") {
    const data = textEncoder().encode(value);
    output.push(0x05); writeVarint(data.length, output); output.push(...data); return;
  }
  if (Array.isArray(value)) {
    output.push(0x06); writeVarint(value.length, output);
    value.forEach((item) => writeValue(item, output, schemaMap));
    return;
  }
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    const schemaId = schemaMap.get(JSON.stringify(keys));
    if (schemaId === undefined) throw new Error("BOS schema was not collected.");
    output.push(0x07); writeVarint(schemaId, output);
    keys.forEach((key) => writeValue(value[key], output, schemaMap));
    return;
  }
  throw new TypeError(`Unsupported BOS value: ${typeof value}`);
}

export function encodeBOS(value) {
  const schemaMap = new Map();
  const schemas = [];
  collectSchemas(value, schemaMap, schemas);
  const output = [...MAGIC];
  writeVarint(schemas.length, output);
  schemas.forEach((keys) => {
    writeVarint(keys.length, output);
    keys.forEach((key) => {
      const data = textEncoder().encode(key);
      writeVarint(data.length, output); output.push(...data);
    });
  });
  writeValue(value, output, schemaMap);
  return Uint8Array.from(output);
}

function readValue(bytes, cursor, schemas) {
  if (cursor.offset >= bytes.length) throw new Error("Unexpected end of BOS payload.");
  const tag = bytes[cursor.offset++];
  if (tag === 0x00) return null;
  if (tag === 0x01) return false;
  if (tag === 0x02) return true;
  if (tag === 0x03) {
    const encoded = readVarint(bytes, cursor);
    return encoded % 2 === 0 ? encoded / 2 : -(encoded + 1) / 2;
  }
  if (tag === 0x04) {
    if (cursor.offset + 8 > bytes.length) throw new Error("Invalid BOS float.");
    const value = new DataView(bytes.buffer, bytes.byteOffset + cursor.offset, 8).getFloat64(0, true);
    cursor.offset += 8; return value;
  }
  if (tag === 0x05) {
    const length = readVarint(bytes, cursor);
    if (cursor.offset + length > bytes.length) throw new Error("Invalid BOS string.");
    const value = textDecoder().decode(bytes.subarray(cursor.offset, cursor.offset + length));
    cursor.offset += length; return value;
  }
  if (tag === 0x06) {
    const length = readVarint(bytes, cursor);
    const result = [];
    for (let index = 0; index < length; index += 1) result.push(readValue(bytes, cursor, schemas));
    return result;
  }
  if (tag === 0x07) {
    const schema = schemas[readVarint(bytes, cursor)];
    if (!schema) throw new Error("Unknown BOS schema.");
    const result = {};
    schema.forEach((key) => { result[key] = readValue(bytes, cursor, schemas); });
    return result;
  }
  throw new Error("Unknown BOS type tag.");
}

export function decodeBOS(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (input.length < MAGIC.length || MAGIC.some((byte, index) => input[index] !== byte)) throw new Error("Invalid Projectium BOS payload.");
  const cursor = { offset: MAGIC.length };
  const schemaCount = readVarint(input, cursor);
  const schemas = [];
  for (let index = 0; index < schemaCount; index += 1) {
    const keyCount = readVarint(input, cursor);
    const keys = [];
    for (let keyIndex = 0; keyIndex < keyCount; keyIndex += 1) {
      const length = readVarint(input, cursor);
      if (cursor.offset + length > input.length) throw new Error("Invalid BOS schema.");
      keys.push(textDecoder().decode(input.subarray(cursor.offset, cursor.offset + length)));
      cursor.offset += length;
    }
    schemas.push(keys);
  }
  const value = readValue(input, cursor, schemas);
  if (cursor.offset !== input.length) throw new Error("Trailing bytes in BOS payload.");
  return value;
}

export async function deflateBytes(bytes) {
  if (typeof CompressionStream !== "function") return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function inflateBytes(bytes) {
  if (typeof DecompressionStream !== "function") throw new Error("This browser cannot decompress Projectium links.");
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function compressBOS(value) {
  const encoded = await deflateBytes(encodeBOS(value));
  return encoded ? encoded : null;
}

export async function decompressBOS(bytes) {
  return decodeBOS(await inflateBytes(bytes));
}
