import {
  applyThemeState,
  normalizeThemeState,
  palettesForSkin,
  persistSkinPreferences,
  readSkinPreferences,
  readThemeState,
} from "./theme.js";
import * as WorkspaceStorage from "./workspace-storage.js";
import "./projectium-core.js";
import { compressBOS, decompressBOS, deflateBytes, inflateBytes } from "./projectium-compression.js";
import { getURLCharacterLimit } from "./utils.js";

const PROJECT_DATA = {
  name: "Projectium", // Name, stays unchanged since its the project name
  version: 3, // project version
  revision: 4, // version revision, used to know when a bug is fixed, so it increases by one per small update
};

const ProjectiumCore = globalThis.ProjectiumCore;
let storageBootstrap = null;
let firstRunPersistenceResult = null;
try {
  storageBootstrap = await WorkspaceStorage.init({
    workspaceId: "default",
    debounceMs: 2000,
  });
  let persistenceAsked = false;
  try {
    persistenceAsked =
      localStorage.getItem("projectium:persistence-requested:v1") === "true";
  } catch {
    /* storage may be blocked */
  }
  if (!persistenceAsked) {
    firstRunPersistenceResult =
      await WorkspaceStorage.requestPersistentStorage();
    try {
      localStorage.setItem("projectium:persistence-requested:v1", "true");
    } catch {
      /* continue without the marker */
    }
  }
} catch (error) {
  console.error("Projectium storage initialization failed", error);
  try {
    storageBootstrap = await WorkspaceStorage.init({
      workspaceId: "default",
      debounceMs: 2000,
      forceMemory: true,
    });
  } catch (fallbackError) {
    console.error("Projectium memory fallback failed", fallbackError);
  }
}

(() => {
  "use strict";
  const STORAGE_KEY = "projectium:document:v1";
  const WELCOME_DISMISSED_KEY = "projectium:welcome-dismissed:v1";
  const PANEL_PREFERENCES_KEY = "projectium:panels:v1";
  const SCRIPT_LANGUAGE_KEY = "projectium:script-language:v1";
  const PNG_METADATA_KEYWORD = "Projectium.Workspace";
  const PNG_METADATA_PREFIX = "Projectium-PNG-Metadata/1\n";
  const PNG_MAX_JSON_BYTES = 16 * 1024 * 1024;
  const PNG_MAX_METADATA_BYTES = 22 * 1024 * 1024;
  const PNG_MAX_IMAGE_IMPORT_BYTES = 16 * 1024 * 1024;
  const exportTargetHandles = new Map();
  const AUTOSAVE_MS = 2000;
  const NODE_TYPES = [
    "task",
    "note",
    "group",
    "reference",
    "script",
    "todo",
    "chart",
    "shortcut",
    "media",
    "contacts",
    "datetime",
  ];
  const NODE_ICON_CHOICES = [
    { icon: "fa-diagram-project", label: "Project" },
    { icon: "fa-layer-group", label: "Group" },
    { icon: "fa-lightbulb", label: "Idea" },
    { icon: "fa-circle-check", label: "Complete" },
    { icon: "fa-star", label: "Star" },
    { icon: "fa-bookmark", label: "Bookmark" },
    { icon: "fa-code", label: "Code" },
    { icon: "fa-file-code", label: "Script" },
    { icon: "fa-link", label: "Link" },
    { icon: "fa-globe", label: "Web" },
    { icon: "fa-terminal", label: "Terminal" },
    { icon: "fa-list-check", label: "Checklist" },
    { icon: "fa-chart-pie", label: "Chart" },
    { icon: "fa-photo-film", label: "Media" },
  ];
  const NODE_COLOR_CHOICES = [
    { key: "default", value: "" },
    { key: "violet", value: "#8b7bff" },
    { key: "blue", value: "#54a7ff" },
    { key: "cyan", value: "#45d7cf" },
    { key: "green", value: "#53c78c" },
    { key: "amber", value: "#e6ad4d" },
    { key: "rose", value: "#f1799b" },
    { key: "slate", value: "#94a3b8" },
  ];
  const SCRIPT_LANGUAGES = [
    ["html", "HTML"],
    ["javascript", "JavaScript"],
    ["css", "CSS"],
    ["python", "Python"],
    ["rust", "Rust"],
    ["c", "C"],
    ["cpp", "C++"],
    ["csharp", "C#"],
    ["objective-c", "Objective-C"],
    ["lua", "Lua"],
    ["luau", "Luau"],
    ["markdown", "Markdown"],
    ["json", "JSON"],
    ["yaml", "YAML"],
  ];
  const $ = (selector, root = document) => root.querySelector(selector);
  $("#version-revision-span").textContent =
    `v${PROJECT_DATA.version} - r${PROJECT_DATA.revision}`;
  const $$ = (selector, root = document) => [
    ...root.querySelectorAll(selector),
  ];
  const shortcutIdInput = $("#node-shortcut-id");
  if (shortcutIdInput)
    shortcutIdInput.setAttribute("pattern", "[A-Za-z0-9_\\-]*");
  const uid = (prefix) =>
    `${prefix}_${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
  const now = () => new Date().toISOString();
  const initialDocument = () => ({
    format: "projectium",
    version: 1,
    meta: { workspace: "Meu projeto", createdAt: now(), updatedAt: now() },
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: { theme: "dark" },
    nodes: [
      {
        id: uid("node"),
        type: "task",
        title: "Defina o próximo movimento",
        content: "Comece com uma ação pequena e concreta.",
        x: 250,
        y: 180,
        completedAt: null,
      },
      {
        id: uid("node"),
        type: "note",
        title: "Contexto do projeto",
        content: "Notas, referências e decisões podem viver aqui.",
        x: 540,
        y: 120,
        completedAt: null,
      },
      {
        id: uid("node"),
        type: "task",
        title: "Conecte as dependências",
        content: "Use depends para dizer o que desbloqueia o quê.",
        x: 540,
        y: 330,
        completedAt: null,
      },
    ],
    edges: [],
  });
  let activeWorkspaceId = storageBootstrap?.workspace?.id || "default";
  let activeWorkspaceRecord = storageBootstrap?.workspace || null;
  let storageReadOnly = Boolean(storageBootstrap?.readOnly);
  let storageStatusSnapshot = null;
  let lastManualBackupAt = null;
  let fileConflictStatus = null;
  let workspaceSelected = false;
  let importMode = "prompt";
  let redoStack = [];
  let doc = storageBootstrap?.workspace?.doc
    ? normalizeDocument(storageBootstrap.workspace.doc)
    : initialDocument();
  const savedTheme = readThemeState();
  let skinPreferences = readSkinPreferences();
  let themeState =
    savedTheme ||
    normalizeThemeState({
      mode:
        doc.settings.theme === "light" ||
        (doc.settings.theme === "system" &&
          window.matchMedia?.("(prefers-color-scheme: light)").matches)
          ? "light"
          : "dark",
    });
  if (!savedTheme && skinPreferences[themeState.skin]) {
    themeState = normalizeThemeState({
      ...themeState,
      ...skinPreferences[themeState.skin],
    });
  }
  skinPreferences[themeState.skin] = {
    mode: themeState.mode,
    palette: themeState.palette,
  };
  let themeBeforeSettings = null;
  let skinPreferencesBeforeSettings = null;
  let welcomeDismissed = false;
  try {
    welcomeDismissed = localStorage.getItem(WELCOME_DISMISSED_KEY) === "true";
  } catch {
    welcomeDismissed = false;
  }
  let activeView = "next";
  let selectedId = null;
  let selectedIds = new Set();
  let suppressNodeClickId = null;
  let connectMode = false;
  let connectSource = null;
  let drag = null;
  let dragFrame = null;
  let resize = null;
  let resizeFrame = null;
  let saveTimer = null;
  let toastTimer = null;
  let undoStack = [];
  function readLocalePreference() {
    try {
      return localStorage.getItem("projectium:language") || "";
    } catch {
      return "";
    }
  }
  function defaultLocale() {
    const preferred = [
      ...(navigator.languages || []),
      navigator.language || "",
    ];
    return preferred.some((value) => /^pt(?:-|$)/i.test(value))
      ? "pt-BR"
      : "en";
  }
  function persistLocalePreference(value) {
    try {
      localStorage.setItem("projectium:language", value);
    } catch {
      // The selected language still applies for the current page session.
    }
  }
  function readScriptLanguagePreference() {
    try {
      const value = localStorage.getItem(SCRIPT_LANGUAGE_KEY);
      return SCRIPT_LANGUAGES.some(([id]) => id === value)
        ? value
        : "javascript";
    } catch {
      return "javascript";
    }
  }
  function persistScriptLanguagePreference(value) {
    if (!SCRIPT_LANGUAGES.some(([id]) => id === value)) return;
    try {
      localStorage.setItem(SCRIPT_LANGUAGE_KEY, value);
    } catch {
      /* The node still retains its language for this session. */
    }
  }
  let lastScriptLanguage = readScriptLanguagePreference();
  function readPanelPreferences() {
    try {
      const stored = JSON.parse(
        localStorage.getItem(PANEL_PREFERENCES_KEY) || "null",
      );
      return {
        sidebarWidth: Math.max(
          210,
          Math.min(440, Number(stored?.sidebarWidth) || 250),
        ),
        inspectorWidth: Math.max(
          220,
          Math.min(440, Number(stored?.inspectorWidth) || 292),
        ),
        inspectorFloatLeft: Number.isFinite(stored?.inspectorFloatLeft)
          ? stored.inspectorFloatLeft
          : null,
        inspectorFloatTop: Number.isFinite(stored?.inspectorFloatTop)
          ? stored.inspectorFloatTop
          : null,
        inspectorFloatWidth: Math.max(
          280,
          Math.min(860, Number(stored?.inspectorFloatWidth) || 420),
        ),
        inspectorFloatHeight: Math.max(
          320,
          Math.min(900, Number(stored?.inspectorFloatHeight) || 620),
        ),
        inspectorFloatUserPositioned: Boolean(
          stored?.inspectorFloatUserPositioned,
        ),
        hidden: Boolean(stored?.hidden),
        inspectorDocked: stored?.inspectorDocked !== false,
      };
    } catch {
      return {
        sidebarWidth: 250,
        inspectorWidth: 292,
        inspectorFloatLeft: null,
        inspectorFloatTop: null,
        inspectorFloatWidth: 420,
        inspectorFloatHeight: 620,
        inspectorFloatUserPositioned: false,
        hidden: false,
        inspectorDocked: true,
      };
    }
  }
  let panelPreferences = readPanelPreferences();
  const storedLocale = readLocalePreference();
  let locale = ["en", "pt-BR"].includes(storedLocale)
    ? storedLocale
    : defaultLocale();
  let translations = {};
  const mediaPreviewCache = new Map();

  const canvas = $("#canvas");
  const transform = $("#canvas-transform");
  const edgeLayer = $("#edge-layer");
  const PROJECTIUM_BASE_URL = "https://mrjuaumbr.github.io/Projectium/";
  const MAX_SHARE_URL_LENGTH = getURLCharacterLimit();
  console.log("Browser Max Share URL Lenght: " + MAX_SHARE_URL_LENGTH);
  let lastCanvasPointer = null;
  let commandPaletteWorldPosition = null;
  canvas.addEventListener(
    "pointermove",
    (event) => {
      lastCanvasPointer = { x: event.clientX, y: event.clientY };
    },
    { passive: true },
  );
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      lastCanvasPointer = { x: event.clientX, y: event.clientY };
    },
    { passive: true },
  );
  function worldPositionFromClient(point) {
    const rect = canvas.getBoundingClientRect();
    const zoom = Math.max(0.1, Number(doc.viewport.zoom) || 1);
    return {
      x: (point.x - rect.left - (Number(doc.viewport.x) || 0)) / zoom,
      y: (point.y - rect.top - (Number(doc.viewport.y) || 0)) / zoom,
    };
  }
  async function loadLocale() {
    try {
      const response = await fetch(`locales/${locale}.json`);
      if (!response.ok)
        throw new Error(`Locale request failed: ${response.status}`);
      translations = await response.json();
      applyLocale();
      applyPanelPreferences();
      if (storageBootstrap && !activeWorkspaceRecord) {
        try {
          activeWorkspaceRecord = await WorkspaceStorage.save(doc, {
            id: activeWorkspaceId,
            name: doc.meta.workspace || "Meu projeto",
          });
        } catch (error) {
          console.warn("Could not initialize the default workspace record", error);
        }
      }
      $("#workspace-name").value = doc.meta.workspace || "Meu projeto";
      render();
      if (selectedId) updateInspector();
      $("#loading-skeleton")?.remove();
      if (!workspaceSelected) {
        if (!riskAcknowledged()) {
          $("#storage-risk-copy").hidden = false;
          $("#storage-risk-ack-row").hidden = false;
        } else {
          $("#storage-risk-copy").hidden = true;
          $("#storage-risk-ack-row").hidden = true;
        }
        await refreshWorkspaceChoices();
        $("#workspace-dialog").showModal();
      }
      void updateStorageStatus();
    } catch (error) {
      translations = {};
      render();
      $("#loading-skeleton")?.remove();
      if (!workspaceSelected) $("#workspace-dialog").showModal();
    }
  }
  const DATETIME_TRANSLATION_FALLBACKS = {
    en: {
      "datetime.title": "Date and time",
      "datetime.source": "Time source",
      "datetime.current": "Use current date and time",
      "datetime.custom": "Choose a date and time",
      "datetime.value": "Chosen date and time",
      "datetime.dateFormat": "Date format",
      "datetime.locale": "Browser locale",
      "datetime.mdy": "Month / day / year",
      "datetime.dmy": "Day / month / year",
      "datetime.ymd": "Year / month / day",
      "datetime.iso": "ISO 8601",
      "datetime.showDate": "Show date",
      "datetime.showTime": "Show time",
      "datetime.timeFormat": "Clock format",
      "datetime.24h": "24-hour",
      "datetime.12h": "12-hour",
      "shortcut.targets": "Linked nodes",
      "shortcut.selectTarget": "Select a destination…",
      "shortcut.addTarget": "Add destination",
      "shortcut.removeTarget": "Remove destination",
      "shortcut.hint": "Choose one or more nodes to open from this shortcut.",
      "shortcut.id": "Reference / anchor ID",
      "shortcut.idHint":
        "Use it in the URL as #my-node-1. Leave empty to use the internal ID.",
    },
    "pt-BR": {
      "datetime.title": "Data e hora",
      "datetime.source": "Origem da data e hora",
      "datetime.current": "Usar data e hora atuais",
      "datetime.custom": "Escolher data e hora",
      "datetime.value": "Data e hora escolhidas",
      "datetime.dateFormat": "Formato da data",
      "datetime.locale": "Idioma do navegador",
      "datetime.mdy": "Mês / dia / ano",
      "datetime.dmy": "Dia / mês / ano",
      "datetime.ymd": "Ano / mês / dia",
      "datetime.iso": "ISO 8601",
      "datetime.showDate": "Mostrar data",
      "datetime.showTime": "Mostrar horário",
      "datetime.timeFormat": "Formato do relógio",
      "datetime.24h": "24 horas",
      "datetime.12h": "12 horas",
      "shortcut.targets": "Nodes vinculados",
      "shortcut.selectTarget": "Selecione um destino…",
      "shortcut.addTarget": "Adicionar destino",
      "shortcut.removeTarget": "Remover destino",
      "shortcut.hint": "Escolha um ou mais nodes para abrir por este atalho.",
      "shortcut.id": "ID de referência / âncora",
      "shortcut.idHint":
        "Use na URL como #my-node-1. Deixe vazio para usar o ID interno.",
    },
  };
  function t(key) {
    const translated = translations[key];
    if (translated && translated !== key) return translated;
    return DATETIME_TRANSLATION_FALLBACKS[locale]?.[key] || translated || key;
  }
  function applyLocale() {
    document.documentElement.lang = locale === "pt-BR" ? "pt-BR" : "en";
    $$("[data-i18n]").forEach((element) => {
      element.textContent = t(element.dataset.i18n);
    });
    $$("[data-i18n-aria]").forEach((element) => {
      element.setAttribute("aria-label", t(element.dataset.i18nAria));
    });
    $("#command-search").placeholder = t("palette.placeholder");
    $("#language-select").value = locale;
    $("#settings-language").value = locale;
    updateSnapToggle();
    refreshToolbarControlLabels();
  }
  const edgeGroup = $("#edge-group");

  function normalizeDocument(input) {
    const source = ProjectiumCore.repairLegacyTodoChildren(input);
    const result = validateDocument(source, { allowOlder: true });
    if (!result.ok) throw new Error(result.message);
    const value =
      typeof structuredClone === "function"
        ? structuredClone(source)
        : JSON.parse(JSON.stringify(source));
    value.version = 1;
    value.meta ||= {
      workspace: "Meu projeto",
      createdAt: now(),
      updatedAt: now(),
    };
    value.settings ||= { theme: "dark" };
    value.viewport ||= { x: 0, y: 0, zoom: 1 };
    const normalizeChecklistItems = (items, prefix, allowChildren = false) => {
      const ids = new Set();
      if (!Array.isArray(items)) return [];
      const normalizeItem = (raw, childrenAllowed) => {
        const source =
          typeof raw === "string"
            ? { text: raw }
            : raw && typeof raw === "object" && !Array.isArray(raw)
              ? raw
              : null;
        if (!source) return null;
        let id =
          typeof source.id === "string" && source.id ? source.id : uid(prefix);
        while (ids.has(id)) id = uid(prefix);
        ids.add(id);
        const item = {
          id,
          text: String(source.text || ""),
          completed: Boolean(source.completed),
          collapsed: childrenAllowed && Boolean(source.collapsed),
        };
        if (childrenAllowed && Array.isArray(source.children)) {
          item.children = source.children
            .map((child) => normalizeItem(child, false))
            .filter(Boolean);
        }
        return item;
      };
      return items
        .map((item) => normalizeItem(item, allowChildren))
        .filter(Boolean);
    };
    value.nodes = value.nodes.map((node) => ({
      completedAt: null,
      content: "",
      description: node.content || "",
      items: [],
      subtasks: [],
      chart: { type: "bar", data: [] },
      shortcutTargets: [],
      x: 120,
      y: 120,
      category: categoryForType(node.type),
      icon: iconForType(node.type),
      accentColor: "",
      width: 194,
      height: 112,
      url: "",
      mediaUrl: "",
      mediaKind: "image",
      language: "javascript",
      pinned: false,
      collapsed: false,
      ports: { inputs: [], outputs: [] },
      fields: {},
      parentGroupId: null,
      status: "",
      zIndex: 0,
      createdAt: now(),
      updatedAt: now(),
      ...node,
      items: normalizeChecklistItems(node.items, "item", node.type === "todo"),
      subtasks: normalizeChecklistItems(node.subtasks, "subtask"),
      chart: {
        type: ["pie", "bar", "line"].includes(node.chart?.type)
          ? node.chart.type
          : "bar",
        data: Array.isArray(node.chart?.data)
          ? node.chart.data
              .filter((point) => point && Number.isFinite(Number(point.value)))
              .slice(0, 12)
              .map((point, index) => ({
                label: String(point.label || `Item ${index + 1}`),
                value: Number(point.value),
              }))
          : [],
      },
      shortcutId: String(node.shortcutId || ""),
      shortcutTargets: Array.isArray(node.shortcutTargets)
        ? [
            ...new Set(
              node.shortcutTargets.filter(
                (id) =>
                  typeof id === "string" &&
                  value.nodes.some((target) => target.id === id),
              ),
            ),
          ]
        : [],
      contactEntries: Array.isArray(node.contactEntries)
        ? node.contactEntries
            .filter(
              (item) =>
                item &&
                typeof item.service === "string" &&
                typeof item.url === "string",
            )
            .map((item) => ({ service: item.service, url: item.url }))
        : [],
      dateFormat: ["locale", "mdy", "dmy", "ymd", "iso"].includes(
        node.dateFormat,
      )
        ? node.dateFormat
        : "locale",
      datetimeMode: node.datetimeMode === "custom" ? "custom" : "current",
      datetimeValue:
        typeof node.datetimeValue === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(node.datetimeValue)
          ? node.datetimeValue
          : "",
      showDate: node.showDate !== false || node.showTime === false,
      showTime: node.showTime !== false || node.showDate === false,
      timeFormat: node.timeFormat === "12" ? "12" : "24",
    }));
    value.edges = value.edges.map((edge) => ({ kind: "relates", ...edge }));
    return value;
  }

  function categoryForType(type) {
    return type === "task"
      ? "Workflow"
      : type === "group"
        ? "Group"
        : type === "reference"
          ? "Reference"
          : type === "script"
            ? "Development"
            : type === "todo"
              ? "Planning"
              : type === "chart"
                ? "Analytics"
                : type === "shortcut"
                  ? "Navigation"
                  : type === "media"
                    ? "Media"
                    : type === "contacts"
                      ? "Contacts"
                      : type === "datetime"
                        ? "Datetime"
                        : "Ideation";
  }
  function iconForType(type) {
    return type === "task"
      ? "fa-diagram-project"
      : type === "group"
        ? "fa-layer-group"
        : type === "reference"
          ? "fa-link"
          : type === "script"
            ? "fa-code"
            : type === "todo"
              ? "fa-list-check"
              : type === "chart"
                ? "fa-chart-pie"
                : type === "shortcut"
                  ? "fa-arrow-up-right-from-square"
                  : type === "media"
                    ? "fa-photo-film"
                    : type === "contacts"
                      ? "fa-address-book"
                      : type === "datetime"
                        ? "fa-calendar-days"
                        : "fa-lightbulb";
  }

  function safeReferenceUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw);
      return ["http:", "https:"].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  }

  function appendMarkdownInline(parent, source) {
    const pattern =
      /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)]+\)|\*\*(?:(?!\*\*)[^\n])+\*\*|__(?:(?!__)[^\n])+__|~~[^~\n]+~~|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w))/g;
    let cursor = 0;
    for (const match of String(source).matchAll(pattern)) {
      const token = match[0];
      const start = match.index;
      if (start > cursor)
        parent.appendChild(
          document.createTextNode(source.slice(cursor, start)),
        );
      if (token.startsWith("`")) {
        const code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (token.startsWith("[")) {
        const parts = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        const href = parts ? safeReferenceUrl(parts[2]) : null;
        if (!href) parent.appendChild(document.createTextNode(token));
        else {
          const link = document.createElement("a");
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          appendMarkdownInline(link, parts[1]);
          parent.appendChild(link);
        }
      } else {
        const delimiter = token.startsWith("**")
          ? 2
          : token.startsWith("__") || token.startsWith("~~")
            ? 2
            : 1;
        const content = token.slice(delimiter, -delimiter);
        const element =
          token.startsWith("**") || token.startsWith("__")
            ? "strong"
            : token.startsWith("~~")
              ? "del"
              : "em";
        const formatted = document.createElement(element);
        appendMarkdownInline(formatted, content);
        parent.appendChild(formatted);
      }
      cursor = start + token.length;
    }
    if (cursor < source.length)
      parent.appendChild(document.createTextNode(source.slice(cursor)));
  }

  function renderMarkdown(container, value) {
    container.replaceChildren();
    container.classList.add("markdown-body");
    const lines = String(value ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    const isBlockStart = (line) =>
      /^\s{0,3}(?:#{1,6}\s|```|~~~|>\s?|[-*+]\s+|\d+[.)]\s+|(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(
        line,
      );
    let index = 0;
    const appendCodeBlock = (target, codeLines) => {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = codeLines.join("\n");
      pre.appendChild(code);
      target.appendChild(pre);
    };
    const parseList = (baseIndent, ordered) => {
      const list = document.createElement(ordered ? "ol" : "ul");
      while (index < lines.length) {
        const match = lines[index].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        const indent = match ? match[1].replace(/\t/g, "    ").length : -1;
        if (!match || indent !== baseIndent || /^\d/.test(match[2]) !== ordered)
          break;
        const item = document.createElement("li");
        appendMarkdownInline(item, match[3]);
        index += 1;
        while (index < lines.length && lines[index].trim()) {
          const nested = lines[index].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (nested) {
            const nestedIndent = nested[1].replace(/\t/g, "    ").length;
            if (nestedIndent <= baseIndent) break;
            item.appendChild(parseList(nestedIndent, /^\d/.test(nested[2])));
          } else {
            const continuation = lines[index].match(/^(\s+)(.*)$/);
            if (
              !continuation ||
              continuation[1].replace(/\t/g, "    ").length <= baseIndent
            )
              break;
            item.appendChild(document.createElement("br"));
            appendMarkdownInline(item, continuation[2]);
            index += 1;
          }
        }
        list.appendChild(item);
      }
      return list;
    };
    while (index < lines.length) {
      if (!lines[index].trim()) {
        index += 1;
        continue;
      }
      if (/^\s{0,3}(?:```|~~~)/.test(lines[index])) {
        const fence = lines[index].trim().slice(0, 3);
        const codeLines = [];
        index += 1;
        while (
          index < lines.length &&
          !new RegExp(`^\\s{0,3}${fence}`).test(lines[index])
        )
          codeLines.push(lines[index++]);
        if (index < lines.length) index += 1;
        appendCodeBlock(container, codeLines);
        continue;
      }
      const treeLine = (line) => /[├└]──|│/.test(line);
      if (treeLine(lines[index]) || treeLine(lines[index + 1] || "")) {
        const codeLines = [];
        if (!treeLine(lines[index])) codeLines.push(lines[index++]);
        while (index < lines.length && treeLine(lines[index]))
          codeLines.push(lines[index++]);
        appendCodeBlock(container, codeLines);
        continue;
      }
      if (/^(?: {4,}|\t)/.test(lines[index])) {
        const codeLines = [];
        while (index < lines.length && /^(?: {4,}|\t)/.test(lines[index]))
          codeLines.push(lines[index++].replace(/^(?: {4}|\t)/, ""));
        appendCodeBlock(container, codeLines);
        continue;
      }
      const heading = lines[index].match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (heading) {
        const element = document.createElement(`h${heading[1].length}`);
        appendMarkdownInline(element, heading[2]);
        container.appendChild(element);
        index += 1;
        continue;
      }
      if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[index])) {
        container.appendChild(document.createElement("hr"));
        index += 1;
        continue;
      }
      if (/^\s{0,3}>/.test(lines[index])) {
        const quote = document.createElement("blockquote");
        while (index < lines.length && /^\s{0,3}>/.test(lines[index])) {
          if (quote.childNodes.length)
            quote.appendChild(document.createElement("br"));
          appendMarkdownInline(
            quote,
            lines[index++].replace(/^\s{0,3}>\s?/, ""),
          );
        }
        container.appendChild(quote);
        continue;
      }
      const listMatch = lines[index].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (listMatch) {
        const indent = listMatch[1].replace(/\t/g, "    ").length;
        container.appendChild(parseList(indent, /^\d/.test(listMatch[2])));
        continue;
      }
      const paragraphLines = [];
      while (
        index < lines.length &&
        lines[index].trim() &&
        (paragraphLines.length === 0 || !isBlockStart(lines[index]))
      ) {
        paragraphLines.push(lines[index++]);
      }
      const paragraph = document.createElement("p");
      paragraphLines.forEach((line, lineIndex) => {
        if (lineIndex) paragraph.appendChild(document.createElement("br"));
        appendMarkdownInline(paragraph, line);
      });
      container.appendChild(paragraph);
    }
  }

  function highlightScript(source, language = "javascript") {
    const lang = language === "luau" ? "lua" : language;
    if (lang === "markdown") {
      return String(source)
        .split("\n")
        .map((line) => {
          const escaped = escapeHtml(line);
          if (/^\s{0,3}#{1,6}\s/.test(line))
            return `<span class="syntax-tag">${escaped}</span>`;
          if (/^\s{0,3}(?:>|[-*+]\s|\d+\.\s|```|~~~|---\s*$)/.test(line))
            return `<span class="syntax-keyword">${escaped}</span>`;
          return escaped.replace(
            /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\([^)]*\)|\*[^*]+\*)/g,
            (token) => `<span class="syntax-string">${token}</span>`,
          );
        })
        .join("\n");
    }
    const keywordSets = {
      html: "DOCTYPE html head body title meta link script style div span main section article header footer form input button a img ul li h1 h2 h3 p",
      javascript:
        "async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield true false null undefined",
      css: "important media supports keyframes from to and not only screen root hover focus active before after",
      python:
        "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self",
      rust: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type union unsafe use where while",
      c: "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex _Imaginary",
      cpp: "alignas alignof and asm auto bool break case catch char class const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not nullptr operator or private protected public register reinterpret_cast return short signed sizeof static static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while",
      csharp:
        "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while",
      "objective-c":
        "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while id self nil YES NO @interface @implementation @end @property @synthesize @dynamic @selector @protocol @class @import",
      lua: "and break do else elseif end false for function if in local nil not or repeat return then true until while continue type export typeof",
      json: "true false null",
      yaml: "true false null yes no on off",
    };
    const keywords = (keywordSets[lang] || keywordSets.javascript)
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const comments =
      lang === "html"
        ? "<!--[\\s\\S]*?-->"
        : lang === "json"
          ? "(?!)"
          : lang === "yaml"
            ? "#[^\\n]*"
            : lang === "python"
              ? "#[^\\n]*|\\x22\\x22\\x22[\\s\\S]*?\\x22\\x22\\x22|\\x27\\x27\\x27[\\s\\S]*?\\x27\\x27\\x27"
              : lang === "lua"
                ? "--(?:\\[\\[[\\s\\S]*?\\]\\]|[^\\n]*)"
                : "(?:\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)";
    const strings =
      "(?:\\x22(?:\\\\.|[^\\x22\\\\])*\\x22|\\x27(?:\\\\.|[^\\x27\\\\])*\\x27|`(?:\\\\.|[^`\\\\])*`)";
    const tag = lang === "html" ? "(?:<![^>]*>|<\\/?[A-Za-z][^>]*>)" : "(?!)";
    const key =
      lang === "json"
        ? "\\x22(?:\\\\.|[^\\x22\\\\])*\\x22(?=\\s*:)"
        : lang === "yaml"
          ? "^[ \\t]*[\\w.-]+(?=\\s*:)"
          : "(?!)";
    const regex = new RegExp(
      `(${comments})|(${key})|(${strings})|(${tag})|(\\b(?:0[xX][\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b)|(\\b(?:${keywords})\\b)|(\\b[A-Za-z_$][\\w$]*(?=\\s*\\())`,
      "gm",
    );
    let output = "";
    let cursor = 0;
    for (const match of source.matchAll(regex)) {
      output += escapeHtml(source.slice(cursor, match.index));
      const token = match[0];
      const className = match[1]
        ? "comment"
        : match[2]
          ? "tag"
          : match[3]
            ? "string"
            : match[4]
              ? "tag"
              : match[5]
                ? "number"
                : match[6]
                  ? "keyword"
                  : "function";
      output += `<span class="syntax-${className}">${escapeHtml(token)}</span>`;
      cursor = match.index + token.length;
    }
    return output + escapeHtml(source.slice(cursor));
  }

  function updateCodeHighlight() {
    const textarea = $("#script-code");
    const code = $("#code-highlight");
    if (!textarea || !code) return;
    code.innerHTML = highlightScript(
      textarea.value,
      $("#script-language").value,
    );
    if (textarea.value.endsWith("\n")) code.innerHTML += " ";
    const backdrop = $(".code-editor-highlight");
    backdrop.scrollTop = textarea.scrollTop;
    backdrop.scrollLeft = textarea.scrollLeft;
  }
  function indentCodeSelection(textarea, outdent = false) {
    const value = textarea.value;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (!outdent && start === end) {
      textarea.setRangeText("  ", start, end, "end");
    } else {
      const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const nextBreak = value.indexOf("\n", end);
      const lineEnd = nextBreak === -1 ? value.length : nextBreak;
      const lines = value.slice(lineStart, lineEnd).split("\n");
      let removedBeforeStart = 0;
      let removedTotal = 0;
      const updated = lines
        .map((line, index) => {
          if (!outdent) return `  ${line}`;
          const match = line.match(/^(?:\t| {1,2})/);
          const removed = match ? match[0].length : 0;
          if (index === 0) removedBeforeStart = removed;
          removedTotal += removed;
          return line.slice(removed);
        })
        .join("\n");
      textarea.setRangeText(updated, lineStart, lineEnd, "select");
      if (outdent) {
        textarea.setSelectionRange(
          Math.max(lineStart, start - removedBeforeStart),
          Math.max(lineStart, end - removedTotal),
        );
      } else {
        textarea.setSelectionRange(start + 2, end + 2 * lines.length);
      }
    }
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function validateDocument(input, { allowOlder = false } = {}) {
    return ProjectiumCore.validateDocument(input, { allowOlder });
  }

  function isManualBackupRecent() {
    return Boolean(
      lastManualBackupAt &&
      Date.now() - Date.parse(lastManualBackupAt) < 7 * 24 * 60 * 60 * 1000,
    );
  }
  async function updateStorageStatus() {
    if (!storageBootstrap) return;
    try {
      storageStatusSnapshot = await WorkspaceStorage.storageStatus();
      const on = storageStatusSnapshot.persistent === true;
      $("#durable-status").textContent =
        `Durable browser storage: ${on ? "on" : "off"}`;
      $("#storage-status").textContent =
        `${storageStatusSnapshot.backend} · ${storageReadOnly ? "read-only tab" : "autosave"}`;
      const backup =
        await WorkspaceStorage.manualExportStatus(activeWorkspaceId);
      lastManualBackupAt = backup.exportedAt;
      $("#backup-status").textContent = backup.exportedAt
        ? `Last backed up: ${Math.max(0, Math.floor((Date.now() - Date.parse(backup.exportedAt)) / 60000))} min ago`
        : "Last backed up: never";
    } catch {
      $("#durable-status").textContent = "Durable browser storage: off";
    }
  }
  function saveSoon() {
    if (storageReadOnly) {
      showToast(t("storage.readOnly"));
      return;
    }
    $("#save-state").classList.add("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void saveNow();
    }, AUTOSAVE_MS);
  }
  async function saveNow() {
    if (!storageBootstrap || storageReadOnly) return null;
    clearTimeout(saveTimer);
    doc.meta.updatedAt = now();
    try {
      const saved = await WorkspaceStorage.save(doc, {
        id: activeWorkspaceId,
        name: doc.meta.workspace || "Meu projeto",
      });
      activeWorkspaceRecord = saved;
      $("#save-state").classList.remove("saving");
      $("#save-state").setAttribute(
        "aria-label",
        `Saved revision ${saved.revision}`,
      );
      if (saved.fileConflict || saved.fileWriteError) {
        $("#storage-recovery-banner").hidden = false;
        if (saved.fileConflict) {
          fileConflictStatus =
            await WorkspaceStorage.getLinkedFileStatus(activeWorkspaceId);
          $("#workspace-conflict-dialog").showModal();
        }
      }
      await updateStorageStatus();
      return saved;
    } catch (error) {
      $("#blocking-banner").hidden = false;
      $("#storage-status").textContent = "IndexedDB · save failed";
      console.error("Workspace save failed", error);
      return null;
    }
  }
  function shouldWarnBeforeUnload() {
    if (!activeWorkspaceRecord) return true;
    return activeWorkspaceRecord.fileHandleId
      ? (activeWorkspaceRecord.lastFileWriteRevision || 0) <
          activeWorkspaceRecord.revision
      : !isManualBackupRecent();
  }
  window.addEventListener("beforeunload", (event) => {
    if (!shouldWarnBeforeUnload()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  ["visibilitychange", "pagehide", "beforeunload"].forEach((eventName) => {
    window.addEventListener(eventName, () => {
      void WorkspaceStorage.flush?.().catch(() => {});
    });
  });

  function taskStatus(node) {
    if (node.type === "todo")
      return ProjectiumCore.deriveNodeStatus(node, doc.edges, doc.nodes);
    if (node.type !== "task") return null;
    return ProjectiumCore.deriveNodeStatus(node, doc.edges, doc.nodes);
  }
  function getNode(id) {
    return doc.nodes.find((node) => node.id === id);
  }
  function hiddenByCollapsedGroup(node) {
    const seen = new Set();
    let parentId = node.parentGroupId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = getNode(parentId);
      if (!parent) return false;
      if (parent.collapsed) return true;
      parentId = parent.parentGroupId;
    }
    return false;
  }
  function visibleNodes() {
    let nodes = doc.nodes;
    if (activeView === "done")
      nodes = nodes.filter((node) => node.type === "task" && node.completedAt);
    else if (activeView === "blocked")
      nodes = nodes.filter((node) => taskStatus(node) === "blocked");
    else if (activeView !== "all")
      nodes = nodes.filter(
        (node) =>
          node.type !== "task" ||
          ["unlocked", "doing"].includes(taskStatus(node)),
      );
    const query = String($("#canvas-search")?.value || "")
      .trim()
      .toLocaleLowerCase();
    if (query)
      nodes = nodes.filter((node) =>
        [
          node.title,
          node.content,
          node.description,
          node.type,
          node.url,
          node.mediaUrl,
          ...(node.items || []).flatMap((item) => [
            item.text,
            ...(item.children || []).map((child) => child.text),
          ]),
        ].some((value) =>
          String(value || "")
            .toLocaleLowerCase()
            .includes(query),
        ),
      );
    return nodes
      .filter((node) => !hiddenByCollapsedGroup(node))
      .sort((a, b) => {
        if (a.type === "group" && b.type !== "group") return -1;
        if (a.type !== "group" && b.type === "group") return 1;
        return (a.zIndex || 0) - (b.zIndex || 0);
      });
  }
  function render() {
    const activeNodes = visibleNodes();
    const activeIds = new Set(activeNodes.map((node) => node.id));
    const bundles = ProjectiumCore.bundleVisibleEdges(
      doc.edges,
      doc.nodes,
    ).filter(
      (bundle) => activeIds.has(bundle.from.id) && activeIds.has(bundle.to.id),
    );
    const portLayout = ProjectiumCore.layoutConnectionPorts(bundles, doc.nodes);
    let portSizesChanged = false;
    doc.nodes.forEach((node) => {
      const size = portLayout.sizes[node.id];
      if (!size) return;
      const current = ProjectiumCore.effectiveSize(node);
      if (node.type === "group" && node.collapsed) {
        if (size.height > current.height + 0.5) {
          node.connectionPortHeight = size.height;
          node.updatedAt = now();
          portSizesChanged = true;
        }
      } else if (size.height > current.height + 0.5) {
        node.height = size.height;
        node.updatedAt = now();
        portSizesChanged = true;
      }
      if (size.width > current.width + 0.5) {
        node.width = size.width;
        node.updatedAt = now();
        portSizesChanged = true;
      }
    });
    if (portSizesChanged && !storageReadOnly) saveSoon();
    const renderedNodes = nodesInViewport(activeNodes);
    const visible = new Set(renderedNodes.map((node) => node.id));
    applyViewportTransform();
    const keepMedia = new Map(
      renderedNodes
        .filter((node) => node.type === "media")
        .map((node) => [node.id, node]),
    );
    const keepDatetime = new Set(
      renderedNodes.filter((node) => node.type === "datetime").map((node) => node.id),
    );
    [...transform.children].forEach((element) => {
      const id = element.dataset.id;
      if (element.id === "selection-frame") return;
      if (
        !id ||
        (!keepMedia.has(id) && !keepDatetime.has(id)) ||
        (keepMedia.has(id) && element.__projectiumNodeRef !== keepMedia.get(id))
      )
        element.remove();
    });
    renderedNodes.forEach((node) => {
      let element = ["media", "datetime"].includes(node.type)
        ? $(`.node.${node.type}[data-id="${CSS.escape(node.id)}"]`, transform)
        : null;
      if (element && node.type === "media") updateMediaNodeElement(element, node);
      else if (element && node.type === "datetime") updateDatetimeNodeElement(element, node);
      else {
        element = createNodeElement(node);
        if (["media", "datetime"].includes(node.type)) element.__projectiumNodeRef = node;
        if (node.type === "datetime") element.__datetimeSignature = datetimeSignature(node);
        transform.appendChild(element);
      }
      if (node.type === "group" && !node.collapsed) {
        const handle = $(".node-resize-handle", element);
        handle.classList.add("group-resize-proxy");
        handle.dataset.groupId = node.id;
        handle.style.left = `${node.x + (node.width || nodeDimensions(node.type).width) - 18}px`;
        handle.style.top = `${node.y + (node.height || nodeDimensions(node.type).height) - 18}px`;
        handle.style.right = "auto";
        handle.style.bottom = "auto";
        handle.addEventListener("pointerdown", (event) =>
          beginNodeResize(event, node),
        );
        transform.appendChild(handle);
      }
    });
    let selectionFrame = $("#selection-frame", transform);
    if (!selectionFrame) { selectionFrame=document.createElement("div"); selectionFrame.id="selection-frame"; selectionFrame.className="selection-frame"; selectionFrame.setAttribute("aria-hidden","true"); transform.appendChild(selectionFrame); }
    const selectedNodes = [...selectedIds].map(getNode).filter((node) => node && visible.has(node.id));
    if (selectedNodes.length > 1) {
      const left=Math.min(...selectedNodes.map((node)=>node.x));
      const top=Math.min(...selectedNodes.map((node)=>node.y));
      const right=Math.max(...selectedNodes.map((node)=>node.x+(node.width||nodeDimensions(node.type).width)));
      const bottom=Math.max(...selectedNodes.map((node)=>node.y+(node.height||nodeDimensions(node.type).height)));
      Object.assign(selectionFrame.style,{display:"block",left:`${left-10}px`,top:`${top-10}px`,width:`${right-left+20}px`,height:`${bottom-top+20}px`});
    } else selectionFrame.style.display="none";
    applyReadOnlyControls();
    drawEdges(visible, bundles, portLayout.ports);
    const hasCycle = ProjectiumCore.hasDependencyCycle(doc.nodes, doc.edges);
    $("#cycle-warning").hidden = !hasCycle;
    const empty = doc.nodes.length === 0;
    $("#empty-state").hidden = !empty || welcomeDismissed;
    $("#show-welcome-button").hidden = !empty || !welcomeDismissed;
    $("#node-count-label").textContent =
      `${doc.nodes.length} nodes · ${doc.edges.length} edges`;
    $("#selection-count").textContent =
      selectedIds.size > 1
        ? t("node.selectionCount").replace("{count}", String(selectedIds.size))
        : "";
    $("#toolbar-view").textContent = {
      next: "NEXT UP",
      blocked: "BLOCKED",
      all: "ALL NODES",
      done: "DONE",
    }[activeView];
    updateCounts();
    updateInspector();
    $("#zoom-label").textContent = `${Math.round(doc.viewport.zoom * 100)}%`;
  }
  function applyViewportTransform() {
    const value = `translate3d(${doc.viewport.x}px,${doc.viewport.y}px,0) scale(${doc.viewport.zoom})`;
    transform.style.transform = value;
    edgeLayer.style.transform = value;
    const gridSize = 80 * doc.viewport.zoom;
    canvas.style.backgroundPosition = `${doc.viewport.x}px ${doc.viewport.y}px`;
    canvas.style.backgroundSize = `${gridSize}px ${gridSize}px`;
    $("#zoom-label").textContent = `${Math.round(doc.viewport.zoom * 100)}%`;
  }
  function scheduleViewportRender() {
    if (viewportRenderFrame !== null) return;
    viewportRenderFrame = requestAnimationFrame(() => {
      viewportRenderFrame = null;
      render();
    });
  }
  function nodesInViewport(nodes) {
    const rect = canvas.getBoundingClientRect();
    const zoom = Math.max(0.1, Number(doc.viewport.zoom) || 1);
    const width = canvas.clientWidth || rect.width;
    const height = canvas.clientHeight || rect.height;
    const overscanX = Math.max(280, width * 0.55) / zoom;
    const overscanY = Math.max(240, height * 0.55) / zoom;
    const bounds = {
      left: -doc.viewport.x / zoom - overscanX,
      top: -doc.viewport.y / zoom - overscanY,
      right: (width - doc.viewport.x) / zoom + overscanX,
      bottom: (height - doc.viewport.y) / zoom + overscanY,
    };
    return nodes.filter((node) =>
      ProjectiumCore.nodeIntersectsViewport(node, bounds),
    );
  }
  function createNodeElement(node) {
    const el = document.createElement("article");
    const status = taskStatus(node);
    const isGroup = node.type === "group";
    const groupChildren = isGroup
      ? doc.nodes.filter((item) => item.parentGroupId === node.id).length
      : 0;
    const nodeIcon = NODE_ICON_CHOICES.some((item) => item.icon === node.icon)
      ? node.icon
      : iconForType(node.type);
    const label = t(`node.type.${node.type}`).toUpperCase();
    const alignAnchorId = document.querySelector("#align-dialog")?.open ? [...selectedIds][0] : null;
    el.className = `node ${node.type}${selectedIds.has(node.id) ? " selected" : ""}${node.pinned ? " pinned" : ""}${node.collapsed ? " collapsed" : ""}${node.id === alignAnchorId ? " align-anchor" : ""}`;
    el.dataset.id = node.id;
    el.tabIndex = 0;
    el.setAttribute("role", "group");
    el.setAttribute(
      "aria-label",
      `${label}: ${node.title || t("node.untitled")}`,
    );
    el.style.width = `${node.width || 194}px`;
    const dimensions = nodeDimensions(node.type);
    el.style.height = `${isGroup && node.collapsed ? Math.max(48, node.connectionPortHeight || 48) : Math.max(isGroup ? 180 : 96, node.height || dimensions.height)}px`;
    el.style.transform = `translate3d(${node.x}px,${node.y}px,0)`;
    const childLayers = isGroup
      ? doc.nodes
          .filter((item) => item.parentGroupId === node.id)
          .map((item) => item.zIndex || 0)
      : [];
    el.style.zIndex = String(
      childLayers.length ? Math.min(...childLayers) - 1 : node.zIndex || 0,
    );
    if (node.accentColor)
      el.style.setProperty("--node-accent", node.accentColor);
    el.innerHTML = `<div class="node-header${isGroup ? " group-header-drag" : ""}"><i class="node-icon fa-solid ${nodeIcon}" aria-hidden="true"></i><span class="node-type">${label}</span>${node.pinned ? '<i class="node-pin fa-solid fa-thumbtack" aria-label="Pinned"></i>' : ""}${node.type === "task" ? `<span class="node-status ${status}"></span>` : ""}${isGroup ? `<span class="group-child-count">${groupChildren}</span><button class="group-collapse-button" type="button" data-node-control aria-label="${node.collapsed ? t("node.group.expand") : t("node.group.collapse")}" title="${node.collapsed ? t("node.group.expand") : t("node.group.collapse")}"><i class="fa-solid ${node.collapsed ? "fa-chevron-down" : "fa-chevron-up"}" aria-hidden="true"></i></button>` : ""}</div><div class="node-title"></div><div class="node-content"></div>${node.type === "task" ? `<div class="node-footer"><span>${status}</span><span>${node.completedAt ? t("node.completed") : t("node.open")}</span></div>` : ""}${isGroup ? `<button class="node-resize-handle" type="button" data-node-control aria-label="${t("node.group.resize")}" title="${t("node.group.resize")}"><i class="fa-solid fa-up-right-and-down-left-from-center" aria-hidden="true"></i></button>` : ""}`;
    const oldResizeHandle = $(".node-resize-handle", el);
    const resizeHandle = document.createElement("span");
    resizeHandle.className = "node-resize-handle";
    resizeHandle.tabIndex = 0;
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-orientation", "horizontal");
    resizeHandle.setAttribute("aria-label", t("node.resize"));
    resizeHandle.title = t("node.resize");
    resizeHandle.dataset.nodeControl = "";
    if (oldResizeHandle) oldResizeHandle.replaceWith(resizeHandle);
    else el.appendChild(resizeHandle);
    $(".node-title", el).textContent = node.title || "Sem título";
    const content = $(".node-content", el);
    renderNodeContent(node, content);
    if (node.type === "task" && !node.userResized) {
      requestAnimationFrame(() => {
        if (!el.isConnected) return;
        const body = el.querySelector(".node-content");
        if (!body) return;
        // Grow only by actual clipped content; never add the already allocated height.
        const overflow = body.scrollHeight - body.clientHeight;
        if (overflow > 4) {
          const base = Math.max(nodeDimensions("task").height, Number(node.height) || 0);
          const next = Math.ceil(base + overflow + 4);
          if (next > base) { node.height = next; el.style.height = `${next}px`; saveSoon(); }
        }
      });
    }
    if (connectMode && connectSource === node.id)
      el.classList.add("connect-source");
    el.addEventListener("pointerdown", onNodePointerDown);
    el.addEventListener("dblclick", (event) => {
      if (!event.target.closest("[data-node-control], a"))
        selectNode(node.id, true, event);
    });
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      const todoToggle = event.target.closest("[data-todo-toggle]");
      if (todoToggle) {
        toggleTodoItem(node.id, todoToggle.dataset.todoToggle);
        return;
      }
      const todoChildToggle = event.target.closest("[data-todo-child-toggle]");
      if (todoChildToggle) {
        toggleTodoItem(node.id, todoChildToggle.dataset.todoChildToggle);
        return;
      }
      const subtaskToggle = event.target.closest("[data-subtask-toggle]");
      if (subtaskToggle) {
        toggleTaskSubtask(node.id, subtaskToggle.dataset.subtaskToggle);
        return;
      }
      if (suppressNodeClickId === node.id) {
        suppressNodeClickId = null;
        return;
      }
      if (event.target.closest("[data-node-control], a")) return;
      if (connectMode) handleConnectClick(node.id);
      else if (event.ctrlKey || event.metaKey)
        toggleNodeSelection(node.id, event);
      else if (selectedIds.size > 1 || !selectedIds.has(node.id))
        selectNode(node.id, true, event);
      else openInspectorForNode(node.id, event);
    });
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectNode(node.id, true, event);
        return;
      }
      const vectors = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const vector = vectors[event.key];
      if (!vector) return;
      const candidates = visibleNodes()
        .filter((other) => other.id !== node.id)
        .map((other) => {
          const dx =
            other.x +
            (other.width || 194) / 2 -
            (node.x + (node.width || 194) / 2);
          const dy =
            other.y +
            (other.height || 112) / 2 -
            (node.y + (node.height || 112) / 2);
          const forward = dx * vector[0] + dy * vector[1];
          return {
            other,
            forward,
            side: Math.abs(dx * vector[1] - dy * vector[0]),
          };
        })
        .filter((candidate) => candidate.forward > 0)
        .sort((a, b) => a.side + a.forward * 0.2 - (b.side + b.forward * 0.2));
      if (candidates[0]) {
        event.preventDefault();
        const target = candidates[0].other;
        const targetElement = $(`.node[data-id="${CSS.escape(target.id)}"]`);
        if (targetElement) targetElement.focus();
        else {
          centerOn(target.id);
          requestAnimationFrame(() =>
            $(`.node[data-id="${CSS.escape(target.id)}"]`)?.focus(),
          );
        }
      }
    });
    $(".group-collapse-button", el)?.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleGroupCollapsed(node.id);
    });
    $(".node-resize-handle", el)?.addEventListener("keydown", (event) => {
      const steps = {
        ArrowRight: [20, 0],
        ArrowLeft: [-20, 0],
        ArrowDown: [0, 20],
        ArrowUp: [0, -20],
      };
      const step = steps[event.key];
      if (!step) return;
      event.preventDefault();
      pushUndo();
      const minimum = resizeMinimum(node);
      const defaults = nodeDimensions(node.type);
      node.width = Math.max(
        minimum.width,
        (node.width || defaults.width) + step[0],
      );
      node.height = Math.max(
        minimum.height,
        (node.height || defaults.height) + step[1],
      );
      node.updatedAt = now();
      saveSoon();
      render();
    });
    return el;
  }
  function datetimeSignature(node) {
    return JSON.stringify([node.title,node.datetimeMode,node.datetimeValue,node.dateFormat,node.timeFormat,node.showDate,node.showTime]);
  }
  function updateDatetimeNodeElement(element, node) {
    const alignAnchorId = document.querySelector("#align-dialog")?.open ? [...selectedIds][0] : null;
    element.classList.toggle("selected", selectedIds.has(node.id));
    element.classList.toggle("align-anchor", node.id === alignAnchorId);
    element.setAttribute("aria-label", `${t("node.type.datetime").toUpperCase()}: ${node.title || t("node.untitled")}`);
    element.style.width = `${node.width || 194}px`;
    element.style.height = `${Math.max(96,node.height || nodeDimensions("datetime").height)}px`;
    element.style.transform = `translate3d(${node.x}px,${node.y}px,0)`;
    element.style.zIndex = String(node.zIndex || 0);
    $(".node-title", element).textContent = node.title || t("node.untitled");
    const signature = datetimeSignature(node);
    if (element.__datetimeSignature !== signature) {
      renderNodeContent(node, $(".node-content", element));
      element.__datetimeSignature = signature;
    }
  }

  function updateMediaNodeElement(element, node) {
    element.__projectiumNodeRef = node;
    element.classList.toggle("selected", selectedIds.has(node.id));
    element.classList.toggle("pinned", Boolean(node.pinned));
    element.classList.toggle("collapsed", Boolean(node.collapsed));
    element.setAttribute(
      "aria-label",
      `${t("node.type.media").toUpperCase()}: ${node.title || t("node.untitled")}`,
    );
    element.style.width = `${node.width || nodeDimensions("media").width}px`;
    element.style.height = `${Math.max(96, node.height || nodeDimensions("media").height)}px`;
    element.style.transform = `translate3d(${node.x}px,${node.y}px,0)`;
    element.style.zIndex = String(node.zIndex || 0);
    if (node.accentColor)
      element.style.setProperty("--node-accent", node.accentColor);
    else element.style.removeProperty("--node-accent");
    const icon = $(".node-icon", element);
    if (icon)
      icon.className = `node-icon fa-solid ${NODE_ICON_CHOICES.some((item) => item.icon === node.icon) ? node.icon : iconForType("media")}`;
    const title = $(".node-title", element);
    if (title) title.textContent = node.title || t("node.untitled");
    renderMediaPreview(node, $(".node-content", element));
  }
  function drawEdges(visible, bundles, portLayout) {
    edgeGroup.innerHTML = "";
    const hasCycle = ProjectiumCore.hasDependencyCycle(doc.nodes, doc.edges);
    const visibleNodes = doc.nodes.filter(
      (node) =>
        visible.has(node.id) &&
        !ProjectiumCore.hiddenByCollapsedGroup(node, doc.nodes),
    );
    const containsNode = (group, child) => {
      let parentId = child?.parentGroupId;
      const seen = new Set();
      while (parentId && !seen.has(parentId)) {
        if (parentId === group.id) return true;
        seen.add(parentId);
        parentId = getNode(parentId)?.parentGroupId;
      }
      return false;
    };
    const routeCache = new Map();
    (Array.isArray(bundles) ? bundles : []).forEach((bundle, bundleIndex) => {
      const { from, to, kind } = bundle;
      if (!visible.has(from.id) || !visible.has(to.id)) return;
      const obstacles = visibleNodes.filter(
        (node) =>
          node.id !== from.id &&
          node.id !== to.id &&
          !(
            node.type === "group" &&
            (containsNode(node, from) || containsNode(node, to))
          ),
      );
      visibleNodes
        .filter(
          (group) =>
            group.type === "group" &&
            !group.collapsed &&
            (containsNode(group, from) || containsNode(group, to)),
        )
        .forEach((group) => {
          obstacles.push({
            id: `${group.id}:header`,
            routingObstacle: true,
            type: "group-header",
            x: group.x,
            y: group.y,
            width: group.width || nodeDimensions("group").width,
            height: 46,
          });
        });
      const ports = portLayout?.[bundleIndex];
      const routeKey = `${kind}:${from.id}>${to.id}:${ports?.from?.x},${ports?.from?.y}:${ports?.to?.x},${ports?.to?.y}:${connectionPreferences().curve}`;
      let geometry = routeCache.get(routeKey);
      if (!geometry) {
        geometry = connectionGeometry(
          from,
          to,
          { x: 0, y: 0 },
          obstacles,
          ports?.from,
          ports?.to,
        );
        routeCache.set(routeKey, geometry);
      }
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute("d", geometry.path);
      path.setAttribute("class", kind);
      if (kind === "depends" && hasCycle) path.classList.add("cycle-warning");
      path.style.strokeDasharray = connectionDash(kind);
      path.setAttribute("marker-start", "url(#origin-dot)");
      path.setAttribute("marker-end", `url(#arrow-${kind})`);
      path.dataset.id = bundle.edgeIds[0];
      path.dataset.edgeIds = JSON.stringify(bundle.edgeIds);
      path.dataset.from = from.id;
      path.dataset.to = to.id;
      path.dataset.bundleCount = String(bundle.edgeIds.length);
      if (bundle.edgeIds.length > 1) path.classList.add("bundled-connection");
      path.setAttribute("role", "button");
      path.setAttribute("tabindex", "0");
      const fromTitle = from.title || from.type;
      const toTitle = to.title || to.type;
      path.setAttribute(
        "aria-label",
        `${fromTitle} → ${toTitle} (${kind})${bundle.edgeIds.length > 1 ? ` · ${bundle.edgeIds.length} conexões` : ""}`,
      );
      const title = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "title",
      );
      title.textContent = `From: ${fromTitle} → To: ${toTitle}${bundle.edgeIds.length > 1 ? ` (${bundle.edgeIds.length} connections)` : ""}`;
      path.appendChild(title);
      path.addEventListener("keydown", (event) => {
        if (event.key !== "Delete" && event.key !== "Backspace") return;
        event.preventDefault();
        pushUndo();
        const ids = new Set(JSON.parse(path.dataset.edgeIds || "[]"));
        doc.edges = doc.edges.filter((item) => !ids.has(item.id));
        saveSoon();
        render();
      });
      path.setAttribute("vector-effect", "non-scaling-stroke");
      edgeGroup.appendChild(path);
    });
  }
  function updateCounts() {
    const counts = {
      next: doc.nodes.filter(
        (node) =>
          node.type !== "task" ||
          ["unlocked", "doing"].includes(taskStatus(node)),
      ).length,
      blocked: doc.nodes.filter((node) => taskStatus(node) === "blocked")
        .length,
      all: doc.nodes.length,
      done: doc.nodes.filter((node) => taskStatus(node) === "done").length,
    };
    Object.entries(counts).forEach(
      ([key, value]) => ($(`#count-${key}`).textContent = value),
    );
    $$(".view-button").forEach((button) =>
      button.classList.toggle("active", button.dataset.view === activeView),
    );
  }
  function setSelection(ids, primaryId = null) {
    selectedIds = new Set(ids.filter((id) => getNode(id)));
    selectedId =
      primaryId && selectedIds.has(primaryId)
        ? primaryId
        : [...selectedIds].at(-1) || null;
  }
  function openInspectorForNode(id, event = null) {
    const inspector = $("#inspector");
    inspector.classList.add("open");
    if (panelPreferences.inspectorDocked) return;
    const pointer =
      Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)
        ? { x: event.clientX, y: event.clientY }
        : null;
    requestAnimationFrame(() => positionFloatingInspector(id, pointer));
  }
  function positionFloatingInspector(id, pointer = null) {
    const inspector = $("#inspector");
    if (panelPreferences.inspectorDocked) {
      inspector.style.removeProperty("width");
      inspector.style.removeProperty("height");
      inspector.style.removeProperty("max-height");
      return;
    }
    if (!inspector.classList.contains("open")) return;
    const margin = 12;
    const safeTop = Math.min(
      80,
      Math.max(margin, window.innerHeight - margin - 1),
    );
    const safeBottom = Math.max(safeTop + 1, window.innerHeight - 42);
    const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
    const maxWidth = Math.min(860, Math.max(1, window.innerWidth - margin * 2));
    const maxHeight = Math.min(900, Math.max(1, safeBottom - safeTop));
    const width = clamp(
      panelPreferences.inspectorFloatWidth,
      Math.min(280, maxWidth),
      maxWidth,
    );
    const height = clamp(
      panelPreferences.inspectorFloatHeight,
      Math.min(560, maxHeight),
      maxHeight,
    );
    if (
      panelPreferences.inspectorFloatUserPositioned &&
      Number.isFinite(panelPreferences.inspectorFloatLeft) &&
      Number.isFinite(panelPreferences.inspectorFloatTop)
    ) {
      applyFloatingInspectorGeometry({
        left: panelPreferences.inspectorFloatLeft,
        top: panelPreferences.inspectorFloatTop,
        width,
        height,
      });
      return;
    }
    const nodeElement = $(`.node[data-id="${CSS.escape(id)}"]`);
    const nodeRect = nodeElement?.getBoundingClientRect();
    const gap = 12;
    const target = nodeRect || {
      left: pointer?.x || margin,
      right: pointer?.x || margin,
      top: pointer?.y || margin,
      bottom: pointer?.y || margin,
      width: 0,
      height: 0,
    };
    const anchor = pointer || {
      x: target.left + target.width / 2,
      y: target.top + target.height / 2,
    };
    const candidates = [];
    const addCandidate = (x, y, candidateWidth, candidateHeight) => {
      if (
        candidateWidth < Math.min(180, window.innerWidth - margin * 2) ||
        candidateHeight < Math.min(120, window.innerHeight - margin * 2)
      )
        return;
      const candidate = {
        x: clamp(x, margin, window.innerWidth - candidateWidth - margin),
        y: clamp(y, safeTop, safeBottom - candidateHeight),
        width: candidateWidth,
        height: candidateHeight,
      };
      if (
        nodeRect &&
        candidate.x < nodeRect.right + gap &&
        candidate.x + candidate.width > nodeRect.left - gap &&
        candidate.y < nodeRect.bottom + gap &&
        candidate.y + candidate.height > nodeRect.top - gap
      )
        return;
      candidates.push(candidate);
    };
    const vertical = clamp(
      anchor.y - height * 0.22,
      safeTop,
      safeBottom - height,
    );
    if (!nodeRect) addCandidate(anchor.x + gap, anchor.y + gap, width, height);
    else {
      const rightX = target.right + gap;
      const rightWidth = Math.min(width, window.innerWidth - margin - rightX);
      addCandidate(rightX, vertical, rightWidth, height);
      const leftWidth = Math.min(width, target.left - gap - margin);
      addCandidate(target.left - gap - leftWidth, vertical, leftWidth, height);
      const belowY = target.bottom + gap;
      const belowHeight = Math.min(height, safeBottom - gap - belowY);
      const horizontal = clamp(
        target.left + (target.width - width) / 2,
        margin,
        window.innerWidth - width - margin,
      );
      addCandidate(horizontal, belowY, width, belowHeight);
      const aboveHeight = Math.min(height, target.top - gap - safeTop);
      addCandidate(
        horizontal,
        target.top - gap - aboveHeight,
        width,
        aboveHeight,
      );
      addCandidate(anchor.x + gap, anchor.y + gap, width, height);
    }
    if (!candidates.length)
      addCandidate(anchor.x - width / 2, anchor.y - height / 2, width, height);
    if (!candidates.length) return;
    const pool = candidates;
    pool.sort((a, b) => {
      const distance = ({
        x,
        y,
        width: candidateWidth,
        height: candidateHeight,
      }) =>
        Math.hypot(
          x + candidateWidth / 2 - anchor.x,
          y + candidateHeight / 2 - anchor.y,
        );
      return distance(a) - distance(b);
    });
    const placement = pool[0];
    applyFloatingInspectorGeometry(placement);
  }
  function applyFloatingInspectorGeometry(rect, persist = false) {
    const margin = 12;
    const safeTop = Math.min(
      80,
      Math.max(margin, window.innerHeight - margin - 1),
    );
    const bottomMargin = 42;
    const maxWidth = Math.min(860, Math.max(1, window.innerWidth - margin * 2));
    const maxHeight = Math.min(
      900,
      Math.max(1, window.innerHeight - safeTop - bottomMargin),
    );
    const minWidth = Math.min(280, maxWidth);
    const minHeight = Math.min(560, maxHeight);
    const width = Math.max(
      minWidth,
      Math.min(
        maxWidth,
        Number(rect.width) || panelPreferences.inspectorFloatWidth,
      ),
    );
    const height = Math.max(
      minHeight,
      Math.min(
        maxHeight,
        Number(rect.height) || panelPreferences.inspectorFloatHeight,
      ),
    );
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - width - margin, Number(rect.left) || margin),
    );
    const top = Math.max(
      safeTop,
      Math.min(
        Math.max(safeTop, window.innerHeight - height - bottomMargin),
        Number(rect.top) || safeTop,
      ),
    );
    panelPreferences.inspectorFloatLeft = Math.round(left);
    panelPreferences.inspectorFloatTop = Math.round(top);
    panelPreferences.inspectorFloatWidth = Math.round(width);
    panelPreferences.inspectorFloatHeight = Math.round(height);
    const inspector = $("#inspector");
    inspector.style.width = `${Math.round(width)}px`;
    inspector.style.height = `${Math.round(height)}px`;
    inspector.style.maxHeight = `${maxHeight}px`;
    inspector.style.setProperty(
      "--inspector-float-left",
      `${Math.round(left)}px`,
    );
    inspector.style.setProperty(
      "--inspector-float-top",
      `${Math.round(top)}px`,
    );
    if (persist) persistPanelPreferences();
  }
  function toggleNodeSelection(id, event = null) {
    const next = new Set(selectedIds);
    const adding = !next.has(id);
    if (!adding) next.delete(id);
    else next.add(id);
    setSelection([...next], next.has(id) ? id : [...next].at(-1));
    render();
    if (adding) openInspectorForNode(id, event);
    else if (selectedId) openInspectorForNode(selectedId, event);
    else if (!panelPreferences.inspectorDocked)
      $("#inspector").classList.remove("open");
  }
  function selectNode(id, openInspector = true, event = null) {
    setSelection(id ? [id] : []);
    render();
    if (openInspector && id) openInspectorForNode(id, event);
  }
  function renderNodeStyleChoices(node) {
    const colors = $("#node-color-options");
    colors.replaceChildren();
    NODE_COLOR_CHOICES.forEach((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "node-color-option";
      button.dataset.nodeColor = choice.value;
      button.setAttribute("aria-label", t(`node.color.${choice.key}`));
      button.setAttribute(
        "aria-pressed",
        String((node.accentColor || "") === choice.value),
      );
      button.title = t(`node.color.${choice.key}`);
      const swatch = document.createElement("span");
      swatch.className = "node-color-swatch";
      if (choice.value) swatch.style.backgroundColor = choice.value;
      button.appendChild(swatch);
      colors.appendChild(button);
    });
    const icons = $("#node-icon-options");
    icons.replaceChildren();
    NODE_ICON_CHOICES.forEach(({ icon, label }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "node-icon-option";
      button.dataset.nodeIcon = icon;
      const key = `node.icon.${icon}`;
      const iconLabel = t(key) === key ? label : t(key);
      button.setAttribute("aria-label", iconLabel);
      button.setAttribute(
        "aria-pressed",
        String((node.icon || iconForType(node.type)) === icon),
      );
      button.title = iconLabel;
      button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span>${escapeHtml(iconLabel)}</span>`;
      icons.appendChild(button);
    });
  }
  function renderTodoPreview(node, container) {
    container.replaceChildren();
    const items = Array.isArray(node.items) ? node.items : [];
    const list = document.createElement("ul");
    list.className = "todo-preview-list";
    const nodeHeight = Math.max(
      96,
      Number(node.height) || nodeDimensions("todo").height,
    );
    const visibleLimit = todoPreviewLimit(node);
    const parentLimit = Math.min(items.length, Math.max(1, visibleLimit - 1));
    container.dataset.todoPreviewLimit = String(visibleLimit);
    list.style.maxHeight = `${Math.max(72, nodeHeight - 55)}px`;
    items.slice(0, parentLimit).forEach((item) => {
      const children = Array.isArray(item.children) ? item.children : [];
      const doneChildren = children.filter((child) => child.completed).length;
      const parentDone = children.length
        ? doneChildren === children.length
        : item.completed;
      const row = document.createElement("li");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = `todo-preview-toggle${parentDone ? " completed" : ""}${doneChildren && doneChildren < children.length ? " partial" : ""}`;
      toggle.dataset.nodeControl = "";
      toggle.dataset.todoToggle = item.id;
      toggle.setAttribute(
        "aria-label",
        parentDone ? t("todo.markOpen") : t("todo.markDone"),
      );
      toggle.innerHTML = `<i class="fa-regular ${parentDone ? "fa-square-check" : "fa-square"}" aria-hidden="true"></i>`;
      const text = document.createElement("span");
      text.className = item.completed ? "completed" : "";
      text.textContent = item.text || t("todo.emptyItem");
      row.append(toggle, text);
      if (children.length) {
        const collapse = document.createElement("button");
        collapse.type = "button";
        collapse.className = "todo-preview-collapse";
        collapse.dataset.nodeControl = "";
        collapse.dataset.todoCollapse = item.id;
        collapse.setAttribute(
          "aria-label",
          item.collapsed
            ? t("todo.expandChildren")
            : t("todo.collapseChildren"),
        );
        collapse.title = item.collapsed
          ? t("todo.expandChildren")
          : t("todo.collapseChildren");
        collapse.innerHTML = `<i class="fa-solid ${item.collapsed ? "fa-chevron-down" : "fa-chevron-up"}" aria-hidden="true"></i>`;
        row.appendChild(collapse);
      }
      list.appendChild(row);
    });
    let childBudget = Math.max(0, visibleLimit - parentLimit);
    items.slice(0, parentLimit).forEach((item) => {
      const children = Array.isArray(item.children) ? item.children : [];
      if (children.length && !item.collapsed && childBudget > 0)
        children.slice(0, childBudget).forEach((child) => {
          const childRow = document.createElement("li");
          childRow.className = "todo-child-preview";
          const childToggle = document.createElement("button");
          childToggle.type = "button";
          childToggle.className = `todo-preview-toggle${child.completed ? " completed" : ""}`;
          childToggle.dataset.nodeControl = "";
          childToggle.dataset.todoChildToggle = child.id;
          childToggle.setAttribute(
            "aria-label",
            child.completed ? t("todo.markOpen") : t("todo.markDone"),
          );
          childToggle.innerHTML = `<i class="fa-regular ${child.completed ? "fa-square-check" : "fa-square"}" aria-hidden="true"></i>`;
          const childText = document.createElement("span");
          childText.className = child.completed ? "completed" : "";
          childText.textContent = child.text || t("todo.emptyItem");
          childRow.append(childToggle, childText);
          list.appendChild(childRow);
          childBudget -= 1;
        });
    });
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "todo-preview-empty";
      empty.textContent = t("todo.emptyList");
      list.appendChild(empty);
    } else if (items.length > parentLimit) {
      const more = document.createElement("li");
      more.className = "todo-preview-more";
      more.textContent = t("todo.moreItems").replace(
        "{count}",
        String(items.length - parentLimit),
      );
      list.appendChild(more);
    }
    container.appendChild(list);
  }
  function createSvgElement(name, attributes = {}, text = null) {
    const element = document.createElementNS(
      "http://www.w3.org/2000/svg",
      name,
    );
    Object.entries(attributes).forEach(([key, value]) =>
      element.setAttribute(key, String(value)),
    );
    if (text !== null) element.textContent = text;
    return element;
  }
  function renderChartSvg(node) {
    const svg = createSvgElement("svg", {
      class: "chart-preview-svg",
      viewBox: "0 0 300 150",
      preserveAspectRatio: "xMidYMid meet",
      role: "img",
      "aria-label": t("chart.imageLabel"),
    });
    svg.appendChild(
      createSvgElement("title", {}, node.title || t("chart.imageLabel")),
    );
    const chart = node.chart || {};
    const kind = ["pie", "bar", "line"].includes(chart.type)
      ? chart.type
      : "bar";
    const points = Array.isArray(chart.data)
      ? chart.data
          .filter((point) => point && Number.isFinite(Number(point.value)))
          .slice(0, 12)
      : [];
    const colors = [
      "#8b7bff",
      "#45d7cf",
      "#53c78c",
      "#e6ad4d",
      "#54a7ff",
      "#f1799b",
      "#94a3b8",
      "#cb8cff",
      "#6ed3a4",
      "#f0a55b",
      "#62b0ea",
      "#e377a8",
    ];
    const ink = "#aab4c9";
    const message = (key) => {
      svg.appendChild(
        createSvgElement(
          "text",
          {
            x: 150,
            y: 78,
            "text-anchor": "middle",
            fill: ink,
            "font-size": 10,
          },
          t(key),
        ),
      );
      return svg;
    };
    if (!points.length) return message("chart.empty");
    if (kind === "pie" && points.some((point) => Number(point.value) < 0))
      return message("chart.pieNonnegative");
    if (kind === "pie" && !points.some((point) => Number(point.value) > 0))
      return message("chart.piePositive");
    if (kind === "pie") {
      const total = points.reduce((sum, point) => sum + Number(point.value), 0);
      const cx = 150,
        cy = 62,
        radius = 42;
      let angle = -Math.PI / 2;
      points.forEach((point, index) => {
        const portion = Number(point.value) / total;
        if (portion <= 0) return;
        const next = angle + portion * Math.PI * 2;
        const x1 = cx + radius * Math.cos(angle),
          y1 = cy + radius * Math.sin(angle);
        const x2 = cx + radius * Math.cos(next),
          y2 = cy + radius * Math.sin(next);
        const large = next - angle > Math.PI ? 1 : 0;
        svg.appendChild(
          createSvgElement("path", {
            d: `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`,
            fill: colors[index % colors.length],
            stroke: "#151b29",
            "stroke-width": 1,
          }),
        );
        angle = next;
      });
      svg.appendChild(
        createSvgElement("circle", { cx, cy, r: 21, fill: "#151b29" }),
      );
      svg.appendChild(
        createSvgElement(
          "text",
          {
            x: cx,
            y: cy + 4,
            "text-anchor": "middle",
            fill: "#edf2ff",
            "font-size": 12,
            "font-weight": 700,
          },
          String(total),
        ),
      );
      points.slice(0, 6).forEach((point, index) => {
        const col = index % 3,
          row = Math.floor(index / 3),
          x = 28 + col * 92,
          y = 124 + row * 14;
        svg.appendChild(
          createSvgElement("rect", {
            x,
            y: y - 7,
            width: 7,
            height: 7,
            rx: 2,
            fill: colors[index % colors.length],
          }),
        );
        svg.appendChild(
          createSvgElement(
            "text",
            { x: x + 11, y, fill: ink, "font-size": 8 },
            String(point.label || "").slice(0, 13),
          ),
        );
      });
      return svg;
    }
    if (kind === "bar") {
      const values = points.map((point) => Number(point.value));
      const minValue = Math.min(0, ...values),
        maxValue = Math.max(0, ...values),
        span = maxValue - minValue || 1;
      const top = 12,
        rowHeight = Math.min(18, 126 / points.length),
        labelWidth = 82,
        plotWidth = 205;
      const zeroX = labelWidth + ((0 - minValue) / span) * plotWidth;
      svg.appendChild(
        createSvgElement("line", {
          x1: zeroX,
          y1: 6,
          x2: zeroX,
          y2: 140,
          stroke: "#41495b",
          "stroke-width": 1,
        }),
      );
      points.forEach((point, index) => {
        const y = top + index * rowHeight;
        const value = Number(point.value),
          valueX = labelWidth + ((value - minValue) / span) * plotWidth;
        const label = String(point.label || "");
        svg.appendChild(
          createSvgElement(
            "text",
            { x: 2, y: y + 8, fill: ink, "font-size": 9 },
            label.slice(0, 13),
          ),
        );
        svg.appendChild(
          createSvgElement("rect", {
            x: Math.min(zeroX, valueX),
            y,
            width: Math.max(1, Math.abs(valueX - zeroX)),
            height: 10,
            rx: 3,
            fill: colors[index % colors.length],
          }),
        );
        svg.appendChild(createSvgElement("title", {}, `${label}: ${value}`));
      });
      return svg;
    }
    const values = points.map((point) => Number(point.value));
    let minValue = Math.min(...values),
      maxValue = Math.max(...values);
    if (minValue === maxValue) {
      minValue -= 1;
      maxValue += 1;
    }
    const left = 22,
      right = 292,
      top = 14,
      bottom = 118;
    for (let index = 0; index < 4; index++) {
      const y = top + ((bottom - top) * index) / 3;
      svg.appendChild(
        createSvgElement("line", {
          x1: left,
          y1: y,
          x2: right,
          y2: y,
          stroke: "#303849",
          "stroke-width": 1,
        }),
      );
    }
    const coords = points.map((point, index) => ({
      x:
        points.length < 2
          ? (left + right) / 2
          : left + ((right - left) * index) / (points.length - 1),
      y:
        bottom -
        ((Number(point.value) - minValue) / (maxValue - minValue)) *
          (bottom - top),
    }));
    svg.appendChild(
      createSvgElement("polyline", {
        points: coords.map((point) => `${point.x},${point.y}`).join(" "),
        fill: "none",
        stroke: "#45d7cf",
        "stroke-width": 2.5,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      }),
    );
    coords.forEach((point, index) => {
      svg.appendChild(
        createSvgElement("circle", {
          cx: point.x,
          cy: point.y,
          r: 3.5,
          fill: colors[index % colors.length],
          stroke: "#151b29",
          "stroke-width": 1.5,
        }),
      );
      svg.appendChild(
        createSvgElement(
          "text",
          {
            x: point.x,
            y: 137,
            "text-anchor": "middle",
            fill: ink,
            "font-size": 8,
          },
          String(points[index].label || "").slice(0, 8),
        ),
      );
    });
    return svg;
  }
  function renderTaskPreview(node, container) {
    container.classList.remove("markdown-body");
    const subtasks = Array.isArray(node.subtasks) ? node.subtasks : [];
    if (!subtasks.length) {
      renderMarkdown(
        container,
        node.description || node.content || t("node.emptyContent"),
      );
      return;
    }
    container.replaceChildren();
    const description = document.createElement("div");
    description.className = "task-description";
    renderMarkdown(description, node.description || node.content || "");
    const done = subtasks.filter((item) => item.completed).length;
    const progress = document.createElement("div");
    progress.className = "task-subtask-progress";
    progress.textContent = t("subtask.progress")
      .replace("{done}", String(done))
      .replace("{total}", String(subtasks.length));
    const list = document.createElement("ul");
    list.className = "task-subtask-preview";
    const height = Math.max(
      96,
      Number(node.height) || nodeDimensions("task").height,
    );
    const limit = Math.max(1, Math.min(4, Math.floor((height - 132) / 20) + 1));
    subtasks.slice(0, limit).forEach((item, index) => {
      const row = document.createElement("li");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "task-subtask-toggle";
      toggle.dataset.nodeControl = "";
      toggle.dataset.subtaskToggle = item.id;
      toggle.setAttribute(
        "aria-label",
        item.completed ? t("subtask.markOpen") : t("subtask.markDone"),
      );
      toggle.innerHTML = `<i class="fa-regular ${item.completed ? "fa-square-check" : "fa-square"}" aria-hidden="true"></i>`;
      const text = document.createElement("span");
      text.textContent =
        item.text || t("subtask.label").replace("{number}", String(index + 1));
      if (item.completed) text.className = "completed";
      row.append(toggle, text);
      list.appendChild(row);
    });
    container.append(description, progress, list);
  }
  function todoPreviewLimit(node) {
    const height = Math.max(
      96,
      Number(node.height) || nodeDimensions("todo").height,
    );
    return Math.max(5, Math.floor((height - 55) / 22));
  }
  function mediaEmbedUrl(raw) {
    try {
      const url = new URL(raw);
      const host = url.hostname.toLowerCase();
      if (
        [
          "youtube.com",
          "www.youtube.com",
          "m.youtube.com",
          "music.youtube.com",
        ].includes(host)
      ) {
        const id =
          url.searchParams.get("v") ||
          url.pathname.match(/^\/(?:embed|shorts)\/([^/?]+)/)?.[1];
        return id && /^[A-Za-z0-9_-]{6,20}$/.test(id)
          ? `https://www.youtube-nocookie.com/embed/${id}`
          : null;
      }
      if (host === "youtu.be") {
        const id = url.pathname.split("/").filter(Boolean)[0];
        return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
      }
      if (["drive.google.com", "docs.google.com"].includes(host)) {
        const id = url.pathname.match(/\/d\/([A-Za-z0-9_-]+)/)?.[1];
        return id ? `https://drive.google.com/file/d/${id}/preview` : null;
      }
      if (host === "github.com") {
        const match = url.pathname.match(
          /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/,
        );
        if (match)
          return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}/${match[4].split("/").map(encodeURIComponent).join("/")}`;
      }
    } catch {
      return null;
    }
    return null;
  }
  function renderMediaPreview(node, content) {
    const embeddedPng = typeof node.mediaData === "string" && node.mediaData.length <= Math.ceil(PNG_MAX_IMAGE_IMPORT_BYTES * 4 / 3) + 64 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(node.mediaData)
      ? node.mediaData
      : null;
    const url = embeddedPng || safeReferenceUrl(node.mediaUrl);
    const kind = ["image", "video", "audio", "link", "embed"].includes(
      node.mediaKind,
    )
      ? node.mediaKind
      : "image";
    const previewKey = `${kind}\u0000${url || ""}`;
    const existing = content.querySelector(":scope > .media-preview");
    const cached = mediaPreviewCache.get(node.id);
    const stablePreview =
      existing?.dataset.previewKey === previewKey
        ? existing
        : cached?.key === previewKey
          ? cached.element
          : null;
    if (stablePreview) {
      const link = stablePreview.querySelector(":scope > a:last-child");
      if (link)
        link.textContent =
          kind === "link" ? node.title || url : t("media.openSource");
      const media = stablePreview.querySelector("img, video, audio, iframe");
      if (media && node.title && kind === "image") media.alt = node.title;
      if (media && node.title && kind !== "image") media.title = node.title;
      if (stablePreview !== existing) content.replaceChildren(stablePreview);
      return;
    }
    mediaPreviewCache.delete(node.id);
    content.replaceChildren();
    if (!url) {
      const empty = document.createElement("span");
      empty.className = "media-empty";
      empty.textContent = t("media.empty");
      content.appendChild(empty);
      return;
    }
    const preview = document.createElement("div");
    preview.className = "media-preview";
    preview.dataset.previewKey = previewKey;
    mediaPreviewCache.set(node.id, { key: previewKey, element: preview });
    if (kind === "image") {
      const image = document.createElement("img");
      image.src = url;
      image.alt = node.title || t("node.type.media");
      image.loading = "lazy";
      image.addEventListener("error", () => {
        const note = document.createElement("span");
        note.className = "media-empty";
        note.textContent = t("media.unavailable");
        image.replaceWith(note);
      });
      preview.appendChild(image);
    } else if (kind === "embed") {
      const target = mediaEmbedUrl(url);
      if (
        target &&
        !new URL(target).hostname.endsWith("raw.githubusercontent.com")
      ) {
        const frame = document.createElement("iframe");
        frame.src = target;
        frame.title = node.title || t("node.type.media");
        frame.loading = "lazy";
        frame.allow =
          "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
        frame.allowFullscreen = true;
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.sandbox =
          "allow-scripts allow-same-origin allow-presentation allow-popups";
        preview.appendChild(frame);
      } else {
        const source = target || url;
        const pathname = new URL(source).pathname;
        const video = /\.(mp4|webm|ogv|mov)$/i.test(pathname),
          audio = /\.(mp3|wav|ogg|m4a|flac)$/i.test(pathname),
          image = /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(pathname);
        if (video || audio) {
          const media = document.createElement(video ? "video" : "audio");
          media.src = source;
          media.controls = true;
          media.preload = "metadata";
          preview.appendChild(media);
        } else if (image) {
          const img = document.createElement("img");
          img.src = source;
          img.alt = node.title || t("node.type.media");
          img.loading = "lazy";
          preview.appendChild(img);
        } else if (target) {
          const a = document.createElement("a");
          a.href = target;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = t("media.openSource");
          preview.appendChild(a);
        } else {
          const note = document.createElement("span");
          note.className = "media-empty";
          note.textContent = t("media.embedUnsupported");
          preview.appendChild(note);
        }
      }
    } else if (kind === "video" || kind === "audio") {
      const media = document.createElement(kind);
      media.src = url;
      media.controls = true;
      media.preload = "metadata";
      media.setAttribute("aria-label", node.title || t("node.type.media"));
      preview.appendChild(media);
    }
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.dataset.nodeControl = "";
    link.textContent =
      kind === "link" ? node.title || url : t("media.openSource");
    preview.appendChild(link);
    content.appendChild(preview);
  }
  function renderNodeContent(node, content) {
    if (node.type === "media") {
      renderMediaPreview(node, content);
    } else if (node.type === "chart") {
      content.replaceChildren(renderChartSvg(node));
    } else if (node.type === "task") {
      renderTaskPreview(node, content);
    } else if (node.type === "reference") {
      const url = safeReferenceUrl(node.url);
      content.replaceChildren();
      content.classList.remove("markdown-body");
      if (url) {
        const link = document.createElement("a");
        link.className = "node-reference";
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.dataset.nodeControl = "";
        link.textContent = node.url;
        content.appendChild(link);
      }
      const descriptionText = node.description || node.content || "";
      if (descriptionText) {
        content.classList.add("markdown-body");
        const description = document.createElement("div");
        renderMarkdown(description, descriptionText);
        content.appendChild(description);
      } else if (!url) content.textContent = t("node.reference.empty");
    } else if (node.type === "script") {
      const language =
        SCRIPT_LANGUAGES.find(([id]) => id === node.language)?.[1] ||
        "JavaScript";
      content.innerHTML = `<span class="script-language"></span><pre class="script-preview-code"><code></code></pre>`;
      $(".script-language", content).textContent = language;
      $("code", content).innerHTML = highlightScript(
        node.content || "",
        node.language || "javascript",
      );
    } else if (node.type === "shortcut") {
      content.replaceChildren();
      const targets = (node.shortcutTargets || []).map(getNode).filter(Boolean);
      if (!targets.length) {
        content.textContent = t("shortcut.empty");
        return;
      }
      const list = document.createElement("div");
      list.className = "shortcut-target-list";
      targets.forEach((target) => {
        const link = document.createElement("a");
        link.className = "shortcut-node-link";
        link.href = `#${encodeURIComponent(nodeReferenceId(target))}`;
        link.dataset.shortcutTarget = target.id;
        link.innerHTML =
          '<i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i><span></span>';
        $("span", link).textContent = target.title || t("node.untitled");
        list.appendChild(link);
      });
      content.appendChild(list);
    } else if (node.type === "todo") {
      renderTodoPreview(node, content);
    } else if (node.type === "contacts") {
      content.replaceChildren();
      const services = {
        Discord: "fa-discord",
        Trello: "fa-trello",
        YouTube: "fa-youtube",
        Roblox: "fa-gamepad",
        Gmail: "fa-envelope",
        GitHub: "fa-github",
        Twitch: "fa-twitch",
        Instagram: "fa-instagram",
        Reddit: "fa-reddit-alien",
      };
      const list = document.createElement("div");
      list.className = "contact-card-list";
      (node.contactEntries || []).forEach((entry) => {
        const href = safeReferenceUrl(entry.url);
        if (!href) return;
        const a = document.createElement("a");
        a.className = "contact-card";
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.dataset.nodeControl = "";
        const icon = document.createElement("i");
        icon.className = `fa-brands ${services[entry.service] || "fa-solid fa-link"}`;
        icon.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.textContent = entry.label || entry.service;
        a.append(icon, label);
        list.appendChild(a);
      });
      if (!list.children.length) {
        const empty = document.createElement("span");
        empty.className = "media-empty";
        empty.textContent = t("contacts.empty");
        content.appendChild(empty);
      } else content.appendChild(list);
    } else if (node.type === "datetime") {
      const storedDate =
        node.datetimeMode === "custom" && node.datetimeValue
          ? new Date(node.datetimeValue)
          : null;
      const date =
        storedDate && Number.isFinite(storedDate.getTime())
          ? storedDate
          : new Date();
      const dateFormat = node.dateFormat || "locale";
      const timeFormat = node.timeFormat === "12" ? "12" : "24";
      const locales = {
        mdy: "en-US",
        dmy: "en-GB",
        ymd: "sv-SE",
        locale: navigator.language || "en",
        iso: "en-CA",
      };
      const showDate = node.showDate !== false;
      const showTime = node.showTime !== false;
      const dateText = !showDate
        ? ""
        : dateFormat === "iso"
          ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
          : new Intl.DateTimeFormat(locales[dateFormat] || "en", {
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(date);
      const timeText = !showTime
        ? ""
        : new Intl.DateTimeFormat(undefined, {
            hour: "2-digit",
            minute: "2-digit",
            ...(timeFormat === "24" ? { hourCycle: "h23" } : { hour12: true }),
          }).format(date);
      content.innerHTML =
        '<div class="datetime-preview"><i class="fa-regular fa-calendar" aria-hidden="true"></i><strong></strong><span></span></div>';
      const preview = $(".datetime-preview", content);
      const icon = $("i", preview);
      const dateElement = $("strong", preview);
      const timeElement = $("span", preview);
      icon.className = `fa-regular fa-${showDate ? "calendar" : "clock"}`;
      dateElement.textContent = dateText;
      dateElement.hidden = !showDate;
      timeElement.textContent = timeText;
      timeElement.hidden = !showTime;
      preview.classList.toggle("datetime-time-only", !showDate && showTime);
    } else {
      renderMarkdown(
        content,
        node.type === "group"
          ? node.description || t("node.group.dropHint")
          : node.description || node.content || t("node.emptyContent"),
      );
      if (node.type === "group")
        content.dataset.groupStats = String(
          doc.nodes.filter((item) => item.parentGroupId === node.id).length,
        );
    }
  }
  function toLocalDateTimeValue(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  function renderShortcutTargetsEditor(node) {
    const list = $("#shortcut-target-list");
    if (!list) return;
    list.replaceChildren();
    (node.shortcutTargets || [])
      .map(getNode)
      .filter(Boolean)
      .forEach((target) => {
        const row = document.createElement("div");
        row.className = "shortcut-target-row";
        const label = document.createElement("span");
        label.textContent = target.title || t("node.untitled");
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className =
          "todo-item-action icon-button shortcut-target-remove";
        remove.dataset.removeShortcutTarget = target.id;
        remove.setAttribute("aria-label", t("shortcut.removeTarget"));
        remove.title = t("shortcut.removeTarget");
        remove.innerHTML =
          '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        row.append(label, remove);
        list.appendChild(row);
      });
  }
  function populateShortcutTargetOptions(node) {
    const select = $("#shortcut-targets");
    if (!select) return;
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = t("shortcut.selectTarget");
    placeholder.selected = true;
    select.appendChild(placeholder);
    const used = new Set(node.shortcutTargets || []);
    let available = 0;
    doc.nodes
      .filter(
        (candidate) => candidate.id !== node.id && !used.has(candidate.id),
      )
      .forEach((candidate) => {
        const option = document.createElement("option");
        option.value = candidate.id;
        option.textContent = candidate.title || t("node.untitled");
        select.appendChild(option);
        available += 1;
      });
    select.disabled = available === 0;
    $("#shortcut-target-add").disabled = true;
  }
  function nodeReferenceId(node) {
    if (!node) return "";
    if (node.shortcutId) return String(node.shortcutId);
    const slug = String(node.title || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!slug) return String(node.id || "");
    const collision = doc.nodes.some(
      (candidate) =>
        candidate.id !== node.id &&
        (candidate.shortcutId
          ? candidate.shortcutId === slug
          : String(candidate.title || "")
              .normalize("NFKD")
              .replace(/[\u0300-\u036f]/g, "")
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "") === slug),
    );
    return collision ? String(node.id) : slug;
  }
  function updateNodeCanvasPreview(node) {
    const element = $(`.node[data-id="${CSS.escape(node.id)}"]`);
    if (!element) return;
    $(".node-title", element).textContent = node.title || t("node.untitled");
    renderNodeContent(node, $(".node-content", element));
  }
  function renderTodoEditor(node) {
    const editor = $("#todo-items-editor");
    if (!editor) return;
    editor.replaceChildren();
    const items = Array.isArray(node.items) ? node.items : [];
    items.forEach((item, index) => {
      const row = document.createElement("div");
      const doneChildren = (item.children || []).filter(
        (child) => child.completed,
      ).length;
      row.className = `todo-editor-row${item.completed ? " completed" : ""}${doneChildren > 0 && doneChildren < (item.children || []).length ? " is-partial" : ""}${item.collapsed ? " todo-item-children-collapsed" : ""}`;
      const done = document.createElement("input");
      done.type = "checkbox";
      done.checked = Boolean(item.completed);
      done.indeterminate =
        doneChildren > 0 && doneChildren < (item.children || []).length;
      done.classList.toggle("todo-item-state-partial", done.indeterminate);
      done.dataset.todoComplete = item.id;
      done.setAttribute(
        "aria-label",
        item.completed ? t("todo.markOpen") : t("todo.markDone"),
      );
      const text = document.createElement("input");
      text.type = "text";
      text.maxLength = 240;
      text.value = item.text || "";
      text.placeholder = t("todo.itemPlaceholder");
      text.dataset.todoText = item.id;
      text.setAttribute(
        "aria-label",
        t("todo.itemLabel").replace("{number}", String(index + 1)),
      );
      const actions = document.createElement("div");
      actions.className = "todo-item-actions";
      [
        ["up", "fa-arrow-up", t("todo.moveUp"), index === 0],
        [
          "down",
          "fa-arrow-down",
          t("todo.moveDown"),
          index === items.length - 1,
        ],
        ["indent", "fa-arrow-right", t("todo.indent"), index === 0],
        ["child", "fa-plus", t("todo.addChild"), false],
        [
          "collapse",
          item.collapsed ? "fa-chevron-down" : "fa-chevron-up",
          t("todo.collapseChildren"),
          !(item.children || []).length,
        ],
        ["delete", "fa-trash", t("todo.deleteItem"), false],
      ].forEach(([action, icon, label, disabled]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `icon-button todo-item-action todo-${action}`;
        button.dataset.todoAction = action;
        button.dataset.itemId = item.id;
        button.disabled = disabled;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
        actions.appendChild(button);
      });
      row.append(done, text, actions);
      editor.appendChild(row);
      (item.collapsed ? [] : item.children || []).forEach(
        (child, childIndex) => {
          const childRow = document.createElement("div");
          childRow.className = `todo-editor-row todo-child-editor-row${child.completed ? " completed" : ""}`;
          const childDone = document.createElement("input");
          childDone.type = "checkbox";
          childDone.checked = Boolean(child.completed);
          childDone.dataset.todoChildComplete = child.id;
          childDone.setAttribute(
            "aria-label",
            child.completed ? t("todo.markOpen") : t("todo.markDone"),
          );
          const childText = document.createElement("input");
          childText.type = "text";
          childText.maxLength = 240;
          childText.value = child.text || "";
          childText.placeholder = t("todo.itemPlaceholder");
          childText.dataset.todoChildText = child.id;
          childText.setAttribute(
            "aria-label",
            t("todo.childLabel").replace("{number}", String(childIndex + 1)),
          );
          const childActions = document.createElement("div");
          childActions.className = "todo-item-actions";
          [
            ["up", "fa-arrow-up", t("todo.moveUp"), childIndex === 0],
            [
              "down",
              "fa-arrow-down",
              t("todo.moveDown"),
              childIndex === item.children.length - 1,
            ],
            ["outdent", "fa-arrow-left", t("todo.outdent"), false],
            ["delete", "fa-trash", t("todo.deleteItem"), false],
          ].forEach(([action, icon, label, disabled]) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "icon-button todo-item-action";
            button.dataset.todoChildAction = action;
            button.dataset.parentId = item.id;
            button.dataset.itemId = child.id;
            button.disabled = disabled;
            button.title = label;
            button.setAttribute("aria-label", label);
            button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
            childActions.appendChild(button);
          });
          childRow.append(childDone, childText, childActions);
          editor.appendChild(childRow);
        },
      );
    });
    $("#todo-add-item span").textContent = t("todo.addItem");
  }
  function renderTaskSubtasksEditor(node) {
    const editor = $("#task-subtasks-editor");
    if (!editor) return;
    editor.replaceChildren();
    const subtasks = Array.isArray(node.subtasks) ? node.subtasks : [];
    subtasks.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = `todo-editor-row${item.completed ? " completed" : ""}`;
      const done = document.createElement("input");
      done.type = "checkbox";
      done.checked = Boolean(item.completed);
      done.dataset.subtaskComplete = item.id;
      done.setAttribute(
        "aria-label",
        item.completed ? t("subtask.markOpen") : t("subtask.markDone"),
      );
      const text = document.createElement("input");
      text.type = "text";
      text.maxLength = 240;
      text.value = item.text || "";
      text.placeholder = t("subtask.placeholder");
      text.dataset.subtaskText = item.id;
      text.setAttribute(
        "aria-label",
        t("subtask.label").replace("{number}", String(index + 1)),
      );
      const actions = document.createElement("div");
      actions.className = "todo-item-actions";
      [
        ["up", "fa-arrow-up", t("todo.moveUp"), index === 0],
        [
          "down",
          "fa-arrow-down",
          t("todo.moveDown"),
          index === subtasks.length - 1,
        ],
        ["delete", "fa-trash", t("todo.deleteItem"), false],
      ].forEach(([action, icon, label, disabled]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `icon-button todo-item-action todo-${action}`;
        button.dataset.subtaskAction = action;
        button.dataset.itemId = item.id;
        button.disabled = disabled;
        button.title = label;
        button.setAttribute("aria-label", label);
        button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
        actions.appendChild(button);
      });
      row.append(done, text, actions);
      editor.appendChild(row);
    });
  }
  function toggleTodoItem(nodeId, itemId) {
    if (storageReadOnly) return;
    const node = getNode(nodeId);
    const parent = node?.items?.find((entry) => entry.id === itemId);
    const child = node?.items
      ?.flatMap((entry) => entry.children || [])
      .find((entry) => entry.id === itemId);
    const item = parent || child;
    if (!node || node.type !== "todo" || !item) return;
    pushUndo();
    if (parent && parent.children?.length) {
      const next = !(
        parent.children.every((entry) => entry.completed) && parent.completed
      );
      parent.completed = next;
      parent.children.forEach((entry) => {
        entry.completed = next;
      });
    } else {
      item.completed = !item.completed;
      if (child) {
        const owner = node.items.find((entry) =>
          entry.children?.includes(child),
        );
        if (owner)
          owner.completed = owner.children.every((entry) => entry.completed);
      }
    }
    node.updatedAt = now();
    saveSoon();
    updateNodeCanvasPreview(node);
    if (selectedId === node.id) renderTodoEditor(node);
  }
  function toggleTaskSubtask(nodeId, subtaskId) {
    if (storageReadOnly) return;
    const node = getNode(nodeId);
    const item = node?.subtasks?.find((entry) => entry.id === subtaskId);
    if (!node || node.type !== "task" || !item) return;
    pushUndo();
    item.completed = !item.completed;
    node.updatedAt = now();
    saveSoon();
    updateNodeCanvasPreview(node);
    if (selectedId === node.id) renderTaskSubtasksEditor(node);
  }
  function handleTaskSubtaskAction(event) {
    const button = event.target.closest("[data-subtask-action]");
    if (!button) return;
    const node = getNode(selectedId);
    if (node?.type !== "task") return;
    const index = node.subtasks.findIndex(
      (item) => item.id === button.dataset.itemId,
    );
    if (index < 0) return;
    const action = button.dataset.subtaskAction;
    const target = action === "up" ? index - 1 : index + 1;
    if (action !== "delete" && (target < 0 || target >= node.subtasks.length))
      return;
    pushUndo();
    if (action === "delete") node.subtasks.splice(index, 1);
    else
      [node.subtasks[index], node.subtasks[target]] = [
        node.subtasks[target],
        node.subtasks[index],
      ];
    node.updatedAt = now();
    saveSoon();
    renderTaskSubtasksEditor(node);
    updateNodeCanvasPreview(node);
  }
  function handleTodoEditorAction(event) {
    if (storageReadOnly) return;
    const button = event.target.closest("[data-todo-action]");
    if (!button) return;
    const node = getNode(selectedId);
    if (node?.type !== "todo") return;
    const index = node.items.findIndex(
      (item) => item.id === button.dataset.itemId,
    );
    if (index < 0) return;
    const action = button.dataset.todoAction;
    const target = action === "up" ? index - 1 : index + 1;
    if (action !== "indent" || index > 0) pushUndo();
    if (action === "indent" && index > 0) {
      const parent = node.items[index - 1];
      parent.children ||= [];
      parent.children.push(node.items.splice(index, 1)[0]);
    } else if (action === "child") {
      node.items[index].children ||= [];
      node.items[index].children.push({
        id: uid("item"),
        text: "",
        completed: false,
      });
    } else if (action === "collapse")
      node.items[index].collapsed = !node.items[index].collapsed;
    else if (action === "delete") node.items.splice(index, 1);
    else {
      if (target < 0 || target >= node.items.length) return;
      [node.items[index], node.items[target]] = [
        node.items[target],
        node.items[index],
      ];
    }
    node.updatedAt = now();
    saveSoon();
    renderTodoEditor(node);
    updateNodeCanvasPreview(node);
  }
  function handleTodoChildAction(event) {
    if (storageReadOnly) return;
    const button = event.target.closest("[data-todo-child-action]");
    if (!button) return;
    const node = getNode(selectedId),
      parent = node?.items?.find((item) => item.id === button.dataset.parentId);
    if (node?.type !== "todo" || !parent) return;
    const index = parent.children.findIndex(
      (child) => child.id === button.dataset.itemId,
    );
    if (index < 0) return;
    const action = button.dataset.todoChildAction;
    pushUndo();
    if (action === "delete") parent.children.splice(index, 1);
    else if (action === "outdent") {
      const [child] = parent.children.splice(index, 1);
      node.items.splice(node.items.indexOf(parent) + 1, 0, child);
    } else {
      const target = action === "up" ? index - 1 : index + 1;
      if (target < 0 || target >= parent.children.length) return;
      [parent.children[index], parent.children[target]] = [
        parent.children[target],
        parent.children[index],
      ];
    }
    parent.completed =
      parent.children.length > 0 &&
      parent.children.every((child) => child.completed);
    node.updatedAt = now();
    saveSoon();
    renderTodoEditor(node);
    updateNodeCanvasPreview(node);
  }
  function formatChartData(chart) {
    return (Array.isArray(chart?.data) ? chart.data : [])
      .map(
        (point) =>
          `${String(point.label || "").replace(/\s*\n\s*/g, " ")}, ${point.value}`,
      )
      .join("\n");
  }
  function parseChartData(value) {
    const lines = String(value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length > 12) return null;
    const data = [];
    for (const line of lines) {
      const comma = line.lastIndexOf(",");
      if (comma < 1) return null;
      const label = line.slice(0, comma).trim();
      const number = Number(line.slice(comma + 1).trim());
      if (!label || !Number.isFinite(number)) return null;
      data.push({ label: label.slice(0, 48), value: number });
    }
    return data;
  }
  const CONTACT_SERVICES = [
    "Discord",
    "Trello",
    "YouTube",
    "Roblox",
    "Gmail",
    "GitHub",
    "Twitch",
    "Instagram",
    "Reddit",
  ];
  function renderContactEditor(node) {
    const box = $("#contacts-editor");
    if (!box) return;
    box.replaceChildren();
    (node.contactEntries || []).forEach((entry, index) => {
      const row = document.createElement("div");
      row.className = "contact-editor-row";
      const service = document.createElement("select");
      service.dataset.contactService = String(index);
      CONTACT_SERVICES.forEach((name) => {
        const o = document.createElement("option");
        o.value = name;
        o.textContent = name;
        o.selected = name === entry.service;
        service.append(o);
      });
      const label = document.createElement("input");
      label.type = "text";
      label.placeholder = t("contacts.label");
      label.value = entry.label || "";
      label.dataset.contactLabel = String(index);
      const url = document.createElement("input");
      url.type = "url";
      url.placeholder = "https://";
      url.value = entry.url || "";
      url.dataset.contactUrl = String(index);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button";
      remove.dataset.contactRemove = String(index);
      remove.setAttribute("aria-label", t("contacts.remove"));
      remove.textContent = "×";
      row.append(service, label, url, remove);
      box.append(row);
    });
  }
  function readContactEditor() {
    return $$(".contact-editor-row", $("#contacts-editor")).map((row) => ({
      service: $("[data-contact-service]", row).value,
      label: $("[data-contact-label]", row).value.trim(),
      url: $("[data-contact-url]", row).value.trim(),
    }));
  }
  function commitContactEditor() {
    const n = getNode(selectedId);
    if (!n || n.type !== "contacts") return;
    const entries = readContactEditor();
    for (const entry of entries) {
      if (!entry.url) continue;
      const safe = safeReferenceUrl(entry.url);
      if (!safe) {
        showToast(t("media.invalidUrl"));
        return;
      }
      entry.url = safe;
    }
    pushUndo();
    n.contactEntries = entries;
    n.updatedAt = now();
    saveSoon();
    updateNodeCanvasPreview(n);
  }
  $("#contact-add").addEventListener("click", () => {
    const n = getNode(selectedId);
    if (n?.type !== "contacts") return;
    pushUndo();
    n.contactEntries ||= [];
    n.contactEntries.push({ service: "GitHub", label: "", url: "" });
    saveSoon();
    renderContactEditor(n);
  });
  $("#contacts-editor").addEventListener("change", (event) => {
    if (event.target.matches("select,input")) commitContactEditor();
  });
  $("#contacts-editor").addEventListener("click", (event) => {
    const b = event.target.closest("[data-contact-remove]");
    if (!b) return;
    const n = getNode(selectedId);
    if (!n) return;
    n.contactEntries.splice(Number(b.dataset.contactRemove), 1);
    renderContactEditor(n);
    commitContactEditor();
  });
  function updateInspector() {
    const multi = selectedIds.size > 1;
    const multiPanel = $("#multi-selection");
    multiPanel.hidden = !multi;
    $(".inspector-empty").hidden = multi || Boolean(getNode(selectedId));
    if (multi) {
      $("#node-form").hidden = true;
      $("#multi-selection-count").textContent = t(
        "node.selectionCount",
      ).replace("{count}", String(selectedIds.size));
      return;
    }
    const node = getNode(selectedId);
    if (!node) {
      $("#node-form").hidden = true;
      return;
    }
    $("#node-form").hidden = false;
    $("#inspector-type").textContent = t(
      `node.type.${node.type}`,
    ).toUpperCase();
    $("#inspector-title").textContent = node.title || t("node.edit");
    $("#node-title").value = node.title || "";
    $("#node-content").value = node.content || "";
    $("#node-content-label").textContent =
      node.type === "script" ? t("node.code") : t("node.content");
    $("#node-content-label").htmlFor =
      node.type === "script" ? "script-code" : "node-content";
    $("#node-content-label").hidden = node.type === "chart";
    $("#node-content").hidden = node.type === "script" || node.type === "chart";
    $("#script-editor").hidden = node.type !== "script";
    $("#script-code").value = node.content || "";
    $("#reference-options").hidden = node.type !== "reference";
    $("#node-url").value = node.url || "";
    $("#media-options").hidden = node.type !== "media";
    $("#media-url").value = node.mediaUrl || "";
    $("#media-kind").value = [
      "image",
      "video",
      "audio",
      "link",
      "embed",
    ].includes(node.mediaKind)
      ? node.mediaKind
      : "image";
    $("#contacts-options").hidden = node.type !== "contacts";
    $("#datetime-options").hidden = node.type !== "datetime";
    $("#datetime-source").value =
      node.datetimeMode === "custom" ? "custom" : "current";
    $("#datetime-value").value =
      node.datetimeValue || toLocalDateTimeValue(new Date());
    $("#datetime-value").disabled = node.datetimeMode !== "custom";
    $("#datetime-format").value = [
      "locale",
      "mdy",
      "dmy",
      "ymd",
      "iso",
    ].includes(node.dateFormat)
      ? node.dateFormat
      : "locale";
    $("#datetime-show-date").checked = node.showDate !== false;
    $("#datetime-show-time").checked = node.showTime !== false;
    $("#datetime-time-format").value = node.timeFormat === "12" ? "12" : "24";
    renderContactEditor(node);
    $("#script-options").hidden = node.type !== "script";
    $("#chart-options").hidden = node.type !== "chart";
    $("#chart-type").value = ["pie", "bar", "line"].includes(node.chart?.type)
      ? node.chart.type
      : "bar";
    $("#chart-data").value = formatChartData(node.chart);
    const scriptLanguage = SCRIPT_LANGUAGES.some(([id]) => id === node.language)
      ? node.language
      : "javascript";
    $("#script-language").value = scriptLanguage;
    if (node.type === "script") {
      lastScriptLanguage = scriptLanguage;
      persistScriptLanguagePreference(scriptLanguage);
    }
    updateCodeHighlight();
    $("#shortcut-options").hidden = node.type !== "shortcut";
    $("#node-shortcut-id").value = node.shortcutId || "";
    populateShortcutTargetOptions(node);
    renderShortcutTargetsEditor(node);
    $("#task-options").hidden = node.type !== "task";
    if (node.type === "task") renderTaskSubtasksEditor(node);
    $("#node-done").checked = Boolean(node.completedAt);
    $("#node-pinned").checked = Boolean(node.pinned);
    $("#group-options").hidden = node.type !== "group";
    $("#todo-options").hidden = node.type !== "todo";
    if (node.type === "todo") renderTodoEditor(node);
    $("#node-collapsed").checked = Boolean(node.collapsed);
    const status = taskStatus(node);
    $("#node-status").textContent = status || t("node.visual");
    $("#node-status").className = `status-pill ${status || ""}`;
    $("#node-position").textContent =
      `x ${Math.round(node.x)} · y ${Math.round(node.y)}`;
    renderNodeStyleChoices(node);
    const list = $("#connection-list");
    list.innerHTML = "";
    doc.edges
      .filter((edge) => edge.from === node.id || edge.to === node.id)
      .forEach((edge) => {
        const other = getNode(edge.from === node.id ? edge.to : edge.from);
        if (!other) return;
        const item = document.createElement("div");
        item.className = "connection-item";
        item.innerHTML = `<span>${edge.kind}</span><strong></strong><button class="connection-remove icon-button" type="button" data-remove-edge="${edge.id}" aria-label="${escapeHtml(t("connection.removeLabel"))}" title="${escapeHtml(t("connection.remove"))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`;
        $("strong", item).textContent = other.title || t("node.untitled");
        list.appendChild(item);
      });
  }
  function nodeDimensions(type) {
    return type === "group"
      ? { width: 300, height: 210 }
      : type === "chart"
        ? { width: 300, height: 220 }
        : type === "script"
          ? { width: 270, height: 180 }
          : type === "reference"
            ? { width: 250, height: 130 }
            : type === "todo"
              ? { width: 250, height: 170 }
              : type === "shortcut"
                ? { width: 240, height: 160 }
                : type === "media"
                  ? { width: 280, height: 220 }
                  : type === "contacts"
                    ? { width: 280, height: 220 }
                    : type === "datetime"
                      ? { width: 250, height: 150 }
                      : { width: 194, height: 112 };
  }
  function resizeMinimum(node) {
    return node.type === "group"
      ? { width: 260, height: 180 }
      : node.type === "chart"
        ? { width: 220, height: 160 }
        : node.type === "script"
          ? { width: 200, height: 140 }
          : node.type === "shortcut"
            ? { width: 180, height: 120 }
            : node.type === "media"
              ? { width: 200, height: 150 }
              : node.type === "contacts"
                ? { width: 200, height: 150 }
                : node.type === "datetime"
                  ? { width: 180, height: 110 }
                  : { width: 150, height: 96 };
  }
  function connectionPreferences() {
    const settings = doc.settings || {};
    return {
      curve: ["free", "orthogonal"].includes(settings.connectionCurve)
        ? settings.connectionCurve
        : "free",
      line: ["spaced", "dotted", "continuous"].includes(settings.connectionLine)
        ? settings.connectionLine
        : "spaced",
    };
  }
  function connectionDash(kind, line = connectionPreferences().line) {
    if (line === "continuous") return "none";
    if (line === "dotted") return "1 5";
    return kind === "depends" ? "7 5" : "3 5";
  }
  function connectionGeometry(
    from,
    to,
    offset = { x: 0, y: 0 },
    obstacles = [],
    startPort = null,
    endPort = null,
  ) {
    const prefs = connectionPreferences();
    return {
      ...ProjectiumCore.routeConnection(from, to, {
        curve: prefs.curve,
        offset,
        obstacles,
        padding: 16,
        startPort,
        endPort,
      }),
      dash: connectionDash("depends", prefs.line),
    };
  }
  function addNode(type, positionOverride = null) {
    if (storageReadOnly) return;
    if (!NODE_TYPES.includes(type)) return;
    const position = positionOverride || findOpenNodePosition(type);
    const title = t(`node.new.${type}`);
    const dimensions = nodeDimensions(type);
    const node = {
      id: uid("node"),
      type,
      category: categoryForType(type),
      title,
      description: "",
      content: "",
      icon: iconForType(type),
      accentColor: "",
      width: dimensions.width,
      height: dimensions.height,
      url: "",
      mediaUrl: "",
      mediaKind: "image",
      contactEntries: [],
      dateFormat: "locale",
      datetimeMode: "current",
      datetimeValue: "",
      showDate: true,
      showTime: true,
      timeFormat: "24",
      language: type === "script" ? lastScriptLanguage : "javascript",
      items: [],
      subtasks: [],
      chart: {
        type: "bar",
        data: [
          { label: "Alpha", value: 32 },
          { label: "Beta", value: 24 },
          { label: "Gamma", value: 18 },
        ],
      },
      shortcutId: "",
      shortcutTargets: [],
      pinned: false,
      collapsed: false,
      ports: { inputs: [], outputs: [] },
      fields: {},
      parentGroupId: null,
      status: "",
      zIndex: doc.nodes.length,
      createdAt: now(),
      updatedAt: now(),
      x: position.x,
      y: position.y,
      completedAt: null,
    };
    pushUndo();
    doc.nodes.push(node);
    saveSoon();
    selectNode(node.id, true);
    if (!isNodeFullyVisible(node)) centerOn(node.id);
    showToast(t("node.added").replace("{type}", t(`node.type.${type}`)));
  }
  function isNodeFullyVisible(node) {
    const rect = canvas.getBoundingClientRect();
    const zoom = Math.max(0.1, Number(doc.viewport.zoom) || 1);
    const size = nodeDimensions(node.type);
    const left = rect.left + doc.viewport.x + node.x * zoom;
    const top = rect.top + doc.viewport.y + node.y * zoom;
    const right = left + (node.width || size.width) * zoom;
    const bottom =
      top +
      (node.type === "group" && node.collapsed
        ? 48
        : node.height || size.height) *
        zoom;
    const margin = 20;
    return (
      left >= rect.left + margin &&
      top >= rect.top + margin &&
      right <= rect.right - margin &&
      bottom <= rect.bottom - margin
    );
  }
  function findOpenNodePosition(type) {
    const { width, height } = nodeDimensions(type);
    const gap = 36;
    const zoom = Math.max(0.45, Math.min(3, Number(doc.viewport.zoom) || 1));
    const visibleWidth = Math.max(width, canvas.clientWidth / zoom);
    const columns = Math.max(
      1,
      Math.floor((visibleWidth - 48 + gap) / (width + gap)),
    );
    const left = -(Number(doc.viewport.x) || 0) / zoom + 24;
    const top = -(Number(doc.viewport.y) || 0) / zoom + 24;
    const attempts = doc.nodes.length + 16;

    for (let index = 0; index < attempts; index += 1) {
      const position = {
        x: left + (index % columns) * (width + gap),
        y: top + Math.floor(index / columns) * (height + gap),
      };
      const occupied = doc.nodes.some((node) => {
        const nodeX = Number(node.x) || 0;
        const nodeY = Number(node.y) || 0;
        const defaults = nodeDimensions(node.type);
        const nodeWidth = node.width || defaults.width;
        const nodeHeight =
          node.collapsed && node.type === "group"
            ? 48
            : node.height || defaults.height;
        const overlapsX =
          position.x - gap < nodeX + nodeWidth &&
          position.x + width + gap > nodeX;
        const overlapsY =
          position.y - gap < nodeY + nodeHeight &&
          position.y + height + gap > nodeY;
        return overlapsX && overlapsY;
      });
      if (!occupied) return position;
    }

    return {
      x: left + (attempts % columns) * (width + gap),
      y: top + Math.floor(attempts / columns) * (height + gap),
    };
  }
  function pushUndo() {
    undoStack.push(JSON.stringify(doc));
    if (undoStack.length > 30) undoStack.shift();
    redoStack = [];
    updateHistoryButtons();
  }
  function updateHistoryButtons() {
    const undoButton = $("#undo-button"),
      redoButton = $("#redo-button");
    if (undoButton) undoButton.disabled = !undoStack.length || storageReadOnly;
    if (redoButton) redoButton.disabled = !redoStack.length || storageReadOnly;
  }
  function undo() {
    if (storageReadOnly) return;
    const snapshot = undoStack.pop();
    if (!snapshot) {
      showToast("Nothing to undo.");
      return;
    }
    redoStack.push(JSON.stringify(doc));
    doc = normalizeDocument(JSON.parse(snapshot));
    updateHistoryButtons();
    setSelection([]);
    saveSoon();
    render();
    showToast("Undone.");
  }
  function redo() {
    if (storageReadOnly) return;
    const snapshot = redoStack.pop();
    if (!snapshot) return;
    undoStack.push(JSON.stringify(doc));
    doc = normalizeDocument(JSON.parse(snapshot));
    updateHistoryButtons();
    setSelection([]);
    saveSoon();
    render();
    showToast("Redone.");
  }
  function deleteSelected() {
    if (storageReadOnly) return;
    const selected = [...selectedIds];
    if (!selected.length && selectedId) selected.push(selectedId);
    if (!selected.length) return;
    pushUndo();
    const remove = new Set(selected);
    const groupsWithChildren = selected
      .map(getNode)
      .filter(
        (node) =>
          node?.type === "group" &&
          doc.nodes.some((item) => item.parentGroupId === node.id),
      );
    const cascade = groupsWithChildren.length
      ? window.confirm(t("node.group.deleteChildren"))
      : false;
    if (cascade) {
      const pending = [...groupsWithChildren.map((node) => node.id)];
      while (pending.length) {
        const parentId = pending.pop();
        doc.nodes
          .filter((item) => item.parentGroupId === parentId)
          .forEach((child) => {
            if (!remove.has(child.id)) {
              remove.add(child.id);
              if (child.type === "group") pending.push(child.id);
            }
          });
      }
    } else {
      doc.nodes.forEach((item) => {
        if (remove.has(item.parentGroupId) && !remove.has(item.id))
          item.parentGroupId = null;
      });
    }
    doc.nodes.forEach((item) => {
      if (item.type === "shortcut")
        item.shortcutTargets = (item.shortcutTargets || []).filter(
          (id) => !remove.has(id),
        );
    });
    doc.nodes = doc.nodes.filter((item) => !remove.has(item.id));
    doc.edges = doc.edges.filter(
      (edge) => !remove.has(edge.from) && !remove.has(edge.to),
    );
    setSelection([]);
    saveSoon();
    render();
    showToast(t("node.deletedCount").replace("{count}", String(remove.size)));
  }
  function duplicateSelected() {
    if (storageReadOnly) return;
    const selected = [...selectedIds].map(getNode).filter(Boolean);
    if (!selected.length && getNode(selectedId))
      selected.push(getNode(selectedId));
    if (!selected.length) return;
    pushUndo();
    const sourceIds = new Set(selected.map((node) => node.id));
    const addDescendants = (parentId) =>
      doc.nodes
        .filter((item) => item.parentGroupId === parentId)
        .forEach((child) => {
          if (!sourceIds.has(child.id)) sourceIds.add(child.id);
          if (child.type === "group") addDescendants(child.id);
        });
    selected
      .filter((node) => node.type === "group")
      .forEach((node) => addDescendants(node.id));
    const sources = doc.nodes.filter((node) => sourceIds.has(node.id));
    const idMap = new Map(sources.map((node) => [node.id, uid("node")]));
    const copies = sources.map((source) => ({
      ...source,
      id: idMap.get(source.id),
      title: `${source.title || t("node.untitled")} ${t("node.copySuffix")}`,
      x: source.x + 28,
      y: source.y + 28,
      items: Array.isArray(source.items)
        ? source.items.map((item) => ({ ...item, id: uid("item") }))
        : [],
      parentGroupId: idMap.get(source.parentGroupId) || source.parentGroupId,
      zIndex: doc.nodes.length + sources.indexOf(source),
      createdAt: now(),
      updatedAt: now(),
    }));
    const copiedEdges = doc.edges
      .filter((edge) => sourceIds.has(edge.from) && sourceIds.has(edge.to))
      .map((edge) => ({
        ...edge,
        id: uid("edge"),
        from: idMap.get(edge.from),
        to: idMap.get(edge.to),
      }));
    doc.nodes.push(...copies);
    doc.edges.push(...copiedEdges);
    setSelection(copies.map((node) => node.id));
    saveSoon();
    render();
    showToast(
      t("node.duplicatedCount").replace("{count}", String(copies.length)),
    );
  }
  let nodeClipboard = null;
  function clipboardSelection() {
    const roots = [...selectedIds].map(getNode).filter(Boolean);
    if (!roots.length && getNode(selectedId)) roots.push(getNode(selectedId));
    const ids = new Set(roots.map((node) => node.id));
    const collect = (parentId) =>
      doc.nodes
        .filter((node) => node.parentGroupId === parentId)
        .forEach((child) => {
          ids.add(child.id);
          if (child.type === "group") collect(child.id);
        });
    roots
      .filter((node) => node.type === "group")
      .forEach((node) => collect(node.id));
    const nodes = doc.nodes
      .filter((node) => ids.has(node.id))
      .map((node) => JSON.parse(JSON.stringify(node)));
    const edges = doc.edges
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
      .map((edge) => JSON.parse(JSON.stringify(edge)));
    return { nodes, edges };
  }
  function copySelectedNodes() {
    const copied = clipboardSelection();
    if (!copied.nodes.length) return false;
    nodeClipboard = copied;
    showToast(
      t("keyboard.copied").replace("{count}", String(copied.nodes.length)),
    );
    return true;
  }
  function cutSelectedNodes() {
    if (!copySelectedNodes()) return;
    deleteSelected();
  }
  function pasteNodes() {
    if (storageReadOnly || !nodeClipboard?.nodes.length) return;
    pushUndo();
    const idMap = new Map(
      nodeClipboard.nodes.map((node) => [node.id, uid("node")]),
    );
    const renewRows = (rows, prefix) =>
      (rows || [])
        .map((row) => ({
          ...row,
          id: uid(prefix),
          children: Array.isArray(row.children)
            ? renewRows(row.children, `${prefix}_child`)
            : undefined,
        }))
        .map((row) => {
          if (row.children === undefined) delete row.children;
          return row;
        });

    let pasteX = 0;
    let pasteY = 0;
    if (lastCanvasPointer) {
      const worldPos = worldPositionFromClient(lastCanvasPointer);
      pasteX = worldPos.x;
      pasteY = worldPos.y;
    } else {
      // Fallback to the center of the screen if mouse hasn't moved on canvas
      const rect = canvas.getBoundingClientRect();
      const worldPos = worldPositionFromClient({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      });
      pasteX = worldPos.x;
      pasteY = worldPos.y;
    }

    // 2. Find the top-left most point of the copied nodes to keep their relative layout
    let minX = Infinity;
    let minY = Infinity;
    nodeClipboard.nodes.forEach(n => {
      minX = Math.min(minX, Number(n.x) || 0);
      minY = Math.min(minY, Number(n.y) || 0);
    });
    if (minX === Infinity) minX = 0;
    if (minY === Infinity) minY = 0;

    const deltaX = pasteX - minX + 16;
    const deltaY = pasteY - minY + 16;

    const copies = nodeClipboard.nodes.map((source, index) => {
      const copy = JSON.parse(JSON.stringify(source));
      copy.id = idMap.get(source.id);
      copy.title = `${source.title || t("node.untitled")} ${t("node.copySuffix")}`;
      copy.shortcutId = "";
      copy.shortcutTargets = (source.shortcutTargets || []).map(
        (id) => idMap.get(id) || id,
      );
      copy.parentGroupId =
        idMap.get(source.parentGroupId) || source.parentGroupId || null;

      copy.x = (Number(source.x) || 0) + deltaX;
      copy.y = (Number(source.y) || 0) + deltaY;

      copy.zIndex = doc.nodes.length + index;
      copy.items = renewRows(source.items, "item");
      copy.subtasks = renewRows(source.subtasks, "subtask");
      copy.createdAt = now();
      copy.updatedAt = now();
      return copy;
    });
    const copiedEdges = nodeClipboard.edges.map((edge) => ({
      ...edge,
      id: uid("edge"),
      from: idMap.get(edge.from),
      to: idMap.get(edge.to),
    }));
    doc.nodes.push(...copies);
    doc.edges.push(...copiedEdges);
    setSelection(
      copies
        .filter((node) => !node.parentGroupId || !idMap.has(node.parentGroupId))
        .map((node) => node.id),
    );
    saveSoon();
    render();
    showToast(t("keyboard.pasted").replace("{count}", String(copies.length)));
  }
  function bringSelected(front) {
    const nodes = [...selectedIds].map(getNode).filter(Boolean);
    if (!nodes.length && getNode(selectedId)) nodes.push(getNode(selectedId));
    if (!nodes.length) return;
    pushUndo();
    const values = doc.nodes.map((item) => item.zIndex || 0);
    const base = front
      ? Math.max(...values, 0) + 1
      : Math.min(...values, 0) - nodes.length;
    nodes.forEach((node, index) => {
      node.zIndex = base + index;
    });
    saveSoon();
    render();
  }
  function groupSelected() {
    if (storageReadOnly) return;
    const nodes = selectedNodes().filter((node) => node.type !== "group");
    if (!nodes.length) return;
    pushUndo();
    const minX = Math.min(...nodes.map((node) => node.x));
    const minY = Math.min(...nodes.map((node) => node.y));
    const maxX = Math.max(...nodes.map((node) => node.x + (node.width || 194)));
    const maxY = Math.max(
      ...nodes.map((node) => node.y + (node.height || 112)),
    );
    const width = Math.max(260, maxX - minX + 48);
    const height = Math.max(180, maxY - minY + 68);
    const lowestZ = Math.min(...nodes.map((node) => node.zIndex || 0));
    const group = {
      id: uid("node"),
      type: "group",
      category: "Group",
      title: t("node.new.group"),
      description: "",
      content: "",
      icon: "fa-layer-group",
      accentColor: "",
      width,
      height,
      url: "",
      language: "javascript",
      pinned: false,
      collapsed: false,
      ports: { inputs: [], outputs: [] },
      fields: {},
      parentGroupId: null,
      status: "",
      zIndex: lowestZ - 1,
      createdAt: now(),
      updatedAt: now(),
      x: minX - 24,
      y: minY - 48,
      completedAt: null,
    };
    nodes.forEach((node, index) => {
      node.parentGroupId = group.id;
      node.zIndex = Math.max(node.zIndex || 0, group.zIndex + index + 1);
    });
    doc.nodes.push(group);
    setSelection([group.id]);
    saveSoon();
    render();
  }
  function toggleGroupCollapsed(id) {
    const group = getNode(id);
    if (group?.type !== "group") return;
    pushUndo();
    group.collapsed = !group.collapsed;
    group.updatedAt = now();
    saveSoon();
    render();
  }
  function selectedNodes() {
    const nodes = [...selectedIds].map(getNode).filter(Boolean);
    return nodes.length
      ? nodes
      : getNode(selectedId)
        ? [getNode(selectedId)]
        : [];
  }
  function applyNodeStyleToSelection(update) {
    const nodes = selectedNodes();
    if (!nodes.length) return;
    pushUndo();
    nodes.forEach((node) => {
      update(node);
      node.updatedAt = now();
    });
    saveSoon();
    render();
  }
  function toggleSelectedPin() {
    const nodes = selectedNodes();
    if (!nodes.length) return;
    const shouldPin = !nodes.every((node) => node.pinned);
    applyNodeStyleToSelection((node) => {
      node.pinned = shouldPin;
    });
  }
  let pan = null;
  let panFrame = null;
  let viewportRenderFrame = null;
  function groupDescendantIds(groupId, result = new Set()) {
    doc.nodes
      .filter((item) => item.parentGroupId === groupId)
      .forEach((child) => {
        if (result.has(child.id)) return;
        result.add(child.id);
        if (child.type === "group") groupDescendantIds(child.id, result);
      });
    return result;
  }
  function beginNodeResize(event, node) {
    if (storageReadOnly) return;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (node.type === "task") node.userResized = true;
    const defaults = nodeDimensions(node.type);
    resize = {
      id: node.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      width: node.width || defaults.width,
      height: node.height || defaults.height,
      moved: false,
    };
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      resize = null;
    }
  }
  function onNodePointerDown(event) {
    if (storageReadOnly) return;
    if (event.button !== 0 || connectMode) return;
    const node = getNode(event.currentTarget.dataset.id);
    if (!node) return;
    if (event.target.closest(".node-resize-handle")) {
      beginNodeResize(event, node);
      return;
    }
    if (event.target.closest("[data-node-control], a")) return;
    if (node.type === "group" && !event.target.closest(".group-header-drag"))
      return;
    if (event.ctrlKey || event.metaKey || node.pinned) return;
    const selectionIds = selectedIds.has(node.id) ? [...selectedIds] : [node.id];
    const moveIds = new Set(selectionIds);
    [...moveIds]
      .map(getNode)
      .filter((item) => item?.type === "group")
      .forEach((group) => groupDescendantIds(group.id, moveIds));
    if (node.type === "group") groupDescendantIds(node.id, moveIds);
    drag = {
      id: node.id,
      ids: [...moveIds].filter((id) => {
        const item = getNode(id);
        return item && (!item.pinned || item.parentGroupId !== null);
      }),
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      positions: Object.fromEntries(
        [...moveIds]
          .map((id) => {
            const item = getNode(id);
            return item ? [id, { x: item.x, y: item.y }] : null;
          })
          .filter(Boolean),
      ),
      selectionIds,
      moved: false,
    };
  }
  function snapCanvasCoordinate(value) {
    return doc.settings?.snapToGrid ? Math.round(value / 20) * 20 : value;
  }
  function drawCurrentEdges() {
    const activeNodes = visibleNodes();
    const activeIds = new Set(activeNodes.map((item) => item.id));
    const bundles = ProjectiumCore.bundleVisibleEdges(
      doc.edges,
      doc.nodes,
    ).filter(
      (bundle) => activeIds.has(bundle.from.id) && activeIds.has(bundle.to.id),
    );
    const ports = ProjectiumCore.layoutConnectionPorts(
      bundles,
      doc.nodes,
    ).ports;
    const rendered = nodesInViewport(activeNodes);
    drawEdges(new Set(rendered.map((item) => item.id)), bundles, ports);
  }
  function applyNodeDragPosition() {
    if (!drag) return;
    const deltaX = (drag.latestX - drag.startX) / doc.viewport.zoom;
    const deltaY = (drag.latestY - drag.startY) / doc.viewport.zoom;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 2 && !drag.moved) {
      drag.moved = true;
      pushUndo();
      try { canvas.setPointerCapture(drag.pointerId); } catch { /* the pointer may already be ending */ }
    }
    drag.ids.forEach((id) => {
      const node = getNode(id),
        start = drag.positions[id];
      if (!node || !start) return;
      node.x = snapCanvasCoordinate(start.x + deltaX);
      node.y = snapCanvasCoordinate(start.y + deltaY);
      const element = $(`.node[data-id="${CSS.escape(id)}"]`);
      if (element) {
        element.classList.add("dragging");
        element.style.transform = `translate3d(${node.x}px,${node.y}px,0)`;
      }
      if (node.type === "group") {
        const handle = $(
          `.group-resize-proxy[data-group-id="${CSS.escape(node.id)}"]`,
        );
        if (handle) {
          handle.style.left = `${node.x + (node.width || nodeDimensions(node.type).width) - 18}px`;
          handle.style.top = `${node.y + (node.height || nodeDimensions(node.type).height) - 18}px`;
        }
      }
    });
    drawCurrentEdges();
  }
  function applyNodeResizePosition() {
    if (!resize) return;
    const node = getNode(resize.id);
    if (!node) return;
    const dx = (resize.latestX - resize.startX) / doc.viewport.zoom;
    const dy = (resize.latestY - resize.startY) / doc.viewport.zoom;
    if (Math.abs(dx) + Math.abs(dy) > 2 && !resize.moved) {
      resize.moved = true;
      pushUndo();
    }
    const minimum = resizeMinimum(node);
    const snapSize = (value, min) =>
      doc.settings?.snapToGrid
        ? Math.max(Math.ceil(min / 20) * 20, Math.round(value / 20) * 20)
        : Math.max(min, value);
    node.width = snapSize(resize.width + dx, minimum.width);
    node.height = snapSize(resize.height + dy, minimum.height);
    const element = $(`.node[data-id="${CSS.escape(node.id)}"]`);
    if (element) {
      element.style.width = `${node.width}px`;
      element.style.height = `${node.height}px`;
      if (node.type === "todo") {
        const content = $(".node-content", element);
        const list = $(".todo-preview-list", content);
        if (
          content &&
          content.dataset.todoPreviewLimit !== String(todoPreviewLimit(node))
        ) {
          renderTodoPreview(node, content);
        } else if (list) {
          list.style.maxHeight = `${Math.max(72, node.height - 55)}px`;
        }
      }
    }
    if (node.type === "group") {
      const handle = $(
        `.group-resize-proxy[data-group-id="${CSS.escape(node.id)}"]`,
      );
      if (handle) {
        handle.style.left = `${node.x + node.width - 18}px`;
        handle.style.top = `${node.y + node.height - 18}px`;
      }
    }
  }
  canvas.addEventListener("pointermove", (event) => {
    if (resize && event.pointerId === resize.pointerId) {
      resize.latestX = event.clientX;
      resize.latestY = event.clientY;
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;
        applyNodeResizePosition();
      });
      return;
    }
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.latestX = event.clientX;
    drag.latestY = event.clientY;
    if (dragFrame) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = null;
      applyNodeDragPosition();
    });
  });
  function finishNodeDrag(event) {
    if (resize && (!event || event.pointerId === resize.pointerId)) {
      if (event) {
        resize.latestX = event.clientX;
        resize.latestY = event.clientY;
      }
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = null;
      applyNodeResizePosition();
      const changed = resize.moved;
      const resizedNode = getNode(resize.id);
      if (resizedNode && changed) resizedNode.updatedAt = now();
      resize = null;
      if (changed) {
        saveSoon();
        render();
      }
      return;
    }
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    if (event) {
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
    }
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    applyNodeDragPosition();
    const moved = drag.moved;
    const draggedId = drag.id;
    const movedIds = [...drag.ids];
    const selectionIds = [...drag.selectionIds];
    if (moved)
      movedIds.forEach((id) => {
        const node = getNode(id);
        if (node) node.updatedAt = now();
      });
    drag = null;
    $$(".node.dragging").forEach((element) =>
      element.classList.remove("dragging"),
    );
    if (moved) {
      setSelection(selectionIds);
      if (getNode(draggedId)?.type !== "group")
        movedIds
          .map(getNode)
          .filter((node) => node && node.type !== "group")
          .forEach((node) => {
            const centerX = node.x + (node.width || 194) / 2;
            const centerY = node.y + (node.height || 112) / 2;
            const target = doc.nodes
              .filter((group) => {
                if (
                  group.type !== "group" ||
                  group.id === node.id ||
                  group.collapsed
                )
                  return false;
                return (
                  centerX >= group.x + 10 &&
                  centerX <= group.x + (group.width || 300) - 10 &&
                  centerY >= group.y + 46 &&
                  centerY <= group.y + (group.height || 210) - 10
                );
              })
              .sort((a, b) => a.width * a.height - b.width * b.height)[0];
            node.parentGroupId = target?.id || null;
          });
      suppressNodeClickId = draggedId;
      setTimeout(() => {
        if (suppressNodeClickId === draggedId) suppressNodeClickId = null;
      }, 0);
      saveSoon();
      render();
    }
  }
  canvas.addEventListener("pointerup", finishNodeDrag);
  canvas.addEventListener("pointercancel", finishNodeDrag);
  canvas.addEventListener("lostpointercapture", finishNodeDrag);
  function applyPanPosition() {
    if (!pan) return;
    doc.viewport.x = pan.viewportX + pan.latestX - pan.startX;
    doc.viewport.y = pan.viewportY + pan.latestY - pan.startY;
    applyViewportTransform();
  }
  canvas.addEventListener("click", (event) => {
    if (event.target.closest(".node, #context-menu, .zoom-control, .empty-state, button, input, textarea, select")) return;
    if (selectedIds.size) { setSelection([]); render(); }
  });
  canvas.addEventListener("pointerdown", (event) => {
    if (
      (event.button !== 0 && event.button !== 1) ||
      event.target.closest(
        ".node, #context-menu, .zoom-control, .empty-state, button, input, textarea, select",
      )
    )
      return;
    pan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      latestX: event.clientX,
      latestY: event.clientY,
      viewportX: doc.viewport.x,
      viewportY: doc.viewport.y,
    };
    try {
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
    } catch {
      pan = null;
    }
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!pan || event.pointerId !== pan.pointerId) return;
    pan.latestX = event.clientX;
    pan.latestY = event.clientY;
    if (panFrame) return;
    panFrame = requestAnimationFrame(() => {
      panFrame = null;
      applyPanPosition();
    });
  });
  function finishPan(event) {
    if (!pan || (event && event.pointerId !== pan.pointerId)) return;
    if (event) {
      pan.latestX = event.clientX;
      pan.latestY = event.clientY;
    }
    if (panFrame) cancelAnimationFrame(panFrame);
    panFrame = null;
    applyPanPosition();
    pan = null;
    scheduleViewportRender();
    saveSoon();
  }
  canvas.addEventListener("pointerup", finishPan);
  canvas.addEventListener("pointercancel", finishPan);
  canvas.addEventListener(
    "wheel",
    (event) => {
      if (
        event.target.closest(
          "#context-menu, .script-preview-code, .todo-preview-list, .code-editor",
        )
      )
        return;
      event.preventDefault();
      setZoom(
        doc.viewport.zoom * (event.deltaY > 0 ? 0.92 : 1.08),
        event.clientX,
        event.clientY,
      );
    },
    { passive: false },
  );
  function setZoom(value, clientX = null, clientY = null) {
    const next = Math.min(
      Number(doc.settings.zoomMax) || 1.8,
      Math.max(0.45, value),
    );
    if (clientX !== null) {
      const rect = canvas.getBoundingClientRect();
      const beforeX =
        (clientX - rect.left - doc.viewport.x) / doc.viewport.zoom;
      const beforeY = (clientY - rect.top - doc.viewport.y) / doc.viewport.zoom;
      doc.viewport.x = clientX - rect.left - beforeX * next;
      doc.viewport.y = clientY - rect.top - beforeY * next;
    }
    doc.viewport.zoom = next;
    applyViewportTransform();
    scheduleViewportRender();
    saveSoon();
  }
  function centerOn(id = selectedId) {
    const node = getNode(id);
    if (!node) return;
    const size = ProjectiumCore.effectiveSize(node);
    doc.viewport.x =
      canvas.clientWidth / 2 - (node.x + size.width / 2) * doc.viewport.zoom;
    doc.viewport.y =
      canvas.clientHeight / 2 - (node.y + size.height / 2) * doc.viewport.zoom;
    applyViewportTransform();
    scheduleViewportRender();
    saveSoon();
  }
  function openNodeByReference(reference) {
    let decoded = String(reference || "").replace(/^#/, "");
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      /* Treat malformed escapes as literal IDs. */
    }
    const node = doc.nodes.find(
      (candidate) =>
        candidate.id === decoded ||
        candidate.shortcutId === decoded ||
        nodeReferenceId(candidate) === decoded,
    );
    if (!node) return false;
    let parentId = node.parentGroupId;
    while (parentId) {
      const parent = getNode(parentId);
      if (!parent) break;
      parent.collapsed = false;
      parentId = parent.parentGroupId;
    }
    selectNode(node.id, true);
    centerOn(node.id);
    return true;
  }
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("[data-shortcut-target]");
    if (!link) return;
    event.preventDefault();
    const target = getNode(link.dataset.shortcutTarget);
    if (!target) return;
    const ref = nodeReferenceId(target);
    history.pushState(null, "", `#${encodeURIComponent(ref)}`);
    openNodeByReference(ref);
  });
  window.addEventListener("hashchange", () => {
    if (location.hash) openNodeByReference(location.hash);
  });
  function fitNodesInView(nodes) {
    if (!nodes.length) return;
    const bounds = nodes.map((node) => {
      const size = ProjectiumCore.effectiveSize(node);
      return { x: node.x, y: node.y, width: size.width, height: size.height };
    });
    const minX = Math.min(...bounds.map((box) => box.x));
    const minY = Math.min(...bounds.map((box) => box.y));
    const maxX = Math.max(...bounds.map((box) => box.x + box.width));
    const maxY = Math.max(...bounds.map((box) => box.y + box.height));
    const graphWidth = Math.max(1, maxX - minX + 80);
    const graphHeight = Math.max(1, maxY - minY + 80);
    const maxZoom = Number(doc.settings.zoomMax) || 1.8;
    doc.viewport.zoom = Math.max(
      0.45,
      Math.min(
        maxZoom,
        canvas.clientWidth / graphWidth,
        canvas.clientHeight / graphHeight,
      ),
    );
    doc.viewport.x =
      (canvas.clientWidth - (minX + maxX) * doc.viewport.zoom) / 2;
    doc.viewport.y =
      (canvas.clientHeight - (minY + maxY) * doc.viewport.zoom) / 2;
    applyViewportTransform();
    scheduleViewportRender();
  }
  function updateConnectUi() {
    $("#connect-button").classList.toggle("primary", connectMode);
    canvas.classList.toggle("connecting", connectMode);
    $("#connect-button").setAttribute("aria-pressed", String(connectMode));
    render();
  }
  function cancelConnect(showMessage = true) {
    connectMode = false;
    connectSource = null;
    updateConnectUi();
    if (showMessage) showToast(t("connection.cancelled"));
  }
  function startConnectFrom(id) {
    if (storageReadOnly) return;
    connectMode = true;
    connectSource = id || null;
    updateConnectUi();
    showToast(id ? t("connection.chooseTarget") : t("connection.chooseSource"));
  }
  function startConnect() {
    if (connectMode) {
      cancelConnect();
      return;
    }
    // get if a Node is selected
    if (selectedNodes().length == 1) {
      var id = selectedNodes()[0].id;
      console.log(id);
      startConnectFrom(id);
      return;
    }
    startConnectFrom(null);
  }
  function handleConnectClick(id) {
    if (!connectSource) {
      connectSource = id;
      selectNode(id, false);
      showToast("Agora selecione o node de destino.");
      return;
    }
    if (connectSource === id) {
      showToast(t("connection.distinctNodes"));
      return;
    }
    const from = connectSource;
    openEdgeDialog(from, id);
  }
  function openEdgeDialog(from, to) {
    const dialog = $("#edge-dialog");
    $("#edge-description").textContent =
      `${getNode(from)?.title || "Origem"} → ${getNode(to)?.title || "Destino"}`;
    dialog.dataset.from = from;
    dialog.dataset.to = to;
    dialog.showModal();
  }
  function wouldCycle(from, to) {
    return ProjectiumCore.wouldCreateDependencyCycle(
      doc.nodes,
      doc.edges,
      from,
      to,
    );
  }
  function createEdge(from, to, kind) {
    if (storageReadOnly) return;
    if (
      doc.edges.some(
        (edge) => edge.from === from && edge.to === to && edge.kind === kind,
      )
    ) {
      showToast("Essa conexão já existe.");
      return;
    }
    if (kind === "depends" && wouldCycle(from, to)) {
      showToast("Conexão rejeitada: ela criaria um ciclo no DAG.");
      return;
    }
    pushUndo();
    doc.edges.push({ id: uid("edge"), from, to, kind });
    saveSoon();
    render();
    showToast(`${kind} criado.`);
  }
  function layoutNodeSet(nodes, edges, originX, originY) {
    const layout = ProjectiumCore.autoLayout(nodes, edges, {
      x: originX,
      y: originY,
      columnGap: 112,
      rowGap: 48,
      sweeps: 8,
    });
    const positions = new Map(layout.nodes.map((node) => [node.id, node]));
    nodes.forEach((node) => {
      const position = positions.get(node.id);
      if (position) {
        node.x = position.x;
        node.y = position.y;
      }
    });
    return layout.bounds;
  }
  function moveGroupTree(groupId, dx, dy) {
    if (!dx && !dy) return;
    const ids = groupDescendantIds(groupId);
    ids.add(groupId);
    ids.forEach((id) => {
      const node = getNode(id);
      if (node) {
        node.x += dx;
        node.y += dy;
      }
    });
  }
  function moveGroupContents(groupId, dx, dy) {
    if (!dx && !dy) return;
    groupDescendantIds(groupId).forEach((id) => {
      const node = getNode(id);
      if (node) {
        node.x += dx;
        node.y += dy;
      }
    });
  }
  function layoutGroupContents(group, { updateBounds = true } = {}) {
    const children = doc.nodes.filter(
      (node) => node.parentGroupId === group.id,
    );
    if (!children.length) return false;
    const oldPositions = new Map(
      children
        .filter((node) => node.type === "group")
        .map((node) => [node.id, { x: node.x, y: node.y }]),
    );
    const bounds = layoutNodeSet(
      children,
      doc.edges,
      group.x + 24,
      group.y + 62,
    );
    children
      .filter((node) => node.type === "group")
      .forEach((child) => {
        const before = oldPositions.get(child.id);
        moveGroupContents(child.id, child.x - before.x, child.y - before.y);
      });
    if (updateBounds) {
      group.width = Math.max(
        260,
        Number(group.width) || nodeDimensions("group").width,
        bounds.maxX - group.x + 28,
      );
      group.height = Math.max(
        180,
        Number(group.height) || nodeDimensions("group").height,
        bounds.maxY - group.y + 30,
      );
    }
    return true;
  }
  function autoLayoutGroup(groupId = selectedId) {
    const group = getNode(groupId);
    if (group?.type !== "group") return;
    const children = doc.nodes.filter(
      (node) => node.parentGroupId === group.id,
    );
    if (!children.length) {
      showToast(t("layout.groupEmpty"));
      return;
    }
    pushUndo();
    layoutGroupContents(group);
    group.updatedAt = now();
    children.forEach((node) => {
      node.updatedAt = now();
    });
    saveSoon();
    render();
    showToast(t("layout.groupDone"));
  }
  function rootContainer(node) {
    let current = node,
      seen = new Set();
    while (current?.parentGroupId && !seen.has(current.id)) {
      seen.add(current.id);
      current = getNode(current.parentGroupId);
    }
    return current;
  }
  function autoLayout() {
    if (!doc.nodes.length) return;
    pushUndo();
    const groups = doc.nodes
      .filter((node) => node.type === "group")
      .sort((a, b) => {
        const depthOf = (node) => {
          let depth = 0,
            current = node,
            seen = new Set();
          while (current?.parentGroupId && !seen.has(current.id)) {
            seen.add(current.id);
            current = getNode(current.parentGroupId);
            depth += 1;
          }
          return depth;
        };
        return depthOf(b) - depthOf(a);
      });
    groups.forEach((group) => layoutGroupContents(group));
    const topLevel = doc.nodes.filter((node) => !node.parentGroupId);
    const projectedEdges = doc.edges
      .map((edge) => {
        const from = rootContainer(getNode(edge.from)),
          to = rootContainer(getNode(edge.to));
        return from && to && from.id !== to.id
          ? { ...edge, from: from.id, to: to.id }
          : null;
      })
      .filter(Boolean);
    const priorGroupPositions = new Map(
      topLevel
        .filter((node) => node.type === "group")
        .map((node) => [node.id, { x: node.x, y: node.y }]),
    );
    layoutNodeSet(topLevel, projectedEdges, 100, 120);
    topLevel
      .filter((node) => node.type === "group")
      .forEach((group) => {
        const before = priorGroupPositions.get(group.id);
        moveGroupContents(group.id, group.x - before.x, group.y - before.y);
      });
    doc.nodes.forEach((node) => {
      node.updatedAt = now();
    });
    fitNodesInView(doc.nodes);
    saveSoon();
    render();
    showToast(t("layout.done"));
  }

  function persistPanelPreferences() {
    try {
      localStorage.setItem(
        PANEL_PREFERENCES_KEY,
        JSON.stringify(panelPreferences),
      );
    } catch {
      /* Keep this session's layout. */
    }
  }
  function applyPanelPreferences() {
    const shell = $(".app-shell");
    shell.style.setProperty(
      "--sidebar-width",
      `${panelPreferences.sidebarWidth}px`,
    );
    shell.style.setProperty(
      "--inspector-width",
      `${panelPreferences.inspectorWidth}px`,
    );
    shell.classList.toggle("panels-hidden", panelPreferences.hidden);
    shell.classList.toggle(
      "inspector-undocked",
      !panelPreferences.inspectorDocked,
    );
    const inspector = $("#inspector");
    $("#inspector-float-controls").hidden = panelPreferences.inspectorDocked;
    $("#inspector-resize-corner").hidden = panelPreferences.inspectorDocked;
    $("#inspector-drag-handle").tabIndex = panelPreferences.inspectorDocked
      ? -1
      : 0;
    if (panelPreferences.inspectorDocked) {
      inspector.style.removeProperty("width");
      inspector.style.removeProperty("height");
      inspector.style.removeProperty("max-height");
    } else if (selectedId && inspector.classList.contains("open")) {
      requestAnimationFrame(() => positionFloatingInspector(selectedId));
    }
    const button = $("#toggle-panels-button");
    const labelKey = panelPreferences.hidden ? "panels.show" : "panels.hide";
    button.setAttribute("aria-expanded", String(!panelPreferences.hidden));
    button.setAttribute("aria-label", t(labelKey));
    button.title = t(labelKey);
    $("span", button).textContent = t(labelKey);
    $("#sidebar-resizer").setAttribute("aria-label", t("panels.resizeSidebar"));
    $("#sidebar-resizer").setAttribute(
      "aria-valuenow",
      String(Math.round(panelPreferences.sidebarWidth)),
    );
    $("#inspector-resizer").setAttribute(
      "aria-label",
      t("panels.resizeInspector"),
    );
    $("#inspector-resizer").setAttribute(
      "aria-valuenow",
      String(Math.round(panelPreferences.inspectorWidth)),
    );
    $("#inspector-drag-handle").setAttribute(
      "aria-label",
      t("panels.dragInspector"),
    );
    $("#inspector-drag-handle").title = t("panels.dragInspector");
    $("#inspector-resize-corner").setAttribute(
      "aria-label",
      t("panels.resizeFloatingInspector"),
    );
    $("#inspector-resize-corner").title = t("panels.resizeFloatingInspector");
    const dockKey = panelPreferences.inspectorDocked
      ? "panels.undock"
      : "panels.dock";
    $("#inspector-dock-toggle").setAttribute("aria-label", t(dockKey));
    $("#inspector-dock-toggle").title = t(dockKey);
    $("#inspector-dock-toggle span").textContent = t(dockKey);
  }
  function applyReadOnlyControls() {
    document.body.classList.toggle("read-only", storageReadOnly);
    $("#node-form")
      .querySelectorAll("input, textarea, select")
      .forEach((control) => {
        if (control.type === "text" || control.tagName === "TEXTAREA")
          control.readOnly = storageReadOnly;
        else control.disabled = storageReadOnly;
      });
    document
      .querySelectorAll(
        "#node-form button, [data-add], #undo-button, #redo-button, #connect-button, #snap-toggle, #layout-button, #delete-node, #group-selected-button, #pin-selected-button, #inspector-connect, #context-menu button",
      )
      .forEach((button) => {
        button.disabled = storageReadOnly;
      });
    updateHistoryButtons();
  }
  let panelResizeDrag = null;
  let inspectorWindowDrag = null;
  let inspectorWindowResize = null;
  function toggleInspectorDock() {
    panelPreferences.inspectorDocked = !panelPreferences.inspectorDocked;
    persistPanelPreferences();
    applyPanelPreferences();
    const key = panelPreferences.inspectorDocked
      ? "panels.undock"
      : "panels.dock";
    $("#inspector-dock-toggle").setAttribute("aria-label", t(key));
    $("#inspector-dock-toggle span").textContent = t(key);
    $("#inspector-float-dock").setAttribute("aria-label", t(key));
    $("#inspector-float-dock").title = t(key);
    if (!panelPreferences.inspectorDocked && selectedId)
      requestAnimationFrame(() => positionFloatingInspector(selectedId));
  }
  $("#inspector-dock-toggle").addEventListener("click", toggleInspectorDock);
  $("#inspector-float-dock").addEventListener("click", toggleInspectorDock);
  $("#undo-button").addEventListener("click", undo);
  $("#redo-button").addEventListener("click", redo);
  $("#canvas-search").addEventListener("input", render);
  $("#toggle-panels-button").addEventListener("click", () => {
    panelPreferences.hidden = !panelPreferences.hidden;
    persistPanelPreferences();
    applyPanelPreferences();
  });
  $$("[data-panel-resizer]").forEach((handle) => {
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const panel = handle.dataset.panelResizer;
      panelResizeDrag = {
        panel,
        startX: event.clientX,
        width:
          panel === "sidebar"
            ? panelPreferences.sidebarWidth
            : panelPreferences.inspectorWidth,
        pointerId: event.pointerId,
      };
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        panelResizeDrag = null;
      }
    });
    handle.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const panel = handle.dataset.panelResizer;
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const delta = panel === "sidebar" ? direction * 20 : -direction * 20;
      const key = panel === "sidebar" ? "sidebarWidth" : "inspectorWidth";
      panelPreferences[key] = Math.max(
        210,
        Math.min(440, panelPreferences[key] + delta),
      );
      persistPanelPreferences();
      applyPanelPreferences();
    });
  });
  const inspectorDragHandle = $("#inspector-drag-handle");
  inspectorDragHandle.addEventListener("pointerdown", (event) => {
    if (panelPreferences.inspectorDocked || event.button !== 0) return;
    event.preventDefault();
    const rect = $("#inspector").getBoundingClientRect();
    inspectorWindowDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    try {
      inspectorDragHandle.setPointerCapture(event.pointerId);
    } catch {
      inspectorWindowDrag = null;
    }
  });
  inspectorDragHandle.addEventListener("keydown", (event) => {
    if (
      panelPreferences.inspectorDocked ||
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    )
      return;
    event.preventDefault();
    const rect = $("#inspector").getBoundingClientRect();
    const step = event.shiftKey ? 50 : 16;
    const left =
      rect.left +
      (event.key === "ArrowLeft"
        ? -step
        : event.key === "ArrowRight"
          ? step
          : 0);
    const top =
      rect.top +
      (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0);
    panelPreferences.inspectorFloatUserPositioned = true;
    applyFloatingInspectorGeometry(
      { left, top, width: rect.width, height: rect.height },
      true,
    );
  });
  inspectorDragHandle.addEventListener("dblclick", (event) => {
    if (panelPreferences.inspectorDocked || !selectedId) return;
    event.preventDefault();
    panelPreferences.inspectorFloatUserPositioned = false;
    positionFloatingInspector(selectedId);
    persistPanelPreferences();
  });
  const inspectorResizeHandle = $("#inspector-resize-corner");
  inspectorResizeHandle.addEventListener("pointerdown", (event) => {
    if (panelPreferences.inspectorDocked || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = $("#inspector").getBoundingClientRect();
    inspectorWindowResize = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: rect.width,
      height: rect.height,
      left: rect.left,
      top: rect.top,
    };
    try {
      inspectorResizeHandle.setPointerCapture(event.pointerId);
    } catch {
      inspectorWindowResize = null;
    }
  });
  inspectorResizeHandle.addEventListener("keydown", (event) => {
    if (
      panelPreferences.inspectorDocked ||
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    )
      return;
    event.preventDefault();
    const rect = $("#inspector").getBoundingClientRect();
    const step = event.shiftKey ? 50 : 16;
    const width =
      rect.width +
      (event.key === "ArrowLeft"
        ? -step
        : event.key === "ArrowRight"
          ? step
          : 0);
    const height =
      rect.height +
      (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0);
    applyFloatingInspectorGeometry(
      { left: rect.left, top: rect.top, width, height },
      true,
    );
  });
  document.addEventListener("pointermove", (event) => {
    if (panelResizeDrag && event.pointerId === panelResizeDrag.pointerId) {
      const panel = panelResizeDrag.panel;
      const delta = event.clientX - panelResizeDrag.startX;
      const widthDelta = panel === "sidebar" ? delta : -delta;
      const key = panel === "sidebar" ? "sidebarWidth" : "inspectorWidth";
      const maximum = Math.min(440, Math.max(260, window.innerWidth * 0.42));
      panelPreferences[key] = Math.max(
        210,
        Math.min(maximum, panelResizeDrag.width + widthDelta),
      );
      applyPanelPreferences();
    }
    if (
      inspectorWindowDrag &&
      event.pointerId === inspectorWindowDrag.pointerId
    ) {
      panelPreferences.inspectorFloatUserPositioned = true;
      applyFloatingInspectorGeometry({
        left:
          inspectorWindowDrag.left + event.clientX - inspectorWindowDrag.startX,
        top:
          inspectorWindowDrag.top + event.clientY - inspectorWindowDrag.startY,
        width: inspectorWindowDrag.width,
        height: inspectorWindowDrag.height,
      });
    }
    if (
      inspectorWindowResize &&
      event.pointerId === inspectorWindowResize.pointerId
    ) {
      applyFloatingInspectorGeometry({
        left: inspectorWindowResize.left,
        top: inspectorWindowResize.top,
        width:
          inspectorWindowResize.width +
          event.clientX -
          inspectorWindowResize.startX,
        height:
          inspectorWindowResize.height +
          event.clientY -
          inspectorWindowResize.startY,
      });
    }
  });
  document.addEventListener("pointerup", (event) => {
    if (panelResizeDrag && event.pointerId === panelResizeDrag.pointerId) {
      panelResizeDrag = null;
      persistPanelPreferences();
    }
    if (
      inspectorWindowDrag &&
      event.pointerId === inspectorWindowDrag.pointerId
    ) {
      inspectorWindowDrag = null;
      persistPanelPreferences();
    }
    if (
      inspectorWindowResize &&
      event.pointerId === inspectorWindowResize.pointerId
    ) {
      inspectorWindowResize = null;
      persistPanelPreferences();
    }
  });
  document.addEventListener("pointercancel", (event) => {
    if (panelResizeDrag?.pointerId === event.pointerId) panelResizeDrag = null;
    if (inspectorWindowDrag?.pointerId === event.pointerId)
      inspectorWindowDrag = null;
    if (inspectorWindowResize?.pointerId === event.pointerId)
      inspectorWindowResize = null;
    persistPanelPreferences();
  });
  window.addEventListener("resize", () => {
    scheduleViewportRender();
    const inspector = $("#inspector");
    if (
      panelPreferences.inspectorDocked ||
      !inspector.classList.contains("open")
    )
      return;
    const rect = inspector.getBoundingClientRect();
    applyFloatingInspectorGeometry(
      {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      },
      true,
    );
  });
  if ("ResizeObserver" in window)
    new ResizeObserver(scheduleViewportRender).observe(canvas);

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (!button || button.disabled) return;
    event.preventDefault();
    addNode(button.dataset.add);
  });
  $("#dismiss-welcome").addEventListener("click", () => {
    welcomeDismissed = true;
    try {
      localStorage.setItem(WELCOME_DISMISSED_KEY, "true");
    } catch {
      // Keep the dismissal active for this page session.
    }
    render();
  });
  $("#show-welcome-button").addEventListener("click", () => {
    welcomeDismissed = false;
    try {
      localStorage.removeItem(WELCOME_DISMISSED_KEY);
    } catch {
      // The welcome card can still be shown for this page session.
    }
    render();
  });
  $$(".view-button").forEach((button) =>
    button.addEventListener("click", () => {
      activeView = button.dataset.view;
      render();
    }),
  );
  $("#connect-button").addEventListener("click", startConnect);
  $("#layout-button").addEventListener("click", autoLayout);
  $("#reset-view-button").addEventListener("click", () => {
    doc.viewport = { x: 0, y: 0, zoom: 1 };
    render();
    saveSoon();
  });
  $("#zoom-in").addEventListener("click", () =>
    setZoom(doc.viewport.zoom * 1.15),
  );
  $("#zoom-out").addEventListener("click", () =>
    setZoom(doc.viewport.zoom / 1.15),
  );
  function closeInspector() {
    setSelection([]);
    $("#inspector").classList.remove("open");
    render();
  }
  $("#close-inspector").addEventListener("click", closeInspector);
  $("#inspector-float-close").addEventListener("click", closeInspector);
  $("#delete-node").addEventListener("click", deleteSelected);
  $("#group-selected-button").addEventListener("click", groupSelected);
  $("#group-layout-button").addEventListener("click", () => autoLayoutGroup());
  $("#pin-selected-button").addEventListener("click", toggleSelectedPin);
  $("#inspector-connect").addEventListener("click", () => {
    if (selectedId) startConnectFrom(selectedId);
  });
  $("#connection-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-edge]");
    if (!button) return;
    const edgeId = button.dataset.removeEdge;
    if (!doc.edges.some((edge) => edge.id === edgeId)) return;
    pushUndo();
    doc.edges = doc.edges.filter((edge) => edge.id !== edgeId);
    saveSoon();
    render();
    showToast(t("connection.removed"));
  });
  let inspectorEditSnapshot = null;
  let inspectorEditTarget = null;
  $("#node-form").addEventListener("focusin", (event) => {
    if (event.target.matches("input, textarea, select")) {
      inspectorEditTarget = event.target;
      inspectorEditSnapshot = JSON.stringify(doc);
    }
  });
  $("#node-form").addEventListener("focusout", (event) => {
    if (event.target === inspectorEditTarget) {
      inspectorEditTarget = null;
      inspectorEditSnapshot = null;
    }
  });
  function rememberInspectorUndo() {
    if (!inspectorEditSnapshot) return;
    undoStack.push(inspectorEditSnapshot);
    if (undoStack.length > 30) undoStack.shift();
    inspectorEditSnapshot = null;
  }
  function saveInspectorField(event) {
    if (storageReadOnly) return;
    const target = event.target;
    if (target.id?.startsWith("datetime-")) return;
    const node = getNode(selectedId);
    if (!node || !target.matches("input, textarea, select")) return;
    if (target.id === "shortcut-targets") {
      $("#shortcut-target-add").disabled = !target.value;
      return;
    }
    const textField = target.matches(
      "#node-title, #node-content, #script-code, #node-url, #media-url, #script-language, #chart-data, #node-shortcut-id, #datetime-value, [data-todo-text], [data-todo-child-text], [data-subtask-text]",
    );
    if (target.id === "media-url" && event.type === "input") return;
    if (event.type === "input" && !textField) return;
    if (
      event.type === "change" &&
      textField &&
      target.tagName !== "SELECT" &&
      target.type !== "checkbox" &&
      target.id !== "media-url"
    )
      return;
    rememberInspectorUndo();
    if (target.id === "node-title") {
      node.title = target.value;
      $("#inspector-title").textContent = node.title || t("node.edit");
    } else if (target.id === "node-content") {
      node.content = target.value;
      node.description = target.value;
    } else if (target.id === "script-code") {
      node.content = target.value;
      updateCodeHighlight();
    } else if (target.id === "node-url") {
      node.url = target.value;
    } else if (target.id === "media-url") {
      node.mediaUrl = target.value;
      updateNodeCanvasPreview(node);
    } else if (target.id === "media-kind") {
      node.mediaKind = ["image", "video", "audio", "link", "embed"].includes(
        target.value,
      )
        ? target.value
        : "image";
      updateNodeCanvasPreview(node);
    } else if (target.id === "script-language") {
      node.language = target.value;
      lastScriptLanguage = target.value;
      persistScriptLanguagePreference(lastScriptLanguage);
      updateCodeHighlight();
    } else if (target.id === "node-shortcut-id") {
      const value = target.value.trim();
      if (
        !/^[A-Za-z0-9_-]{0,80}$/.test(value) ||
        doc.nodes.some(
          (candidate) =>
            candidate.id !== node.id && value && candidate.shortcutId === value,
        )
      )
        return;
      node.shortcutId = value;
    } else if (target.id === "chart-type") {
      node.chart ||= { type: "bar", data: [] };
      node.chart.type = ["pie", "bar", "line"].includes(target.value)
        ? target.value
        : "bar";
    } else if (target.id === "chart-data") {
      const chartData = parseChartData(target.value);
      if (!chartData) return;
      node.chart ||= { type: "bar", data: [] };
      node.chart.data = chartData;
    } else if (target.dataset.todoText) {
      const item = node.items.find(
        (entry) => entry.id === target.dataset.todoText,
      );
      if (item) item.text = target.value;
    } else if (target.dataset.todoComplete) {
      const item = node.items.find(
        (entry) => entry.id === target.dataset.todoComplete,
      );
      if (item) {
        item.completed = target.checked;
        (item.children || []).forEach((child) => {
          child.completed = target.checked;
        });
      }
      target
        .closest(".todo-editor-row")
        ?.classList.toggle("completed", target.checked);
    } else if (
      target.dataset.todoChildText ||
      target.dataset.todoChildComplete
    ) {
      const childId =
        target.dataset.todoChildText || target.dataset.todoChildComplete;
      const owner = node.items.find((entry) =>
        entry.children?.some((child) => child.id === childId),
      );
      const child = owner?.children.find((entry) => entry.id === childId);
      if (child) {
        if (target.dataset.todoChildText) child.text = target.value;
        else {
          child.completed = target.checked;
          owner.completed =
            owner.children.length > 0 &&
            owner.children.every((entry) => entry.completed);
        }
      }
      target
        .closest(".todo-editor-row")
        ?.classList.toggle("completed", Boolean(child?.completed));
    } else if (target.dataset.subtaskText) {
      const item = node.subtasks.find(
        (entry) => entry.id === target.dataset.subtaskText,
      );
      if (item) item.text = target.value;
    } else if (target.dataset.subtaskComplete) {
      const item = node.subtasks.find(
        (entry) => entry.id === target.dataset.subtaskComplete,
      );
      if (item) item.completed = target.checked;
      target
        .closest(".todo-editor-row")
        ?.classList.toggle("completed", target.checked);
    } else if (target.id === "node-done") {
      node.completedAt = target.checked ? node.completedAt || now() : null;
    } else if (target.id === "node-pinned") {
      node.pinned = target.checked;
    } else if (target.id === "node-collapsed") {
      node.collapsed = target.checked;
    }
    node.updatedAt = now();
    saveSoon();
    if (
      ["node-done", "node-pinned", "node-collapsed"].includes(target.id) ||
      target.dataset.todoComplete ||
      target.dataset.todoChildComplete ||
      target.dataset.subtaskComplete
    ) {
      renderTodoEditor(node);
      render();
    } else updateNodeCanvasPreview(node);
  }
  function saveDatetimeControl(event) {
    const target = event.target;
    if (storageReadOnly || !target.id?.startsWith("datetime-")) return;
    const node = getNode(selectedId);
    if (node?.type !== "datetime") return;
    rememberInspectorUndo();
    if (target.id === "datetime-source") {
      node.datetimeMode = target.value === "custom" ? "custom" : "current";
      if (node.datetimeMode === "custom" && !$("#datetime-value").value)
        $("#datetime-value").value = toLocalDateTimeValue(new Date());
      node.datetimeValue = $("#datetime-value").value;
      $("#datetime-value").disabled = node.datetimeMode !== "custom";
    } else if (target.id === "datetime-value") {
      node.datetimeValue = target.value;
    } else if (target.id === "datetime-format") {
      node.dateFormat = target.value;
    } else if (target.id === "datetime-time-format") {
      node.timeFormat = target.value === "12" ? "12" : "24";
    } else if (target.id === "datetime-show-date") {
      if (!target.checked && !$("#datetime-show-time").checked)
        $("#datetime-show-time").checked = true;
      node.showDate = target.checked;
      node.showTime = $("#datetime-show-time").checked;
    } else if (target.id === "datetime-show-time") {
      if (!target.checked && !$("#datetime-show-date").checked)
        $("#datetime-show-date").checked = true;
      node.showTime = target.checked;
      node.showDate = $("#datetime-show-date").checked;
    } else {
      return;
    }
    node.updatedAt = now();
    saveSoon();
    updateNodeCanvasPreview(node);
  }
  $("#node-form").addEventListener("input", saveInspectorField);
  $("#node-form").addEventListener("change", saveInspectorField);
  $("#datetime-options").addEventListener("change", saveDatetimeControl, true);
  $("#datetime-options").addEventListener("input", saveDatetimeControl, true);
  $("#script-code").addEventListener("scroll", updateCodeHighlight);
  $("#script-code").addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    indentCodeSelection(event.target, event.shiftKey);
  });
  $("#todo-items-editor").addEventListener("click", (event) => {
    handleTodoEditorAction(event);
    handleTodoChildAction(event);
  });
  $("#task-subtasks-editor").addEventListener("click", handleTaskSubtaskAction);
  $("#todo-add-item").addEventListener("click", () => {
    const node = getNode(selectedId);
    if (node?.type !== "todo") return;
    pushUndo();
    node.items ||= [];
    node.items.push({ id: uid("item"), text: "", completed: false });
    node.updatedAt = now();
    saveSoon();
    renderTodoEditor(node);
    updateNodeCanvasPreview(node);
    $("[data-todo-text]", $("#todo-items-editor"))?.focus();
  });
  $("#task-add-subtask").addEventListener("click", () => {
    const node = getNode(selectedId);
    if (node?.type !== "task") return;
    pushUndo();
    node.subtasks ||= [];
    node.subtasks.push({ id: uid("subtask"), text: "", completed: false });
    node.updatedAt = now();
    saveSoon();
    renderTaskSubtasksEditor(node);
    updateNodeCanvasPreview(node);
    $(`[data-subtask-text]`, $("#task-subtasks-editor"))?.focus();
  });
  $("#shortcut-target-add").addEventListener("click", () => {
    const node = getNode(selectedId);
    const targetId = $("#shortcut-targets").value;
    if (
      node?.type !== "shortcut" ||
      !targetId ||
      targetId === node.id ||
      !getNode(targetId) ||
      (node.shortcutTargets || []).includes(targetId)
    )
      return;
    pushUndo();
    node.shortcutTargets ||= [];
    node.shortcutTargets.push(targetId);
    node.updatedAt = now();
    saveSoon();
    populateShortcutTargetOptions(node);
    renderShortcutTargetsEditor(node);
    updateNodeCanvasPreview(node);
  });
  $("#shortcut-target-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-shortcut-target]");
    const node = getNode(selectedId);
    if (!button || node?.type !== "shortcut") return;
    pushUndo();
    node.shortcutTargets = (node.shortcutTargets || []).filter(
      (id) => id !== button.dataset.removeShortcutTarget,
    );
    node.updatedAt = now();
    saveSoon();
    populateShortcutTargetOptions(node);
    renderShortcutTargetsEditor(node);
    updateNodeCanvasPreview(node);
  });
  $("#node-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const node = getNode(selectedId);
    if (!node) return;
    const referenceUrl =
      node.type === "reference"
        ? safeReferenceUrl($("#node-url").value)
        : node.url || "";
    if (referenceUrl === null) {
      showToast(t("node.reference.invalidUrl"));
      return;
    }
    const mediaUrl =
      node.type === "media"
        ? safeReferenceUrl($("#media-url").value)
        : node.mediaUrl || "";
    if (mediaUrl === null) {
      showToast(t("media.invalidUrl"));
      return;
    }
    node.title = $("#node-title").value.trim() || "Sem título";
    node.content =
      node.type === "script"
        ? $("#script-code").value
        : $("#node-content").value;
    if (node.type !== "script") node.description = node.content;
    node.url = referenceUrl;
    node.mediaUrl = mediaUrl;
    node.mediaKind = ["image", "video", "audio", "link", "embed"].includes(
      $("#media-kind").value,
    )
      ? $("#media-kind").value
      : "image";
    if (node.type === "datetime") {
      node.datetimeMode =
        $("#datetime-source").value === "custom" ? "custom" : "current";
      node.datetimeValue = $("#datetime-value").value;
      node.dateFormat = $("#datetime-format").value;
      node.showDate =
        $("#datetime-show-date").checked || !$("#datetime-show-time").checked;
      node.showTime =
        $("#datetime-show-time").checked || !$("#datetime-show-date").checked;
      node.timeFormat = $("#datetime-time-format").value === "12" ? "12" : "24";
    }
    node.contactEntries = readContactEditor().map((entry) => ({
      ...entry,
      url: safeReferenceUrl(entry.url) || entry.url,
    }));
    node.language = $("#script-language").value;
    if (node.type === "script") {
      lastScriptLanguage = node.language;
      persistScriptLanguagePreference(lastScriptLanguage);
    }
    const shortcutId = $("#node-shortcut-id").value.trim();
    if (
      !/^[A-Za-z0-9_-]{0,80}$/.test(shortcutId) ||
      doc.nodes.some(
        (candidate) =>
          candidate.id !== node.id &&
          shortcutId &&
          candidate.shortcutId === shortcutId,
      )
    ) {
      showToast(t("shortcut.idInvalid"));
      return;
    }
    node.shortcutId = shortcutId;
    node.pinned = $("#node-pinned").checked;
    node.collapsed = node.type === "group" && $("#node-collapsed").checked;
    node.updatedAt = now();
    if (node.type === "task")
      node.completedAt = $("#node-done").checked
        ? node.completedAt || now()
        : null;
    saveSoon();
    render();
    showToast(t("node.updated"));
  });
  $("#node-color-options").addEventListener("click", (event) => {
    const button = event.target.closest("[data-node-color]");
    if (
      !button ||
      !NODE_COLOR_CHOICES.some(
        (item) => item.value === button.dataset.nodeColor,
      )
    )
      return;
    applyNodeStyleToSelection((node) => {
      node.accentColor = button.dataset.nodeColor;
    });
  });
  $("#node-icon-options").addEventListener("click", (event) => {
    const button = event.target.closest("[data-node-icon]");
    if (
      !button ||
      !NODE_ICON_CHOICES.some((item) => item.icon === button.dataset.nodeIcon)
    )
      return;
    applyNodeStyleToSelection((node) => {
      node.icon = button.dataset.nodeIcon;
    });
  });
  $("#workspace-name").addEventListener("input", (event) => {
    doc.meta.workspace = event.target.value || "Meu projeto";
    saveSoon();
  });
  function renderPaletteOptions() {
    const container = $("#palette-options");
    container.replaceChildren();
    palettesForSkin(themeState.skin).forEach((palette) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "palette-option";
      button.dataset.palette = palette.key;
      button.setAttribute(
        "aria-pressed",
        String(themeState.palette === palette.key),
      );
      button.setAttribute("aria-label", `${palette.name} palette`);
      const swatch = document.createElement("span");
      swatch.className = "palette-swatch";
      swatch.setAttribute("aria-hidden", "true");
      swatch.style.setProperty("--palette-choice-swatch", palette.swatch);
      const label = document.createElement("span");
      label.className = "palette-name";
      label.textContent = palette.name;
      button.append(swatch, label);
      container.appendChild(button);
    });
  }
  function copySkinPreferences(preferences) {
    return Object.fromEntries(
      Object.entries(preferences).map(([skin, preference]) => [
        skin,
        { ...preference },
      ]),
    );
  }
  function restoreSettingsPreview() {
    if (!themeBeforeSettings) return;
    themeState = normalizeThemeState(themeBeforeSettings);
    skinPreferences = copySkinPreferences(skinPreferencesBeforeSettings || {});
    $("#skin-setting").value = themeState.skin;
    $("#appearance-setting").value = themeState.mode;
    applyThemeState(themeState, { persist: false });
    renderPaletteOptions();
    themeBeforeSettings = null;
    skinPreferencesBeforeSettings = null;
  }
  function previewTheme(input, { refreshPalettes = false } = {}) {
    const requestedTheme = normalizeThemeState(input);
    const previousSkin = themeState.skin;
    if (requestedTheme.skin !== previousSkin) {
      skinPreferences[previousSkin] = {
        mode: themeState.mode,
        palette: themeState.palette,
      };
      const remembered = skinPreferences[requestedTheme.skin] || {
        mode: "dark",
        palette: "a",
      };
      themeState = normalizeThemeState({ ...requestedTheme, ...remembered });
    } else {
      themeState = requestedTheme;
    }
    skinPreferences[themeState.skin] = {
      mode: themeState.mode,
      palette: themeState.palette,
    };
    $("#skin-setting").value = themeState.skin;
    $("#appearance-setting").value = themeState.mode;
    applyThemeState(themeState, { persist: false });
    if (refreshPalettes || previousSkin !== themeState.skin) {
      renderPaletteOptions();
    } else {
      $$(".palette-option").forEach((button) => {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.palette === themeState.palette),
        );
      });
    }
  }
  function updateSnapToggle() {
    const button = $("#snap-toggle");
    if (!button) return;
    const enabled = Boolean(doc.settings?.snapToGrid);
    button.setAttribute("aria-pressed", String(enabled));
    button.classList.toggle("active", enabled);
    button.title = `${t("settings.snapDescription")} · Ctrl+U`;
  }
  function toggleSnap() {
    doc.settings.snapToGrid = !doc.settings.snapToGrid;
    updateSnapToggle();
    saveSoon();
  }
  $("#snap-toggle").title = `${t("settings.snapDescription")} · Ctrl+U`;
  $("#snap-toggle").addEventListener("click", toggleSnap);
  $("#about-button").addEventListener("click", () => {
    $("#about-dialog").showModal();
  });
  $("#about-close").addEventListener("click", () => $("#about-dialog").close());
  $("#about-done").addEventListener("click", () => $("#about-dialog").close());
  $(".about-tabs").addEventListener("click", (event) => {
    const b = event.target.closest("[data-about-tab]");
    if (!b) return;
    $$("[data-about-tab]").forEach((tab) => {
      const active = tab === b;
      tab.setAttribute("aria-selected", String(active));
      $(`#about-panel-${tab.dataset.aboutTab}`).hidden = !active;
    });
  });
  $("#settings-button").addEventListener("click", () => {
    themeBeforeSettings = { ...themeState };
    skinPreferencesBeforeSettings = copySkinPreferences(skinPreferences);
    $("#skin-setting").value = themeState.skin;
    $("#appearance-setting").value = themeState.mode;
    $("#grid-setting").value = doc.settings.grid || "dots";
    $("#snap-setting").checked = Boolean(doc.settings.snapToGrid);
    $("#zoom-limit-setting").value = doc.settings.zoomMax || 1.8;
    $("#connection-curve-setting").value = connectionPreferences().curve;
    $("#connection-line-setting").value = connectionPreferences().line;
    renderPaletteOptions();
    $("#settings-dialog").showModal();
  });
  $("#skin-setting").addEventListener("change", (event) => {
    previewTheme(
      { ...themeState, skin: event.target.value },
      { refreshPalettes: true },
    );
  });
  $("#appearance-setting").addEventListener("change", (event) => {
    previewTheme({ ...themeState, mode: event.target.value });
  });
  $("#palette-options").addEventListener("click", (event) => {
    const button = event.target.closest("[data-palette]");
    if (!button) return;
    previewTheme({ ...themeState, palette: button.dataset.palette });
  });
  $("#settings-language").addEventListener("change", (event) => {
    locale = event.target.value;
    persistLocalePreference(locale);
    loadLocale();
  });
  $("#language-select").addEventListener("change", (event) => {
    locale = event.target.value;
    persistLocalePreference(locale);
    loadLocale();
  });
  $("#settings-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") {
      restoreSettingsPreview();
      $("#settings-dialog").close();
      return;
    }
    doc.settings.theme = themeState.mode;
    doc.settings.grid = $("#grid-setting").value;
    doc.settings.snapToGrid = $("#snap-setting").checked;
    updateSnapToggle();
    doc.settings.zoomMax = Number($("#zoom-limit-setting").value) || 1.8;
    doc.settings.connectionCurve = $("#connection-curve-setting").value;
    doc.settings.connectionLine = $("#connection-line-setting").value;
    canvas.dataset.grid = doc.settings.grid;
    persistSkinPreferences(skinPreferences);
    applyThemeState(themeState, { persist: true });
    themeBeforeSettings = null;
    skinPreferencesBeforeSettings = null;
    saveSoon();
    render();
    $("#settings-dialog").close();
  });
  $("#settings-dialog").addEventListener("cancel", restoreSettingsPreview);
  function activateExportTab(name) {
    $$("[data-export-tab]").forEach((button) => {
      const selected = button.dataset.exportTab === name;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", String(selected));
      $(`#export-panel-${button.dataset.exportTab}`).hidden = !selected;
    });
  }
  $("#export-button").addEventListener("click", () => {
    activateExportTab("json");
    $("#export-dialog").showModal();
  });
  $(".export-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-export-tab]");
    if (button) activateExportTab(button.dataset.exportTab);
  });
  $("#export-close").addEventListener("click", () =>
    $("#export-dialog").close(),
  );
  function projectExportKey() {
    return $("#export-project-format").value;
  }
  function updateProjectTargetNameVisibility() {
    const key = projectExportKey();
    for (const format of ["json", "png-project", "html"]) {
      const element = $(`#export-target-name-${format}`);
      if (element) element.hidden = format !== key;
    }
  }
  function exportProjectSelection(overwrite = false) {
    const key = projectExportKey();
    if (key === "html") {
      const action = () => downloadProjectLauncher(doc, { targetKey: key, overwrite });
      if (overwrite) return overwriteExport(key, action);
      $("#export-dialog").close();
      return action().catch((error) => showToast(error.message));
    }
    if (key === "png-project") {
      const action = () => exportCanvasImage({ format: "png", projectMetadata: true, targetKey: key, overwrite });
      if (overwrite) return overwriteExport(key, action);
      $("#export-dialog").close();
      return action().catch((error) => showToast(error.message));
    }
    return saveManualBackup(key, { overwrite });
  }
  $("#export-project-download").addEventListener("click", () => exportProjectSelection(false));
  $("#export-overwrite-project").addEventListener("click", () => exportProjectSelection(true));
  $("#export-select-overwrite-project").addEventListener("click", () => selectExportTarget(projectExportKey()));
  $("#export-project-format").addEventListener("change", () => {
    exportTargetHandles.delete("json");
    exportTargetHandles.delete("png-project");
    exportTargetHandles.delete("html");
    $("#export-target-name-json").textContent = t("export.noFileSelected");
    $("#export-target-name-png-project").textContent = t("export.noFileSelected");
    $("#export-target-name-html").textContent = t("export.noFileSelected");
    updateProjectTargetNameVisibility();
  });
  $("#export-link-button").addEventListener("click", () =>
    copyProjectShareLink(doc),
  );
  $("#export-markdown-button").addEventListener("click", () =>
    exportMarkdown({ overwrite: false }).catch((error) => showToast(error.message)),
  );
  $("#export-overwrite-markdown").addEventListener("click", () =>
    overwriteExport("markdown", () => exportMarkdown({ overwrite: true })),
  );
  $("#export-image-download").addEventListener("click", () => {
    const dialog = $("#export-dialog");
    const options = {
      hideNextUp: $("#export-hide-next").checked,
      hideBlocked: $("#export-hide-blocked").checked,
      hideDone: $("#export-hide-done").checked,
      format: $("#export-image-format").value,
      targetKey: "image", overwrite: false,
    };
    dialog.close();
    exportCanvasImage(options).catch((error) => showToast(error.message));
  });
  $("#export-overwrite-image").addEventListener("click", () => overwriteExport("image", () => {
    const options = { hideNextUp: $("#export-hide-next").checked, hideBlocked: $("#export-hide-blocked").checked, hideDone: $("#export-hide-done").checked, format: $("#export-image-format").value, targetKey: "image", overwrite: true };
    return exportCanvasImage(options);
  }));
  initializeExportDestinations();
  $("#banner-export").addEventListener("click", () => saveManualBackup("json"));
  $("#banner-close").addEventListener(
    "click",
    () => ($("#blocking-banner").hidden = true),
  );
  function bytesToBase64Url(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
  }
  function bytesFromBase64Url(value) {
    let encoded = value.replace(/-/g, "+").replace(/_/g, "/");
    encoded += "=".repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  async function compressJsonText(text) {
    try { return await deflateBytes(new TextEncoder().encode(text)); } catch { return null; }
  }
  async function decompressJsonBytes(bytes) {
    return new TextDecoder().decode(await inflateBytes(bytes));
  }
  function bytesToBase64(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return btoa(binary);
  }
  function bytesFromBase64(value) {
    if (typeof value !== "string" || value.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value))
      throw new Error(t("import.pngMetadataInvalid"));
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }
  let pngCrcTable = null;
  function pngCrc32(bytes) {
    if (!pngCrcTable) {
      pngCrcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let value = n;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        pngCrcTable[n] = value >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (const byte of bytes) crc = pngCrcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
  function pngChunk(type, data) {
    const typeBytes = new TextEncoder().encode(type);
    const result = new Uint8Array(12 + data.length);
    const view = new DataView(result.buffer);
    view.setUint32(0, data.length);
    result.set(typeBytes, 4);
    result.set(data, 8);
    const crcInput = new Uint8Array(4 + data.length);
    crcInput.set(typeBytes);
    crcInput.set(data, 4);
    view.setUint32(8 + data.length, pngCrc32(crcInput));
    return result;
  }
  function parsePngChunks(bytes) {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 20 || signature.some((value, index) => bytes[index] !== value))
      throw new Error(t("import.pngMetadataInvalid"));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [];
    let offset = 8;
    let foundEnd = false;
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset);
      const end = offset + 12 + length;
      if (end > bytes.length || end < offset) throw new Error(t("import.pngMetadataInvalid"));
      const type = new TextDecoder("ascii").decode(bytes.subarray(offset + 4, offset + 8));
      chunks.push({ type, offset, length, dataStart: offset + 8, end });
      offset = end;
      if (type === "IEND") { foundEnd = true; break; }
    }
    if (!foundEnd || offset !== bytes.length) throw new Error(t("import.pngMetadataInvalid"));
    return chunks;
  }
  async function decompressProjectBytes(compressed) {
    if (typeof DecompressionStream !== "function") throw new Error(t("export.pngUnsupported"));
    const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > PNG_MAX_JSON_BYTES) { await reader.cancel(); throw new Error(t("export.pngTooLarge")); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  }
  function findProjectMetadata(bytes, chunks) {
    let metadata = null;
    for (const chunk of chunks) {
      if (chunk.type !== "iTXt") continue;
      const data = bytes.subarray(chunk.dataStart, chunk.end - 4);
      const typeAndData = bytes.subarray(chunk.offset + 4, chunk.end - 4);
      const expectedCrc = new DataView(bytes.buffer, bytes.byteOffset + chunk.end - 4, 4).getUint32(0);
      const keywordEnd = data.indexOf(0);
      if (keywordEnd < 0 || new TextDecoder().decode(data.subarray(0, keywordEnd)) !== PNG_METADATA_KEYWORD) continue;
      if (pngCrc32(typeAndData) !== expectedCrc) throw new Error(t("import.pngMetadataInvalid"));
      if (metadata) throw new Error(t("import.pngMetadataInvalid"));
      let cursor = keywordEnd + 1;
      if (cursor + 2 > data.length || data[cursor] !== 0 || data[cursor + 1] !== 0)
        throw new Error(t("import.pngMetadataInvalid"));
      cursor += 2;
      const languageEnd = data.indexOf(0, cursor);
      if (languageEnd < 0) throw new Error(t("import.pngMetadataInvalid"));
      cursor = languageEnd + 1;
      const translatedEnd = data.indexOf(0, cursor);
      if (translatedEnd < 0) throw new Error(t("import.pngMetadataInvalid"));
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(translatedEnd + 1));
      if (text.length > PNG_MAX_METADATA_BYTES) throw new Error(t("export.pngTooLarge"));
      metadata = text;
    }
    return metadata;
  }
  async function projectFromPng(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks = parsePngChunks(bytes);
    const encoded = findProjectMetadata(bytes, chunks);
    if (encoded === null) {
      if (bytes.byteLength > PNG_MAX_IMAGE_IMPORT_BYTES) throw new Error(t("export.pngTooLarge"));
      return { __projectiumPngImage: true, filename: file.name, dataUrl: `data:image/png;base64,${bytesToBase64(bytes)}` };
    }
    if (!encoded.startsWith(PNG_METADATA_PREFIX)) throw new Error(t("import.pngMetadataInvalid"));
    const compressed = bytesFromBase64(encoded.slice(PNG_METADATA_PREFIX.length));
    if (compressed.byteLength > PNG_MAX_METADATA_BYTES) throw new Error(t("export.pngTooLarge"));
    const jsonBytes = await decompressProjectBytes(compressed);
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(jsonBytes));
    const checked = validateDocument(parsed, { allowOlder: true });
    if (!checked.ok) throw new Error(checked.message);
    return normalizeDocument(parsed);
  }
  function makeImportedPngNode(dataUrl, filename, position = { x: 80, y: 80 }) {
    const title = String(filename || "Imported PNG").replace(/\.png$/i, "").slice(0, 160) || "Imported PNG";
    const size = nodeDimensions("media");
    return {
      id: uid("node"), type: "media", category: categoryForType("media"),
      title, description: "", content: "", icon: iconForType("media"), accentColor: "",
      width: size.width, height: size.height, x: position.x, y: position.y,
      url: "", mediaUrl: "", mediaKind: "image", mediaData: dataUrl,
      pinned: false, collapsed: false, parentGroupId: null, zIndex: doc.nodes.length,
      createdAt: now(), updatedAt: now(), fields: {}, ports: { inputs: [], outputs: [] },
    };
  }
  async function addProjectMetadataToPng(pngBlob) {
    if (typeof CompressionStream !== "function") throw new Error(t("export.pngUnsupported"));
    const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
    if (jsonBytes.byteLength > PNG_MAX_JSON_BYTES) throw new Error(t("export.pngTooLarge"));
    const compressed = new Uint8Array(await new Response(new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const base64 = bytesToBase64(compressed);
    const text = new TextEncoder().encode(`${PNG_METADATA_PREFIX}${base64}`);
    const keyword = new TextEncoder().encode(PNG_METADATA_KEYWORD);
    const payload = new Uint8Array(keyword.length + 5 + text.length);
    payload.set(keyword, 0);
    payload[keyword.length] = 0;
    payload[keyword.length + 1] = 0;
    payload[keyword.length + 2] = 0;
    payload[keyword.length + 3] = 0;
    payload[keyword.length + 4] = 0;
    payload.set(text, keyword.length + 5);
    if (payload.length > PNG_MAX_METADATA_BYTES) throw new Error(t("export.pngTooLarge"));
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    const chunks = parsePngChunks(pngBytes);
    const iend = chunks.find((chunk) => chunk.type === "IEND");
    if (!iend) throw new Error(t("export.pngTooLarge"));
    const metadataChunk = pngChunk("iTXt", payload);
    const output = new Uint8Array(pngBytes.length + metadataChunk.length);
    output.set(pngBytes.subarray(0, iend.offset));
    output.set(metadataChunk, iend.offset);
    output.set(pngBytes.subarray(iend.offset), iend.offset + metadataChunk.length);
    return new Blob([output], { type: "image/png" });
  }
  async function selectExportTarget(key) {
    const config = {
      json: ["application/zlib", ".deflate"], html: ["text/html", ".html"], image: ["image/png", ".png"],
      "png-project": ["image/png", ".png"], markdown: ["text/markdown", ".md"],
    }[key];
    if (!config || typeof window.showOpenFilePicker !== "function") {
      showToast(t("export.targetUnavailable")); return;
    }
    try {
      const format = key === "image" ? $("#export-image-format").value : null;
      const mime = format === "svg" ? "image/svg+xml" : format === "jpg" ? "image/jpeg" : config[0];
      const extension = format === "jpg" ? ".jpg" : format ? `.${format}` : config[1];
      const [handle] = await window.showOpenFilePicker({ multiple: false, types: [{ description: "Existing Projectium export", accept: { [mime]: [extension] } }] });
      exportTargetHandles.set(key, handle);
      const name = $(`#export-target-name-${key}`);
      if (name) name.textContent = handle.name;
      updateProjectTargetNameVisibility();
    } catch (error) {
      if (error.name !== "AbortError") showToast(error.message || t("export.targetUnavailable"));
    }
  }
  async function overwriteExport(key, action) {
    if (!exportTargetHandles.has(key)) {
      showToast("Select an existing file before overwriting.");
      return;
    }
    try {
      $("#export-dialog").close();
      await action();
    } catch (error) {
      showToast(error.message || t("export.targetUnavailable"));
    } finally {
      exportTargetHandles.delete(key);
      const name = $(`#export-target-name-${key}`);
      if (name) name.textContent = t("export.noFileSelected");
    }
  }
  function initializeExportDestinations() {
    const targets = [
      ["json", "json", "application/zlib", ".json.deflate"],
      ["html", "html", "text/html", ".html"],
      ["image", "image", "image/png", ".png"],
      ["png-project", "png-project", "image/png", ".png"],
      ["markdown", "markdown", "text/markdown", ".md"],
    ];
    for (const [key, id, mime, extension] of targets) {
      const overwriteButton = $(`#export-overwrite-${id}`);
      const selectButton = $(`#export-select-overwrite-${id}`);
      if (!overwriteButton || !selectButton) continue;
      selectButton.addEventListener("click", () => selectExportTarget(key));
      if (typeof window.showOpenFilePicker !== "function") { selectButton.disabled = true; overwriteButton.disabled = true; }
    }
  }
  async function saveExportBlob(blob, filename, targetKey, { overwrite = false } = {}) {
    const handle = overwrite ? exportTargetHandles.get(targetKey) : null;
    if (handle) {
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      showToast(t("export.targetSaved").replace("{file}", handle.name));
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function downloadProjectJson(text, filename, targetKey = null, options = {}) {
    const compressed = await compressJsonText(text);
    const file = compressed
      ? new Blob([compressed], { type: "application/zlib" })
      : new Blob([text], { type: "application/json" });
    const name = compressed ? `${filename}.deflate` : filename;
    await saveExportBlob(file, name, targetKey, options);
    return Boolean(compressed);
  }
  async function parseProjectFile(file) {
    if (/\.png$/i.test(file.name || "") || file.type === "image/png")
      return projectFromPng(file);
    const isHtml =
      /\.html?$/i.test(file.name || "") || file.type === "text/html";
    const isDeflate = /\.deflate$/i.test(file.name || "") || file.type === "application/zlib";
    const fileText = isDeflate
      ? await decompressJsonBytes(new Uint8Array(await file.arrayBuffer()))
      : await file.text();
    if (!isHtml) {
      const parsed = JSON.parse(fileText);
      const checked = validateDocument(parsed, { allowOlder: true });
      if (!checked.ok) throw new Error(checked.message);
      return normalizeDocument(parsed);
    }
    const htmlDocument = new DOMParser().parseFromString(
      fileText,
      "text/html",
    );
    const generator = htmlDocument.querySelector(
      'meta[name="generator"]',
    )?.content;
    const marker = htmlDocument.querySelector(
      'meta[name="projectium-export"]',
    )?.content;
    const metadataWorkspaceName = htmlDocument.querySelector(
      'meta[name="projectium-workspace"]',
    )?.content;
    const payloadElement = htmlDocument.querySelector(
      'script#projectium-workspace-data[type="application/json"]',
    );
    if (
      generator !== "Projectium" ||
      marker !== "projectium-workspace-v1" ||
      !payloadElement
    )
      throw new Error(t("import.invalidProjectHtml"));
    let payload;
    try {
      const encodedPayload = payloadElement.textContent || "";
      const payloadText = payloadElement.dataset.encoding === "deflate-base64"
        ? await decompressJsonBytes(bytesFromBase64Url(encodedPayload))
        : encodedPayload;
      payload = JSON.parse(payloadText);
    } catch {
      throw new Error(t("import.invalidProjectHtml"));
    }
    if (
      payload?.format !== "projectium-html-export" ||
      payload.version !== 1 ||
      typeof payload.workspaceName !== "string" ||
      !payload.workspaceName.trim() ||
      payload.project?.meta?.workspace !== payload.workspaceName ||
      metadataWorkspaceName !== payload.workspaceName
    ) {
      throw new Error(t("import.invalidProjectHtml"));
    }
    const checked = validateDocument(payload.project, { allowOlder: true });
    if (!checked.ok) throw new Error(checked.message);
    return normalizeDocument(payload.project);
  }
  let stagedImport = null;
  const importDialog = $("#import-dialog");
  function openImportDialog() {
    if (storageReadOnly) { showToast(t("storage.readOnly")); return; }
    $("#import-error").hidden = true;
    if (!importDialog.open) importDialog.showModal();
  }
  function formatImportDate(value) {
    if (!value) return "Not available";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }
  async function stageImportFile(file) {
    if (!file) return;
    stagedImport = null;
    $("#import-confirm").disabled = true;
    $("#import-preview").hidden = true;
    $("#import-error").hidden = true;
    $("#import-file-name").textContent = file.name;
    if (!importDialog.open) importDialog.showModal();
    try {
      const imported = await parseProjectFile(file);
      const isPngImage = Boolean(imported?.__projectiumPngImage);
      stagedImport = { file, document: imported, isPngImage };
      $("#import-mode").disabled = isPngImage;
      if (isPngImage) $("#import-mode").value = "merge";
      const imagePreview = $("#import-image-preview");
      imagePreview.hidden = !isPngImage;
      imagePreview.src = isPngImage ? imported.dataUrl : "";
      $("#import-image-note").hidden = !isPngImage;
      const details = isPngImage ? [
        ["File type", "PNG image without Projectium metadata"],
        ["Import action", "Add as an image node to the current canvas"],
        ["File size", `${(file.size / 1024).toFixed(1)} KiB`],
      ] : [
        ["Workspace", imported.meta?.workspace || "Untitled"],
        ["Last changed", formatImportDate(imported.meta?.updatedAt || file.lastModified)],
        ["File modified", formatImportDate(file.lastModified)],
        ["Revision", imported.meta?.revision ?? imported.revision ?? "Not specified"],
        ["Projectium version", imported.meta?.projectiumVersion || imported.projectiumVersion || imported.meta?.appVersion || "Not specified"],
        ["Document format", `Projectium schema v${imported.version ?? "?"}`],
        ["Nodes", String(imported.nodes.length)],
        ["Connections", String(imported.edges.length)],
      ];
      const dl = $("#import-file-details"); dl.replaceChildren();
      details.forEach(([label, value]) => { const dt=document.createElement("dt"); dt.textContent=label; const dd=document.createElement("dd"); dd.textContent=String(value); dl.append(dt,dd); });
      $("#import-preview").hidden = false;
      $("#import-confirm").disabled = false;
    } catch (error) {
      $("#import-error").textContent = `Could not read this file: ${error.message}`;
      $("#import-error").hidden = false;
    }
  }
  $("#import-button").addEventListener("click", openImportDialog);
  $("#import-select-file").addEventListener("click", () => $("#file-input").click());
  $("#import-dropzone").addEventListener("click", (event) => { if (!event.target.closest("button")) $("#file-input").click(); });
  $("#import-dropzone").addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("#file-input").click(); } });
  ["dragenter","dragover"].forEach((type) => $("#import-dropzone").addEventListener(type, (event) => { event.preventDefault(); $("#import-dropzone").classList.add("dragover"); }));
  ["dragleave","dragend"].forEach((type) => $("#import-dropzone").addEventListener(type, () => $("#import-dropzone").classList.remove("dragover")));
  $("#import-dropzone").addEventListener("drop", (event) => { event.preventDefault(); $("#import-dropzone").classList.remove("dragover"); const file=event.dataTransfer?.files?.[0]; if(file) void stageImportFile(file); });
  $("#file-input").addEventListener("change", async (event) => { await stageImportFile(event.target.files?.[0]); event.target.value=""; });
  $("#import-close").addEventListener("click", () => importDialog.close());
  $("#import-cancel").addEventListener("click", () => { stagedImport=null; importDialog.close(); });
  $("#import-confirm").addEventListener("click", async () => {
    if (!stagedImport || storageReadOnly) return;
    const imported = stagedImport.document;
    try {
      if ($("#import-backup-current").checked) await exportDocument("before-import-backup");
      if (stagedImport.isPngImage) {
        const previousCount = doc.nodes.length;
        addNode("media");
        const imageNode = doc.nodes.length > previousCount ? doc.nodes.at(-1) : null;
        if (!imageNode) return;
        imageNode.title = String(stagedImport.file.name || "Imported PNG").replace(/\.png$/i, "").slice(0, 160) || "Imported PNG";
        imageNode.mediaKind = "image";
        imageNode.mediaUrl = "";
        imageNode.mediaData = imported.dataUrl;
        imageNode.updatedAt = now();
        stagedImport = null;
        await saveNow();
        render();
        importDialog.close();
        showToast("PNG image added to the canvas.");
        return;
      }
      if ($("#import-mode").value === "replace") {
        pushUndo();
        doc = imported;
      } else {
        mergeDocument(imported);
      }
      setSelection([]); activeView="next"; await saveNow(); render();
      stagedImport=null; importDialog.close();
      showToast($("#import-backup-current").checked ? "Import complete; current workspace backup downloaded." : "Import complete.");
    } catch (error) {
      $("#import-error").textContent=`Import failed: ${error.message}`;
      $("#import-error").hidden=false;
    }
  });
  let workspaceFileMode = "open";
  async function refreshWorkspaceChoices() {
    const select = $("#workspace-select");
    const records = await WorkspaceStorage.list();
    select.replaceChildren();
    records.forEach((record) => {
      const option = document.createElement("option");
      option.value = record.id;
      const saved = record.updatedAt
        ? new Date(record.updatedAt).toLocaleString()
        : "";
      option.textContent = `${record.name} · rev ${record.revision} · ${saved}${record.fileHandleId ? " · linked file" : " · browser"}`;
      select.appendChild(option);
    });
    if (!records.length) {
      const option = document.createElement("option");
      option.value = activeWorkspaceId;
      option.textContent = doc.meta.workspace || "Meu projeto";
      select.appendChild(option);
    }
    select.value = records.some((record) => record.id === activeWorkspaceId)
      ? activeWorkspaceId
      : select.options[0]?.value || "";
    return records;
  }
  function riskAcknowledged() {
    try {
      return localStorage.getItem("projectium:storage-risk-ack:v1") === "true";
    } catch {
      return false;
    }
  }
  function acceptStorageRisk() {
    if (riskAcknowledged()) return true;
    if (!$("#storage-risk-ack").checked) {
      $("#storage-risk-ack").focus();
      showToast(t("storage.ackRequired"));
      return false;
    }
    try {
      localStorage.setItem("projectium:storage-risk-ack:v1", "true");
    } catch {
      /* session still proceeds */
    }
    return true;
  }
  async function activateWorkspace(id) {
    const forceMemory = storageBootstrap?.storage === "memory";
    await WorkspaceStorage.close();
    storageBootstrap = await WorkspaceStorage.init({
      workspaceId: id,
      debounceMs: AUTOSAVE_MS,
      forceMemory,
    });
    activeWorkspaceId = id;
    activeWorkspaceRecord = storageBootstrap.workspace;
    storageReadOnly = Boolean(storageBootstrap.readOnly);
    document.body.classList.toggle("read-only", storageReadOnly);
    if (storageReadOnly) showToast(t("storage.readOnly"));
    if (activeWorkspaceRecord?.doc)
      doc = normalizeDocument(activeWorkspaceRecord.doc);
    workspaceSelected = true;
    setSelection([]);
    updateHistoryButtons();
    applyPanelPreferences();
    $("#workspace-name").value = doc.meta.workspace || "Meu projeto";
    $("#workspace-dialog").close();
    $("#storage-recovery-banner").hidden = true;
    render();
    if (location.hash && !location.hash.startsWith("#project=") && !location.hash.startsWith("#projectz=") && !location.hash.startsWith("#projectb="))
      openNodeByReference(location.hash);
    await updateStorageStatus();
    await inspectLinkedFile();
  }
  async function inspectLinkedFile() {
    if (!storageBootstrap || !activeWorkspaceRecord?.fileHandleId) return;
    fileConflictStatus =
      await WorkspaceStorage.getLinkedFileStatus(activeWorkspaceId);
    $("#storage-recovery-banner").hidden =
      fileConflictStatus.state === "current";
    if (fileConflictStatus.state === "conflict")
      $("#workspace-conflict-dialog").showModal();
  }
  async function startNewWorkspace(withFile = false) {
    if (!acceptStorageRisk()) return;
    const fresh = initialDocument();
    fresh.meta.workspace = "Meu projeto";
    const created = await WorkspaceStorage.saveAs(fresh, fresh.meta.workspace);
    await activateWorkspace(created.id);
    if (withFile) {
      if (typeof window.showSaveFilePicker !== "function") {
        showToast(t("storage.filePickerUnavailable"));
        return;
      }
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: "projectium-workspace.json",
          types: [
            {
              description: "Projectium JSON",
              accept: { "application/json": [".json"], "application/zlib": [".deflate"] },
            },
          ],
        });
        const result = await WorkspaceStorage.linkFileHandle(
          activeWorkspaceId,
          handle,
        );
        if (!result.linked)
          throw new Error(
            result.reason || "Could not persist the file handle.",
          );
        await saveNow();
        await inspectLinkedFile();
      } catch (error) {
        if (error.name !== "AbortError") showToast(error.message);
      }
    }
  }
  async function downloadProjectLauncher(projectData, { targetKey = null, overwrite = false } = {}) {
    const workspaceName = String(
      projectData.meta?.workspace || "Projectium workspace",
    );
    const payload = {
      format: "projectium-html-export",
      version: 1,
      workspaceName,
      project: projectData,
    };
    const payloadJson = JSON.stringify(payload);
    const safeJson = payloadJson.replace(/</g, "\\u003c");
    const compressedPayload = await compressJsonText(payloadJson);
    const payloadContent = compressedPayload ? bytesToBase64Url(compressedPayload) : safeJson;
    const payloadEncoding = compressedPayload ? "deflate-base64" : "json";
    const escapedTitle = workspaceName.replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
    const fileName = `${workspaceName.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "Projectium"}.html`;
    const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="generator" content="Projectium">
<meta name="projectium-export" content="projectium-workspace-v1">
<meta name="projectium-workspace" content="${escapedTitle}">
<title>${escapedTitle} — Projectium</title>
<body>
<h1>${escapedTitle}</h1>
<p>Opening this Projectium workspace…</p>
<p>If you are not redirected, <a id="open" href="#">open it here</a>.</p>
<script type="application/json" id="projectium-workspace-data" data-encoding="${payloadEncoding}">${payloadContent}</script>
<script>
(async function () {
  const dataElement = document.getElementById("projectium-workspace-data");
  let payloadText = dataElement.textContent;
  if (dataElement.dataset.encoding === "deflate-base64") {
    let encoded = payloadText.replace(/-/g, "+").replace(/_/g, "/");
    encoded += "=".repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(encoded);
    const compressed = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) compressed[index] = binary.charCodeAt(index);
    payloadText = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"))).text();
  }
  const payload = JSON.parse(payloadText);
  if (document.querySelector('meta[name="generator"]')?.content !== "Projectium" || document.querySelector('meta[name="projectium-export"]')?.content !== "projectium-workspace-v1" || payload.format !== "projectium-html-export" || payload.version !== 1) return;
  const json = JSON.stringify(payload.project);
  let bytes;
  let marker = "#project=";
  if (typeof CompressionStream === "function") {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("deflate"));
      const buffer = new Uint8Array(await new Response(stream).arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < buffer.length; offset += 0x8000) binary += String.fromCharCode(...buffer.subarray(offset, offset + 0x8000));
      bytes = btoa(binary).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
      marker = "#projectz=";
    } catch { /* use the legacy URL if native compression is unavailable */ }
  }
  if (!bytes) bytes = btoa(unescape(encodeURIComponent(json))).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
  const url = ${JSON.stringify(PROJECTIUM_BASE_URL)} + marker + bytes;
  if (url.length > ${MAX_SHARE_URL_LENGTH}) {
    document.getElementById("open").textContent = "This workspace is too large to open from a link. Open Projectium and import this HTML file instead.";
    return;
  }
  document.getElementById("open").href = url;
  location.replace(url);
})().catch(() => {});
</script>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html" });
    await saveExportBlob(blob, fileName, targetKey, { overwrite });
    showToast(t("export.launcherDone"));
  }
  async function copyProjectShareLink(projectData) {
    const data = JSON.stringify(projectData);
    const bosCompressed = await compressBOS(projectData);
    const compressed = bosCompressed || await compressJsonText(data);
    const marker = bosCompressed ? "projectb" : compressed ? "projectz" : "project";
    const bytes = bytesToBase64Url(compressed || new TextEncoder().encode(data));
    const url = `${PROJECTIUM_BASE_URL}#${marker}=${bytes}`;
    if (url.length > MAX_SHARE_URL_LENGTH) {
      showToast(t("export.launcherTooLarge"));
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const input = document.createElement("textarea");
      input.value = url;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand("copy");
      input.remove();
      if (!copied) {
        showToast(t("export.linkCopyFailed"));
        return;
      }
    }
    showToast(t("export.linkCopied"));
  }
  async function saveManualBackup(targetKey = "json", { overwrite = false } = {}) {
    try {
      await saveNow();
      const backup = await WorkspaceStorage.manualExport(activeWorkspaceId, {
        download: false,
      });
      await downloadProjectJson(backup.json, backup.filename, targetKey, { overwrite });
      lastManualBackupAt = backup.exportedAt;
      await updateStorageStatus();
      showToast(t("storage.backupDownloaded"));
    } catch (error) {
      showToast(error.message);
    }
  }
  async function renderSnapshots() {
    const list = $("#snapshot-list");
    if (!list) return;
    list.replaceChildren();
    const snapshots = await WorkspaceStorage.listSnapshots(activeWorkspaceId);
    if (!snapshots.length) {
      list.textContent = t("storage.noSnapshots");
      return;
    }
    snapshots.forEach((snapshot) => {
      const row = document.createElement("div");
      row.className = "snapshot-row";
      row.setAttribute("role", "listitem");
      const label = document.createElement("span");
      label.textContent = `Revision ${snapshot.revision} · ${new Date(snapshot.createdAt).toLocaleString()}`;
      const restoreButton = document.createElement("button");
      restoreButton.type = "button";
      restoreButton.className = "button ghost";
      restoreButton.textContent = t("storage.restoreSnapshot");
      restoreButton.dataset.restoreSnapshot = snapshot.id;
      row.append(label, restoreButton);
      list.appendChild(row);
    });
  }
  $("#workspace-picker-button").addEventListener("click", async () => {
    await refreshWorkspaceChoices();
    if (!riskAcknowledged()) {
      $("#storage-risk-copy").hidden = false;
      $("#storage-risk-ack-row").hidden = false;
    } else {
      $("#storage-risk-copy").hidden = true;
      $("#storage-risk-ack-row").hidden = true;
    }
    $("#workspace-dialog").showModal();
  });
  $("#workspace-dialog-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (event.submitter?.value === "cancel") {
      $("#workspace-dialog").close();
      workspaceSelected = true;
      return;
    }
    if (!acceptStorageRisk()) return;
    const selected = $("#workspace-select").value || activeWorkspaceId;
    await activateWorkspace(selected);
  });
  $("#workspace-new-browser").addEventListener("click", () =>
    startNewWorkspace(false),
  );
  $("#workspace-new-file").addEventListener("click", () =>
    startNewWorkspace(true),
  );
  $("#workspace-open-json").addEventListener("click", () => {
    if (acceptStorageRisk()) {
      workspaceFileMode = "open";
      $("#workspace-file-input").click();
    }
  });
  $("#workspace-import-merge").addEventListener("click", () => {
    if (acceptStorageRisk()) {
      workspaceFileMode = "merge";
      $("#workspace-file-input").click();
    }
  });
  $("#workspace-file-input").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const imported = await parseProjectFile(file);
      if (imported?.__projectiumPngImage) {
        const title = String(file.name || "Imported PNG").replace(/\.png$/i, "");
        const imageNode = makeImportedPngNode(imported.dataUrl, file.name, { x: 80, y: 80 });
        if (workspaceFileMode === "open") {
          const imageDocument = structuredClone(doc);
          imageDocument.meta = { ...imageDocument.meta, workspace: title || "Imported PNG", updatedAt: now(), revision: 0 };
          imageDocument.nodes = [imageNode];
          imageDocument.edges = [];
          imageDocument.viewport = { x: 0, y: 0, zoom: 1 };
          const record = await WorkspaceStorage.saveAs(normalizeDocument(imageDocument), title || "Imported PNG");
          await activateWorkspace(record.id);
        } else {
          const report = mergeDocument({ nodes: [imageNode], edges: [] });
          if (report.nodes) { saveSoon(); render(); }
          showToast(t("import.mergeReport").replace("{nodes}", report.nodes).replace("{edges}", report.edges).replace("{skipped}", report.skipped));
        }
      } else if (workspaceFileMode === "open") {
        const record = await WorkspaceStorage.saveAs(
          imported,
          imported.meta.workspace || file.name,
        );
        await activateWorkspace(record.id);
      } else {
        const report = mergeDocument(imported);
        if (report.nodes || report.edges) {
          saveSoon();
          render();
        }
        showToast(
          t("import.mergeReport")
            .replace("{nodes}", report.nodes)
            .replace("{edges}", report.edges)
            .replace("{skipped}", report.skipped),
        );
      }
    } catch (error) {
      showToast(`${t("import.rejected")}: ${error.message}`);
    }
    event.target.value = "";
  });
  $("#save-to-disk-button").addEventListener("click", saveManualBackup);
  $("#durable-status").addEventListener("click", async () => {
    await renderSnapshots();
    $("#durable-status-dialog").showModal();
  });
  $("#snapshot-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-restore-snapshot]");
    if (!button) return;
    if (!window.confirm(t("storage.confirmRestore"))) return;
    try {
      const record = await WorkspaceStorage.restore(
        activeWorkspaceId,
        button.dataset.restoreSnapshot,
      );
      activeWorkspaceRecord = record;
      doc = normalizeDocument(record.doc);
      render();
      await updateStorageStatus();
      await renderSnapshots();
      showToast(t("storage.restored"));
    } catch (error) {
      showToast(error.message);
    }
  });
  $("#storage-reconnect-button").addEventListener("click", async () => {
    const result = await WorkspaceStorage.reconnectFileHandle(
      activeWorkspaceId,
      { requestPermission: true },
    );
    if (result.connected) {
      $("#storage-recovery-banner").hidden = true;
      await saveNow();
      await inspectLinkedFile();
    } else showToast(t("storage.reconnectFailed"));
  });
  $("#storage-save-as-button").addEventListener("click", async () => {
    if (typeof window.showSaveFilePicker !== "function")
      return saveManualBackup();
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: "projectium-workspace.json",
        types: [
          {
            description: "Projectium JSON",
              accept: { "application/json": [".json"], "application/zlib": [".deflate"] },
          },
        ],
      });
      const result = await WorkspaceStorage.linkFileHandle(
        activeWorkspaceId,
        handle,
      );
      if (!result.linked) throw new Error(result.reason);
      $("#storage-recovery-banner").hidden = true;
      await saveNow();
      await inspectLinkedFile();
    } catch (error) {
      if (error.name !== "AbortError") showToast(error.message);
    }
  });
  $("#storage-conflict-button").addEventListener("click", () =>
    $("#workspace-conflict-dialog").showModal(),
  );
  async function resolveFileConflict(choice) {
    try {
      const record = await WorkspaceStorage.resolveLinkedFileConflict(
        activeWorkspaceId,
        choice,
      );
      if (choice === "file") doc = normalizeDocument(record.doc);
      activeWorkspaceRecord = record;
      $("#workspace-conflict-dialog").close();
      await saveNow();
      render();
      await inspectLinkedFile();
    } catch (error) {
      showToast(error.message);
    }
  }
  $("#conflict-file").addEventListener("click", () =>
    resolveFileConflict("file"),
  );
  $("#conflict-browser").addEventListener("click", () =>
    resolveFileConflict("browser"),
  );
  $("#conflict-copy").addEventListener("click", async () => {
    const record = await WorkspaceStorage.saveAs(
      doc,
      `${doc.meta.workspace || "Workspace"} copy`,
    );
    await activateWorkspace(record.id);
    $("#workspace-conflict-dialog").close();
  });
  $("#conflict-cancel").addEventListener("click", () =>
    $("#workspace-conflict-dialog").close(),
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden")
      void WorkspaceStorage.flush().catch(() => {});
  });
  window.addEventListener("pagehide", () => {
    void WorkspaceStorage.flush().catch(() => {});
  });
  async function consumeProjectDeepLink() {
    const match = location.hash.match(/^#(projectb|projectz|project)=([A-Za-z0-9_-]+)$/);
    if (!match) return false;
    try {
      if (location.hash.length > MAX_SHARE_URL_LENGTH)
        throw new Error(t("export.launcherTooLarge"));
      const bytes = bytesFromBase64Url(match[2]);
      const parsed = match[1] === "projectb"
        ? await decompressBOS(bytes)
        : JSON.parse(match[1] === "projectz" ? await decompressJsonBytes(bytes) : new TextDecoder().decode(bytes));
      const check = validateDocument(parsed, { allowOlder: true });
      if (!check.ok) throw new Error(check.message);
      const imported = normalizeDocument(parsed);
      const record = await WorkspaceStorage.saveAs(
        imported,
        imported.meta.workspace || "Projectium shared project",
      );
      history.replaceState(null, "", location.pathname + location.search);
      await activateWorkspace(record.id);
      showToast(t("import.deepLinkLoaded"));
      return true;
    } catch (error) {
      history.replaceState(null, "", location.pathname + location.search);
      showToast(`${t("import.rejected")}: ${error.message}`);
      return false;
    }
  }
  if ("serviceWorker" in navigator && location.protocol.startsWith("http"))
    navigator.serviceWorker
      .register(new URL("../../service-worker.js", import.meta.url))
      .catch(() => {});
  $("#edge-form").addEventListener("submit", (event) => {
    if (event.submitter && event.submitter.value !== "default") return;
    event.preventDefault();
    const dialog = $("#edge-dialog");
    const kind = $('input[name="edge-kind"]:checked').value;
    createEdge(dialog.dataset.from, dialog.dataset.to, kind);
    connectMode = false;
    connectSource = null;
    dialog.close();
    updateConnectUi();
  });
  $("#edge-dialog").addEventListener("close", () => {
    if (connectMode) cancelConnect(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && connectMode && !$("#edge-dialog").open)
      cancelConnect();
  });
  function addNodeFromCommandPalette(type) {
    const size = nodeDimensions(type);
    addNode(
      type,
      commandPaletteWorldPosition
        ? {
            x: commandPaletteWorldPosition.x - size.width / 2,
            y: commandPaletteWorldPosition.y - size.height / 2,
          }
        : null,
    );
  }
  const commandItems = [
    {
      label: "Adicionar task",
      hint: "node",
      run: () => addNodeFromCommandPalette("task"),
    },
    {
      label: "Adicionar note",
      hint: "node",
      run: () => addNodeFromCommandPalette("note"),
    },
    {
      label: "Adicionar group",
      hint: "node",
      run: () => addNodeFromCommandPalette("group"),
    },
    {
      label: "Adicionar referência",
      hint: "node link url",
      run: () => addNodeFromCommandPalette("reference"),
    },
    {
      label: "Adicionar script",
      hint: "node code",
      run: () => addNodeFromCommandPalette("script"),
    },
    {
      label: "Adicionar atalho",
      labelKey: "menu.addShortcut",
      hint: "node shortcut anchor",
      run: () => addNodeFromCommandPalette("shortcut"),
    },
    {
      label: "Add Todo List",
      labelKey: "menu.addTodo",
      hint: "node todo checklist list",
      run: () => addNodeFromCommandPalette("todo"),
    },
    {
      label: "Add Chart",
      labelKey: "menu.addChart",
      hint: "node chart pie bar line",
      run: () => addNodeFromCommandPalette("chart"),
    },
    {
      label: "Add Contacts",
      labelKey: "menu.addContacts",
      hint: "node contacts links social",
      run: () => addNodeFromCommandPalette("contacts"),
    },
    {
      label: "Add Datetime",
      labelKey: "menu.addDatetime",
      hint: "node date time clock",
      run: () => addNodeFromCommandPalette("datetime"),
    },
    { label: "Iniciar conexão", hint: "canvas", run: startConnect },
    { label: "Auto-layout", hint: "canvas", run: autoLayout },
    { label: "Centralizar seleção", hint: "canvas", run: () => centerOn() },
  ];
  let activeCommandIndex = 0;
  const commandLabel = (item) =>
    item.labelKey ? t(item.labelKey) : item.label;
  function openCommandPalette() {
    const dialog = $("#command-palette");
    const rect = canvas.getBoundingClientRect();
    const point =
      lastCanvasPointer &&
      lastCanvasPointer.x >= rect.left &&
      lastCanvasPointer.x <= rect.right &&
      lastCanvasPointer.y >= rect.top &&
      lastCanvasPointer.y <= rect.bottom
        ? lastCanvasPointer
        : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    commandPaletteWorldPosition = worldPositionFromClient(point);
    dialog.showModal();
    $("#command-search").value = "";
    activeCommandIndex = 0;
    renderCommandList();
    setTimeout(() => $("#command-search").focus(), 0);
  }
  function renderCommandList() {
    const query = $("#command-search").value.trim().toLowerCase();
    const matches = commandItems.filter(
      (item) =>
        commandLabel(item).toLowerCase().includes(query) ||
        item.hint.includes(query),
    );
    activeCommandIndex = Math.min(
      activeCommandIndex,
      Math.max(0, matches.length - 1),
    );
    $("#command-list").innerHTML = "";
    matches.forEach((item, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `command-item${index === activeCommandIndex ? " active" : ""}`;
      button.innerHTML = `<span></span><small></small>`;
      $("span", button).textContent = commandLabel(item);
      $("small", button).textContent = item.hint;
      button.addEventListener("click", () => {
        $("#command-palette").close();
        item.run();
      });
      $("#command-list").appendChild(button);
    });
  }
  $("#command-search").addEventListener("input", () => {
    activeCommandIndex = 0;
    renderCommandList();
  });
  $("#command-search").addEventListener("keydown", (event) => {
    const matches = commandItems.filter(
      (item) =>
        commandLabel(item)
          .toLowerCase()
          .includes($("#command-search").value.trim().toLowerCase()) ||
        item.hint.includes($("#command-search").value.trim().toLowerCase()),
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      activeCommandIndex = Math.min(activeCommandIndex + 1, matches.length - 1);
      renderCommandList();
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      activeCommandIndex = Math.max(activeCommandIndex - 1, 0);
      renderCommandList();
    }
    if (event.key === "Enter" && matches[activeCommandIndex]) {
      event.preventDefault();
      $("#command-palette").close();
      matches[activeCommandIndex].run();
    }
  });
  $("#command-form").addEventListener("submit", (event) =>
    event.preventDefault(),
  );
  const contextMenu = $("#context-menu");
  function closeContextMenu({ returnFocus = false } = {}) {
    contextMenu.hidden = true;
    if (returnFocus) canvas.focus({ preventScroll: true });
  }
  function openContextMenu(clientX, clientY, nodeElement = null) {
    if (nodeElement && !selectedIds.has(nodeElement.dataset.id))
      selectNode(nodeElement.dataset.id, false);
    contextMenu.hidden = false;
    const rect = canvas.getBoundingClientRect();
    const menuRect = contextMenu.getBoundingClientRect();
    const maxLeft = Math.max(6, canvas.clientWidth - menuRect.width - 6);
    const maxTop = Math.max(6, canvas.clientHeight - menuRect.height - 6);
    contextMenu.style.left = `${Math.max(6, Math.min(clientX - rect.left, maxLeft))}px`;
    contextMenu.style.top = `${Math.max(6, Math.min(clientY - rect.top, maxTop))}px`;
    contextMenu.querySelector("button:not(:disabled)")?.focus();
  }
  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(
      event.clientX,
      event.clientY,
      event.target.closest(".node"),
    );
  });
  canvas.addEventListener("keydown", (event) => {
    if (
      document.activeElement !== canvas ||
      !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    )
      return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const nodeElement = selectedId
      ? $(`.node[data-id="${CSS.escape(selectedId)}"]`)
      : null;
    const nodeRect = nodeElement?.getBoundingClientRect();
    openContextMenu(
      nodeRect
        ? nodeRect.left + nodeRect.width / 2
        : rect.left + rect.width / 2,
      nodeRect
        ? nodeRect.top + Math.min(nodeRect.height / 2, 80)
        : rect.top + rect.height / 2,
      nodeElement,
    );
  });
  contextMenu.addEventListener("keydown", (event) => {
    const items = [...contextMenu.querySelectorAll("button:not(:disabled)")];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement);
    let next = current;
    if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else if (event.key === "ArrowUp")
      next = (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu({ returnFocus: true });
      return;
    } else return;
    event.preventDefault();
    items[next]?.focus();
  });
  contextMenu.addEventListener("click", (event) => {
    const button = event.target.closest("[data-context-action]");
    if (!button) return;
    const action = button.dataset.contextAction;
    closeContextMenu({ returnFocus: true });
    const node = getNode(selectedId);
    if (action.startsWith("add-")) addNode(action.slice(4));
    if (action === "connect") startConnect();
    if (action === "center") centerOn();
    if (action === "delete") deleteSelected();
    if (action === "duplicate") duplicateSelected();
    if (action === "label" && node) {
      const value = window.prompt("Edit label", node.title);
      if (value !== null) {
        pushUndo();
        node.title = value.trim() || node.title;
        node.updatedAt = now();
        saveSoon();
        render();
      }
    }
    if ((action === "color" || action === "icon") && node) {
      $("#inspector").classList.add("open");
      $(
        action === "color" ? "#node-color-options" : "#node-icon-options",
      ).scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    if (action === "pin") toggleSelectedPin();
    if (action === "front") bringSelected(true);
    if (action === "back") bringSelected(false);
    if (action === "group") groupSelected();
    if (
      action === "ungroup" &&
      selectedNodes().some((item) => item.type === "group")
    ) {
      pushUndo();
      const groupIds = new Set(
        selectedNodes()
          .filter((item) => item.type === "group")
          .map((item) => item.id),
      );
      doc.nodes.forEach((item) => {
        if (groupIds.has(item.parentGroupId)) item.parentGroupId = null;
      });
      saveSoon();
      render();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest("#context-menu")) closeContextMenu();
  });
  // Alignment utility window: selectedIds preserves click order, so its first item is the anchor.
  const alignDialog = $("#align-dialog");
  function openAlignWindow() {
    if (!alignDialog.open) {
      alignDialog.classList.remove("minimized");
      $("#align-minimize").textContent = "−";
      alignDialog.show();
      alignDialog.style.left = "auto";
      alignDialog.style.top = "auto";
      alignDialog.style.right = "20px";
      alignDialog.style.bottom = "76px";
      alignDialog.style.position = "fixed";
      alignDialog.style.margin = "0";
    }
    render();
  }
  alignDialog.addEventListener("close", () => render());
  $("#align-button").addEventListener("click", openAlignWindow);
  $("#align-close").addEventListener("click", () => alignDialog.close());
  $("#align-minimize").addEventListener("click", () => {
    const minimized = alignDialog.classList.toggle("minimized");
    $("#align-minimize").textContent = minimized ? "□" : "−";
  });
  $("#align-apply").addEventListener("click", () => {
    const chosen = [...selectedIds].map(getNode).filter(Boolean);
    if (chosen.length < 2) { showToast("Select at least two nodes to align."); return; }
    const axis = $("#align-axis").value;
    const mode = document.querySelector('input[name="align-mode"]:checked')?.value || "start";
    const anchor = chosen[0];
    const extent = (node) => Number(node[axis === "x" ? "width" : "height"]) || nodeDimensions(node.type)[axis === "x" ? "width" : "height"];
    const anchorPos = Number(anchor[axis]) || 0;
    const anchorSize = extent(anchor);
    const target = mode === "center" ? anchorPos + anchorSize / 2 : mode === "end" ? anchorPos + anchorSize : anchorPos;
    chosen.slice(1).forEach((node) => { node[axis] = Math.round(mode === "center" ? target - extent(node) / 2 : mode === "end" ? target - extent(node) : target); });
    saveSoon(); alignDialog.close(); render(); showToast("Selected nodes aligned to the first node.");
  });
  // Drag the alignment window by its title bar; clamp it to the visible viewport.
  (() => { const handle = $("#align-window-drag"); let dragState = null;
    handle.addEventListener("pointerdown", (event) => { if (event.target.closest("button")) return; const r=alignDialog.getBoundingClientRect(); dragState={x:event.clientX-r.left,y:event.clientY-r.top}; handle.setPointerCapture(event.pointerId); });
    handle.addEventListener("pointermove", (event) => { if(!dragState) return; alignDialog.style.position="fixed"; alignDialog.style.margin="0"; alignDialog.style.left=`${Math.max(8,Math.min(innerWidth-alignDialog.offsetWidth-8,event.clientX-dragState.x))}px`; alignDialog.style.top=`${Math.max(8,Math.min(innerHeight-52,event.clientY-dragState.y))}px`; });
    handle.addEventListener("pointerup",()=>dragState=null);
  })();
  // Ctrl+T is reserved by browsers for a new tab; use the non-reserved Alt+Shift+A shortcut.


  // Fetch the upstream JSON index only after the user opens the library.
  const LIBRARY_URL = "https://raw.githubusercontent.com/MrJuaumBR/Projectium-library/refs/heads/main/data.json";
  let libraryEntries = null;
  const libraryDialog = $("#library-dialog"), libraryList = $("#library-list"), libraryStatus = $("#library-status");
  let selectedLibraryEntry = null;
  function libraryArray(data) { if (Array.isArray(data)) return data; for (const key of ["flows","flowcharts","projects","items","library","data"]) if (Array.isArray(data?.[key])) return data[key]; return []; }
  function renderLibraryList() {
    const query = $("#library-search").value.trim().toLocaleLowerCase();
    const entries = (libraryEntries || []).filter((entry) => `${entry.name||entry.title||entry.meta?.workspace||""} ${entry.description||entry.meta?.description||""} ${entry.category||""}`.toLocaleLowerCase().includes(query));
    libraryList.replaceChildren();
    if (!entries.length) { libraryStatus.textContent = libraryEntries ? "No flowcharts match your search." : "Loading library…"; return; }
    libraryStatus.textContent = `${entries.length} flowchart${entries.length===1?"":"s"} available`;
    entries.forEach((entry) => { const button=document.createElement("button"); button.type="button"; button.className="library-item"; button.setAttribute("aria-pressed", String(entry === selectedLibraryEntry)); const title=document.createElement("strong"); title.textContent=entry.name||entry.title||entry.meta?.workspace||"Untitled flowchart"; const desc=document.createElement("small"); desc.textContent=entry.description||entry.category||`${(entry.nodes||entry.workspace?.nodes||[]).length} nodes`; button.append(title,desc); button.addEventListener("click",()=>{ selectedLibraryEntry=entry; renderLibraryList(); }); libraryList.append(button); });
  }
  function isDeflateLibraryResource(url, response = null) {
    try { if (/\.deflate(?:$|[?#])/i.test(new URL(url, LIBRARY_URL).pathname)) return true; } catch { /* use MIME below */ }
    return /(?:application\/zlib|application\/deflate|application\/x-deflate)/i.test(response?.headers?.get("content-type") || "");
  }
  async function readLibraryResponse(response, url) {
    if (isDeflateLibraryResource(url, response)) {
      return JSON.parse(await decompressJsonBytes(new Uint8Array(await response.arrayBuffer())));
    }
    return response.json();
  }
  async function loadLibraryEntry(entry) {
    try {
      let data = entry.workspace || entry.document || entry.project || entry;
      const url = typeof entry === "string" ? entry : entry.url || entry.download || entry.rawUrl;
      if (url) { const response=await fetch(new URL(url,LIBRARY_URL)); if(!response.ok) throw new Error(`HTTP ${response.status}`); data=await readLibraryResponse(response, url); }
      if (typeof data === "string") data=JSON.parse(data);
      if (!data || !Array.isArray(data.nodes)) throw new Error("This library record does not contain a workspace.");
      const normalized = normalizeDocument(data);
      if (!normalized?.nodes?.length) throw new Error("The flowchart is empty or invalid.");
      const replace = $("#library-import-mode").value === "replace";
      if (replace) { doc = normalized; setSelection([]); }
      else { const dx=40-(Math.min(...doc.nodes.map(n=>n.x),0)), dy=40-(Math.min(...doc.nodes.map(n=>n.y),0)); const ids=new Map(normalized.nodes.map(n=>[n.id,uid("node")])); const incoming=normalized.nodes.map(n=>({...n,id:ids.get(n.id),x:n.x+dx,y:n.y+dy,parentGroupId:ids.get(n.parentGroupId)||null})); doc.nodes.push(...incoming); doc.edges.push(...normalized.edges.map(e=>({...e,id:uid("edge"),from:ids.get(e.from),to:ids.get(e.to)})).filter(e=>e.from&&e.to)); }
      saveSoon(); libraryDialog.close(); render(); showToast("Flowchart loaded from library.");
    } catch(error) { console.error(error); showToast(`Could not load flowchart: ${error.message}`); }
  }
  $("#library-button").addEventListener("click", async () => { if (!libraryDialog.open) libraryDialog.showModal(); $("#library-search").focus(); if(libraryEntries) return; libraryStatus.textContent="Loading public library…"; try { const response=await fetch(LIBRARY_URL,{cache:"no-store"}); if(!response.ok) throw new Error(`HTTP ${response.status}`); libraryEntries=libraryArray(await response.json()); if(!libraryEntries.length) throw new Error("No flowcharts found in the library index."); renderLibraryList(); } catch(error) { libraryStatus.textContent=`Could not load the library: ${error.message}`; } });
  $("#library-search").addEventListener("input",renderLibraryList);
  $("#library-close").addEventListener("click",()=>libraryDialog.close());
  $("#library-import-button").addEventListener("click",()=>{ if (!selectedLibraryEntry) { showToast("Choose a flowchart first."); return; } void loadLibraryEntry(selectedLibraryEntry); });

  async function exportDocument(label) {
    const payload = JSON.stringify(doc, null, 2);
    const safeName =
      (doc.meta.workspace || "workspace")
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-|-$/g, "") || "workspace";
    await downloadProjectJson(
      payload,
      `${safeName}-${label}-${new Date().toISOString().slice(0, 10)}.json`,
    );
    showToast("JSON exportado.");
  }
  async function exportMarkdown({ overwrite = false } = {}) {
    const title = String(doc.meta.workspace || "Projectium workspace").replace(
      /[\r\n]+/g,
      " ",
    );
    const lines = [
      `# ${title}`,
      "",
      "> Machine-readable overview of this Projectium canvas.",
      "",
      "## Overview",
      `- Nodes: ${doc.nodes.length}`,
      `- Connections: ${doc.edges.length}`,
      `- Exported: ${new Date().toISOString()}`,
      "",
      "## Canvas structure",
    ];
    const seen = new Set();
    const safeTitle = (node) =>
      String(node.title || t("node.untitled")).replace(/[\r\n]+/g, " ");
    const indent = (level) => "  ".repeat(level);
    const addNode = (node, level = 0) => {
      if (!node || seen.has(node.id)) return;
      seen.add(node.id);
      const pad = indent(level);
      const typeLabel = t(`node.type.${node.type}`);
      lines.push(
        `${pad}- **${typeLabel}: ${safeTitle(node)}** (id: \`${node.id}\`)`,
      );
      const detailPad = indent(level + 1);
      if (node.type === "task") {
        lines.push(`${detailPad}- Status: \`${taskStatus(node)}\``);
        const description = String(
          node.description || node.content || "",
        ).trim();
        if (description)
          lines.push(
            `${detailPad}- Description: ${description.replace(/\n/g, `\n${detailPad}  `)}`,
          );
        if (node.subtasks?.length) {
          lines.push(`${detailPad}- Subtasks:`);
          node.subtasks.forEach((item) =>
            lines.push(
              `${detailPad}  - [${item.completed ? "x" : " "}] ${String(item.text || "(empty subtask)").replace(/[\r\n]+/g, " ")}`,
            ),
          );
        }
      } else if (node.type === "chart") {
        lines.push(
          `${detailPad}- Chart type: \`${node.chart?.type || "bar"}\``,
        );
        (node.chart?.data || []).forEach((point) =>
          lines.push(
            `${detailPad}- ${String(point.label || "Item").replace(/[\r\n]+/g, " ")}: ${Number(point.value)}`,
          ),
        );
      } else if (node.type === "reference") {
        const url = safeReferenceUrl(node.url);
        if (url) lines.push(`${detailPad}- URL: ${url}`);
        if (node.description)
          lines.push(
            `${detailPad}- Description: ${String(node.description).trim().replace(/\n/g, `\n${detailPad}  `)}`,
          );
      } else if (node.type === "script") {
        const language = String(node.language || "javascript");
        const code = String(node.content || "");
        const fence = "~".repeat(
          Math.max(
            3,
            ...[...code.matchAll(/~+/g)].map((match) => match[0].length + 1),
          ),
        );
        lines.push(
          `${detailPad}- Language: \`${language}\``,
          `${detailPad}- Source:`,
          "",
          `${detailPad}  ${fence}${language}`,
          ...code.split("\n").map((line) => `${detailPad}  ${line}`),
          `${detailPad}  ${fence}`,
          "",
        );
      } else if (node.type === "todo") {
        if (node.items?.length)
          node.items.forEach((item) => {
            lines.push(
              `${detailPad}- [${item.completed ? "x" : " "}] ${String(item.text || "(empty item)").replace(/[\r\n]+/g, " ")}`,
            );
            (item.children || []).forEach((child) =>
              lines.push(
                `${detailPad}  - [${child.completed ? "x" : " "}] ${String(child.text || "(empty subtask)").replace(/[\r\n]+/g, " ")}`,
              ),
            );
          });
        else lines.push(`${detailPad}- (empty list)`);
      } else {
        const description = String(
          node.description || node.content || "",
        ).trim();
        if (description)
          lines.push(
            `${detailPad}- Description: ${description.replace(/\n/g, `\n${detailPad}  `)}`,
          );
        if (node.type === "group")
          lines.push(
            `${detailPad}- Group state: ${node.collapsed ? "collapsed" : "expanded"}`,
          );
      }
      if (node.type === "group") {
        const children = doc.nodes.filter(
          (item) => item.parentGroupId === node.id,
        );
        if (children.length) {
          lines.push(
            `${detailPad}- Contains ${children.length} direct node(s):`,
          );
          children.forEach((child) => addNode(child, level + 2));
        }
      }
    };
    doc.nodes
      .filter((node) => !node.parentGroupId)
      .forEach((node) => addNode(node));
    doc.nodes
      .filter((node) => !seen.has(node.id))
      .forEach((node) => addNode(node));
    lines.push("", "## Connections", "");
    if (!doc.edges.length) lines.push("No connections are defined.");
    else
      doc.edges.forEach((edge) => {
        const from = getNode(edge.from),
          to = getNode(edge.to);
        if (from && to)
          lines.push(
            `- **${safeTitle(from)}** (\`${from.id}\`) --${edge.kind}--> **${safeTitle(to)}** (\`${to.id}\`)`,
          );
      });
    lines.push(
      "",
      "## Status definitions",
      "",
      "- `unlocked`: task has no incomplete prerequisites.",
      "- `doing`: task has at least one prerequisite and all are complete.",
      "- `blocked`: one or more prerequisite tasks are incomplete.",
      "- `done`: task is marked complete.",
      "",
    );
    const blob = new Blob([lines.join("\n")], {
      type: "text/markdown;charset=utf-8",
    });
    const safeName =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-|-$/g, "") || "workspace";
    await saveExportBlob(blob, `${safeName}-canvas-${new Date().toISOString().slice(0, 10)}.md`, "markdown", { overwrite });
    showToast(t("export.markdownDone"));
  }
  async function exportCanvasImage(options = {}) {
    const hiddenTask = (node) => {
      if (node.type !== "task") return false;
      const status = taskStatus(node);
      return (
        (options.hideNextUp && ["unlocked", "doing"].includes(status)) ||
        (options.hideBlocked && status === "blocked") ||
        (options.hideDone && status === "done")
      );
    };
    const nodes = doc.nodes.filter(
      (node) => !hiddenByCollapsedGroup(node) && !hiddenTask(node),
    );
    if (!nodes.length) {
      showToast(t("export.emptyCanvas"));
      return;
    }
    const visible = new Set(nodes.map((node) => node.id));
    const dimensions = (node) => {
      const defaults = nodeDimensions(node.type);
      const minimum = resizeMinimum(node);
      return {
        width: Math.max(minimum.width, Number(node.width) || defaults.width),
        height:
          node.type === "group" && node.collapsed
            ? 48
            : Math.max(minimum.height, Number(node.height) || defaults.height),
      };
    };
    const boxes = nodes.map((node) => ({ node, ...dimensions(node) }));
    const margin = 36;
    const minX = Math.min(...boxes.map((box) => box.node.x));
    const minY = Math.min(...boxes.map((box) => box.node.y));
    const maxX = Math.max(...boxes.map((box) => box.node.x + box.width));
    const maxY = Math.max(...boxes.map((box) => box.node.y + box.height));
    const width = Math.max(200, maxX - minX + margin * 2);
    const height = Math.max(160, maxY - minY + margin * 2);
    const clipIds = new Map(
      boxes.map((box, index) => [box.node.id, `node-clip-${index}`]),
    );
    const parts = [
      `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Projectium canvas export"><defs><marker id="arrow-depends" viewBox="0 0 10 10" markerWidth="10" markerHeight="10" refX="9.2" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L10,5 L0,10 z" fill="#9d91ff"/></marker><marker id="arrow-relates" viewBox="0 0 10 10" markerWidth="10" markerHeight="10" refX="9.2" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L10,5 L0,10 z" fill="#8290a9"/></marker>`,
    ];
    parts.push(
      `<marker id="origin-dot" viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="5" refY="5" markerUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3.5" fill="#52d49a" stroke="#0b0e16" stroke-width="1.5"/></marker>`,
    );
    boxes.forEach(({ node }, index) => {
      const x = node.x - minX + margin,
        y = node.y - minY + margin;
      const boxSize = dimensions(node);
      parts.push(
        `<clipPath id="${clipIds.get(node.id)}" clipPathUnits="userSpaceOnUse"><rect x="${x + 10}" y="${y + 7}" width="${Math.max(1, boxSize.width - 20)}" height="${Math.max(1, boxSize.height - 14)}" rx="4"/></clipPath>`,
      );
    });
    parts.push(`</defs><rect width="100%" height="100%" fill="#0b0e16"/>`);
    const edgeParts = [];
    const containsNode = (group, child) => {
      let parentId = child?.parentGroupId;
      const seen = new Set();
      while (parentId && !seen.has(parentId)) {
        if (parentId === group.id) return true;
        seen.add(parentId);
        parentId = getNode(parentId)?.parentGroupId;
      }
      return false;
    };
    doc.edges.forEach((edge) => {
      const endpoints = ProjectiumCore.visibleEdgeEndpoints(edge, doc.nodes);
      const from = endpoints?.from,
        to = endpoints?.to;
      if (!from || !to || !visible.has(from.id) || !visible.has(to.id)) return;
      const obstacles = nodes.filter(
        (node) =>
          node.id !== from.id &&
          node.id !== to.id &&
          !(
            node.type === "group" &&
            (containsNode(node, from) || containsNode(node, to))
          ),
      );
      const geometry = connectionGeometry(
        from,
        to,
        { x: margin - minX, y: margin - minY },
        obstacles,
      );
      const color = edge.kind === "depends" ? "#9d91ff" : "#8290a9";
      const dash = connectionDash(edge.kind);
      const source = escapeHtml(from.title || from.type),
        destination = escapeHtml(to.title || to.type);
      edgeParts.push(
        `<path d="${geometry.path}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="${dash === "none" ? "none" : dash}" stroke-linecap="round" marker-start="url(#origin-dot)" marker-end="url(#arrow-${edge.kind})" aria-label="From: ${source} to: ${destination}"><title>From: ${source} → To: ${destination}</title></path>`,
      );
    });
    const groupDepth = (node) => {
      let level = 0,
        parent = node.parentGroupId,
        seenParents = new Set();
      while (parent && !seenParents.has(parent)) {
        seenParents.add(parent);
        const item = getNode(parent);
        if (!item) break;
        level += 1;
        parent = item.parentGroupId;
      }
      return level;
    };
    const groupParts = [],
      nodeParts = [];
    boxes
      .sort((a, b) => {
        if (a.node.type === "group" && b.node.type !== "group") return -1;
        if (a.node.type !== "group" && b.node.type === "group") return 1;
        if (a.node.type === "group" && b.node.type === "group")
          return groupDepth(a.node) - groupDepth(b.node);
        return (a.node.zIndex || 0) - (b.node.zIndex || 0);
      })
      .forEach(({ node, width: boxWidth, height: boxHeight }, index) => {
        const x = node.x - minX + margin,
          y = node.y - minY + margin;
        const accent = /^#[\da-f]{3,8}$/i.test(node.accentColor || "")
          ? node.accentColor
          : "#45d7cf";
        const fill = node.type === "group" ? "#171e2e" : "#151b29";
        const typeLabel = escapeHtml(t(`node.type.${node.type}`).toUpperCase());
        const title = String(node.title || t("node.untitled"));
        let rawBody =
          node.type === "reference"
            ? safeReferenceUrl(node.url) || node.url || ""
            : node.type === "chart"
              ? ""
              : node.type === "todo"
                ? (node.items || [])
                    .map(
                      (item) => `[${item.completed ? "x" : " "}] ${item.text}`,
                    )
                    .join("\n") || t("todo.emptyList")
                : node.type === "script"
                  ? `${String(node.language || "javascript").toUpperCase()}\n${node.content || ""}`
                  : node.type === "media"
                    ? `${node.mediaKind || node.kind || "Media"}\n${node.url || node.src || node.content || ""}${node.description ? `\n${node.description}` : ""}`
                    : node.type === "datetime"
                      ? `${node.datetimeMode === "custom" ? (node.datetimeValue || "") : new Date().toLocaleString()}\n${node.dateFormat || ""} ${node.timeFormat || ""}`
                      : node.type === "contacts"
                        ? (node.contacts || []).map((contact) => `${contact.name || contact.label || "Contact"}: ${contact.url || contact.value || ""}`).join("\n")
                        : node.type === "task"
                    ? `Status: ${taskStatus(node)}${node.description || node.content ? `\n${node.description || node.content}` : ""}${node.subtasks?.length ? `\n${node.subtasks.map((item) => `[${item.completed ? "x" : " "}] ${item.text || "(empty subtask)"}`).join("\n")}` : ""}`
                    : node.type === "group"
                      ? `${doc.nodes.filter((child) => child.parentGroupId === node.id).length} item(s)`
                      : node.description || node.content || "";
        const fontFamily =
          "system-ui, -apple-system, 'Segoe UI', 'Noto Sans', Arial, sans-serif";
        const measureContext = document
          .createElement("canvas")
          .getContext("2d");
        const wrap = (
          value,
          maxWidth,
          size,
          weight = 400,
          maxLines = Infinity,
        ) => {
          if (!value || maxLines < 1) return [];
          const font = `${weight} ${size}px ${fontFamily}`;
          if (measureContext) measureContext.font = font;
          const measure = (line) =>
            measureContext
              ? measureContext.measureText(line).width
              : line.length * size * 0.56;
          const output = [];
          const hardLines = String(value).replace(/\t/g, "  ").split(/\r?\n/);
          for (const hardLine of hardLines) {
            const words = hardLine.trim().split(/\s+/).filter(Boolean);
            if (!words.length) {
              if (output.length < maxLines) output.push("");
              continue;
            }
            let current = "";
            for (const word of words) {
              const candidate = current ? `${current} ${word}` : word;
              if (measure(candidate) <= maxWidth) {
                current = candidate;
                continue;
              }
              if (current) {
                output.push(current);
                current = "";
              }
              let chunk = "";
              for (const character of Array.from(word)) {
                if (chunk && measure(chunk + character) > maxWidth) {
                  output.push(chunk);
                  chunk = character;
                } else chunk += character;
              }
              current = chunk;
              if (output.length >= maxLines) break;
            }
            if (current && output.length < maxLines) output.push(current);
            if (output.length >= maxLines) break;
          }
          return output.slice(0, maxLines);
        };
        const innerWidth = Math.max(24, boxWidth - 30);
        const titleLineLimit = Math.max(
          1,
          Math.min(3, Math.floor((boxHeight - 58) / 18)),
        );
        const titleLines = wrap(title, innerWidth, 14, 700, titleLineLimit);
        const titleY = y + 41;
        const bodyY = titleY + Math.max(1, titleLines.length) * 18 + 5;
        const availableBodyLines = Math.max(
          0,
          Math.floor((y + boxHeight - 10 - bodyY) / 14),
        );
        const bodyLines = wrap(
          rawBody,
          innerWidth,
          10.5,
          400,
          Math.min(availableBodyLines, 28),
        );
        const titleMarkup = titleLines
          .map(
            (line, lineIndex) =>
              `<tspan x="${x + 14}" dy="${lineIndex ? 18 : 0}">${escapeHtml(line)}</tspan>`,
          )
          .join("");
        const bodyMarkup = bodyLines
          .map(
            (line, lineIndex) =>
              `<tspan x="${x + 14}" dy="${lineIndex ? 14 : 0}">${escapeHtml(line)}</tspan>`,
          )
          .join("");
        const bodyFont = `font-family="${fontFamily}" font-size="10.5"`;
        const chartMarkup =
          node.type === "chart"
            ? (() => {
                const chartSvg = renderChartSvg(node);
                chartSvg.setAttribute("x", x + 12);
                chartSvg.setAttribute("y", bodyY - 12);
                chartSvg.setAttribute("width", Math.max(1, boxWidth - 24));
                chartSvg.setAttribute(
                  "height",
                  Math.max(48, y + boxHeight - bodyY - 4),
                );
                chartSvg.setAttribute("font-family", fontFamily);
                return chartSvg.outerHTML;
              })()
            : "";
        const bodyText =
          node.type === "chart"
            ? ""
            : `<text x="${x + 14}" y="${bodyY}" fill="#aab4c9" ${bodyFont}>${bodyMarkup}</text>`;
        (node.type === "group" ? groupParts : nodeParts).push(
          `<g><rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}" rx="12" fill="${fill}" stroke="${accent}" stroke-width="2"/><g clip-path="url(#${clipIds.get(node.id)})"><text x="${x + 14}" y="${y + 20}" fill="#98a3ba" font-family="${fontFamily}" font-size="9" font-weight="700">${typeLabel}</text><text x="${x + 14}" y="${titleY}" fill="#edf2ff" font-family="${fontFamily}" font-size="14" font-weight="700">${titleMarkup}</text>${chartMarkup}${bodyText}</g></g>`,
        );
      });
    parts.push(...groupParts, ...edgeParts, ...nodeParts);
    parts.push("</svg>");
    const format = ["svg", "png", "jpg"].includes(options.format)
      ? options.format
      : "svg";
    let blob = new Blob([parts.join("")], {
      type: "image/svg+xml;charset=utf-8",
    });
    if (format !== "svg") {
      const svgUrl = URL.createObjectURL(blob);
      try {
        const image = await new Promise((resolve, reject) => {
          const source = new Image();
          source.onload = () => resolve(source);
          source.onerror = () =>
            reject(new Error("Unable to render the SVG image."));
          source.src = svgUrl;
        });
        const raster = document.createElement("canvas");
        raster.width = Math.ceil(width);
        raster.height = Math.ceil(height);
        const context = raster.getContext("2d");
        if (!context) throw new Error("Canvas export is unavailable.");
        if (format === "jpg") {
          context.fillStyle = "#0b0e16";
          context.fillRect(0, 0, raster.width, raster.height);
        }
        context.drawImage(image, 0, 0, raster.width, raster.height);
        blob = await new Promise((resolve, reject) => {
          raster.toBlob(
            (result) =>
              result &&
              result.type === (format === "jpg" ? "image/jpeg" : "image/png")
                ? resolve(result)
                : reject(new Error("Unable to encode the image.")),
            format === "jpg" ? "image/jpeg" : "image/png",
            0.95,
          );
        });
      } catch (error) {
        console.error(error);
        showToast(t("export.imageFailed"));
        return;
      } finally {
        URL.revokeObjectURL(svgUrl);
      }
    }
    if (options.projectMetadata) {
      try {
        await saveNow();
        blob = await addProjectMetadataToPng(blob);
      } catch (error) {
        console.error(error);
        showToast(error.message || t("export.pngMetadataInvalid"));
        return;
      }
    }
    const safeName =
      (doc.meta.workspace || "workspace")
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-|-$/g, "") || "workspace";
    const filename = `${safeName}-canvas-${new Date().toISOString().slice(0, 10)}.${format}`;
    await saveExportBlob(blob, filename, options.targetKey || "image", { overwrite: options.overwrite === true });
    showToast(t("export.imageDone").replace("{format}", format.toUpperCase()));
  }
  function mergeDocument(imported) {
    if (storageReadOnly) return { nodes: 0, edges: 0, skipped: 0, reasons: [] };
    const nodeIds = new Set(doc.nodes.map((node) => node.id));
    const skipped = [];
    const acceptedNodes = imported.nodes.filter((node) => {
      if (nodeIds.has(node.id)) {
        skipped.push(`Node ${node.id}: duplicate ID`);
        return false;
      }
      return true;
    });
    const acceptedIds = new Set(acceptedNodes.map((node) => node.id));
    const edgeKeys = new Set(
      doc.edges.map((edge) => `${edge.from}|${edge.to}|${edge.kind}`),
    );
    const acceptedEdges = [];
    imported.edges.forEach((edge) => {
      const key = `${edge.from}|${edge.to}|${edge.kind}`;
      if (
        (!doc.nodes.some((node) => node.id === edge.from) &&
          !acceptedIds.has(edge.from)) ||
        (!doc.nodes.some((node) => node.id === edge.to) &&
          !acceptedIds.has(edge.to))
      ) {
        skipped.push(`Edge ${edge.id}: missing endpoint`);
        return;
      }
      if (edgeKeys.has(key)) {
        skipped.push(`Edge ${edge.id}: duplicate relationship`);
        return;
      }
      if (
        edge.kind === "depends" &&
        ProjectiumCore.wouldCreateDependencyCycle(
          [...doc.nodes, ...acceptedNodes],
          [...doc.edges, ...acceptedEdges],
          edge.from,
          edge.to,
        )
      ) {
        skipped.push(`Edge ${edge.id}: dependency cycle`);
        return;
      }
      acceptedEdges.push(edge);
      edgeKeys.add(key);
    });
    if (acceptedNodes.length || acceptedEdges.length) pushUndo();
    doc.nodes.push(...acceptedNodes);
    doc.edges.push(...acceptedEdges);
    if (skipped.length)
      window.alert(
        `${t("import.mergeReport").replace("{nodes}", String(acceptedNodes.length)).replace("{edges}", String(acceptedEdges.length)).replace("{skipped}", String(skipped.length))}\n\n${skipped.join("\n")}`,
      );
    else
      showToast(
        t("import.mergeReport")
          .replace("{nodes}", String(acceptedNodes.length))
          .replace("{edges}", String(acceptedEdges.length))
          .replace("{skipped}", "0"),
      );
    return {
      nodes: acceptedNodes.length,
      edges: acceptedEdges.length,
      skipped: skipped.length,
      reasons: skipped,
    };
  }
  function showToast(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
  }
  document.addEventListener("keydown", (event) => {
    if (
      storageReadOnly &&
      (event.metaKey ||
        event.ctrlKey ||
        ["Delete", "Backspace"].includes(event.key))
    ) {
      event.preventDefault();
      return;
    }
    const editingText = Boolean(
      event.target.closest?.(
        "input, textarea, select, [contenteditable='true']",
      ),
    );
    if (!editingText && (event.metaKey || event.ctrlKey)) {
      const key = event.key.toLowerCase();
      if (key === "e") { event.preventDefault(); $("#export-button").click(); return; }
      if (key === "i") { event.preventDefault(); $("#import-button").click(); return; }
      if (key === "u") {
        event.preventDefault();
        toggleSnap();
        return;
      }
      if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        redo();
        return;
      }
      if (key === "c" && copySelectedNodes()) {
        event.preventDefault();
        return;
      }
      if (key === "x" && clipboardSelection().nodes.length) {
        event.preventDefault();
        cutSelectedNodes();
        return;
      }
      if (key === "v" && nodeClipboard?.nodes.length) {
        event.preventDefault();
        pasteNodes();
        return;
      }
    }
    if (!editingText && event.altKey && event.shiftKey && event.key.toLowerCase() === "a") {
      event.preventDefault(); openAlignWindow(); return;
    }
    if (event.key === "Escape" && !contextMenu.hidden) {
      closeContextMenu({ returnFocus: true });
      return;
    }
    if (event.key === "Escape" && selectedIds.size) { setSelection([]); render(); return; }
    if ((event.metaKey || event.ctrlKey) && event.code === "Space") {
      event.preventDefault();
      openCommandPalette();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo();
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "d" &&
      selectedId
    ) {
      event.preventDefault();
      duplicateSelected();
      return;
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      selectedId &&
      !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)
    ) {
      event.preventDefault();
      deleteSelected();
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter" &&
      selectedId
    ) {
      const node = getNode(selectedId);
      if (node?.type === "task") {
        pushUndo();
        node.completedAt = node.completedAt ? null : now();
        saveSoon();
        render();
      }
    }
    if (event.key === "Escape" && connectMode) cancelConnect();
    if (event.code === "Space" && document.activeElement === canvas)
      canvas.classList.add("space-pan");
  });
  document.addEventListener("keyup", (event) => {
    if (event.code === "Space") canvas.classList.remove("space-pan");
  });
  const toolbarCustomizeButton = $("#toolbar-customize");
  const toolbarDock = $("#toolbar-tool-dock");
  const toolbarLibrary = $("#toolbar-tool-library");
  const toolbarMoreMenu = $(".canvas-tools-menu");
  const toolbarElement = $(".canvas-toolbar");
  const TOOLBAR_PREFERENCES_KEY = "projectium:toolbar-layout:v1";
  const TOOLBAR_DEFAULT_PINNED = [
    "undo-button", "redo-button", "connect-button", "snap-toggle",
    "layout-button", "reset-view-button",
  ];
  const toolbarActionIds = [
    "undo-button", "redo-button", "inspector-dock-toggle",
    "toggle-panels-button", "connect-button", "snap-toggle",
    "layout-button", "reset-view-button", "show-welcome-button",
  ];
  let toolbarPinnedIds = new Set(TOOLBAR_DEFAULT_PINNED);
  let toolbarDragState = null;
  const toolbarItemById = new Map();
  function readToolbarPreferences() {
    try {
      const saved = JSON.parse(localStorage.getItem(TOOLBAR_PREFERENCES_KEY) || "null");
      if (Array.isArray(saved?.pinned)) toolbarPinnedIds = new Set(saved.pinned.filter((id) => toolbarActionIds.includes(id)));
      return Array.isArray(saved?.order) ? saved.order.filter((id) => toolbarActionIds.includes(id)) : [];
    } catch { return []; }
  }
  function saveToolbarPreferences() {
    const order = [...toolbarDock.children, ...toolbarLibrary.children].map((item) => item.dataset.toolId);
    toolbarPinnedIds = new Set([...toolbarDock.children].map((item) => item.dataset.toolId));
    try { localStorage.setItem(TOOLBAR_PREFERENCES_KEY, JSON.stringify({ order, pinned: [...toolbarPinnedIds] })); } catch { /* keep current layout for this session */ }
  }
  function refreshToolbarControlLabels() {
    if (!toolbarItemById.size) return;
    toolbarItemById.forEach((item, id) => {
      const action = item.querySelector(".toolbar-action-button");
      const name = action.getAttribute("aria-label") || action.textContent.trim();
      const isPinned = item.parentElement === toolbarDock;
      const pin = item.querySelector(".toolbar-pin-button");
      const handle = item.querySelector(".toolbar-drag-handle");
      pin.setAttribute("aria-label", `${t(isPinned ? "toolbar.unpinTool" : "toolbar.pinTool")}: ${name}`);
      pin.title = pin.getAttribute("aria-label");
      pin.setAttribute("aria-pressed", String(isPinned));
      handle.setAttribute("aria-label", `${t("toolbar.reorderTool")}: ${name}`);
      handle.title = handle.getAttribute("aria-label");
    });
    const editing = toolbarElement.classList.contains("toolbar-customizing");
    const customizeKey = editing ? "toolbar.customizeDone" : "toolbar.customize";
    const customizeLabel = toolbarCustomizeButton.querySelector("span");
    customizeLabel.dataset.i18n = customizeKey;
    customizeLabel.textContent = t(customizeKey);
    toolbarCustomizeButton.setAttribute("aria-label", t(customizeKey));
    toolbarDock.setAttribute("aria-label", t("toolbar.pinnedAria"));
    toolbarLibrary.setAttribute("aria-label", t("toolbar.moreAria"));
    toolbarMoreMenu.querySelector("summary").setAttribute("aria-label", t("toolbar.moreAria"));
  }
  function updateToolbarItemPosition(item, destination, target = null, before = true) {
    if (!destination || !item) return;
    if (target && target !== item && target.parentElement === destination) {
      destination.insertBefore(item, before ? target : target.nextSibling);
    } else {
      destination.append(item);
    }
    saveToolbarPreferences();
    refreshToolbarControlLabels();
  }
  function createToolbarItem(id, orderIndex) {
    const action = document.getElementById(id);
    if (!action) return null;
    action.classList.add("toolbar-action-button");
    const item = document.createElement("div");
    item.className = "toolbar-tool-item";
    item.dataset.toolId = id;
    item.draggable = false;
    const controls = document.createElement("span");
    controls.className = "toolbar-customize-controls";
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "toolbar-drag-handle";
    handle.innerHTML = '<i class="fa-solid fa-grip-lines" aria-hidden="true"></i>';
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "toolbar-pin-button";
    pin.innerHTML = '<i class="fa-solid fa-thumbtack" aria-hidden="true"></i>';
    controls.append(handle, pin);
    item.append(controls, action);
    pin.addEventListener("click", () => {
      const destination = item.parentElement === toolbarDock ? toolbarLibrary : toolbarDock;
      updateToolbarItemPosition(item, destination);
    });
    handle.addEventListener("keydown", (event) => {
      if (!toolbarElement.classList.contains("toolbar-customizing")) return;
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const siblings = [...item.parentElement.querySelectorAll(":scope > .toolbar-tool-item")];
      const next = siblings[siblings.indexOf(item) + (event.key === "ArrowLeft" ? -1 : 1)];
      if (!next) return;
      item.parentElement.insertBefore(item, event.key === "ArrowLeft" ? next : next.nextSibling);
      saveToolbarPreferences();
    });
    handle.addEventListener("pointerdown", (event) => {
      if (!toolbarElement.classList.contains("toolbar-customizing") || event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      toolbarDragState = { item, pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false, destination: null, target: null, before: true };
    });
    handle.addEventListener("pointermove", (event) => {
      if (!toolbarDragState || toolbarDragState.pointerId !== event.pointerId) return;
      const drag = toolbarDragState;
      if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
      drag.active = true;
      drag.item.classList.add("dragging");
      document.querySelectorAll(".toolbar-tool-dock,.toolbar-tool-library").forEach((el) => el.classList.remove("drag-over"));
      const underPointer = document.elementFromPoint(event.clientX, event.clientY);
      const destination = underPointer?.closest("#toolbar-tool-dock,#toolbar-tool-library");
      const target = underPointer?.closest(".toolbar-tool-item");
      if (destination) {
        destination.classList.add("drag-over");
        target?.classList.add("drag-target");
      }
      document.querySelectorAll(".toolbar-tool-item.drag-target").forEach((el) => { if (el !== target) el.classList.remove("drag-target"); });
      drag.destination = destination;
      drag.target = target;
      if (target && destination) drag.before = event.clientX < target.getBoundingClientRect().left + target.getBoundingClientRect().width / 2;
    });
    const finishDrag = (event) => {
      if (!toolbarDragState || toolbarDragState.pointerId !== event.pointerId) return;
      const drag = toolbarDragState;
      toolbarDragState = null;
      drag.item.classList.remove("dragging");
      document.querySelectorAll(".toolbar-tool-dock,.toolbar-tool-library,.toolbar-tool-item").forEach((el) => el.classList.remove("drag-over", "drag-target"));
      if (drag.active && drag.destination) updateToolbarItemPosition(drag.item, drag.destination, drag.target, drag.before);
    };
    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
    toolbarItemById.set(id, item);
    return item;
  }
  function setupToolbarCustomization() {
    const savedOrder = readToolbarPreferences();
    const order = [...savedOrder, ...toolbarActionIds.filter((id) => !savedOrder.includes(id))];
    order.forEach((id, index) => {
      const item = createToolbarItem(id, index);
      if (item) (toolbarPinnedIds.has(id) ? toolbarDock : toolbarLibrary).append(item);
    });
    toolbarCustomizeButton.addEventListener("click", () => {
      const editing = toolbarElement.classList.toggle("toolbar-customizing");
      toolbarCustomizeButton.setAttribute("aria-pressed", String(editing));
      if (editing) toolbarMoreMenu.open = true;
      else toolbarMoreMenu.open = false;
      refreshToolbarControlLabels();
    });
    toolbarLibrary.addEventListener("click", (event) => {
      if (event.target.closest(".toolbar-customize-controls")) return;
      if (event.target.closest(".toolbar-action-button")) toolbarMoreMenu.open = false;
    });
    refreshToolbarControlLabels();
  }
  setupToolbarCustomization();
  $$(".topbar-menu").forEach((menu) => {
    menu.addEventListener("toggle", () => {
      if (!menu.open) return;
      $$(".topbar-menu").forEach((other) => { if (other !== menu) other.open = false; });
      toolbarMoreMenu.open = false;
    });
    menu.addEventListener("click", (event) => {
      if (event.target.closest(".topbar-menu-panel button")) menu.open = false;
    });
  });
  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".topbar-menu,.canvas-tools-menu")) {
      $$(".topbar-menu[open]").forEach((menu) => { menu.open = false; });
      toolbarMoreMenu.open = false;
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const opened = [...$$(".topbar-menu[open],.canvas-tools-menu[open]")];
    opened.forEach((menu) => { menu.open = false; });
    if (opened.length) opened[0].querySelector("summary")?.focus();
  });
  [
    ["#undo-button", "Ctrl/⌘+Z"],
    ["#connect-button", "Ctrl/⌘+Space"],
    ["#snap-toggle", "Ctrl+U"],
    ["#export-button", "Ctrl/⌘+E · export menu"],
    ["#import-button", "Ctrl/⌘+I · import file"],
    ["#align-button", "Alt+Shift+A · align selected nodes"],
  ].forEach(([sel, hint]) => {
    const el = $(sel);
    if (el) el.title = `${el.title ? el.title + " · " : ""}${hint}`;
  });
  canvas.dataset.grid = doc.settings.grid || "dots";
  updateSnapToggle();
  applyPanelPreferences();
  applyThemeState(themeState, { persist: true });
  persistSkinPreferences(skinPreferences);
  $("#workspace-name").value = doc.meta.workspace || "Meu projeto";
  loadLocale().then(() => {
    if (location.hash.startsWith("#project=") || location.hash.startsWith("#projectz=") || location.hash.startsWith("#projectb=")) void consumeProjectDeepLink();
  });
  // Update clock nodes without repainting the whole graph more than once per minute.
  setInterval(() => {
    const clockNodes = visibleNodes().filter((n) => n.type === "datetime");
    if (clockNodes.length)
      clockNodes.forEach((n) => {
        const e = $(`.node[data-id="${CSS.escape(n.id)}"] .node-content`);
        if (e) renderNodeContent(n, e);
      });
  }, 30_000);
})();
