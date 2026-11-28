# Projectium implementation plan

## Scope and decisions

Keep Projectium as a static HTML/CSS/JavaScript ES-module app for GitHub Pages. Do not add a framework or third-party runtime JavaScript. Preserve the v1 `format: "projectium"` document shape and treat new fields as optional so legacy flat Todo lists and prior workspaces still load. Keep Font Awesome Free 6.4.2 as the existing CSS icon dependency and use the supplied root `favicon.svg`; do not generate or replace that asset.

Replace the synchronous localStorage document write path with an asynchronous workspace repository. IndexedDB is the current working copy, OPFS is a revisioned mirror, and the File System Access API is an optional linked-file sink where supported. Each persisted edit receives a monotonically increasing workspace revision; a single 2-second serialized queue writes IndexedDB first, then OPFS, then the linked file when permission is granted. A failed mirror or file write must not make an uncommitted edit appear saved. Startup compares available revisions and presents explicit choices on divergence rather than silently overwriting data. Existing `projectium:document:v1` data is imported once into the new repository.

Add a startup workspace picker for continue, new browser/file-linked workspace, open JSON, and import/merge. Add bounded IndexedDB snapshots, a multi-tab read-only guard, file reconnect/save-as recovery, durable-storage reporting, manual downloads, and a first-run storage explanation. Treat browser persistence as best-effort; feature-detect APIs and keep the app useful if any optional API is denied or unavailable. Register a small same-origin service worker and web manifest to support installation and offline shell resources; use the Safari home-screen install path only as a recommendation, not a guarantee against all data loss.

Place the inspector after the workspace in the DOM and dock it on the canvas's right at desktop widths. Persist its docked/undocked preference and width in the existing `projectium:panels:v1` record. When undocked, open it as a floating window near the pointer or selected node, clamp it to the viewport, and avoid covering the node being edited. At narrow widths, use a right-side drawer. Keep visible focus, semantic labels, theme tokens, reduced-motion behavior, and touch-sized controls across the existing skins and palettes.

Add a one-level `children` array to Todo List items. A parent with children is partial when some children are complete and done when all are complete; toggling the parent cascades completion to its children. A leaf toggles independently. Indent creates a child under the previous eligible sibling; outdent promotes a child after its parent. Parent deletion removes its children. When a preview is short, child rows collapse before top-level parent summaries. Todo List completion can satisfy incoming `depends` edges only when it has at least one top-level item and every top-level item, including its children, is complete.

Address the remaining trust gaps in the same native app: undo/redo for canvas and import operations; keyboard navigation; dependency-cycle warnings; merge reports; canvas search; explicit non-nested group rules and collapsed-edge routing; touch/pointer behavior; unit tests for validation, task status, edge routing, and auto-layout; a conservative documented DOM performance budget; and a maintained importable roadmap.

## Implementation approach

- `projectium-core.js` will own pure schema validation/normalization, Todo completion rollups, dependency-cycle checks, edge-routing helpers, and layout helpers that can be tested with Node's built-in test runner.
- `workspace-storage.js` will own IndexedDB (`workspaces`, `snapshots`, and small `appMeta` stores), OPFS mirrors, localStorage migration, revision resolution, snapshot retention, file-handle persistence, serialized writes, backup metadata, and BroadcastChannel coordination.
- `app.js` will await workspace bootstrap before enabling canvas editing, host the workspace picker/recovery UI, and keep rendering, node editing, canvas gestures, inspector, theme state, and exports coordinated with the storage controller.
- `index.html`, `style.css`, `app-components.css`, and `themes.css` will add accessible workspace/recovery dialogs and right-docked/floating inspector states while retaining the existing skin/palette token system.
- `manifest.webmanifest` and `service-worker.js` will provide same-origin install metadata and cache the static shell/locales without introducing remote JavaScript.
- `locales/en.json` and `locales/pt-BR.json` will contain the new user-facing strings. `README.md`, `TODO.md`, and `projectium-roadmap.json` will describe the data model, browser limits, reference audit, and remaining work.
- `tests/` uses Node's built-in `node:test` runner. The mixed CommonJS and ES module test files run separately with Node's native module flags; the production app remains a static no-build project with no `package.json` requirement.

## Design description

- **Design movement:** Continue the existing dark-first, creator/developer workbench with project-specific skins rather than imposing a generic component-library aesthetic.
- **Core principles:** Canvas remains primary; edits have an explicit saved/recoverable state; controls stay legible and keyboard/touch operable; the active skin and palette theme every new surface.
- **Color philosophy:** Use the existing semantic `--color-*` roles for surfaces, text, borders, actions, focus, and status. Keep accents meaningful and never rely on color alone for completion, error, or selection.
- **Layout paradigm:** A three-part spatial workbench: navigation, flexible canvas, and right-docked inspector. Undocked, the inspector becomes a pointer/node-adjacent floating window; on narrow screens the docked inspector becomes a contained right-side drawer.
- **Signature elements:** The user's Projectium favicon mark; a quiet canvas grid with routed vector edges; compact state badges using the selected palette.
- **Interaction philosophy:** Native buttons, inputs, dialogs, and pointer events; keyboard equivalents for drag-dependent actions; saves announced only after durable writes complete; explicit choices for recovery conflicts.
- **Animation:** Short state transitions only. Honor `prefers-reduced-motion`; do not animate storage warnings or saved-state changes continuously.
- **Typography system:** Keep the current system sans-serif stack for interface text and monospace for Script content. Preserve existing size hierarchy and use fluid sizing only where the current shell already does.
- **Brand essence:** A local-first visual planning canvas for people who need tasks, context, and dependencies together; **clear, steady, spatial**.
- **Brand voice:** Direct, calm, and specific. Example lines: “Saved in this browser. Download a backup before switching devices.” “This file is newer than the browser copy; choose which version to keep.”
- **Wordmark and logo:** Retain the existing Projectium wordmark treatment and use only the supplied `favicon.svg` for the application mark. No generated replacement icon.

## Project structure

- `index.html`: app shell, menus, inspector, dialogs, workspace picker, storage explanation, and import/export controls.
- `app.js`: application state, bootstrap coordination, canvas rendering/gestures, editor, themes, and import/export UI.
- `projectium-core.js`: pure workspace schema and domain rules shared by app and tests.
- `workspace-storage.js`: IndexedDB/OPFS/file-save/snapshot/multi-tab repository.
- `style.css`, `app-components.css`, `themes.css`, `theme.js`: base layout, reusable components, project skins/palettes, and appearance persistence.
- `locales/en.json`, `locales/pt-BR.json`: interface translations.
- `manifest.webmanifest`, `service-worker.js`: install metadata and same-origin static cache.
- `tests/`: Node unit tests for validation, task statuses, edge routing, and auto-layout.
- `examples/projectium-demo.json`, `projectium-roadmap.json`: importable v1 workspaces; `projectium-project-status.json` remains the separate status register.
- `README.md`, `TODO.md`: usage, storage limitations, browser fallback, reference/license audit, project structure, and tracked outcomes.
