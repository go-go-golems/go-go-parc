---
title: "Running independent JavaScript services on seL4 with Genode and V8"
aliases:
  - GENODE-007 service architecture and recovery
tags: [article, genode, sel4, v8, javascript, sculpt]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-005, GENODE-007]
---

# Running independent JavaScript services on seL4 with Genode and V8

The first time I booted five JavaScript components on seL4, every script failed to parse. The second time, the five programs exchanged a saved page, executed three expressions in a persistent JavaScript context, edited a note and wrote a file. I stopped the virtual machine, started another one and read the note back. I captured the Components view of Sculpt on all three occasions. All three PNG files had exactly the same SHA-256 digest.

![The collapsed Components view on the boot where the five scripts failed. The successful and cold boots produced the same pixels.](_assets/genode-007-first-exited.png)

The labels in this picture accurately describe the deployment. They cannot tell us whether the program named `js store` accepted a request. To establish that, we need an observation on either side of the write. To establish that a program can be replaced, we also need an identity that changes when its replacement starts. To establish that the note survives a reboot, we need to read the disk with the guest stopped and then observe a new program load the same record.

This article develops those tests for a desktop composed of independent JavaScript programs. Its subject is the part of the desktop that should continue to work while the browser is being replaced. The guest runs Sculpt 26.10 on seL4. It uses a source-built standalone V8 12.2.281.28 and a small Genode C++ program called `js_service`. The same program runs in five protection domains. Four provide storage, notifications, resource observations and a local console. The fifth is a deterministic test client. The visible interface in the photographs belongs to Sculpt. The test client does its work without a window.

The experiment succeeded within a deliberately concrete domain. A single trusted editor issues one collection command at a time. A complete collection fits in an ordinary Genode Report session. The console evaluates locally supplied expressions using a copy of the latest collection. We replaced three children at runtime, observed the surviving client, and verified a cold boot on the same writable disk. None of these operations required a Qt library, a browser process, a Linux guest or a JavaScript server on the development machine. The user programs do use Genode's libc and virtual filesystem. The storage test covers completed writes and orderly shutdown. Sudden loss of power poses a further question.

## 1. Which part of a desktop should own a saved page?

A browser can attach a list to a JavaScript object. After a user chooses Save, an event handler appends a record to that list. Another handler reads the list and displays it. This is a particularly convenient implementation when both handlers belong to one document. The first handler and the second can refer to the very same object, including any references from that object to the rest of the application.

Suppose that another program also needs to edit the note attached to the page. Suppose further that the user may replace the browser while typing into the other program. We can now ask a precise question about lifetime. After a browser instance ceases to exist, which code can still answer a request for the latest title and note?

One possible answer is the program that displays the list. It can keep the data and write the record to disk itself. That solution works if this program is the only editor and we are willing to tie the lifetime of the storage interface to its window. A different design gives one program responsibility for the collection and lets the UI consume the published result. The console can read the same result. A notification component can observe it independently. The correct answer after replacement no longer depends on the order in which the user opens the windows.

To make that distinction observable, I chose a record small enough to compare byte by byte. The record contains three strings. A title contains characters that have special meaning in HTML. A URL includes a query with an ampersand. A note includes a line break, angled brackets, quote marks and a Greek letter. Every layer of the system that counts, serializes, transports, stores or interprets these strings has an opportunity to change them.

```json
{
  "url": "https://example.org/reference?a=7&b=9",
  "title": "V8 & Sculpt <field guide> π",
  "note": "Desk “one”\n<note> & 'two' λ"
}
```

This is a fixture. The fixture URL identifies the item. The client never retrieves it. Its query parameters are fixed public test data. A browser that exports a user-selected page needs a distinct policy for removing private URL material. No real browsing history, credentials or account information entered this experiment.

The software has three kinds of mutable state. It is useful to name their owners before looking at the implementation.

| State | Owner | Expected lifetime |
|---|---|---|
| The last evaluation result and a variable named `remember` | Console's live V8 context | Until replacement of that console instance |
| The latest request and collection snapshots | Report writers, broker and attached readers | While the relevant sessions exist, subject to updates |
| The committed collection and its acknowledgment | Private file of the store | Across store replacement and a new boot of the same disk |

When a user says that a program "retained its state", any of these outcomes might be intended. A variable can survive two invocations because its context stayed alive. A reader can display a previously delivered value while its writer is unavailable. A new writer can restore a value from persistent storage. These observations require different tests.

### What we carried over from the graphical experiments

An earlier [standalone V8 build](ARTICLE%20-%20Building%20standalone%20V8%20for%20Genode%20without%20compiling%20Qt.md) established that the Genode port of the Chromium source distribution could supply a V8 static library without Qt. Another experiment ran [two HTML counters](ARTICLE%20-%20Running%20HTML%20applications%20on%20seL4%20with%20V8%20and%20litehtml.md) using that library. Each counter owned a framebuffer, a small HTML renderer and an isolate. Closing one window left the other counter usable.

That result suggested a more specific question. How much of the host program would remain if a child never requested a GUI session? The V8 platform, ICU data, script compilation, persistent context, libc entrypoint and input events would still be useful. The source of the events would change. An event would indicate that a named input had a new value. The result of executing the program would be a new value on an output session. No HTML parser, font rasterizer or GUI buffer would be necessary.

This gave us a way to develop the service architecture while a separate build compiled Chromium's Blink renderer. The experiment also tells us where a future graphical program should put its JavaScript. Shared object identity belongs inside a single live document. A service that can be independently replaced needs a description of its state that another component can interpret after the original object has disappeared.

## 2. One executable, five program instances

A Genode component obtains services by requesting sessions. Its parent applies a routing policy to each request. A session capability authorizes use of the object that implements the service. A session label helps the parent choose the provider and policy. The distinction matters because an application can include a string such as `"js_store"` in its output without acquiring the store's ability to write a file.

In this experiment Linux runs QEMU and the build tools. KVM supplies hardware virtualization. The emulated PC boots seL4, Genode's core component and the components making up Sculpt. Sculpt's runtime creates the test deployment. Genode creates a separate protection domain, resource account and entrypoint for each instance. The [Genode session interfaces](https://genode.org/documentation/genode-foundations/25.05/components/Common_session_interfaces.html) give the underlying model. The exact routes used in this run are in [the deployment](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/sculpt/deploy/services) and [its js_services option](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/sculpt/option/js_services).

```mermaid
flowchart TB
    Host["Linux development host"] --> VM["QEMU and KVM · one x86-64 CPU"]
    VM --> Kernel["seL4"]
    Kernel --> Core["Genode core and init"]
    Core --> Sculpt["Sculpt runtime"]
    Sculpt --> P["panel · probe.js"]
    Sculpt --> S["js_store · store.js"]
    Sculpt --> N["js_notices · notices.js"]
    Sculpt --> M["js_monitor · monitor.js"]
    Sculpt --> C["js_console · console.js"]
    Sculpt --> B["js_bus · report_rom"]
    Sculpt --> F["recall_fs · chroot"]
    S -->|"private file session"| F
```

The diagram shows parentage and the file session. It omits the many infrastructure components that make the desktop possible. It also distinguishes `js_bus`, a standard Genode component implemented in C++, from the five instances of the JavaScript host. Counting every object in the diagram as a V8 instance would give the wrong answer.

### Where the roles come from

Read the [service build program](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/build) from the bottom up. Five calls to `install_role` name the roles and their requested channels. The function gives each package its own `role` file, a program called `service.js` and a configuration. The store and console also receive a common script fragment for the message-size and request-identity rules. The build concatenates the fragment with the appropriate role script. All five packages refer to the same `js_service` binary and ICU resource.

| Deployment name | Program input | Program output | Additional authority |
|---|---|---|---|
| `panel` | State, notices, metrics, console results | Collection requests and console expressions | Acts as the one editor in this experiment |
| `js_store` | Collection requests | Current collection and acknowledgment | Writable filesystem session to `recall_fs` |
| `js_notices` | Current collection | Latest notice with its revision | No collection write route |
| `js_monitor` | Runtime state provided by the parent | A selected set of resource rows | Read-only access to the runtime report |
| `js_console` | Collection state and local expressions | Expression result and optional edit proposal | No direct request route to the store |

The table describes the application-specific authority. The implementation also requests services required by Genode, the C++ runtime and libc. For example, each instance needs a clock and memory management. None of the five role definitions needs a GUI or NIC session. A virtual Ethernet adapter is present on the emulated PC. Its presence supplies no JavaScript function to these programs.

The executable in the checked image was 14,411,632 bytes. Its dynamic dependency table contained `ld.lib.so`, `libc.lib.so`, `libm.lib.so` and `stdcxx.lib.so`. The V8 code is linked statically. A reader looking only at those four names could not infer whether there was a JavaScript engine. The [link target](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/src/app/js_service/target.mk) names `libv8_monolith.a` and uses the same lite and interpreter build definitions as the earlier standalone experiment. Runtime output identified V8 12.2.281.28 in each role.

### The source and image are two different observations

The service target consumes the source-built V8 archive under `build/native-v8/out/obj/v8/` and `icudtl.dat` from the same build. It also uses the existing source-built Genode depot. For the service qualification run we created a private image directory under `build/js-services`. The image build reused the existing depot through selected links and built the new host locally. A build from a completely empty directory would first have to produce those prerequisites.

The distinction is important when comparing measurements. An incremental image build tells us how expensive it is to change a script or a package on a prepared workstation. It does not measure a clean compilation of Chromium or V8. The new executable was cross-compiled with the Genode toolchain. The host Node tests described later provide a separate check on the programs we package. Node never appears in the guest process graph.

Before starting the VM we read partition 3 of the image and compared the contents of the lab packages and the deployed x86-64 binary paths with the prepared depot. The check covered 42 files and examined 14 ELF files. It looked at archive paths as well as the dynamic dependencies of the programs. A plugin can be selected by a configuration file even if it never appears in the main executable's dependency table. This is why the image-level check adds information.

## 3. Entering V8 from a Genode signal

The [C++ host](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/src/app/js_service/main.cc) has three main responsibilities. It owns a V8 instance and the objects that have to survive multiple invocations. It attaches input dataspaces and manages output sessions. It performs the small number of operations that must take place outside JavaScript, in particular updating a file on behalf of the store and reading Genode resource counters on behalf of the monitor.

A V8 isolate has its own managed heap. A context supplies a global environment. A handle is a managed reference through which C++ can name a JavaScript value while the engine is free to move objects. A local handle has a limited lifetime. A persistent handle can retain a value across separate entries into V8. The [V8 embedding guide](https://v8.dev/docs/embed) explains the distinction. Here it determines whether a second evaluation can find the variable defined by the first.

### Constructing the instance

`Libc::Component::construct` enters `Libc::with_libc` and constructs a persistent `Services::Main`. Its `Engine` member initializes a single-threaded V8 platform, opens `/icudtl.dat`, installs an ArrayBuffer allocator and creates an isolate. The host reads `/service.js` and evaluates it once. The value produced by the complete script must be a function. The engine retains that function and the context in `v8::Global` handles.

A role script has the following shape. This is a reduced example that preserves the calling convention. The actual notification program also distinguishes saves, edits, removals and restoration.

```js
(() => {
  let previous
  return (topic, bytes) => {
    const current = JSON.parse(bytes)
    if (previous?.revision === current.revision) return
    previous = current
    const message = {revision: current.revision, text: "Collection changed"}
    return ["notice", JSON.stringify(message), "notice published"]
  }
})()
```

The outer function creates a lexical environment and returns the function the host will call on input. The variable `previous` belongs to the lifetime of this particular invocation of the outer function. It survives many calls to the inner function. A replacement instance starts with a new isolate and runs the outer function again. Consequently its first observation of an existing collection is a restoration. We can detect this distinction from the resulting notice.

### What one invocation owns

The inner function accepts two strings. The first names the input selected by the host, such as `state`. The second is the current message text. If the function has no output to publish, it can return `undefined`. Otherwise the host expects three strings in an array. The strings name a channel, give its serialized contents and optionally supply a diagnostic. A test client can return an empty channel and a diagnostic when an assertion has succeeded.

The C++ side knows which output sessions it constructed for the role. It checks the selected session against the returned name before submitting bytes. The name is useful for selecting between the client's two already established sessions. The name cannot create a new one. In particular, evaluating the string `"request"` in the console is an expression result. It does not open a connection to the collection.

```text
Input signal on the owner's entrypoint
    enter the libc context
    update the ROM attachment
    inspect its mapped size and copy the current text
    enter the existing isolate
        create a local handle scope
        enter the retained context
        invoke the retained function with topic and bytes
        copy the output strings while the handles are valid
    apply the role's native operation
    submit the selected Report and log the diagnostic
```

The pseudocode emphasizes ownership. In the program, the callback that performs the native operation is invoked while the local handles are still valid. It works with copies of the string data. No pointer into the old ROM mapping or into a temporary UTF-8 conversion is retained for a later signal. An update can replace a mapping, and leaving a handle scope releases the local handles. These two lifetime constraints come from different libraries.

The single-threaded design has a useful consequence. The store finishes checking and publishing one operation before its own entrypoint invokes its JavaScript function again. Another component can be concurrently active, but it cannot enter the store's isolate directly. This establishes a local order of operations. It says nothing about whether two notifications from different publishers reach a third component in the same order. We will encounter that problem in the console test.


## 4. Finding five syntax errors in five valid programs

The first boot failed before any instance could publish a result. The serial log identified five syntax errors. A JavaScript syntax error usually calls for examining the indicated line. In this case all five reported line numbers referred to the first line **after** the last line in the file.

| Role | Packaged bytes | Lines ending in LF | Reported line |
|---|---:|---:|---:|
| Store | 2,906 | 65 | 66 |
| Console | 2,271 | 56 | 57 |
| Notices | 558 | 14 | 15 |
| Monitor | 298 | 8 | 9 |
| Probe | 3,769 | 89 | 90 |

Two details make the table useful. The counts refer to the **packaged** scripts. In particular, the common protocol prefix is present in the store and console. Examining the length of a source fragment would have obscured the pattern. The five files also have different sizes. They all fail at the boundary where their textual content ends. A shared read path can explain this distribution with a single error.

### The extent of the mapping and the end of the source

A ROM session gives a client access to a dataspace. The client can attach the dataspace and access its mapped bytes. A library that exposes a virtual file over this session has to decide which of those bytes belong to the file. In our build a short, zero-padded source file occupied a larger mapped extent. A reader that used the entire extent passed a zero byte to the parser after the final newline.

This behavior is visible in [the VFS ROM file system](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/os/src/lib/vfs/rom_file_system.h). In binary mode it supplies the size of the dataspace. In text mode it searches the available bytes for the first zero. Binary mode is the default. The distinction affects what a program learns through a normal file read, even if that program never opens a Genode ROM session directly.

A small experiment isolated the effect. Compile the exact staged source using a host JavaScript parser. Then compile the same source with a zero byte appended. The second input reproduces a syntax failure on the otherwise empty line after the program. This establishes that including a zero is sufficient to produce the diagnostic. To test whether the guest was affected by this mechanism, we changed the representation at the VFS boundary and repeated the guest boot.

```text
+ rom role       | binary: no
+ rom service.js | binary: no
+ rom icudtl.dat
```

The [component configuration](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/service.config) describes the two character files explicitly. The binary Unicode tables retain their entire binary extent. Using text mode for those tables would discard everything after the first legitimate zero. Applying a generic trim operation in the V8 wrapper would have misplaced the policy and left the role reader subject to the same problem.

All five components then entered their programs. The store published an empty collection, the probe submitted its first command and the observer produced a notification. The repair changed the VFS declaration. The JavaScript programs were unchanged. This result connects the host experiment to the guest failure.

### What a screenshot can establish

The three collapsed graph captures at the start of this article have this SHA-256 digest, computed over each PNG file independently.

```text
00f60aded8582af02ba782d5351a0c9e588197ccd8478f294daeb25599569d53
```

The first image shows the graph after the failed start, the second during the working session and the third after the subsequent restart of the entire machine. A comparison at the pixel level could not have located the text-mode fault. The graph is useful for finding a named child, following its connections and manipulating its lifecycle. JavaScript execution needs its own observable result. In the following sections we use the output of a client which performs reads and writes, then compare its assertions with the bytes on the storage volume.

## 5. Sending an edit through Report and ROM

Genode provides a Report session through which a client can submit bytes to a server. The client and server share a dataspace for the report buffer. The client fills this buffer and submits a length. The ROM session used on the reading side presents a module whose contents can change. A reader subscribes to update signals and obtains the current contents. The [Report interface](https://genode.org/documentation/genode-foundations/25.05/api/OS-level_session_interfaces.html) and [ROM session description](https://genode.org/documentation/genode-foundations/25.05/components/Common_session_interfaces.html) define the operations used here. The choice of JSON and the meaning of the fields belong to our application.

The service called `js_bus` in the deployment runs Genode's `report_rom`. Configuration associates a particular reporting session with a particular module and grants readers access to that module. The supervisor supplies labels as it routes sessions. For example, a request originating from the child called `panel` carries that child's identity as part of the label seen by the receiving service. A string inside the JSON object cannot change the label.

### What is present when the reader wakes up

The useful abstraction is a single replaceable value for each named report. A writer can submit several values before a consumer has handled the first update signal. The consumer can then observe the latest value. This is exactly what a memory display needs. The fact that the memory display skipped one intermediate value has no bearing on the current reading. An editor that overwrites a pending save with a second command would face a different problem. The first command might never run.

The editor therefore submits **one outstanding command per request channel**. It waits for a matching acknowledgment before reusing that channel. It can still receive new metrics or notices during the wait. Two pieces of application state are needed to implement this rule.

- A generation identifies a particular editor instance. The protocol accepts an identifier of one to 32 ASCII letters, digits, underscores or hyphens. The upper limit accommodates the hexadecimal representation of a 128-bit identifier. The probe uses a fixed generation for a repeatable test.
- A sequence number identifies a command in the instance. It is a positive JavaScript safe integer. Reusing the same generation and sequence for a retry allows the store to recognize the most recently handled command. A separately created editor needs its own generation.

Here is the operation in pseudocode. The client keeps its outstanding identifier until the store's response has both matching fields.

```text
on_save(item)
    require that no store command is pending
    id = (this_generation, next_sequence())
    pending = id
    publish request(id, "save", item)

on_state(snapshot)
    display snapshot.items
    if snapshot.ack identifies pending
        show any diagnostic reported by the store
        release the request channel
```

A single counter incremented on every publication would conflate two different facts. The **revision** counts changes to the content. The **acknowledgment** records which request has been handled, even when the collection has exactly the same items afterward. Saving an existing URL can complete without advancing the revision. A client that waits exclusively for the revision to advance would remain busy on that request.

### Fitting a record into the report

The native side uses [Genode's reporter](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/os/include/os/reporter.h). This configuration has a 4,096-byte buffer. A final zero terminates the textual representation. The available JSON payload is consequently at most 4,095 bytes. The limit applies to the encoded representation of the entire document, including field names, escaping, acknowledgment and punctuation. A count of JavaScript UTF-16 code units gives a different quantity.

The small [protocol module](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/protocol.js) has a fast rejection for an already excessive string length. It then measures the encoded UTF-8 length using the JavaScript primitives available in this V8 context. The native boundary checks the size of its actual byte string. The store also calculates the size of a prospective snapshot with space reserved for a full-width generation, safe integer fields and an error acknowledgment. This second calculation covers the effect of a future request that has a longer identifier.

Consider an editor whose generation consists of one byte. A collection that only fits when the acknowledgment contains that one byte might be impossible to acknowledge when the next editor starts with a 32-byte generation. The additional 31 bytes are sufficient to cross the boundary if the first editor used every available byte. The reserve avoids tying the future usability of the data to a particular editor's identifier.

The price is a small finite collection. A storage limit measured in documents or bookmarks would give a misleading answer here. The amount of space required by a title and its note depends on their actual characters and escaping. A larger collection would warrant separating the current selection or a page of results from the durable dataset. The small bounded representation permitted a complete comparison of all bytes in this experiment.

### When a writer disappears

The [ROM module implementation](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/os/include/report_rom/rom_module.h) clears its current data when the writer unregisters. A reader may already have copied the last value into ordinary memory. A program that depends on a fresh publication must account for both circumstances. The copy in a reader can remain visible while the producer is absent. Conversely, a new reader may have no value until the replacement producer publishes one.

The store reconstructs its value from a file. The notification service obtains a new baseline from the current collection. The monitor observes new resource reports from the supervisor. The console creates a new JavaScript context on actual console replacement. These policies follow from what each service owns. They also determine which experiments can demonstrate persistence.

## 6. Following one save, one retry and one edit

The [test editor](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/probe.js) is a state machine. The reason for giving it an explicit program is that there are several legitimate orders of arrival. It is easy for a manual observer to see the correct item and overlook an extra write, a stale console result or a missed notification. The probe carries forward the facts that it has verified so far. It chooses its next action in response to a specific observation.

The diagram omits the intermediate `report_rom` component for readability. Every arrow between programs represents publication and a subsequent read. The console and the observer each read the store's state independently.

```mermaid
sequenceDiagram
    participant P as Panel
    participant S as Store
    participant D as Recall volume
    participant C as Console
    participant N as Notices
    S->>P: Empty collection at revision 0
    P->>S: Save, sequence 1
    S->>D: Replace and read back 166 bytes
    S->>P: Revision 1, acknowledgment 1
    S->>C: Collection at revision 1
    S->>N: Collection at revision 1
    P->>S: Repeat save, sequence 1
    S->>P: Revision 1, acknowledgment 1
    P->>C: Remember the title, evaluation 1
    C->>P: Exact title
    P->>C: Read the variable and inspect host names, evaluation 2
    C->>P: Title and two undefined names
    P->>C: Propose a note change, evaluation 3
    C->>P: Result and proposed edit
    P->>S: Edit, sequence 2
    S->>D: Replace and read back 199 bytes
    S->>P: Revision 2, acknowledgment 2
    S->>N: Collection at revision 2
    N->>P: Note updated at revision 2
```

### Why the same message was submitted twice

When the store receives the first save, it makes a shallow copy of the item list and searches for the URL. The initial collection is empty, so it appends the submitted item. The content has changed. The candidate snapshot carries revision 1 and the acknowledgment for save 1. Its UTF-8 representation occupies 166 bytes in the file.

After the panel receives that acknowledgment it submits the identical command again. Now the [store](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/store.js) sees the same generation and a sequence no greater than the last one. It returns its current snapshot. The native host can submit this value to the report session again. Its serialized bytes match the last committed bytes, so there is no file replacement.

Checking for a single item is insufficient to detect this behavior. A second invocation of the ordinary save logic would also find the existing URL and leave the number of items at one. The serial trace distinguishes the replay branch from a second execution of the mutation logic, and the count of `committed bytes` records checks the number of actual replacements.

This protocol remembers the most recent writer generation. Once a newly created panel has taken ownership and the store has acknowledged it, the acknowledgment for the previous generation is gone. The program relies on one current editor. Multiple independent writers with delayed commands would require a different history and arbitration policy. A universal guarantee of exactly-once processing cannot be inferred from this retry test.

### A console evaluation can arrive before its subject

The panel can read revision 1 and publish an evaluation immediately. The store's report may still be waiting for service in the console's entrypoint. The order observed at the panel is insufficient to establish what the console has read.

The [console program](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/console.js) therefore keeps two pieces of input. One is a copy of the latest collection it has read. The other is a pending evaluation. Each arrival runs the same eligibility test.

```text
when an input arrives
    update the copy belonging to that input
    if there is no evaluation or no collection
        return
    if requested_revision > known_collection.revision
        return
    evaluate the pending expression in this instance
    publish the result with the evaluation identifier
```

The test is a lower bound. If the collection has already advanced to revision 2 when the console handles a request for at least revision 1, the expression sees revision 2. Historic reads at an exact earlier revision would require retaining previous snapshots. The console makes no such promise.

### Testing a persistent JavaScript context

The first two expressions below run as distinct evaluations. In the actual test the third expression is constructed by quoting the fixture note with `JSON.stringify`. The spelling below shows the resulting JavaScript.

```js
globalThis.remember = items[0].title
remember + ':' + (typeof fetch) + ':' + (typeof require)
edit(items[0].url, "Desk “one”\n<note> & 'two' λ")
```

The first evaluation stores the title in the global object of the console. The second must see the saved binding and end in `:undefined:undefined`. The two unavailable names tell us that these particular web and Node interfaces are absent. They do not establish every property of the console's authority. We also inspect the native functions made visible to JavaScript, the console's VFS and the services its parent routes to it.

The meaning of `items` is different from that of `remember`. The host reuses the JavaScript context. The console program refreshes `items` and `collection` with a copy before each evaluation. A user can preserve a reference to a previous item in the global object for later comparison. Assigning into the copy has no path to the file system. Even the call to `edit` produces only a request in the result object.

The panel checks that the proposal has the right URL and note, then submits it as its own second store request. The store acknowledges revision 2 after writing 199 bytes. The observer produces a notification at revision 2. The panel keeps the notice and the store acknowledgment separately and tests both. It can complete if either of those two signals arrives first.

This console is meant for a person deliberately running local code. It has no execution time limit in this version. A nonterminating expression can occupy the console's entrypoint. The topology allows the supervisor to replace that component. The page title, the URL and the note are data. Passing a page's text to the evaluation route would change the trust model. That distinction will be especially important when there is a separate browser on the same screen.

## 7. Locating the write on the disk

There are three useful definitions of success for a save.

1. The store's JavaScript function can compute the intended collection.
2. The file visible through the store's file system session contains the bytes of that collection.
3. A second machine instance can recover the collection after the first machine has stopped.

A unit test can establish the first property. The native `replace` procedure tests the second each time it replaces a record. The third needs a machine lifecycle test.

### From a C library path to a storage partition

Only the store package includes the writable file system requirement for the collection. The [packaging script](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/build) adds a VFS directory called `data`. Its file system plugin requests the session labelled `recall -> /`. The [deployment](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/sculpt/option/js_services) routes that session to `recall_fs`. The [recall file system recipe](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/os/recipes/pkg/recall_fs/runtime) uses Genode's `chroot` program with a path prefix of `/recall`.

The three paths in the table are observations from different scopes. The final one was obtained by examining the stopped volume. Guessing it from the name of the label would have made the disk test unnecessarily dependent on an interpretation of routing configuration.

| Scope | Name observed |
|---|---|
| C library inside the store | `/data/collection.json` |
| File offered to the labelled file system session | `/collection.json` |
| ext2 volume read after shutdown | `/recall/js_store/recall/collection.json` |

In [the native service host](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/src/app/js_service/main.cc), the write path is short enough to inspect in full. A store request which returns a serialized value different from the last committed bytes calls `replace`. The function opens `collection.tmp` in the same directory, writes the candidate bytes, checks the write count and the close, and renames the temporary file to `collection.json`. It opens the destination again and compares the bytes. After that comparison the host records the new committed value and generates the outgoing state report.

This ordering is observable at the client. Receipt of a newly changed snapshot follows the local readback, subject to the behavior of the file system server. The extra read can be satisfied from a cache. There is no forced unit access to the underlying disk in this code. The test concerns a controlled stop and cold restart, and leaves the behavior of a power interruption during a replacement unmeasured.

### Preparing an independent read

The service test uses a QEMU q35 machine with KVM, one virtual CPU, 2,048 MiB of guest RAM and a 1,024 by 768 display. The virtual disk has a third GPT partition named `GENODE*`. Its first logical sector is 24,576. At 512 bytes per sector its byte offset is 12,582,912. The length of 2,097,152 sectors gives 1,073,741,824 bytes. Those offsets belong to this image. The verification script reads the partition information for the actual disk.

The [boot script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/02-boot.sh) takes a disk name and a run name. It creates a sparse copy of the raw image and a qcow2 file with the raw image as its backing file on the first run. Changes remain in the qcow2 file. A subsequent invocation with the same disk name uses that file again. Using distinct run names keeps the serial logs separate.

Once the guest had completed its replacement tests we stopped QEMU. The [offline reader](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/05-readback.py) uses the QEMU image tools to check the image and to obtain the guest-visible bytes of the combined disk. Reading an offset directly from the qcow2 container would read the container's storage format. For an explanation of the distinction, the [QEMU disk image utility manual](https://www.qemu.org/docs/master/tools/qemu-img.html) describes how conversion interprets backing files.

The first extraction located the fixture in the partition. We then used the known path for a direct file read after the next run. The two extractions had the same length and digest.

| Observation | Result |
|---|---|
| Size after the note change | 199 bytes |
| SHA-256 before the cold boot | `18cab90acd89cd3744d4b1bbf250fe588f74c0cca53415bc1c42fc8239a232e0` |
| SHA-256 after the cold boot | `18cab90acd89cd3744d4b1bbf250fe588f74c0cca53415bc1c42fc8239a232e0` |
| Commands submitted by the cold editor | 0 |
| File replacements reported during the cold run | 0 |

The two zeros are essential controls. A test which starts by inserting a fixture unconditionally could reproduce the expected file on an empty disk. The probe takes a separate path on startup when the first state it receives has a nonzero revision. It checks revision 2, the single item, the exact URL, title and note, and acknowledgment sequence 2. The [serial checker](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/06-check.py) rejects a cold trace that contains a submit or a commit. This result is independent of the equal hashes in the [offline readback record](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/sources/readback.txt).

## 8. Replacing one component while the others run

The previous section established that the bytes are present on the disk. We can now ask a more precise question about live operation. If the store disappears while a client is still running, which parts of the client and the other services have to start again?

The [Sculpt manual](https://genode.org/documentation/articles/sculpt-26-10) describes the Components view used for this experiment. We selected a child there and requested its replacement. The parent maintained the child's name and advanced its version. This gives us two independent observations of the change. The new instance announces its role on the serial console, and the parent reports a new version for the same child name. The editor's own version and startup count tell us whether the editor also restarted.

### First replace a reader

The notification program keeps the last collection it has seen. It checks whether a new revision changes the number of items and selects a short message for a save, removal or update. On its first observation it has no preceding collection. An empty list means that the program is ready for a save. A populated list means that an existing collection has been recovered.

We replaced `js_notices` after the save and edit. The replacement received revision 2 and published `Collection restored`. The editor was already running and accepted that message. Neither the store nor the editor had to send the save again. This is a direct consequence of publishing a full current state. An observer depending on a succession of edit commands would have needed a separate initial synchronization step.

### Then replace the only writer

The next three views show the transition at the store. In the first, the existing store has completed both writes. In the second, its replacement is still acquiring resources. In the third, the replacement is running.

![Selected store before replacement. The expanded view gives the component name, its quota and its connections.](_assets/genode-007-store-before.png)

![The replacement store during startup. Its assigned quota and its current consumption are different measurements.](_assets/genode-007-store-replaced.png)

![The selected store after initialization and recovery. The replacement has read the file and published revision 2.](_assets/genode-007-store-live.png)

The middle picture is valuable precisely because it would make a poor final measurement. An allocation of about 166 KiB at that point says very little about the eventual cost of a V8 instance. The new child has a name and an allocation, but it has not completed initialization. The serial trace supplies the operations that follow.

```text
[init -> runtime -> js_store] standalone V8 12.2.281.28 role=store
[init -> runtime -> js_store] restore revision=2 items=1
[init -> runtime -> js_store] replay revision=2 items=1
```

Where did the last replay come from? The report containing the last request still belongs to the editor. Its value is the request to edit the note, with sequence 2. When a new store subscribes to the request module, it can see that request. The first action of the new store is to load the record, including the acknowledgment for sequence 2. By the time the handler runs, the store can identify the request as already handled. A single write of data and acknowledgment has established the ordering needed on recovery.

In this particular fixture, setting the same note twice would leave the same note on the screen. The fact that the final text looks correct would have been weak evidence. The recorded replay, the exact revision and the two writes in the entire live log are stronger observations. They demonstrate that the replacement ran the recognition logic.

### Finally replace the monitor

The monitor receives a description of the child set from the runtime's parent. In the test it is a member of the very set it describes. A new monitor can therefore begin by publishing a sample that describes its own startup. In the trace this sample is marked `incomplete`. The later visual inspection shows the child running.

![The monitor after its own replacement, selected in the running Sculpt guest.](_assets/genode-007-monitor-live.png)

Throughout the three replacements the probe and console each announced startup once. Both remained at version 0. The observer, store and monitor each reached version 1 at separate points. The probe observed the retained collection after the store's publications. The test did not re-evaluate `remember` following each replacement. We know that the console remained in the child set, and we tested retention of its global binding across separate evaluations earlier in the run.

A cold boot resets the situation. The runtime creates a new set of components. Their versions begin again at zero. The recovered item is a consequence of the persistent file, while the console has a newly created context.

![The selected console in a new QEMU instance using the previous disk. Its global variables have the lifetime of this new process.](_assets/genode-007-cold-console.png)

## 9. Interpreting the resource measurements

The [resource model in Genode Foundations](https://genode.org/documentation/genode-foundations/25.05/architecture/Resource_trading.html) distinguishes a child's assigned resources from what the child has used. A capability quota and a RAM quota are separate quantities. A component can have plenty of RAM left and still be unable to construct another object for which it needs a capability.

The [runtime's child report](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/os/src/lib/sandbox/child.cc) includes a version where one has been assigned, lifecycle information and resource observations. The native `resources` function selects the relevant child names and encodes the numeric fields as input for [the monitor program](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services/raw/monitor.js). The monitor maps the compact rows into named fields for a consumer. The probe excludes the broker from its five-program measurements. Its logging function emits a row group when the list of names, versions or statuses changes.

### Two samples in which all five children were running

The table reports the used-byte field of the runtime report divided by 1,048,576. All five components had an assigned quota of 64 MiB and 1,024 capabilities each. The table rounds each entry to three decimal places. Totals come from the unrounded byte counts in [the measurement file](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/sources/resource-samples.csv).

| Component | Live sample, MiB | Capabilities | Cold sample, MiB | Capabilities |
|---|---:|---:|---:|---:|
| Console | 30.520 | 316 | 32.711 | 373 |
| Monitor | 30.520 | 316 | 32.984 | 380 |
| Notices | 30.277 | 254 | 32.691 | 368 |
| Store | 30.520 | 317 | 32.426 | 364 |
| Test editor | 30.598 | 336 | 32.984 | 380 |
| **Sum** | **152.434** | **1,539** | **163.797** | **1,865** |

The first live sample caught the processes relatively early. Later in the same run, while the observer was being replaced, the existing store was using 34,766,848 bytes and 394 capabilities. The replacement store, observed during monitor replacement, was using 34,758,656 bytes and 392 capabilities. The difference is 8,192 bytes and two capabilities. These two observations are too few to establish the absence of a leak over repeated replacements.

The higher cold sample cannot by itself be attributed to the size of a recovered note. The file contains 199 bytes. The first sample that happens to show all five processes running need not be taken at the same point in their individual initializations. A repeated experiment synchronized to an application-level completion event would be necessary to estimate the incremental cost of loading data.

### Why the graph and the table differ

The selected store in the first expanded view displays about 33.670 MiB and 475 capabilities. The raw used fields at a nearby observation were 33.15625 MiB and 394 capabilities. Two different sources of variation can be checked in the source.

- The [Sculpt graph](https://github.com/wesen/genode-sculpt/blob/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/src/app/sculpt_manager/graph.cc) constructs its figures by subtracting the available resources from the assigned resources. The monitor consumes the explicitly reported used fields. The accounting expressions differ.
- The runtime produces reports on its own schedule. The measurement program chooses which changes to print. The screenshot was taken by the QEMU monitor independently of both. There is no common sampling operation.

We retained 25 component rows in five groups, including the startup transitions. The intermediate groups are useful for inspecting lifecycle and individual process observations. Adding up a mixture of fully running and partially initialized components would yield a misleading estimate of normal operation. Neither column is a peak. The sums exclude the rest of Sculpt, the kernel, the report broker, the storage server and the cost of a graphical browser. They do not predict the host resident memory of QEMU.

### Diagnostics that remain visible in a passing run

The [serial evidence](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/sources/serial-evidence.txt) includes three counts from the complete logs. We retained these counts so that a subsequent run can distinguish a warning that already occurred on the service-only disk from a new fault during browser integration.

| Diagnostic | Live run | Cold run |
|---|---:|---:|
| Mapping cache flush | 33 | 6 |
| Unimplemented `minherit` | 8 | 5 |
| Preparation `fcntl` diagnostic | 17 | 17 |

The preparation process exited with status zero. None of the five JavaScript processes logged a service error or an unexpected exit during the checked runs. The machine remained capable of completing both writes and reading the record on a fresh boot. These observations establish the outcome of this test. They leave open how mapping pressure and unavailable operations affect a workload that allocates significantly larger address ranges.

## 10. Repeating the experiment

The project began on 15 December 2026. This experiment was run on 17 December in the [Genode and seL4 research repository](https://github.com/wesen/2026-12-15--genode-falkon-sel4). The [service code at the tested revision](https://github.com/wesen/genode-sculpt/tree/432e01ac10c730d394e329bfc1e25637b84b1f47/repos/gems/experiments/js_services) and the [reproduction procedure](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/playbook/01-reproduce-the-v8-service-demonstration-on-sel4.md) specify the two working trees. The source checkout contains the prepared Genode cross compiler, V8 monolith, ICU data, source depot and bootloader. The research checkout contains the independent build, boot, monitor and verification programs. The following is a reading order for the experiment.

1. Run [the host model check](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/04-model-check.cjs) from the Genode checkout. It drives the role scripts in independent JavaScript contexts. It also exercises a console request arriving before the collection, a case that is hard to force by hand in the guest. It cannot exercise Genode routing or the backing file.
2. Use [the image build](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/01-build.sh) to assemble the isolated service deployment. Audit the raw image before creating a writable overlay. The original audit compared 42 staged files and inspected 14 ELF files. The service executable's dynamic dependencies were `ld.lib.so`, `libc.lib.so`, `libm.lib.so` and `stdcxx.lib.so`.
3. Boot the disk, wait for the probe's verified edit and use the Components view to replace the observer, store and monitor in that order. The [QEMU monitor helper](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/03-monitor.py) records the screen without requiring an application in the guest to implement capture. Wait for each replacement to publish or finish startup before selecting the next child.
4. Stop the guest, extract the record and retain its digest. Start a fresh QEMU process on the same overlay with a different log name. Check the startup branch, stop the guest and read the record again.
5. Run the serial assertions on the two logs. Compare their output to the stored evidence. Run [the measurement extractor](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/071b0d215a1cbcb2e335b8cbefdede28ffccbc78/ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state/scripts/08-measure.py) on the checked trace to reproduce the resource table and the comparison of the collapsed screenshots.

For example, the last check can be run entirely from the research checkout. It reads the committed evidence and requires no running machine.

```bash
ticket=ttmp/2026/12/17/GENODE-007--standalone-v8-services-and-persistent-state
python3 "$ticket/scripts/08-measure.py" | diff -u "$ticket/sources/resource-samples.csv" -
```

A useful modification for a new reader is to change a single character in the test note to a character that occupies a different number of UTF-8 bytes. Change the expected fixture in the independent reader as well. The byte count and digest should change. The edit should still carry revision 2. The cold log should still contain no writes. This separates the encoding check from the protocol check.

## 11. What a graphical editor can now assume

The experiment has established a specific contract for an application. It can obtain a collection at startup. It can issue a bounded mutation, obtain an acknowledgment and observe a change notification. It can request evaluation of a local expression, receive its result and choose whether to forward a proposed edit. Its monitor can display a running service, an incomplete replacement and the new version. A user who restarts the application can recover the collection from the store. A user who restarts the store can recover the collection from the volume.

The next application changes just one member of that deployment. A Blink document takes the place of the probe. Within that document, handlers can hold ordinary JavaScript references to the selected item and to DOM elements. Across the process boundary the application still submits a value with a generation and a sequence number. A reference into one V8 heap has no useful interpretation in another heap. The distinction lets the graphical component have a single application and DOM context while retaining independent lifetimes for the rest of the desktop.

The browser introduces a separate question of authority. Loading an arbitrary document must not give its script a route to the local console. The small set of named sessions in this experiment gives us something concrete to check when that browser is added. We can inspect its routes, close it, replace it and verify the saved page again. Those observations require a browser deployment. The service-only experiment establishes the data and lifecycle behavior against which that deployment can be tested.
