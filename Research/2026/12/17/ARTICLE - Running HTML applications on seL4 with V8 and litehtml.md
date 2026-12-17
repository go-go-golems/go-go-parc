---
title: "Running HTML applications on seL4 with V8 and litehtml"
aliases:
  - GENODE-004 native application study
tags: [article, genode, sel4, v8, litehtml, operating-systems]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-004]
---

# Running HTML applications on seL4 with V8 and litehtml

Beta displays 100. Its input contains 10. I press Backspace twice and Enter. Nothing changes on the empty form. I type 7 and press Enter again. Beta displays 107. I move the pointer to the other window and click Add. Alpha displays 42. After Alpha exits, another Enter in Beta produces 114. This short experiment tests the form's stored value, submission policy, two independent JavaScript execution environments, pointer coordinates and the desktop's treatment of a departing client.

![Alpha is at 42 after the pointer press. Beta retains 107 and the edited amount 7.](_assets/genode-004-first-mouse.png)

The two applications run on Sculpt OS, a desktop assembled from Genode components. We ran the desktop on the seL4 microkernel and on Genode's base-hw kernel in separate QEMU virtual machines. The screenshot above comes from the base-hw input trial. Both applications receive real input, execute an inline JavaScript program, compute layout from HTML and CSS and present their results through Genode's GUI service.

> [!summary]
> V8 executes the original JavaScript. Gumbo and litehtml take over HTML parsing and layout. A C++ component draws text, backgrounds and borders directly into a Genode framebuffer. The guest contains neither Qt nor Chromium's Blink renderer.
>
> Two copies of one executable run in separate protection domains. Each has its own document, V8 isolate, input stream and lifetime. The test uses trusted local documents. The supported form operations are small enough to examine completely.

The experiment started with a question about removing Qt from a Chromium application. There are two distinct engineering goals in that question. One is to run the same HTML application without Qt. The other is to retain Chromium's web platform while replacing its Qt integration. We achieved the first goal. The choices that made it feasible also give a concrete account of the work still required for the second.

## What a web application asks of its environment

An HTML document can name several different kinds of computation. Its markup identifies objects such as a form, input and button. Style rules assign values such as a background color, preferred width and font size. JavaScript can inspect these objects and change them in response to events. Someone has to implement the relationship between a script property, an HTML element and a visible rectangle.

Consider the computation in the two documents. The source for both comes from `repos/gems/experiments/html_window/raw/index.html`. These lines are from the actual program shared by the two runs.

```javascript
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  count.value = String(Number(count.value) + input.valueAsNumber);
  statusLabel.textContent = 'Input received';
};
input.focus();
statusLabel.textContent = 'Ready';
```

The JavaScript engine knows the semantics of the function expression, addition, conversion to a number and conversion to a string. It can create the function object and retain references to its surrounding variables. The engine alone cannot determine what `document` denotes, which field should receive the next key or how the string `"107"` should be displayed. Those operations belong to the embedding application, the program that creates the engine and presents it with external objects.

In a browser, the Document Object Model (DOM) gives scripts access to nodes, attributes, events and relationships in the document. Blink implements the browser-side document and rendering behavior in Chromium. Chromium supplies additional facilities for input, scheduling, loading, compositing and presentation. Qt WebEngine packages those facilities for Qt applications. The [Qt WebEngine architecture description](https://doc.qt.io/qt-6.8/qtwebengine-overview.html) and [Chromium's Blink overview](https://www.chromium.org/blink/) describe different levels of that system.

The original Genode component created a `QApplication` and a `QWebEngineView`, read `/index.html` and called `setHtml`. The component depended on fourteen Qt libraries directly. Its WebEngineCore library requested ten Qt libraries of its own. These are counts of names in two separate dynamic dependency lists. Some names occur in both lists. Adding the counts would overstate the number of distinct libraries.

Here is the change in responsibilities. The middle column describes the working GENODE-003 experiment. The third column describes GENODE-004.

| Responsibility | WebEngine client | Native client |
|---|---|---|
| Document source | Local role-specific HTML ROM | Same template, with a final block of viewport-specific CSS |
| Script evaluation | V8 embedded by Chromium | V8 embedded directly in each client |
| HTML tree and selectors | Blink DOM | Gumbo parser, litehtml elements and a small set of script-visible objects |
| Style and box layout | Blink | litehtml 0.10 |
| Form interactions | Browser controls and event handling | Digit input, Backspace, Enter and pointer hit testing for this form |
| Painting | Chromium rendering path integrated with Qt | litehtml drawing callbacks, Vera font and a software pixel writer |
| Native window | Qt platform integration | Genode top-level GUI view |
| Position and activation | Sculpt window manager and layouter | The same policy and labels |
| Shutdown | Qt event filter and event loop, followed by parent notification | Entry-point handler, V8 disposal and parent notification |
| External navigation | Available to WebEngine with appropriate services | Absent from this runtime |

Removing the QWidget interface alone would have left Qt inside WebEngineCore. The native client removes the library that implements WebEngine, along with the rest of the Chromium rendering path. Its continuing use of V8 establishes a specific kind of continuity. The same engine family evaluates the same program. The set of objects and behaviors that surround the engine has changed substantially.

## The application contract

A useful way to assess a restricted runtime is to enumerate what the document observes. The input to this implementation is one of two locally packaged UTF-8 documents. Each has a single numeric input, an output, a button, a status label, a dimension label and one synchronous program. Each runs in a 464 by 480 viewport. The amounts exercised are nonnegative integers written with decimal digits. The tests use sums that are exactly representable by JavaScript numbers and fit the display.

The field initially has focus. Digits append to the value and Backspace removes the last digit. Enter requests submission while that field has focus. Pressing the left pointer button inside the laid-out Add rectangle also requests submission. Empty input cannot submit. A successful submission leaves the field in place and changes the output and event label. Switching the active desktop window changes which component receives the next key.

There are several ways to obtain a superficially equivalent screen. A drawing routine could print 41 and replace it with 42 on Enter. A native handler could add one or ten according to a role identifier. Even two genuine JavaScript contexts could share one mistakenly global native field. Each failure would be consistent with at least one attractive screenshot. We chose tests that make different predictions under those implementations.

| Observation | What it tests | What remains untested |
|---|---|---|
| Both scripts match the old template byte for byte | Application source continuity | Actual guest execution |
| The focused client reports 107 after changing 10 to 7 | The amount participates in computation | Whether the new value reached the screen |
| The blank-field frame is unchanged after Enter | Submission policy in this state | Other browser validation rules |
| The peer's entire rectangle remains equal after a click | No visible update in the peer | Hidden shared state |
| The survivor advances by its edited amount | Persistence of independent state | A complete process fault-isolation guarantee |
| The runtime parent names a child and reports exit value zero | The parent observed that component terminate | Reclamation of every shared service allocation |

The host has no general browser document implementation. A selector other than the five required by the script, a dynamically inserted form, a network request or navigation to a second document would require more work. The field has no general text-selection model, international input method, or browser accessibility tree. These limits belong in the description of the experiment because they determine which software was needed to produce the observed behavior.

The trusted input restriction also matters for interpretation. V8 executes instructions with access to the objects provided by its embedder. The application uses native parsing and drawing code and a modified allocation policy. We use fixed documents and a known font. These measurements cannot establish the suitability of the application for content supplied by arbitrary websites.

## One executable, two components

A Genode component is an independently started program with resources and service connections provided through its parent. A protection domain gives the program its own address space and capabilities. A capability names an object that the holder may use through a specific interface. Two instances of the same executable can receive different data and service routes. Their equal program text does not imply equal mutable state.

Genode's ROM service presents data to a client through a dataspace, an object representing a region of memory. A client's request names the data it wants. The parent can route equal names from different clients to different providers. In this experiment each application opens `/index.html` through its virtual file system. The route for Alpha selects the Alpha document. Beta opens the same pathname and obtains the Beta document. The same mechanism supplies a role string, initial script bindings, the font and ICU data. See [Genode Foundations on common sessions](https://genode.org/documentation/genode-foundations/25.05/components/Common_session_interfaces.html) for the underlying ROM and GUI interfaces.

```mermaid
flowchart TD
    Parent[Sculpt runtime init]
    Code[Shared native_html executable]
    DocA[Alpha ROMs with 41 and 1]
    DocB[Beta ROMs with 100 and 10]
    A[html_alpha component]
    B[html_beta component]
    WM[Window manager]
    Rules[Window layouter]
    Desktop[1024 by 768 desktop]
    Parent --> A
    Parent --> B
    Code --> A
    Code --> B
    DocA --> A
    DocB --> B
    A -->|GUI session| WM
    B -->|GUI session| WM
    Rules -->|positions| WM
    WM --> Desktop
    style A fill:#c2f1e4,color:#13382e
    style B fill:#ffe2a8,color:#503418
```

The arrows show which participants supply data or decisions. Each GUI session also carries input back to its client. The two input streams and the two framebuffers belong to different client connections. The diagram omits ordinary services such as the clock so that the document and window relationships remain visible.

The package builder uses one shared shell function, `install_pair` in `repos/gems/experiments/html_window/counters.inc`. It calls the selected host's `install_counter` once per role. The shared template substitutions cover title, starting state and accent color. The native installer adds a CSS block and packages the resulting documents. There is no role-specific arithmetic in the C++ component.

| Property | Alpha | Beta |
|---|---|---|
| Runtime child | `html_alpha` | `html_beta` |
| Local deployment | `lab/pkg/native_alpha/local` | `lab/pkg/native_beta/local` |
| Document data | `lab/raw/native_alpha/local` | `lab/raw/native_beta/local` |
| Initial count | 41 | 100 |
| Initial amount | 1 | 10 |
| Accent | `#82ead4` | `#ffc765` |
| Upper-left client pixel | (24, 140) | (536, 140) |

The labels in this table are inputs to the window manager. The component describes its own view as a 464 by 480 rectangle beginning at its local origin. The layouter decides where that view belongs on the desktop. The earlier Qt experiment initially produced overlapping windows despite explicit application-side placement. Moving this decision into the layouter fixed placement for both hosts.

The geometry gives a precise test. A client contains 464 × 480 = 222,720 pixels. Alpha occupies x coordinates 24 through 487. Beta occupies 536 through 999. Both occupy y coordinates 140 through 619. The gap between the rectangles is 48 pixels, which accommodates the initial pointer. The title bars lie outside the client rectangles. Focus can change the appearance of a title bar without changing a single page pixel.

![Two independent native views in the first seL4 trial. The title bar identifies the initial focus.](_assets/genode-004-sel4-initial.png)


## Constructing the two representations of a page

The most consequential difference from a browser is that the native application keeps two small representations of the same page. One is the tree that litehtml will lay out. The other is the set of JavaScript objects the program can observe. The host explicitly transfers the initial values in one direction and the results of script execution in the other.

### Parsing the document and collecting its program

The C++ object `Native::Main` owns the GUI session, mapped pixel memory, font data, document, input handler and engine. It is constructed as a persistent object from `Libc::Component::construct`. Returning from this entry function leaves the object alive so it can process subsequent signals. Imported code that needs libc runs under `Libc::with_libc`.

The call `document::createFromString(html, &screen)` gives litehtml the page bytes and an implementation of `document_container`, the interface through which the library requests platform operations. The parser bundled with this version of litehtml is Gumbo. It recognizes script elements. An HTML parser can preserve the contents of a script without executing the program.

During element creation litehtml calls `Screen::create_element`. Our override returns a specialized element for the script tag. Its `appendChild` method requests text from each supplied child and appends that text to a string owned by the container. The ordinary element factory handles all other tags. When the parser returns, the host has a document tree and the program extracted from that same document.

This small extension uses the library's existing element hook. Extracting script text by searching for delimiters in C++ would have given the runtime a second interpretation of the HTML. The host-side unit test uses a simple delimiter split for the single fixed template when comparing program bytes. That test does not participate in guest parsing.

The native host uses `select_one` to retain references to the display nodes. It reads the initial output from the text of `#count` and the input's initial amount from its `value` attribute. One can now distinguish a page's markup from its live state. Beta's markup continues to specify an initial value of 10 after the first Backspace. Its live field contains the string `"1"`. Reading the original attribute on every submission would restore the previous amount and fail the edit test.

### Creating an execution environment

An isolate owns a V8 virtual machine and its managed heap. In the language of the [V8 embedding guide](https://v8.dev/docs/embed), “An isolate is a VM instance with its own heap.” A context supplies an execution environment with a global object and language builtins. A handle is a reference through which native code can reach a managed value when the garbage collector is free to move objects.

The component constructs one isolate and retains its context in a `v8::Global<v8::Context>`. Each entry into JavaScript creates an isolate scope, a handle scope for temporary references and a context scope. The persistent context outlives those temporary references. Retaining it preserves the functions and variables initialized by the original page program between input signals.

`Engine::load` supplies four globals, `initialOutput`, `initialAmount`, `innerWidth` and `innerHeight`. It then executes the code in `/host.js` and the page program, in that order. The following pseudocode describes the lifetime of the important values.

```text
start one component
    read the role, font and document from its ROMs
    parse the document and collect the inline program
    create the V8 isolate and one persistent context
    enter that context
        set the initial strings and the viewport dimensions
        evaluate the host bindings
        evaluate the original page script
    leave the context
    present the initial strings

on each relevant input
    enter the existing context
        invoke the stored action with the input
        obtain the current display strings
    leave the context
    present the current strings
```

Moving script initialization into the second block would reset the count at each event. It would also assign a new submission handler each time. The trace in which a surviving client reaches a second, distinct value is a direct test of this lifetime.

### The host operations used by the script

The host script supplies a global `window` and an object named `document`. The selector implementation is a lookup in a small table. The result for a given selector has stable identity. An assignment through one reference to the form can therefore be observed through another reference later.

| Selector | Initial source or content | Operations performed by the page |
|---|---|---|
| `input` | Parsed amount attribute | Focus the field and read `valueAsNumber` |
| `form` | Empty host object | Assign the `onsubmit` function |
| `#count` | Parsed initial output | Read and assign `value` |
| `#size` | Script computes the dimensions | Assign `textContent` |
| `#events` | Script writes Ready at startup | Assign `textContent` after submission |

There is a subtle distinction between the field's string value and its numeric interpretation. In JavaScript, `Number("")` evaluates to zero. The packaged input is required. Treating the empty string as a valid zero would call the submission handler and change the event label even though the count stayed unchanged. The host's `valueAsNumber` getter returns `NaN` for an empty string. `Number.isInteger` then prevents the host from invoking the form callback. An entered digit 0 is a distinct case. It can submit successfully and leave the count unchanged while changing the event label.

The handler itself calls `preventDefault`. Our host supplies an event object that records the call. If the callback returns without cancelling the default action, the host reports unexpected navigation. This is an explicit limitation of the application contract. A browser could load the target of the form. This host has no navigation implementation.

The page installs a resize listener and invokes its measurement function during initialization. The host records the registration and supplies the fixed dimensions visible in the header. The experiment exercises the initial measurement only. It makes no claim about dispatching subsequent dynamic resize events.

## Following an Enter through the guest

There are two separate focus decisions. The desktop routes keyboard events to the active view. Inside that client the page's call to `input.focus()` identifies the field to edit. The focus state of one field persists while the desktop temporarily routes keys to the other client.

```mermaid
sequenceDiagram
    participant K as Desktop input
    participant H as Native client
    participant J as V8 context
    participant D as litehtml document
    participant F as Framebuffer
    K->>H: Enter press for Beta
    H->>J: activate enter
    J->>J: Read amount and invoke onsubmit
    J->>J: Set output and event label
    H->>J: displayed
    J-->>H: Size, count, field, status
    H->>D: Replace changed text children
    H->>D: Render and draw
    D->>H: Font, background and border calls
    H->>F: Refresh client rectangle
```

The GUI input signal invokes `Main::on_input` on the component's entrypoint. An entrypoint dispatches work to the component in response to requests and signals. The handler drains the input queue. A key press reaches `Main::press`, which converts supported keys to actions. Enter and keypad Enter choose the same action. Digit keys and Backspace edit the field. The host tracks the Control modifier using both press and release events and clears it on focus loss.

For the edited Beta example, the V8 context contains the following state immediately before Enter.

```text
count.value        "100"
field.value        "7"
field.valueAsNumber  7
events.textContent "Ready"
```

`Engine::update` invokes the JavaScript function `activate`. It reaches the page's stored callback. Converting the count gives the number 100. Reading the input gives the number 7. The page adds them, obtains 107 and stores the string representation. The status becomes `"Input received"`. The host then calls `displayed()` to obtain the four strings it should present.

```text
["464 × 480", "107", "7", "Input received"]
```

The native side checks that it received an array of strings. It copies the string contents into C++ storage before leaving the V8 scopes. Transient V8 handles do not escape into subsequent callbacks. A V8 exception encountered during compilation or invocation is reported by the host's `TryCatch` path.

The four output strings have well-defined destinations. When a string changes, `Main::paint` escapes ampersands and angle brackets and calls `append_children_from_string` with replacement enabled. The library method accepts HTML. Escaping is needed to preserve the text operation expected by this page. For example, a display value containing a less-than sign must remain text when the library parses the replacement. The values in this experiment come from the trusted program.

### What a pixel change means

The document is laid out for 464 pixels of horizontal space. Its drawing callbacks write to the memory attached to the GUI framebuffer. The host requests a refresh of the entire client area after drawing. Retaining the previous strings avoids re-parsing the unchanged fields. It does not make the rendering algorithm incremental.

The first Alpha addition in the recorded seL4 trace changed 1,448 of its 222,720 client pixels. This is about 0.65 percent. That number measures the final visual difference between two frames. It tells us nothing directly about the number of instructions the renderer executed, how many pixels it wrote or how much the compositor had to copy. A full redraw of an opaque background can produce exactly the same pixels almost everywhere.

The distinction suggests a useful experiment for future work. Count calls and pixel writes in `Screen::put` separately from differences between final frames. A change to dirty-rectangle rendering should reduce work on the first measure while preserving the second. The present test supplies the output criterion for such a change.

## How the native renderer makes text visible

The framebuffer is a rectangular array of 32-bit pixel entries. A 464 by 480 client therefore has 890,880 bytes of logical pixel data. This calculation describes the visible buffer before accounting for allocator rounding, mapping costs or copies. It is much smaller than the component's total memory charge.

The container loads Bitstream Vera from `/Vera.ttf` and uses the TrueType reader shipped with Genode's `vfs_ttf` source. `create_font` chooses a scale from the requested size. It derives ascent and descent from the font metrics. It measures the advance of the digit zero for the character width and the upper bound of the lowercase x for the x-height. litehtml uses these quantities when computing line boxes and positions.

For a given font, the width calculation and the draw operation must agree on glyph advances. Otherwise the layout engine can put the next item at a coordinate that the previous item's image crosses. `Screen::text` implements both operations. With no destination it traverses UTF-8 code points and accumulates advances. With a destination it also requests the glyph bitmap, computes the top-left position relative to the baseline and blends the glyph coverage into the framebuffer. The page contains a multiplication sign and middle dots, so treating every UTF-8 byte as a character would already fail on this example.

For a source channel S, a destination channel D and effective opacity A in the range 0 through 255, the software renderer uses integer arithmetic equivalent to the following expression.

```text
A       = floor(color_alpha * glyph_coverage / 255)
channel = floor((S * A + D * (255 - A)) / 255)
```

When A is zero the result equals D. When A is 255 the result equals S. Intermediate values retain the partially covered background at the edge of the glyph. The painter checks the framebuffer bounds and active clip rectangles before accessing the destination. The font implementation uses a second adjacent write for the requested bold appearance. That approximation cannot reproduce the metrics of a separately designed bold typeface.

The original CSS asks the browser to select fonts, size elements in viewport units and evaluate expressions such as `clamp`. `raw/native.css` adds explicit dimensions for this fixed viewport. It gives the input 310 pixels, the gap 10 and the button 80. Those widths total 400. With 32 pixels of padding at each horizontal edge, the sum is exactly 464. The fit is intentional and can be checked without running a style inspector.

The button provides a further check. Its painted rectangle on the left desktop runs approximately from x = 376 through 455 and y = 383 through 430. The observed pointer tip was near (419, 402). Subtracting the upper-left corner (24, 140) places the point near (395, 262) in the client. The implemented hit test asks litehtml for the button's current placement and tests the client-local coordinates. Moving the view on the desktop would change its global location without changing this calculation inside the client.

A browser would also supply button press and release behavior, keyboard traversal, text selection, native focus indication, link navigation, image loading and other services. Some drawing callbacks in `page.h` are empty because neither document contains the corresponding content. In particular the page uses solid fills and a top divider. The host does not implement arbitrary gradients, border styles, external stylesheets or image retrieval. That distinction is part of the explanation of the resource measurements.


## A reproducible experiment with two focus orders

The first version that reached a usable desktop is recorded at Genode revision [998a75b](https://github.com/wesen/genode-sculpt/commit/998a75b6e3de6d38d456fa4c24c0517a32e01060). It reused selected V8 objects compiled during an earlier build from the Genode WebEngine source package. The linker omitted the Qt and WebEngine libraries. One V8 platform object had to be recompiled for Genode memory-mapping semantics. A subsequent implementation builds the engine independently. Distinguishing these records is necessary when comparing sizes, memory use or the origin of a screenshot.

The hypervisor, device model and display dimensions were held constant. The guests ran under QEMU with KVM, the q35 machine, the host CPU model, 8,192 MiB of guest memory and a 1024 by 768 VGA device. The base-hw comparison used two virtual processors. The seL4 comparison used one because of a mapping failure in earlier two-processor tests. This is a comparison of two working configurations. It cannot isolate the effect of the kernel alone.

The scripts use QEMU's monitor to inject input. A key hold selects how long the virtual key remains down. The interval between operations allows the guest to process input and paint a settled frame. These are separate durations. A previous trial with default key holds generated an extra addition. A hold of 20 milliseconds and a 1.2 second interval before capture produced one addition for each intended Enter in the new recorded tests. That interval is a lab setting. It is not a latency measurement.

The first client to acquire keyboard focus varies between boots. A test that assumes the left client is always first can reject a correct desktop. In the first native run the two kernels happened to start with opposite focus orders.

| Frame | Operation | seL4 Alpha | seL4 Beta | base-hw Alpha | base-hw Beta |
|---:|---|---:|---:|---:|---:|
| 1 | Initial desktop | 41 | 100 | 41 | 100 |
| 2 | Enter | 42 | 100 | 41 | 110 |
| 3 | Meta+Tab | 42 | 100 | 41 | 110 |
| 4 | Enter | 42 | 110 | 42 | 110 |
| 5 | Meta+Tab | 42 | 110 | 42 | 110 |
| 6 | Ctrl+Q | Closed | 110 | 42 | Closed |
| 7 | Enter | Closed | 120 | 43 | Closed |
| 8 | Ctrl+Q | Closed | Closed | Closed | Closed |

![The fourth seL4 frame. Both clients have processed one form submission.](_assets/genode-004-sel4-submitted.png)

The transition from frame 4 to frame 5 is useful for an automated test. Neither page changes. The desktop decorations indicate a change in focus. When the next command closes a window, it must close the client that initially received input. One counter is still available. The following Enter must advance its existing state.

![The seventh seL4 frame. Alpha has exited and Beta has reached 120.](_assets/genode-004-sel4-survivor.png)

### Measuring the image separately from the log

The frame checker crops the two known rectangles from pairs of adjacent screenshots. It counts pixels whose values differ. The checker for this experiment imports the comparison code from GENODE-003. Reusing the same coordinates and comparison method reduces the opportunity to change a test in response to a new renderer.

| Transition in the first seL4 run | Alpha pixels changed | Beta pixels changed |
|---|---:|---:|
| First Enter | 1,448 | 0 |
| First focus switch | 0 | 0 |
| Second Enter | 0 | 1,982 |
| Second focus switch | 0 | 0 |
| Close Alpha | 222,720 | 0 |
| Enter in the survivor | 0 | 853 |
| Close Beta | 0 | 222,720 |

In this theme, closing a client exposes a background that differs at every pixel in the old rectangle. The full count of 222,720 is an observation specific to these captures. A different theme could leave some pixels equal. The checker therefore compares which rectangles changed at each step and cross-checks the first changed rectangle with the role reported on the serial stream. It does not require all future versions to reproduce the same glyph rasterization.

The serial checker verifies both initial counts and amounts, the identity of each loaded role, the relationship between role and runtime child, each addition, the order of the close requests and the parent's exit records. It rejects illegal-access and pager-exception signatures. It runs on the complete local serial log before extracting the numbered records saved in Git. The reduced records support a second replay. A reduced record cannot establish the absence of unrelated diagnostics in the full boot log.

### What constitutes an exit

A page can disappear because the compositor has hidden its view. A client can print a final message and still fault during destruction. A parent can also terminate a process that has never reported its own completion. We therefore require separate observations of the close action, the parent receiving an exit and the ability of the other child to continue.

In the native client, `Ctrl+Q` sets a closing flag. The callback finishes the input batch, resets the persistent context, disposes the isolate and V8 platform, and logs its role. It then requests exit through the Genode parent. The parent belongs to the runtime deployment and reports which child exited. The significant sequence from the first seL4 run is reproduced here with only the repeated prefix shortened.

```text
[html_alpha] native alpha count=42 amount=1 status=Input received
[html_beta]  native beta count=110 amount=10 status=Input received
[html_alpha] native closing alpha
[runtime]    child "html_alpha" exited with exit value 0
[html_beta]  native beta count=120 amount=10 status=Input received
[html_beta]  native closing beta
[runtime]    child "html_beta" exited with exit value 0
```

The fourth line comes from a different component than the third line. The fifth line establishes that the survivor was still capable of evaluating the callback after the parent's observation. The opposite focus order in the base-hw run verifies the same relationship with the roles exchanged.

## Changing the amount and clicking the other window

A constant addition could pass the default trace. The third guest trial therefore changed a value that was previously fixed. The two Backspaces changed Beta's string from `"10"` to `"1"` and then to the empty string. The guest reported `count=100 amount= status=Ready` both after the second Backspace and after Enter. The two PNG files were byte-identical.

![Beta's required field is empty. Enter has left both the number and the Ready label unchanged.](_assets/genode-004-beta-empty.png)

When the user entered 7, the label was still Ready. After submission the result was 107 and the status changed. Activating Alpha's button with the pointer then gave 42. Comparing the right client rectangle immediately before and after the pointer press yielded zero differing pixels. In the old and new display frames Beta still contained 7. After Alpha's parent-confirmed exit the next Enter produced 114.

This sequence is particularly informative because it combines two ways of submitting with a change in lifetime. The amount of 7 remains available in the JavaScript field object while the desktop changes focus, the other component handles a pointer press and its process exits. Restoring from the original Beta markup would have produced a different amount.

## Repeating the test after replacing the V8 build

The first successful client used a selected set of objects built for WebEngine. That choice left an important variable in the experiment. A program can have no Qt libraries in its dynamic section while requiring an earlier WebEngine build to supply object files. To remove that requirement, we selected V8's own static library target using an independent GN configuration, built the Linux tools and target library from source, then linked the client again. The new engine still reports version 12.2.281.28. Its build enables V8 lite mode and makes interpreter execution a compile-time decision.

To compare two builds we need to send the same input to the same client. In the second pair of runs both guests initially focused Beta. I used Meta+Tab to select Alpha on seL4 before taking the first numbered frame. I left Beta focused on base-hw. The table above then describes both sets of traces. Letting the initial focus vary in this experiment would have made frame 2 from one run incomparable with frame 2 from the other.

The [paired frame manifest](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/frame-pairs.sha256) contains the SHA-256 of each numbered PNG from the independent build. All sixteen original files have the same digests. A separate `cmp` of each pair also returned equality. This is stronger than observing equal pixel counts. Two images can have the same number of changed pixels while changing completely different parts of a glyph. In these tests the two application builds produced identical complete captures, including the window decoration and desktop around each client.

```sh
cd sources
sha256sum -c frame-pairs.sha256
(cd reused-v8 && sha256sum -c ../frame-pairs.sha256)
```

The edited trial demonstrates why this method also needs a precise domain of comparison. The pointer moves relative to its current position. On the second run it reached Alpha's Add button at a different horizontal coordinate. Activation gave the same numeric result. The two PNGs taken immediately after pressing the button were different. So were the two captures after the next Enter in Beta.

We decoded each pair into 1024 by 768 RGB arrays and compared triplets at equal coordinates. The comparison found exactly 178 different pixels in each pair. In both cases all of them were inside columns 394 through 432 and rows 403 through 422. The pointer had moved within Alpha's button, which occupied columns 376 through 455 and rows 383 through 430 before the close. The difference remained at those coordinates after the window underneath the pointer disappeared. The unchanged right client and the location of the different pixels are consistent with the observed pointer displacement.

![The independently built client after the pointer test. The pointer is at a different location over Add. The numbers, amounts and status labels agree with the earlier result.](_assets/genode-004-standalone-mouse.png)

For an interaction test the relevant invariant depends on the operation. An empty submission should preserve both documents. A successful press on Alpha should change the left document while preserving the right. Moving a pointer on the desktop can change the pixels under that pointer. Comparing every byte of every image without specifying which case we are testing would reject a correct pointer operation. Ignoring the whole screen because of that variation would discard useful evidence.

The [edited-input checker](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/11-check-edits.py) first validates the ordered state and parent records. It then decodes the two client rectangles from each of the five retained observations. For the blank form and its submission, both arrays must be equal. For the edit and submission, only the right client must differ. On the subsequent click only the left client must differ. At the survivor capture Alpha has been removed and Beta has processed another input. Both arrays must therefore differ from the click capture.

This check does not identify a numeric glyph from its pixel shape. The serial record supplies the value and the screen comparison establishes where the rendered result changed. The inspection of particular frames, such as the two 107 displays, links the printed values to the characters visible on the screen. A future change to the font or layout should be reviewed with that distinction in mind.

### Reading the startup warnings

Both standalone clients reported that `minherit` was unimplemented. They continued through document initialization and the complete input trace. The earlier messages about a conflicting WebAssembly flag and an unconfigured libc random source were absent. In this build the virtual file system still supplies the random device. The libc configuration now names `/dev/urandom` explicitly. The disappearance of a diagnostic tells us that the initialization path changed. It does not measure the quality of the underlying generator.

The [short seL4 log](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/sel4-events.txt) also records sixteen instances of the message `mapping cache full`. The names in these messages identify service protection domains. Six name `depot_rom` and give the reason `out of RAM`. The message appears in the Genode seL4 implementation of [`Vm_space`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/base-sel4/src/core/include/vm_space.h). In the branch that handles a failed page-frame registry insertion, the code selects a reason, flushes cached page entries when supported and retries insertion. That path explains how a later operation can succeed after the warning.

There are three independent observations here. The mapping registry experienced pressure. The application entered its Ready state and processed events. Both supervisors recorded successful exits. A counter demo can succeed even while a shared service reports pressure. Reading only the final exit value would lose the first observation. Interpreting the warning as proof that the entire virtual machine ran out of physical memory would go beyond what the relevant code reports.

## Memory accounting for the native windows

The resource figures come from the Sculpt manager. Its instrumentation reads the protection-domain report for each named child, including the used RAM quantity and the count of capabilities. The manager also reports the depot ROM service. A service that supplies shared program and data objects can have a large charge of its own. That amount cannot be assigned independently to every client.

The declared limit for each application is 2 GiB and 10,000 capabilities. We retained the earlier ceilings so a quota change would not decide which software could start. A limit tells the parent how much a child may request. The reported used value describes the charge at one sampling point. An executable's file length, the guest's total memory and the QEMU process's host memory are different measurements again.

The table uses the last manager samples before the first close. One MiB is 1,048,576 bytes. All three seL4 rows use the same one-processor configuration.

| Configuration | Alpha MiB | Beta MiB | Alpha caps | Beta caps | Depot ROM MiB |
|---|---:|---:|---:|---:|---:|
| Original Qt WebEngine on seL4 | 1,198.46 | 1,198.60 | 761 | 798 | 495.85 |
| Native with reused V8 objects on seL4 | 35.58 | 35.58 | 416 | 416 | 51.26 |
| Native with reused V8 objects on base-hw | 34.15 | 34.15 | 61 | 61 | 50.92 |
| Standalone V8 native on seL4 | 36.14 | 36.14 | 418 | 418 | 38.67 |
| Standalone V8 native on base-hw | 34.68 | 34.68 | 59 | 59 | 38.38 |

For the first native seL4 measurement the exact charge was 37,310,464 bytes per child. The logical pixel array accounted for 890,880 bytes of addressable pixel data. Subtracting that array size from the reported charge would not give the V8 heap size. The accounting also involves stacks, allocators, mappings, caches, C++ objects and other resources.

The result is a large difference between implementations. A controlled measurement of Qt alone would require holding Blink, Chromium's allocator configuration, rendering and other services constant while changing only the integration toolkit. Here we changed the browser implementation, native windowing layer, allocation behavior and execution settings together. It would be incorrect to attribute the observed difference to Qt alone.

### A longer trace and its limits

The first Beta test ended after two submissions. To test repeated use, we started again from 100 and continued until the output needed a fourth decimal digit. With a fixed increment of 10 this requires exactly 90 successful submissions. We recorded every state transition and checked the sequence against the expected ordered values 110, 120, …, 1,000. We then closed Beta, submitted Alpha once and closed Alpha.

![The ninetieth Beta submission in the first native seL4 implementation. The fourth digit fits and Alpha still displays 41.](_assets/genode-004-first-thousand.png)

In the first version there were fifteen charge samples per client spanning the interval from immediately before the first input to the last sample before closing Beta. The monitor last observed Alpha at the same 37,310,464 bytes and 416 capabilities it had at the beginning. Beta's sampled charge went from 37,310,464 to 37,597,184 bytes. The difference was 286,720 bytes, or 280 KiB. Its capability count went from 416 to 421.

These measurements include only moments when the manager produced a report. They can miss intervening peaks. The increase can be related to heap growth, allocation granularity, retained pages or caches. A single transition to a larger quantity cannot establish a leak. An investigation of reclamation would need to distinguish used JavaScript heap, reserved heap space and retained native allocations over several comparable intervals.

We repeated the same workload on the independent V8 build. This time there were 22 manager samples per client. Alpha remained at 37,896,192 bytes and 418 capabilities. Beta started at the same values and ended at 37,904,384 bytes and 420 capabilities. Its change was 8,192 bytes, or 8 KiB. The images at the 89th and 90th submissions and the subsequent Alpha submission were byte-identical across the two builds. The [sample summary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/series-summary.txt) and [ordered records](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/series-events.txt) make it possible to check the sampling window.

The difference between 280 KiB and 8 KiB is a result for these two particular runs. It would be premature to interpret it as a reduction in the average cost of a submission. The engine configurations differ, the starting allocations differ and the manager emitted a different number of samples. Dividing each observed change by 90 would treat already available heap capacity and allocation in blocks as if they were continuous per-event costs.

## Reading the results as evidence about Chromium

The first engineering question was whether this application could survive the removal of Qt. Both role-specific documents run in native Genode components. The original program performs the calculation. The visible Add button changes its own document. The other client remains usable after the first exits. The checks cover both the contents of the guest filesystem and the executable's dependencies.

The second question is whether an arbitrary existing Chromium application would work. A counter that uses five selectors and one synchronous event callback makes few demands on its host. An application that expects a full DOM, asynchronous timers, CSS animations, accessibility, canvas, network requests or the browser's event ordering would exercise services absent from this program.

There is one particularly important distinction for a future port. Chromium describes Blink as a renderer built on an abstract platform supplied by the Content module. Replacing a top-level widget cannot supply that platform. A Blink-preserving port needs actual implementations of task scheduling, input delivery and presentation, plus a decision about how to create and manage the processes that provide browser services. A successful static library build would be one intermediate check.

A separate GN experiment, documented in the [standalone V8 article](ARTICLE%20-%20Building%20standalone%20V8%20for%20Genode%20without%20compiling%20Qt.md), tests how far the retained Chromium source distribution can get toward that intermediate check. It is separate from the native application build. No code from the Blink probe supplies the pixels shown here.

## Reproducing the observations

The project repository began on 2026-12-15 and is checked out at `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4`. The prepared source and build worktree is `/home/manuel/code/others/sculpt-lab/source`. The versioned research repository records the exact Genode submodule revision, package inventories, launcher, event traces and screenshots. Large build products remain outside Git.

The [ticket laboratory instructions](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/README.md) describe how to build and start a fresh guest. For a smaller reproducible exercise, replay the committed data without starting a virtual machine. From the ticket directory, with Python 3 and ImageMagick available, run these commands.

```sh
first=sources/reused-v8
python3 scripts/04-check-native.py sel4 "$first/sel4-events.txt" \
    --frames "$first/screenshots"
python3 scripts/04-check-native.py hw "$first/hw-events.txt" \
    --frames "$first/screenshots"
python3 scripts/08-check-series.py "$first/series-events.txt"
python3 scripts/11-check-edits.py "$first/edited-events.txt"

python3 scripts/04-check-native.py sel4 sources/sel4-events.txt
python3 scripts/04-check-native.py hw sources/hw-events.txt
python3 scripts/08-check-series.py sources/series-events.txt
python3 scripts/11-check-edits.py sources/edited-events.txt
```

Read the assertions together with their output. The checks import the original GENODE-003 image comparison, so use a checkout containing both tickets. Change a copy of one event from 120 to 121 and run the checker again. The frames will still look convincing. The event order will be inconsistent with the initial amount and the checker will reject the trace. This exercise illustrates why the calculation and the visible result are checked independently.

## Sources and implementation references

The implementation links identify the code used for the native profile. The first working build remains available at the earlier revision cited in the trace section. The [complete source and evidence directory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources) contains numbered serial records, the disk inventories and the framebuffer captures.

| Source | What to inspect |
|---|---|
| [Original page](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/html_window/raw/index.html) and [role generation](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/html_window/counters.inc) | The program, starting values and placement policy |
| [Native component](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/src/app/native_html/main.cc) | Entry point, isolate management, rendering and shutdown |
| [Document host](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/raw/host.js) | Selector identities, live field, submit event and returned strings |
| [Paint implementation](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/src/app/native_html/page.h) and [viewport CSS](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/raw/native.css) | Glyph measurement, blending, clipping and control sizes |
| [Deployment](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/sculpt/deploy/native_duo) and [Sculpt manager](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/src/app/sculpt_manager/main.cc) | Which service reaches each component and where the RAM figures originate |
| [Original Qt experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt) | Reference guest traces and WebEngine dependency audit |
| [V8 embedding](https://v8.dev/docs/embed) | Isolates, contexts and handle lifetime |
| [litehtml v0.10](https://github.com/litehtml/litehtml/tree/9bc84b8b8d15a4e50f18b327aa30955048b441c2) | The exact source revision and document container interface |
| [Genode common session interfaces](https://genode.org/documentation/genode-foundations/25.05/components/Common_session_interfaces.html) | The ROM and GUI service model |
| [Qt WebEngine](https://doc.qt.io/qt-6.8/qtwebengine-overview.html) and [Blink](https://www.chromium.org/blink/) | Responsibilities supplied by the earlier implementation |

## Open questions

The most informative next test for the present renderer is a fixed sequence of edits that repeatedly increases and decreases the width of the displayed value. Instrumenting the number of rasterized glyphs and bytes written would distinguish script execution costs from painting costs. A second test could introduce a genuine resize and determine what needs to change in the desktop policy, document layout and JavaScript notification path.

The decision to retain Blink concerns a different requirement. If the next application depends on browser event ordering and a full DOM, the relevant first result is a document laid out by Blink and delivered to a Genode view. The native counter experiment supplies a reference document, an input trace and an independent acceptance test for that work.
