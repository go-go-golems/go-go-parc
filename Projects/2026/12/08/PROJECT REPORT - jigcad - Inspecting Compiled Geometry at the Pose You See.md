---
title: "JigCAD: Inspecting Compiled Geometry at the Pose You See"
aliases:
  - "JigCAD pose-aware geometry inspection"
tags:
  - project-report
  - jigcad
  - cad
  - geometry
  - javascript
  - agents
  - webassembly
type: project-report
status: published
created: 2026-12-08
repo: /home/manuel/code/wesen/go-go-golems/jig
---

# JigCAD: Inspecting Compiled Geometry at the Pose You See

A CAD drawing can show two parts apparently touching without establishing whether their solids touch, overlap, or are separated by a small clearance. A useful inspection must identify the selected geometry, evaluate it in a specific placement, and state what calculation produced the result. In an animated assembly, even the placement is a question: the compiled arrangement, a mechanical study sample, and the frame currently displayed on screen can differ.

JIG-032 adds a common geometry-interrogation API to JigCAD, a browser CAD workbench whose models are JavaScript programs. It makes inspection a query over selected geometry, evaluated on a compiled program. The implementation connects OpenCascade boundary-representation operations to the workbench, saved projects, and the agent's JavaScript environment. It also migrates older inspection callers where their intended dimensions can be determined.

This report describes the implementation through repository revision `cac0a65`. The main implementation commits are `87392c7`, `4be2316`, and `bc62367`; `cac0a65` completes the example corpus migration. The evidence and limitations below come from the JIG-032 design and delivery diary, not from a fresh independent rerun for this report.

## 1. The system being inspected

JigCAD models are written with a JavaScript builder API. A model may construct parts from sketches and features, place reusable parts in assemblies, and define studies or presentations that change their displayed positions. Compilation creates OpenCascade shapes in a worker. Those shapes carry boundary representation, or B-rep: solids bounded by faces and edges, with topology and geometric surfaces available to kernel operations. The workbench also produces meshes and records suitable for rendering and interaction.

The Stage is the visual workbench. It paints a frame using placements, a camera, and a drafting renderer with depth and face-identity information. The agent executes its `eval` tool in a separate JavaScript scope; it can use a retained compiled program, but it does not itself own the Stage's active drawing and clock. In the current slop-hosted deployment, slop manages the agent session and model calls while the page executes `eval`. These ownership boundaries are important: a model's visual frame cannot be inferred reliably from an unrelated agent-side copy.

```text
model source + parameters
        |
        v
compiler / worker --> OpenCascade shapes and topology
        |                    |
        |                    +--> selected-shape measurements
        v
compiled program --> placements --> Stage paint + face/depth buffers
        ^                                   |
        |                                   +--> captured displayed frame
        +------ inspection request -----------------+
                         ^
                  workbench or agent
```

The core distinction is between **geometry**, **placement**, and **visibility**. Geometry describes the finite faces, edges, and solids. Placement transforms them into an assembly frame. Visibility describes what the renderer showed from a camera. A camera can change visibility without changing a geometric clearance; an exploded presentation can change the displayed placement without changing the underlying mechanical solution.

## 2. The original problem: measurements with different meanings

Before the consolidation, inspection functionality was distributed across eager engine helpers, program topology records, agent helpers, and Stage-specific behavior. Those paths did not always answer the same question. A local body bounding box, a box transformed into world coordinates, and the actual world-axis bounds of a rotated shape are different quantities. A transformed local box may overestimate a curved object's extent. Likewise, the separation of two infinite supporting planes is not the minimum distance between the finite faces cut from those planes.

Consider two coplanar rectangular faces with a gap between their edges. Their supporting planes have separation zero, but the trimmed faces have positive distance. Replacing an old plane-spacing helper with finite-shape distance would silently change the meaning of a dimension. JIG-032 therefore treats migration as a semantic operation, not just a method rename: preserve an explicit construction-plane measurement when that was the author's intent, and use B-rep distance when the question concerns the actual material.

The same issue appears in identity. A reusable part can occur more than once in an assembly. A local face name can be identical in both instances, so a face reference needs the occurrence as well as the body and topology identity. A bare numeric face index is tied to a particular compilation. The inspection system must also preserve the compilation revision: a witness from a variant should not accidentally highlight a same-named face after a different model has been compiled.

## 3. Queries as values, evaluation as the boundary

The new API starts with existing selectors rather than introducing a second selection language. An inspection subject holds a selector; operations construct query values; `program.inspect` evaluates the query against a compiled program and, when requested, a frame.

```js
const bodies = id => j.on(id, j.sel.bodies())
const roof = j.inspect.on(bodies('slider-upper'))
const stop = bodies('bottom-stop')

const fit = roof.contactWith(stop, { clearance: mm(0.3) })
  .doc({ title: 'Slider roof against the bottom stop' })

const report = await program.inspect(fit, { at: 'stage' })
```

Here `slider-upper` and `bottom-stop` identify occurrences. The query describes what to measure; evaluation supplies a compiled model and pose. The report associates the outcome with frame information and evidence, including witnesses where the operation can provide them. The design also supports named checks attached to a compiled model, so an inspection can be discovered and reused instead of being reconstructed by each caller.

The operations cover distinct geometric questions:

- `.items()` materializes records for selected bodies, faces, or edges; `.bounds()` obtains geometric bounds in the chosen placement.
- `.distanceTo()` measures minimum distance between selected finite shapes; `.contactWith()` addresses separation, boundary contact, and shared solid material.
- `.closestTo(point)` locates a closest point on trimmed topology; `.ray()` obtains ordered intersections.
- `.contains(point)` classifies a point relative to a solid; `.thicknessAlong()` reports material intervals along a direction.
- `.surfaceAt({uv})` evaluates a selected surface; `.section(plane)` returns section geometry and properties.
- `.planarOverlapWith()` supplies a diagnostic for near-coplanar trimmed faces, distinct from a distance or solid-interference result.

These are not substitutes for higher-level domain analyses. Material strength, printability, kinematic mobility, and finite-element results depend on assumptions beyond the geometric predicates. The unified inspection evaluator provides geometry evidence that such analyses may use; it does not turn geometric contact into an engineering safety certification.

## 4. Why finite topology matters

A face is not necessarily the whole mathematical surface on which it lies. A planar face with a circular hole is a plane restricted by an outer boundary and an inner boundary. Suppose its top is at Z = 10 mm, the hole has radius 3 mm, and the query point is at `[0, 0, 12]`, directly above the hole center. Projection onto the unbounded plane gives a distance of 2 mm, but the projected point lies in empty space. The nearest point on the trimmed face is on the hole rim, at distance √13 mm, approximately 3.606 mm.

This distinction explains why the implementation asks the kernel about the selected shape instead of reporting the answer to an easier analytic problem. Witnesses make that answer inspectable: a result can identify a point and, when available, the supporting face, edge, or vertex. The support need not be the same as the initially selected face; a closest point on a hole boundary can be supported by an edge. Multiple witness pairs may be equally valid, so a returned witness is evidence of a minimum, not necessarily a unique physical feature.

A similar distinction arises at zero distance. Two solids that touch have zero gap; overlapping solids also have zero gap. The ticket's 2 mm cube fixtures demonstrate the difference: at X offsets of 4, 2, and 1 mm, the solids respectively have a 2 mm gap, touch, and overlap. The overlapping case has approximately 4 mm³ of shared volume, while the touching case has zero common volume. The diary notes that an OpenCascade interior flag did not distinguish those two zero-gap cases in the probe. A scalar distance or a single flag is therefore insufficient evidence for a contact classification.

Tolerances remain important. Linear distance, area, and volume have different units; comparing a volume directly to a length tolerance would be meaningless. Results near the kernel's resolution require particular care, and the delivery diary explicitly calls for further review of tolerance-scale contact and transformed support naming. The API should be read as reporting the result of specified numerical geometry operations, not exact mathematical proof for every degenerate model.

## 5. Rays, thickness, sections, and surface information

A ray is useful because its ordered intersections describe where a line meets selected material. It is not equivalent to a pixel pick: the geometric query is evaluated against the shape, rather than only the visible frontmost pixel. The result can include multiple hits and face identities. Seam coincidences, tangencies, and very small intervals make classification more complicated than simply pairing every adjacent hit.

Directional thickness uses boundary intersections and classification of intervals between them. For a body crossed more than once, the meaningful output is a sequence of material intervals, not necessarily one total thickness. In the ticket's ring fixture, a ray along the bore misses the solid, while a transverse ray produces two distinct 3 mm material intervals. This demonstrates why a single summed number could hide an empty channel.

Section queries intersect selected solids with a plane and provide contours and section properties. The implementation distinguishes open from closed contours; that distinction matters because a closed contour can bound an area while an open curve alone cannot. Section properties derived from polylines have an approximation component even though the underlying model is B-rep.

For surface queries, the implementation uses the available surface adaptor and derivatives to compute properties such as normals and principal curvatures. The initial design investigation found that several dedicated classifier, intersection, and curvature bindings were absent from the vendored module. Probes of the actual available operations led the implementation to use trimmed-shape operations, extrema, and derivatives instead of rebuilding the OpenCascade distribution. That decision reduced the dependency change, but it also made runtime probes and targeted tests important evidence rather than assuming the full native C++ API was exposed to JavaScript.

For near-coplanar faces, the delivered diagnostic uses an extruded prism and a projected-area calculation. In its fixture, separated patches produced zero overlap area and overlapping patches produced 2 mm². This is an additional diagnostic for a specific geometric relationship; it is not a general replacement for a solid Boolean intersection.

## 6. Evaluating the displayed pose

A compiled assembly can have several relevant positions. The design distinguishes the compiled placement, explicit study or presentation samples, and the last completed Stage drawing. When the caller asks for the Stage, the workbench supplies the placement and revision associated with the drawing. Presentation offsets matter: a component may be visually displaced during an exploded hold even though its mechanical study remains on the same solved row.

The implementation shares presentation placement sampling with Stage playback so that inspection and rendering use the same display offsets. The ticket tested the SG-09 preset's exploded hold: its mechanical row remained zero while the displayed bounds moved by the offset authored in the preset. The frame information is therefore part of the measurement's meaning, not just metadata added after calculation.

Visibility is a separate piece of evidence. The Stage renderer's depth and face-ID buffers can establish whether a selected face contributed pixels to the captured view. In a fixture with two cubes, the top view showed one cube while the front view showed both; the geometric gap was 2 mm in both views. A visibility result is specific to the rendered frame and camera. It does not imply that occluded geometry is absent, and a geometric measurement does not by itself establish that the user can see the witness.

The agent creates an additional boundary. A query on a retained sandbox program can be resolved in that environment, but a request for the actual Stage must cross back to the workbench. The delivery diary records revision handling for the current-model copy and distinct identities for isolated variants. This prevents a query's geometrically plausible result from being associated with the wrong compilation when the document changes.

## 7. Migration without silently changing dimensions

A public API change affects more than the engine. JigCAD stores preset source and user working copies, and the agent receives instructions through several surfaces: its system prompt, tool description, dynamic help, and scripted examples. Updating only the language reference would leave old names available in other places that teach or test the agent.

The saved-source migration parses JavaScript with the vendored Acorn module. It examines both published preset files and local working copies during loading, preserving the user's edits. Rebindings, aliases, and first-class use of an old helper can make a rewrite ambiguous. Instead of silently substituting a different measurement, the loader retains ambiguous source and produces file-and-line diagnostics. That choice limits automatic coverage, but it makes an unresolved semantic decision visible to the author.

The example corpus also required attention to intended dimensions. One scripted wall example retained a 2.4 mm **plane spacing**, rather than replacing it with minimum distance between trimmed faces. Another migrated bounding metric preserved the original aggregate meaning. The point of the migration is not to remove all construction geometry; it is to make clear which construction is being measured and when finite-shape geometry is required instead.

The final shelf audit compiled 137 published preset maps and found no source migration issues in those maps. That result is bounded: it describes the published shelf as shipped, not every private browser-storage project. Private working copies are handled when their owners open them, and fixtures exercise the load and reopen behavior. An initial audit mistakenly omitted symlinked helper modules and produced missing-file errors; the repeatable audit now uses the generated shelf manifest, which includes the resolved shipped contents.

## 8. Validation and remaining limits

The delivery diary records these checks at the final milestone:

| Evidence | Reported result |
|---|---|
| Published shelf | 137 preset maps compiled; zero source migration issues |
| Numeric example checker | 488 checks passed |
| Agent and UI suites | 97 tests passed |
| Engine and engine-core | 63 and 69 tests passed respectively |
| Stage geometry | 21 tests passed |
| FEA and Candela | Both FEA tests and Candela checks passed |
| Numeric backends | New analytic fixtures passed with JavaScript and Rust/WASM numeric backends |
| Ticket hygiene | `docmgr doctor` passed |

OpenCascade still performs the B-rep work in both numeric-backend modes. The selectable JavaScript and Rust/WASM implementations cover supporting numerical calculations, including section properties; passing both does not mean two independent geometry kernels were compared.

The full repository test target did **not** pass. It stopped at a renderer work-area assertion in `studios-work-area.test.mjs`. The diary reports reproduction using test and renderer sources from the pre-ticket revision `ebb3233`, and says the remaining suites were run separately. The optional screenshot harness also could not import Playwright from an absolute path absent on that machine; the scripted eval and numeric outputs were exercised directly instead. These qualifications matter: the successful suites establish substantial targeted coverage, not a clean full-repository gate or a completed screenshot review.

Other limits are conceptual. Sampled motion is not continuous collision certification. Directional thickness along one ray is not a global minimum-thickness search. Visibility evidence applies to the captured rendered frame. Tolerance-scale contacts, transformed-subshape support identity, and retained selection across recompilation deserve further review. The agent and model may also misinterpret visual evidence; the geometric report makes the calculation accessible but does not guarantee correct reasoning by its consumer.

## 9. What changed architecturally

The significant change is the location of the contract. Instead of each caller interpreting separate local records and eager helper results, a query identifies selected geometry and the compiled program evaluates that query in an explicit frame. The same conceptual operation is available to a model author, the workbench, and an agent, while the worker retains ownership of live kernel shapes and the Stage retains ownership of its displayed frame.

That architecture makes several distinctions explicit: instance identity versus reusable part identity; local geometry versus world placement; infinite construction geometry versus trimmed B-rep; geometric measurement versus camera visibility; and query definition versus evaluation. Each distinction prevents a plausible-looking number from being attributed to the wrong object or question.

The work also shows the cost of an API consolidation. Correctness requires migration of saved code, examples, and agent-facing descriptions, plus fixtures that exercise the exact path by which a result reaches a user. JIG-032's acceptance evidence is strongest where it connects an expected physical configuration to the reported result: separated/touching/overlapping cubes, the ring's separate material intervals, the hole-rim closest point, and a displayed pose that differs from the solved mechanical row.

## 10. Packaging and deploying JigCAD as a slop app

The geometry work runs within a broader deployment change: JIG-031 moved the workbench's agent integration to slop-computer. This was an architectural change, not merely a different static-file server. JigCAD is now packaged as a **page-only slop app**: the browser runs the workbench and executes its tools; slop hosts the page, authenticates the user, enforces capability policy, manages agent sessions, and communicates with the model provider. No app-specific server-side actor is required for this integration.

The distinction between *page* and *server* is important. The OpenCascade worker, Rust/WASM numeric support, workbench UI, and drafting renderer are browser assets. The model provider's credentials and the agent session belong to slop's server environment. The existing JigCAD Go server remains in the repository, but it is no longer the agent backend for the slop page. The optional `candela-rt` sidecar is not supplied by this slop app; this does not prevent use of the browser drafting renderer.

### The application artifact and the live host

`make slop-app` first builds the browser workbench and then copies `import/jigcad/dist/` into `build/slop-app/`. It also copies `import/jigcad/slop-app.json` to `build/slop-app/app.json`. The manifest declares the entry page and capabilities:

```json
{
  "title": "Jigcad",
  "type": "jigcad",
  "page": "index.html",
  "capabilities": { "agent": {}, "downloads": true }
}
```

The result is an app tree containing the HTML entry point, bundled JavaScript, worker assets, and the WASM and other files produced by the workbench build. A slop **store** holds the tree as snapshots. A **mount** makes an app available at a host and path. The user opens the mounted live-host view, not the sandbox asset URL directly. A successful upload alone does not establish that the activated app is healthy: `slop app status jigcad` reports the active snapshot and a `broken` field, which must be checked.

```text
make slop-app -> app tree + app.json -> slop store snapshot
                                             |
                                  activation + mount + policy
                                             |
user -> live-host page -> browser workbench --+--> slop agent capability
                              |                          |
                       local CAD / eval           session + model provider
```

A store, a mount, and policy do different jobs. The store names the app's content; the mount selects where users reach it; policy determines who may exercise a capability. In the local setup below, the `sample` policy cell controls agent access despite the app using the `agent` capability directly. Configuring a mount does not itself grant LLM access, and an available model also requires server-side credentials and an appropriate viewer budget.

### The agent request and tool loop

The page obtains slop's agent capability through `claude.use('agent')`. JigCAD opens an agent session with its instructions and tool definition, then sends a user message through `session.send`. Slop owns conversation state and model/tool rounds. When the model requests `eval`, the browser executes the JavaScript tool against the workbench and returns the result to slop, which continues the model interaction. The inspection API described earlier is available through that page-side execution environment; moving the model call to slop does not move live CAD shapes to the model server.

```text
user message -> session.send -> slop model round
                                  |
                              eval request
                                  v
                       JigCAD page / sandbox
                                  |
                      tool value and optional image
                                  v
                          slop continues session
```

This is a hard cut from the old sample-shaped page integration, not a compatibility wrapper that runs separate sample calls inside an agent session. That matters because slop's session owns history and tool rounds; mixing a separate stateless call into that sequence could leave the server's conversation inconsistent. The legacy sample-based agent evaluation runner was retired rather than adapted through a shim, so its old benchmark coverage should not be claimed for the new agent-native path.

Images cross the same session boundary explicitly. User attachments are supplied to `session.send(text, { images })`. When `look()` produces a workbench image, the `eval` result is returned with `agent.imageResult(value, images)`. This requires a slop server with the merged agent-image support and a vision-capable model. Slop prepares the images as JPEG, persists image bytes in conversation turns and tool-result events, and meters their use. The fake backend can exercise the transport but cannot interpret the image; a successful transport test is not proof of reliable visual reasoning.

The Model and Thinking controls reflect another session constraint: model and effort are fixed when the slop session opens. JigCAD keys its sessions by thread, model, and effort. Switching either setting opens a distinct server session and may provide earlier conversation as context; separate threads are recommended when comparing models independently. A saved selection that is no longer available must be changed before sending.

### A local deployment, step by step

The following is the isolated **fake-model** setup documented in the repository. It is suitable for exercising hosting and tool routing without real provider calls. Commands are from the Jig repository root; substitute the actual server address and host if the server is configured differently.

```bash
make slop-app

# In a separate terminal:
slop serve --local --llm fake --data /tmp/jigcad-slop \
  --admin-email jig@example.test

# In another terminal:
export XDG_CONFIG_HOME=/tmp/jigcad-slop-config
slop auth login --local jig@example.test --server http://slop.localhost:18300
slop store new jigcad
slop push build/slop-app --store jigcad
slop app status jigcad
slop mount set apps.localhost:18300 /jigcad jigcad
slop policy set jigcad sample @admin on
```

Open `http://apps.localhost:18300/jigcad`, sign in as `jig@example.test`, and use the Agent panel. The fake backend accepts `/tool eval {"code":"return 42;"}` to exercise the tool route. `XDG_CONFIG_HOME` isolates CLI credentials from the operator's default slop configuration; the server data directory is separately isolated. For actual model calls, configure the slop Pi backend and viewer LLM budget as described by `slop help llm-backend-pi` and `slop help llm-access`.

The later real-model local test used a different isolated server at port 18342. At the recorded checkpoint, the `jigcad` store had snapshot 3 active with `broken: ""`; image attachments and `look()` were exercised in a browser, and separate low-effort sessions returned greetings from `openai-codex/gpt-6-astra` and `lunaroute/deepseek-4.1-flash`. This was evidence for that local configuration, not an assertion that those models or credentials are available on every deployment. A DeepSeek stream error and timeout also occurred intermittently before a fresh session succeeded; the cause was not established.

### Publishing an update and separating server deployment

For a later app-only update, rebuild, verify the target server and store, then push the new tree. On the recorded isolated server, the form was:

```bash
make slop-app
XDG_CONFIG_HOME=/tmp/slop041/config slop push build/slop-app \
  --store jigcad --server http://slop.localhost:18342 -m "Update jigcad"
XDG_CONFIG_HOME=/tmp/slop041/config slop app status jigcad
```

**`slop push` replaces the target store's entire file tree.** It must not be pointed at an unrelated store. Inspect activation status after the push. For a preview-first workflow, `slop dev build/slop-app --app jigcad --once` can create a draft for inspection; after checking the draft and the current main snapshot, `slop ref move jigcad main <draft-snapshot> --ifAt <current-main-snapshot>` promotes it conditionally. Use the intended server and credentials for every command. The conditional old-snapshot check protects against silently promoting over a main reference that changed during review.

Publishing these assets does **not** upgrade a running slop server. Agent image handling, provider configuration, credentials, policy, and server-side fixes must already exist on the server receiving the app. A local Codex Responses failure illustrated this boundary: the provider returned `Store must be set to false`; an agent-engine fix setting `store: false` was committed in the separate slop worktree as `7022ba2f`. The local port-18342 server and installed CLI were built from that patched worktree for the test. At the recorded checkpoint the fix was not merged upstream, and installing a CLI did not update a remote server.

Accordingly, **the work described here was locally deployed, not deployed to yolo**. A yolo rollout requires separately installing or deploying a compatible slop server, configuring its models, credentials, grants, live host and policy, and only then publishing and verifying the JigCAD app. The separate decision to remove the now-unused JigCAD Go server also remained open. This distinction prevents a successful static app push from being mistaken for a working end-to-end remote agent deployment.

## Source and review map

All paths below are relative to `/home/manuel/code/wesen/go-go-golems/jig` at the revision described above.

- `ttmp/2026/12/08/JIG-032--pose-aware-inspection-in-jigcad/design-doc/02-geometry-interrogation-and-consolidation-of-the-jigcad-javascript-api.md` — design, alternatives, operation contracts, and geometry probes. Some sections retain proposed-language history; its implementation-status note points to the current reference.
- `ttmp/2026/12/08/JIG-032--pose-aware-inspection-in-jigcad/diary/01-investigation-and-delivery.md` — implementation chronology, failures, results, and review cautions.
- `import/jigcad/content/docs/reference.md` — current public operation reference.
- `import/jigcad/src/engine/inspection-query.js`, `inspection.js`, and `inspection-geometry.js` — query construction, evaluation, and geometric operations.
- `import/jigcad/src/engine/select.js`, `program.js`, and `kernel.js` — selection, compiled program, and kernel helpers.
- `import/jigcad/src/host/migrate-inspections.js` — parsed migration of saved inspection source.
- `import/jigcad/src/agent/prompt.js` and `test/agent/inspection.test.mjs` — agent-facing contract and exercised behavior.
- `import/jigcad/test/ui/preset-migration.test.mjs` and `ttmp/2026/12/08/JIG-032--pose-aware-inspection-in-jigcad/scripts/03-compile-shelf.mjs` — saved-source and published-shelf evidence.

For the slop transition and deployment, see `ttmp/2026/12/07/JIG-031--jigcad-as-a-slop-computer-app/diary.md`, the root `README.md`, `Makefile`, `import/jigcad/slop-app.json`, and `import/jigcad/src/agent/turn.js`. The JIG-031 design document retains superseded sample-era proposals; its correction notes and the implementation diary identify the final agent-only and image-support decisions. JIG-031's local deployment evidence is separate from the JIG-032 inspection validation results.
