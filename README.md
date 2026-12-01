# Projectium

Projectium is a local-first visual planning canvas for organizing tasks, notes, checklists, references, scripts, charts, groups, and connections. It is a static HTML/CSS/vanilla JavaScript ES-module app with no build step, package installation, server-side API, account, or cloud sync. It can be hosted from a subpath, including GitHub Pages, as long as the project files stay together.

> **Keep an independent backup.** Browser storage and linked-file permissions are conveniences, not a backup under your control. Download JSON backups periodically and store them separately.

## Run and publish

Serve the project over HTTP or HTTPS. Do not open `index.html` as `file://`, because ES modules and locale files need an origin.

```bash
git clone <repository-url>
cd <repository-directory>
python3 -m http.server 8000
```

Open `http://localhost:8000`. For GitHub Pages, publish the project root without changing its relative asset paths. Projectium has no build or runtime JavaScript dependency. Font Awesome Free 6.4.2 is loaded as a pinned stylesheet with Subresource Integrity.

## Features

Nodes can be dragged, resized, recolored, assigned icons, pinned, selected together, and grouped. Groups can be moved, resized, and collapsed. The canvas supports touch-capable pointer input, zoom, pan, search, filters, dependency-aware auto-layout, and keyboard navigation. The compact canvas toolbar has a customization mode to pin, unpin, and drag-reorder tools; its layout is saved in the browser. File and Info menus open on click, stay open while choosing an option, and close one another when switched. On phones and tablets, toolbar labels collapse to icon controls and the library and alignment windows adapt to the available viewport. The inspector can be docked or used as a draggable, resizable floating panel. The Align window (Alt+Shift+A; Ctrl+T is reserved by browsers) aligns a multi-selection on the X or Y axis to the first selected anchor; the anchor is highlighted in yellow. Tasks expand to fit their content until manually resized.

Task nodes support subtasks. Todo Lists support one child level, completion roll-up, reordering, indenting, and collapse/expand. Task states are `unlocked`, `doing`, `blocked`, and `done`; Next Up, Blocked, All, and Done views filter task states. References accept HTTP(S) URLs. Script nodes display code with lightweight highlighting; scripts are not executed. Charts render Pie, Bar, and Line visualizations from labeled values. Shortcut nodes can link to multiple workspace nodes.

Media nodes support direct image, video, audio, and link previews, as well as web embeds for supported providers. Embeds load directly from their providers, which may receive ordinary connection data and apply their own privacy, permission, and embedding policies. Contacts nodes provide labeled links for common services. Datetime nodes display the current local clock or a chosen date and time.

Connections can be `depends` or `relates`. Dependency cycles are prevented. Expanded groups allow connections to pass through their transparent interior, with routes kept clear of the group header; collapsed groups use their visible boundary for external connections. Wires render below nodes. The app also includes dark and light modes, skins, accent palettes, and JSON, SVG, PNG, JPG, and Markdown exports. JSON backups and share URLs use the browser's native `CompressionStream("deflate")` when available; compressed backup downloads use the `.json.deflate` suffix and can be imported directly. Self-opening HTML exports compress their embedded workspace too. Older uncompressed JSON files, HTML exports, and `#project=` links remain supported. Image exports include type-specific content for Media, Code, Datetime, Contacts, Todo, Task, and Chart nodes. The Library button searches and imports public flowcharts from the Projectium library; choose whether to replace the canvas or merge into the active workspace. Ctrl/Cmd+E opens Export and Ctrl/Cmd+I opens the file importer. A responsive top bar, touch-friendly dialogs, and compact mobile layouts support phones and tablets.

### Compression Methods
> Old

On the **Old** Compress method for the JSON and URLs we used a system of:
``JSON -> Deflate -> Base64 Encode -> Parameter URL(If a share Link or HTML)``
``Parameter URL -> Base64 Decode -> Inflate -> JSON``

> New

On the **New** One we use a *Binary Object Serialization* to cut off some unecessairy syntax.
``JSON -> MAGIC + schema table + BOS data -> Deflate -> Base64 Encode -> Parameter URL``
``Parameter URL -> Base64 Decode -> Inflate -> MAGIC + schema table + BOS data -> JSON``

> Results

The results aren't nearly what we expected, we was thinking on a cut of at least ``5.7`` times minus chars.
But we got on a real test a reduction of less than ``5%``.

```
25271(BOS + Deflate + Base64)
26353(JSON + Deflate + Base64)

4,11% Reduction (1.082 Characters)
```

## Workspace storage and recovery

Projectium opens a workspace picker for continuing a workspace, creating a browser-only or file-linked workspace, opening a JSON file as a separate workspace, or importing and merging JSON. The active document is saved in IndexedDB; OPFS can mirror the document where available. The app keeps limited recovery snapshots and coordinates same-workspace tabs. Linked-file writes depend on browser support and permission. A newer linked-file revision is not silently overwritten.

Browser storage cannot prevent explicit site-data cleanup, device loss, quota exhaustion, or every storage failure. Safari and other browsers may apply storage-removal policies. A persistent-storage grant is not a guarantee. Export a JSON backup to keep an independent copy.

Useful references: [MDN persistent storage](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist), [MDN OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), [MDN `showSaveFilePicker()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker), [Chrome File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), and [WebKit Tracking Prevention](https://webkit.org/tracking-prevention/).

## Projectium JSON and imports

A workspace uses the v1 envelope: `format: "projectium"`, `version: 1`, `meta`, `viewport`, `settings`, `nodes`, and `edges`. Type-specific data is stored on each node. Every node and edge needs a unique ID; edges point to existing node IDs and use the `depends` or `relates` kind. Groups cannot be children of other groups, and ordinary nodes can belong to a top-level group. Older flat Todo Lists remain supported. The importer validates the document and can replace the current workspace or merge records into it.

### PNG with editable Projectium metadata

Choose **PNG + Project** in Export to render the canvas as a regular PNG and append a custom `iTXt` chunk with keyword `Projectium.Workspace`. The chunk contains a versioned Base64 representation of the complete workspace JSON compressed with DEFLATE, and its CRC32 is checked on import. The existing PNG image chunks are copied unchanged, so standard viewers display the image normally. Importing a valid Projectium PNG stages its workspace for replacement or merge; a regular PNG without this metadata can instead be added to the canvas as an image node. Project JSON is limited to 16 MiB before compression and the metadata chunk to 22 MiB to bound memory use. A damaged checksum or unsupported metadata version is rejected with an import error.

[`examples/projectium-demo.json`](examples/projectium-demo.json) is an importable sample workspace showing the available node types and canvas features.

# Nodes

## Task

A Task represents an actionable step. It can include a description and subtasks, and can be marked complete. Dependency edges determine whether its status is `unlocked`, `doing`, `blocked`, or `done`.

## Note

A Note is a free-form space for context, decisions, reminders, or other project information. Resize it to fit longer text.

## Group

A Group visually organizes related nodes. Drag nodes into or out of a group, move the group, or resize and collapse it. Connections involving child nodes remain visible and route around the group header.

## Reference

A Reference stores an HTTP or HTTPS URL as a clickable link on the canvas, useful for documentation, websites, and external resources.

## Script

A Script stores source code and displays it with lightweight syntax highlighting for supported languages. The editor helps organize code snippets; it does not run the code.

## Todo List

A Todo List contains checkable items and can have one level of child items. Parent completion reflects its children. Items can be reordered, indented, collapsed, or expanded.

## Chart

A Chart turns labeled numeric values into a Pie, Bar, or Line visualization. Edit its type and data in the inspector.

## Shortcut

A Shortcut provides quick navigation to one or more other nodes in the active workspace. Choose its destinations from the inspector.

## Media

A Media node previews an image, video, audio source, or link. Its embed mode supports selected web providers and direct media URLs. Embedded content is loaded from the external provider and may be subject to that provider's permissions and policies.

## Contacts

A Contacts node groups labeled service or person links into cards. Add, edit, and remove contacts in the inspector; resize the node to change the card layout.

## Datetime

A Datetime node displays either the current local date and time or a custom value. Choose the date format, 12- or 24-hour clock, and whether to show the date, time, or both. The preview scales to use the node's available space.

## Connections

Connections link two nodes. Use `depends` when one task blocks or unlocks another, or `relates` for a general relationship. The app prevents dependency cycles and supports free and orthogonal routing with spaced, dotted, or continuous lines.


# Licensing, Testing and Credits
## Tests and practical scale

Projectium uses Node's built-in test runner; no `package.json` or `npm test` command is required. Run the tests with:

```bash
node --test tests/projectium-core.test.js
node --experimental-default-type=module --test tests/workspace-storage.test.js
```

The tests cover validation and normalization, Todo and Task status, dependency cycles, group routing, viewport culling, connection ports, obstacle routing, auto-layout, and workspace migration and storage behavior. They do not simulate browser IndexedDB, OPFS, dialogs, external media-provider permissions, or pointer interaction.

Canvas rendering is limited to the viewport plus overscan. A conservative working budget is about **100 in-view nodes and 200 in-view edges**; this is a design guideline, not a measured limit. For larger canvases, group related nodes, collapse groups, and filter or search before editing.

## Source and licensing

- `index.html` contains the app shell, inspector, controls, and dialogs.
- `static/js/app.js` coordinates rendering, editing, canvas interaction, imports, exports, and workspace UI. `static/js/projectium-core.js` contains validation and graph/layout rules. `static/js/workspace-storage.js` owns browser storage, snapshots, file handles, and recovery.
- `static/css/` contains the app styles and themes. `locales/` contains English and Brazilian Portuguese UI copy. `examples/` contains importable workspaces; `tests/` contains the Node test files.

Projectium is MIT licensed. Review the applicable [Font Awesome Free license](https://fontawesome.com/license/free) when redistributing or modifying the pinned icon stylesheet.
Connections can be `depends` or `relates`. Dependency cycles are prevented. Expanded groups allow connections to pass through their transparent interior, with routes kept clear of the group header; collapsed groups use their visible boundary for external connections. Wires render below nodes. The app also includes dark and light modes, skins, accent palettes, and JSON, SVG, PNG, JPG, and Markdown exports. JSON backups and share URLs use the browser's native `CompressionStream("deflate")` when available; compressed backup downloads use the `.json.deflate` suffix and can be imported directly. Self-opening HTML exports compress their embedded workspace too. The Export dialog has independent replacement-file targets for each tab in browsers that support the File System Access API; otherwise, exports download normally. Older uncompressed JSON files, HTML exports, and `#project=` links remain supported. Image exports include type-specific content for Media, Code, Datetime, Contacts, Todo, Task, and Chart nodes. The Library button searches and imports public flowcharts from the Projectium library; choose whether to replace the canvas or merge into the active workspace. Ctrl/Cmd+E opens Export and Ctrl/Cmd+I opens the file importer. A responsive top bar, touch-friendly dialogs, and compact mobile layouts support phones and tablets.
