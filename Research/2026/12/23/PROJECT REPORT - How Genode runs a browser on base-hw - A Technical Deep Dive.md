---
title: "How Genode runs a browser on base-hw"
aliases: ["Genode microkernel", "How base-hw works", "GENODE-HW-FOUNDATIONS"]
tags: [article, project, genode, microkernel, ipc, memory-management, chromium]
type: article
status: active
created: 2026-12-23
repo: /home/manuel/code/others/sculpt-lab/g64
tickets: [GENODE-HW-FOUNDATIONS, GENODE-064]
revision: a836cb337f8bf0463159b89847fb2324b3441c8e
---

# How Genode runs a browser on base-hw

Open two windows on the same site. Save a value in the first window and read it back. The second window should be able to ask the same server for the same page, yet begin with an empty store. Now restart the first browser. We want the second to keep its data and continue to accept input. What would count as evidence that it did?

We set these requirements for two intentionally independent browser windows on a desktop built with Genode. Ordinary tabs in a shared browser profile commonly share cookies for the same site. Here we explicitly wanted separate profiles as well as independent restarts. The experiment lets us study an operating system from a running program. What has to be separate for the restart to work? What has to be shared for both windows to appear on one display? Which decisions require the processor to enter the kernel? The answers take us from an HTML address field to a particular instruction in the x86-64 port, and back to a page whose width we can measure.

![Two floating browser windows showing the same origin. Web A reads stored markers while Web B verifies that they are absent.](_assets/genode-hw-profiles.png)

*Figure 1. The green results mean different things. On the left, the program expected to find the values it had written. On the right, it expected to find none. Both pages used the same scheme, host and port. Changing the path from `/read` to `/empty` selected the test to perform.*

> [!summary] Three observations to explain
> - Restarting Web A replaced two operating system components. Both components of Web B kept their identities.
> - Opening Web B also changed how Web A laid out its page. The first page was fetched once, even though its width changed several times.
> - One renderer ran out of slots for references to objects while it still had a substantial memory allowance. We shifted part of a fixed budget between two components and measured the result.

We studied the **GENODE-064** build of Sculpt Lab, our experimental desktop. It ran inside a virtual machine. QEMU supplied the virtual devices and Linux’s KVM facility let the physical processor execute guest instructions. The guest had two virtual processors, 16 GiB of memory and software graphics. The guest operating system used Genode’s own kernel, **base-hw**. The distinction between the guest and the Linux host becomes important when we interpret CPU time and memory use.

## 1. What should a window be allowed to do?

Consider the address field at the top of either window. A person enters an address there. Below it, code supplied by a remote publisher can draw almost anything, execute JavaScript and respond to clicks. Both regions display text and both can contain editable fields. Only one should be able to instruct the desktop to close a browser or replace it with a new instance.

The first design decision was to give the two regions different owners. **Atlas** is the local window manager. It renders the address field and controls in a local HTML document. **Chromium** loads the site. Its browser process manages navigation and the temporary profile, which includes cookies and site storage. Its renderer runs the page. The renderer uses Blink to compute the document's appearance and V8 to execute JavaScript.

A separate program called **Fleet’s application manager** decides which programs to run. It receives requests from Atlas and records which browser instances should exist. We will follow a request to this manager when we examine startup.

The local controls also use Blink and V8. Knowing which engine executes a piece of JavaScript tells us very little about what the program can do. We must identify the program that hosts the engine and the services that program can reach. For instance, our local shell has a binding through which it can request a desktop operation. The test page checks that `window.genode` is absent from the remote document.

We could put both windows in a single browser process and give each page a separate storage partition. That would be sufficient for many cookie tests. It would also make the life of both windows depend on that one process. Our experiment asks a stronger question. Can we destroy the browser responsible for A, including its profile, and still interact with B? We therefore start a separate browser and renderer for each of two fixed slots, Web A and Web B.

| Object a reader can point to | Program responsible | State that must survive a restart of A |
|---|---|---|
| Address field above B | The local desktop shell | Its association with B and the current address reported by B |
| B's cookies and database | B's browser and its private browser context | The values written during B's session |
| B's running page | B's renderer | Its live document, subject to any navigation the test requests |
| The whole display | The desktop's graphics services | The remaining visible surfaces and their positions |
| A's old profile | A's former browser | None of its ephemeral test values |

How can a program enforce the boundaries in the table? If all four browser roles could write to one another's memory, calling them independent would depend on every one of them always using the right addresses. An operating system can make such an error detectable by the processor. That is where we begin.

## 2. How a processor separates two programs

A running program has instructions and data. A **thread** is an execution of those instructions, with a current instruction address, registers and a stack. A program can have many threads. All the threads of a typical browser process can reach the same heap. Stopping one thread leaves the other threads and the heap in existence.

When an instruction loads a byte, it supplies a **virtual address**. On this machine a processor unit called the **memory management unit**, or MMU, translates the address using tables established by privileged software. An entry describes a range of addresses, the physical memory behind that range and permissions such as whether an instruction may write there. A page is a unit of this translation. We will use 4 KiB pages in the worked examples.

Suppose both renderers execute a load at virtual address `0x401020`. The following numbers are invented to illustrate translation. Each row refers to an ordinary 4 KiB mapping.

| Running thread | Virtual page base | Physical page base | Byte actually read |
|---|---:|---:|---:|
| Renderer A | `0x401000` | `0x820000` | `0x820020` |
| Renderer B | `0x401000` | `0xB31000` | `0xB31020` |

The offset within the page is `0x20` in both cases. The two threads use different translations for the two programs. A store from A using that virtual address changes a byte in A's page. Even if A learns the number B passed to its own load instruction, it has learned no way to access B's byte.

It is equally possible to set up two translations that refer to the **same** physical page. A read-only page of program instructions can serve both renderers. A page containing a picture can be writable in its producer and readable in a consumer. The program designer must arrange that sharing and decide when the consumer may read a complete picture. Address translation alone cannot tell when painting has finished.

Genode calls the environment in which those addresses and access rights have meaning a **protection domain**, abbreviated PD. A PD has an address space and a set of references to operating system objects. Threads run in a PD. The term **component** usually means a program running in such a domain, with its threads, resources and service connections. We will use *process* for the familiar browser and renderer roles and name the PD whenever the distinction matters.

There is one more hardware requirement. A renderer must be unable to edit its own page tables arbitrarily or select another program's translations. The CPU provides privilege levels. Ordinary application instructions run with restricted privilege. A privileged part of the system can set up translations, handle exceptions and switch which thread runs. On the PC build those two levels are commonly called ring 3 and ring 0.

Most instructions in a JavaScript computation execute without entering the kernel. If the translation permits the load, hardware performs it. If the translation is absent or forbids the operation, the processor records the fault and transfers control to privileged software. We will return to the difference between these cases when we examine how the browser obtains RAM.

## 3. Which part of this system is the microkernel?

We now need software that can start a thread with restricted privilege, switch between threads, and respond when a thread needs something outside its address space. A **microkernel** keeps a small collection of these mechanisms privileged and provides means for separately protected programs to cooperate. A network driver and a file server can then run as programs with their own memory and specific access to devices or services.

Three names in the project describe different choices. **Genode** is the framework that defines components, their interfaces, how they request services and how their resources are assigned. **Sculpt** is an operating system assembled from Genode components. **Base-hw** is the Genode implementation that supplies its own kernel and runs directly on the processor presented to it. On the test machine QEMU and KVM presented that processor. The same architectural description applies to a supported physical board, although the device drivers and measurements may differ.

The special role of **core** explains a common source of confusion. Core supplies the basic facilities for creating protection domains, creating threads, obtaining memory and accessing hardware resources. On base-hw, core and the kernel are compiled into one privileged program and share an address space. A bug that compromises core can compromise the kernel. The two names distinguish responsibilities inside that trusted program. There is no extra microkernel beneath core in this build. The [base-hw chapter of Genode Foundations](https://genode.org/documentation/genode-foundations/26.05/under_the_hood/Execution_on_bare_hardware_%28base-hw%29.html) describes this arrangement explicitly.

| Part of the system | A decision or operation it performs in this build |
|---|---|
| Fleet application manager | Decides which of the two web slots should exist and chooses their resource limits. |
| A program called `init` | Creates and removes its children according to a configuration and connects approved services. |
| Core's resource services | Account for donated memory, supply a PD and prepare storage for its kernel objects. |
| Base-hw kernel | Resolves a protected reference during a call, changes a thread's runnable state and selects an execution context. |
| Processor | Enforces page permissions during a load or store and enters the exception handler when required. |

There is a useful consequence of combining core with the kernel. Suppose a new thread requires some bytes to record its machine state. Somebody has to find that memory and decide whose budget should pay for it. Core has both the physical-memory allocator and the accounts for its clients. It can obtain storage, map it into its own address space and ask the kernel to construct the object there. The manual puts the division succinctly, “the kernel does not perform any allocation.” Read this statement in the context of acquiring the storage for kernel objects. Kernel code still manages internal data structures and uses resources that core has supplied.

### How the first program starts

The general rule that a running program creates another program needs an initial case. The bootstrap code prepares the platform, enables address translation and starts core. In `repos/base-hw/src/bootstrap/init.cc` the last step is expressed by the short call `p.start_core(p.enable_mmu())`. The platform-specific work behind it includes preparing the execution environment in which core can run.

The early kernel path initializes the processors and constructs the core main thread. Core sets up its services and starts its initial child, conventionally called `init`. That child reads a configuration and constructs more children. A child can itself be another instance of `init`. Reusing the same program at several levels lets different parts of the system have different parents and different policies for creating and removing programs.

This is enough to ask a more precise question about our desktop. When we press the button for Web A, which already-running program has the authority to create it?

## 4. Who starts Web A?

A Genode **parent** provides the initial connection for a child and controls its lifetime and initial resources. A component can own several children. Following the parent of each child back to core yields a tree. A request to use a service can cross from one branch of the tree to another. For now we will draw only who created whom.

The following fragment omits many Sculpt components. The names `runtime`, `manager`, `shell` and `fleet` appear in the guest's own log labels. The `fleet` child runs a second copy of the init program within the runtime. The sibling named `manager` runs the JavaScript policy in V8.

```mermaid
flowchart TD
    C["Core and base-hw kernel"] --> I["Initial init"]
    I --> R["runtime"]
    R --> S["shell • Atlas or Tiles"]
    R --> M["manager • JavaScript policy"]
    R --> F["fleet • nested init"]
    F --> A["web_a_ui • browser"]
    F --> AR["web_a_render • renderer"]
    F --> B["web_b_ui • browser"]
    F --> BR["web_b_render • renderer"]
    style C fill:#e2e8ec,stroke:#52616b,color:#162634
    style F fill:#dcebe5,stroke:#4a7568,color:#16362d
```

*Figure 2. An arrow means “is the parent of.” The highlighted nested init owns the four processes. The JavaScript manager supplies its configuration.*

The manager decides that A should run. The nested init has the child-management code and the resource accounts needed to make that happen. We can follow their cooperation in a few functions.

The desktop supplies an operation to the manager. In `workspace/studio/fleet/manager.js`, `handle` checks the request's source before dispatching a desktop action. In `web-tabs.js`, `webAction` looks up the selected slot. Starting a new instance assigns a number called an **epoch**. The manager increases that number whenever it creates a new instance. A delayed message about the old A can still contain the name `web_a`. Its epoch identifies which A sent it.

The manager generates a new configuration for the full set of running applications. The two new children are descriptions at this point. No browser instruction has executed. The following pseudocode abbreviates the successful start of a previously stopped slot. It omits input validation, error handling and the other actions implemented by `webAction`.

```text
start a stopped slot with a requested address
    allocate a new epoch
    remember a pending navigation for the new instance
    add the instance to a proposed set of tabs
    generate the child descriptions for the proposed set
    publish that configuration to the nested init
    record the proposed set as the current request
    notify the desktop
```

How does a JavaScript function change the configuration of a separate program? The manager exposes a **ROM service**. A ROM service gives its reader read-only data. The producer can supply a new version and notify the reader. The name describes the access offered to the reader. The backing may be ordinary RAM. In this case the data is a text description of the children, generated while the system is running.

Follow `publishTabs` into `host('graph', 0, config)`. The native implementation in `services/include/agent.h` calls `Graph::publish`. That method stores the text and calls `session.trigger_update()` in `services/include/graph.h`. The nested init consumes the update and reconciles the children with the configuration. To restart A, the manager changes A's version and leaves B's version alone.

Publishing a configuration establishes a request. It takes additional work for both programs to start, for the browser to report its status and for a frame to arrive. Those are separately observable events. The distinction explains why the desktop has a state called *Starting*.

### From a child description to the first instruction

The parent needs the child's executable, a PD, CPU service access and a way to communicate with the child. A **session** is a particular connection to a service with resources and state of its own. The PD session serves as the child's memory and capability account. A CPU session supplies the means to create the initial thread. The parent obtains the binary through a ROM session.

The executable format used here is ELF. An ELF file describes which regions of the program are executable, which are read-only data and which need private writable storage. A **dataspace** is a Genode object designating a range of memory that can be attached to an address space. A **region map** records which range of a dataspace should appear at which virtual address, with which permissions.

These definitions explain a useful economy. The parent can attach the same read-only bytes to multiple children. Writable data needs independent backing if the children are to modify it privately. The loader allocates memory, copies initialized bytes and clears the remainder of the writable segment. An initially zero global variable thus has a place to live even when the file contains no bytes for its initial value.

There is a detail worth checking in the real code. For these dynamically linked programs the parent initially maps the **dynamic linker**, `ld.lib.so`. In `Child::_start_process` the argument passed to `_load_static_elf` is named `ldso_ds`. The first thread starts at that image's entry point. The linker in the child arranges the remaining executable and libraries. A trace of the parent alone will miss work that a reader might reasonably call “loading Chromium.”

One item remains unexplained. The child needs to call its parent and use sessions, even though it cannot directly load from the parent's memory. Genode gives the child a protected reference for making such calls. Understanding how that reference works will also explain why a renderer cannot give itself network access simply by asking for it.

## 5. How a child gets permission to call another program

Suppose a renderer knows the string `Nic`, the name of Genode's network interface service. We want the browser to be able to request a network connection. We have also decided that the renderer will request network operations through its browser. If knowing the service name were sufficient for making calls, the two programs would have exactly the same access.

Genode distinguishes **asking for a connection** from **having a reference with which to use it**. The child can ask its parent for a session by name. The parent applies a rule, often called a *route*. It may provide the service itself, refer the request to a particular child, pass the request to its own parent or decline it. A successful request yields a **capability** to a particular session object. The holder can invoke the operations of that object. After setup a client can call the server directly using the reference. Its parent need not forward each call. A parent may choose to provide an intermediary service when ongoing mediation is part of the policy.

A capability is a reference whose validity the system enforces. How does a new child get its first one? Its creator arranges a reference to the parent interface during startup. In the loader code the parent writes the initial parent information into the first writable segment. The child can now make a session request even before it holds a reference to any of the requested services.

Here is a simplified example of two local tables. Each row describes a reference in one protection domain. The numbers are illustrative.

| Domain | Local number | Referenced object |
|---|---:|---|
| Browser A | 17 | Browser A's GUI session |
| Browser A | 29 | A shared transport memory object |
| Renderer A | 17 | Its timer session |
| Renderer A | 41 | The same transport memory object that Browser A calls 29 |

If a program in the renderer sends the integer 17 in a message, the recipient has received an integer. If the renderer uses 17 as a local reference it reaches the timer object in its table. Neither action grants the renderer access to the browser's GUI session. To let the renderer use an existing object, the browser must transfer a reference through a mechanism that understands capabilities.

The base-hw code shows how this transfer works. Each PD has a tree of references to object identities. A kernel message has positions for capability arguments in addition to ordinary data. In `Thread::ipc_copy_msg` the kernel looks up each supplied reference in the sender's tree. It looks for a reference to the same identity in the receiving PD. In an ordinary user PD it can construct a reference using storage prepared for the receive operation if necessary. It gives the receiver the number that makes sense in the receiver's tree.

That explains both directions of the example. Different objects can have the same local number. One shared object can have two different numbers. Enforcing the association is what makes the reference useful. Merely guessing another process's number cannot produce its authority.

The framework calls this transfer **delegation**. A sender can retain its own access. A receiver may be able to delegate the reference further. Consequently, inspecting the routes at startup establishes what direct sessions are offered. Assessing all reachable authority also requires examining which references a server will pass on and what work it will perform for a client. A service that accepts an instruction to fetch a URL exercises some of its network authority on its caller's behalf.

### The connections in one browser pair

Our configuration gives both roles the same executable name, `web_browser`. A configuration field selects which role the executable will run. Their service connections differ. The builder `tool/stage-web-tabs` starts with the route descriptions in `split_browser/pack.py` and specializes them for the desktop.

| Connection | Browser A | Renderer A | Purpose |
|---|---|---|---|
| PD, CPU, RM, LOG, Timer, Rtc | Available | Available | Memory and threads, region maps, logging, timers and the real-time clock |
| ROM | Selected objects | Selected objects | Program files, configuration, fonts and engine data |
| Nic | Outbound route | No direct route | Browser networking |
| Gui | Available | No direct route | The visible view, its input and framebuffer |
| Transport | Provides the service | Requests it from Browser A | The channel connecting this pair |
| Report labelled `control` | Available | No direct route | Browser state and navigation requests exchanged with the manager |

The diagram shows selected service requests. Each arrow goes from client to provider. For instance, the renderer asks the browser for Transport. Once that channel exists, data can flow in both directions.

```mermaid
flowchart LR
    S["Desktop shell"] -->|desktop| M["Manager"]
    A["Browser A"] -->|control| M
    X["Renderer A"] -->|Transport| A
    A -->|Gui| G["GUI service"]
    A -->|Nic| N["Outbound network"]
    B["Browser B"] -->|control| M
    Y["Renderer B"] -->|Transport| B
    B -->|Gui| G
    B -->|Nic| N
    style M fill:#dcebe5,stroke:#4a7568,color:#16362d
```

*Figure 3. The two renderers have different Transport providers. The two browsers can reach the same upstream services through separate sessions. The arrows omit the parents involved in establishing those sessions.*

The diagram helps explain two separate observations. B can reach the same site because B has its own network connection. B can fail to find the marker stored by A because each browser creates a private browser context. The kernel mediates access to the underlying components and objects. Chromium supplies the semantics of cookies and web storage. If the two browsers were deliberately connected to the same profile store, having distinct PDs alone would give us no reason to expect the marker to be absent.

## 6. What happens when the browser calls the manager?

We know how the browser acquires a reference. To see how it uses one, follow the exchange that delivers an address to the browser. The upper address field in Figure 1 belongs to the local shell. Pressing Enter there sends a desktop request to the manager. The manager records one pending navigation for the selected live tab. The browser periodically reports what it is displaying and receives a command in response.

That last sentence describes the behavior of this particular client. Genode also supports notifications. The **browser** in this build polls. The implementation schedules an exchange after six nominal Chromium frame intervals have passed. It takes separate turns to submit and retrieve a report. At a nominal 60 frames per second six intervals correspond to 100 milliseconds. That is a calculation from the program, not a measured latency. The actual delay depends on when the click arrives, whether the frame loop runs promptly and whether a request is already pending.

### What travels in memory and what travels in a call

The program uses Genode's `Report` session interface. At setup the browser requests a dataspace capability and attaches the dataspace locally. It now has a range of virtual addresses through which it can write bytes that the manager's session handler can read. The implementation supplies 16 × 4,096 bytes, or 64 KiB, for this channel. An application message need not fill that area.

Suppose the browser reports that it has finished loading. Its actual record also contains such fields as the epoch, current address and whether Back and Forward are available. For this discussion we can omit the other fields. The following is an illustrative message, followed by a possible response.

```json
{"op":"browser","epoch":5,"http":200,"loading":false,"frame":true}
```

```json
{"action":"navigate","url":"https://genode.org/"}
```

The browser copies the status into the shared memory and calls `submit(length)`. The argument is the byte count. The bytes are already available in the shared dataspace. On the receiving side the session checks that it is idle and that the length fits the buffer. It copies the bytes into its own string and records a token. This copy lets the receiver process the request later without rereading a buffer the caller can modify.

The session implementation then schedules local work and returns from `submit`. Its return type is `void`. The operation has no field in which it could return the URL above. The browser obtains the response by making a subsequent call. This is a particularly useful way to distinguish **completion of an operating system call** from **completion of the application operation**.

| Session state | What has happened | What causes the next transition |
|---|---|---|
| `IDLE` | The shared area is available for a new report. | A valid `submit` copies a request and schedules local work. |
| `PENDING` | The service owns a private copy. | The local signal handler dispatches the request. |
| `RUNNING` | The handler has invoked the application. | The application supplies a response through `finish`. |
| `READY` | A response is available in server storage. | `obtain_response` copies it to the shared area and returns its length. The session becomes idle. |

If the client polls before the response is ready, it receives a length of zero. The browser retains its waiting state and tries again. In `tabReport` the manager checks the routed source label and the current epoch, records the reported state, takes the pending command and clears that slot. The browser parses the response and checks the requested URL before navigating. A new HTTP request depends on the outbound connection available to the browser. Chromium can then give the renderer document data through their transport. The renderer computes styles, lays out the page and paints it. This work can continue after the exchange with the manager has finished. A command leaving the pending slot proves only that the manager supplied it. The HTTP status and a new frame are later observations.

The address displayed by this prototype has an additional limitation. Before reporting a web address, the browser removes its query and fragment. An address such as `https://www.amazon.com/s?k=notebook` may appear as `https://www.amazon.com/s`. The displayed value does not suffice to recreate the search. This is an intentional reduction in what the report carries and a real constraint on using the field as a general-purpose address editor.

### Follow one synchronous call down to the processor

A **remote procedure call**, or RPC, is an invocation in which code in another component executes the requested method. *Remote* here means across an address-space boundary on the same computer. A **system call** is a request from a thread to the kernel. One RPC can involve several system calls across the client and server. An **entrypoint** is a thread and dispatch mechanism that can receive such calls for server objects. The kernel moves the request between the two programs and controls which threads can run. Genode calls the underlying message transfer **interprocess communication** (IPC). The code that interprets a method such as `submit` belongs to the server.

The client method in `repos/os/include/report_session/client.h` is remarkably short. Its essential expression is `call<Rpc_submit>(length)`. The framework's typed client code puts the operation and its arguments into a message. In the following trace the session is established, the request is valid, there is room to receive any returned capabilities and the server is waiting. This is a source-level reconstruction. The saved browser log records the events around this exchange without tracing each processor entry.

1. **Prepare the call.** In `Genode::ipc_call` the client copies the outgoing message into a per-thread memory area called the user-level thread control block, or UTCB. Both the client-side library and the kernel have access to it. Its purpose here is to hold the small kernel message. The 64 KiB Report dataspace is a different object.
2. **Enter privileged execution.** The library calls `Kernel::rpc_call` with the destination's local capability number and the number of capability arguments it can receive in the reply. The x86-64 interface in this checkout places arguments in registers and executes `int $0x80`. The interrupt vector and the code installed to handle it belong to the guest kernel. The number alone says nothing about the calling convention of another OS.
3. **Identify the operation.** In the x86-64 implementation, `Thread::exception` recognizes a supervisor call and invokes `_call`. That dispatches to `_call_rpc_call`. A page fault and an external interrupt enter different branches of the same exception handler.
4. **Resolve the destination.** The kernel consults the calling PD's capability tree. It finds the destination thread associated with the reference and the destination-side identity for dispatch. A server thread can serve more than one object. Identifying the thread alone would leave the server unable to choose which session's state to use.
5. **Deliver the request.** `Ipc_node::send` enqueues the caller. Since our receiver is waiting, the kernel copies the message to it, translates any capability arguments and makes the receiver eligible to run. The client's thread enters `AWAITS_IPC`. Its next application instruction cannot run until the call completes.
6. **Run the method.** The scheduler selects an execution context. When the server runs, its entrypoint selects the target object and calls the method. For our valid report the method copies the text and schedules the work described above.
7. **Reply.** The server can reply and wait for another request in one kernel invocation. `Ipc_node::reply` takes the client at the head of the queue, copies the reply and completes the client's outgoing call. When the client resumes, `ipc_call` copies the reply out of its UTCB and returns to the typed client.

What if the server was still handling another client at step 5? The incoming request remains queued. When the server next waits, `Ipc_node::wait` checks the head of its queue. It can accept a request that arrived earlier. A caller waiting on another program therefore depends on the server's queue and how long the current method takes. That delay can greatly exceed the time spent executing the kernel instructions themselves.

```mermaid
sequenceDiagram
    participant B as Browser
    participant K as Kernel
    participant E as Report entrypoint
    participant J as Manager code
    B->>B: Write status to shared area
    B->>K: Call submit with length
    K->>E: Deliver request
    E->>E: Copy bytes and queue local work
    E-->>K: Reply to submit
    K-->>B: Caller can resume
    E->>J: Dispatch saved request
    J-->>E: Store the navigation command
    B->>K: Call obtain_response
    K->>E: Deliver request
    E->>E: Write command to shared area
    E-->>K: Reply with length
    K-->>B: Return length
    B->>B: Read and validate command
```

*Figure 4. One possible ordering when the answer is ready by the first poll. The two right-hand participants are code in the same manager component. The diagram separates their responsibilities. It does not posit two more processes.*

The complete exchange now has three distinct forms of communication. A **synchronous call** requests a particular operation and waits for its return. **Shared memory** makes a range of bytes accessible in both domains. An **asynchronous notification**, called a signal, tells an execution context that work is available. The particular `local_submit` in the service schedules work locally. It need not send an extra cross-domain message. The same distinction between notification and payload appears in the kernel's device and page-fault paths.

## 7. Which thread runs next?

Knowing that a browser thread is waiting tells us what it cannot do. It does not tell us what either processor is doing. One processor might execute the entrypoint serving the call. A second might execute the renderer of B. A third possibility on a busy host is that the virtual processor itself is waiting for Linux to schedule it.

The central base-hw routine to read is `Kernel::Main::_handle_kernel_entry`. It runs when a system call, fault or interrupt has brought the processor into the kernel. The following pseudocode abbreviates the usual case of live contexts. It leaves out initial startup, a deleted current context and the error path.

```text
enter with the interrupted register state
    under the kernel mutex
        identify this CPU and its current execution context
        handle the exception, interrupt or call
        update this CPU's scheduler
        if a different live context was selected
            save the former context's register state
        remember which context to load
    release the kernel mutex
    restore the chosen state and continue execution
```

Two consequences follow from this order. First, a kernel entry can return to the thread that just entered it. Counting every entry as a switch to another thread overstates the number of switches. Second, the mutex protects a portion of privileged processing shared by the CPUs. It is released before returning to the chosen thread. Application code can run in parallel on two processors while simultaneous entries into that critical section must take turns.

### How the scheduler measures service

A program waiting for input needs little processor time until input arrives. A renderer may be able to use every cycle it is given. We want the former to respond promptly and the latter to make sustained progress. To separate those two goals, the base-hw scheduler uses **virtual time**, an accounting value that advances as CPU service is consumed. A context with less accumulated service can be chosen before one that has already run for longer.

In this checkout each CPU schedules groups of contexts. Selection considers the groups' virtual times and the contexts within the chosen group. A group's **weight** controls how quickly its virtual time advances with execution. A temporary shift called **warp** gives a ready context a preference for latency-sensitive work. The implementation also limits how long that preference can apply. The table comes from `Kernel::Scheduler` in this revision.

| Group | Weight | Configured shift in microseconds |
|---|---:|---:|
| Driver | 10 | 4,500 |
| Multimedia | 5 | 4,000 |
| Application | 5 | 2,000 |
| Background | 1 | 0 |

Here is a calculation that isolates the effect of weight. Ignore the shift and suppose only the application and background groups on one CPU remain busy. In the group accounting code, 5,000 elapsed ticks for the application group advance its virtual time by 1,000. A thousand ticks for the background group advance its virtual time by the same amount. Their long-run weighted share in this simplified case is therefore five to one. The table alone cannot tell us the time to paint a web page. It lists group settings. It supplies neither the runnable set nor a measurement of a particular thread's group.

The scheduler also needs a rule for a thread that has slept for a long time. If that thread were to keep all the virtual time it missed, it could keep winning selection long after it woke. The ready-context code raises an old context time to the group's current minimum when appropriate. The group code accounts separately for an idle group becoming active. The configured shift then gives a preference whose duration is limited by execution since readiness.

### The cost of waiting for another component

Suppose the caller is eligible to run, asks a server for a short operation and blocks. Progress now depends on the server. In base-hw a calling thread can help the destination run using its scheduling context. `Cpu_context::_helping_possible` in the inspected source requires the two contexts to be associated with the same CPU. A cross-CPU call does not get that same scheduling arrangement.

The implementation distinguishes the context whose scheduling time is being consumed from the context actually executing. In `Scheduler::_update_time` the execution counter of the helping destination advances, while the current scheduling context's virtual time and group accounting advance. The two questions “whose code ran?” and “whose scheduling opportunity paid for it?” can therefore have different answers.

This matters when interpreting traces of a slow desktop. The duration between two log lines can include a queue, waiting for a service, work executed on the caller's behalf, waiting on a different CPU, or time during which KVM did not run a guest CPU. Deciding which contribution dominates requires timestamps at the relevant boundaries. Two CPU cores make some parallel execution possible. They cannot reduce every one of these delays by half.

### What a device interrupt delivers

An external interrupt is another reason to enter the kernel. A device requires attention while a thread is doing something else. For an interrupt assigned to a user driver, `User_irq::occurred` submits a signal to the registered context and disables the interrupt until the driver protocol permits it to be enabled again. The driver can then service the device, process available data and acknowledge the interrupt.

The notification does not contain a browser click. A signal context can accumulate submissions while waiting for acknowledgement. The receiver must consult the source of the actual data. The difference is observable when a mouse moves several times before its handler runs. Counting wakeups alone cannot reconstruct the pointer’s path. A driver must obtain the device data, input services must route the resulting events, and the selected client must consume input from its GUI session. A press in the local address field goes to the shell. A press inside the page goes through the browser's input conversion to Chromium. Those choices depend on the window layout and input policy maintained outside the kernel.

The browser now has threads that the scheduler can run and service connections the threads can use. Each thread also needs storage for its stack, and the threads share the program’s data. To explain the limits seen in our test, we must distinguish several different meanings of *memory*.

## 8. When does a byte of memory cost RAM?

The renderer asks for space in which to put objects of widely varying sizes. Sometimes the allocator needs a large, aligned range of addresses because its algorithms use the address of an object to find metadata. The program may populate only a small part of that range. Paying for every byte at the moment the range is selected would make the choice of address layout expensive.

We can separate four events. A program can reserve a range of virtual addresses, obtain RAM from core, arrange for a portion of that RAM to appear at an address and execute an instruction that accesses it. Their order depends on the allocator. The distinction becomes visible in a program that reserves a large range and then modifies only one byte.

| Question | Evidence that answers it |
|---|---|
| How much address space did the allocator set aside? | The size of the reservation in its region map |
| How much RAM has the PD been charged? | The PD's usage counters, including more than just the data being studied |
| Which translations exist, and were they recently used? | Page tables and, on supported hardware, carefully sampled access and dirty bits |
| Which objects are still useful to the application? | Information from the owner, such as the V8 heap or the native allocator |

A **quota** limits how much of a resource the component can use. A **charge** is an amount accounted to it. A **live object** is an object still required by the program under the definition used by its allocator or garbage collector. One partly occupied allocation can contain a small amount of live data and still be fully charged. Moreover, QEMU runs on a host with its own virtual-memory accounting. A resident page in the host's QEMU process is yet another observation.

### The ordinary RAM path

A request for a RAM dataspace obtains backing from core. Before handing fresh memory to the client, the ordinary base-hw path clears it. This prevents the new client from observing data left by a previous owner. In `Ram_dataspace_factory::_clear_ds`, core maps the physical memory into its own address space, clears it and removes the temporary mapping. This revision limits an individual clearing step to 128 MiB to bound the page-table space used by the temporary mapping.

The processor has already written to the physical memory when it clears it. The browser may still have issued no store of its own. If a profiler examines the translations of the renderer, it is examining a different set of page-table entries from those used by core. Counting the bytes cleared by core and counting the bytes touched through application mappings answer different questions.

When the client attaches the dataspace, the mapping description includes the permitted access and the offset within the object. A region map may itself supply a dataspace. Attaching such a dataspace reserves a portion of the outer address space whose contents depend on the inner map. The inner map may contain holes. This gives the program control over when to supply backing for each part.

### A worked allocation from the Chromium port

The Chromium allocator named PartitionAlloc organizes part of its memory into regions called superpages. In `blink/pool/pool.cc` our port sets aside a pool with a 512 MiB usable range and a 2 MiB superpage size. The outer reservation is larger to ensure alignment. In the `BLINK_WINDOW_POOL` build selected by the split browser, a unit of backing is one quarter of a superpage, or 512 KiB. The program attaches individual 4 KiB pages from those units.

Take an empty pool. Ask for the pages numbered 0, 1 and then 128 to become accessible, in that order. Page numbers are relative to the aligned pool base. The calculation covers just this pool's backing objects and excludes metadata. It follows the source and is not a claim about which pages a particular website accessed.

| Newly accessible page | Backing object and byte offset | Total bytes made accessible | Total backing obtained |
|---|---|---:|---:|
| 0 | First object, offset 0 | 4 KiB | 512 KiB |
| 1 | First object, offset 4,096 | 8 KiB | 512 KiB |
| 128 | Second object, offset 0 | 12 KiB | 1 MiB |

The reason for the jump at page 128 is that `524288 / 4096 = 128`. To make the first page accessible, the program obtains a fresh backing object. For the second it reuses the same object. For page 128 it must obtain a second object even though most pages in the first object have no attachment. The code keeps an array of backing capabilities and a separate bitmap for attached pages.

```text
make page p accessible in this pool
    object index = integer quotient of p divided by 128
    page within object = remainder of p divided by 128
    if the indexed object has no backing
        obtain 512 KiB of RAM from the PD
    attach 4 KiB of that object at the requested page
    record the attachment after success
```

Smaller units would reduce the unused backing in this example. They also increase the number of live objects when the pool fills. Covering a dense 512 MiB pool with 512 KiB objects takes 1,024 backing objects. Using 4 KiB objects would require 131,072 for the same coverage. Each retained dataspace needs a reference. The region map needs memory to describe its attachments as well. Choosing a unit is a decision about several finite resources at once.

The source separates this explicit operation from a hardware page fault. When Chromium requests access through the pool interface, our code can allocate a chunk before the page's first machine load. Sparse backing is useful even when a program makes the decision explicitly.

### What a fault can do

Suppose instead a thread executes a store and the current hardware translation cannot satisfy it. On x86-64, `Thread::exception` dispatches a page fault to `_mmu_exception`. The kernel records the failing address, kind of access and instruction pointer. It signals the thread's registered **pager**, the code responsible for trying to resolve the fault. The interrupted application cannot simply continue past the instruction with a fabricated result.

Core's pager consults the region managers. If they can supply a mapping, it derives the permitted access, installs the mapping into the appropriate domain and reports the resolution. The instruction can be retried. A region with a delegated fault handler can require another component to supply backing. An access with no valid resolution can remain unresolved and appear in fault reporting. A fault on its own grants no right to obtain new RAM or write to read-only data.

```mermaid
flowchart TD
    A["Program attempts a memory access"] --> B{"Translation permits access?"}
    B -->|Yes| C["CPU completes access"]
    B -->|No| D["Kernel records fault and notifies pager"]
    D --> E{"Region manager can supply a mapping?"}
    E -->|Yes| F["Install translation with permitted rights"]
    F --> G["Resume and retry the instruction"]
    E -->|No| H["Consult a registered fault handler or report an unresolved fault"]
    H -->|Backing supplied| F
    style D fill:#e2e8ec,stroke:#52616b,color:#162634
```

*Figure 5. One access can lead to a translation change without allocating a new data page. The required physical page may already exist.*

A separate lab experiment in GENODE-057 demonstrates a policy implemented above this interface. Its service can map a shared read-only page of zeros for the first read from a hole. A later write to that page faults because the mapping is read-only. The handler can supply private writable backing and let the instruction retry. This allows many reads of initial zeros with little private backing. It adds fault handling, mapping changes, bookkeeping and a requirement that the handler can run even while the original thread is stopped.

The distinction matters when reading a memory graph for the browser. The ordinary RAM service, the explicit PartitionAlloc pool and the experimental zero-page service implement different policies. A single percentage labelled *used memory* cannot tell which policy a particular region used.

## 9. Why a renderer with RAM quota left asked for four more capabilities

We can now interpret an actual resource request. In one signed-out guest trial we searched Amazon, opened a product and followed a YouTube result. During the watch-page test, the nested init and the renderer reported the following two records. They come from `sources/cap-limit.txt` in GENODE-064.

```text
[init -> runtime -> fleet] child "web_a_render" requests resources: cap_quota=4
[init -> runtime -> fleet -> web_a_render] Web PD sampled peaks ram=748761088 caps=1345 limits=1605225480/1345
```

The renderer had reached a sampled peak of 748,761,088 bytes, about 714 MiB. The reported RAM limit was over 1.6 billion bytes. The second counter counts **slots**. A reference to an object consumes a slot in the component’s capability space. It had reached 1,345, and the effective limit in that sample was also 1,345. The request names the missing resource explicitly. It asks for an increase of four capability slots.

At startup each member of that pair had been assigned 2,048 slots. Why did a limit of 1,345 appear? Resource assignment continues after startup. A client establishing a session can transfer part of its budget to the service that must maintain the session. The client then has less available locally. One such transfer can be calculated directly in our pool constructor.

```text
number of superpages       = 512 MiB / 2 MiB = 256
metadata blocks budgeted   = 2 × 256         = 512
region-map RAM transferred = 512 × 8 KiB     = 4 MiB
capability quota transferred                 = 512 slots
```

The pool requests this upgrade before allocator operations take locks. It provides a budget for metadata. The region manager obtains slabs as needed. The formula explains a 512-slot transfer. Subtracting it from 2,048 gives 1,536. That still leaves 191 slots between the remainder and the observed limit. A breakdown of every transfer would need more records. This subtraction alone cannot identify the objects or services responsible for those 191 slots.

### Move a fixed allowance, then examine the result

The earlier browser component had reached a sampled peak of 370 capabilities against an observed allowance of 1,371. We moved 512 slots from the browser to the renderer. That amount matched the known region-map transfer and fit within the observed browser headroom. Increasing the total allocation would have competed with other programs for resources held by the parent.

| Resource in a pair | Browser before | Renderer before | Browser after | Renderer after |
|---|---:|---:|---:|---:|
| Configured RAM | 512 MiB | 1,536 MiB | 512 MiB | 1,536 MiB |
| Configured capability slots | 2,048 | 2,048 | 1,536 | 2,560 |
| Sampled capability peak | 370 | 1,345 | 414 | 1,520 |
| Effective limit in the selected records | 1,371 | 1,345 | 859 | 1,829 |

The revised renderer exceeded its former ceiling by 175 slots. No web child requested an additional quota in the replay. The earlier shortage was real. The player still showed 0:00 of a 27:38 talk after 42 seconds. If the hypothesis was that this shortage alone prevented playback, the replay did not support it.

The code that generated the counters is short enough to describe exactly. `Pd_sample` samples immediately, then requests a periodic timer at one-second intervals. It retains the maximum observed RAM and the maximum observed capability count separately. When either increases it logs both maxima and the limits at that instant. A line can therefore combine a RAM maximum from an earlier moment with a new capability maximum. A short peak between samples may be absent entirely. In the revised run the two components' sampled RAM maxima were 341.82 MiB and 687.55 MiB. Adding them gives an upper bound on the sum of their *sampled* usage in this interval, without establishing an instantaneous total or a physical working set.

### A third limit in the same trace

The Chromium transport shares memory between the browser and the renderer. The browser tracks outstanding grants, including references being transferred. To bound retention, the broker limits the bytes that may be outstanding at one time. The replay recorded the first denial while the browser was visiting Amazon.

```text
Web grants live=133828608 requested=2097152 limit=134217728
```

The requested 2 MiB would have put the total 1,708,032 bytes above the broker's 128 MiB ceiling. Those numbers describe a particular sharing protocol. The browser could have plenty of RAM and capability quota available while the broker refused that request. The broker limit and the 128 MiB maximum step used by core when clearing fresh memory happen to have the same numeric value. They are unrelated checks.

The saved trace contains ten such denials, all during the shopping sequence before the first YouTube navigation. They are evidence about transport pressure. Assigning them as the cause of the later playback failure would require a demonstrated connection between those requests and the media pipeline. A local ten-second silent VP8 clip completed in the guest with 240 frames reported and one drop. It establishes that at least one media path ran to completion. It leaves codec selection, streaming, buffering and audio for separate tests.

## 10. How the picture reaches the screen

It is time to follow a successful interaction in full. The user opens Web B while Web A is visible next to the drawing program Sketch. The layout changes from two columns to three. The window manager has to give A less space, the browser has to adjust its view, and the page must have a chance to lay itself out again.

The **window manager** decides which rectangle belongs to a view. A **compositor** combines the visible portions of views to produce the displayed image. The browser owns a GUI session. Its renderer produces web content through the Chromium machinery. Only the browser side of our pair has the direct GUI connection through which it presents the result.

![Sketch on the left, Web A at 632 by 1023 pixels in the middle, and Web B at 633 by 1023 pixels on the right. Both pages have switched to one column.](_assets/genode-hw-narrow.png)

*Figure 6. The size at the bottom of each page is drawn by JavaScript in the page. The address field above each page belongs to the shell. The guest is using Tiles, the tiling layout of the local desktop.*

A window can look smaller because its edges have been clipped, because a compositor has scaled its picture, or because its document now has fewer pixels available for layout. To distinguish these possibilities we gave the page two columns of test results and one explicit CSS rule. Two 320-pixel cards, a 12-pixel gap and two 52-pixel margins take 756 pixels. Below that width the document switches to one column. The program reports the layout width, height and computed grid column count.

### Where a size change can go wrong

A GUI notification and Chromium's browser loop can run on different threads. The Genode entrypoint records the requested area in an atomic value. The browser's UI thread reads that value when draining input. That thread owns replacement of the framebuffer attachment and delivery of frames into it. Keeping both operations on one thread prevents the entrypoint from replacing the mapping underneath a copy.

The browser then passes a resize event to Chromium. Its input handler advances a **capture generation**, releases the previous frame consumer and sets new bounds on the existing web contents. Chromium computes a new layout and its graphics subsystem, Viz, delivers frames for the updated view. A generation identifies a run of the capture mechanism. The Fleet epoch identifies an instance of the tab. These numbers have independent lifetimes.

During a resize the requested buffer can already be the right size while the first frame is still unsuitable. The repaired browser records the mismatch before waiting for another frame.

```text
Web waiting for 632x1023, visible 632x679 coded 632x1023
```

The coded size describes the buffer. The visible rectangle describes the valid content. Notice what happens if we scale the previous 952 × 1023 content to the new width while preserving its proportions.

```text
scaled height = 1023 × 632 / 952 ≈ 679.13 pixels
```

This calculation predicts the observed 679 rows to the nearest pixel. It explains why a check of the coded width and height passed while the page did not yet fill the window. The numbers are consistent with fitting the previous layout into a new buffer during the transition. They do not prove that every short frame has this cause.

The repair waits for a frame whose visible dimensions match while the new capture is still waiting for its first full frame. The ordinary checks for dimensions, destination size and row stride still run before copying. A stride is the distance in bytes from the start of one source row to the next. It may exceed the number of bytes occupied by the visible pixels. The browser copies each row to its mapped GUI framebuffer and calls `refresh` for the affected rectangle.

At four bytes per pixel, a packed 632 × 1023 image contains 2,586,144 bytes. A 1918 × 1031 image contains 7,909,832 bytes. These are the bytes in one full visible image. They exclude the other buffers Chromium can retain. They also explain why a shared framebuffer is useful even in a path that still performs a copy. The GUI service can see the written bytes without receiving a separate RPC for each row.

### Prove that the document actually changed

The test joined three observations for each transition. It read the client's requested rectangle from the shell log, looked for a content frame of that size and waited for the page to report its dimensions and grid layout. The records below reproduce the measured values for Web A.

| Operation | Client area | CSS columns | Bytes in a packed image |
|---|---:|---:|---:|
| Start A beside Sketch | 952 × 1023 | 2 | 3,895,584 |
| Add B | 632 × 1023 | 1 | 2,586,144 |
| Close B | 952 × 1023 | 2 | 3,895,584 |
| Expand A in Tiles | 1918 × 1031 | 2 | 7,909,832 |
| Return to floating Atlas | 960 × 640 | 2 | 2,457,600 |

The server recorded one request for the initial `/seed` document in the resize trial. The nested init reported child IDs 9 and 10 for A both when the two tabs were tiled and after A was restored. Together, these observations establish that the live page changed layout without fetching a new main document or replacing the two components. A website with a large fixed minimum width could still scroll horizontally after a correct resize. The controlled page gives the experiment a known expected result.

## 11. What survived the restart?

Return to the experiment in Figure 1. There are three different statements we might want to make about Web B. Its two operating system components continued to exist. Its browser continued to respond. Its stored values survived a particular instant in time. Each statement requires a different observation.

The trial used a small HTTP server with three paths. All three share the same origin. For these HTTP URLs the origin consists of the scheme, host and port. The path is excluded. The page at `/seed` writes markers and checks that they are present. The page at `/read` expects the values without first writing them. The page at `/empty` expects absence. In particular the script cookie is set with `Path=/`, so changing from one test path to another does not hide that cookie.

The page also tests an HTTP-only cookie by asking the server whether the cookie arrived, and checks that JavaScript cannot read it directly. A second HTTP server listens on a different port. Both cross-origin requests reach that server. One response includes an access-control header permitting the read and the other omits it. The page can read the first and observes a failure for the second. This is a useful demonstration of how Chromium's cross-origin resource sharing policy, CORS, differs from the Genode route to the network. The network delivered both requests. The browser decided what the script could read.

### Distinguish the identities

A pair consists of two children of the nested init. Its report supplies a version and an ID for each child. Fleet puts the epoch into the version field. The ID identifies a particular child in this init's report. The two small numbers that the browser prints as `pid=1` and `renderer pid=2` are fixed role identifiers reused in each pair. They cannot distinguish A from B.

In the restart trial the manager first created A at epoch 1 and B at epoch 2. It then restarted A at epoch 3. Here are the two reports reduced to four rows.

| Child | Version before | ID before | Version after | ID after |
|---|---:|---:|---:|---:|
| `web_a_ui` | 1 | 1 | 3 | 5 |
| `web_a_render` | 1 | 2 | 3 | 6 |
| `web_b_ui` | 2 | 3 | 2 | 3 |
| `web_b_render` | 2 | 4 | 2 | 4 |

The A pair was replaced. The new A passed the empty-profile check. The B pair kept its identities and answered further requests. After A was stopped entirely, the test reloaded B's read page successfully. The test then installed and started the local Tasks application and added a task. This gives an additional observation of working desktop services outside the web pair.

The IDs differ from those in the resize experiment because that experiment started another pair later. An epoch, an init child ID, a Chromium role number, a capture generation and a local capability number each answer a different question. An event trace that labels all five as *ID* would be hard to interpret.

### An experiment that can pass after losing data

To check the stronger statement about stored values we have to look at the order of operations in `28-accept.py`. The following is the relevant part of the recorded test, abbreviated to the page modes.

```text
A starts on seed and navigates to read
B starts on empty
B navigates to seed
A restarts on empty
B reloads seed
B navigates to read
A stops
B reloads read
```

Imagine clearing B's storage at the instant A is restarted while leaving both of B's processes running. What result would the next check give? Reloading `/seed` writes the markers again. The later `/read` can pass in either case. The check establishes useful behavior, including a non-writing read across the later stop, but it cannot discriminate between preservation and re-creation across the earlier restart.

A more informative trial would first write a distinct value in B and navigate B to the read-only test. Then restart A, reload B's read-only test and compare the returned value to the one recorded by the external test harness. The read page must never receive a server instruction to recreate the marker. As a control, clearing the marker deliberately should make the test fail. This is a proposed follow-up. The original guest run established the identity and responsiveness results in the table.

There are limits to the security conclusion as well. The two slots are independent browser pairs. This port sets `--no-sandbox`, limits each browser to one renderer process and disables Site Isolation trials. Different documents and frames within one pair can share a renderer. A missing JavaScript binding is a useful check of an interface. It cannot establish what every program executing inside a compromised renderer could do through existing service connections. The experiment used public pages and temporary profiles. It supplies no basis for entrusting real credentials to this build.

## 12. What changes if we replace the kernel?

The most direct way to separate the Genode design from the base-hw implementation is to ask which of our observations should be possible in another system. The framework can describe a parent, a session or a protected reference without specifying the processor instruction that implements a call. The instruction `int $0x80`, the particular scheduling groups and the placement of core in the privileged address space belong to the implementation we inspected.

Our lab has three useful comparisons. Earlier Sculpt images ran Genode on seL4, a separately developed microkernel. In that arrangement Genode core runs as a user-level program with extensive authority over the resources supplied by seL4. The next two experiments used Linux in distinct ways. One kept Genode's component interfaces. The other implemented the application-facing behavior using native Linux processes and windows.

| Experiment | What applications use | Who supplies process isolation and scheduling? | What can be learned |
|---|---|---|---|
| GENODE-064 under KVM | Genode sessions and native base-hw components | Guest base-hw on virtual CPUs, with host scheduling beneath it | The browser pair, capability accounting and live GUI behavior studied here |
| Genode on seL4 | Genode component interfaces backed by seL4 primitives | The separate seL4 kernel in the guest | Which assumptions depend on the selected Genode kernel backend |
| GENODE-065 on Linux | Genode services and RPC with components running as Linux processes | Linux | How the desktop behaves with a different mapping implementation and host observability tools |
| GENODE-066 native Linux windows | The Fleet application interface and a native window host | Linux and the host's process design | How much application and rendering code can run without Genode services |

The comparison is architectural. These runs used different workloads and cannot rank kernel performance. In particular the two Linux reports concern Fleet applications. They do not establish that the isolated web pairs described here ran unchanged in both environments.

The Linux port gives us a useful test of the explanation of memory. A component can keep requesting the same logical regions while the underlying implementation consumes Linux file descriptors to represent them. A working Genode interface can encounter a new limit supplied by the host. Diagnosing that limit begins by identifying which object is being created and which layer accounts for it.

## 13. Read a trace from the outside in

An exercise brings the separate mechanisms together. Suppose the shell still says *Starting*. It is tempting to ask what the kernel is waiting for. At least four earlier questions have concrete answers that narrow the investigation.

1. **Did the manager request the instance?** Look for the slot and epoch in the manager's start event. Check that the label belongs to the intended desktop command source.
2. **What did init actually create?** Look for both child names and compare their versions. If one never appears, inspect the configuration, binary, service routes and parent budgets before considering page layout.
3. **Can the browser report to the manager?** Check the control session and epoch, then distinguish a response received from a navigation committed. An earlier comparison executable could draw its own toolbar and load a site while the new shell waited indefinitely for a status report that executable never sent.
4. **Did the right pixels arrive?** Compare the requested area, visible frame and reported page size. A good HTTP response and a full coded buffer still permit the 679-row problem in Figure 6's resize sequence.

The first few events of the archived trial show how much a short trace can tell us. The following selection omits intervening lines and preserves the order of the retained events.

```text
[init -> runtime -> manager] Web web_a start epoch=1
[init -> runtime -> fleet -> web_a_render] Content native endpoint pid=2
[init -> runtime -> fleet -> web_a_ui] Content native endpoint pid=1
[init -> runtime -> shell] DESK mounted fleet/web_a id=2
[init -> runtime -> fleet -> web_a_ui] Web split browser pid=1 renderer pid=2 status=200
[init -> runtime -> fleet -> web_a_ui] web_browser content frame 960x640 generation=2
```

Notice that the renderer announced its endpoint first. Its service dependency on the browser does not force these two startup messages to be printed in browser-first order. A GUI view also appeared before the successful document status. If we measured from the first event to the mount, we would have measured the time to acquire a view. A person waiting to read the page needs a later event. A person waiting to type into the page needs an input test as well.

The same reasoning shows where JavaScript can participate in the operating system. A JavaScript program already chooses a set of children, assigns versions, generates a configuration and routes application-level actions. Native code exports a narrowly defined service to that program. Init establishes the connections and core accounts for the resources. The CPU checks the translations and the kernel resolves protected object references. A change to the JavaScript policy can alter which applications exist without changing the processor's rules for access to memory.

We began by asking which parts of two browsers should be independent. The experiment gives a precise answer. The two live instances have separate lifetimes and separate browser contexts. They share desktop services, physical processors and deliberately selected memory. The program that decides to restart a browser, the parent that replaces it, the kernel that controls its execution and the code that remembers a cookie all act on different state. To explain the behavior of the desktop, follow the state that the particular operation is supposed to change.

## Sources and a route through the code

The implementation links below point to the [tested revision of wesen/genode-sculpt](https://github.com/wesen/genode-sculpt/tree/a836cb337f8bf0463159b89847fb2324b3441c8e). The patch files are part of the implementation. The build applies them to the common browser sources. Reading the earlier entry point alone would show a single process and a native toolbar.

| To investigate | Read these files together |
|---|---|
| Starting core and its first child | [Bootstrap](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/bootstrap/init.cc), [core initialization](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base/src/core/main.cc), [initial ELF loading](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base/src/lib/base/child_process.cc) |
| Routes and instance lifetime | [Package staging](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/tool/stage-web-tabs), [pair template](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/split_browser/pack.py), [tab operations](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/workspace/studio/fleet/web-tabs.js), [configuration publisher](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/services/include/graph.h) |
| The visible address and the control protocol | [HTML field](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/desktop_shell/ui/web-controls.tsx), [browser exchange](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/split_browser/patches/src/app/web_browser/main.cc.patch), [Report service](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/services/include/channel.h), [manager dispatch](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/workspace/studio/fleet/manager.js) |
| A call from C++ to the kernel | [Report client](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/os/include/report_session/client.h), [IPC library](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/lib/base/ipc.cc), [x86-64 calling convention](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/lib/base/x86_64/kernel/interface.cc), [exception dispatch](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/spec/x86_64/kernel/thread.cc) |
| Kernel entry, object lookup and message transfer | [Kernel main](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/main.cc), [PD](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/pd.h), [thread](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/thread.cc), [IPC queues](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/ipc_node.cc) |
| Who can run | [Group parameters](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/scheduler.h), [scheduler](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/scheduler.cc), [CPU test for helping](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/cpu_context.h), [interrupts](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/irq.cc), [signals](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/kernel/signal.cc) |
| Which bytes cost RAM | [Clearing](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/ram_dataspace_support.cc), [pager](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/base-hw/src/core/pager.cc), [pool selection](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/split_browser/gn/native.gn), [pool](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/blink/pool/pool.cc), [experimental sparse service](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/services/include/sparse_memory.h) |
| Sampling and painting | [Grant accounting and samples](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/split_browser/driver/main.cc.patch), [temporary browser context](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/web_browser/gn/browser.cc), [capture and status changes](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/split_browser/patches/gn/browser.cc.patch), [framebuffer copy](https://github.com/wesen/genode-sculpt/blob/a836cb337f8bf0463159b89847fb2324b3441c8e/repos/gems/experiments/web_browser/src/app/web_browser/main.cc) |

For the framework contracts, the **Genode Operating System Framework Foundations** manual, edition 26.05, is a useful companion. [Capability-based security](https://genode.org/documentation/genode-foundations/26.05/architecture/Capability-based_security.html) explains object identity and delegation. [Recursive system structure](https://genode.org/documentation/genode-foundations/26.05/architecture/Recursive_system_structure.html) describes the parent interface and routing. [Core services](https://genode.org/documentation/genode-foundations/26.05/architecture/Core_-_the_root_of_the_component_tree.html) and [component creation](https://genode.org/documentation/genode-foundations/26.05/architecture/Component_creation.html) explain the account and mapping operations. [Inter-component communication](https://genode.org/documentation/genode-foundations/26.05/architecture/Inter-component_communication.html) covers the three communication mechanisms. [Execution on bare hardware](https://genode.org/documentation/genode-foundations/26.05/under_the_hood/Execution_on_bare_hardware_%28base-hw%29.html) describes the privilege boundary. The source revision above determines the scheduler constants and the exact call path used here.

### Reproduce the observations from the saved trial

The code checkout was `/home/manuel/code/others/sculpt-lab/g64`. The project workspace is `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4`. The report uses the GENODE-064 guest records from December 21. The two screenshots illustrate the earlier working stages of the same integration. The later replay supplied the final resource measurements. The measurements here come from those saved runs.

The following commands read committed files in the project workspace. They require a checkout containing the local research commit named below. No running VM or online account is required.

```bash
cd /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
run=a064168523fddc91eab55f3dfb171cc71b9bdf9a
trial=ttmp/2026/12/20/GENODE-064--isolated-web-tabs-for-fleet-and-atlas
git show "$run:$trial/sources/acceptance.txt" |
  grep -E '^(two-pairs|after-restart|MATCH|tile-pairs|tile-restored)'
git show "$run:$trial/sources/cap-limit.txt"
git show "$run:$trial/scripts/28-accept.py" | sed -n '72,93p'
```

The file `scripts/12-fixture.py` contains the page and HTTP endpoints. Script `41-viewport.py` joins the three geometry observations. The selected serial events are in `sources/web67-summary.txt`. The image digest starts with `a4134b01dba4`. The full digest is in `sources/desktop.sha256`.

The companion research directory is `ttmp/2026/12/23/GENODE-HW-FOUNDATIONS--how-genode-runs-a-browser-on-base-hw` under that workspace. Its `sources/implementation.tsv` pins the source and experiment inputs. Script `01-read-evidence.py` checks the identities, grants and figure hashes and writes the derived numbers to `sources/observations.txt`.

### Further reading in this vault

Readers interested in the costs that the protection-domain counters combine can continue with [[ARTICLE - GENODE-057 - Reading page activity and allocating sparse memory on base-hw]] and [[ARTICLE - GENODE-061 - Reducing private memory in independent Blink windows on Genode]]. For the development of the browser's local desktop, see [[ARTICLE - GENODE-063 - Building a low-memory Blink desktop on Genode]].

Two related reports describe the Linux experiments separately. [[PROJECT REPORT - GENODE-065 - Running a Genode desktop as Linux processes - A Technical Deep Dive]] keeps the Genode programming model. [[PROJECT REPORT - GENODE-066 - Running Fleet applications as native Linux windows - A Technical Deep Dive]] studies the interface between an isolated renderer and a native window host.
