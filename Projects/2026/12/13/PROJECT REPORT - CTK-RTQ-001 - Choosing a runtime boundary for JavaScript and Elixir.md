---
title: "Choosing a runtime boundary for JavaScript and Elixir"
aliases: ["CTK-RTQ-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-RTQ-001]
tags: [project, compiler-toolkit, runtime, javascript, elixir, garbage-collection]
status: complete
---

# Choosing a runtime boundary for JavaScript and Elixir

## The question a second frontend can answer

A compiler can share a calling convention, a type checker or a collector independently. To decide which parts of the JavaScript runtime language RTQ should become a separate package, we constructed the same immutable graph through RTQ and through the Mid builder. We then moved its reachable objects while compiled code retained a reference. The experiment tested the responsibilities of a second frontend at a specific boundary. The chosen boundary places the layout and scanning of Elixir terms in the Elixir app. Both languages use Mid for calls and precise root placement.

The [design and measurements](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/design-doc/01-testing-rtq-with-two-object-models.md) describe the supported operations. The only consumers considered here are the existing JavaScript runtime and the sequential Elixir implementation. A further language with an object model closer to JavaScript could justify a different factoring.

## Checking a runtime independently of emitting it

A call to an external macro has two descriptions. The checker needs a declaration, its signature and any effect that can transfer control. The emitter needs a concrete implementation. When checking imports the emitter, any dependency from that emitter on the checked runtime can create a module initialization cycle.

The new [binding site](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/js/src/rtq/bindings.ts) builds a catalog from the real JavaScript extern declarations, class map identifiers and a field assignment policy. Consider a write to a field named `map`. JavaScript allows a receiver to change its map during a transition. An arbitrary class with a field of that name does not automatically have this privilege. The binding checks the class ancestry. The checker asks the policy for a diagnostic and retains the source position of the assignment.

The [checker](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/js/src/rtq/check.ts) first collects declarations, then resolves uses against a scope, label environment and type information. Checking expressions, checking statements, testing narrowing conditions and walking the effect graph have separate implementations. This division makes the dependencies of each decision inspectable. The checker can ask whether an external can throw without constructing its implementation.

One tempting metric for this refactor is the count of files reachable from `check.ts`. It increased from three to ten in the two [before](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/imports-before-split.txt) and [after](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/imports-after-split.txt) inventories. The relevant test concerns the direction of the dependencies. Splitting a checker into smaller files naturally increases its local file count. The host still has a default checked runtime, loaded lazily in [classes.ts](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/js/src/rtq/classes.ts). A class layout depends on the checked class and selected tagging. Each generated module installs its own collector information.

## The experiment

The [RTQ source](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/scripts/02-terms.rtq) builds a list containing the encoded integer 42, a tuple containing that list and an atom, and an unrelated list. Only the tuple is needed across the call that moves objects. Projecting twice after the move must recover the integer. The second check classifies encodings for nil, the empty list, an integer, another atom and a heap reference.

Each object consists of a header and two payload words. Three objects therefore consume nine words. A four-byte word requires 36 bytes. An eight-byte word requires 72 bytes. The root reservation is separately determined by the Mid root protocol. A single slot occupies eight bytes at either width.

The [driver](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/scripts/02-terms.mjs) builds both routes and repeats each run with the root annotation omitted. During relocation it copies the two live objects, fixes their link and invalidates the old storage. An omitted root can no longer appear to work merely because old data remains readable. This is an intentionally restricted collector for one graph. The general traversal, forwarding of shared objects and space limits are exercised in [[CTK-ELIXIR-002 report]].

| Construction | Bits per term | Allocated bytes | Globals | Assembly characters | Root stores | Root reloads |
|---|---:|---:|---:|---:|---:|---:|
| Direct Mid | 32 | 36 | 3 | 5,709 | 1 | 1 |
| RTQ | 32 | 36 | 13 | 6,911 | 1 | 1 |
| Direct Mid | 64 | 72 | 3 | 5,921 | 1 | 1 |
| RTQ | 64 | 72 | 13 | 7,123 | 1 | 1 |

All four marked runs returned hexadecimal `a8`. Dividing the encoded 168 by four recovers 42. All four unmarked controls trapped. The [eight records](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/terms.ndjson) include root statistics and raw host responses. Assembly text includes directives and labels. Character counts cannot establish an executable size or throughput advantage. Process high-water marks also accumulate over the course of this driver.

## Why the implementation uses direct Mid

The strongest evidence comes from locating where a field change would have to be made. In the RTQ experiment the orchestration calls external operations to construct and project the objects. Changing a representation requires changing those operations and the scanner together. The checker sees a machine word on both sides. It cannot distinguish a limb from a tagged field or verify consistency between the two layouts.

Using RTQ for Elixir would retain the custom representation work while requiring additional bindings and runtime declarations. Direct Mid expresses these operations in one language-owned implementation. For JavaScript, RTQ already has the class, map, type and label rules its helper library uses. Keeping that library in the application preserves checks with demonstrated consumers. Moving RTQ to a general package was therefore deferred.

## Evidence to revisit after a change

The [integrated run](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/rtq-integrated.txt) includes the collector and binding groups. The original minimum for the source group was incorrect because a Mid regexp case is skipped in checks-on mode. A [separate replay](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-RTQ-001--runtime-language-separation/sources/rtq-counts.txt) passed with 23 and 22 respectively and one documented skip. The collector group recorded 68 passes in each mode. The broader two-host stress checkpoint r5162 remained in progress at publication.

For a subsequent object model, repeat the omitted-root control before trusting the positive result. If the new checker can validate scanning decisions directly, rerun the representation comparison. That would materially change the cost of the external operations in this experiment.
