---
title: "V8 and Node.js from Source: Toolchain Layers, Build Graphs, and Edge Counters"
aliases:
  - building v8 from source
  - node from source
  - v8 node build report
tags: [project, build-systems, v8, nodejs, gn, ninja, siso, toolchain, cpp]
status: active
type: project-report
created: 2026-12-12
date: 2026-12-12
project: v8-node-build
repo: /home/manuel/code/others
---

# V8 and Node.js from Source: Toolchain Layers, Build Graphs, and Edge Counters

Two source trees were fetched and compiled on one laptop: V8 at `HEAD` and Node.js at
`v26.15.0`. The V8 build produced a debug shell (`d8`, 77.5 MB) and a static library
(`libv8_monolith.a`, 135.5 MB); the Node build produced a working runtime and package
manager (`node` 26.15.0, `npm` 11.21.3) installed under a private prefix. Both were then
exercised with real programs, not only linked.

The interesting content is not the two command sequences. It is the structure the two
projects impose on a build, and the way that structure is invisible from the commands. V8
is fetched as a dependency graph, described in GN, and executed by Ninja through a
scheduler called siso. Node is described in the gyp dialect, translated into a Ninja file
by `configure`, and compiled against a *vendored copy of V8 that carries its own,
hand-maintained build description* — 2,492 lines of `tools/v8_gypfiles/v8.gyp` that must
stay in agreement with V8's own GN targets. The two builds also produced two different
engines: the standalone checkout reports `V8 version 16.1.0 (candidate)`, while the runtime
reports `14.6.202.34-node.58`, a version string whose suffix is produced by a compiler
define rather than by a version file.

The measurements are part of the report because they correct a common assumption. Build
counters such as `[2806/4863]` do not measure work; they measure completed edges, and edge
cost is skewed by two orders of magnitude. The same V8 build reported a total of 2,906
edges before a pause and 1,315 after it, because the denominator is the remaining plan,
not the project.

> [!summary]
> - **One engine, two build descriptions.** V8 describes itself in GN. Node re-describes
>   the same sources in gyp (`tools/v8_gypfiles/v8.gyp`, 2,492 lines) and compiles them
>   with gyp-generated Ninja rules, which is why the Node build never invokes `gn`.
> - **The toolchain has three separable layers.** Fetching (`DEPS` + `gclient`),
>   describing (`gn gen`), and executing (`ninja`/`siso`). Conflating them is what makes
>   build failures hard to attribute; each layer failed or warned separately in this run.
> - **Edge counters are not progress bars.** V8 reported `1591/2906` before a pause and
>   `128/1315` after a restart. `2906 - 1591 = 1315`: the denominator was the remaining
>   plan. Node's 4,863 edges took 3h04m at a mean of 26 edges/minute, but its first 1,395
>   edges (all of ICU) took ten minutes and its central V8 compiler edges averaged about
>   seven per minute.
> - **The snapshot is a build product, not a runtime feature.** `v8_use_external_startup_data=false`
>   made the build run `mksnapshot` to serialize a heap into `gen/snapshot.cc` and compile
>   it into the final binaries; ICU data took the same route (33 MB blob into 81 MB of
>   `.long` assembly).
> - **Four concurrency jobs on four physical cores, not eight.** Each `cc1plus` ran at
>   68–74% of a core under a load average of 12–19, and the CPU scaled at 53% of its
>   nominal clock. The same stretch of the Node build ran at 7.4 edges/minute while V8
>   competed for cores and at 13.7 edges/minute after V8 was stopped.
> - **The two builds use different compilers with different safety settings.** Node
>   compiles with the system GCC 13.3 at `-O3`; V8 compiles with its downloaded Clang 24 at
>   `-O2`, `-ftrivial-auto-var-init=pattern`, and three UndefinedBehaviorSanitizer checks in
>   trap mode.

## 1. What was asked, and why "building V8" names two different things

The request was to clone and build V8 and Node. Both contain an implementation of the same
JavaScript engine, so the first decision is which copy of V8 is being built. The standalone
checkout at `/home/manuel/code/others/v8src/v8` is `HEAD` of the V8 repository and contains
the engine plus its own tests, tools, and third-party dependencies. The Node checkout at
`/home/manuel/code/others/node/src` contains a pinned copy of V8 under `deps/v8` (241 MB)
that Node compiles itself, together with its own build description for it.

The difference is observable at runtime. The standalone shell reports:

```text
$ ./out/x64.release/d8 --version
V8 version 16.1.0 (candidate)
```

The installed runtime reports:

```text
$ ~/code/others/node/install/bin/node -p '"node "+process.version+" / v8 "+process.versions.v8'
node v26.15.0 / v8 14.6.202.34-node.58
```

`deps/v8/include/v8-version.h` in the Node tree states the four numbers directly:

```c
#define V8_MAJOR_VERSION 14
#define V8_MINOR_VERSION 6
#define V8_BUILD_NUMBER 202
#define V8_PATCH_LEVEL 34
#define V8_IS_CANDIDATE_VERSION 0
```

The `-node.58` suffix is not in that header and not in the source of Node's V8. It is a
compiler define. `tools/v8_gypfiles/features.gypi` line 346 passes it into every V8
translation unit:

```python
'defines': ['V8_EMBEDDER_STRING="<(v8_embedder_string)"',],
```

and the corresponding `-D V8_EMBEDDER_STRING="-node.58"` is visible in the Node build log
alongside `-D V8_GYP_BUILD`, `-D V8_ENABLE_MAGLEV`, `-D V8_ENABLE_SPARKPLUG`,
`-D V8_ENABLE_TURBOFAN`. A build system that can rewrite the identity string of the engine
it compiles is a build system that has taken ownership of that engine's configuration.

The two deliverables were:

| Build | Command shape | Main artifacts | Identity |
|---|---|---|---|
| Standalone V8 | `gn gen` then `autoninja … d8 v8_monolith` | `out/x64.release/d8` (77.5 MB), `obj/libv8_monolith.a` (135.5 MB) | 16.1.0 (candidate), commit `03ef05c9` |
| Node.js | `./configure --ninja`, `ninja -C out/Release`, `make install` | `out/Release/node` (151.5 MB), installed `node`/`npm`/`npx` | 26.15.0, commit `d818f1a8`, V8 14.6.202.34-node.58 |

## 2. The three layers a build passes through

A build of either project passes through three layers, and each layer has its own failure
mode and its own vocabulary. Naming them separately is what makes the commands
interpretable.

```mermaid
flowchart TD
    subgraph fetch["1. Fetch — what source exists"]
        DEPS["DEPS file<br/>repository + revision pins"]
        GCLIENT["gclient<br/>syncs each dependency"]
        HOOKS["hooks<br/>vpython, landmines,<br/>icu data, siso config"]
    end
    subgraph describe["2. Describe — what to build"]
        GN["gn gen<br/>BUILD.gn → ninja files"]
        GYP["gyp<br/>*.gyp → ninja files"]
    end
    subgraph execute["3. Execute — build the graph"]
        SISO["siso / ninja<br/>schedules edges"]
        OUT["out/...<br/>objects, libs, binaries"]
    end
    DEPS --> GCLIENT --> HOOKS --> GN
    DEPS --> GCLIENT --> HOOKS --> GYP
    GN --> SISO
    GYP --> SISO
    SISO --> OUT
    style OUT fill:#2d6a4f,color:#fff
    style HOOKS fill:#8d6e00,color:#fff
```

The layers are separable in practice. The V8 fetch layer completed while the describe layer
(`gn gen`) had not started, and a warning about the installed Git version came from the
fetch layer alone. The Node build used the describe layer to translate gyp into Ninja, then
never touched the fetch layer again.

A **target** is a named thing a build can produce: `d8`, `v8_monolith`, `node`, `cctest`. An
**edge** is one step in the plan: compile one translation unit, archive one library, link
one binary, copy one data file. Counters in a build log count edges. A target count says
nothing about build time, and an edge count says little, because the cheapest edge in the
V8 build copies a data file in milliseconds while the most expensive compiles
`instruction-selector.cc` for minutes.

## 3. The fetch layer: DEPS, gclient, and what `--no-history` removes

V8 does not live in a single repository. Its `DEPS` file pins revisions of ICU, zlib,
Abseil, boringssl, the LLVM toolchain, and the build tools. `gclient` reads `DEPS` and
checks out each dependency at its pin. `fetch v8` wraps three calls: create the `.gclient`
configuration, run `gclient sync`, then run the hooks.

The commands used were:

```bash
cd /home/manuel/code/others/v8src
export PATH=$HOME/depot_tools:$PATH
fetch --no-history v8
gclient sync -D
```

`--no-history` clones with `--depth=1`, so the checkout has no development history. The
saving is measurable: `.git` in the resulting V8 tree is 44 MB, and the whole tree is
5.5 GB. A full-history clone of V8 plus its dependencies is an order of magnitude larger.
The cost is that `git log`, `git bisect`, and blame-style investigation are unavailable;
`git log -1` still reports the fetched commit, which is enough for a build record:

```text
03ef05c992da754287389d1ad85bf23dd0828b08 2026-12-12 10:54:26 -0800
Revert "[cppgc] Gate FreeList::Append size check on slow DCHECKs"
```

The hooks are the part of the fetch layer that produces work unrelated to compiling. This
run's hook output includes a `vpython3` environment install, a `landmines.py` check, two
`download_from_google_storage.py` fetches for the WebAssembly spec-test tarballs,
`lastchange.py` writing `build/util/LASTCHANGE`, `update_depot_tools_toggle.py` disabling
self-update, and two configuration scripts, `configure_reclient_cfgs.py` and
`configure_siso.py`. The last two write configuration files for remote execution and for
siso's graph, which is why a laptop build started with `autoninja` finds those files
present. The remote-execution configuration was generated and never used: every compile in
this run ran locally.

The fetch layer also emitted a warning that is a version gate rather than an error. The
block is reproduced exactly as printed:

```text
Warnings:
git update is recommended.
Installed git version is 2.43.0;
depot_tools recommends version 2.46.0 or later.
Disable this warning by setting the GCLIENT_SUPPRESS_GIT_VERSION_WARNING
environment variable to 1.
```

Two independent dependencies on Git exist here. `gclient` uses Git to sync and to compute
`git config diff.ignoreSubmodules`, and `depot_tools` uses Git to update itself. Setting
`DEPOT_TOOLS_UPDATE=0` suppresses a network round trip on every invocation of `gn` or
`autoninja` and is the correct setting when the toolchain is pinned deliberately.

## 4. The describe layer: GN, targets, and the arguments that changed the build

`gn gen` reads `BUILD.gn` files and writes a directory of `.ninja` files. Its output states
the size of the description, not the size of the work:

```text
$ gn gen out/x64.release --args='is_debug=false symbol_level=0 v8_enable_object_print=true \
    v8_monolithic=true v8_use_external_startup_data=false'
Done. Made 950 targets from 237 files in 1163ms
$ gn ls out/x64.release | wc -l
950
```

The five arguments are in `out/x64.release/args.gn`, and each changed a specific part of
the graph:

| Argument | Effect on the build | Evidence in the tree |
|---|---|---|
| `is_debug=false` | selects the release toolchain: `-O2`, `-DNDEBUG`, `-g0`, TurboFan and Maglev enabled | `out/x64.release/toolchain.ninja` line 469 defines `-DNDEBUG`; line 471 sets `-O2 … -g0`; `obj/*.ninja` define `V8_ENABLE_TURBOFAN` |
| `symbol_level=0` | keeps the symbol table, drops DWARF; `readelf -S d8` reports zero debug sections | `size d8` → 55.9 MB text, 0.6 MB data |
| `v8_enable_object_print=true` | compiles `%DebugPrint` and heap-object printing into the shell | `-D OBJECT_PRINT` in unit compiles |
| `v8_monolithic=true` | adds the `v8_monolith` static library target | `obj/libv8_monolith.a`, 135.5 MB |
| `v8_use_external_startup_data=false` | embeds the serialized heap in the binary instead of shipping `snapshot_blob.bin` | `gen/snapshot.cc` compiled into `v8_snapshot` |

The last two are not free choices in isolation. `BUILD.gn` asserts the pair at lines
8522–8530:

```python
if (v8_monolithic) {
  assert(!is_component_build,
         "Set `is_component_build = false` for v8_monolithic.")
  assert(!v8_use_external_startup_data,
         "Set `v8_use_external_startup_data = false` for v8_monolithic.")
```

Reading two lines of `BUILD.gn` therefore replaces a class of build failures that otherwise
appear as a missing symbol at link time. The same file also shows which configuration
defaults are not arguments at all: on x64, `v8_enable_pointer_compression` defaults to true
(`gni/v8.gni` lines 378–381), which enables the pointer-compression cages and, with
WebAssembly, gates features such as the Wasm interpreter. A build that omits pointer
compression is a different engine with a different object layout, and nothing in the
command line said so.

## 5. The execute layer: Ninja rules, and siso under `autoninja`

Ninja executes a plan of edges expressed in rules. Node's `out/Release/build.ninja`
declares ten rules, of which the compiler rules are the ordinary shape:

```ninja
rule cxx
  command = $cxx -MMD -MF $out.d $defines $includes $cflags $cflags_cc $cflags_pch_cc -c $in -o $out
  description = CXX $out
  depfile = $out.d
  deps = gcc
```

The `depfile`/`deps = gcc` pair is what makes incremental builds correct: the `.d` file
listed header dependencies, and Ninja folds them into the graph so that a changed header
invalidates exactly the units that included it. The file also declares
`pool link_pool / depth = 7`, which caps concurrent link edges at seven.

For V8, `autoninja` is not Ninja. It selects **siso**, a replacement scheduler (version
1.6.13 in this run) that consumes the same Ninja files and reports through its own
inventory:

```text
$ siso ps -C out/x64.release
Siso is running in …/out/x64.release [598/1315 (remaining: 717)]
```

That counter is the single most misread number in the entire build. At 15:33 the same
build reported `1591/2906`; it was paused, restarted with the same arguments, and reported
`128/1315`. The two denominators differ by exactly the number of already-satisfied edges:

```text
2906 − 1591 = 1315
```

The denominator is the remaining plan, recomputed when the build starts, not a constant
project size. A rate computed across a restart is meaningless, and a rate computed inside a
phase describes that phase's edge mix rather than the build.

## 6. What the V8 build actually compiles

The V8 graph is not the C++ compiler alone. Three generated inputs sit upstream of the
objects: Torque, the bytecode builtins list, and the startup snapshot.

```mermaid
flowchart LR
    TQ["*.tq<br/>Torque source"] --> TORQUE["torque<br/>DSL compiler"]
    TORQUE --> CSA["gen/torque-generated/**<br/>CSA C++ + headers"]
    BQ["interpreter<br/>bytecodes"] --> BBLG["bytecode_builtins_list_generator"]
    BBLG --> HDR["bytecodes-builtins-list.h"]
    CSA --> MK["mksnapshot<br/>v8_compiler_for_mksnapshot"]
    HDR --> MK
    MK --> SNAP["gen/snapshot.cc<br/>serialized initial heap"]
    CSA --> D8["d8 + v8_monolith"]
    SNAP --> D8
    style SNAP fill:#8d6e00,color:#fff
    style CSA fill:#1d3557,color:#fff
```

Torque is V8's domain-specific language for builtins. Its compiler emits CodeStubAssembler
C++ that is then compiled as ordinary translation units, which is why the Node build log
contains hundreds of paths of the form
`gen/torque-generated/src/builtins/v8_initializers.promise-resolve-tq-csa.o`. In the
standalone build the same generated sources are compiled directly from
`out/x64.release/gen`.

`mksnapshot` is a host program that runs a V8 with the compiler available, builds the
initial heap with the builtins installed, and serializes it. Because
`v8_use_external_startup_data=false`, the result is emitted as source and compiled back
into the shell and the library:

```text
out/x64.release/gen/snapshot.cc
out/x64.release/obj/v8_snapshot.ninja
out/x64.release/mksnapshot
```

The build directory contains 2,735 object files, and the resulting shell does not link the
C++ standard library:

```text
$ ldd out/x64.release/d8
libdl.so.2  libpthread.so.0  libm.so.6  libgcc_s.so.1  libc.so.6  ld-linux-x86-64.so.2
```

There is no `libstdc++.so` in that list. V8 compiles with `-fno-rtti -fno-exceptions` and
avoids the parts of the standard library that require the ABI-specific runtime, so what
remains are the C library, `libm`, `libdl`, the pthread shim, and the GCC unwinder for
stack unwinding.

## 7. What the Node build actually compiles

Node's describe layer is gyp, not GN. `./configure` writes `config.gypi` and
`out/Release/build.ninja`, and from that point the build is Ninja. The configuration step
logs its environment decisions, including which Python it selected and that it applied a
floating ICU patch:

```text
Node.js configure: Found Python 3.13.2...
INFO: Using floating patch "tools/icu/patches/78/source/i18n/dtfmtsym.cpp" from "tools/icu"
INFO: configure completed successfully
```

`config.gypi` is the record of what the build believes about the platform. Four entries
determine the shape of the dependency work:

```json
"icu_small": "false",
"icu_path": "deps/icu-small",
"icu_ver_major": "78",
"icu_data_in": "../../deps/icu-tmp/icudt78l.dat",
```

Node vendors its dependencies under `deps/`: `v8`, `uv`, `openssl`, `icu-small`, `sqlite`,
`brotli`, `cares`, `llhttp`, `nghttp2`, `simdjson`, `acorn`, `npm`, `amaro`, and more. The
V8 copy is the largest at 241 MB. The build description for it is a parallel set of gyp
files, `tools/v8_gypfiles/` — eleven files including `v8.gyp`, `features.gypi`,
`inspector.gypi`, `toolchain.gypi`, `abseil.gyp`, `highway.gyp`, `simdutf.gyp` — of which
`v8.gyp` alone is 2,492 lines. This is the structural fact that explains the log paths
`obj/tools/v8_gypfiles/...`: Node compiles V8 through its own description, and that
description has to be kept in agreement with V8's GN files by hand.

Two data transformations dominate the non-C++ work. ICU is compiled from ICU 78 sources,
and its data is converted from a binary blob into assembly text:

| Stage | File | Size |
|---|---|---|
| ICU data file in the build tree | `out/Release/gen/icudt78.dat` | 33,107,952 B |
| ICU data as GNU assembly (`.long` words) | `out/Release/gen/icudt78_dat.S` | 80,948,355 B |

The expansion is 2.45×, and the reason is visible in the first lines of the assembly: each
four-byte word becomes a textual `.long 0x…` item inside a `.rodata` section that the linker
places in the binary. The data is not compressed and not shared; it is text that the
assembler parses.

The second transformation is Node's own snapshot, produced the same way V8 produces its
own:

```text
[4813/4863] LINK node_mksnapshot          → 138 MB host binary
[4823/4863] AR obj/libnode.a              → thin archive, 12 symbol entries
[4840/4863] LINK node                     → 151.5 MB
[4863/4863] LINK cctest
```

`node_mksnapshot` runs the V8 snapshot pipeline against Node's bootstrap JavaScript and
emits `gen/node_snapshot.cc`, which is compiled into the binary. The 492 files matching
`gen/*-tq*.cc` are the Torque-generated builtin sources for this V8 version. `libnode.a` is
a *thin* archive: it stores object names and indexes rather than object bytes, which is why
it measures 4 KB while the objects it references measure 1.5 GB.

Installation is not a Ninja target. `ninja -C out/Release install` fails with
`unknown target 'install'`, because installing is defined by the Makefile in terms of
Node's own installer:

```make
install: all ## Install node into $PREFIX (default=/usr/local).
	$(PYTHON) tools/install.py $@ --dest-dir '$(DESTDIR)' --prefix '$(PREFIX)'
```

### The two compiler toolchains

Node compiles with the system GCC 13.3. V8 compiles with the Clang that `gclient`
downloaded, whose revision string in `toolchain.ninja` is
`llvmorg-24-init-22876-g87a9299d-3`. The flag sets differ in ways that matter when either
binary is used to investigate a bug:

| Property | Node (`out/Release`) | V8 (`out/x64.release`) |
|---|---|---|
| compiler | GCC 13.3.0 (`cc1plus`) | bundled Clang 24 |
| optimization | `-O3` | `-O2` |
| debug information | retained | `-g0`, from `symbol_level = 0` |
| C++ standard | `-std=gnu++20` | `-std=c++20` |
| runtime assumptions | `-fno-rtti -fno-exceptions` | `-fno-rtti -fno-exceptions` |
| undefined behavior checks | none | `-fsanitize=array-bounds`, `return`, `unreachable`, each with `-fsanitize-trap` |
| uninitialized locals | as written by the source | `-ftrivial-auto-var-init=pattern` |
| warnings | `-Wall -Wextra` | `-Wall -Wextra -Werror` and clang plugins |

Two rows require explanation because they change behavior rather than only performance.
`-fsanitize-trap=…` compiles the corresponding check into a trap instruction instead of a
call into a runtime library, so code that violates the check terminates immediately and
the binary carries no sanitizer runtime. `-ftrivial-auto-var-init=pattern` initializes
every automatic variable without an initializer to a fixed byte pattern. A release build
that omits it may read indeterminate stack memory, and the value read is a function of
whatever occupied that stack slot previously. The V8 build chooses determinism, at the cost
of a small amount of extra store traffic.

The `-Werror` entry explains the pinning of the compiler. A warning in a translator is a
build failure in this project, so the compiler revision is part of the build configuration
and is downloaded by the fetch layer rather than taken from the host.

## 8. Measurements

The machine is a laptop: 11th-generation Core i7-1165G7, **4 physical cores** and 8
threads, 62 GB of RAM, and a filesystem with 126 GB free at the start. `nproc` reports 8,
which is the number every build system uses to choose parallelism, and it overstates the
machine by a factor of two for compilation.

Observed timeline, from build logs and periodic counter reads:

| Time | Node build | V8 build |
|---|---|---|
| 15:03 | `git clone --depth 1 --branch v26.15.0` starts | — |
| 15:07 | `./configure --prefix=… --ninja` succeeds | `fetch --no-history v8` starts |
| 15:09 | `[512/4863]` — ICU sources | checkout at 5.5 GB; hooks running |
| 15:12 | `[1395/4863]` — end of ICU | `gn gen` → 950 targets in 1,163 ms |
| 15:23 | `[1462/4863]` | `siso: 865/2925` with `-j5` |
| 15:33 | `[1553/4863]` | `siso: 1591/2906` |
| 15:36 | `[1620/4863]` | V8 build stopped to release cores |
| 15:54 | `[1825/4863]` | — |
| 15:57 | — | V8 restarted with `-j4`: `128/1315` |
| 16:14 | `[2206/4863]` | — |
| 16:45 | `[2502/4863]` — V8 compiler units | `343/1315` |
| 17:15 | `[2649/4863]` | `598/1315` |
| 17:45 | `[2806/4863]` | `870/1315` |
| 18:07 | linked; `node --version` works | `1262/1314` |
| 18:16 | — | `d8`, `libv8_monolith.a` written |

Totals: Node took 3h04m for 4,863 edges (mean 26.4 edges/minute); the V8 build spanned
3h09m of wall time with a 21-minute pause, for roughly 2,900 edges. Neither mean is a
useful planning number. Node's first 1,395 edges, which are mostly ICU, completed in ten
minutes, while the interval from 2,206 to 2,806 edges, which is almost entirely V8 compiler
units, moved at 6.6 edges/minute.

Disk consumption, measured per directory:

| Path | Size |
|---|---|
| `v8src/v8` (checkout, includes 44 MB `.git`) | 5.5 GB |
| `v8src/v8/out/x64.release` | 920 MB |
| `node/src` (checkout + build) | 2.5 GB |
| `node/src/out/Release` | 1.5 GB |
| `node/install` (binaries, headers, npm) | 230 MB |

The parallelism result is the one that changed the plan. Running the Node build with `-j8`
and the V8 build with `-j5` simultaneously put the load average at 12–19 on 4 physical
cores. Under that contention every `cc1plus` process ran at 68–74% of a single core, and
the CPU frequency governor scaled to 53% of the nominal 4.7 GHz, about 2.5 GHz.

The rate evidence is in two comparable windows of the same build phase. From 15:14 to
15:23, while the V8 build held five jobs, Node advanced 67 edges in nine minutes, or 7.4
edges/minute. From 15:39 to 15:54, after the V8 build was stopped, Node advanced 205 edges
in fifteen minutes, or 13.7 edges/minute, within the same band of V8 base units. Total
throughput is fixed by the physical cores, so concurrency redistributes time between
builds rather than creating it; the correct decision on this machine was to serialize the
heavy phases, which is what the 15:36 stop did. It was then partially reversed (V8
restarted at `-j4` at 15:57) for wall-clock reasons, and the two builds finished 9 minutes
apart.

## 9. Verification

A linked binary is not evidence that the build is correct. Four kinds of checks were run.

**Identity.** `d8 --version` → `V8 version 16.1.0 (candidate)`. `node --version` →
`v26.15.0`. `npm --version` → `11.21.3`. `node -p` reporting `process.versions.v8` ties the
runtime to the V8 it was compiled against and exposes the embedder string.

**Standalone V8 behavior.** The shell was asked to compute, to exercise array builtins, and
to use a private class field:

```text
$ ./out/x64.release/d8 -e 'function f(n){return n<2?1:n*f(n-1)}; print("d8 ok:", f(10), [1,2,3].map(x=>x*2).join(","))'
d8 ok: 3628800 2,4,6
$ ./out/x64.release/d8 -e 'print((function(){class A{#x=1; get x(){return this.#x}} return new A().x})())'
1
```

**V8's own test harness.** `tools/run-tests.py` selects test files, adds the flags each test
declares it needs, and reports a count:

```text
$ python3 tools/run-tests.py --outdir=out/x64.release -j4 \
    mjsunit/array-spread mjsunit/array-reduce mjsunit/es6/classes-subclass-builtins \
    mjsunit/es6/array-from mjsunit/regress/regress-crbug-1264828 mjsunit/wasm/wasm-module-builder
=== All tests succeeded
>>> 4 tests ran
```

Four of six requested names resolved. The count is the number of files matched, not the
number of test names passed, and a name that does not exist is silently not a test. This is
why the harness count is reported honestly here rather than translated into "the suite
passes": two selections did not resolve, and the correct statement is that four mjsunit
files ran and passed.

**Node functionality across subsystems.** One program exercised ESM loading, `crypto`,
`http`, `fetch`, `WebAssembly`, `Intl`, and `worker_threads`:

```json
{"h":"ba7816bf8f01","body":"ok","wasm":true,"intl":"1.234,5",
 "v8":"14.6.202.34-node.58","node":"v26.15.0","arch":"x64"}
```

The SHA-256 prefix of `abc` is the standard `ba7816bf…`; the HTTP server answered a real
`fetch`; the German locale formatted a decimal with a comma; a worker thread returned `42`.
CommonJS was checked separately (`Object.keys(process.versions).length` → 31) and a `.mjs`
file printed through the ESM loader.

## 10. Failure modes, with the exact diagnostics

Each of these cost time and none is documented in the command sequences that circulate for
these two projects.

| Failure | Exact diagnostic | Cause | Fix |
|---|---|---|---|
| `ninja -C out/Release install` | `ninja: error: unknown target 'install'` | install is a Makefile target that calls `tools/install.py`, not a Ninja edge | `make install` |
| `d8 --check test/…js` | `Warning: unknown flag --check` then `Error loading file` | the flag does not exist; test flags come from the harness | run the file directly, or use `tools/run-tests.py` |
| `node --experimental-default-type=module -e …` | `bad option: --experimental-default-type=module` | the option is not accepted by this release | use a `.mjs` file |
| `pkill -f siso` inside a shell pipeline | shell exited `143` | the pattern matched the invoking shell's own command line | select by PID or use `pgrep` output, never a pattern that matches the wrapper |
| Concurrent Node `-j8` and V8 `-j5` | load average 18, `cc1plus` at 68–74% of a core, same build phase at 7.4 instead of 13.7 edges/min | 8 threads on 4 physical cores, frequency limited to 53% of nominal | serialize phases; `-j4` per build maximum |
| `gclient` warning | `recommends version 2.46.0 or later` | installed Git 2.43 | warning only; pin with `DEPOT_TOOLS_UPDATE=0` |

One additional observation has the shape of a failure without being one. After the V8 build
was restarted, the counter reset to `128/1315`, which reads as a regression from
`1591/2906`. Nothing regressed: the denominator is the remaining plan. Anyone
debugging a slow build by watching that number across restarts will draw the wrong
conclusion in either direction.

## 11. Six claims the build corrected

1. **"Building V8 builds the V8 that Node uses."** False in this environment. The
   standalone checkout is 16.1.0; Node compiles its own vendored 14.6.202.34 from `deps/v8`
   with gyp rules. The two binaries from one session contain different engines.

2. **"Node's build system is gyp."** Gyp is only the describe layer. `./configure --ninja`
   imports the vendored gyp package from `tools/gyp/pylib` and translates the `.gyp`
   descriptions into `out/Release/build.ninja`; Ninja then performs every compile. Gyp
   does not appear in the build at all, only in the step that writes the build.

3. **"`autoninja` runs Ninja."** It ran siso 1.6.13, which consumes Ninja files and has its
   own process inventory and counters. The V8 build log's only progress signal came from
   `siso ps`, not from Ninja output.

4. **"`install` is a build target."** It is a Makefile target wrapping `tools/install.py`,
   and the Ninja graph has no edge for it.

5. **"The snapshot is part of the runtime."** With `v8_use_external_startup_data=false` it
   is a compile-time artifact: `mksnapshot` executes, `gen/snapshot.cc` is written, and that
   source is compiled into the shell and the library. The same mechanism produces
   `node_snapshot.cc` in the Node build.

6. **"More jobs build faster."** Adding the V8 build to a machine already running eight
   Node compiles lowered the same build phase from 13.7 to 7.4 edges/minute, a 46% loss.
   The limiting resource was four physical cores and a frequency governor, not scheduling
   policy.

## 12. Rules that generalize

**Attribute a failure to its layer before changing a command.** A missing file is a fetch
problem, a missing target is a describe problem, a missing symbol is an execute problem.
This run produced a fetch warning, an install target that exists in the Makefile but not in
the generated graph, and a flag diagnostic from the executable; each was fixed at the layer
that produced it, and only one of them required rebuilding anything.

**Read the denominator.** Build counters are plan-relative. Any inference about rate,
progress, or regression must first establish what the total refers to.

**Two build descriptions of one codebase is a real cost.** Node's `tools/v8_gypfiles`
duplicate a subset of V8's GN configuration, including the defines that name the engine.
When V8 gains a target or changes a default, Node's description has to be updated
separately, and the failure appears as a link error or a version string, not as a
configuration error.

**Choose configuration arguments together with the assertions that constrain them.** The
`v8_monolith` asserts on `is_component_build` and `v8_use_external_startup_data` are the
cheapest available documentation; reading them before `gn gen` prevents a class of failures
that are otherwise diagnosed at link time.

**Measure the machine before choosing parallelism.** `nproc` reported 8 on a 4-core laptop
and the CPU governor scaled to 53% of nominal under load. Parallelism chosen from `nproc`
oversubscribes physical cores and reduces throughput while increasing thermal load.

**Verify by subsystem, and report counts honestly.** A runtime that prints its version has
been linked, not tested. The useful evidence was a program that crossed module loading,
hashing, networking, WebAssembly, locale formatting, and threads, plus a test harness whose
output was reported as "4 tests ran" rather than as a suite verdict.

**A diary of exact diagnostics is engineering data.** The six failure rows above were
recorded as they occurred, each with its literal message. That record is what converts a
one-time success into a reproducible procedure.

## 13. Repository map and status

```text
/home/manuel/code/others/
  v8src/                          gclient workspace (2 files + v8/)
    .gclient                      solution: v8 @ chromium.googlesource.com
    fetch.log                     clone, gclient sync, hooks
    v8/                           checkout, HEAD 03ef05c9, 5.5 GB
      out/x64.release/
        args.gn                   the five configuration arguments
        d8                        77.5 MB shell
        mksnapshot, torque, bytecode_builtins_list_generator
        gen/snapshot.cc           serialized startup heap
        obj/libv8_monolith.a      135.5 MB static library
  node/                           working directory
    clone.log  build.log  install.log
    src/                          Node v26.15.0, d818f1a8
      out/Release/
        build.ninja               10 rules, link_pool depth 7
        node                      151.5 MB runtime
        node_mksnapshot           138 MB host snapshot generator
        gen/icudt78_dat.S         81 MB ICU data as assembly
        gen/*-tq*.cc              492 Torque-generated builtin sources
    install/                      prefix: bin/{node,npm,npx}, include/node
```

Both builds are complete and validated as described in section 9. The V8 tree remains a
`--no-history` checkout, so it supports building and testing but not history-based
investigation. The Node prefix is self-contained and records its own `npm` configuration
(`npm config get prefix` → `/home/manuel/code/others/node/install`). Nothing was installed
system-wide, and no environment variable outside these directories was modified.

## 14. Related notes

- [[PROJECT REPORT - CTK-JS-020 QuickJS and the First Futamura Projection - A JavaScript Compiler from an Interpreter - A Technical Deep Dive]] — the complementary direction: a JavaScript engine small enough to read end to end, built as a library.
- [[PROJECT REPORT - NCDU-001 - Disk usage assessment on slop - A Technical Deep Dive]] — same-day report; relevant for the disk-budget reasoning behind keeping two build trees on a 93%-full volume.
- [[ARTICLE - Playbook - Self-Contained Go Wasm and JavaScript Browser Applications]] — a build-time strategy whose inputs are pinned artifacts rather than source trees, the opposite trade from the source builds recorded here.
