/*
 * Projectium v1 pure-data helpers.
 *
 * Browser ES modules can import this file for its side effect and read
 * globalThis.ProjectiumCore. Node can use require() or import() (CommonJS
 * default export). No browser or Node APIs are required by the helpers.
 */
(function attachProjectiumCore(root, factory) {
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.ProjectiumCore = api;
})(typeof globalThis === "undefined" ? this : globalThis, function createProjectiumCore() {
  "use strict";

  const NODE_TYPES = Object.freeze(["task", "note", "group", "reference", "script", "todo", "chart"]);
  const EDGE_KINDS = Object.freeze(["depends", "relates"]);
  const DEFAULT_META = Object.freeze({ workspace: "Meu projeto", createdAt: "", updatedAt: "" });
  const DEFAULTS = Object.freeze({
    task: { width: 194, height: 112 },
    note: { width: 194, height: 112 },
    group: { width: 300, height: 210 },
    reference: { width: 250, height: 130 },
    script: { width: 270, height: 180 },
    todo: { width: 250, height: 170 },
    chart: { width: 300, height: 220 },
  });
  const MINIMUMS = Object.freeze({
    task: { width: 150, height: 96 }, note: { width: 150, height: 96 },
    group: { width: 260, height: 180 }, reference: { width: 150, height: 96 },
    script: { width: 200, height: 140 }, todo: { width: 150, height: 96 },
    chart: { width: 220, height: 160 },
  });

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  /** Check the structural v1 contract used by app.js; returns {ok} or {ok:false,message}. */
  function validateDocument(input, { allowOlder = false } = {}) {
    if (!isRecord(input)) return { ok: false, message: "O arquivo precisa conter um objeto JSON." };
    if (input.format !== "projectium") return { ok: false, message: "Formato incompatível: esperado projectium." };
    if (input.version !== 1 && !(allowOlder && Number.isInteger(input.version) && input.version < 1))
      return { ok: false, message: "Versão do documento não suportada." };
    if (!Array.isArray(input.nodes) || !Array.isArray(input.edges))
      return { ok: false, message: "nodes e edges precisam ser arrays." };
    const ids = new Set();
    for (const node of input.nodes) {
      if (!node || typeof node.id !== "string" || ids.has(node.id))
        return { ok: false, message: "Há IDs de nodes ausentes ou duplicados." };
      if (!NODE_TYPES.includes(node.type)) return { ok: false, message: `Tipo de node inválido: ${node.type}.` };
      if (node.type === "group" && node.parentGroupId) return { ok: false, message: "Grupos não podem ser filhos de outros grupos." };
      if (node.type === "todo" && node.items !== undefined) {
        if (!Array.isArray(node.items)) return { ok: false, message: "Todo items precisa ser um array." };
        for (const item of node.items) {
          if (typeof item === "string") continue;
          if (!isRecord(item) || (item.text !== undefined && typeof item.text !== "string") || (item.completed !== undefined && typeof item.completed !== "boolean"))
            return { ok: false, message: "Há um item Todo inválido." };
          if (item.children !== undefined) {
            if (!Array.isArray(item.children)) return { ok: false, message: "Subtarefas precisam ser um array." };
            for (const child of item.children) {
              if (typeof child === "string") continue;
              if (!isRecord(child) || (child.text !== undefined && typeof child.text !== "string") || (child.completed !== undefined && typeof child.completed !== "boolean") || child.children !== undefined)
                return { ok: false, message: "Há uma subtarefa inválida." };
            }
          }
        }
      }
      ids.add(node.id);
    }
    const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
    for (const node of input.nodes) {
      if (!node.parentGroupId) continue;
      const parent = nodeById.get(node.parentGroupId);
      if (node.type === "group" || !parent || parent.type !== "group")
        return { ok: false, message: "Nodes may belong only to an existing top-level group." };
    }
    const edgeIds = new Set();
    for (const edge of input.edges) {
      if (!edge || typeof edge.id !== "string" || edgeIds.has(edge.id))
        return { ok: false, message: "Há IDs de edges ausentes ou duplicados." };
      if (!ids.has(edge.from) || !ids.has(edge.to)) return { ok: false, message: "O arquivo contém uma edge órfã." };
      if (edge.from === edge.to) return { ok: false, message: "Uma edge não pode apontar para o próprio node." };
      if (!EDGE_KINDS.includes(edge.kind)) return { ok: false, message: "Tipo de edge inválido." };
      edgeIds.add(edge.id);
    }
    return { ok: true };
  }

  /** Repair legacy Todo child rows before app-level normalization; never mutates caller data. */
  function repairLegacyTodoChildren(input) {
    if (!isRecord(input)) return input;
    const source = typeof structuredClone === "function"
      ? structuredClone(input)
      : JSON.parse(JSON.stringify(input));
    if (!Array.isArray(source.nodes)) return source;
    source.nodes.forEach((node) => {
      if (node?.type !== "todo" || !Array.isArray(node.items)) return;
      node.items.forEach((item) => {
        if (!isRecord(item)) return;
        if (!Array.isArray(item.children)) {
          if (item.children !== undefined) delete item.children;
          return;
        }
        item.children = item.children.map((child) => {
          if (typeof child === "string") return child;
          if (!isRecord(child)) return null;
          const repaired = { ...child };
          if (repaired.text !== undefined && typeof repaired.text !== "string")
            repaired.text = String(repaired.text ?? "");
          if (repaired.completed !== undefined && typeof repaired.completed !== "boolean")
            repaired.completed = Boolean(repaired.completed);
          // This format supports a single child level; discard unsupported descendants.
          delete repaired.children;
          return repaired;
        }).filter(Boolean);
      });
    });
    return source;
  }

  function uniqueItemId(value, used, fallback) {
    const requested = typeof value === "string" && value ? value : fallback;
    if (!used.has(requested)) { used.add(requested); return requested; }
    let suffix = 2;
    while (used.has(`${fallback}_${suffix}`)) suffix += 1;
    const id = `${fallback}_${suffix}`;
    used.add(id);
    return id;
  }

  function normalizeChecklist(items, prefix, { allowChildren = false } = {}) {
    if (!Array.isArray(items)) return [];
    const used = new Set();
    let counter = 0;
    const normalizeItem = (raw, itemPrefix, permitChildren) => {
      // Older saves and hand-authored lists may encode a row as a string.
      const source = typeof raw === "string" ? { text: raw } : isRecord(raw) ? raw : null;
      if (!source) return null;
      counter += 1;
      const fallback = `${itemPrefix}_${counter}`;
      const item = {
        id: uniqueItemId(source.id, used, fallback),
        text: String(source.text || ""),
        completed: Boolean(source.completed),
      };
      if (permitChildren && Array.isArray(source.children)) {
        // Exactly one child level is part of this API; deeper descendants are intentionally discarded.
        item.children = source.children
          .map((child) => normalizeItem(child, `${item.id}_child`, false))
          .filter(Boolean);
      }
      return item;
    };
    return items.map((item) => normalizeItem(item, prefix, allowChildren)).filter(Boolean);
  }

  function defaultCategory(type) {
    return ({ task: "Workflow", group: "Group", reference: "Reference", script: "Development", todo: "Planning", chart: "Analytics" })[type] || "Ideation";
  }
  function defaultIcon(type) {
    return ({ task: "fa-diagram-project", group: "fa-layer-group", reference: "fa-link", script: "fa-code", todo: "fa-list-check", chart: "fa-chart-pie" })[type] || "fa-lightbulb";
  }

  /** Clone and normalize a valid v1 document; unknown source fields are preserved. */
  function normalizeDocument(input, options = {}) {
    const result = validateDocument(input, { allowOlder: Boolean(options.allowOlder) });
    if (!result.ok) {
      const error = new Error(result.message);
      error.validation = result;
      throw error;
    }
    const source = typeof structuredClone === "function"
      ? structuredClone(input)
      : JSON.parse(JSON.stringify(input));
    const value = { ...source, version: 1 };
    value.meta = value.meta || { ...DEFAULT_META };
    value.settings = value.settings || { theme: "dark" };
    value.viewport = value.viewport || { x: 0, y: 0, zoom: 1 };
    value.nodes = value.nodes.map((node) => ({
      completedAt: null, content: "", description: node.content || "", items: [], subtasks: [],
      chart: { type: "bar", data: [] }, x: 120, y: 120,
      category: defaultCategory(node.type), icon: defaultIcon(node.type), accentColor: "",
      width: DEFAULTS[node.type].width, height: DEFAULTS[node.type].height, url: "",
      language: "javascript", pinned: false, collapsed: false, ports: { inputs: [], outputs: [] },
      fields: {}, parentGroupId: null, status: "", zIndex: 0,
      createdAt: "", updatedAt: "", ...node,
      items: normalizeChecklist(node.items, "item", { allowChildren: node.type === "todo" }),
      subtasks: normalizeChecklist(node.subtasks, "subtask"),
      chart: {
        type: ["pie", "bar", "line"].includes(node.chart?.type) ? node.chart.type : "bar",
        data: Array.isArray(node.chart?.data)
          ? node.chart.data.filter((point) => point && Number.isFinite(Number(point.value))).slice(0, 12)
            .map((point, index) => ({ label: String(point.label || `Item ${index + 1}`), value: Number(point.value) }))
          : [],
      },
    }));
    value.edges = value.edges.map((edge) => ({ kind: "relates", ...edge }));
    return value;
  }

  function checklistIsComplete(items) {
    return Array.isArray(items) && items.length > 0 && items.every((item) => {
      const children = Array.isArray(item?.children) ? item.children : [];
      return children.length ? children.every((child) => Boolean(child?.completed)) : Boolean(item?.completed);
    });
  }

  /** Todo completion requires at least one top-level row and all rows/one-level children complete. */
  function isTodoComplete(nodeOrItems) {
    const items = Array.isArray(nodeOrItems) ? nodeOrItems : nodeOrItems?.items;
    return checklistIsComplete(items);
  }

  /** Completion predicate used when evaluating dependency edges from any node. */
  function isNodeComplete(node) {
    if (!node) return false;
    if (node.type === "todo") return isTodoComplete(node);
    return Boolean(node.completedAt);
  }

  /** Derive app-compatible task states; Todo nodes return done/open and other types return null. */
  function deriveNodeStatus(node, edges = [], nodes = []) {
    if (!node) return null;
    if (node.type === "todo") return isTodoComplete(node) ? "done" : "open";
    if (node.type !== "task") return null;
    if (node.completedAt) return "done";
    const byId = new Map(nodes.map((item) => [item.id, item]));
    const prerequisites = edges.filter((edge) => edge.kind === "depends" && edge.to === node.id);
    if (prerequisites.some((edge) => {
      const prerequisite = byId.get(edge.from);
      return prerequisite && !isNodeComplete(prerequisite);
    })) return "blocked";
    return prerequisites.length ? "doing" : "unlocked";
  }

  /** Return true if the directed depends graph contains a cycle. */
  function hasDependencyCycle(nodes = [], edges = []) {
    const graph = new Map(nodes.map((node) => [node.id, []]));
    edges.filter((edge) => edge.kind === "depends").forEach((edge) => {
      if (!graph.has(edge.from)) graph.set(edge.from, []);
      if (!graph.has(edge.to)) graph.set(edge.to, []);
      graph.get(edge.from).push(edge.to);
    });
    const visited = new Set();
    const active = new Set();
    function visit(id) {
      if (active.has(id)) return true;
      if (visited.has(id)) return false;
      visited.add(id);
      active.add(id);
      const cyclic = graph.get(id).some(visit);
      active.delete(id);
      return cyclic;
    }
    return [...graph.keys()].some(visit);
  }

  /** Check whether adding from -> to as a depends edge would create a cycle. */
  function wouldCreateDependencyCycle(nodes, edges, from, to) {
    return from === to || hasDependencyCycle(nodes, [...edges, { from, to, kind: "depends" }]);
  }

  function effectiveSize(node) {
    const defaults = DEFAULTS[node?.type] || DEFAULTS.task;
    const minimum = MINIMUMS[node?.type] || MINIMUMS.task;
    return {
      width: Math.max(minimum.width, Number(node?.width) || defaults.width),
      height: node?.type === "group" && node.collapsed
        ? 48 : Math.max(minimum.height, Number(node?.height) || defaults.height),
    };
  }

  function hiddenByCollapsedGroup(node, nodes) {
    const byId = nodes instanceof Map ? nodes : new Map((nodes || []).map((entry) => [entry.id, entry]));
    const seen = new Set();
    let parentId = node?.parentGroupId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) return false;
      if (parent.collapsed) return true;
      parentId = parent.parentGroupId;
    }
    return false;
  }

  /** Map edge endpoints hidden by a collapsed ancestor to the nearest visible collapsed group. */
  function visibleEdgeEndpoints(edge, nodes) {
    const byId = nodes instanceof Map ? nodes : new Map((nodes || []).map((node) => [node.id, node]));
    const resolve = (id) => {
      let node = byId.get(id);
      if (!node) return null;
      const seen = new Set();
      while (node.parentGroupId && !seen.has(node.id)) {
        seen.add(node.id);
        const parent = byId.get(node.parentGroupId);
        if (!parent) break;
        if (parent.collapsed) return parent;
        node = parent;
      }
      return byId.get(id);
    };
    const from = resolve(edge?.from), to = resolve(edge?.to);
    if (!from || !to || from.id === to.id) return null;
    return { from, to };
  }

  /** Find a rectilinear route around visible nodes using a small visibility grid. */
  function routeAroundObstacles(from, to, obstacles, { offset = { x: 0, y: 0 }, padding = 12 } = {}) {
    const offsetX = Number(offset.x) || 0, offsetY = Number(offset.y) || 0;
    const box = (node) => {
      const size = effectiveSize(node);
      const left = Number(node.x) + offsetX, top = Number(node.y) + offsetY;
      return { left, top, right: left + size.width, bottom: top + size.height };
    };
    const fromBox = box(from), toBox = box(to);
    const a = { x: (fromBox.left + fromBox.right) / 2, y: (fromBox.top + fromBox.bottom) / 2 };
    const b = { x: (toBox.left + toBox.right) / 2, y: (toBox.top + toBox.bottom) / 2 };
    let dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) + Math.abs(dy) < 0.001) dx = 1;
    const gap = Math.max(0, Number(padding) || 0);
    const byId = new Map([from, to, ...obstacles].filter(Boolean).map((node) => [node.id, node]));
    const containsEndpoint = (group, endpoint) => {
      const seen = new Set();
      let parentId = endpoint?.parentGroupId;
      while (parentId && !seen.has(parentId)) {
        if (parentId === group.id) return true;
        seen.add(parentId);
        parentId = byId.get(parentId)?.parentGroupId;
      }
      return false;
    };
    const rects = obstacles.filter((node) => node && node.id !== from.id && node.id !== to.id && !(node.type === "group" && (containsEndpoint(node, from) || containsEndpoint(node, to)))).map((node) => {
      const rect = box(node);
      return { left: rect.left - gap, top: rect.top - gap, right: rect.right + gap, bottom: rect.bottom + gap };
    });
    if (!rects.length) return null;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const direction = horizontal ? (Math.sign(dx) || 1) : (Math.sign(dy) || 1);
    const stub = Math.max(16, gap + 8);
    let sx, sy, ex, ey;
    if (horizontal) {
      sx = direction > 0 ? fromBox.right : fromBox.left; sy = a.y;
      ex = direction > 0 ? toBox.left : toBox.right; ey = b.y;
    } else {
      sx = a.x; sy = direction > 0 ? fromBox.bottom : fromBox.top;
      ex = b.x; ey = direction > 0 ? toBox.top : toBox.bottom;
    }
    const start = { x: sx, y: sy }, end = { x: ex, y: ey };
    const startStub = horizontal ? { x: sx + direction * stub, y: sy } : { x: sx, y: sy + direction * stub };
    const endStub = horizontal ? { x: ex - direction * stub, y: ey } : { x: ex, y: ey - direction * stub };
    const pointBlocked = (point) => rects.some((r) => point.x > r.left + 0.01 && point.x < r.right - 0.01 && point.y > r.top + 0.01 && point.y < r.bottom - 0.01);
    const clear = (p, q) => {
      if (Math.abs(p.x - q.x) > 0.01 && Math.abs(p.y - q.y) > 0.01) return false;
      return !rects.some((r) => Math.abs(p.y - q.y) < 0.01
        ? p.y > r.top + 0.01 && p.y < r.bottom - 0.01 && Math.max(Math.min(p.x, q.x), r.left + 0.01) < Math.min(Math.max(p.x, q.x), r.right - 0.01)
        : p.x > r.left + 0.01 && p.x < r.right - 0.01 && Math.max(Math.min(p.y, q.y), r.top + 0.01) < Math.min(Math.max(p.y, q.y), r.bottom - 0.01));
    };
    const simplify = (points) => points.filter((point, index) => {
      if (index === 0 || index === points.length - 1) return true;
      const prev = points[index - 1], next = points[index + 1];
      return !((Math.abs(prev.x - point.x) < 0.01 && Math.abs(point.x - next.x) < 0.01) || (Math.abs(prev.y - point.y) < 0.01 && Math.abs(point.y - next.y) < 0.01));
    });
    const candidates = horizontal
      ? [[startStub, { x: (startStub.x + endStub.x) / 2, y: startStub.y }, { x: (startStub.x + endStub.x) / 2, y: endStub.y }, endStub], [startStub, { x: startStub.x, y: (startStub.y + endStub.y) / 2 }, { x: endStub.x, y: (startStub.y + endStub.y) / 2 }, endStub]]
      : [[startStub, { x: startStub.x, y: (startStub.y + endStub.y) / 2 }, { x: endStub.x, y: (startStub.y + endStub.y) / 2 }, endStub], [startStub, { x: (startStub.x + endStub.x) / 2, y: startStub.y }, { x: (startStub.x + endStub.x) / 2, y: endStub.y }, endStub]];
    const routeLength = (points) => points.slice(1).reduce((sum, point, index) => sum + Math.abs(point.x - points[index].x) + Math.abs(point.y - points[index].y), 0);
    let middle = candidates.map(simplify).filter((points) => points.every((point) => !pointBlocked(point)) && points.slice(1).every((point, index) => clear(points[index], point))).sort((p, q) => routeLength(p) - routeLength(q))[0] || null;
    if (!middle) {
      const margin = Math.max(48, stub * 2);
      const minX = Math.min(startStub.x, endStub.x, ...rects.map((r) => r.left)) - margin;
      const maxX = Math.max(startStub.x, endStub.x, ...rects.map((r) => r.right)) + margin;
      const minY = Math.min(startStub.y, endStub.y, ...rects.map((r) => r.top)) - margin;
      const maxY = Math.max(startStub.y, endStub.y, ...rects.map((r) => r.bottom)) + margin;
      const unique = (values) => [...new Set(values.map((value) => Math.round(value * 100) / 100))].sort((p, q) => p - q);
      const xs = unique([startStub.x, endStub.x, minX, maxX, ...rects.flatMap((r) => [r.left, r.right])]);
      const ys = unique([startStub.y, endStub.y, minY, maxY, ...rects.flatMap((r) => [r.top, r.bottom])]);
      const ix0 = xs.indexOf(Math.round(startStub.x * 100) / 100), iy0 = ys.indexOf(Math.round(startStub.y * 100) / 100);
      const ix1 = xs.indexOf(Math.round(endStub.x * 100) / 100), iy1 = ys.indexOf(Math.round(endStub.y * 100) / 100);
      const stateKey = (ix, iy, dir) => `${ix},${iy},${dir}`;
      const heap = [];
      const push = (item) => { let i = heap.length; heap.push(item); while (i) { const p = (i - 1) >> 1; if (heap[p].f <= item.f) break; heap[i] = heap[p]; i = p; } heap[i] = item; };
      const pop = () => { const first = heap[0], last = heap.pop(); if (heap.length) { let i = 0; while (true) { let child = i * 2 + 1; if (child >= heap.length) break; if (child + 1 < heap.length && heap[child + 1].f < heap[child].f) child += 1; if (heap[child].f >= last.f) break; heap[i] = heap[child]; i = child; } heap[i] = last; } return first; };
      const startKey = stateKey(ix0, iy0, "n"), best = new Map([[startKey, 0]]), parent = new Map();
      const heuristic = (ix, iy) => Math.abs(xs[ix] - xs[ix1]) + Math.abs(ys[iy] - ys[iy1]);
      push({ ix: ix0, iy: iy0, dir: "n", g: 0, f: heuristic(ix0, iy0), state: startKey });
      let found = null;
      while (heap.length) {
        const current = pop();
        if (current.g !== best.get(current.state)) continue;
        if (current.ix === ix1 && current.iy === iy1) { found = current.state; break; }
        const here = { x: xs[current.ix], y: ys[current.iy] };
        for (const [nx, ny, dir] of [[current.ix - 1, current.iy, "h"], [current.ix + 1, current.iy, "h"], [current.ix, current.iy - 1, "v"], [current.ix, current.iy + 1, "v"]]) {
          if (nx < 0 || nx >= xs.length || ny < 0 || ny >= ys.length) continue;
          const nextPoint = { x: xs[nx], y: ys[ny] };
          if (pointBlocked(nextPoint) || !clear(here, nextPoint)) continue;
          const nextKey = stateKey(nx, ny, dir);
          const nextG = current.g + Math.abs(nextPoint.x - here.x) + Math.abs(nextPoint.y - here.y) + (current.dir !== "n" && current.dir !== dir ? 22 : 0);
          if (nextG >= (best.get(nextKey) ?? Infinity)) continue;
          best.set(nextKey, nextG); parent.set(nextKey, current.state);
          push({ ix: nx, iy: ny, dir, g: nextG, f: nextG + heuristic(nx, ny), state: nextKey });
        }
      }
      if (found) {
        const reversed = [];
        let key = found;
        while (key) {
          const [ix, iy] = key.split(",").map(Number);
          reversed.push({ x: xs[ix], y: ys[iy] });
          key = parent.get(key);
        }
        middle = simplify(reversed.reverse());
      } else {
        middle = [startStub, { x: startStub.x, y: minY }, { x: endStub.x, y: minY }, endStub];
      }
    }
    const points = simplify([start, startStub, ...middle.slice(1, -1), endStub, end]);
    const path = points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ");
    return { path, start, end };
  }

  /** Build an SVG path compatible with app.js free/orthogonal connection geometry. */
  function routeConnection(from, to, { curve = "free", offset = { x: 0, y: 0 }, obstacles = [], padding = 12 } = {}) {
    if (!from || !to) throw new TypeError("Both connection endpoints are required.");
    const obstacleRoute = routeAroundObstacles(from, to, Array.isArray(obstacles) ? obstacles : [], { offset, padding });
    if (obstacleRoute) return obstacleRoute;
    const aSize = DEFAULTS[from.type] || DEFAULTS.task;
    const bSize = DEFAULTS[to.type] || DEFAULTS.task;
    const aw = Math.max(1, Number(from.width) || aSize.width);
    const ah = from.type === "group" && from.collapsed ? 48 : Math.max(1, Number(from.height) || aSize.height);
    const bw = Math.max(1, Number(to.width) || bSize.width);
    const bh = to.type === "group" && to.collapsed ? 48 : Math.max(1, Number(to.height) || bSize.height);
    const ac = { x: Number(from.x) + aw / 2, y: Number(from.y) + ah / 2 };
    const bc = { x: Number(to.x) + bw / 2, y: Number(to.y) + bh / 2 };
    let dx = bc.x - ac.x, dy = bc.y - ac.y;
    if (Math.abs(dx) + Math.abs(dy) < 0.001) dx = 1;
    let sx, sy, ex, ey, path;
    const ox = Number(offset.x) || 0, oy = Number(offset.y) || 0;
    if (curve === "orthogonal") {
      if (Math.abs(dx) >= Math.abs(dy)) {
        const direction = Math.sign(dx) || 1;
        sx = ac.x + direction * aw / 2; sy = ac.y;
        ex = bc.x - direction * bw / 2; ey = bc.y;
        const midX = (sx + ex) / 2;
        path = `M ${sx + ox} ${sy + oy} H ${midX + ox} V ${ey + oy} H ${ex + ox}`;
      } else {
        const direction = Math.sign(dy) || 1;
        sx = ac.x; sy = ac.y + direction * ah / 2;
        ex = bc.x; ey = bc.y - direction * bh / 2;
        const midY = (sy + ey) / 2;
        path = `M ${sx + ox} ${sy + oy} V ${midY + oy} H ${ex + ox} V ${ey + oy}`;
      }
    } else {
      const boundaryPoint = (center, vx, vy, halfW, halfH) => {
        const factor = Math.min(Math.abs(vx) < 1e-6 ? Infinity : halfW / Math.abs(vx), Math.abs(vy) < 1e-6 ? Infinity : halfH / Math.abs(vy));
        return { x: center.x + vx * factor, y: center.y + vy * factor };
      };
      const start = boundaryPoint(ac, dx, dy, aw / 2, ah / 2);
      const end = boundaryPoint(bc, -dx, -dy, bw / 2, bh / 2);
      sx = start.x; sy = start.y; ex = end.x; ey = end.y;
      const distance = Math.hypot(ex - sx, ey - sy), vectorLength = Math.hypot(dx, dy) || 1;
      const ux = dx / vectorLength, uy = dy / vectorLength;
      const handle = Math.min(180, Math.max(28, distance * 0.36));
      path = `M ${sx + ox} ${sy + oy} C ${sx + ux * handle + ox} ${sy + uy * handle + oy}, ${ex - ux * handle + ox} ${ey - uy * handle + oy}, ${ex + ox} ${ey + oy}`;
    }
    return { path, start: { x: sx, y: sy }, end: { x: ex, y: ey } };
  }

  /**
   * Pure layered auto-layout: returns positioned node copies and canvas bounds.
   * Dependencies determine columns; relates degree and source order break row ties.
   */
  function autoLayout(nodes, edges = [], { x = 100, y = 120, columnGap = 88, rowGap = 34 } = {}) {
    const copies = nodes.map((node) => ({ ...node }));
    const ids = new Set(copies.map((node) => node.id));
    const depends = edges.filter((edge) => edge.kind === "depends" && ids.has(edge.from) && ids.has(edge.to));
    const related = edges.filter((edge) => edge.kind === "relates" && ids.has(edge.from) && ids.has(edge.to));
    const depth = new Map();
    function rankOf(id, active = new Set()) {
      if (depth.has(id)) return depth.get(id);
      if (active.has(id)) return 0;
      const nextActive = new Set(active); nextActive.add(id);
      const parents = depends.filter((edge) => edge.to === id);
      const rank = parents.length ? Math.max(...parents.map((edge) => rankOf(edge.from, nextActive))) + 1 : 0;
      depth.set(id, rank);
      return rank;
    }
    copies.forEach((node) => rankOf(node.id));
    const relationDegree = new Map(copies.map((node) => [node.id, 0]));
    related.forEach((edge) => {
      relationDegree.set(edge.from, relationDegree.get(edge.from) + 1);
      relationDegree.set(edge.to, relationDegree.get(edge.to) + 1);
    });
    const order = new Map(copies.map((node, index) => [node.id, index]));
    const buckets = new Map();
    copies.forEach((node) => {
      const rank = depth.get(node.id) || 0;
      if (!buckets.has(rank)) buckets.set(rank, []);
      buckets.get(rank).push(node);
    });
    const ranks = [...buckets.keys()].sort((a, b) => a - b);
    const columnX = new Map();
    let nextX = x;
    ranks.forEach((rank) => {
      columnX.set(rank, nextX);
      const widest = Math.max(...buckets.get(rank).map((node) => effectiveSize(node).width));
      nextX += widest + columnGap;
    });
    let maxX = x, maxY = y;
    ranks.forEach((rank) => {
      const items = buckets.get(rank).sort((a, b) => relationDegree.get(b.id) - relationDegree.get(a.id) || order.get(a.id) - order.get(b.id));
      let nextY = y;
      items.forEach((node) => {
        const size = effectiveSize(node);
        node.x = columnX.get(rank); node.y = nextY;
        nextY += size.height + rowGap;
        maxX = Math.max(maxX, node.x + size.width);
        maxY = Math.max(maxY, node.y + size.height);
      });
    });
    return { nodes: copies, positions: Object.fromEntries(copies.map((node) => [node.id, { x: node.x, y: node.y }])), bounds: { x, y, maxX, maxY, width: maxX - x, height: maxY - y } };
  }

  return Object.freeze({
    NODE_TYPES, EDGE_KINDS, DEFAULTS,
    validateDocument, repairLegacyTodoChildren, normalizeDocument,
    isTodoComplete, isNodeComplete, deriveNodeStatus,
    hasDependencyCycle, wouldCreateDependencyCycle,
    effectiveSize, hiddenByCollapsedGroup, visibleEdgeEndpoints, routeConnection,
    autoLayout,
  });
});
