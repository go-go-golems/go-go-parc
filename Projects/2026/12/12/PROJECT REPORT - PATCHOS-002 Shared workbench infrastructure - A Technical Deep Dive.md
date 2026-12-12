---
title: "PATCHOS-002 – Shared workbench infrastructure"
aliases: ["PATCHOS-002 report"]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
tickets: [PATCHOS-002]
tags: [project-report, patchos, typescript, browser]
status: active
---

# Shared workbench infrastructure

Can two browser products share the same compiler without sharing the current session? An editor can outlive dozens of compiles. Its document must load before a compiler exists, and it should keep working when a compiler is replaced. The first build experiment therefore starts with an editor and a real Pulse program, then measures the cost of packaging that small application.

## The operation under study

The supported outputs are standalone Chromium HTML documents. Each selects its own entry script, styles and packed workers. Pulse also emits its existing hosted bundle. Extract the esbuild and CTK document generation from workbench/build.mjs. Keep entry points explicit and import the existing editor, compiler and report modules directly in the same pnpm package. A second package would duplicate the linked dependency graph and the backend patch.

```text
Entry points → esbuild → packed workers and hashed document → dist
```

The two entry scripts choose which components execute. A shared Node module resolves the compiler-toolkit source condition and takes a list of stylesheets, a worker table and the entry file. It compiles each independently. This preserves a useful distinction between importing a module into a page and making its source available for a worker. The former evaluates code immediately. The latter stores bytes until a service starts.

### Why the hash matters

The toolkit escapes inline script text and generates a hash for the browser policy. Changing the script afterwards would invalidate that hash. The page builder instead changes the worklet URL directive, leaving the script bytes intact. The offline build disallows connections. The hosted variant uses same-origin connections to reach Slop. Packed blobs use the toolkit’s gzip and base64 encoding so the document can be opened without fetching a sibling file.

Reusing the exact npm resolution context matters here. The toolkit backend change is applied to temporary sources by the existing plugin. A second frontend that accidentally resolves the unpatched backend could still produce valid sound while losing the instruction contributors required for inspection.

![Shared editor and compiler graph](_assets/patchos-002.png)

Shared editor and compiler graph. In the integrated desktop the Pulse JSON occupies the center pane. The graph at right comes from the compiled processor. Both are available before the first Play request. This capture shows the shared modules in their eventual host.

## Reading the implementation

This excerpt from `workbench/document.mjs` records the implementation at the PATCHOS-002 milestone. The line range starts at 1. Read it alongside `workbench/build.mjs` and `workbench/os/build.mjs` and `workbench/os/main.tsx`.

```typescript
import { toolkit } from './toolkit.mjs'
import { build } from 'esbuild'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { singleHtml, packBlob } from '@go-go-golems/ctk-workbench/build'

async function bundle(entry) {
  const result = await build({
    entryPoints: [entry],
    plugins: entry.includes('compiler') ? [await toolkit()] : [],
    bundle: true,
    write: false,
    minify: true,
    jsx: 'automatic',
    conditions: ['ctk-source'],
    nodePaths: ['node_modules'],
    platform: 'browser',
  })
  return result.outputFiles[0].text
}
const css = await readFile(
  new URL(import.meta.resolve('@go-go-golems/ctk-workbench/workbench.css')),
  'utf8',
)
export async function documentPage({
  name,
  title,
  entry,
  styles,
  workers,
  hosted,
}) {
  const page = singleHtml({
    title,
    connect: "'none'",
    body: '<div id="app"><header></header><main class="dock"></main></div>',
    css:
      css +
```

## Reproducing the observation

From `workbench/` in the Pulse repository, with the toolkit submodule initialized and the pnpm packages installed, run the following.

```sh
pnpm typecheck && pnpm check && pnpm build && pnpm os && pnpm check:os
```

The existing build produced 1,051,795 bytes before and after extraction. The first PatchOS document with a JSON editor and no services produced 816,419 bytes. Equal length is a useful regression signal but cannot prove byte equality. The original checks compared 17 processor presets over consecutive buffers, and the new entry read all 17 presets from that same bank.

## Failure analysis and limits

The first `pnpm typecheck` reported TS2591 for node:crypto and Buffer. Including the entire os folder had pulled Node build scripts into the browser compilation. Selecting the TypeScript source extensions, as the Pulse target does, fixed the error. The build itself exercises the Node scripts.

The first entry is intentionally an editor probe. The final distribution must be exercised in Chrome with actual worker scripts, audio unlocked by a user gesture and networking disabled. Track file size as services arrive to distinguish the editor cost from additional worker bundles.

## Project references

The original design is in `ttmp/2026/12/12/PATCHOS-001--patchos-browser-operating-system-and-programmable-services/sources/patchos-design.md`, sections 2, 14. The corresponding `PATCHOS-002` ticket records the implementation and checks. The files quoted here belong to `2026-12-13--pulse-ir`. The project report describes this milestone, so later tickets can extend its interfaces.
