---
title: "Two HTML windows on seL4 and the path to Chromium without Qt"
aliases:
  - GENODE-003
  - Running independent HTML applications on Sculpt
tags: [article, genode, sel4, chromium, qemu, operating-systems, qt]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-003]
---

# Two HTML windows on seL4 and the path to Chromium without Qt

A window vanished from the Sculpt desktop. The application had printed a zero return value, and the other window still accepted input. In the serial recording, an illegal read followed the zero. The next accounting report charged that component 1,268,994,048 bytes of RAM and 214 capabilities.

To decide whether a web page can serve as an operating system application, we need to explain how those observations can coexist. A page has a document lifetime, a window has a display lifetime, and the operating system allocates resources to a component with a third lifetime. They can end at different times. The experiment described here makes each of them observable.

> [!summary] Experimental result
> Two Genode components ran independent HTML applications under Sculpt on seL4 in QEMU with KVM. We switched focus, changed both documents, closed one application, operated the survivor and obtained two parent-confirmed exits. The complete seL4 sequence used one virtual CPU and 8 GiB of guest RAM. Both applications used our source build of Qt WebEngine. Each accounted for about 1,199 MiB just before the first close.
>
> A subsequent build audit found an especially large allocation in Chromium’s PartitionAlloc and two incomplete shell targets. The last part of this article develops a proposed Qt-free host using Chromium Headless and Genode GUI sessions. We have yet to compile or boot that host.

![The successful seL4 boot shows Alpha at 41 and Beta at 100 before any additions.](_assets/genode-003-sel4-default-01-ready.png)

*Figure 1. The first complete seL4 desktop. The two numbers, two increment fields and different accents let us identify each document across a focus change. Both pages have already run their initialization scripts.*

## What an HTML application means in this system

The simplest way to display two counters is to create two forms in one document. Each form can have its own event handler and its own state. That suffices to test JavaScript arithmetic. Closing the containing window destroys the context in which both forms run. It tells us little about the work an operating system must do to run two applications.

We instead gave each counter a separate name in the Sculpt runtime, its own document, an instance of the same native executable, a protection domain and a connection to the window manager. Each instance could request termination from the parent that started it. The browser runtime in one component had no application-level reference to the other component’s document. The pair still depended on common services, including the window manager and the depot that supplies executable files.

A **protection domain**, abbreviated PD, is the unit in which we examine a component’s address space and capabilities here. A capability gives its holder authority to use an object through a defined interface. A component obtains services by requesting sessions from its parent. The parent’s configuration determines which server supplies a session. In this experiment, a GUI request from Alpha and one from Beta both reach the window manager. The server can distinguish the sessions and apply policy to them separately. This is how a client can request a window without knowing how the desktop draws it.

This distinction determines what the experiment can test. We can exercise separate input routing, per-component accounting and independently observable termination. Both clients still rely on correct behavior from the same system services. An interaction test cannot prove isolation against a malicious client, or show how a shared server would behave after a fault.

### Which code runs where

The machine we observed was an x86-64 PC guest. QEMU provided the machine model and devices. KVM ran the virtual CPUs. The guest booted either seL4 or Genode’s base-hw kernel. Genode supplied the user-level framework, component startup, sessions and device services. Sculpt supplied a configured system built from those components. Our HTML host ran inside that system.

In this context, “on seL4” identifies the guest kernel. The HTML host uses Genode’s interfaces, the Genode port of libc, a virtual file system and the Genode port of Qt. It has no application code that calls the seL4 kernel interface directly. Both the graphics and the file-system services remain in the design when we change kernels. This makes the second kernel a useful control when investigating a fault.

The diagram shows containment and selected service relationships. The labels on the arrows identify the requests we care about. The two instances load code from the same package inventory.

```mermaid
flowchart TD
    VM["QEMU PC guest with KVM"] --> K["seL4 or base-hw"]
    K --> G["Genode core and system services"]
    G --> R["Sculpt runtime init"]
    R -->|starts| A["html_alpha PD"]
    R -->|starts| B["html_beta PD"]
    A -->|GUI| W["Window manager"]
    B -->|GUI| W
    L["Window layouter"] -->|placement policy| W
    W --> D["Composited display"]
    A -->|ROM requests| P["Depot ROM"]
    B -->|ROM requests| P
    R -->|child reports| M["Sculpt manager"]
```

A useful test of this diagram is to ask where a piece of state lives. The value 41 lives in Alpha’s HTML output element. The decision to place Alpha on the left lives in a layouter configuration. The value charged to Alpha’s PD comes from outside its JavaScript context. A program which can read the DOM has evidence for only the first of those statements.

### What had already been built

The first investigation, [[ARTICLE - Running Chromium on seL4 with Genode, Sculpt OS and Falkon|Running Chromium on seL4 with Genode, Sculpt OS and Falkon]], established the browser environment. The next, [[ARTICLE - Building Chromium from source for Genode and seL4|Building Chromium from source for Genode and seL4]], rebuilt the selected target dependency graph. That second investigation is the source of the engine used here. It compiled 113 target archives producing 272 files. The Qt WebEngine archive took 11 hours, 56 minutes and 46 seconds from the start of the target build to the archive marker. Its principal Ninja graph ran through 32,085 actions, including generated sources and stamps.

The counters remove Falkon’s browser interface. The small replacement calls `QWebEngineView::setHtml` with an HTML string. It has no tab strip, location bar, page history controls or browser settings dialog. Blink still parses and lays out the page. V8 still executes the script. Chromium still schedules work and composites the document. Qt still supplies both the host API and code used by the engine.

We reused that local engine build across the counter trials. Repeating a twelve-hour compilation would have changed neither the document nor the window placement rule under test. The useful check was whether the installed engine matched the earlier output byte for byte. The new disk inventory records the following identities.

| Artifact | SHA-256 |
|---|---|
| Local `html_window` executable | `48b3274cb06d5c9bec4f154d874c40972ca88f03e71440ca7b7874d2fbdcc463` |
| Local `libQt6WebEngineCore.lib.so`, 237,819,912 bytes | `4979cc94052b95db56e14b2859b65ec3436c8ddb3c56667e3dc9e7eda2432eff` |

The engine digest matches the local build recorded in the previous investigation. The final [disk checks](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/disk-checks.txt) also record distinct disk digests for the two kernels. The [174-file binary inventory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/duo-binaries.sha256) compared equal between these two images. The 272 files in the earlier build count outputs available in the depot. The 174 files count the binary set checked for this deployment. Neither count measures the bytes read by a virtual disk controller or the memory charged to a running client.

## Constructing two applications from one program

The experiment starts with the [source image builder](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/tool/build-sculpt-source). Its first argument identifies the build manifest directory. Its second selects a deployment. For the `duo` deployment the build installs the local application packages, checks their dependencies, compares the resolved source build against the recorded closure and builds the two PC images. The [PC profile](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/sculpt/duo-pc.sculpt) selects the `html_duo` deployment and a depot on disk. The image checker then inspects the assembled result. An edit to a file in the source tree alone cannot change a guest that has already booted from a disk image.

The [experiment installer](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/build) places the program and its new package descriptions under the local `lab` publisher. It keeps the existing `cproc` and `genodelabs` package trees available for dependencies. Three kinds of content change independently.

- The **binary archive** supplies `html_window` for x86-64. Both packages request the same program.
- Each **raw archive** supplies a private `index.html` and `html_window.config`. The installer generates them from the same templates.
- Each **package** lists its required archives and describes the runtime, including its executable, service requirements and resource budget.

The installer’s `install_counter` function takes a role, starting value, increment and accent. It changes the role argument and the raw archive reference together. This connection matters because both programs subsequently open the identical absolute path `/index.html`. The local VFS configuration determines the object that the path denotes.

| Property | Alpha | Beta |
|---|---|---|
| Sculpt child name | `html_alpha` | `html_beta` |
| Package | `lab/pkg/html_alpha/local` | `lab/pkg/html_beta/local` |
| Document source | `lab/raw/html_alpha/local` | `lab/raw/html_beta/local` |
| Program argument at index 1 | `alpha` | `beta` |
| Initial output | 41 | 100 |
| Amount added at each submit | 1 | 10 |
| Accent in the HTML | `#82ead4` | `#ffc765` |

There are two useful checks here. A role in a serial record tells us which argument the program saw. A number and accent in a frame tell us which HTML the program loaded. A packaging mistake could supply an Alpha argument and a Beta document. Checking either observation by itself would allow that mistake to pass. The [package check](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/02-check-duo.sh) inspects the generated arguments, the HTML and the archive reference in addition to checking binary hashes.

The cost of this minimal installer is that its substitutions depend on the literal spelling of the template. Changing the output tag can break a replacement without breaking the shell script. The existing check catches the particular fields the test depends on. If roles later become an application feature, passing structured application data would remove that dependence on HTML spelling. Two controlled inputs suffice for the present experiment.

### The runtime a page inherits

The [runtime file](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/pkg/runtime) assigns each child a RAM budget of `2G` and a capability budget of 10,000. These are the budgets used in the existing lab configuration. The measurements later in this article describe consumption within those budgets. We did no search for the minimum viable quota.

The [deployment](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/sculpt/deploy/html_duo) supplies routes for the requirements in that file. A GUI session goes to `wm`. The clock comes from `system_clock`. The NIC goes to the Sculpt network service. Audio playback and recording go to the mixer. A request for the Mesa GPU library goes to the CPU implementation. Some other session types, including the configured capture route, go to a black-hole service. One must inspect those routes to determine what a program in this particular system can use.

The [VFS configuration](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/raw/html_window.config) constructs a filesystem for the program. It includes ROM content, memory-backed storage, a pipe device, a clock, random devices, a socket directory, Qt plugins, fonts and engine resources. It supplies a shared-memory implementation under `/shm`. It directs standard output and standard error to the log. The same file configures the alignment used for anonymous memory mappings. That last entry will matter when we investigate a warning about a 512 MiB allocation.

Even though the document is local, the image gives each component a network session. In the seL4 serial excerpt, the network service reports zero NIC sessions, then one, then two. After the first exit that count falls to one. This is evidence that a service relationship changed. The counter’s submit handler never contacts a server. The NIC count says nothing about HTTP success. The web browsing runs described in the earlier articles constitute a separate experiment.

We also inherit the browser process model selected for this port. The arguments after `--webEngineArgs` include `--single-process`, `--no-sandbox` and `--disable-gpu-compositing`. The configuration selects a software Qt Quick backend. A renderer and the host for a given counter share a component in this setup. The separate component for the second counter gives us a boundary between the two application instances. Within a counter, the usual desktop Chromium renderer isolation assumption does not apply. The input corpus for this study consists of the two controlled, locally packaged pages.

## Following an Enter key from the desktop to the document

A keyboard test has to answer two separate questions. Which application did the desktop choose? Which element within that application receives a key? A desktop with two correct-looking windows can still route the next key to the wrong one. A page with a visible input field can also have its focus on a different element.

The [HTML template](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/raw/index.html) uses an HTML form containing a required numeric input and a submit button. A separate output element holds the result. The script gives the numeric input focus on startup, displays the viewport dimensions and writes `Ready` into the footer. In a valid form, pressing Enter in the focused input submits it. The code below reproduces the handler from the template.

```javascript
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  count.value = String(Number(count.value) + input.valueAsNumber);
  statusLabel.textContent = 'Input received';
};
```

The call to `preventDefault` keeps the browser on the current document. The output’s value is text. Converting the old value to a number before adding the amount distinguishes addition from string concatenation. Writing the result back to the output establishes the next input state. The first submission also changes the footer. Pixel counts for first and subsequent submissions can therefore differ even when the arithmetic step is constant.

In the [native program](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/src/app/html_window/main.cpp), `run_window` reads the role, constructs a `QApplication`, opens the file, creates a `QWebEngineView` and connects a load callback. It reads the entire document into a string, calls `setHtml`, shows the window and enters `app.exec()`. The C++ code never computes a counter value. The JavaScript never asks the operating system to select a window. The load callback reports a Boolean result that we can correlate with both the role and the desktop capture.

The following diagram shows the ownership of each step. It abstracts the internal browser threads. The desktop handles the switch gesture. An ordinary key continues through the focused client. The client’s application event filter can consume a close request before it reaches the page.

```mermaid
flowchart TD
    I["QEMU keyboard event"] --> F["Guest input and event filter"]
    F --> W["Window manager and layouter policy"]
    W -->|Meta + Tab| S["Select another window"]
    W -->|focused GUI session| Q["Qt platform integration"]
    Q --> E["Application event filter"]
    E -->|Ctrl + Q| C["Queue window close"]
    E -->|Enter| V["Focused WebEngine view"]
    V --> B["Blink form submission"]
    B --> J["V8 runs the submit handler"]
    J --> O["DOM output and footer change"]
    O --> P["Layout, paint and composition"]
    P --> G["Client pixels visible through GUI session"]
```

### Why the first windows overlapped

In the [first implementation](https://github.com/wesen/genode-sculpt/commit/4ef31671fc8a4d6416dfa0e20d6de0b734cff273), the application called `setGeometry` with an origin of (24, 140) or (536, 140) and a size of 464 by 480. The desktop displayed two correctly sized documents with one partly covering the other. Observing the size alone would have given us an incorrect account of the window manager’s behavior.

![Overlapping documents on the first base-hw desktop despite the different requested origins.](_assets/genode-003-initial-hw-01-ready.png)

*Figure 2. The first attempt. An overlapping region makes a rectangular comparison ambiguous. A change in the visible top window can change pixels inside the nominal bounds of the lower window.*

The policy that placed these windows belonged to the layouter. The standard configuration had a general assignment that accepted a position. The fix in [commit 11bc1aa](https://github.com/wesen/genode-sculpt/commit/11bc1aabea2a2b76697991587d87612a87fd0f57) introduces a private package for the existing layouter and adds two specific assignments before the general one. The [duo window-manager option](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/sculpt/option/duo_wm) selects that package. The desktop outside this experiment retains its own layout policy.

The client now requests its size with `resize(464, 480)`. The installer assigns each label prefix a position on `screen_1`. The assignments make the geometry useful as a test fixture. On the recorded 1,024 by 768 display, the left document spans horizontal coordinates 24 through 487. The right spans 536 through 999. Both occupy rows 140 through 619. The unused horizontal space consists of two 24-pixel outer margins and a 48-pixel gap. Each rectangle covers 222,720 pixels. Title bars fall outside the measured areas.

![The final base-hw image places two complete client rectangles side by side.](_assets/genode-003-hw-final-01-ready.png)

*Figure 3. Placement after installing the two label-specific rules. The geometry now lets us compare each document independently of changes in window decoration.*

Changing the policy had an implementation cost. The duo option repeats the connections required by the existing window manager and associated services. An upstream change to that list will need review in the private option. Modifying the default desktop would use fewer lines, but it would also change the control environment for subsequent experiments. Reusing the existing layouter with two private rules kept the comparison local.

### Why the first close failed

The first host connected a `QShortcut` for Ctrl+Q to `QWidget::close`. The binary linked, the documents loaded and focus switched. After the monitor sent `sendkey ctrl-q`, we saw no application exit or parent record. Sending Enter again changed Beta from 110 to 120. This last observation is important. A delayed repaint could explain a stale window. A newly computed number requires the page to have handled another action.

The final host installs `CounterKeys` as an application event filter for the two named roles. It passes events through unless they are a Q key press with exactly the Control modifier. For that combination it schedules `QWidget::close` on the window with a zero-delay `QTimer::singleShot` and consumes the key. Queuing the close lets the current input dispatch return before the window closes. The timer uses the window as its context.

This changes the point at which the host sees the key. We can establish that the filter worked in the measured sessions. We lack a complete trace of shortcut matching in the earlier Qt dispatch, so the experiment cannot assign the missed shortcut to a particular internal WebEngine method. That distinction matters when specifying a replacement. The durable requirement is that the host can handle its close command while the numeric input owns document focus.

## When has a component actually exited?

The second implementation exposed the more consequential failure. Beta disappeared. The application’s log reported a zero result. Alpha then reached 43. An observer watching the desktop would have had every visible reason to declare success.

![The intermediate base-hw trial shows Alpha still responding after Beta disappears, despite a fault in Beta.](_assets/genode-003-hw-07-survivor.png)

*Figure 4. A misleading success. The serial evidence below belongs to the same intermediate trial. This build included work in progress after the placement change.*

The [retained failure excerpt](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/startup-and-exit.txt) contains the following sequence. The shortened lines preserve the application names, values and fault location.

```text
html_beta   duo exit "beta" 0
html_beta   Warning: 48 dangling allocations at allocator destruction time
Error: illegal READ at address 0x40023e380
       pd='init -> runtime -> html_beta' thread='ep' ip=0x4c6a8
manager     duo html_beta bytes=1268994048 caps=214
```

The number in the first line came from the return of the Qt event loop. It was printed inside the application. The next two records locate a failure later in the component lifetime. The fourth record comes from an external observer that continued to report the component’s resources. An address and an instruction pointer without a symbolized stack cannot identify a particular destructor. They do establish that our check ended too early.

### The exit path in this port

The source of [Genode libc’s exit implementation](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/libports/src/lib/libc/exit.cc) answers a natural question about a shorter exit path. In this port, `_exit` calls `Libc::execute_atexit_handlers_in_application_context()` and then `genode_exit`. In the [dynamic loader](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/base/src/lib/ldso/main.cc), `genode_exit` invokes `binary_ptr->call_dtors()` before it calls the parent’s `exit` method. It then sleeps while waiting for destruction. Calling `_exit` directly would still traverse code implicated by the timing of the fault.

The [final application entry](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/src/app/html_window/entry.cc) uses a build option to supply its own `Libc::Component::construct`. The [target makefile](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/experiments/html_window/src/app/html_window/target.mk) clears `QT6_COMPONENT_LIB_SO`. This suppresses the usual Qt component entry library while retaining the port’s support code. The new entry still calls `qpa_init` and `populate_args_and_env` inside `Libc::with_libc`. It passes the Genode parent reference into `run_window`.

For the two disposable counter roles, `run_window` records the return of `app.exec()` and calls the following function while its local Qt objects are still in scope.

```cpp
[[noreturn]] void finish_counter(Genode::Parent &parent, int status)
{
    parent.exit(status);
    Genode::sleep_forever();
}
```

This changes which code must complete before the parent can see the exit. The local Qt objects do not unwind on this path. The process-wide exit handlers and loader destructors on the normal path are bypassed. The ordinary single-window case still returns to the libc exit path. A failure to open the document also returns before the counter reaches this special close path.

The counters keep their state in the document and have no application file to commit on close. This makes the trade acceptable for a disposable demonstration. An editor with unsaved changes or a component with an outstanding storage transaction would need an explicit completion protocol. We have neither diagnosed the exact Qt teardown fault nor established that the direct parent call cleans up every resource. The warning records after both successful runs give us a reason to investigate that question separately.

### Obtaining a result from outside the application

The [sandbox child policy](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/os/src/lib/sandbox/child.h) maintains an exit flag and an exit value. For the local, non-propagating case it records the value, closes sessions and triggers a new report. The [report writer](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/os/src/lib/sandbox/child.cc) emits an `exited` attribute. The [Sculpt manager change](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/src/app/sculpt_manager/main.cc) observes the runtime state and prints the exit value when that attribute appears. For a live child it reads the nested RAM and capability usage values instead.

The resulting trace has three authors. The application records an event-loop return. Runtime init records a child exit. The manager records what it saw in the child report. Repeated manager reports can contain the same exit value. The number of printed records therefore has no one-to-one relationship to the number of exits.

```text
1425  html_beta     duo event loop returned "beta" 0
1426  runtime       child "html_beta" exited with exit value 0
1427  manager       duo html_beta exited=0
1428  manager       duo html_alpha bytes=1256673280 caps=761
```

These lines from the [one-CPU seL4 run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/sel4-events.txt) give a stronger result than Figure 4. They establish a successful parent-visible transition for Beta while Alpha was still accounted as a live child. We still need the next visible addition to establish that Alpha is responsive. Conversely, that addition alone could never establish that Beta had exited.

## Reconstructing the guest trials

Once a close was observable from the parent, we could use the same questions on both kernels. Did both documents run? Did an addition affect the selected document? Could we switch to the other document and select it again? After the first exit, did the remaining program compute a new value? Did the parent see the second exit?

The [launcher](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/01-boot-duo.sh) uses QEMU’s `q35` machine, KVM, the host CPU model, a VGA device set to 1,024 by 768 and an emulated e1000 NIC with user networking. It attaches the raw disk with `snapshot=on`. A new QEMU process can therefore test the same base image without carrying forward writes from a previous boot. A second sequence in the same QEMU process has different semantics. It retains the state of both documents.

The serial stream is recorded separately from the monitor. The monitor uses a Unix socket on the development machine. We issued keyboard commands and `screendump` requests through that socket. The captures show the guest display without a host desktop, browser inspection interface or host screenshot overlay. The serial pipeline applies `uniq` to consecutive equal lines. This preserves the ordering used below while making the recording unsuitable for counting every recurrence of an identical message.

### The control run on base-hw

The final base-hw guest used two virtual CPUs and 8,192 MiB of RAM. Alpha received the first Enter and went from 41 to 42. Meta+Tab selected Beta. Its Enter changed 100 to 110. After switching back we closed Alpha. A subsequent Enter changed Beta to 120. The parent then saw Beta exit. Both reported zero.

![Beta at 120 after Alpha has exited on base-hw.](_assets/genode-003-hw-final-07-survivor.png)

*Figure 5. The surviving base-hw client after a new submission. Compare the new value with the first value in Figure 3 and the two exits in the [base-hw event excerpt](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/hw-events.txt).*

This test established that the generated packages, explicit layout, keyboard filter and direct parent exit could work together. It gave us a way to separate application behavior from problems that might occur earlier during a seL4 boot. The control also made it possible to reverse the order of closure in the subsequent complete seL4 test.

### Two failed boots and a partial desktop on seL4

We first preserved both the virtual CPU count and RAM size. Two separate boots stalled while loading the system. The monitor’s cumulative disk read counts stopped at 330,863,616 and 330,851,328 bytes. The difference is 12,288 bytes. The proximity warranted repeating the test. A cumulative read counter aggregates operations from the guest. It cannot tell us which file occupied the last sector, whether two reads were of the same block, or which source instruction asked for it.

In both recordings a warning about the mapping cache of `ahci-0.3.fs` appeared next to the same error. The [selected diagnostic records](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/startup-and-exit.txt) preserve the pair.

```text
Warning: flush page table entries - mapping cache full - PD: init -> runtime -> ahci-0.3.fs out of CAP
Error: _alloc_and_map failed, seL4_*_Page*_Map()
```

The [seL4 virtual-memory implementation](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/base-sel4/src/core/include/vm_space.h) narrows the meaning of the second line. In `_alloc_and_map`, the code prepares a page-table object, obtains a selector, invokes a mapping function and checks the result. The quoted diagnostic is emitted after that function reports failure. The code then calls `_unmap_and_free` and returns the result. The message omits the precise failing operation and its arguments. The adjacent filesystem warning is a reason to examine mapping pressure. Adjacency alone cannot identify a causal chain.

We then tried two changes separately on fresh snapshots of the same disk. Reducing RAM to 6,144 MiB with two CPUs allowed startup to progress beyond the previous read counts. Alpha reported dangling allocations and illegal reads during startup. Beta reached 100, accepted Enter, displayed 110 and exited. A single screenshot of Beta could be mistaken for a successful one-window deployment. The serial recording and the manifest identify the absence of Alpha as a failed startup.

![Beta reaches 110 in the 6 GiB seL4 trial in which Alpha failed during startup.](_assets/genode-003-sel4-final-6g-beta-enter.png)

*Figure 6. The partial desktop. This provides a concrete case in which a sibling continued after a failure. It gives no bound on the effects of other failures.*

Restoring 8,192 MiB and selecting one virtual CPU yielded both documents and a complete input and exit trace. The following table summarizes the final disk trials. Each row represents a particular observation. There are too few boots to estimate a success rate.

| Guest kernel | vCPUs | RAM in MiB | Observation |
|---|---:|---:|---|
| base-hw | 2 | 8,192 | Two documents, two additions before the first close, a survivor addition and both exits |
| seL4 | 2 | 8,192 | Mapping diagnostic and stalled disk reads in two boots |
| seL4 | 2 | 6,144 | Alpha faulted, Beta submitted and exited |
| seL4 | 1 | 8,192 | Two documents, repeated keyboard sequence and both exits |

The last row is the configuration used by the current seL4 launcher. A single virtual CPU changes possible scheduling interleavings. Changing the guest memory size also changes the memory available to the system. We did not instrument either variable sufficiently to explain why the mapping failed. In particular, this experiment does not establish a general limitation of seL4 to one CPU or suggest that less RAM is a fix.

### The unexpected second increment

On the successful seL4 boot, Beta received the first Enter. It reached 110. We switched focus to Alpha and issued a single `sendkey ret` monitor command. Alpha moved from 41 to 43. We had expected 42.

![Alpha shows 43 after one monitor Enter command, while Beta remains at 110.](_assets/genode-003-sel4-default-04-enter.png)

*Figure 7. The original input anomaly. A monitor command, a guest key press and a form submission are three different observable events.*

The [input configuration](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/sculpt/event_filter/default) includes key repeat with a delay of 230 ms and a period of 40 ms. These are configuration values. We did not record timestamps for the guest press, release and submit events. It would be premature to attribute the extra addition to repeat handling. To test whether the anomaly persisted, we specified a 20 ms hold for each command. That duration lies below the configured repeat delay. The observed subsequent additions were all single increments. Host and guest timing need a more direct measurement before interpreting the change.

We returned focus to Beta and used the last frame as the beginning of the next sequence. Alpha therefore started the repeated test at 43 and Beta at 110. The distinction between a new trace and a new boot accounts for the apparently inconsistent starting numbers.

### Reading the second sequence pixel by pixel

Our [frame checker](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/04-check-frames.py) asks ImageMagick for the absolute number of different pixels in each client rectangle between successive frames. For each transition we count positions at which the pixel values differ. The script infers the initial client from the first change. It then checks the expected sequence of changed rectangles. A switch can change the title bar while leaving the two measured regions identical.

| Frame | Monitor action since previous frame | Alpha | Beta | Changed pixels in Alpha | Changed pixels in Beta |
|---|---|---:|---:|---:|---:|
| 01 | Existing baseline | 43 | 110 | — | — |
| 02 | `sendkey ret 20` | 43 | 120 | 0 | 915 |
| 03 | `sendkey meta_l-tab 20` | 43 | 120 | 0 | 0 |
| 04 | `sendkey ret 20` | 44 | 120 | 1,406 | 0 |
| 05 | `sendkey meta_l-tab 20` | 44 | 120 | 0 | 0 |
| 06 | `sendkey ctrl-q 20` | 44 | Closed | 0 | 222,720 |
| 07 | `sendkey ret 20` | 45 | Closed | 1,439 | 0 |
| 08 | `sendkey ctrl-q 20` | Closed | Closed | 222,720 | 0 |

![Both counters with Alpha at 44 and Beta at 120 immediately before the first seL4 close.](_assets/genode-003-sel4-final-05-return.png)

*Figure 8. Frame 05. Beta has focus again. Neither document changed during the switch from frame 04.*

![Alpha at 45 after Beta has exited on the one-vCPU seL4 guest.](_assets/genode-003-sel4-final-07-survivor.png)

*Figure 9. Frame 07. The new value is the evidence of continued execution. The manager’s report supplies the independent evidence of Beta’s exit.*

The zero counts in the inactive document are exact for these captured frames. They do not imply that the inactive renderer stopped running, that its memory stayed constant, or that it never repainted the same values. Similarly, a comparison that detects 915 changed pixels cannot determine the numeral 120. We read the numbers in the images and used the script to verify where changes occurred. A moving caret or animation would need a different visual test. No discrepancy of that kind occurred in the recorded inactive regions.

The full-rectangle changes during closure have a simple interpretation. The newly exposed desktop differs at every measured position. The successful base-hw run had the inverse order, with 1,500 pixels changing on Alpha’s first addition and 2,169 on Beta’s first. The surviving Beta changed 915 pixels. Its larger first change is consistent with the footer changing on the first submission.

## Accounting for a window that costs more than a GiB

A counter contains only a small amount of application state. The component that renders it includes a browser runtime, language runtime, native libraries and their allocators. To estimate the cost of one more application we need to know which resources are charged separately, which remain in services and which quantities describe an entirely different operation.

The [resource report structure](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/os/src/lib/sandbox/types.h) contains quota, used and available values. The manager records the `used` values for RAM and capabilities for the two children and the depot ROM service. The [lifecycle checker](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/03-check-lifecycle.py) keeps the latest sample for each name. When it sees the application return, it prints the preceding observations. The following values are the latest ones before the first close. They are sampled values, potentially from different instants. They do not measure peak use.

| Kernel | Component | Reported RAM in bytes | MiB | Capabilities |
|---|---|---:|---:|---:|
| base-hw | Alpha | 1,279,610,880 | 1,220.33 | 238 |
| base-hw | Beta | 1,279,610,880 | 1,220.33 | 238 |
| base-hw | Depot ROM | 519,864,320 | 495.78 | 253 |
| seL4 | Alpha | 1,256,673,280 | 1,198.46 | 761 |
| seL4 | Beta | 1,256,824,832 | 1,198.60 | 798 |
| seL4 | Depot ROM | 519,933,952 | 495.85 | 300 |

One MiB is 1,048,576 bytes. Before the second seL4 close, Alpha used 1,256,689,664 bytes and 765 capabilities. That is an increase of 16,384 bytes and four capabilities since its sample in the table. Depot ROM still used 519,933,952 bytes, with its capability count down from 300 to 252. The service remained present. Its entire balance cannot be charged again to each document.

The difference between the two kernels’ capability counts is substantial. The experiment simultaneously changed the kernel, CPU count and execution history. The captures contain no inventory of the individual capabilities. A per-type breakdown under equal configurations would be required to assign the difference to any specific kernel mechanism.

Several quantities have now appeared with units of bytes. The binary size describes a file. Disk reads describe cumulative traffic. A quota specifies an allocation budget. A PD report describes the charge at observation time. The guest’s configured RAM describes the machine. None of these, taken in isolation, measures unique resident bytes attributable to JavaScript. For example, disabling QML could reduce the contents of a package while leaving a large browser allocation almost entirely unchanged.

The parent records after each close also contain `depot_rom failed to return session RAM quota` warnings. The seL4 trace includes `invalid signal-context capability`. The close experiment therefore establishes that the supervisor saw both exits. A full reclamation test would need to follow the accounts across repeated creation and destruction, including the services that outlive each child.

### Following the 512 MiB request through the compiled allocator

Both successful boots emitted the same message once for each client in the selected [startup records](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/startup-and-exit.txt).

```text
Warning: AllocPagesWithAlignOffset(): making larger allocation for requested alignment.
Original size: 536870912, new size: 1073737728
```

The number is large enough to investigate before estimating savings from removing Qt. We can connect four observations that come from different parts of the build.

First, the retained Chromium configuration has `use_partition_alloc=true` and `use_partition_alloc_as_malloc=false`. Chromium can use PartitionAlloc internally even when it does not replace the process-wide implementation of `malloc`. The [PartitionAlloc design document](https://chromium.googlesource.com/chromium/src/+/main/base/allocator/partition_allocator/PartitionAlloc.md) describes the allocator’s use of address space. The numerical choices below come from the local Genode source and object files.

Second, in this checkout the relevant source directory under Chromium is `base/allocator/partition_allocator/src/partition_alloc/`. The platform branch in `partition_alloc_constants.h` used here sets `kPoolMaxSize` to `256 * kGiB / 1024`, or 256 MiB. The regular pool and the BackupRefPtr pool use this size. The generated header `partition_alloc_buildflags.h` enables `GLUE_CORE_POOLS`. In `partition_address_space.cc`, `PartitionAddressSpace::Init` allocates the two equal pools together. It passes twice the regular pool size as both the length and the alignment to `AllocPages`.

We can test this interpretation without inferring which conditional branches the compiler selected. The [audit output](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/qt-audit.txt) includes selected instructions and a relocation from the x86-64 object `allocator_core/partition_address_space.o`. The disassembly assigns `0x20000000` to each of the first two integer argument registers, through writes to `edi` and `esi`. The relocation names `partition_alloc::AllocPages`. An addition of `0x10000000` to the returned address locates the second pool. In decimal the two input values are both 536,870,912. The separation of the pools is 268,435,456 bytes. This is direct evidence about the code we built.

Third, `page_allocator.cc` first attempts an exact-size allocation. If the returned address does not have the required alignment, the code frees that attempt and can request a longer range. Suppose allocations start on boundaries separated by `G` bytes and the requested alignment is `A`, a multiple of `G`. The possible distances from a returned base to the next aligned address are 0, `G`, `2G` and so on through `A − G`. An extra `A − G` bytes therefore suffices to fit an aligned range of length `L` even at the worst starting offset. The local source computes precisely that upper bound.

```text
L = 536,870,912                       requested length
A = 536,870,912                       requested alignment
G =       4,096                       page allocation granularity

try_length = L + (A − G)
           = 536,870,912 + 536,866,816
           = 1,073,737,728 bytes
           = 1 GiB − 4 KiB
```

This calculation reproduces the serial warning exactly. The alignment of the pool, the granularity in the fallback formula and the allocator’s actual choice of address are separate quantities. The counter’s libc configuration sets `align_log2: 21`. That requests an alignment of 2²¹ bytes, or 2 MiB. An address aligned to 2 MiB is only aligned to 512 MiB when its 2 MiB index is a multiple of 256.

Fourth, we can trace the allocation across the port boundary. In `page_allocator_internals_posix.h`, the Genode branch of `TrimMappingInternal` advances the returned address over any leading excess but compiles out the usual `FreePages` calls for both the prefix and the suffix. The [libc implementation of anonymous mmap](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/libports/src/lib/libc/file_operations.cc) calls `mem_alloc(executable)->alloc(length, config().mmap_align)`, clears the page-rounded length with `bzero` and registers the range. The [anonymous memory allocator](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/libports/src/lib/libc/libc_mem_alloc.cc) tries its current ranges and can expand the pool with a RAM dataspace. This path can incur a material backing-store and initialization cost simply to obtain an aligned interval.

There is a reason to study the two implementations together before changing either. The observed anonymous `munmap` implementation looks up the registered start and frees the allocation by that start address. A call that tries to release only a prefix at the original start could free the allocation containing the desired range. A suffix with a different start requires its own registration. Merely enabling the two calls that the Genode port omitted would be an unsound experiment.

The evidence supports a specific hypothesis. The compiled pool request matches the numbers in the warning, the fallback can retain excess space, and libc clears the large range. We still lack a runtime call stack identifying each warning and a measurement of PD usage immediately before and after the allocation. It would be wrong to subtract 1 GiB from the measured charge and call the remainder the cost of Qt. A Qt-free host using the same Chromium allocator could repeat the allocation.

The next measurement should record the requested length, alignment, returned base, aligned subrange and actual dataspace expansions for that request. Sample the child account before the first attempt, after any free, after the fallback and after page initialization. Distinguish reusable allocator capacity from backing storage returned to the parent. If that trace confirms the hypothesis, the relevant change belongs in the allocation interface that can express an aligned mapping and retain its correct ownership information. A global 512 MiB alignment for every small anonymous allocation would also affect unrelated clients and could inflate backing requests.

## Finding the parts of Qt that remain

The page itself contains no Qt code. It is reasonable to ask whether the host could call the already built engine through a different window API. We tested this first because it would preserve the most expensive output of the previous build.

A binary’s ELF dynamic section contains `DT_NEEDED` entries naming direct shared-library dependencies. The [audit script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/05-audit-qt.py) reads that section with `readelf -d`, selects the names containing `qt` without regard to case and prints the names for inspection. It also reads the linker response files, which contain the input paths the build supplied for the core target.

| Inspected output | Direct library names | Qt names | Examples |
|---|---:|---:|---|
| `html_window` | 22 | 14 | Widgets, WebEngineWidgets, WebEngineCore, QML, Quick |
| `libQt6WebEngineCore.lib.so` | 17 | 10 | Core, Gui, Network, OpenGL, QML, Quick, WebChannel |

The two sets overlap. Adding the counts would double-count libraries. The important result is that the second row exists independently of the first. A new native executable that still loads this WebEngineCore library would need to satisfy those Qt dependencies even if the application never includes a Qt header. The CMake file’s short `target_link_libraries(html_window PRIVATE Qt6::WebEngineWidgets)` declaration conceals much of the resulting runtime graph.

The retained `QtWebEngineCore_objects.rsp` contains 6,036 distinct path tokens. Of these, 163 are under `obj/QtWebEngineCore/`. The archive response file contains another 1,152 distinct tokens. These counts describe link inputs. They give no estimate of the fraction of code attributable to Qt, because archives can contain many object files, object files can have different sizes and the linker can omit unused sections. Removing 163 paths would also leave dependencies on the behavior supplied by those objects.

### Why the GN argument is misleading in isolation

The local Qt WebEngine 6.8.3 source archive identifies its Chromium version in `chrome/VERSION` as 122.0.6261.171. In the retained GN output the following settings coexist.

```gn
target_os = "freebsd"
is_component_build = false
use_qt = false
is_qtwebengine = true
use_glib = false
use_ozone = true
ozone_auto_platforms = false
ozone_platform_headless = false
ozone_platform_external = true
ozone_platform = "qt"
```

Each switch belongs to a particular part of the build. In `ui/qt/qt.gni`, `use_qt` controls a Linux desktop integration option. In `build/config/BUILD.gn`, `is_qtwebengine` causes the build to define `TOOLKIT_QT`. The compiled allocator target itself carries that define. The external Ozone configuration in Qt’s `src/core/ozone/ozone_extra.gni` registers the platform named `qt`. The normal Linux option being false is fully consistent with this engine being a Qt product.

The FreeBSD selection also needs context. The cross-build uses the port’s toolchain and platform patches. In the local `build/build_config.h`, the FreeBSD preprocessor branch also recognizes `__GENODE__` and defines `OS_GENODE`. The Genode-specific handling in the allocator is one consequence. V8’s `src/common/globals.h` has Genode-specific stack and code-range choices as well. Replacing the source tree with a fresh desktop checkout would require recovering these changes along with the build rules that selected them.

### The work a replacement has to perform

Chromium’s [Content module description](https://chromium.googlesource.com/chromium/src/+/main/content/README.md) separates the web platform from features of a particular browser application. The local host currently reaches Content through Qt WebEngine. To replace the Qt code we need to identify who starts the browser, who schedules work, how it finds its resources, where the pixels go and how input reaches a focused renderer.

| Responsibility | Evidence in the retained port | Consequence for a native host |
|---|---|---|
| Component entry and argument setup | `entry.cc` calls `qpa_init` and libc helpers | Keep the Genode startup convention and remove Qt platform initialization |
| Browser creation | `QWebEngineView`, `src/core/web_engine_context.cpp` | Supply a Content embedder and give the page an explicit lifetime |
| UI scheduling | `browser_main_parts_qt.cpp` defines `MessagePumpForUIQt` | Ensure browser tasks, timers and input all progress while the page is idle |
| Platform graphics | `src/core/ozone/ozone_platform_qt.cpp` and `surface_factory_qt.cpp` | Select a working offscreen platform and deliver the result to a Genode GUI session |
| Resource discovery | `base/i18n/icu_util.cc` consults `DIR_QT_LIBRARY_DATA` under `TOOLKIT_QT` | Package the selected target’s resources and resolve them through the component’s VFS |
| Input and shutdown | Qt platform integration, `CounterKeys` and `finish_counter` | Deliver ordinary keys to Chromium and make the parent observe an orderly exit |

Consider scheduling in detail. Qt’s `web_engine_context.cpp` installs a factory with `base::MessagePump::OverrideMessagePumpForUIFactory`. Its `MessagePumpForUIQt` schedules immediate or delayed work. When scheduled, it asks the Chromium delegate to run work, handles immediate work and idle work, then arranges the next deadline. This is why a counter can continue loading after a call to `setHtml` returns. A replacement that simply blocks waiting for a Genode key can prevent browser steps required to paint the first frame.

Graphics involves two different interfaces as well. The [Ozone overview](https://chromium.googlesource.com/chromium/src/+/main/docs/ozone_overview.md) describes the Chromium platform interface beneath Aura for low-level graphics and input. The [Genode GUI session](https://genode.org/documentation/genode-foundations/26.05/api/OS-level_session_interfaces.html) provides a virtual framebuffer, an input stream and views. The two APIs have different notions of when an image exists and who owns its storage. The next design must make that transfer explicit.

## The first Qt-free port I would build

The intended result is a target application that displays the same local document, handles the same keys and exits under the same parent, with no Qt code required in its executable, its runtime library dependencies or the resources its deployment loads. We can retain the patched Chromium source from the Qt WebEngine archive and the build machine’s existing tools. The archive’s origin and the target’s runtime requirements are separate questions.

For the first port, the supported input consists of the two packaged UTF-8 counter documents, one per component, in the recorded 464 by 480 client area. The desktop controls focus. The interactive test uses Enter on the initially focused numeric input, Meta+Tab at the desktop and Ctrl+Q at the host. The demonstration relies on the fixed, valid initial numeric amounts. It requires normal page load, script execution, text layout, key handling and visible updates. It does not require a browser address bar or arbitrary navigation. Testing a general web browser would add network, storage, origin and isolation questions that the two documents cannot answer.

### Testing the two available Chromium shells

We investigated the simplest build change first. Could we select an existing shell in the retained Ninja graph? Both `content_shell` and `headless_shell` were visible as targets. Neither had been built during the successful WebEngine compilation. The presence of a build rule tells us that the generator described the target. It cannot establish that the source archive includes every file needed to execute the rule.

The audit ran `ninja -n` for each target in the retained output directory. It also used `ninja -t inputs` to enumerate unique named C, C++, Objective-C++ and related compilation inputs below the corresponding source directory. The count applies to those named paths in this particular graph. It omits headers discovered during compilation, generated files outside the selected subtree and other directories used by the target.

| Target in the WebEngine graph | Subtree examined | Named source inputs | Missing there | First missing input reported by the dry run |
|---|---|---:|---:|---|
| `content_shell` | `content/shell/` | 32 | 19 | `cc/test/animation_test_common.cc` |
| `headless_shell` | `headless/` | 39 | 0 | `components/policy/resources/policy_templates.py` |

The first target lacks central browser code, including `shell.cc`, `shell_browser_context.cc` and `shell_browser_main_parts.cc`. The second contains the core browser implementation that we need to study. Its failure occurs in a separate policy-generation dependency. Both commands returned failure. The table gives us a reason to start with Headless. Regenerating GN may expose further missing inputs.

There are three plausible ways to preserve the HTML behavior. Continuing to use the existing widget is the least expensive when the goal is to draw the UI in HTML. It already does that and it retains the direct Qt requirements measured above. Writing our own Content embedder and a full Ozone platform would offer direct control of output, but would require substantially more startup, window-system and graphics work before the first visible test. The proposed experiment uses the Headless embedder already present in the tree, its existing offscreen compositor and a native Genode client that presents the result. This lets us test display delivery by comparing a captured browser bitmap with the guest framebuffer.

“Headless” here describes how Chromium produces its output. Chromium creates internal windows and a compositor without asking a desktop window system to display its own top-level window. Our Genode component owns the visible view. No separate debugging server is needed to move pixels or process input.

```mermaid
flowchart TD
    P["Sculpt runtime init"] --> H["Proposed native Genode HTML component"]
    H --> E["Headless Content embedder"]
    E --> B["Blink, V8 and Chromium compositor"]
    B --> O["Headless Aura and Ozone surface"]
    O -->|frame callback| S["Owned bitmap"]
    S -->|convert rows and refresh| G["Genode GUI framebuffer and view"]
    G --> W["Existing Sculpt window manager"]
    W -->|focused input| I["Genode input handler"]
    I -->|post ordinary keys| E
    I -->|close request| H
    H -->|exit after shutdown| P
```

### Build a separate target in the existing port

I would keep the successful source depot intact and generate a second output directory. The new target should be a small application in a research branch of the port, with the Chromium-facing source beside `headless/app/headless_shell.cc` and the Genode packaging beside `repos/gems/experiments/html_window`. Keep the port edits in versioned source or a reproducible patch set. Editing files under an extracted depot or hand-editing `build.ninja` would lose the changes on the next generation.

The first build milestone is a linkable component containing Headless without the Qt application target. Use the same x86-64 cross-toolchain and preserve the Genode platform defines, libc linkage and V8 host tools. Express the target dependencies in GN and let the Genode build supply its component entry and final link requirements. The existing `headless/BUILD.gn` shows how `headless_shell_lib` incorporates the shell entry and utility client, and how it depends on `headless_non_renderer` and Content. A new entry that calls Content must retain the renderer and utility registrations needed by this non-component build. A successful link of the browser-only subset would still leave process initialization untested.

The selection we want to test is shown below. These are proposed changes in the second output tree. They are insufficient as a command for reproducing the existing guest.

```gn
is_qtwebengine = false
use_qt = false
use_ozone = true
ozone_auto_platforms = false
ozone_platform_external = false
ozone_platform_headless = true
ozone_platform = "headless"
```

Remove the override that points `ozone_extra_path` at Qt’s external platform list. Inspect `build/config/ozone.gni` and the generated platform list to make sure the selected implementation is present. Trace the resulting commands for `TOOLKIT_QT`, Qt include paths and Qt linkage. If changing `is_qtwebengine` also removes a needed Genode patch, isolate that behavior under the port’s platform condition and test it directly. The useful distinction is whether a change is necessary for Genode or for a Qt API.

Regenerate the target graph, then repeat the dry run and input inventory against that graph. For the policy generator, determine whether its target is still required by this application. Restore required generators, definitions, headers and resources from the matching Chromium revision. Keep a manifest with their provenance. Generating an empty policy file to satisfy Ninja could conceal a later inconsistency in compiled data. The two dry-run failures in the table establish a lower bound on the existing graph’s missing inputs. They tell us little about files activated by a different set of GN arguments.

The package must also provide the data actually opened by the resulting executable. The current archive `qt6_webengine_resources.tar` contains `qt/resources/icudtl.dat` and Qt-named resource packs at several scales. The new target should install its own generated resource packs, ICU data, necessary fonts and any snapshot files its V8 configuration requests. Check path resolution from within the component. The tested configuration also mounts `vfs_qtwebengine_shm`. Inspect its consumers and the new target’s shared-memory calls before deciding which VFS modules to include. A module name alone cannot establish which source APIs it uses or whether the new process will open it.

The existing [disk checker](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/tool/check-sculpt-image) begins by requiring the Qt WebEngineCore file. It recognizes the existing lab host by name. A native profile therefore needs an explicit branch in the checker, with its own required executable, resource list and package identity. Keep the file extraction and byte comparison on the actual ext2 volume. The new test should examine every executable and shared library required by the client, its link map for static inputs, the VFS plugin list and actual startup file requests. Repeat the guest test with Qt libraries and plugin archives absent from the deployment. A direct dependency count on the executable alone would miss a library loaded by a plugin.

### Start a page and keep its event loop running

For a first run, retain the Genode libc component entry and argument setup. Remove `qpa_init`. In this revision `HeadlessBrowserMain` in `headless/app/headless_shell.cc` is a local function in an anonymous namespace. A separately linked program cannot call it as a public library function. Use the startup pattern in that file. Construct a `HeadlessBrowserImpl` with the application’s start callback, give it to a `HeadlessContentMainDelegate`, populate `content::ContentMainParams` and call `content::ContentMain`. Keep the delegate alive for the call.

When the browser invokes the start callback, use `HeadlessBrowser::CreateBrowserContextBuilder` and the context’s `CreateWebContentsBuilder`. The first object owns browsing state. The second creates one document. The startup code should set the initial URL from the trusted packaged document, request the recorded viewport and enable control of compositor frames. For these self-contained documents the host can read the exact UTF-8 bytes from `/index.html` and construct a properly encoded `data:text/html;charset=utf-8` URL. Test the decoded content against the source bytes. This choice avoids relying on navigation to a guest filesystem path and does not define storage or origin semantics for a future application with external assets.

The scheduling experiment should come before diagnosing a blank window. In this tree `base/message_loop/message_pump_for_ui.h` selects `MessagePumpLibevent` on the BSD branch when GLib is absent. Qt currently overrides the UI factory. The replacement must demonstrate that the selected pump can wake for a posted task, meet a delayed task’s deadline and accept input while idle. Inspect the POSIX-specific Headless main parts as well. They contain signal-pipe and descriptor-watcher code that the WebEngine run did not exercise in this role.

Use a Genode entrypoint to receive GUI signals. Copy the needed values out of the session event and post work to Chromium’s browser UI task runner. Keep the browser objects on that sequence. Move completed pixel data back to the GUI owner by an explicit notification and a buffer whose lifetime covers the handoff. Check that the thread running Content does not monopolize the entrypoint needed to service the GUI. The first scheduler test should be able to post a task in both directions while no keyboard event is arriving. This is a prerequisite for making initial paint independent of user activity.

### Present one software frame

Start by filling a view with a known pattern using the native GUI session. The existing [status bar](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/os/src/app/status_bar/main.cc) demonstrates `Gui::Connection`, `Gui::Top_level_view`, `buffer`, the framebuffer dataspace and `framebuffer.refresh`. The [screenshot trigger](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/gems/src/app/screenshot_trigger/main.cc) shows how `input.sigh` and `input.for_each_event` deliver GUI events. Reuse those interfaces. A recognizable test pattern verifies the channel order, extent, stride and view placement before running Chromium. It is a temporary diagnostic in the same presentation path.

For the browser frame, the public `headless/public/headless_web_contents.h` offers builders, observers and close operations. The method that can return a bitmap in this tree is in `headless/lib/browser/headless_web_contents_impl.h`. It is an internal interface. Keep the call in the pinned Chromium target, using `HeadlessWebContentsImpl::From` to obtain that implementation. The following pseudocode describes the ownership and scheduling decisions. The procedure names outside the Chromium calls denote proposed application work.

```text
on_browser_start(browser):
    context = browser.CreateBrowserContextBuilder().Build()
    page = context.CreateWebContentsBuilder()
                  .SetInitialURL(local_document_url)
                  .SetWindowSize(client_size)
                  .SetEnableBeginFrameControl(true)
                  .Build()
    observe page creation, navigation and failure
    request the initial frame when the compositor is ready

on_presentation_tick(time, deadline, interval):
    if closing or a frame is pending:
        return
    mark frame pending
    HeadlessWebContentsImpl.From(page).BeginFrame(
        time, deadline, interval, animate_only=false,
        capture_screenshot=true, callback=on_frame)

on_frame(damage, bitmap, diagnostic):
    mark frame complete
    if closing:
        discard the result
    else if a nonempty bitmap is available:
        transfer ownership to the GUI entrypoint
    record the diagnostic and whether readback succeeded

on_gui_bitmap(bitmap):
    compare dimensions and row layout with the mapped framebuffer
    convert the visible rows into the framebuffer pixel format
    refresh the client rectangle
```

The one-frame limit follows from the implementation. `BeginFrame` reports “Another frame is pending” if the previous request is still active. It checks whether the render widget has a surface available for copying and, when possible, requests `CopyFromSurface`. It also issues an external begin frame to the compositor. A pending-frame object collects the acknowledgment and the readback. The first request can encounter a surface that is still unavailable. Frame acknowledgment, a successful navigation and a nonempty bitmap are three different conditions. A later presentation tick must be able to obtain the first painted result.

The renderer may produce a bitmap with a row stride different from the byte width of its visible pixels. Check the size, stride, pixel format and accessible byte range before writing the mapped buffer. Convert into the format of the actual Genode surface and respect the dimensions of the mapping. In the recorded geometry, one tightly packed four-byte image is `464 × 480 × 4 = 890,880` bytes. A full readback and a subsequent copy can each move that much payload per displayed update. The first test measures correct pixels and timing. It makes no claim about the attainable rate for an animated desktop.

### Deliver an input and close cleanly

For the first keyboard test, the native client must receive changes of focus from its GUI session. Update Chromium’s focused view on the browser sequence. Forward a real Enter press and release through the focused renderer using the revision’s keyboard event representation and `RenderWidgetHost::ForwardKeyboardEvent`. Trace the key, character processing and form submission to determine the required event sequence for this port. An injected call to the JavaScript handler would skip the path that produced the original extra increment.

Keep the switch gesture in Sculpt. The host can consume Ctrl+Q before forwarding ordinary keys, as the working filter does today. Stop issuing frames, detach observers at the appropriate lifetime boundary, allow outstanding callbacks to complete or become invalid, close the page and request browser shutdown. Verify the result from the parent. Test a close during pending readback as well as a close after the page has settled. The current direct-exit workaround cannot establish that the new host’s task and object lifetimes are correct.

The first meaningful success is a native client with a visible `Ready` state that increments from 41 to 42 through guest input and exits with a parent record. Then instantiate the same component twice under the existing labels and repeat the full matrix. Preserve the role, load and exit observations so the same evidence can be compared. A different text rasterizer may change the number of pixels in a numeral. The invariants are the arithmetic, the location of visible changes, independent exit and a responsive survivor. Exact agreement with every RGB value produced by Qt is unnecessary for that claim.

## Replaying the measurements

The cheapest independent check uses the committed captures and event records. It requires Python 3 and ImageMagick’s `compare` command. The following commands start in the [GENODE-003 ticket](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/README.md) in the project repository. Neither a running guest nor the Chromium output directory is necessary for this part.

```sh
for kernel in hw sel4
do
    python3 scripts/03-check-lifecycle.py "sources/$kernel-events.txt"
    python3 scripts/04-check-frames.py "$kernel"
done
```

The lifecycle script requires matching successful role loads and checks each event-loop return against subsequent manager exit reports. It rejects illegal reads and writes present in its input. We ran it against the local final recordings and also against the tracked excerpts. A reader replaying the excerpts can verify the retained records. The absence of a fault from a selected excerpt alone would be weak evidence about the complete run.

The frame script uses the filenames `hw-final-01` through `hw-final-08` and the corresponding `sel4-final-` series, with their descriptive suffixes. The earlier `sel4-default-` sequence documents the extra addition. It is deliberately separate. When comparing a new boot, record the starting focus and numbers before using the table. A sequence that starts with Alpha should have the opposite set of changed rectangles from one that starts with Beta.

For a fresh build, start in a prepared Genode source worktree with the matching manifest, cross-toolchain, Qt tools, locally built depot and boot inputs from the source-build investigation. In the following commands `ticket` denotes the absolute ticket directory. Run the build in tmux. The launcher creates its own guest session.

```sh
ticket=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt
./tool/build-sculpt-source build duo
bash "$ticket/scripts/02-check-duo.sh"
bash "$ticket/scripts/01-boot-duo.sh" sel4
socat - UNIX-CONNECT:../duo-sel4.sock
```

Wait for the Components view and send F12 to expose the desktop. Wait for the two Ready labels. Record an initial `screendump` and a frame after each settled action. Use the explicit key holds in the table. Keep the guest serial recording with the images. To run the build audit, execute `python3 "$ticket/scripts/05-audit-qt.py"` from the same source checkout with the retained Qt WebEngine Ninja output and object files still present. It invokes dry runs and inspects existing objects. It does not build either shell.

## Sources and revision boundaries

The source links in this article point to Genode revision `fbd6d925b86900954e22a923b847aeef0bde3afd` and to the project evidence at `829016aa312c3c6bd40bcf24a4061d24505e8030`. These are project repositories with access controls. The source-built Chromium tree is a versioned depot input. Its complete source and build products are outside the documentation repository. The public upstream documents below explain interfaces. Port-specific constants and behavior come from the retained local revision.

| Evidence | What to inspect |
|---|---|
| [Investigation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/reference/01-two-window-investigation-diary.md) and [lab results](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/reference/02-lab-results-and-corrections-to-the-two-window-design.md) | Order of changes, failed trials, monitor observations and workarounds |
| [Guest frames](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/screenshots) | Original and repeated sequences, including the intermediate false success |
| [Base-hw events](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/hw-events.txt), [seL4 events](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/sel4-events.txt) and [additional diagnostics](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/startup-and-exit.txt) | Component identity, resource samples, shutdown and exceptional cases |
| [ELF and Ninja audit](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/qt-audit.txt) and [reproduction script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/829016aa312c3c6bd40bcf24a4061d24505e8030/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/scripts/05-audit-qt.py) | Direct Qt dependencies, shell inputs, generated flags and compiled allocator arguments |
| [Genode OS-level session interfaces](https://genode.org/documentation/genode-foundations/26.05/api/OS-level_session_interfaces.html) and [local GUI connection header](https://github.com/wesen/genode-sculpt/blob/fbd6d925b86900954e22a923b847aeef0bde3afd/repos/os/include/gui_session/connection.h) | GUI storage, views and events |
| [Chromium Content](https://chromium.googlesource.com/chromium/src/+/main/content/README.md), [Ozone](https://chromium.googlesource.com/chromium/src/+/main/docs/ozone_overview.md) and [PartitionAlloc](https://chromium.googlesource.com/chromium/src/+/main/base/allocator/partition_allocator/PartitionAlloc.md) | Upstream architecture and terminology |

To locate the exact local files, start under `depot/cproc/src/qt6_webengine/2026-10-27-a/src/lib/qt6_webengine`. Paths beginning with `src/core/` refer to Qt code there. Chromium paths such as `headless/`, `content/`, `base/` and `v8/` are relative to its `src/3rdparty/chromium/` subdirectory. The script records the corresponding binary archive and GN output paths. This distinction is essential when comparing Chromium’s public headers with Qt’s changes in the extracted tree.

## Open questions

The most useful immediate result would be a native component that passes the same one-page input and parent-exit test. Such a result would establish that the browser can run here without a target Qt runtime. The measurements above also identify separate questions that the port alone will leave open.

- **How much memory does alignment actually cost?** Correlate the pool initialization with libc dataspace expansion and PD deltas. Keep the browser and page constant while changing the allocation behavior.
- **Why did the two-CPU seL4 boots stop?** Capture the failing mapping function, its return value, virtual address and capability accounting around the filesystem cache flush. Repeat the same disk and CPU configuration before changing quotas.
- **Which layer produced the extra submission?** Correlate one monitor command with guest press and release events, Chromium keyboard events and a monotonically counted form submission. The existing pictures identify the arithmetic discrepancy but cannot locate it.
- **What remains after an exit?** Measure service balances before launch and after repeated closes. Symbolize the intermediate teardown fault and resolve the signal-context and quota warnings before extending the lifetime protocol to persistent applications.

### Later

- General websites need a separate investigation of navigation, persistent state and the browser’s process isolation model.
- Animation and video need measurements of frame scheduling and copy costs before choosing a continuous presentation mechanism.
- Replacing window decorations and desktop policy with HTML requires an explicit model for focus authority and trusted system controls.
- Removing libc and POSIX dependencies would require separate work on threads, timers, descriptors, mapping and filesystem interfaces.
- Physical hardware needs its own driver, boot and resource tests. All observations here came from virtual PCs.
