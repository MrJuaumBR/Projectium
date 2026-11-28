"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../projectium-core.js");

function documentWith(nodes = [], edges = []) {
  return { format: "projectium", version: 1, nodes, edges };
}

function node(id, type = "task", overrides = {}) {
  return { id, type, x: 0, y: 0, ...overrides };
}

test("validates Projectium v1 envelope, IDs, node types, and edge endpoints", () => {
  const doc = documentWith([node("a"), node("b", "todo")], [
    { id: "e1", from: "a", to: "b", kind: "depends" },
  ]);
  assert.deepEqual(core.validateDocument(doc), { ok: true });
  assert.equal(core.validateDocument({ ...doc, version: 2 }).ok, false);
  assert.match(core.validateDocument(documentWith([node("a"), node("a")])).message, /IDs/);
  assert.match(core.validateDocument(documentWith([node("a")], [
    { id: "edge", from: "a", to: "missing", kind: "relates" },
  ])).message, /órfã/);
});

test("normalizes without mutating legacy flat and one-level Todo checklist data", () => {
  const original = documentWith([
    node("list", "todo", {
      items: [
        "legacy string item",
        { id: "parent", text: "parent", completed: true, children: [
          { id: "child", text: "child", completed: true },
        ] },
      ],
    }),
  ]);
  const normalized = core.normalizeDocument(original);
  assert.deepEqual(original.nodes[0].items[0], "legacy string item");
  assert.deepEqual(normalized.nodes[0].items[0], { id: "item_1", text: "legacy string item", completed: false });
  assert.deepEqual(normalized.nodes[0].items[1].children, [
    { id: "child", text: "child", completed: true },
  ]);
  assert.equal(normalized.version, 1);
  assert.equal(normalized.nodes[0].width, 250);
  assert.deepEqual(normalized.edges, []);
});

test("normalization rejects invalid documents", () => {
  assert.throws(() => core.normalizeDocument({ format: "other", version: 1, nodes: [], edges: [] }), /Formato incompatível/);
});

test("enforces existing top-level groups as the only group parents", () => {
  assert.equal(core.validateDocument(documentWith([
    node("g", "group"), node("a", "task", { parentGroupId: "g" }),
  ])).ok, true);
  assert.match(core.validateDocument(documentWith([
    node("g", "group", { parentGroupId: "outer" }),
  ])).message, /Grupos não podem ser filhos/);
  assert.match(core.validateDocument(documentWith([
    node("a", "task", { parentGroupId: "missing" }),
  ])).message, /top-level group/);
});

test("validates Todo children recursively while rejecting depth beyond one level", () => {
  const base = documentWith([node("todo", "todo", { items: [{ id: "p", text: "Parent", children: [{ id: "c", text: "Child" }] }] })]);
  assert.deepEqual(core.validateDocument(base), { ok: true });
  const deep = structuredClone(base);
  deep.nodes[0].items[0].children[0].children = [{ id: "g", text: "Grandchild" }];
  assert.match(core.validateDocument(deep).message, /subtarefa inválida/i);
  const wrongType = structuredClone(base);
  wrongType.nodes[0].items[0].children[0].completed = "yes";
  assert.match(core.validateDocument(wrongType).message, /subtarefa inválida/i);
  const legacyFlat = documentWith([node("legacy", "todo", { items: ["old row", { text: "old object" }] })]);
  assert.equal(core.validateDocument(legacyFlat).ok, true);
  assert.equal(core.normalizeDocument(legacyFlat).nodes[0].items.length, 2);
});

test("repairs legacy Todo child rows for recovery while strict validation remains available", () => {
  const legacy = documentWith([node("todo", "todo", { items: [{
    id: "parent", text: "Parent", children: [
      { id: "deep", text: "Child", completed: "yes", children: [{ text: "Unsupported grandchild" }] },
      null,
      "Legacy child row",
    ],
  }] })]);
  assert.match(core.validateDocument(legacy).message, /subtarefa inválida/i);
  const repaired = core.repairLegacyTodoChildren(legacy);
  assert.equal(core.validateDocument(repaired).ok, true);
  assert.deepEqual(repaired.nodes[0].items[0].children, [
    { id: "deep", text: "Child", completed: true },
    "Legacy child row",
  ]);
  assert.equal(legacy.nodes[0].items[0].children[0].children.length, 1, "repair must not mutate the stored source");
});

test("Todo completion requires at least one top-level item and all parent/child rows complete", () => {
  assert.equal(core.isTodoComplete([]), false);
  assert.equal(core.isTodoComplete({ type: "todo", items: [] }), false);
  assert.equal(core.isTodoComplete({ items: [{ completed: true }] }), true);
  assert.equal(core.isTodoComplete({ items: [{ completed: true, children: [{ completed: false }] }] }), false);
  assert.equal(core.isTodoComplete({ items: [{ completed: true, children: [{ completed: true }] }] }), true);
  assert.equal(core.deriveNodeStatus(node("todo", "todo", { items: [{ completed: true }] })), "done");
  assert.equal(core.deriveNodeStatus(node("todo", "todo", { items: [{ completed: false }] })), "open");
});

test("derives task status from completed dependency sources including Todo completion", () => {
  const todo = node("todo", "todo", { items: [{ completed: true }] });
  const task = node("task");
  const edge = { id: "e", from: "todo", to: "task", kind: "depends" };
  assert.equal(core.deriveNodeStatus(task, [edge], [todo, task]), "doing");
  assert.equal(core.deriveNodeStatus(task, [edge], [node("todo", "todo", { items: [{ completed: false }] }), task]), "blocked");
  assert.equal(core.deriveNodeStatus(node("done", "task", { completedAt: "2026-01-01" }), [edge], [todo, task]), "done");
  assert.equal(core.deriveNodeStatus(node("free"), [], []), "unlocked");
});

test("detects dependency cycles and safely accepts acyclic graphs", () => {
  const nodes = [node("a"), node("b"), node("c")];
  const edges = [
    { id: "e1", from: "a", to: "b", kind: "depends" },
    { id: "e2", from: "b", to: "c", kind: "depends" },
  ];
  assert.equal(core.hasDependencyCycle(nodes, edges), false);
  assert.equal(core.wouldCreateDependencyCycle(nodes, edges, "c", "a"), true);
  assert.equal(core.wouldCreateDependencyCycle(nodes, edges, "a", "c"), false);
  assert.equal(core.hasDependencyCycle(nodes, [...edges, { id: "e3", from: "c", to: "a", kind: "depends" }]), true);
  assert.equal(core.hasDependencyCycle(nodes, [...edges, { id: "rel", from: "c", to: "a", kind: "relates" }]), false);
  assert.equal(core.wouldCreateDependencyCycle(nodes, edges, "a", "a"), true);
});

test("maps endpoints inside collapsed groups to the visible group and drops internalized edges", () => {
  const group = node("group", "group", { x: 20, y: 30, width: 300, height: 200, collapsed: true });
  const child = node("child", "task", { x: 40, y: 60, parentGroupId: "group" });
  const outside = node("outside", "note", { x: 500, y: 80 });
  const nodes = [group, child, outside];
  const resolved = core.visibleEdgeEndpoints({ from: "child", to: "outside" }, nodes);
  assert.equal(resolved.from.id, "group");
  assert.equal(resolved.to.id, "outside");
  assert.equal(core.visibleEdgeEndpoints({ from: "child", to: "group" }, nodes), null);
  assert.equal(core.hiddenByCollapsedGroup(child, nodes), true);
  const geometry = core.routeConnection(resolved.from, resolved.to, { curve: "orthogonal" });
  assert.match(geometry.path, /^M /);
  assert.equal(geometry.start.x, group.x + group.width);
  assert.equal(geometry.start.y, group.y + 24);
});

test("routes free and orthogonal edges with finite endpoints and optional offsets", () => {
  const a = node("a", "task", { x: 0, y: 0, width: 200, height: 100 });
  const b = node("b", "todo", { x: 400, y: 220 });
  for (const curve of ["free", "orthogonal"]) {
    const route = core.routeConnection(a, b, { curve, offset: { x: 10, y: 15 } });
    assert.match(route.path, /^M /);
    for (const coordinate of [route.start.x, route.start.y, route.end.x, route.end.y]) assert.ok(Number.isFinite(coordinate));
  }
});

test("routes both connection curve modes around blocking nodes", () => {
  const from = node("from", "task", { x: 0, y: 0, width: 100, height: 80 });
  const to = node("to", "note", { x: 500, y: 0, width: 100, height: 80 });
  const obstacle = node("obstacle", "chart", { x: 210, y: 5, width: 120, height: 70 });
  const padding = 16;
  const blocked = {
    left: obstacle.x - padding,
    top: obstacle.y - padding,
    right: obstacle.x + obstacle.width + padding,
    bottom: obstacle.y + obstacle.height + padding,
  };
  for (const curve of ["free", "orthogonal"]) {
    const route = core.routeConnection(from, to, { curve, obstacles: [obstacle], padding });
    const points = [...route.path.matchAll(/[ML]\s*(-?[\d.]+)\s+(-?[\d.]+)/g)]
      .map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
    assert.ok(points.length > 2, `${curve} mode should detour around the obstacle`);
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1], b = points[index];
      const crosses = Math.abs(a.y - b.y) < 0.01
        ? a.y > blocked.top && a.y < blocked.bottom && Math.max(Math.min(a.x, b.x), blocked.left) < Math.min(Math.max(a.x, b.x), blocked.right)
        : a.x > blocked.left && a.x < blocked.right && Math.max(Math.min(a.y, b.y), blocked.top) < Math.min(Math.max(a.y, b.y), blocked.bottom);
      assert.equal(crosses, false, `${curve} path segment should not cross the padded obstacle`);
    }
  }
});

test("does not treat an expanded parent group containing an endpoint as an obstacle", () => {
  const group = node("group", "group", { x: 0, y: 0, width: 400, height: 300 });
  const child = node("child", "task", { x: 100, y: 100, parentGroupId: "group" });
  const outside = node("outside", "note", { x: 600, y: 100 });
  const route = core.routeConnection(child, outside, { curve: "free", obstacles: [group] });
  assert.match(route.path, / C /, "a containing group should not force an artificial obstacle detour");
});

test("auto-layout honors dimensions, bounds, dependencies, and non-overlap", () => {
  const input = [
    node("a", "task", { width: 220, height: 140 }),
    node("b", "todo", { width: 280, height: 190 }),
    node("c", "group", { width: 360, height: 250 }),
    node("d", "note"),
  ];
  const edges = [
    { id: "ab", from: "a", to: "b", kind: "depends" },
    { id: "cd", from: "c", to: "d", kind: "depends" },
  ];
  const result = core.autoLayout(input, edges, { x: 12, y: 24, columnGap: 40, rowGap: 20 });
  assert.equal(input[0].x, 0, "layout must not mutate caller data");
  assert.equal(result.nodes.length, input.length);
  assert.ok(result.positions.b.x > result.positions.a.x);
  assert.ok(result.positions.d.x > result.positions.c.x);
  assert.equal(result.bounds.x, 12);
  assert.equal(result.bounds.y, 24);
  assert.equal(result.bounds.maxX, Math.max(...result.nodes.map((item) => item.x + core.effectiveSize(item).width)));
  for (let i = 0; i < result.nodes.length; i += 1) {
    for (let j = i + 1; j < result.nodes.length; j += 1) {
      const a = result.nodes[i], b = result.nodes[j];
      const as = core.effectiveSize(a), bs = core.effectiveSize(b);
      const overlaps = a.x < b.x + bs.width && a.x + as.width > b.x && a.y < b.y + bs.height && a.y + as.height > b.y;
      assert.equal(overlaps, false, `${a.id} and ${b.id} should not overlap`);
    }
  }
});
