/*
 * Projectium workspace persistence (dependency-free ES module).
 *
 * Public API (initialize with `await init(options)` before other calls):
 *   init({ workspaceId = "default", debounceMs = 2000, databaseName }) -> { workspace, readOnly, storage }
 *   list() -> workspace records[]; load(id = activeId) -> workspace record | null
 *   save(doc, { id, name }) -> saved record; schedule(doc, options) -> debounced Promise
 *   flush() -> pending write result; saveAs(doc, name) -> new workspace record
 *   linkFileHandle(id, handle), queryFilePermission(id), reconnectFileHandle(id, { requestPermission })
 *   snapshot(id), restore(id, snapshotId), manualExport(id, { download }) -> backup metadata + JSON
 *   downloadBackup(backup, filename), requestPersistentStorage(), storageStatus(), close()
 *
 * Workspace document data is opaque: Projectium's current shape is {format, version,
 * meta, viewport, settings, nodes, edges}. IndexedDB is primary; OPFS mirrors each
 * revision when supported. File System Access API operations are opt-in. Browser
 * storage remains subject to user/browser cleanup and quotas; no API here can prevent it.
 */

export const SNAPSHOT_MAX_COUNT = 10;
export const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_DEBOUNCE_MS = 2000;
export const LEGACY_STORAGE_KEY = "projectium:document:v1";
const DB_VERSION = 1;
const DB_NAME = "projectium-workspaces";
const STORES = { workspaces: "workspaces", snapshots: "snapshots", appMeta: "appMeta" };
const SNAPSHOT_PREFIX = "snapshot:";

let state = null;
const fallbackMemory = { workspaces: new Map(), snapshots: new Map(), appMeta: new Map() };

const clone = (value) => {
  if (typeof structuredClone === "function") {
    try { return structuredClone(value); } catch { /* fall through */ }
  }
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
};
const timestamp = () => new Date().toISOString();
const makeId = () => globalThis.crypto?.randomUUID?.() || `workspace-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const bytesOf = (value) => {
  const text = JSON.stringify(value);
  return typeof TextEncoder === "function" ? new TextEncoder().encode(text).byteLength : unescape(encodeURIComponent(text)).length;
};
const recordShape = (record) => ({
  id: String(record.id),
  name: String(record.name || "Untitled workspace"),
  doc: clone(record.doc),
  revision: Math.max(0, Number(record.revision) || 0),
  updatedAt: record.updatedAt || timestamp(),
  fileHandleId: record.fileHandleId || null,
  lastFileWriteRevision: Number.isFinite(record.lastFileWriteRevision) ? record.lastFileWriteRevision : 0,
  lastManualExportRevision: Number.isFinite(record.lastManualExportRevision) ? record.lastManualExportRevision : 0,
});

function requireState() {
  if (!state) throw new Error("Call init() before using workspace storage.");
  return state;
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function openDatabase(name) {
  if (!globalThis.indexedDB?.open) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let request;
    try { request = indexedDB.open(name, DB_VERSION); } catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.workspaces)) db.createObjectStore(STORES.workspaces, { keyPath: "id" });
      if (!db.objectStoreNames.contains(STORES.snapshots)) {
        const snapshots = db.createObjectStore(STORES.snapshots, { keyPath: "id" });
        snapshots.createIndex("workspaceId", "workspaceId", { unique: false });
        snapshots.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.appMeta)) db.createObjectStore(STORES.appMeta, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open IndexedDB"));
    request.onblocked = () => reject(new Error("IndexedDB upgrade is blocked by another tab"));
  });
}

function createStoreAdapter(db, memory) {
  return {
    async get(storeName, key) {
      if (!db) return clone(memory[storeName].get(key));
      const tx = db.transaction(storeName, "readonly");
      return idbRequest(tx.objectStore(storeName).get(key));
    },
    async put(storeName, value) {
      if (!db) { memory[storeName].set(value.id ?? value.key, clone(value)); return clone(value); }
      const tx = db.transaction(storeName, "readwrite");
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error || new Error(`IndexedDB write failed: ${storeName}`));
      });
      tx.objectStore(storeName).put(value);
      await done;
      return clone(value);
    },
    async delete(storeName, key) {
      if (!db) { memory[storeName].delete(key); return; }
      const tx = db.transaction(storeName, "readwrite");
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error || new Error(`IndexedDB delete failed: ${storeName}`));
      });
      tx.objectStore(storeName).delete(key);
      await done;
    },
    async all(storeName) {
      if (!db) return [...memory[storeName].values()].map(clone);
      const tx = db.transaction(storeName, "readonly");
      return idbRequest(tx.objectStore(storeName).getAll());
    },
  };
}

function announce(s, message) {
  try { s.channel?.postMessage({ ...message, sender: s.tabId, sentAt: Date.now() }); } catch { /* optional */ }
}

function setOwner(s, ownerId) {
  s.ownerId = ownerId || null;
  s.readOnly = Boolean(s.ownerId && s.ownerId !== s.tabId);
}

function startChannel(s) {
  if (typeof BroadcastChannel !== "function") return Promise.resolve();
  try {
    s.channel = new BroadcastChannel(`projectium-workspace:${s.activeId}`);
    s.channel.onmessage = (event) => {
      const message = event.data;
      if (!message || message.sender === s.tabId) return;
      if (message.type === "hello" && s.ownerId === s.tabId) {
        announce(s, { type: "owner" });
      } else if (message.type === "owner") {
        if (!s.ownerId || message.sender < s.ownerId) setOwner(s, message.sender);
      } else if (message.type === "release" && s.ownerId === message.sender) {
        setOwner(s, null);
        announce(s, { type: "hello" });
        setTimeout(() => {
          if (!s.ownerId) { setOwner(s, s.tabId); announce(s, { type: "owner" }); }
        }, 30);
      }
    };
    announce(s, { type: "hello" });
    return new Promise((resolve) => setTimeout(() => {
      if (!s.ownerId) { setOwner(s, s.tabId); announce(s, { type: "owner" }); }
      resolve();
    }, 60));
  } catch {
    s.channel = null;
    return Promise.resolve();
  }
}

async function opfsFile(s, id, create = false) {
  if (s.options.forceMemory || !globalThis.navigator?.storage?.getDirectory) return null;
  try {
    s.opfsRoot ||= await navigator.storage.getDirectory();
    return await s.opfsRoot.getFileHandle(`workspace-${encodeURIComponent(id)}.json`, { create });
  } catch { return null; }
}

async function readMirror(s, id) {
  const handle = await opfsFile(s, id, false);
  if (!handle) return null;
  try {
    const file = await handle.getFile();
    const parsed = JSON.parse(await file.text());
    if (parsed && parsed.id === id && Number.isFinite(Number(parsed.revision)) && parsed.doc && typeof parsed.doc === "object") {
      return { ...recordShape(parsed), revision: Number(parsed.revision) };
    }
  } catch { /* a corrupt or unavailable mirror is not authoritative */ }
  return null;
}

async function writeMirror(s, record) {
  const handle = await opfsFile(s, record.id, true);
  if (!handle || typeof handle.createWritable !== "function") return false;
  try {
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(record));
    await writable.close();
    return true;
  } catch { return false; }
}

async function reconcile(s, id) {
  const dbRecord = await s.store.get(STORES.workspaces, id);
  const mirror = await readMirror(s, id);
  if (mirror && (!dbRecord || mirror.revision > dbRecord.revision)) {
    await s.store.put(STORES.workspaces, recordShape(mirror));
    return recordShape(mirror);
  }
  if (dbRecord && (!mirror || dbRecord.revision > mirror.revision)) await writeMirror(s, recordShape(dbRecord));
  return dbRecord ? recordShape(dbRecord) : mirror ? recordShape(mirror) : null;
}

async function recoverMirrors(s) {
  if (s.options.forceMemory || !globalThis.navigator?.storage?.getDirectory) return;
  try {
    s.opfsRoot ||= await navigator.storage.getDirectory();
    for await (const [name, handle] of s.opfsRoot.entries()) {
      if (handle.kind !== "file" || !name.startsWith("workspace-") || !name.endsWith(".json")) continue;
      let id;
      try { id = decodeURIComponent(name.slice(10, -5)); } catch { continue; }
      const mirror = await readMirror(s, id);
      if (!mirror) continue;
      const current = await s.store.get(STORES.workspaces, id);
      if (!current || mirror.revision > current.revision) await s.store.put(STORES.workspaces, recordShape(mirror));
    }
  } catch { /* OPFS enumeration is optional and may be unavailable. */ }
}

async function migrateLegacy(s) {
  const markerKey = "legacy-document-v1-migrated";
  if (await s.store.get(STORES.appMeta, markerKey)) return;
  let raw = null;
  try { raw = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY) ?? null; } catch { /* storage may be denied */ }
  if (!raw) {
    await s.store.put(STORES.appMeta, { key: markerKey, value: true, completedAt: timestamp() });
    return;
  }
  let doc;
  try { doc = JSON.parse(raw); } catch { return; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return;
  const existing = await s.store.get(STORES.workspaces, s.activeId);
  if (!existing) {
    const name = String(doc.meta?.workspace || "Meu projeto");
    await s.store.put(STORES.workspaces, recordShape({
      id: s.activeId, name, doc, revision: 1,
      updatedAt: doc.meta?.updatedAt || timestamp(),
      fileHandleId: null, lastFileWriteRevision: 0, lastManualExportRevision: 0,
    }));
    await writeMirror(s, await s.store.get(STORES.workspaces, s.activeId));
  }
  // A marker is written only after the durable workspace write succeeds. In a
  // memory-only run, retain the legacy copy because it is not durably migrated.
  if (s.db) {
    await s.store.put(STORES.appMeta, { key: markerKey, value: true, completedAt: timestamp() });
    try { globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY); } catch { /* retain source if cleanup is denied */ }
  } else {
    await s.store.put(STORES.appMeta, { key: markerKey, value: true, completedAt: timestamp(), memoryOnly: true });
  }
}

async function getFileHandle(s, id) {
  const record = await s.store.get(STORES.workspaces, id);
  if (!record?.fileHandleId) return null;
  if (s.volatileHandles.has(record.fileHandleId)) return s.volatileHandles.get(record.fileHandleId);
  const saved = await s.store.get(STORES.appMeta, `fileHandle:${record.fileHandleId}`);
  return saved?.handle || null;
}

async function checkLinkedFileConflict(s, record) {
  if (!record.fileHandleId) return null;
  const handle = await getFileHandle(s, record.id);
  if (!handle || typeof handle.getFile !== "function") return { unavailable: true, reason: "file-unavailable" };
  try {
    if (typeof handle.queryPermission === "function") {
      const permission = await handle.queryPermission({ mode: "readwrite" });
      if (permission !== "granted") return { unavailable: true, reason: `permission-${permission}` };
    }
  } catch { return { unavailable: true, reason: "permission-error" }; }
  try {
    const file = await handle.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    const parsed = JSON.parse(text);
    const fileRevision = Number(parsed?.meta?.revision);
    if (Number.isFinite(fileRevision) && fileRevision > Number(record.revision || 0)) {
      return { conflict: true, handle, doc: parsed, fileRevision, workspaceRevision: Number(record.revision || 0) };
    }
    return { handle };
  } catch {
    // Missing permission/file access should not block durable local saves.
    return { unavailable: true, reason: "file-unavailable" };
  }
}

async function writeLinkedFile(handle, record) {
  if (!handle || typeof handle.createWritable !== "function") return false;
  const exported = clone(record.doc);
  exported.meta = { ...(exported.meta || {}), revision: record.revision };
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(exported, null, 2));
  await writable.close();
  return true;
}

async function commit(s, doc, options = {}) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new TypeError("save() expects a document object.");
  const id = String(options.id || s.activeId);
  if (s.readOnly && id === s.activeId) throw new Error("This tab is read-only because another tab owns this workspace.");
  const previous = await s.store.get(STORES.workspaces, id);
  if (previous && JSON.stringify(previous.doc) !== JSON.stringify(doc)) {
    try { await snapshot(id); } catch { /* A full/quota-limited snapshot store must not block the current save. */ }
  }
  const nextRevision = (Number(previous?.revision) || 0) + 1;
  const updatedAt = timestamp();
  const name = String(options.name || doc.meta?.workspace || previous?.name || "Untitled workspace");
  const record = recordShape({
    id, name, doc, revision: nextRevision, updatedAt,
    fileHandleId: previous?.fileHandleId || null,
    lastFileWriteRevision: previous?.lastFileWriteRevision || 0,
    lastManualExportRevision: previous?.lastManualExportRevision || 0,
  });
  await s.store.put(STORES.workspaces, record);
  await writeMirror(s, record);
  const linked = previous ? await checkLinkedFileConflict(s, previous) : null;
  if (linked?.conflict) {
    record.fileWriteError = "newer-file-revision";
    record.fileConflict = { fileRevision: linked.fileRevision, workspaceRevision: linked.workspaceRevision };
  } else if (linked?.unavailable) {
    record.fileWriteError = linked.reason;
  } else if (linked?.handle) {
    try {
      if (await writeLinkedFile(linked.handle, record)) {
        record.lastFileWriteRevision = record.revision;
        await s.store.put(STORES.workspaces, record);
        await writeMirror(s, record);
      }
    } catch (error) {
      record.fileWriteError = error?.message || String(error);
    }
  }
  announce(s, { type: "saved", revision: record.revision });
  return clone(record);
}

function queueWrite(s, doc, options, immediate) {
  const promise = new Promise((resolve, reject) => s.pendingResolvers.push({ resolve, reject }));
  s.pending = { doc: clone(doc), options: { ...(s.pending?.options || {}), ...options } };
  if (s.timer) clearTimeout(s.timer);
  if (immediate) void flush().catch(() => {});
  else s.timer = setTimeout(() => { s.timer = null; void flush().catch(() => {}); }, s.debounceMs);
  return promise;
}

export async function init(options = {}) {
  if (state) await close();
  const activeId = String(options.workspaceId || "default");
  let db = null;
  if (!options.forceMemory) {
    try { db = await openDatabase(options.databaseName || DB_NAME); } catch { db = null; }
  }
  const memory = fallbackMemory;
  state = {
    options, db, memory, store: createStoreAdapter(db, memory), activeId,
    debounceMs: Math.max(0, Number.isFinite(options.debounceMs) ? options.debounceMs : DEFAULT_DEBOUNCE_MS),
    tabId: makeId(), channel: null, ownerId: null, readOnly: false,
    pending: null, pendingResolvers: [], timer: null, tail: Promise.resolve(), opfsRoot: null, volatileHandles: new Map(), lastSnapshotTime: 0,
  };
  const s = state;
  await migrateLegacy(s);
  await recoverMirrors(s);
  const records = await s.store.all(STORES.workspaces);
  for (const record of records) await reconcile(s, record.id);
  const workspace = await reconcile(s, activeId);
  await startChannel(s);
  return { workspace, readOnly: s.readOnly, storage: db ? "indexeddb" : "memory" };
}

export async function list() {
  const s = requireState();
  return (await s.store.all(STORES.workspaces)).map(recordShape).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function load(id = requireState().activeId) {
  const s = requireState();
  return reconcile(s, String(id));
}

export function save(doc, options = {}) {
  return queueWrite(requireState(), doc, options, true);
}

export function schedule(doc, options = {}) {
  return queueWrite(requireState(), doc, options, false);
}

export async function flush() {
  const s = requireState();
  if (s.timer) { clearTimeout(s.timer); s.timer = null; }
  if (!s.pending) return s.tail;
  const pending = s.pending;
  const resolvers = s.pendingResolvers.splice(0);
  s.pending = null;
  s.tail = s.tail.catch(() => {}).then(() => commit(s, pending.doc, pending.options));
  try {
    const result = await s.tail;
    resolvers.forEach(({ resolve }) => resolve(clone(result)));
    return result;
  } catch (error) {
    resolvers.forEach(({ reject }) => reject(error));
    throw error;
  }
}

export async function saveAs(doc, name = doc?.meta?.workspace || "Untitled workspace") {
  const id = makeId();
  return save(doc, { id, name });
}

export async function linkFileHandle(id = requireState().activeId, handle) {
  const s = requireState();
  if (s.readOnly) throw new Error("This workspace is read-only in the current tab.");
  if (handle === undefined) { handle = id; id = s.activeId; }
  if (!handle || typeof handle.getFile !== "function" || typeof handle.createWritable !== "function") {
    throw new TypeError("A File System Access file handle is required.");
  }
  const record = await s.store.get(STORES.workspaces, String(id));
  if (!record) throw new Error(`Workspace not found: ${id}`);
  const fileHandleId = makeId();
  if (s.db) {
    try { await s.store.put(STORES.appMeta, { key: `fileHandle:${fileHandleId}`, handle }); }
    catch { return { linked: false, reason: "handle-storage-unavailable" }; }
  } else s.volatileHandles.set(fileHandleId, handle);
  record.fileHandleId = fileHandleId;
  await s.store.put(STORES.workspaces, recordShape(record));
  return { linked: true, fileHandleId, persistent: Boolean(s.db) };
}

/** Inspect the persisted linked file without changing either copy. */
export async function getLinkedFileStatus(id = requireState().activeId) {
  const s = requireState();
  const key = String(id);
  const record = await s.store.get(STORES.workspaces, key);
  if (!record?.fileHandleId) return { linked: false, state: "unlinked" };
  const handle = await getFileHandle(s, key);
  if (!handle) return { linked: true, state: "unavailable", reason: "handle-missing" };
  let permission = "granted";
  try { if (handle.queryPermission) permission = await handle.queryPermission({ mode: "readwrite" }); }
  catch { permission = "error"; }
  if (permission !== "granted") return { linked: true, state: "reconnect", permission, name: handle.name || "Projectium JSON" };
  try {
    const file = await handle.getFile();
    const text = await file.text();
    const doc = text.trim() ? JSON.parse(text) : null;
    const revision = Number(doc?.meta?.revision) || 0;
    return { linked: true, state: revision > record.revision ? "conflict" : "current", permission, name: handle.name || "Projectium JSON", revision, workspaceRevision: record.revision, doc };
  } catch (error) {
    return { linked: true, state: "unavailable", reason: error?.message || "file-unavailable", permission, name: handle.name || "Projectium JSON" };
  }
}

/** Apply the user's explicit Keep file / Keep browser choice after a revision conflict. */
export async function resolveLinkedFileConflict(id = requireState().activeId, choice) {
  const s = requireState();
  if (s.readOnly) throw new Error("This workspace is read-only in the current tab.");
  const key = String(id);
  const record = await s.store.get(STORES.workspaces, key);
  if (!record?.fileHandleId) throw new Error("No linked file is available for this workspace.");
  const status = await getLinkedFileStatus(key);
  if (status.state !== "conflict") throw new Error("The linked file no longer has a newer revision.");
  if (choice === "file") {
    if (!status.doc || status.doc.format !== "projectium" || !Array.isArray(status.doc.nodes) || !Array.isArray(status.doc.edges)) throw new Error("The linked file does not contain a valid Projectium document.");
    const resolved = recordShape({ ...record, doc: status.doc, revision: status.revision, updatedAt: timestamp(), lastFileWriteRevision: status.revision });
    await s.store.put(STORES.workspaces, resolved);
    await writeMirror(s, resolved);
    return resolved;
  }
  if (choice === "browser") {
    // Establish the file revision as a baseline; the next save writes as N+1.
    const resolved = recordShape({ ...record, revision: status.revision, updatedAt: timestamp() });
    await s.store.put(STORES.workspaces, resolved);
    await writeMirror(s, resolved);
    return resolved;
  }
  throw new Error("Unknown conflict choice.");
}

export async function queryFilePermission(id = requireState().activeId) {
  const s = requireState();
  const handle = await getFileHandle(s, String(id));
  if (!handle) return { supported: false, state: "unavailable" };
  if (typeof handle.queryPermission !== "function") return { supported: false, state: "unknown" };
  try { return { supported: true, state: await handle.queryPermission({ mode: "readwrite" }) }; }
  catch (error) { return { supported: true, state: "error", error: error?.message || String(error) }; }
}

export async function reconnectFileHandle(id = requireState().activeId, { requestPermission = false } = {}) {
  const s = requireState();
  const handle = await getFileHandle(s, String(id));
  if (!handle) return { connected: false, reason: "not-linked" };
  let permission = "granted";
  try {
    if (typeof handle.queryPermission === "function") permission = await handle.queryPermission({ mode: "readwrite" });
    if (permission !== "granted" && requestPermission && typeof handle.requestPermission === "function") {
      permission = await handle.requestPermission({ mode: "readwrite" });
    }
  } catch (error) { return { connected: false, reason: "permission-error", error: error?.message || String(error) }; }
  return { connected: permission === "granted", permission, handle };
}

export async function snapshot(id = requireState().activeId) {
  const s = requireState();
  const record = await load(String(id));
  if (!record) throw new Error(`Workspace not found: ${id}`);
  const bytes = bytesOf(record.doc);
  if (bytes > SNAPSHOT_MAX_BYTES) return { saved: false, reason: "snapshot-exceeds-total-limit", maxBytes: SNAPSHOT_MAX_BYTES };
  s.lastSnapshotTime = Math.max(Date.now(), s.lastSnapshotTime + 1);
  const item = {
    id: `${SNAPSHOT_PREFIX}${record.id}:${s.lastSnapshotTime}:${Math.random().toString(36).slice(2)}`,
    workspaceId: record.id, revision: record.revision, createdAt: new Date(s.lastSnapshotTime).toISOString(),
    createdAtMs: s.lastSnapshotTime, bytes, doc: clone(record.doc),
  };
  await s.store.put(STORES.snapshots, item);
  let items = (await s.store.all(STORES.snapshots)).filter((entry) => entry.workspaceId === record.id).sort((a, b) =>
    (Number(a.createdAtMs) || Date.parse(a.createdAt)) - (Number(b.createdAtMs) || Date.parse(b.createdAt))
  );
  let total = items.reduce((sum, entry) => sum + (Number(entry.bytes) || bytesOf(entry.doc)), 0);
  while (items.length > SNAPSHOT_MAX_COUNT || total > SNAPSHOT_MAX_BYTES) {
    const oldest = items.shift();
    if (!oldest) break;
    total -= Number(oldest.bytes) || bytesOf(oldest.doc);
    await s.store.delete(STORES.snapshots, oldest.id);
  }
  return { saved: true, id: item.id, revision: item.revision, createdAt: item.createdAt, bytes };
}

/** List retained recovery snapshots for a workspace, newest first. */
export async function listSnapshots(id = requireState().activeId) {
  const s = requireState();
  return (await s.store.all(STORES.snapshots))
    .filter((item) => item.workspaceId === String(id))
    .sort((a, b) => (Number(b.createdAtMs) || Date.parse(b.createdAt)) - (Number(a.createdAtMs) || Date.parse(a.createdAt)))
    .map(({ id: snapshotId, revision, createdAt, bytes }) => ({ id: snapshotId, revision, createdAt, bytes }));
}

export async function restore(id = requireState().activeId, snapshotId) {
  const s = requireState();
  const item = await s.store.get(STORES.snapshots, String(snapshotId));
  if (!item || item.workspaceId !== String(id)) throw new Error("Snapshot not found for this workspace.");
  return save(item.doc, { id: String(id) });
}

export async function manualExport(id = requireState().activeId, { download = false } = {}) {
  const s = requireState();
  const record = await load(String(id));
  if (!record) throw new Error(`Workspace not found: ${id}`);
  const exportedAt = timestamp();
  const doc = clone(record.doc);
  doc.meta = { ...(doc.meta || {}), revision: record.revision, backupAt: exportedAt };
  const filename = `${String(record.name || "workspace").replace(/[^\w.-]+/g, "-")}-${exportedAt.replace(/[:.]/g, "-")}.projectium.json`;
  const json = JSON.stringify(doc, null, 2);
  const meta = { key: `manualExport:${record.id}`, exportedAt, revision: record.revision };
  await s.store.put(STORES.appMeta, meta);
  record.lastManualExportRevision = record.revision;
  await s.store.put(STORES.workspaces, recordShape(record));
  const backup = { filename, json, exportedAt, revision: record.revision, workspaceId: record.id };
  if (download) downloadBackup(backup);
  return backup;
}

/** Return the last manual-download revision and timestamp for status UI. */
export async function manualExportStatus(id = requireState().activeId) {
  const s = requireState();
  const record = await s.store.get(STORES.workspaces, String(id));
  const meta = await s.store.get(STORES.appMeta, `manualExport:${id}`);
  return { revision: Number(record?.lastManualExportRevision) || 0, exportedAt: meta?.exportedAt || null };
}

export function downloadBackup(backup, filename = backup?.filename || "projectium-backup.json") {
  if (typeof document === "undefined" || typeof Blob !== "function" || !globalThis.URL?.createObjectURL) return false;
  try {
    const url = URL.createObjectURL(new Blob([backup.json], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    (document.body || document.documentElement).appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch { return false; }
}

export async function requestPersistentStorage() {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return { supported: false, granted: false };
  try { return { supported: true, granted: await navigator.storage.persist() }; }
  catch (error) { return { supported: true, granted: false, error: error?.message || String(error) }; }
}

export async function storageStatus() {
  const s = requireState();
  const status = { backend: s.db ? "indexeddb" : "memory", persistent: null, usage: null, quota: null, opfs: Boolean(s.opfsRoot), readOnly: s.readOnly };
  try { if (navigator.storage?.persisted) status.persistent = await navigator.storage.persisted(); } catch { /* optional */ }
  try {
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate();
      status.usage = Number.isFinite(estimate.usage) ? estimate.usage : null;
      status.quota = Number.isFinite(estimate.quota) ? estimate.quota : null;
    }
  } catch { /* optional */ }
  if (!status.opfs && !s.options.forceMemory) status.opfs = Boolean(s.opfsRoot);
  return status;
}

export async function close() {
  if (!state) return;
  const s = state;
  try { await flush(); } catch { /* keep close best effort */ }
  if (s.timer) clearTimeout(s.timer);
  announce(s, { type: "release" });
  try { s.channel?.close(); } catch { /* optional */ }
  try { s.db?.close(); } catch { /* optional */ }
  if (state === s) state = null;
}
