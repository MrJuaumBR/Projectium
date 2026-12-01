// projectium-bos.test.js
//
// Port of compress-bos-custom.py to Node.js.
// Run with:  node --test projectium-bos.test.js
//        or: node projectium-bos.test.js
//
// Caveats vs. Python version:
//   - JS numbers don't distinguish int vs float:
//       JSON.parse turns "1.0" into integer 1 (Python keeps 1.0 as float).
//     So BOS encoding (and deflate sizes) can differ slightly from Python.
//   - Requires Node 18+ for native `fetch` and `node:test`.

const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const fs = require('node:fs');

const REMOTE_URL = process.env.PROJECTIUM_URL ||
  "https://raw.githubusercontent.com/MrJuaumBR/Projectium-library/refs/heads/main/projects/Gear-Modular-System/Gear-Modular-System-2026-12-01T14-07-53-409Z.projectium.json.deflate";

// ---------- BOS helpers ----------

function varintUnsigned(n) {
  const out = [];
  n = Math.floor(n);
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
  return Buffer.from(out);
}

function zigzag(n) {
  return n >= 0 ? n * 2 : -n * 2 - 1;
}

// Tags:
//   0x00 null      0x01 false    0x02 true
//   0x03 int (zigzag varint)
//   0x04 float (8-byte LE double)
//   0x05 string (varint len + utf8)
//   0x06 array  (varint len + items)
//   0x07 object (varint schema_id + values in sorted-key order)
function bosWrite(x, parts, schemaMap) {
  if (x === null) {
    parts.push(Buffer.from([0x00]));
  } else if (x === false) {
    parts.push(Buffer.from([0x01]));
  } else if (x === true) {
    parts.push(Buffer.from([0x02]));
  } else if (typeof x === 'number') {
    if (Number.isInteger(x)) {
      parts.push(Buffer.from([0x03]), varintUnsigned(zigzag(x)));
    } else {
      const b = Buffer.alloc(8);
      b.writeDoubleLE(x);
      parts.push(Buffer.from([0x04]), b);
    }
  } else if (typeof x === 'string') {
    const data = Buffer.from(x, 'utf8');
    parts.push(Buffer.from([0x05]), varintUnsigned(data.length), data);
  } else if (Array.isArray(x)) {
    parts.push(Buffer.from([0x06]), varintUnsigned(x.length));
    for (const item of x) bosWrite(item, parts, schemaMap);
  } else if (typeof x === 'object') {
    const keys = Object.keys(x).sort();
    const sig = JSON.stringify(keys);
    const sid = schemaMap.get(sig);
    assert.notStrictEqual(sid, undefined, `Unknown schema: ${sig}`);
    parts.push(Buffer.from([0x07]), varintUnsigned(sid));
    for (const k of keys) bosWrite(x[k], parts, schemaMap);
  } else {
    throw new TypeError(`Unsupported type: ${typeof x}`);
  }
}

function bosSerialize(x, schemaMap) {
  const parts = [];
  bosWrite(x, parts, schemaMap);
  return Buffer.concat(parts);
}

function collectSchema(x, schemaMap, schemaKeys) {
  if (Array.isArray(x)) {
    for (const item of x) collectSchema(item, schemaMap, schemaKeys);
  } else if (x !== null && typeof x === 'object') {
    const keys = Object.keys(x).sort();
    const sig = JSON.stringify(keys);
    if (!schemaMap.has(sig)) {
      schemaMap.set(sig, schemaKeys.length);
      schemaKeys.push(keys);
    }
    for (const k of Object.keys(x)) collectSchema(x[k], schemaMap, schemaKeys);
  }
}

async function loadJSON(url) {
  const isDeflate = /\.deflate(?:$|[?#])/i.test(url);
  if (url.startsWith('http')) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    const payload = Buffer.from(await r.arrayBuffer());
    return JSON.parse((isDeflate ? zlib.inflateSync(payload) : payload).toString('utf8'));
  }
  const payload = fs.readFileSync(url);
  return JSON.parse((isDeflate ? zlib.inflateSync(payload) : payload).toString('utf8'));
}

function dictDeflate(data, zdict) {
  return zlib.deflateRawSync(data, {
    level: 9,
    memLevel: 9,
    dictionary: zdict,
  });
}

// ---------- one-shot shared computation ----------

const dataPromise = (async () => {
  const obj = await loadJSON(REMOTE_URL);
  const rawJson = Buffer.from(JSON.stringify(obj), 'utf8');
  const tamJson = rawJson.length;

  const schemaMap = new Map();
  const schemaKeys = [];
  collectSchema(obj, schemaMap, schemaKeys);

  const bosBytes = bosSerialize(obj, schemaMap);
  const tamBos = bosBytes.length;

  // A) JSON -> Deflate -> Base64
  const defJson = zlib.deflateSync(rawJson, { level: 9 });
  const finalA = defJson.toString('base64url');

  // B) JSON -> BOS -> Deflate -> Base64
  const defBos = zlib.deflateSync(bosBytes, { level: 9 });
  const finalB = defBos.toString('base64url');

  // C) JSON -> BOS -> Deflate -> Hex
  const finalC = defBos.toString('hex');

  // D) JSON -> Deflate -> Hex
  const finalD = defJson.toString('hex');

  // E) Deflate with schema-derived dictionary
  const dictParts = [];
  schemaKeys.forEach((keys, i) => {
    if (i > 0) dictParts.push(Buffer.from('|'));
    dictParts.push(Buffer.from(keys.join(','), 'utf8'));
  });
  const fullDict = Buffer.concat(dictParts);
  const schemaDict = fullDict.subarray(0, Math.min(fullDict.length, 32768));

  let finalE = null;
  let finalEError = null;
  try {
    finalE = dictDeflate(rawJson, schemaDict).toString('base64url');
  } catch (e) {
    finalEError = e.message;
  }

  return {
    obj, rawJson, tamJson,
    schemaKeys, schemaMap,
    bosBytes, tamBos,
    finalA, finalB, finalC, finalD, finalE, finalEError,
    schemaDictLen: schemaDict.length,
  };
})();
// Suppress unhandled-rejection noise before tests run; the error still surfaces
// when tests await dataPromise.
dataPromise.catch(() => {});

// ---------- tests ----------

test('loads remote projectium JSON', async () => {
  const s = await dataPromise;
  assert.ok(s.obj, 'obj should be loaded');
  assert.ok(s.tamJson > 0, 'JSON should not be empty');
  assert.match(REMOTE_URL, /\.deflate(?:$|[?#])/i, 'default source should be a Deflate file');
  console.log(`original JSON (minified): ${s.tamJson.toLocaleString()} bytes`);
});

test('collects schemas', async () => {
  const s = await dataPromise;
  console.log(`Schemas found: ${s.schemaKeys.length}`);
  s.schemaKeys.forEach((keys, id) => {
    console.log(`  ID ${String(id).padStart(3)} -> ${JSON.stringify(keys)}`);
  });
  assert.ok(s.schemaKeys.length > 0);
});

test('BOS binary is produced', async () => {
  const s = await dataPromise;
  console.log(`binary BOS (before deflate): ${s.tamBos.toLocaleString()} bytes`);
  assert.ok(s.tamBos > 0);
  assert.ok(Buffer.isBuffer(s.bosBytes));
});

test('pipeline A: JSON -> Deflate -> Base64', async () => {
  const s = await dataPromise;
  assert.ok(s.finalA.length > 0);
  console.log(`A) ${s.finalA.length.toLocaleString()} chars`);
});

test('pipeline B: JSON -> BOS -> Deflate -> Base64', async () => {
  const s = await dataPromise;
  assert.ok(s.finalB.length > 0);
  console.log(`B) ${s.finalB.length.toLocaleString()} chars`);
});

test('pipeline C: JSON -> BOS -> Deflate -> Hex', async () => {
  const s = await dataPromise;
  assert.ok(s.finalC.length > 0);
  console.log(`C) ${s.finalC.length.toLocaleString()} chars`);
});

test('pipeline D: JSON -> Deflate -> Hex', async () => {
  const s = await dataPromise;
  assert.ok(s.finalD.length > 0);
  console.log(`D) ${s.finalD.length.toLocaleString()} chars`);
});

test('pipeline E: JSON -> Deflate(dict=schema) -> Base64', async () => {
  const s = await dataPromise;
  if (s.finalEError) {
    console.log(`E) Deflate with dictionary failed: ${s.finalEError}`);
    assert.fail(`dictionary deflate failed: ${s.finalEError}`);
  }
  assert.ok(s.finalE.length > 0);
  console.log(
    `E) ${s.finalE.length.toLocaleString()} chars (dict=${s.schemaDictLen} bytes)`
  );
});

test('summary: reduction relative to original JSON', async () => {
  const s = await dataPromise;
  const rows = [
    ['A) Deflate + Base64', s.finalA.length],
    ['B) BOS + Deflate + Base64', s.finalB.length],
    ['C) BOS + Deflate + Hex', s.finalC.length],
    ['D) Deflate + Hex', s.finalD.length],
  ];
  if (s.finalE !== null) rows.push(['E) Deflate(dict) + Base64', s.finalE.length]);

  console.log('\nReduction relative to original JSON:');
  for (const [name, tam] of rows) {
    const pct = (100 * tam / s.tamJson).toFixed(2);
    console.log(
      `  ${name.padEnd(30)} ${pct.padStart(6)}% of original JSON (${tam.toLocaleString()} chars)`
    );
  }

  // Sanity: every pipeline should beat the raw JSON.
  for (const [name, tam] of rows) {
    assert.ok(tam < s.tamJson, `${name} should be smaller than raw JSON`);
  }
});
