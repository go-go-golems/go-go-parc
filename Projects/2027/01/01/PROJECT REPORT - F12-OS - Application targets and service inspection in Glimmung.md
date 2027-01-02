---
title: Application targets and service inspection in Glimmung
tags: [project, f12-os, desktop, microkernel, javascript]
status: complete
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 034d1d1e8275e7a30c0473bea98ff83bcecc8a8f
ticket: F12-APP-NAMES
---

# Application targets and service inspection in Glimmung

Glimmung is an operating system for the Framework Laptop 12. Its graphical desktops share a local browser and a set of replaceable services. A service receives messages addressed to a name. An application gives a person something they can open and use. The distinction matters when the desktop needs to restore a workspace after the programs that drew it have ended.

The [F12-APP-NAMES investigation](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/index.md) began with a proposal to rename applications. The resulting change puts the distinction in the desktop catalogue and the saved layout. One physical test explains the decision particularly well. Two windows of Clock kept their identities after being closed and restored, while both received new graphics storage. The two dials were instances of `app:clock`. A third window, `svc:clock/ui`, showed the settings of the time service.

## Desktop architecture

Classic arranges documents in resizable tiles. Each document runs in a browser frame with its own DOM, the objects representing the elements of the page. Paper can instead create an application as a component in the main document and move it between panes. Both run inside the local Browser. A separate service called Page hosts external websites.

Three programs participate when a window opens. Desk stores the arrangement. Web supplies descriptions of services and serves the documents. The browser host resolves the user's choice and mounts a view. If the view needs a graphics surface, the drawing and composition services manage that surface through their existing interfaces.

The original Classic window names combined several pieces of information. A string such as `inside log 2` selected the generated inspector for the log service and distinguished a second copy. Paper used a set of names formed by merging its packages and local tools with the live service list. A shared spelling could silently eliminate one choice.

[The original inventory](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/sources/identities.txt) found seven Paper package keys and 51 custom service pages. Three keys occurred on both lists. A union of bare keys had 55 entries. The difference between 58 source entries and 55 keys measured name collisions. Counting runnable applications requires a separate definition. For example, Desk itself has a custom page because it hosts the other pages.

| Shared spelling | Paper's original package | Classic's service page |
|---|---|---|
| clock | Analog dial and calendar | Local time and zone settings |
| ink | Shape drawing component | Controls for the pen sheet |
| notebooks | A text draft in browser storage | Books of pen strokes |

The last row rules out treating the two documents as alternate presentations of one object. [The text editor](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/apps/notebooks/notebooks.js) uses the browser storage key `paper.note`. [The notebooks service](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/services/notebooks/service.js) manages pages of strokes. A restore operation has to choose the correct storage model before it can render either view.

## Catalogue and lookup

A launch target is the key the desktop resolves when a person selects an entry. Its spelling encodes the user's intended operation. A menu badge could distinguish two entries while visible, but it would leave the saved value ambiguous. Extending the kernel's endpoint grammar would still leave the local text editor without a recipient. The implementation uses a shared JavaScript catalogue and keeps existing service lookup.

| Key | Operation | Resolver result in Classic |
|---|---|---|
| `app:clock` | Open an independent dial | Local component document |
| `svc:clock/ui` | Change the time zone | Custom service page |
| `svc:clock` | Inspect the time service | Generated inspector |
| `app:notes` | Edit the text draft | Local component document |
| `app:pen-books` | Manage stroke books | Notebooks UI |
| `app:browser` | Browse external sites | Page UI |
| `svc:browser` | Inspect the desktop host | Local Browser inspector |

[The shared script](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/desktop/targets.js) performs two related operations. Its parser extracts a target, an instance ordinal and an optional fragment. Desk can perform that step without knowing which services are running. The live catalogue combines built-in routes with the current service descriptions. It supplies the document address, the underlying endpoint when one exists, and metadata such as recording privacy.

```text
          typed selection or saved leaf
                        |
                   parse key
                  /         \
        window identity     target
                              |
                    catalogue lookup
              /              |             \
      local component    service UI     inspector
```

The catalogue assigns the application role explicitly. A service with a custom page for an application receives the registered application key. Other custom pages use the service's UI suffix. Every advertised service can have an inspector. The desktop excludes its own hosting page from the list of embeddable controls. Actions such as starting the saver remain separate commands. Restoring a window cannot replay a saved action.

Classic Find also accepts JavaScript expressions. Punctuation used to select its command path. A misspelled qualified name must remain a search. [Find](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/desktop/classic/find.js) now recognizes qualified input before its prompt fallback. The browser test submits an unknown application and watches for any evaluation request containing that input.

## Window identity and persistence

[Desk](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/services/desk/service.js) accepts the following arrangement. A row places the children side by side. The same launch target can occur more than once.

```js
await services.desk.keep("Dials", {
  row: ["app:clock", "app:clock", "svc:clock/ui", "svc:page"]
})
```

The first leaf keeps its target as its window key. The second would collide with the first, so Desk chooses the next free ordinal. This is the row recorded in the [hardware run](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/notes/hw-runs/2027-01-01-names-panel2.txt).

```json
{"row":["app:clock","app:clock@2","svc:clock/ui","svc:page"]}
```

The suffix belongs to an instance within the arrangement. Closing the first window leaves the second addressable as `app:clock@2`. A fragment such as `#ssd.health` in `app:docs#ssd.health` points inside a document. It stays outside the instance key. A pin stores only a target. Classic uses local recency to select a matching window, and its duplicate command creates another.

The new settings are `layouts`, `current` and `pinned`. Older bare-name arrangements and pins are ignored. The change deliberately omits a legacy reader. Restoring a window rebuilds the view. For the dial, the Night control belongs to the component instance. For the text editor, two instances refer to the same stored draft. Separate windows alone provide no document synchronization.

Paper retains one local component for each of its packages. When the chosen key has no local presentation, [Paper](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/desktop/paper/paper.js) passes it to the desktop coordinator. The coordinator waits for the requested environment revision before presenting the target in Classic. The transfer passes a key. It does not transfer the original DOM node or the active graphics allocation.

## Native drawing in an independent frame

[Classic's component host](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/apps/window.js) runs a factory for each frame. That made a hidden assumption in the Clock package measurable. The original full-screen dial used its document's viewport width to convert CSS dimensions to display pixels. In the top-level document this was also the desktop width. Inside the new frame these quantities differed.

The [first instrumented trial](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/notes/hw-runs/2027-01-01-names-scale.txt) recorded a desktop width of 2560 CSS pixels, a frame width of 630 and a dial width of about 510. A [paired measurement](https://github.com/wesen/2026-12-24--f12-os/blob/88d1cf7294b3505fc0f0ac1fd127ed3049ddf45d/notes/hw-runs/2027-01-01-names-pixels.txt) on the F12 distinguished the 2560 × 1600 CSS viewport from the 1920 × 1200 physical panel. The top and bottom edges of the dial in its frame were 164.4375 and 674.52084 CSS pixels.

For an untransformed Classic frame, use the top-level CSS viewport width when requesting a native surface. A CSS pixel in the child has the same physical size as a CSS pixel in the parent. The native Browser divides its physical drawing width by the supplied viewport width and rounds the scaled coordinates of the two edges separately. The resulting height is their difference.

```text
frame scale       1920 / 630   ≈ 3.04762
requested height  2056 − 501   = 1555 pixels
desktop scale     1920 / 2560  = 0.75
correct height     506 − 123   = 383 pixels
```

Both measured compositor allocations were 383 × 383. The first request would exceed the 1200-pixel panel height. [The native extent check](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/user/browser/image_stream.h) rejected it. The JavaScript symptom was a failed fetch. Passing the top-level viewport to the same requests immediately yielded surfaces 514 and 771. [The package fix](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/www/apps/clock/clock.js) kept the native bounds check and left placement to the existing compositor path.

| Observation on generation 8 | First dial | Second dial |
|---|---:|---:|
| First native surface | 1026 | 1283 |
| Night selected after toggling the second | false | true |
| Surface after restoring the arrangement | 1794 | 2051 |

A second check [closed both dials](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/notes/hw-runs/2027-01-01-names-install.txt). The compositor owned zero surfaces afterward. The first sample after reopening already showed the two tile rectangles but no mounted surfaces. A [later sample](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/notes/hw-runs/2027-01-01-names-remount.txt) matched surfaces 4098 and 4355 to the two frames. A layout acknowledgement only proves that the windows have positions. A graphics test needs to wait for the producer as well.

## Service lifetime and authority

Opening an inspector can change what it is supposed to observe. The old Web handler started Page for both its generated inspector and its application UI. [Web](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/book/kern/devloop/js/services/web/service.js) now triggers first use for the application UI. Classic can display a dormant status while the service has no running instance. The panel test confirmed that Page was absent before launching `app:browser`. After launch the application and inspector had separate frames.

To test replacement independently, the [replacement script](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/scripts/09-replacement.py) installed a temporary service called nametrial and changed its description. The [captured response](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/notes/hw-runs/2027-01-01-names-replace.txt) shows two service IDs, `bbe8a50c` and `03e192a9`. The open inspector changed from First revision to Second revision under the same key. Storing the original run ID in the arrangement would have tied that window to an instance that had ended.

Desk owns the window key, including its ordinal. A service restart changes the recipient behind the inspector while the window remains in its arrangement. The window key only identifies a destination. For example, the trusted local inspector can offer JavaScript evaluation when a service exposes that interface. Web checks the origin of requests that change state, and service and kernel checks still apply to the operation. A saved key cannot confer a right to evaluate code or use a surface. The test demonstrated continuity of the displayed description. It did not test revocation of outstanding grants. Recording privacy is another independent concern. Classic marks frames using the service's private flag. The placement code reports their rectangles to Record so it can obscure those regions. This test did not establish a new isolation boundary for third-party applications.

## Validation and current status

The [host tests](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/sources/rebuild.txt) exercised 19 fixture routes and 47 Desk assertions. [QEMU](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/sources/sim.txt) passed 23 desktop and 26 storage checks, including restoring a pin and a moved layout. The reserve guest failed at startup before exercising its pin. Reusing the working storage guest's 3072 MiB allocation in place of 1024 MiB allowed [all nine reserve checks](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/sources/reserve.txt) to pass. This is a simulator configuration result. It does not measure the memory cost of the catalogue.

[Headless Chromium](https://github.com/wesen/2026-12-24--f12-os/blob/ce031e4907cbd8ae9cea4244f1e8ce7f437a1617/ttmp/2027/01/01/F12-APP-NAMES--application-and-service-identities-in-classic-and-paper/sources/live.txt) exercised Classic keyboard search and Paper touch emulation against the laptop's Web service. The physical F12 ran generation 8 and saved the image to the boot card with CRC `9ab309a6`. The tests covered a live kernel change. A physical cold boot and a manual touchscreen trial remain unverified.

To reproduce the central result, choose **Dials** in Classic and select **Night** on the second face. The first should retain its daytime palette. Open `svc:clock` through Find to inspect the service and compare it with the time-zone controls. Switching to Log and back recreates the dials. Their identities are observable in the tab labels. Inspecting surface numbers separately is necessary to determine whether the renderer allocated new storage.
