# Projectium

Projectium is a local-first planning canvas that combines tasks, notes, checklists, references, scripts, charts, groups, and dependency edges. It is a static HTML/CSS/vanilla JavaScript ES-module app with no build step, package installation, server-side API, account, or cloud sync. It can be served from a subpath, including GitHub Pages, as long as relative files stay together.

> **Keep a backup outside the browser.** IndexedDB, OPFS, persistent-storage requests, service-worker caches, and linked-file permissions are browser features, not a backup under your control. Download JSON backups periodically and store them separately.

## Run and publish

Serve the project over HTTP or HTTPS; do not open `index.html` as `file://`, because ES modules and locale fetches require an origin.

```bash
git clone <repository-url>
cd <repository-directory>
python3 -m http.server 8000
```

Open `http://localhost:8000`. For GitHub Pages, publish the static project directory without changing its relative asset paths. The project uses the supplied `favicon.svg`; it is retained unchanged. The manifest and service worker are same-origin and optional. No build or runtime JavaScript dependency is required. Font Awesome Free 6.4.2 is used as a pinned stylesheet with Subresource Integrity for icons.

## Features

The canvas includes Task, Note, Group, Reference, Script, Todo List, and Chart nodes. Nodes can be dragged, resized, recolored, assigned an icon, pinned, multi-selected, and grouped. Groups can be resized and collapsed; nodes can be moved with their groups. The canvas supports pointer input, including touch-capable pointer events, zoom and pan, search, filters, dependency-aware auto layout, and keyboard node/edge navigation. The inspector docks on the right as a resizable panel. When undocked, selecting a node opens a floating window near the pointer (or the node for keyboard selection), clamped to the viewport and positioned to avoid covering that node. Narrow-screen docked mode remains a right-side drawer.

Task nodes support child subtasks. Todo Lists support a single child level with add, indent, outdent, reorder, delete, collapse/expand, and parent completion roll-up. Toggling a parent cascades to its children. Legacy flat v1 Todo lists remain accepted. A Todo List only satisfies incoming `depends` edges when it has at least one top-level item and every parent and child item is complete. Task states are `unlocked`, `doing`, `blocked`, and `done`; Next Up, Blocked, All, and Done views filter task states.

Reference nodes accept HTTP(S) URLs. Script nodes provide a lightweight highlighter for HTML, JavaScript, CSS, Python, Rust, C/C++, C#, Objective-C, Lua, and Luau; code is displayed, not executed. Tab and Shift+Tab indent and outdent code. Chart nodes render Pie, Bar, and Line charts from labeled numeric values using browser-native SVG. Connections can be `depends` or `relates`; dependency cycles are prevented, and collapsed groups route external edges to their visible boundary while hiding internalized edges. Connection geometry supports free/orthogonal curves and spaced/dotted/continuous lines.

Projectium includes dark/light modes, six skins (Default, Cyberpunk, Discord, Solo Leveling, Xbox 360, and Windows XP), and accent palettes. JSON, SVG, PNG, JPG, and Markdown exports are available from the export interface. Image export can filter Next Up, Blocked, or Done tasks. Markdown export describes groups, statuses, nested Todo items, and connections. The demo and roadmap are importable v1 workspace documents; `projectium-project-status.json` is a separate status register.

## Workspace storage and recovery

On startup, Projectium opens a workspace picker for continuing a workspace, creating a browser-only or file-linked workspace, opening a JSON file as a separate workspace, or importing/merging JSON. A first-run notice explains browser cleanup risks and backup choices. It specifically identifies Opera GX GX Cleaner, Brave Forgetful Browsing, clear-on-exit/site-data controls, and Safari's seven-day policy for ordinary Safari site data. The notice recommends a linked file in a supporting Chromium browser, adding Projectium to Safari's Home Screen, or periodic downloads. None of the browser APIs is described as a user-controlled backup.

The active document is saved to an IndexedDB workspace record containing `id`, `name`, `doc`, `revision`, `updatedAt`, `fileHandleId`, `lastFileWriteRevision`, and `lastManualExportRevision`. Each committed save advances the revision; the app awaits IndexedDB before announcing that revision as saved. When available, OPFS mirrors workspace JSON and startup recovery compares revisions. First run requests persistent storage and displays exactly **“Durable browser storage: on”** or **“Durable browser storage: off”**. A denied or unavailable grant does not prevent the app from using its fallback. Existing `projectium:document:v1` data is migrated once; the original localStorage value is retained.

Linked JSON file writes are optional and depend on browser support and permission. On compatible Chromium implementations, users can reconnect or choose Save as, and the app serializes/coalesces writes after edits. A newer file revision is never silently overwritten; the user can keep the file, keep the browser copy, or save a copy first. Firefox and Safari can use browser storage and periodic manual downloads. The **Save to disk** control downloads a JSON backup and shows the last-backup time. Beforeunload is armed only when the linked file is behind, or when there is no recent manual export and no linked file.

Projectium keeps up to 10 recovery snapshots per workspace, within a 5 MiB total snapshot budget, and coordinates same-workspace tabs with `BroadcastChannel`; a second tab becomes read-only while another tab owns editing. The memory-only fallback also preserves workspace state while switching workspaces in the same page session.

These protections cannot defeat explicit browser cleanup, device loss, quota exhaustion, or all storage failures. OPFS is origin-private and is removed when site data is cleared. WebKit documents a seven-day limit on script-writable storage for ordinary site data without user interaction; its limited Home Screen web-app exception is not immunity from all deletion. A persistent-storage grant is a browser decision, not a guarantee. See [MDN: persistent storage](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist), [MDN: OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), [MDN: `showSaveFilePicker()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker), [Chrome: File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), and [WebKit: Tracking Prevention](https://webkit.org/tracking-prevention/).

**Browser validation caveat:** the storage APIs and dialogs are implemented with feature detection and fallback paths, but they have not been exercised in a real browser in this development pass. Browser-specific permissions, quota behavior, OPFS recovery, Safari installation behavior, and live file conflicts should be verified in supported target browsers before depending on them for important data.

## Projectium JSON and imports

A workspace uses the v1 envelope: `format: "projectium"`, `version: 1`, `meta`, `viewport`, `settings`, `nodes`, and `edges`. Nodes have unique IDs and a supported type. Type-specific data includes Task `subtasks`, Todo `items` with optional one-level `children`, Reference `url`, Script `language` and source `content`, and Chart `{ type, data }`. Each edge has a unique ID, `from`, `to`, and `kind` (`depends` or `relates`). Older v1 flat Todo lists are still valid. Todo grandchildren and malformed child data are rejected. Group nodes cannot be children of other groups; ordinary nodes may belong to a valid top-level group.

The importer validates document structure, IDs, node and edge types, endpoints, group membership, and Todo children. Import can replace or merge. Merge reports additions and skipped records, including duplicate IDs, missing endpoints, duplicate relationships, and dependency cycles. Replace and merge changes participate in undo. Keep a separate backup before large imports.

`projectium-roadmap.json` is maintained as an importable Projectium v1 document. `examples/projectium-demo.json` demonstrates the node types and canvas systems.

## Tests and practical scale

The source uses Node's built-in tests; there is intentionally no `package.json` or `npm test` command. Run the test files separately because one is CommonJS and one is an ES module:

```bash
node --test tests/projectium-core.test.js
node --experimental-default-type=module --test tests/workspace-storage.test.js
```

The tests cover validation (including legacy flat lists and Todo children), Todo/task status, dependency cycles, collapsed-group routing, auto-layout bounds/non-overlap, workspace migration, debounce/coalescing, snapshots, and linked-file conflict behavior. They do not simulate browser IndexedDB, OPFS, dialogs, or pointer interaction.

The canvas renders DOM nodes and SVG edges, so rendering and hit-testing cost grow with the visible graph. A conservative working budget is about **100 visible nodes and 200 visible edges**; this is a design guideline, not a measured benchmark or hard runtime limit. For larger canvases, group related nodes, collapse groups, and filter/search before editing.

## Source and reference audit

- `index.html` contains the app shell, inspector, controls, dialogs, picker, and recovery surfaces.
- `app.js` coordinates rendering, editing, canvas interaction, imports, exports, and workspace UI. `projectium-core.js` holds validation and graph/layout rules. `workspace-storage.js` owns IndexedDB, OPFS, snapshots, file handles, backups, and tab ownership.
- `style.css`, `app-components.css`, and `themes.css` define the layout and visual system; `theme.js` and `utils.js` support preferences and shared helpers.
- `locales/en.json` and `locales/pt-BR.json` contain English and Brazilian Portuguese UI copy. `manifest.webmanifest` and `service-worker.js` provide same-origin install metadata and static-shell caching.
- `examples/` contains the demo workspace. `projectium-roadmap.json` is an importable roadmap; `projectium-project-status.json` is not a workspace document.

The nested `todo-list-app-with-es6.zip` archive contained exactly `README.md`, `LICENSE.txt`, `src/style.scss`, `src/script.js`, `dist/index.html`, `dist/style.css`, and `dist/script.js` under its `todo-list-app-with-es6/` directory. Its README identifies a standalone CodePen example at [knyttneve's CodePen](https://codepen.io/knyttneve/pen/mddGVjB). The separate MIT `LICENSE.txt` names Mert Cukuren and the CodePen URL. The archive was classified as an unrelated standalone Todo UI sample rather than Projectium source or a dependency; its code is excluded and is not shipped as-is.

`awesome-web-components` is a reading list; Uiverse is visual inspiration; shadcnblocks Todo 10 is a Pro React visual reference only. No source from those projects was added, and no third-party runtime JavaScript was introduced. The existing Font Awesome CSS stylesheet is the only third-party icon asset. Review the [Font Awesome Free license](https://fontawesome.com/license/free) when redistributing or modifying it.
