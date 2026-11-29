import test from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_STORAGE_KEY,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_COUNT,
  close,
  init,
  linkFileHandle,
  load,
  restore,
  save,
  schedule,
  snapshot,
} from "../static/js/workspace-storage.js";

// Keep this suite deterministic and independent of whether Node exposes the
// browser BroadcastChannel implementation in the current version.
const originalBroadcastChannel = globalThis.BroadcastChannel;
globalThis.BroadcastChannel = undefined;

const legacyDocument = {
  format: "projectium",
  version: 1,
  meta: { workspace: "Migrated plan", updatedAt: "2026-01-02T03:04:05.000Z" },
  viewport: { x: 0, y: 0, zoom: 1 },
  settings: { theme: "dark" },
  nodes: [],
  edges: [],
};
const testDocument = (extra = {}) => ({
  ...structuredClone(legacyDocument),
  meta: { ...legacyDocument.meta },
  ...extra,
});

function mockLocalStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key) { return values.has(key) ? values.get(key) : null; },
      setItem(key, value) { values.set(key, String(value)); },
      removeItem(key) { values.delete(key); },
      _values: values,
    },
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  };
}

let workspaceSequence = 0;
async function start(options = {}) {
  return init({ workspaceId: `workspace-test-${++workspaceSequence}`, forceMemory: true, debounceMs: 35, ...options });
}

test("migrates the legacy localStorage document to the active workspace and retains the source in memory-only fallback", async () => {
  const restoreStorage = mockLocalStorage({ [LEGACY_STORAGE_KEY]: JSON.stringify(legacyDocument) });
  try {
    const result = await start({ workspaceId: "default" });
    assert.equal(result.storage, "memory");
    assert.equal(result.workspace.name, "Migrated plan");
    assert.equal(result.workspace.revision, 1);
    assert.deepEqual(result.workspace.doc, legacyDocument);
    assert.equal(localStorage.getItem(LEGACY_STORAGE_KEY), JSON.stringify(legacyDocument));
  } finally {
    await close();
    restoreStorage();
  }
});

test("debounce coalesces rapid saves into one revision using the newest document", async () => {
  const { workspace } = await start({ debounceMs: 60 });
  try {
    const first = schedule(testDocument({ meta: { workspace: "First" } }));
    const second = schedule(testDocument({ meta: { workspace: "Latest" } }));
    assert.equal(await load(workspace?.id || "workspace-test-2"), null);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.revision, 1);
    assert.equal(b.revision, 1);
    assert.equal((await load(workspace?.id || "workspace-test-2")).doc.meta.workspace, "Latest");
  } finally {
    await close();
  }
});

test("snapshots enforce both maximum count and maximum total bytes per workspace", async () => {
  const result = await start();
  const workspaceId = result.workspace?.id || "workspace-test-3";
  try {
    await save(testDocument(), { id: workspaceId });
    const ids = [];
    for (let index = 0; index < SNAPSHOT_MAX_COUNT + 2; index += 1) {
      ids.push((await snapshot()).id);
    }
    await assert.rejects(restore(workspaceId, ids[0]), /Snapshot not found/);
    assert.equal((await restore(workspaceId, ids.at(-1))).revision, 2);

    const large = testDocument({ payload: "x".repeat(Math.floor(SNAPSHOT_MAX_BYTES * 0.62)) });
    await save(large, { id: workspaceId });
    const largeA = await snapshot(workspaceId);
    const largeB = await snapshot(workspaceId);
    assert.equal(largeA.saved, true);
    assert.equal(largeB.saved, true);
    await assert.rejects(restore(workspaceId, largeA.id), /Snapshot not found/);
    assert.equal((await restore(workspaceId, largeB.id)).doc.payload.length, large.payload.length);
    await save(testDocument({ payload: "x".repeat(Math.ceil(SNAPSHOT_MAX_BYTES * 1.01)) }), { id: workspaceId });
    const tooLarge = await snapshot(workspaceId);
    assert.equal(tooLarge.saved, false);
    assert.equal(tooLarge.reason, "snapshot-exceeds-total-limit");
  } finally {
    await close();
  }
});

test("save preserves a newer linked file revision and keeps the browser edit recoverable", async () => {
  const result = await start();
  const workspaceId = result.workspace?.id || "workspace-test-4";
  try {
    await save(testDocument(), { id: workspaceId });
    let fileRevision = 9;
    const handle = {
      async getFile() {
        return { async text() { return JSON.stringify({ meta: { revision: fileRevision } }); } };
      },
      async createWritable() {
        return { async write(text) { fileRevision = JSON.parse(text).meta.revision; }, async close() {} };
      },
    };
    const linked = await linkFileHandle(workspaceId, handle);
    assert.equal(linked.linked, true);
    assert.equal(linked.persistent, false);
    const saved = await save(testDocument({ extra: "new edit" }), { id: workspaceId });
    assert.equal(saved.revision, 2);
    assert.equal(saved.fileConflict.fileRevision, 9);
    assert.equal((await load(workspaceId)).revision, 2);
    assert.equal(fileRevision, 9, "the newer file must not be overwritten");
    fileRevision = 1;
    assert.equal((await save(testDocument({ extra: "resolved edit" }), { id: workspaceId })).revision, 3);
    assert.equal(fileRevision, 3);
  } finally {
    await close();
  }
});

test.after(async () => {
  await close();
  if (originalBroadcastChannel === undefined) delete globalThis.BroadcastChannel;
  else globalThis.BroadcastChannel = originalBroadcastChannel;
});
