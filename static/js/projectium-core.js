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

  const NODE_TYPES = Object.freeze(["task", "note", "group", "reference", "script", "todo", "chart", "shortcut", "media", "contacts", "datetime"]);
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
    shortcut: { width: 240, height: 160 },
    media: { width: 280, height: 220 },
    contacts: { width: 280, height: 220 }, datetime: { width: 250, height: 150 },
  });
  const MINIMUMS = Object.freeze({
    task: { width: 150, height: 96 }, note: { width: 150, height: 96 },
    group: { width: 260, height: 180 }, reference: { width: 150, height: 96 },
    script: { width: 200, height: 140 }, todo: { width: 150, height: 96 },
    chart: { width: 220, height: 160 }, shortcut: { width: 180, height: 120 },
    media: { width: 200, height: 150 },
    contacts: { width: 200, height: 150 }, datetime: { width: 180, height: 110 },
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
    const referenceIds = new Set();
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
      if (node.shortcutId !== undefined && (typeof node.shortcutId !== "string" || !/^[A-Za-z0-9_-]{0,80}$/.test(node.shortcutId)))
        return { ok: false, message: "O ID de atalho precisa conter até 80 letras, números, hífens ou sublinhados." };
      if (node.shortcutId && referenceIds.has(node.shortcutId))
        return { ok: false, message: "Os IDs de referência precisam ser únicos." };
      if (node.shortcutId) referenceIds.add(node.shortcutId);
      if (node.contactEntries !== undefined && (!Array.isArray(node.contactEntries) || node.contactEntries.some((item) => !isRecord(item) || typeof item.service !== "string" || typeof item.url !== "string")))
        return { ok: false, message: "Há uma entrada de contato inválida." };
      if (node.shortcutTargets !== undefined && (!Array.isArray(node.shortcutTargets) || node.shortcutTargets.some((id) => typeof id !== "string")))
        return { ok: false, message: "Os destinos do node Atalho precisam ser IDs de texto." };
      ids.add(node.id);
    }
    const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
    for (const node of input.nodes) {
      if (node.shortcutTargets?.some((id) => !nodeById.has(id)))
        return { ok: false, message: "O node Atalho referencia um node inexistente." };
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
    return ({ task: "Workflow", group: "Group", reference: "Reference", script: "Development", todo: "Planning", chart: "Analytics", shortcut: "Navigation", media: "Media", contacts: "Contacts", datetime: "Datetime" })[type] || "Ideation";
  }
  function defaultIcon(type) {
    return ({ task: "fa-diagram-project", group: "fa-layer-group", reference: "fa-link", script: "fa-code", todo: "fa-list-check", chart: "fa-chart-pie", shortcut: "fa-arrow-up-right-from-square", media: "fa-photo-film", contacts: "fa-address-book", datetime: "fa-calendar-days" })[type] || "fa-lightbulb";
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
      language: "javascript", mediaKind: "image", mediaUrl: "", contactEntries: [], dateFormat: "locale", datetimeMode: "current", datetimeValue: "", showDate: true, showTime: true, timeFormat: "24", pinned: false, collapsed: false, ports: { inputs: [], outputs: [] },
      fields: {}, parentGroupId: null, status: "", zIndex: 0,
      createdAt: "", updatedAt: "", shortcutId: "", shortcutTargets: [], ...node,
      items: normalizeChecklist(node.items, "item", { allowChildren: node.type === "todo" }),
      subtasks: normalizeChecklist(node.subtasks, "subtask"),
      chart: {
        type: ["pie", "bar", "line"].includes(node.chart?.type) ? node.chart.type : "bar",
        data: Array.isArray(node.chart?.data)
          ? node.chart.data.filter((point) => point && Number.isFinite(Number(point.value))).slice(0, 12)
            .map((point, index) => ({ label: String(point.label || `Item ${index + 1}`), value: Number(point.value) }))
          : [],
      },
      shortcutId: String(node.shortcutId || ""),
      shortcutTargets: Array.isArray(node.shortcutTargets) ? [...new Set(node.shortcutTargets)] : [],
      contactEntries: Array.isArray(node.contactEntries) ? node.contactEntries.filter((item) => isRecord(item) && typeof item.service === "string" && typeof item.url === "string").map((item) => ({ service: item.service.slice(0, 40), url: item.url.slice(0, 2048) })) : [],
      dateFormat: ["locale", "mdy", "dmy", "ymd", "iso"].includes(node.dateFormat) ? node.dateFormat : "locale",
      datetimeMode: node.datetimeMode === "custom" ? "custom" : "current",
      datetimeValue: typeof node.datetimeValue === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(node.datetimeValue) ? node.datetimeValue : "",
      showDate: node.showDate !== false || node.showTime === false,
      showTime: node.showTime !== false || node.showDate === false, timeFormat: node.timeFormat === "12" ? "12" : "24",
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
    if (node?.routingObstacle) return { width: Math.max(1, Number(node.width) || 1), height: Math.max(1, Number(node.height) || 1) };
    const defaults = DEFAULTS[node?.type] || DEFAULTS.task;
    const minimum = MINIMUMS[node?.type] || MINIMUMS.task;
    return {
      width: Math.max(minimum.width, Number(node?.width) || defaults.width),
      height: node?.type === "group" && node.collapsed
        ? Math.max(48, Math.min(1500, Number(node.connectionPortHeight) || 48))
        : Math.max(minimum.height, Number(node?.height) || defaults.height),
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

  /** Merge visual routes with identical directed visible endpoints without deleting source edges. */
  function bundleVisibleEdges(edges, nodes) {
    const bundles = new Map();
    for (const edge of edges || []) {
      const endpoints = visibleEdgeEndpoints(edge, nodes);
      if (!endpoints) continue;
      const key = `${edge.kind}:${endpoints.from.id}\u0000${endpoints.to.id}`;
      if (!bundles.has(key)) bundles.set(key, { from: endpoints.from, to: endpoints.to, kind: edge.kind, edgeIds: [] });
      bundles.get(key).edgeIds.push(edge.id);
    }
    return [...bundles.values()];
  }

  /** Allocate distinct, ordered ports on each node side and report required node sizes. */
  function layoutConnectionPorts(bundles = [], nodes = [], { padding = 18, minGap = 24 } = {}) {
    const byId = new Map((nodes || []).map((node) => [node.id, node]));
    const sizes = new Map();
    byId.forEach((node, id) => {
      const size = effectiveSize(node);
      sizes.set(id, { width: size.width, height: size.height, connectionPortHeight: Number(node.connectionPortHeight) || 48 });
    });
    const center = (node) => {
      const size = sizes.get(node.id) || effectiveSize(node);
      return { x: Number(node.x) + size.width / 2, y: Number(node.y) + size.height / 2 };
    };
    const endpoints = (from, to) => {
      const a = center(from), b = center(to);
      return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)
        ? { from: b.x >= a.x ? "right" : "left", to: b.x >= a.x ? "left" : "right" }
        : { from: b.y >= a.y ? "bottom" : "top", to: b.y >= a.y ? "top" : "bottom" };
    };
    const groups = new Map();
    const assignments = (bundles || []).map((bundle, index) => {
      const sides = endpoints(bundle.from, bundle.to);
      for (const [endpoint, node, other, side] of [
        ["from", bundle.from, bundle.to, sides.from], ["to", bundle.to, bundle.from, sides.to],
      ]) {
        const key = `${node.id}\u0000${side}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ index, endpoint, node, other, side, bundle });
      }
      return { from: null, to: null };
    });
    const entriesByGroup = [...groups.values()];
    const portPadding = Math.max(0, Number(padding) || 0);
    const minimumGap = Math.max(1, Number(minGap) || 1);
    for (const entries of entriesByGroup) {
      const { node, side } = entries[0];
      const size = sizes.get(node.id);
      const verticalSide = side === "left" || side === "right";
      const required = Math.ceil(portPadding * 2 + (entries.length + 1) * minimumGap);
      if (verticalSide) {
        if (node.type === "group" && node.collapsed) {
          size.height = Math.max(size.height, required);
          size.connectionPortHeight = Math.max(size.connectionPortHeight, required);
        } else size.height = Math.max(size.height, required);
      } else size.width = Math.max(size.width, required);
      entries.sort((a, b) => {
        const ca = center(a.other), cb = center(b.other);
        const coordinate = verticalSide ? ca.y - cb.y : ca.x - cb.x;
        return coordinate || String(a.bundle.kind).localeCompare(String(b.bundle.kind)) || a.index - b.index;
      });
      const span = verticalSide ? size.height : size.width;
      const margin = Math.min(portPadding, Math.max(0, span / (2 * (entries.length + 1))));
      const step = (span - 2 * margin) / (entries.length + 1);
      entries.forEach((entry, slot) => {
        const along = Number(node[verticalSide ? "y" : "x"]) + margin + step * (slot + 1);
        const point = verticalSide
          ? { x: Number(node.x) + (side === "right" ? size.width : 0), y: along, side }
          : { x: along, y: Number(node.y) + (side === "bottom" ? size.height : 0), side };
        assignments[entry.index][entry.endpoint] = point;
      });
    }
    return { ports: assignments, sizes: Object.fromEntries(sizes) };
  }

  /** Check whether a node rectangle intersects a world-space viewport with optional padding. */
  function nodeIntersectsViewport(node, bounds, padding = 0) {
    if (!node || !bounds) return false;
    const size = effectiveSize(node), gap = Math.max(0, Number(padding) || 0);
    const left = Number(node.x), top = Number(node.y);
    return left + size.width >= Number(bounds.left) - gap
      && left <= Number(bounds.right) + gap
      && top + size.height >= Number(bounds.top) - gap
      && top <= Number(bounds.bottom) + gap;
  }

  /** Find a rectilinear route around visible nodes using a small visibility grid. */
  function routeAroundObstacles(from, to, obstacles, { offset = { x: 0, y: 0 }, padding = 12, startPort = null, endPort = null } = {}) {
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
    const stub = Math.max(16, gap + 8);
    const horizontalSide = (port) => port && ["left", "right"].includes(port.side);
    const horizontal = startPort && endPort && horizontalSide(startPort) === horizontalSide(endPort)
      ? horizontalSide(startPort) : Math.abs(dx) >= Math.abs(dy);
    const portVector = (port) => ({
      left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
      top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 },
    })[port?.side] || null;
    const startVector = portVector(startPort) || (horizontal
      ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 });
    const endVector = portVector(endPort) || { x: -startVector.x, y: -startVector.y };
    const direction = horizontal ? (Math.sign(startVector.x) || Math.sign(dx) || 1) : (Math.sign(startVector.y) || Math.sign(dy) || 1);
    const sx = Number.isFinite(Number(startPort?.x)) ? Number(startPort.x) + offsetX
      : horizontal ? (direction > 0 ? fromBox.right : fromBox.left) : a.x;
    const sy = Number.isFinite(Number(startPort?.y)) ? Number(startPort.y) + offsetY
      : horizontal ? a.y : (direction > 0 ? fromBox.bottom : fromBox.top);
    const ex = Number.isFinite(Number(endPort?.x)) ? Number(endPort.x) + offsetX
      : horizontal ? (direction > 0 ? toBox.left : toBox.right) : b.x;
    const ey = Number.isFinite(Number(endPort?.y)) ? Number(endPort.y) + offsetY
      : horizontal ? b.y : (direction > 0 ? toBox.top : toBox.bottom);
    const start = { x: sx, y: sy }, end = { x: ex, y: ey };
    const startStub = { x: sx + startVector.x * stub, y: sy + startVector.y * stub };
    const endStub = { x: ex + endVector.x * stub, y: ey + endVector.y * stub };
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
  function routeConnection(from, to, { curve = "free", offset = { x: 0, y: 0 }, obstacles = [], padding = 12, startPort = null, endPort = null } = {}) {
    if (!from || !to) throw new TypeError("Both connection endpoints are required.");
    const obstacleRoute = routeAroundObstacles(from, to, Array.isArray(obstacles) ? obstacles : [], { offset, padding, startPort, endPort });
    if (obstacleRoute) return obstacleRoute;
    const fromSize = effectiveSize(from), toSize = effectiveSize(to);
    const aw = fromSize.width, ah = fromSize.height;
    const bw = toSize.width, bh = toSize.height;
    const ac = { x: Number(from.x) + aw / 2, y: Number(from.y) + ah / 2 };
    const bc = { x: Number(to.x) + bw / 2, y: Number(to.y) + bh / 2 };
    let dx = bc.x - ac.x, dy = bc.y - ac.y;
    if (Math.abs(dx) + Math.abs(dy) < 0.001) dx = 1;
    let sx, sy, ex, ey, path;
    const ox = Number(offset.x) || 0, oy = Number(offset.y) || 0;
    const startVector = startPort?.side ? ({ left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } })[startPort.side] : null;
    const endVector = endPort?.side ? ({ left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } })[endPort.side] : null;
    const horizontalPorts = startPort?.side && endPort?.side
      ? ["left", "right"].includes(startPort.side) && ["left", "right"].includes(endPort.side)
      : Math.abs(dx) >= Math.abs(dy);
    if (curve === "orthogonal") {
      if (horizontalPorts) {
        const direction = Math.sign(dx) || 1;
        sx = Number.isFinite(Number(startPort?.x)) ? Number(startPort.x) : ac.x + direction * aw / 2;
        sy = Number.isFinite(Number(startPort?.y)) ? Number(startPort.y) : ac.y;
        ex = Number.isFinite(Number(endPort?.x)) ? Number(endPort.x) : bc.x - direction * bw / 2;
        ey = Number.isFinite(Number(endPort?.y)) ? Number(endPort.y) : bc.y;
        const midX = (sx + ex) / 2;
        path = `M ${sx + ox} ${sy + oy} H ${midX + ox} V ${ey + oy} H ${ex + ox}`;
      } else {
        const direction = Math.sign(dy) || 1;
        sx = Number.isFinite(Number(startPort?.x)) ? Number(startPort.x) : ac.x;
        sy = Number.isFinite(Number(startPort?.y)) ? Number(startPort.y) : ac.y + direction * ah / 2;
        ex = Number.isFinite(Number(endPort?.x)) ? Number(endPort.x) : bc.x;
        ey = Number.isFinite(Number(endPort?.y)) ? Number(endPort.y) : bc.y - direction * bh / 2;
        const midY = (sy + ey) / 2;
        path = `M ${sx + ox} ${sy + oy} V ${midY + oy} H ${ex + ox} V ${ey + oy}`;
      }
    } else {
      const boundaryPoint = (center, vx, vy, halfW, halfH) => {
        const factor = Math.min(Math.abs(vx) < 1e-6 ? Infinity : halfW / Math.abs(vx), Math.abs(vy) < 1e-6 ? Infinity : halfH / Math.abs(vy));
        return { x: center.x + vx * factor, y: center.y + vy * factor };
      };
      const start = Number.isFinite(Number(startPort?.x)) && Number.isFinite(Number(startPort?.y))
        ? { x: Number(startPort.x), y: Number(startPort.y) } : boundaryPoint(ac, dx, dy, aw / 2, ah / 2);
      const end = Number.isFinite(Number(endPort?.x)) && Number.isFinite(Number(endPort?.y))
        ? { x: Number(endPort.x), y: Number(endPort.y) } : boundaryPoint(bc, -dx, -dy, bw / 2, bh / 2);
      sx = start.x; sy = start.y; ex = end.x; ey = end.y;
      const distance = Math.hypot(ex - sx, ey - sy), vectorLength = Math.hypot(dx, dy) || 1;
      const ux = dx / vectorLength, uy = dy / vectorLength;
      const handle = Math.min(180, Math.max(28, distance * 0.36));
      path = `M ${sx + ox} ${sy + oy} C ${sx + (startVector?.x ?? ux) * handle + ox} ${sy + (startVector?.y ?? uy) * handle + oy}, ${ex + (endVector?.x ?? -ux) * handle + ox} ${ey + (endVector?.y ?? -uy) * handle + oy}, ${ex + ox} ${ey + oy}`;
    }
    return { path, start: { x: sx, y: sy }, end: { x: ex, y: ey } };
  }

  /** Dependency-layered layout with SCC cycle handling and barycentric sweeps to reduce crossings. */
  function autoLayout(nodes, edges = [], { x = 100, y = 120, columnGap = 96, rowGap = 42, sweeps = 6 } = {}) {
    const copies = nodes.map((node) => ({ ...node }));
    if (!copies.length) return { nodes: copies, positions: {}, bounds: { x, y, maxX: x, maxY: y, width: 0, height: 0 } };
    const ids = new Set(copies.map((node) => node.id));
    const depends = edges.filter((edge) => edge.kind === "depends" && ids.has(edge.from) && ids.has(edge.to));
    const links = edges.filter((edge) => ["depends", "relates"].includes(edge.kind) && ids.has(edge.from) && ids.has(edge.to));
    const order = new Map(copies.map((node, i) => [node.id, i]));
    const outgoing = new Map(copies.map((node) => [node.id, []]));
    depends.forEach((edge) => outgoing.get(edge.from).push(edge.to));
    // Tarjan strongly-connected components prevent dependency cycles from producing unstable ranks.
    let serial = 0;
    const index = new Map(), low = new Map(), stack = [], onStack = new Set(), components = [];
    function visit(id) {
      index.set(id, serial); low.set(id, serial); serial += 1; stack.push(id); onStack.add(id);
      for (const target of outgoing.get(id)) {
        if (!index.has(target)) { visit(target); low.set(id, Math.min(low.get(id), low.get(target))); }
        else if (onStack.has(target)) low.set(id, Math.min(low.get(id), index.get(target)));
      }
      if (low.get(id) === index.get(id)) {
        const component = []; let member;
        do { member = stack.pop(); onStack.delete(member); component.push(member); } while (member !== id);
        component.sort((a, b) => order.get(a) - order.get(b)); components.push(component);
      }
    }
    copies.forEach((node) => { if (!index.has(node.id)) visit(node.id); });
    const componentOf = new Map(); components.forEach((component, i) => component.forEach((id) => componentOf.set(id, i)));
    const successors = new Map(components.map((_, i) => [i, new Set()]));
    const predecessors = new Map(components.map((_, i) => [i, new Set()]));
    depends.forEach((edge) => {
      const from = componentOf.get(edge.from), to = componentOf.get(edge.to);
      if (from !== to) { successors.get(from).add(to); predecessors.get(to).add(from); }
    });
    const componentOrder = (a, b) => Math.min(...components[a].map((id) => order.get(id))) - Math.min(...components[b].map((id) => order.get(id)));
    const indegree = new Map(components.map((_, i) => [i, predecessors.get(i).size]));
    const queue = [...indegree].filter(([, degree]) => degree === 0).map(([i]) => i).sort(componentOrder);
    const componentRank = new Map(components.map((_, i) => [i, 0]));
    while (queue.length) {
      const current = queue.shift();
      for (const target of successors.get(current)) {
        componentRank.set(target, Math.max(componentRank.get(target), componentRank.get(current) + 1));
        indegree.set(target, indegree.get(target) - 1);
        if (indegree.get(target) === 0) { queue.push(target); queue.sort(componentOrder); }
      }
    }
    const rank = new Map(copies.map((node) => [node.id, componentRank.get(componentOf.get(node.id)) || 0]));
    const buckets = new Map();
    copies.forEach((node) => { const r = rank.get(node.id); if (!buckets.has(r)) buckets.set(r, []); buckets.get(r).push(node); });
    const ranks = [...buckets.keys()].sort((a, b) => a - b), positions = new Map();
    const refresh = () => ranks.forEach((r) => buckets.get(r).forEach((node, i) => positions.set(node.id, i)));
    refresh();
    const neighbors = new Map(copies.map((node) => [node.id, []]));
    links.forEach((edge) => {
      const weight = edge.kind === "depends" ? 1 : 0.4;
      neighbors.get(edge.from).push({ id: edge.to, weight }); neighbors.get(edge.to).push({ id: edge.from, weight });
    });
    const reorder = (r, adjacentRank) => {
      const barycenter = (node) => {
        const adjacent = neighbors.get(node.id).filter((entry) => rank.get(entry.id) === adjacentRank);
        const total = adjacent.reduce((sum, entry) => sum + entry.weight, 0);
        return total ? adjacent.reduce((sum, entry) => sum + positions.get(entry.id) * entry.weight, 0) / total : positions.get(node.id);
      };
      buckets.get(r).sort((a, b) => barycenter(a) - barycenter(b) || order.get(a.id) - order.get(b.id)); refresh();
    };
    for (let pass = 0; pass < Math.max(1, Math.min(12, sweeps)); pass += 1) {
      for (let i = 1; i < ranks.length; i += 1) reorder(ranks[i], ranks[i - 1]);
      for (let i = ranks.length - 2; i >= 0; i -= 1) reorder(ranks[i], ranks[i + 1]);
    }
    let columnX = x, maxX = x, maxY = y;
    const withinRankGap = Math.max(32, Math.round(columnGap * 0.55));
    for (const r of ranks) {
      const bucket = buckets.get(r);
      const rowCount = Math.ceil(Math.sqrt(bucket.length));
      const columnCount = Math.ceil(bucket.length / rowCount);
      const columnWidths = Array(columnCount).fill(0);
      const rowHeights = Array(rowCount).fill(0);
      bucket.forEach((node, i) => {
        const row = Math.floor(i / columnCount), column = i % columnCount;
        const size = effectiveSize(node);
        columnWidths[column] = Math.max(columnWidths[column], size.width);
        rowHeights[row] = Math.max(rowHeights[row], size.height);
      });
      const columnOffsets = [], rowOffsets = [];
      let offsetX = 0, offsetY = 0;
      columnWidths.forEach((width, i) => { columnOffsets.push(offsetX); offsetX += width + (i < columnCount - 1 ? withinRankGap : 0); });
      rowHeights.forEach((height, i) => { rowOffsets.push(offsetY); offsetY += height + (i < rowCount - 1 ? rowGap : 0); });
      bucket.forEach((node, i) => {
        const row = Math.floor(i / columnCount), column = i % columnCount;
        node.x = Math.round(columnX + columnOffsets[column]);
        node.y = Math.round(y + rowOffsets[row]);
        const size = effectiveSize(node);
        maxX = Math.max(maxX, node.x + size.width);
        maxY = Math.max(maxY, node.y + size.height);
      });
      columnX += offsetX + columnGap;
    }
    return { nodes: copies, positions: Object.fromEntries(copies.map((node) => [node.id, { x: node.x, y: node.y }])), bounds: { x, y, maxX, maxY, width: maxX - x, height: maxY - y } };
  }

  return Object.freeze({
    NODE_TYPES, EDGE_KINDS, DEFAULTS,
    validateDocument, repairLegacyTodoChildren, normalizeDocument,
    isTodoComplete, isNodeComplete, deriveNodeStatus,
    hasDependencyCycle, wouldCreateDependencyCycle,
    effectiveSize, hiddenByCollapsedGroup, visibleEdgeEndpoints, bundleVisibleEdges,
    layoutConnectionPorts, nodeIntersectsViewport, routeConnection,
    autoLayout,
  });
});
