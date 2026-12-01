import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { decodeBOS, encodeBOS } from "../static/js/projectium-compression.js";

const sample = {
  format: "projectium",
  version: 1,
  meta: { workspace: "BOS test", revision: 3 },
  nodes: [
    { id: "a", type: "task", title: "A", x: 12, y: -4, done: false },
    { id: "b", type: "note", title: "B", x: 240.5, y: 18, done: true },
  ],
  edges: [{ id: "e", from: "a", to: "b", kind: "relates" }],
};

test("BOS encoding is self-contained and round-trips JSON values", () => {
  const encoded = encodeBOS(sample);
  assert.ok(encoded.length > 4);
  assert.deepEqual(decodeBOS(encoded), sample);
});

test("BOS uses a stable payload for equivalent object key order", () => {
  const first = encodeBOS({ b: 2, a: 1, nested: { y: true, x: null } });
  const second = encodeBOS({ nested: { x: null, y: true }, a: 1, b: 2 });
  assert.deepEqual(first, second);
});

test("a Deflate file payload can be inflated before BOS processing", () => {
  const json = JSON.stringify(sample);
  const deflated = zlib.deflateSync(Buffer.from(json, "utf8"));
  const restored = JSON.parse(zlib.inflateSync(deflated).toString("utf8"));
  assert.deepEqual(decodeBOS(encodeBOS(restored)), sample);
});
