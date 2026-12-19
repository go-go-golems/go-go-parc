---
title: "Running independent JavaScript applications on Sculpt with Genode init, V8 and Blink"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-030]
---

# Running independent JavaScript applications on Sculpt with Genode init, V8 and Blink

## 1. What survives when an application stops

Consider a desktop with two open windows. A task board contains three rows. A counter displays eight observations. A third program, which has no window, reads the count on request. An operator restarts the counter. How can we determine whether the task board continued to execute in its original process?

The text on the screen supplies very little evidence. The compositor could retain an old frame. The entire desktop could restart and read the same three rows from a database. Even an interactive window might conceal a service that had just been reconstructed. A successful test needs independent observations of the process that owns the service, the process that renders the view, and the behavior of both after the change.

In the experiment described here, the parent of the processes supplied a report with a numeric identifier for each child. The operator recorded those identifiers, changed the application code without restarting a process, restarted a single application, removed it from the running system, and finally booted a second virtual machine from the same writable disk. These operations have different effects. By separating them, we can say precisely which parts of an application are dynamic and which kinds of state persist.

![Two independent Blink clients in the Atlas desktop, with a headless service running outside either window](_assets/genode-030-pair.png)

The desktop is a modified Sculpt system running on Genode's base-hw kernel for x86-64. QEMU supplies the machine and KVM executes the guest. The experiment uses the lab's existing source builds of standalone V8 and a Blink embedder, together with a Genode depot build of init. The new application manager runs JavaScript in its own V8 component. Each installed application starts another instance of the V8 host. Only applications with a graphical view require an instance of the Blink host.

This chapter follows a single implementation through several levels of observation. We will start with a TypeScript service, identify the process and resource assignments that make it executable, examine the path taken by a request, and return to the observations that distinguish replacement from restart. The code is experimental. We will use the actual failures in the implementation to delimit what the successful tests establish.

### A working vocabulary

The word “application” has several meanings even in a small system. A developer can copy a directory, a manager can install a package, a parent can start a component, and a compositor can display a window. A one-to-one correspondence among those objects is convenient for a trivial demonstration. It fails as soon as an application has a persistent database, more than one process, or no graphical output at all.

| Term | Definition used here | Example |
|---|---|---|
| Source directory | The editable inputs supplied by a developer | `studio/apps/tally` |
| Package | A manifest plus executable service and presentation resources, serialized together | Tally version 2 |
| Catalog entry | A durable SQLite row containing the installed package under a stable identifier | The row with key `tally` |
| Running application | The manager's record of one requested service lifetime and its optional renderer | A Tally record with an epoch and a waiting request |
| Child | A component created by a particular parent and named in that parent's configuration | `tally` or `tally_ui` |
| Service object | An object created by evaluating the package's default service function | The object with methods, actions and a snapshot function |
| View | A rendered document subtree backed by the current application snapshot | The count and its button |
| Window | A surface registered with the window manager and positioned by Atlas | The frame titled Tally |

A useful exercise is to classify a change before attempting it. Editing the service's SQL expression should require a new package. Changing the authority of the application requires changing the session policy applied to its child. Changing the implementation of the timer callback exposed to JavaScript requires a new native host. Each change crosses a different implementation boundary.

## 2. Why the supervisor needed a parent

The previous Studio experiment already supported installation, a durable catalog, named actions, live replacement and two clients. Its supervisor held a variable named `active`. The value contained the selected package and a service object. Launching another application created a fresh object and assigned it to that variable. Client subscriptions followed the selection. This design sufficed to establish that compiled application modules could be delivered independently of the operating system image.

Suppose we replace the variable with a Map indexed by application identifier. We can then keep the local variables of two services alive at the same time. We can dispatch commands by key and write a window manager that selects a different key for each window. The resulting desktop may even look exactly like the screenshot above.

The problem becomes apparent when we ask who owns the memory for each service. Both objects occupy the same isolate. Its enclosing process owns the heap, the event loop and the native session handles. The parent can assign a budget to the process. It cannot use that assignment to distinguish the memory owned by the two JavaScript objects. If one package never returns from a call, the other package loses access to that single execution thread.

A second approach is to create an isolate for each application in one native process. This gives V8 distinct heaps and contexts, and permits a different execution strategy for each isolate. Native code, process lifetime and the parent-visible address space are still shared. Moreover, we would have to implement a new multi-isolate scheduler in a host that already works as a single-isolate component.

The existing Genode runtime supplies the third approach. Give the parent a description of the children to create. Let each child run the same single-isolate binary with a different identity. Use the parent's established session-routing rules to decide which other components the new child may contact. This is the approach used here.

| Implementation choice | Separate service closures | Separate V8 isolates | Independent protection domains | Parent can remove one process |
|---|---|---|---|---|
| Map in the old supervisor | Yes | No | No | No |
| Several isolates in one component | Yes | Yes | No | No |
| A Genode child per service | Yes | Yes | Yes | Yes |

A protection domain supplies an address space and a set of capabilities. Its existence is important even when all the packages are trusted. It provides an accounting boundary and an independently manageable lifetime. Stronger claims about running adversarial developer code would need a different qualification program. The current experiment deliberately accepts local developer packages and compiles their code using JavaScript's function constructor.

### Which parts of the supervisor remain

The manager retains the information needed to administer an installed program. It knows the metadata, the desired state of each package, the currently outstanding calls and the names of the services that particular callers may use. It owns the operator interface and the connection to the catalog.

The worker executes the application. It creates the service object, binds the database query function when granted, validates that its exported methods exist, initializes the schema and answers view requests. The distinction matters when loading a new package. The manager can check a program's syntax without invoking the application's default function. The worker runs that function inside its own process.

The Blink component receives the presentation portion of the package. It owns the JavaScript objects involved in rendering, the document and the connection to the native GUI service. Its JavaScript engine and the worker's V8 engine have no shared object identities. An argument passed to the service crosses a serialization boundary. A closure captured by a button handler cannot directly refer to a variable in the service's heap.

## 3. Reading the component graph

A Genode deployment is easiest to understand by answering two questions for every component. Who starts it? To whom does it send its session requests? The answers need not identify the same component. In this system init starts the Tally worker. The worker requests application code from the manager and storage from Records. The local Blink window requests a service from Tally and a graphical surface from the window manager.

```mermaid
flowchart TD
  op[Developer CLI] --> uart[QEMU COM2 and pc_uart]
  uart --> mgr[Manager in standalone V8]
  mgr -->|config ROM| init[Genode init named fleet]
  init -->|state report| mgr
  init -. creates .-> tasks[Tasks V8]
  init -. creates .-> tu[Tasks Blink]
  init -. creates .-> tally[Tally V8]
  init -. creates .-> cu[Tally Blink]
  init -. creates .-> reader[Reader V8]
  tu -->|view requests| tasks
  cu -->|view requests| tally
  reader -->|qualified request| mgr
  mgr -->|pending receive| tally
  mgr --> records[Records and SQLite]
  tasks --> records
  tally --> records
  tu --> wm[Window manager]
  cu --> wm
  wm --> atlas[Atlas shell]
  tally --> net[Network service]
```

The dotted edges represent parenthood. The other edges describe data movement or a service relationship. In particular, the arrow that carries a broker request to Tally does not require the manager to open a new session into the nested subsystem. Tally first issues a request and leaves it outstanding. The manager delivers a job in the response. We will examine this reversal of the ordinary request direction in detail.

### The fixed deployment

Start in `repos/gems/sculpt/deploy/fleet`. The first group of options supplies the board services, the Sculpt control environment, a writable file system, the system clock and the Atlas window manager. The remaining entries name components specific to this experiment. Records receives a file-system route. The serial driver receives the hardware resources needed to access the emulated UART. The manager receives a terminal session, an outgoing Report session to Records and the standard resources required by the V8 host.

The fourth component is named `fleet`. Its binary is init. Its configuration comes from the manager through a ROM connection. This is a second level of init below the one already running the Sculpt environment. A static relationship between the two fixed components enables a dynamic relationship between the nested init and its own children.

An ordinary package can include a local config file in its data archive. This would be the simplest choice for starting a fixed set of programs. Here the outer deployment says `config: no` and explicitly connects the config ROM to the manager. A program that uses the familiar configuration interface can therefore be controlled by a runtime producer. The existing nano3d deployment in the same checkout demonstrates the underlying mechanism.

```text
+ child fleet | pkg: lab/pkg/fleet/local | config: no
  + connect
    + rom config     | + child manager
    + report state   | + child manager
    + report control | + child manager
    + report call    | + child records
    + rtc            | + child system_clock
    + rm             | + parent
    + gui            | + child wm
    + nic            | + child network | label: http
```

Notice that the fixed deployment permits fleet to route requests to the network service. This is only the outer half of the decision. The nested configuration determines which application can reach that route. A request from a worker first has to match a rule in its own start node. Adding a new property to an application message cannot create that rule.

### The variable deployment

The manager emits one start node for each requested service. If the manifest requests a window, the manager emits a second one with the suffix `_ui`. These names must be unambiguous. A service named `tasks_ui` would otherwise conflict with the renderer for Tasks. The manifest checker reserves that suffix.

There are two separate tables of applications in the manager. The installed table includes packages that have no process. The running table contains the records used to generate the desired configuration. A cold boot reconstructs the first table from SQLite and starts with the second empty. This policy makes it possible to inspect an installed application before choosing to start it.

The essential operation is a whole-graph update. Build a tentative copy of the running table, add or remove one record, check the resulting budgets and generate the configuration. Publish the resulting text as one value. A request to stop Tally therefore leaves the start nodes for Tasks and Reader in the published graph.

```text
desired = copy(running)
if operation is stop
    remove the selected identifier from desired
otherwise
    allocate a new record and epoch for the selected identifier
    place it in desired

configuration = encode_and_check(desired)
publish(configuration)
retire the previous record for the selected identifier
update the manager's running table
```

Encoding the whole graph is a reasonable choice for five children. It lets the code compute totals, detect a second network claimant and keep the remaining configuration self-contained. A command log with incremental add and remove messages would require a receiver that maintained its own version of the graph and a way to resynchronize after a lost message. Genode init already consumes a complete configuration.

### The authority of the report

The outer deployment alone cannot tell us whether the nested init has finished creating a child. The worker's log cannot tell us how the parent accounts for that child. We therefore enable a report in the generated configuration with child identifiers, RAM and capability details. The native manager records the latest report and exposes it through the operator's inspect command.

Think of three observations of Tally at startup. The first is the return value of start, which contains an epoch and a state of `starting`. The second is a child entry in the report from init. The third is a waiting receive issued by the initialized worker. Only the third makes the worker ready for a brokered call. A graphical application has a fourth observation when Atlas mounts its surface. The qualification program waits for all the observations required by the operation it is about to perform.

This distinction exposed the first major integration problem. The manager accepted three installations and generated three successful start responses. The report was empty. The corresponding desktop showed a corrupt package in Sculpt's component display. The manager had never been in a position to determine that its consumer existed merely from its own successful write. We will return to the exact cause in the section on image construction.

## 4. From a directory to a running service

We can now follow an application from editable source to an initialized worker. We will use Tally because its behavior can be checked from three separate programs. The native window displays the counter, a second JavaScript service reads it through an exported method, and a host HTTP client requests a snapshot. All three must agree about a durable value even though each performs a different sequence of operations.

### 4.1 Source and compilation

The directory `workspace/studio/apps/tally` contains six inputs. The manifest supplies facts about the program. The service supplies its behavior. The view, header and stylesheet define the graphical presentation. The schema initializes its private database. A headless service can omit the three view files. A program without storage can omit the schema. Reader uses both of those omissions and consists of two files.

```text
studio/apps/
    tally/
        manifest.json
        service.ts
        schema.sql
        view.tsx
        header.html
        style.css
    reader/
        manifest.json
        service.ts
```

The Studio compiler takes an application directory and an output file. It invokes esbuild on the service and, when requested, on the view. The two outputs are separate programs. The JavaScript generated for the view expects a React binding supplied by the common client. The top-level module has a default export. The compiler checks that this export evaluates to a function. A type-only import of the shared API does not require an additional runtime module in the guest.

There is a second operation in the same build program. When preparing a system image it builds the shared document, including the Redux store, React implementation and the code that speaks to the native browser host. The test image contained a 320,593-byte Studio document. An application replacement does not need to transmit those bytes on each change. The executable in the window and the shared document already know how to accept an updated view definition.

The distinction between compilation and checking is significant. The workspace test runs `tsc --noEmit` against the checked-in TypeScript sources. Installing a developer directory invokes the bundler and its module checks. A dynamically supplied directory is not automatically added to the workspace's TypeScript project. A successful install is therefore a weaker statement than a successful workspace check. A distributable SDK would need an explicit project configuration and a documented type-check command for external packages.

The compiler is also a trust boundary on the workstation. Checking the default export involves evaluating a JavaScript program. A top-level statement can execute during that step. Even if the guest were made completely disposable, running the compiler on an unfamiliar directory would still require care on the host. The supported inputs here are the developer's own application sources.

### 4.2 Manifest fields and their consumers

Reader has a short manifest. Its primary operation obtains the total from a different service. It also has a second method with which we can test a denied request.

```json
{
  "id": "reader",
  "title": "Reader",
  "version": 1,
  "database": "none",
  "window": false,
  "network": false,
  "resources": { "ram": 64, "caps": 1024 },
  "imports": ["tally.total"],
  "exports": {
    "read": { "args": "null", "result": "number" },
    "forbidden": { "args": "null", "result": "number" }
  }
}
```

The units of the ram field are MiB. The caps field counts capabilities. An export here is a named application method with a scalar input and a scalar result. The presence of the word forbidden in a method name has no effect on the implementation of access control. The method itself is public to an authorized caller. Its body issues an outgoing call for which the manifest lacks an import.

A good way to inspect a manifest is to locate the consumer of each field. A property without a consumer has no effect. A property interpreted in several places needs a consistency check.

| Field | Primary consumer | Effect |
|---|---|---|
| id | Manager, configuration generator and storage owner | Catalog key, child name and private file identity |
| title | Client document and operator descriptions | Human-readable application name |
| version | Catalog and replacement checks | Orders package releases within an application |
| window | Compiler and graph generator | Include the presentation payload and create a Blink child |
| database | Compiler, graph generator and service constructor | Include initialization SQL and provide the storage route and query binding |
| network | Graph generator and native role selection | Supply the network configuration, Nic route and HTTP facility |
| resources | Admission check and start node | Reserve RAM and capability quotas |
| imports | Broker | Restrict discovery and outgoing calls |
| exports | Broker and worker | Check signatures and locate the implementation |

The checked implementation accepts an identifier beginning with a lowercase ASCII letter followed by lowercase letters, underscores or decimal digits. The maximum length of 32 characters comes from the existing Studio database and packaging contract. It excludes the leading underscore used by the catalog owner. The guest repeats the checks on a package received over the operator channel. Validation on the workstation alone would leave the receiver dependent on the behavior of one client program.

The configuration generator interpolates checked identifiers and integer values. Presentation strings, executable code and SQL never become part of the init configuration. Keeping those fields out of the configuration also avoids having to express arbitrary JavaScript strings in Genode's hierarchical data syntax.

### 4.3 Delivery through the operator session

The developer invokes `studio install` with the source directory. The executable is a Python command-line program. It shares the existing package compiler and Unix socket transport with the earlier deployment tool. QEMU connects the socket to a second emulated serial port. The first port continues to carry the system console. Inside the guest, the existing pc_uart component supplies a Terminal session to the manager.

```mermaid
sequenceDiagram
  participant C as Host CLI
  participant B as Package compiler
  participant M as V8 manager
  participant D as Records
  participant I as Nested init
  participant W as New V8 worker
  C->>B: Build application directory
  B-->>C: Complete package
  C->>M: install over the operator channel
  M->>D: Insert catalog record
  D-->>M: SQLite result
  M-->>C: Installed and stopped
  C->>M: start
  M->>I: Publish changed configuration
  M-->>C: Starting with a new epoch
  I->>W: Construct component and routes
  W->>M: Request assigned package
  M-->>W: Package and epoch
  W->>D: Initialize permitted database
  D-->>W: Completion
  W->>M: Wait for first job
```

The SQL step in the sequence diagram applies to a worker with storage. Reader skips it. The initial packet from the worker does not select an arbitrary application. Its native Report session carries a label derived from the route through init. The manager uses this identity to locate the requested running instance. The response carries the package and the epoch chosen for that lifetime.

The Unix socket and the Terminal interface both carry a stream. The host writes JSON followed by a newline. The reader may receive a fragment of a command or several fragments during one signal callback. The native code retains a partial frame, recognizes the delimiter and discards an oversized frame through its next delimiter. Newlines inside serialized strings are escaped by the JSON encoder. The size check uses the same 65,536-byte limit as the service channel. A JSON object can expand when nested inside the catalog request's JSON string. The compiler takes account of this second serialization.

That limit makes this mechanism suitable for the small applications under test. The experiment does not implement a streaming installer for arbitrary assets. If a developer needs a large font family or a sizeable static model, it is appropriate to decide separately whether it should be a ROM asset, a file served by another component or a separately versioned installation artifact. Increasing the Report allocation everywhere would increase costs even for clients that send one integer.

### 4.4 The catalog and the database owner

The manager creates a table named `fleet` in its catalog file. The primary key is the stable application identifier. The other column holds the serialized package. An insertion derives the key from the same bound value that supplies the package text.

```sql
CREATE TABLE IF NOT EXISTS fleet(
    id TEXT PRIMARY KEY,
    package TEXT NOT NULL
);

INSERT INTO fleet
VALUES(json_extract(?1,'$.id'),?1)
RETURNING 1;
```

The scalar result is important to the database client. Its interface returns one JSON value. An explicit integer gives the caller a small, unambiguous value to consume. During recovery the manager first obtains a JSON array of identifiers, then queries the package associated with each identifier. Reading each package separately avoids having to fit all the application code into one response. The list of identifiers and the operator's own list response remain bounded by the transport.

The catalog is an ordinary database client of Records. Its identity is `manager -> call`. The storage owner maps that identity to `_studio`. The old supervisor also used this database, so the new deployment keeps its installed packages in a distinct table. The experiment uses an independent disk overlay. No migration from the old Studio installation was performed.

The manager can display the catalog without invoking any package's service function. This has two practical effects. A bad application need not execute merely because a guest was rebooted. An operator can inspect the installed selection before asking the system to allocate its children.

## 5. Turning a JavaScript decision into a Genode child

The central native addition is small enough to examine directly. The manager must supply a changing ROM to one consumer and continue serving Report sessions to many clients. It uses Genode's Dynamic_rom_session for versioning and notification. It supplies a Content_producer to copy the current configuration into the ROM dataspace and a Static_root to give the one consumer access to the session.

A ROM session has two separate issues of lifetime. The producer must retain the content that was last published. The session must also keep a way to notify the client when that content changes. It is possible for the manager to publish the initial empty configuration before init subscribes. A design consisting only of a transient notification would lose the first configuration in this case.

### 5.1 The native producer

The following excerpt shows the two operations implemented by the lab. The surrounding class constructs the session and announces its root. The session implementation supplied by Genode handles buffer growth and delivery of an updated dataspace.

```cpp
Result produce_content(Genode::Byte_range_ptr const &dst) override {
    if (text.size()+1>dst.num_bytes)
        return Genode::Buffer_error::EXCEEDED;
    ::memset(dst.start,0,dst.num_bytes);
    Genode::memcpy(dst.start,text.data(),text.size());
    return Genode::Ok();
}

void publish(std::string const &value) {
    text=value;
    session.trigger_update();
}
```

There is a reason to clear the destination before copying. A configuration that removes a renderer will usually be shorter than the one it replaces. The destination can be larger than the new text. A zero-filled remainder terminates the new data and prevents leftover bytes from being interpreted as additional content. The space check includes a final terminator.

The host function installed in the manager's V8 context accepts the graph operation only when this component owns a graph producer. The same js_service executable implements several roles. Only the manager role constructs the producer and receives the terminal. The native role therefore determines what the global host function can do. Holding a JavaScript reference to a function with the same name in another process gives the caller access only to the facilities constructed in that process.

A static ROM root is appropriate here because there is one intended consumer, the particular nested init. A second independent init would need an appropriate arrangement of sessions and separate notification state. One callback slot cannot represent two independent consumers with distinct update histories.

### 5.2 How init acts on a change

The upstream program in `repos/os/src/init/main.cc` attaches its config ROM, registers a signal handler and invokes the same handler once during construction. The first operation in the handler updates the attached dataspace. It reads a structured Node, configures the optional reporter and passes that Node to the sandbox library. The library is responsible for creating and retiring child objects.

The Genode implementation describes the version field of a child as the “Version attribute of the start node, used to force child restarts.” This comment in `repos/os/src/lib/sandbox/child.h` identifies the extension point we needed. Changing the version for one named child permits another named child to retain its existing lifetime.

A package release and a process epoch answer different questions. A developer can restart release 2 several times. Each restart needs a fresh lifetime even if the code is unchanged. Conversely, a compatible replacement changes the package release while preserving the process. We therefore use the manager's epoch for the version attribute of the start node. The package version remains inside the catalog and application protocol.

The manager allocates the same epoch to a service and its paired renderer. They are different children with different numeric IDs. Equality of their epoch values records the manager's decision to create them together. When the service is restarted, both start nodes receive the next epoch. The old client cannot accidentally retain a session to an object whose provider was just removed.

### 5.3 Constructing the child route table

The generator builds a list of parent-provided service names, a report policy, and one or two start nodes per application. Each start node contains a binary and a route table. A service child also declares the Report service it provides. The paired renderer requests that service using the same call label as the previous Studio window. Its route now names its own sibling.

```text
tasks_ui asks for Report with label call
    nested rule selects child tasks
    Tasks receives a session from tasks_ui

tasks asks for Report with label call
    nested rule selects parent
    outer rule selects Records
    Records receives fleet -> tasks -> call

tasks asks for Report with label control
    nested rule selects parent
    outer rule selects manager
    manager receives fleet -> tasks -> control
```

The repeated word call does not imply a single global endpoint. Each rule belongs to the configuration of a specific child. The same short label therefore has different destinations in the two processes. This lets the code of the Blink host remain independent of the concrete service name.

The ROM rules work similarly. The application executable expects a role file, a service program and a libc configuration. The renderer expects a role file, an HTML document, fonts and resources. The network-capable worker gets a different role and configuration from an ordinary worker. More specific rules appear before the general routes for shared runtime services. The package contents determine which ROM assets the outer deployment can resolve.

The grant model is intentionally limited. All service children need the system facilities used by the common host, including CPU, PD, LOG, ROM, region management, a timer and a clock. The optional routes supply a database session and a network connection. A view receives a graphical route and a Report route to its paired worker. A service without a window has no renderer. We did not implement an arbitrary filesystem grant, a general POSIX process API or per-application network filters.

### 5.4 The return path for observations

An enabled init reporter writes its state using the Report protocol. The manager's root was originally built for requests with responses. A service call goes through several states before returning to idle. A one-way producer never comes back to collect a response, so treating an init report as an ordinary application call would eventually prevent further reports from being accepted.

The manager obtains the routed label for the in-flight request. When it is the state report from fleet, it saves the most recent payload and explicitly releases that request slot. A later inspect operation reads the saved bytes through the native host function. The JavaScript manager adds the relevant manifest and desired state.

An inspect command is consequently a snapshot of two sources taken at different times. The manifest and desired state describe the manager at the moment it handles the command. The report describes the nested parent when it generated its last observation. The test waits for the expected child set before comparing IDs. An operator investigating a slow launch should use the same distinction. The absence of an ID immediately after a start request is not sufficient evidence of a failed process.

## 6. Binding storage to the caller

In the previous implementation the supervisor could select a database by name. It needed that authority because it ran every installed service in turn. Once two services run simultaneously as separate children, taking a database name from the request has a different consequence. Tasks could send the string tally. If the storage component accepted that string as its authority for opening a file, it would defeat the intended separation even though the operating system had created two distinct protection domains.

The key observation is that Records already receives useful information before reading a single byte of the application request. When a Report session is established, Genode supplies a label shaped by the routing graph. The application can supply a short local label. The trusted parents establish the nested identity that reaches the provider. Records can choose the database using the identity retained when this particular session was established.

### 6.1 Preserving the label through asynchronous execution

The Report implementation allocates an object for each client session. The object has an attached dataspace, a registration for response notification, a phase and a request token. A session accepts a submission only when idle. The client writes a bounded payload to the dataspace and calls submit with its length. The server copies the bytes and schedules the request on its entrypoint.

This separation between submission and execution has an important implication. The function that eventually runs a database statement receives a token. The session-establishment arguments are no longer on the call stack. Saving a single global variable named last caller would fail with two clients because session creation and request execution can be interleaved.

The change in `services/include/channel.h` stores the label in the session object. The root's request_label function searches live sessions for a running request with the supplied token and returns its label by value. A completion likewise looks up a live request. A stale pointer to a destroyed client session does not need to be retained by the JavaScript service.

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> PENDING: Copy submitted bytes and assign token
  PENDING --> RUNNING: Dispatch on entrypoint
  RUNNING --> READY: Complete response
  READY --> IDLE: Client obtains response
  RUNNING --> IDLE: One-way state report consumed
```

The phase test is part of the identity lookup. A token stored in an idle session after a prior call must not authenticate a later request. The implementation searches running requests only. A report that is one-way also has an explicit end to its lifetime. These choices let the storage service and the application broker reuse the same native mechanism.

### 6.2 Which files the applications can reach

The actual label sequence on the first boot gives a concise account of the data path. Here are five entries from the retained serial trace, with the common outer prefixes removed for readability.

```text
records     Report session label=manager -> call
manager     Report session label=fleet -> state
manager     Report session label=fleet -> tasks -> control
records     Report session label=fleet -> tasks -> call
records     Report session label=fleet -> tally -> call
```

The database owner recognizes the reserved manager label. For a fleet worker it removes the fleet prefix and the optional call suffix, validates the remaining identifier and constructs the private file name. It permits the SDK database operation on this path. The query is executed against the file chosen for that session. The implementation retains the earlier dedicated paths for the original Studio and Notebook experiments.

| Caller | Selected file in the storage component | Purpose |
|---|---|---|
| Manager | `/data/app-_studio.db` | Installed package catalog |
| Tasks | `/data/app-tasks.db` | Persistent task rows |
| Tally | `/data/app-tally.db` | Counter row |
| Reader | No database route | Access to an approved method of Tally |

The worker API also omits the query function from the service constructor when database access is absent. Omitting the binding makes the API match the manifest. Withholding the Report route is the operating system decision. A private database still gives a service the ability to execute its own initialization statements and queries. The design does not enforce a restricted set of SQL statements inside that private file.

Records opens application files using SQLite, sets the attached-database limit to zero and uses the existing journal and synchronization policy. An initialization request can execute a schema program. An ordinary query supplies JSON as the first bound SQL parameter and expects one JSON-encoded result. A scalar result such as the integer eight is already a JSON representation. A structured result such as a task list can be constructed by SQLite's JSON operations.

The host regression gives each of the manager, Tasks and Tally a different integer under deliberately misleading request names. The expected independent values were 10, 20 and 30. The regression also checks rejected labels and operations and exercises the older supported requests. This is a useful test of the file-selection logic. The guest trace supplies the separate evidence that the actual nested parent produces labels in the form assumed by that test.

### 6.3 Local and durable state in the same operation

Tally contains a single durable counter and a local variable named clicks. The counter table is initialized with one row. The initialization uses conditional creation and an insertion that leaves an existing row intact. The local variable starts at zero whenever the service function is invoked.

The original action adds one to the durable counter and then increments the local variable. Its exported count method performs that action and reads the durable total back. The view's snapshot returns the total and the local count together. A simplified version of the original service illustrates the essential ordering.

```ts
let clicks = 0
const total = () => query<number>(
  'SELECT value FROM counter WHERE id=1'
)
async function count() {
  await query(
    'UPDATE counter SET value=value+1 WHERE id=1 RETURNING value'
  )
  clicks++
  return total()
}
```

The local increment follows successful completion of the query. SQLite and JavaScript are still separate execution environments. A process can terminate between the commit and the local increment. The local variable is an observation of activity in the current service object. It is unsuitable as a persistent transaction sequence.

Changing the SQL increment to five during live replacement makes the two counters diverge in a particularly informative way. The replacement function begins with zero local clicks and reads the previously committed total of three. Its first action writes eight and records one click. A process restart then recovers eight and reports zero clicks. We can distinguish these events from repeated rendering of an old snapshot.

## 7. A typed call between isolated JavaScript services

Reader is the smallest useful example of a headless application. Its manifest declares an import of `tally.total`. Its exported read method issues the call, writes a message to the manager's application log, and returns the number. Reader can run without a framebuffer, a document, a database session or a network address.

There are two different mechanisms in this design that are both described informally as capabilities. The Genode session itself is a capability-mediated communication path. The method grant is a policy enforced by JavaScript in the trusted broker. A worker that can talk to the broker does not receive a separate kernel capability for each JavaScript method. This distinction matters when deciding what code must be reviewed to trust a particular policy.

### 7.1 Why a broker is useful here

A fixed pair of workers could use a direct route from one Report client to a named sibling. The graphical client already uses precisely that arrangement. Extending it to every combination of optional consumers and providers would require routing changes whenever a provider was replaced or removed. The client would have to handle the lifetime of each connection and obtain the signature of the operations it could invoke.

The manager already knows which instances are ready and which signatures they export. A broker can compute the intersection of those facts with a caller's imports. It can reevaluate the grant at the time of each invocation and associate the result with a particular provider incarnation. The cost is another scheduling step, another trusted component on the request path and additional serialization.

The broker is deliberately small. The supported boundary consists of one scalar argument and one scalar return value per named method. Each signature uses null, boolean, string or number. A number must be finite. A method with no argument uses the JSON value null. A statement such as `rpc<number>` on the TypeScript side expresses what the caller expects. The manifest and the runtime checks determine what actually crosses the process boundary.

### 7.2 Discovery is an observation

Suppose the installed programs declare the following sets.

```text
Reader imports  = { tally.total }
Tally exports   = { count, total }
Tasks exports   = { add, size }
```

For each import, the broker splits the qualified name into an application identifier and a method. It looks up a running provider, checks readiness and requires an own property in the provider's export table. The result for Reader while Tally is active is the following JSON object.

```json
{"tally.total":{"args":"null","result":"number"}}
```

The method count is absent even though Tally implements it. Both Tasks methods are absent because Reader declares neither. After the operator stops Tally the result becomes an empty object. The installed packages have not changed. The set of usable providers has changed.

A discovery result can become stale immediately. The caller may retain a signature for a service that has since stopped. The invocation path must therefore check the caller's grant and provider readiness again. In this implementation it also checks the argument against the manifest and verifies the returned value before delivering it to the original caller.

### 7.3 Why the worker opens two control sessions

The native Report client supports one outstanding request. Waiting for work uses that slot. If the worker had only one connection, a pending wait would prevent it from making its own outgoing request at times when the view needed one. Tally also needs a separate path to its database. A database reply, a broker reply and the delivery of a new job have distinct consumers in the runtime.

The worker constructs two Port objects. Both connect using the control label. One supplies ordinary requests such as boot, discover, call and log. The other is the inbox, which waits for the next command. The duplicate control labels in the trace are expected. The response handler identifies the correct destination through the client object on which it received the response.

```text
                  worker process                     manager process

control session   boot / call / log  ------------->  handle(request, token)
                  response           <-------------  reply(token, result)

inbox session     wait               ------------->  remember completion
                  job                <-------------  dispatch to worker
                  wait + last result ------------->  resolve caller and re-arm
```

A promise representing a wait intentionally remains unresolved. The manager records the resolver in the application record. When work arrives, dispatch removes that resolver, records the new job token and the start time, and resolves the wait with the command. The worker receives a reply to a request it had already issued. It runs the operation and sends the result with its next wait.

There are two token systems. Report tokens identify individual native requests on a particular root. Job tokens identify the broker's operation on a provider. The request that waits for a job and the request that supplies its result are different Report requests. A single Report token could not identify both halves of that operation.

### 7.4 Following a nested call

The representative call begins with the operator invoking Reader's read method. A call from the operator is authorized through the separate management interface. Once Reader begins executing, its own outgoing call is subject to Reader's imports.

```mermaid
sequenceDiagram
  participant O as Operator
  participant M as Manager
  participant R as Reader
  participant T as Tally
  participant D as Records
  O->>M: call reader read null
  M-->>R: Deliver job on outstanding wait
  R->>M: call tally total null
  M->>M: Check Reader label, grant and signature
  M-->>T: Deliver total job
  T->>D: Query durable counter
  D-->>T: JSON number
  T->>M: Wait again with completed job
  M-->>R: Checked number
  R->>M: Record observation in log
  M-->>R: Acknowledge
  R->>M: Wait again with completed job
  M-->>O: Return value
```

The established control session is what identifies Reader. The application does not choose its own source name in the message. The manager also checks its epoch for requests following bootstrap. When the selected provider has no pending wait available, the broker cannot send another job through the same slot. This implementation returns an unavailable result. It does not enqueue an unbounded collection of pending operations.

The single-job restriction has a second consequence. A nested operation that tries to reenter an already busy provider cannot recursively acquire another identical slot. A general system might need concurrent requests, explicit deadlines, cancellation and backpressure. The experiment establishes a simpler contract for small cooperative services. The graph tested here has one nested call with no cycle.

### 7.5 Negative tests that distinguish policy from convention

The Reader package intentionally exports a method whose implementation calls the count mutation. It exists so the operator can initiate a denied call from a real worker. Calling the target directly as an administrator would exercise a different permission path.

```ts
export default function reader({rpc,log}: Broker) {
  return {methods: {
    async read() {
      const total = await rpc<number>('tally', 'total', null)
      await log('Observed total ' + total)
      return total
    },
    forbidden: () => rpc<number>('tally', 'count', null)
  }}
}
```

The replay invoked read and received three. It then invoked forbidden and received `grant`. A separate request supplied the number five to count, whose declared argument type was null. The broker returned `argument type`. A subsequent HTTP observation still contained three durable entries and three clicks. The independent observation matters because rejection text by itself would not show whether the mutation had executed.

| Test | Selected path | Observed result |
|---|---|---|
| Operator calls Reader.read | Broker, Reader, broker, Tally, Records | Numeric value 3 |
| Operator calls Reader.forbidden | Reader requests an undeclared import | grant |
| Operator calls Tally.count with a number | Signature check before delivery | argument type |
| Operator inspects HTTP state | Network-enabled worker reads its own snapshot | Total 3, clicks 3 |
| Reader discovers after Tally stops | Import intersection with ready providers | Empty object |
| Reader calls the stopped provider | Fresh provider lookup | unknown export |

The negative tests cover these specific paths. They do not establish that every possible input is harmless. Before exposing the interface to unrelated parties, the analyst would need to consider the management channel, the native session protocol, the amount of time a developer function can monopolize, the scope of SQL facilities and the consequences of a stalled or compromised provider.

## 8. Presenting two independent applications in Atlas

A terminal transcript can establish that two services are issuing calls, but it cannot establish that the graphical desktop has independent windows. For this part of the experiment, each application with a graphical manifest creates a second process running the existing Blink host. Its name is formed from the application identifier and the reserved suffix. The local executable reads a shared HTML document and connects to the Report service of its paired worker.

There are three layers of graphical code. Blink renders the application document. The Genode window manager maintains native client views. Atlas uses its own HTML interface to place and decorate those views. The two application documents do not share a DOM. Combining their visible surfaces on the desktop does not require embedding one application's JavaScript context inside the other.

### 8.1 Obtaining an application identity from a native window

Before this experiment Atlas recognized a small list of known clients. A new application should be installable without editing that list or recompiling the shell. The native shell now recognizes the nested prefix `fleet -> `, removes the terminal separator when present and checks for an identifier ending in `_ui`. It validates the remaining identifier and exposes an application key beginning with `fleet/`.

The following entries from the guest show why there are multiple kinds of identity in the implementation.

```text
DESK registered fleet -> tasks_ui -> id=3 800x768
DESK registered fleet -> tally_ui -> id=4 800x768
DESK mounted fleet/tally id=4
```

These are window-manager identifiers. The task renderer's init child ID was 2. The restarted Tally renderer's init child ID was 7. A join between telemetry sources based on the bare number would produce incorrect associations. Use the application name and the observed lifetime, and retain the original source of each numeric ID.

In the TypeScript shell, the application key selects a display title and icon. The two example applications have distinct icons. Other accepted identifiers receive a generic window icon. The title is derived from the identifier at this layer. The inner Studio header can display the title supplied in the package. The distinction is visible when a developer changes a package title independently of its stable identifier.

### 8.2 Layout and window retirement

The test machine exposes a 1920 by 1080 display. Both local Blink clients use an 800 by 768 content area. The first two positions center a pair of windows around the horizontal midpoint. A twelve-pixel inset on both sides of that midpoint leaves a gap of twenty-four pixels. With a content width of 800, the left coordinate of the first window is 960 minus 12 minus 800, or 148. The second starts at 972. A 34-pixel title bar and vertical centering give the initial content position of 173 pixels.

The layout uses a slot associated with a live window. Removing Tally frees one slot. It does not require renumbering or repositioning Tasks. When a new Tally renderer appears under a new window-manager ID, the shell can reuse the free position. The UI test covers the case where a new handle replaces an earlier handle for the same application.

Minimizing a window is different from terminating a service. A minimized application remains in the manager's running table. Its service can still answer Reader. A command to stop an application removes both of its desired start nodes. Atlas subsequently receives an updated list of surfaces. In this prototype the administrative stop operation is exposed through the CLI. The dynamic frame omits a close action that would terminate only the renderer and leave its paired worker behind.

![After stopping Tally, the existing Tasks window keeps its position and Reader remains headless](_assets/genode-030-stopped.png)

### 8.3 From a snapshot to a rendered document

The common Studio client already knew how to request a snapshot, receive a change notification, render a component from a trusted program and key it by instance. The independent worker sets an additional flag on the snapshot. The document then displays the application title instead of the global application picker. There is no cross-application selection in that window.

The snapshot contains the view source, header fragment, CSS, identifier, title, package version, instance, generation and application state. It does not need to include the SQL initialization program. The service executes in the worker. The client constructs the view using its local React binding and supplies props for state, command dispatch and the busy indication.

The local client has one session for a request and another for observing changes. A waiting observation includes the last generation seen. If the provider's current generation differs, it can complete immediately. Otherwise it retains the wait until the next notification. This arrangement avoids refreshing every idle document on a fixed schedule.

An earlier Studio test established a particular failure mode in this client. A notification could begin a read just before a user clicked an enabled button. A client that simply refuses a second request could drop the click. The shared client retains one user command across an in-flight read, marks it pending and keeps its original instance number. The worker checks that instance on a view action. This is especially important when live replacement can occur while another command is waiting.

The current worker conservatively increments the generation after a successful exported call when a view exists. Even a read of Tally's total can therefore cause a fresh view snapshot. One can see a generation greater than the number of clicks in the screenshots. This is a useful place for future measurement. A manifest distinction between observations and mutations might save traffic, but only if the method's behavior actually respects the declaration.

## 9. One application, two ways to observe its state

Tally is the only application in this demonstration that receives a network grant. The deployment routes its Nic session to the existing Sculpt network service under the label http. The lab network configuration supplies a single address in that domain and forwards TCP port 80 to it. QEMU forwards a loopback port on the workstation to port 80 in the guest. The host address for the fleet experiment is `http://127.0.0.1:8082/`.

Tasks and Reader run the ordinary worker role. Tally runs the network-enabled variant of the same executable. Its VFS configuration includes the lwIP plugin and a socket directory. The native host constructs the HTTP listener for this role. The worker supplies the behavior for a GET of the root resource. The response contains an application identifier, a package version and the service snapshot.

```json
{"id":"tally","version":1,"state":{"total":3,"clicks":3}}
```

This is an intentionally narrow network interface. There is no network request that installs an application or submits an operator command. For the current sample the network grant means access to the configured network service and the fixed snapshot handler. General application-defined HTTP routes and multiple independently addressed servers are separate design questions.

### 9.1 Diagnosing the first HTTP failure

The first attempt to request the snapshot on port 8082 returned HTTP 400. The serial log said that the HTTP server was listening. The CLI could invoke the Tally service, and the graphical document was receiving current values. These observations eliminated several possible causes. The network path had returned an HTTP response, and a working service could retrieve the data. The next question was which part of the request the listener had refused.

The HTTP parser recognizes an explicit set of local authorities. The earlier Notebook guest accepted a Host header naming port 8080, while the original Studio guest used port 8081. In the first implementation the new worker fell through to the Notebook branch. The TCP connection reached the new guest, but the authority in the normal browser request still named 8082.

A diagnostic request sent to the same TCP endpoint while supplying the earlier expected Host value returned the correct JSON. Changing one input while keeping the destination, worker and database fixed isolated the check responsible for the response. The correction passes the worker role to the HTTP host and selects the expected authority for that role. The final replay uses the ordinary host header automatically produced by the HTTP client.

The single address also explains the admission check in the graph generator. Two children both requesting the current HTTP facility would have an ambiguous external endpoint. The manager counts network claimants while constructing the proposed graph and declines an additional one. Extending the feature would require network configuration and endpoint assignment as well as a different manifest policy.

### 9.2 Interpreting independent observations

The HTTP response comes from the running worker. An exported call to total also reaches that worker, while the graphical view displays a snapshot of its state. Agreement among them establishes consistency across access paths. All three ultimately depend on the worker and the same database. A mistake in the service's definition of a total could be shared by every observation.

For this reason the replay also knows the expected result from the sequence of actions. Three successful increments of one should yield three. A rejected call must not contribute a fourth increment. A later increment of five should yield eight. The method result, the display and the HTTP response can each be checked against that independently derived value.

## 10. Live replacement and process restart

When a developer asks to reload an application, the manager faces two separate questions. Can the new implementation run under the existing authority and data layout? If so, at what point should it become visible? An implementation that immediately evaluates a new service and sends its view to the renderer can leave the installed version, the running code and the display in disagreement.

The current procedure is restricted to an installed, ready application with the same identifier, unchanged permissions, unchanged resources, the same schema text and a strictly higher release version. The signature tables and imports are also compared. The code uses serialized metadata for this comparison, so a reordering of fields within a compared object can cause rejection even if its abstract meaning is the same. A byte-level comparison is simple to audit for a lab demonstration. An editor that routinely rewrites schema formatting or reorders keys would benefit from a more precise compatibility policy.

### 10.1 Prepare, persist and activate

The manager sends a preparation job to the worker. The worker creates the candidate service using the same database binding. It verifies that the declared methods exist. For a view or HTTP service it also requests a candidate snapshot. A failure at that point returns an error while the previous service object is still selected. The operator is responsible for supplying cooperative application code. A constructor that performs writes or a snapshot that mutates the database could have effects before activation.

After preparation the manager stores the complete replacement package in SQLite. It then issues the activation command. The worker selects the prepared service, clears the pending reference, increments its local instance number and publishes a change generation. The document receives an observation through the watch session and reads the new view definition. React sees a different instance key and constructs the replacement subtree.

```mermaid
sequenceDiagram
  participant C as Developer
  participant M as Manager
  participant W as Worker
  participant S as SQLite catalog
  participant B as Blink
  C->>M: Version 2 with unchanged grants
  M->>W: Prepare candidate
  W->>W: Construct and check snapshot
  W-->>M: Prepared
  M->>S: Update installed package
  S-->>M: Statement completed
  M->>W: Activate candidate
  W-->>B: Publish generation
  B->>W: Read snapshot
  W-->>B: View, style and state
  W-->>M: Activation completed
  M-->>C: Active release 2
```

The notification and completion originate in different asynchronous paths. Their precise delivery order at the browser and operator is not a contract. The test waits for a local view log as well as a successful operator command before recording its interval. A command acknowledgement alone would measure a different endpoint.

There is a limit to what this protocol guarantees. The SQLite update and the assignment to the worker's active variable do not participate in one atomic transaction. A crash after the catalog update and before activation could leave a running old service and an installed new release. A subsequent cold start would obtain the stored revision. This experiment did not introduce a recovery journal for the intermediate state, nor did it simulate a power interruption during that interval.

### 10.2 The controlled change

The test creates a temporary copy of the Tally directory. It first increases the package version and changes the network flag. The manager rejects that replacement as incompatible. After restoring the flag, the test changes the SQL increment, the button text, the heading, the header fragment and the stylesheet. It performs a normal operator reload and waits for the native view to report version 2.

The original view displayed three observations, used a green accent and offered an action that added one. The new view displays a survey heading, uses a purple accent and offers a five-observation action. At the moment of replacement the stored value is still three. The test then calls the new method and obtains eight. Reader observes the same result.

![Live replacement changes the right-hand application while the task list remains mounted](_assets/genode-030-live.png)

The host measured 666 milliseconds from invoking the reload command through the check of the native view log in the retained run. This interval includes starting the Python tool, invoking the package compiler, delivering the update, preparing and storing it, notifying a local client and detecting its log entry. The replay checks for the observation at intervals of a quarter second. The sample therefore includes observation delay. It is neither a display scanout measurement nor a general prediction of rebuild time.

### 10.3 Identity as the test of continuity

The following table uses child identifiers obtained from the nested init. A dash means the child was absent from that particular report. The numeric identifiers refer to one parent lifetime.

| Observation | Tasks | Tasks UI | Tally | Tally UI | Reader |
|---|---:|---:|---:|---:|---:|
| Both views initialized | 1 | 2 | 3 | 4 | 5 |
| Version 2 displayed and exercised | 1 | 2 | 3 | 4 | 5 |
| Tally restarted | 1 | 2 | 6 | 7 | 5 |
| Tally stopped | 1 | 2 | — | — | 5 |

The first two rows show that live replacement left all five processes in the graph under their original identities. The third row is a positive control. We deliberately requested a process restart and verified that the parent actually assigned new identifiers to the intended pair. The fourth row tests retirement. A dormant worker hidden behind a closed window would still have been visible in the report.

An additional call to Tasks returned three rows after the Tally restart. The same query after Tally stopped also returned three. A responsive preserved service is stronger evidence of continuity than an unchanged numeric field alone. At the same time Reader lost the discoverable export and its attempted call reported the provider as unavailable through the unknown-export path.

A new guest process subsequently booted with the same overlay. At that point the numerical sequence began again. The restored Tally process again received child ID 3. Treating an identifier as globally unique across parent restarts would have led to the wrong conclusion. The persistence evidence is the catalog entry and the database row, together with a new boot trace and a fresh local counter.

![Cold boot loads the replacement package and the persisted value of eight with zero local clicks](_assets/genode-030-cold.png)

### 10.4 Five numbers that should not be conflated

A desktop inspector should attach a name and a scope to every numeric value used to describe an application. During the experiment, several identifiers happened to begin at one. The coincidence disappears under a selective restart.

| Number | Assigned by | Scope and reason for change |
|---|---|---|
| Package version | Developer | A new accepted source release |
| Start version or epoch | Application manager | A new requested lifetime of a service and optional window |
| Child ID | Nested init | A new child constructed by that particular parent |
| View instance | Worker | A new service object to which view actions should apply |
| Change generation | Worker | A state invalidation visible to subscribers |

The window manager additionally assigns its own handle to a client surface. The broker has a sequence of job tokens, and the Report root assigns request tokens. These are correlation values for different protocols. A complete tracing system would keep them in separate fields and attach a boot identity to observations that are retained after the guest exits.

## 11. Resource measurements and the cost of adding a window

The most useful resource figures in this experiment come from the nested parent's report. It records the requested assignment for each child, the quota visible to the child, the amount reported as used and the amount available. These quantities answer different questions. The assigned value determines whether the proposed configuration fits. Used describes the state observed at a particular sample. The difference between assignment and current quota can include resources passed on during session creation.

The following measurements are taken from the saved report named live, after the updated application returned eight. The conversion from the report's K suffix to MiB divides by 1,024. Values are rounded to two decimal places. No host resident-memory figure or V8 heap statistic enters this table.

| Child | Assigned RAM MiB | Used RAM MiB | Assigned caps | Quota caps | Used caps |
|---|---:|---:|---:|---:|---:|
| Tasks service | 64 | 31.88 | 1,024 | 947 | 79 |
| Tasks window | 2,048 | 141.00 | 3,072 | 2,424 | 135 |
| Tally service | 64 | 34.65 | 1,024 | 929 | 98 |
| Tally window | 2,048 | 141.32 | 3,072 | 2,424 | 138 |
| Reader service | 64 | 31.74 | 1,024 | 944 | 69 |
| **Sum** | **4,288** | **380.59** | **9,216** | **7,668** | **519** |

The sum of the three service usage figures is about 98.27 MiB. The sum for the two windows is about 282.32 MiB. In this particular deployment the two window processes account for approximately 74 percent of the five children's reported use. The marginal observation is worth stating carefully. An extra headless service in this sample occupied about 32 MiB, while a separate Blink client occupied about 141 MiB. The five processes are not a complete accounting of the desktop.

The fixed manager, Records, the outer runtime, the nested init, Atlas, the window manager, the network stack, the driver components and the depot ROM service are outside this subtotal. Shared mappings and storage held by a server complicate any attempt to infer physical page consumption by adding per-child counters. These measurements also do not reveal how much of the memory belongs to live JavaScript objects, allocator pools, graphics buffers or the executable's mapped pages. That would require additional instrumentation in each relevant owner.

### 11.1 Inspecting one row without rounding

The Tally window is an instructive example. The report contains the following data.

```text
+ child tally_ui | binary: blink_window | version: 2 | id: 4
  + ram  | assigned: 2G   | quota: 2140068872 | used: 144712K | avail: 1991883784
  + caps | assigned: 3072 | quota: 2424       | used: 138     | avail: 2286
```

Multiplying 144,712 by 1,024 gives 148,185,088 bytes. Adding 1,991,883,784 bytes available gives 2,140,068,872 bytes, the quota field. The original 2 GiB assignment is 2,147,483,648 bytes. The difference of 7,414,776 bytes is outside the quota visible in that row. The report alone does not subdivide this difference by recipient.

The same consistency check works for capabilities. The window had 138 used and 2,286 available, which add to 2,424. Its initial assignment was 3,072. If we tried to choose a safe capability budget based only on the used count of 138, we would overlook the difference of 648 between assignment and current quota, as well as transient costs during construction. The observed running state gives a useful lower bound on the scale of the problem. It does not provide a safe minimum for every startup sequence.

### 11.2 A resource failure before the first application starts

The first allocation plan inherited the old Studio allowance of 10,000 capabilities for a single Blink client. The new system needed two clients and several services, so the initial experimental configuration reserved 30,000 capabilities for fleet. The application-level arithmetic appeared to fit inside that new budget. It omitted the simultaneous requirements of the rest of the Sculpt runtime.

The console supplied the following observations in order.

```text
shell: configured caps exceed available caps, proceed with 3928
pad: configured caps exceed available caps, proceed with 0
PD session (label="wm", ram_quota=196608, cap_quota=13) unavailable
```

The trace subsequently recorded an illegal read at address zero in the runtime entrypoint. We observed the failure in the same boot as the exhausted parent allocation. We did not isolate the exact instruction path responsible for the read. The evidence supports a resource admission problem and a failure to recover cleanly in that configuration. It does not establish a general cause for unrelated mapping faults in earlier experiments.

The corrected allocation gives fleet 12,288 capabilities. Each of the three service instances receives 1,024, and each of the two renderers receives 3,072. The target graph therefore requests 9,216 in total, leaving a difference of 3,072 for the parent and further allocations. The generator also withholds at least one service budget from the admission calculation. Its RAM limit is the 5 GiB parent allocation less 64 MiB, and its capability limit is the corresponding parent count less 1,024.

We tested this renderer assignment without establishing a minimum. The earlier stable single-window reports showed usage on the order of a hundred capabilities. The five-child run subsequently showed the larger difference between initial assignment and remaining quota. A production sizing study would vary the quotas independently and record the transient maximum over repeated startup, restart and input workloads.

### 11.3 What changed after stopping Tally

The stopped report contains the three surviving children. Tasks reports 32,644 KiB, its window 144,380 KiB and Reader 32,504 KiB. This subtotal is 204.62 MiB when rounded to two decimals. The two removed rows accounted for about 175.97 MiB of the previous child subtotal. Those figures describe which reported charges disappeared with the children. They do not establish that the host immediately returned the same number of physical pages to Linux.

This is one reason that a resource dashboard should include the observed object set beside its aggregate. An empty report can mean a missing provider, a moment during initialization, or a failure in observation. A reported drop accompanied by successful retirement messages and continued replies from the remaining services has a more precise interpretation.

## 12. Measuring a broker call

The command `studio profile tally` returned this object during the first boot.

```json
{"completed":4,"failed":0,"totalUs":120399,"lastUs":7032}
```

What exactly completed four times? It helps to reconstruct the sequence before using a profiler value as evidence. The operator issued three successful increments. Reader made one successful observation. The operator also asked Reader to attempt an unauthorized increment and supplied an argument with the wrong type directly to Tally. The latter requests produced errors. Neither reached Tally's worker. Tally therefore has four completed calls and zero failed calls at this point in the experiment. The rejected calls can be observed elsewhere.

### 12.1 The unit of measurement

The manager records the start time in `dispatch`. At this point it has selected the provider, verified that the worker is ready to receive a job and removed its pending receive function from the application record. It assigns a job token and resolves the pending receive. The native transport must deliver the command. The worker can now execute the handler, use the database, submit a request of its own, and produce a reply. It supplies the token with the reply as it requests its next job.

The manager encounters the other end of the interval in `receive`. It compares the submitted token with the in-flight job and, for a call, computes elapsed time. It adds the duration to the accumulator before completing the promise held by the original caller. In particular, the subsequent result type check in `invoke` happens after the manager has already updated the profile. A transport-level completion with a malformed result could be counted as completed even though the higher-level invocation rejects the result.

```text
operator starts command
    manager parses request, finds provider, checks arguments
    ┌ start time recorded in dispatch
    │   worker receives job
    │   handler executes and obtains any external results
    │   worker sends result with token
    └ elapsed time recorded in receive
    manager settles promise and checks result type
operator receives response
```

The interval includes scheduling delay and time spent waiting on other services. It excludes the operator's process startup and the initial work of finding and authorizing the provider. A profiler intended to predict terminal response time would need to measure both ends at the operator. A profiler intended to account for worker CPU time would need scheduling or execution counters. The dispatch measurement answers a third question. For how long did the manager have a particular call outstanding against this provider?

### 12.2 Reconstructing the accumulator

The corresponding serial log records the following intervals, in order. The replay program supplies the method names by issuing the operations sequentially. The log lines themselves carry the application name and outcome.

| Operation in replay | Duration in µs | Running total in µs |
|---|---:|---:|
| First increment | 27,900 | 27,900 |
| Second increment | 54,708 | 82,608 |
| Third increment | 30,759 | 113,367 |
| Read from Reader | 7,032 | 120,399 |

The arithmetic mean is 30.09975 ms. That number mixes two different methods, one of which updates persistent state. Even the three increments cover a wide range. The second increment occupied the provider for nearly twice as long as the first. These four calls verify the counter semantics. They are insufficient for estimating a typical user-visible latency, a tail percentile, or a maximum request rate.

The nested observation offers a more informative comparison. The manager recorded 14,462 µs against Reader. Its call to Tally occupied 7,032 µs of this interval. The first duration includes the second.

```text
elapsed from Reader dispatch                                    14,462 µs
Reader  |--------------------------------------------------------------|
Tally            |----------------- 7,032 µs ----------------|
        | before |                                          |  after   |

        before + after = 14,462 − 7,032 = 7,430 µs
        Position of the inner interval is schematic.
```

The remaining 7,430 µs combines all the work and waiting outside the Tally interval. It includes the path from the manager into Reader, Reader's request back to the manager and the eventual return from Reader. There is no timestamp here that divides the residual into those parts. Adding the two inclusive durations would assign 21,494 µs to an operation that occupied Reader's dispatch slot for 14,462 µs. The double counting would equal the entire inner interval.

The denied request gives a useful second example. The attempt through Reader appears as `rpc grant us=1200` in Reader's log. The outer method was dispatched and returned an error. The inner invocation failed the import check before dispatch. Recording failures at the point where they occur preserves that distinction. If a dashboard presents the provider counter as a count of all requests attempting to reach that provider, it will omit the denied request.

### 12.3 A measurement that would support optimization

To determine whether a change improved these calls, I would first keep the two operations separate. Run reads against a fixed database state. Exercise increments against equivalent starting images and record the persistence settings. Use a run identifier, the application epoch and the per-job token to correlate traces within one manager lifetime. Carry the outer token as a parent reference when submitting the nested request. The current serial excerpt permits manual correlation because the replay runs in a known order. Concurrent traffic would invalidate that inference.

The next instrumentation points belong where a question remains unresolved. A pair of timestamps around the SQLite operation would bound the contribution of storage. Timestamps on entry to and return from the JavaScript handler would isolate the interval in which application code can make further calls. The clocks would need a known relationship before subtracting timestamps across processes. Measuring each duration at one endpoint, as the manager does here, avoids that particular dependency.

Finally, separate an instrumented run from one that emits only aggregated results. The console, the log buffer, the CLI and the guest all consume resources. A comparison should include host load, CPU placement, the virtual CPU count and the storage backing. The measurements in this report were taken on a working development host with two virtual CPUs assigned to the guest. They establish a functional baseline for this deployment. They cannot isolate the cost of a Genode IPC, a V8 function call or a kernel transition.

## 13. Constructing and reproducing the experiment

The development machine already had a Genode source checkout, port sources, toolchain, build directory, prepared depot and the outputs of earlier V8, Chromium and Atlas builds. The Fleet run reused those inputs. The image is an x86-64 Sculpt system running on Genode's base-hw kernel under QEMU with KVM, two virtual CPUs and 12 GiB of guest RAM. The application lifecycle work does not depend on a fresh compile of every Chromium translation unit.

The distinction matters for reproducibility. One experiment asks whether the system can assemble a bootable image and run this workload with the selected artifacts. A separate experiment asks whether every dependency can be regenerated starting with a clean machine and a source revision. The run described here answers the first question. The public repository contains the project changes over a pinned Genode revision. Building the entire dependency set requires the earlier preparation steps.

### 13.1 The defect that passed a disk check

The first failed image is worth keeping alongside the successful ones. The manager could accept commands. An application could enter the starting state. There was no useful report of its children. At that moment the same evidence was compatible with several explanations. A faulty config generator could have omitted the children. A report route could have targeted the wrong service. The nested init executable might never have run.

![Sculpt identifies the unresolved Fleet package during the failed deployment](_assets/genode-030-missing-fonts.png)

Sculpt displayed `corrupt lab/pkg/fleet/local`. The fault was in the deployment package. The package contained runtime declarations for modules whose files the listed archives could not supply. The missing files included DejaVu and Lato fonts used by the graphical runtime. The disk check had succeeded for the files selected for copying. It could not detect an input that the selection omitted in the first place.

The staging script now collects the additional raw assets from the prepared Notebook package, including the license texts. It also checks the relation between the declared ROMs and the archives. In simplified form, the check is as follows.

```text
write the runtime and the list of package archives
resolve each listed archive to its directory in this depot
for each ROM in the generated runtime
    look for its module in the resolved directories
    if the module is absent
        identify the package and the missing module during staging
```

This is a check for the flat archive lists used by this deployment. A general implementation of depot resolution belongs in Genode's depot tools. The local test has a more limited purpose. It exposes the missing filename before spending time packing and booting another disk. The existing image readback still matters. A correct archive selection cannot establish that the correct bytes reached the disk.

The next failed boot exposed the capability budget problem discussed earlier. The two failures became visible at different stages. Correcting the archive list allowed the deployment to advance far enough to encounter a resource constraint. Combining both symptoms under a single application startup timeout would have obscured the order.

### 13.2 What the build and boot scripts do

The numbered scripts are in the GENODE-030 ticket. Run them from the prepared Genode source root. The ticket hierarchy must remain intact because the scripts refer to earlier experiments by relative path. In the following commands, `TICKETS` names the absolute path to the directory containing the December 18 tickets. The Genode root and the ticket repository can reside in different directories.

```sh
scripts=$(echo "$TICKETS"/GENODE-030--*/scripts)
app=repos/gems/experiments/workspace/studio
tmux new-session -d -s build-fleet "bash '$scripts/01-build.sh'"
```

The normal build invokes the earlier serial, native window, service and desktop build steps. It checks the Atlas frontend, stages the desktop, generates the manager and Fleet packages, runs the HID configuration check and calls the existing image packer. The `staged` argument skips the prerequisite build steps. It is useful after a change confined to staging when the native outputs are known to be current. Using it after changing the native HTTP handler would leave the wrong program in the image.

The recorded readback includes the hashes of the image and the four executables most relevant to this experiment. The dependency check examined 28 ELF files and the depot paths for Qt. The dynamic dependencies reported for both `blink_window` and `desktop_shell` included expat, the Genode loader, libc, libm, NSS and the C++ runtime. The standalone `js_service` listed the loader, libc, libm and the C++ runtime. These are observations about the packaged artifacts. A dynamic dependency listing alone cannot describe every source file compiled into an executable.

After the build succeeds, use a fresh overlay name for a new experiment. The following example assumes that the Fleet guest, its local host port and the named tmux session are available.

```sh
tmux new-session -d -s fleet30 "bash '$scripts/02-boot.sh' fleet fleet30 my-desktop"
```

The first argument selects the packed image. The second names this guest and its sockets. The third selects the writable disk overlay. The launcher holds a lock while QEMU runs. Keep the backing image unchanged while the overlay is in use. A second launch against a new overlay is useful for repeating the initial conditions. A recovery test requires the same writable overlay.

### 13.3 Two ways to run the workload

For interactive inspection, wait for `Fleet ready packages=` in the serial log. The following commands start the version-one packages on an empty catalog. The CLI's default socket corresponds to the guest name `fleet30`.

```sh
for id in tasks tally reader; do
    "$app/studio" install "$app/apps/$id"
    "$app/studio" start "$id"
done
"$app/studio" list
```

Wait until all three services report ready. Then inspect each observation channel separately.

```sh
"$app/studio" call tasks add '"Check the task list"'
"$app/studio" call tally count null
"$app/studio" discover reader
"$app/studio" call reader read null
"$app/studio" logs reader
"$app/studio" profile tally
"$app/studio" inspect tasks
curl http://127.0.0.1:8082/
"$app/studio" restart tally
```

The task title is a JSON string passed as a single shell argument. The word `null` is the JSON value expected by the counter method. The HTTP listener presents the public snapshot. Administrative commands use the private operator socket. The CLI can target a different guest with `--socket` followed by its socket path.

For the automated experiment, start with a separate empty overlay and omit the manual installations. The replay performs its own installation and makes assertions about the initial values. Run the following phases in order, with the guest shutdown and relaunch between them.

```sh
python3 -B "$scripts/06-replay.py" fleet30 initial
# Shut down this guest using its monitor and wait for QEMU to exit.
# Start it again using the same image, guest name and overlay name.
python3 -B "$scripts/06-replay.py" fleet30 recover
```

The initial phase waits for the manager, installs the packages, checks the worker and window identities, drives the methods, builds the replacement, exercises the rejection cases and stops Tally after a selective restart. The recovery phase checks the catalog before starting the applications again. The replay uses the monitor helper from GENODE-006 for screenshots. F12 dismisses the initial Sculpt component view. A headless guest can therefore produce the same visual evidence without a graphical QEMU console on the host.

The strongest assertions depend on the two phases being different. The first requires an empty catalog. The second requires the three installed packages in the stopped state. Reinstalling a package during recovery would compromise the test of catalog persistence. Recreating the task list would compromise the test of application data persistence. The second phase reads the existing values before generating any new workload.

## 14. What this implementation establishes

It is useful to express the result as a collection of claims with different evidence requirements. A screenshot establishes that pixels appeared on the display. It says little about which process owns those pixels. A child report establishes the existence of a particular set of children as observed by their parent. It says little about whether their application data is correct. The experiment becomes persuasive when each observation is tied to the part of the system that generated it.

| Claim | Supporting observation | Remaining uncertainty |
|---|---|---|
| Two independent applications can display documents at once | Two native window children, two Atlas mounts and a frame containing both views | Long-running input, focus and resize behavior under load |
| A service can participate without a graphical process | Reader has a worker, a successful call and no view child | Workloads with many simultaneous providers |
| Application authority can differ by method | Reader discovers and invokes total, while the attempt to invoke count fails | Treatment of hostile application code and compromised trusted components |
| A release can change behavior without a process restart | Unchanged child identities, updated view and a change in increment from one to five | Interruption between persistence and activation |
| A selected pair can restart independently | Two new child identities, three surviving identities and continuing calls | Unexpected process death during a pending job |
| The data and the active release can outlive the guest | Recovered catalog, three tasks, version two, total eight and zero local clicks | Abrupt power loss during a storage operation |

### 14.1 The remaining shared dependencies

A process boundary allows the parent to manage a particular child's lifetime and restrict the sessions it can open. It does not remove dependencies on common services. Consider the outcome if the manager stops responding. Each worker may still exist according to init, but a call that requires broker participation cannot proceed. The same distinction applies to storage. A separate database per application provides a data boundary within a shared records service. The availability of that service still affects several applications at once.

The present broker associates one outstanding job with a provider. This simplifies the behavior of a stateful JavaScript service. The next receive both acknowledges the preceding job and makes the provider available again. It also makes progress dependent on a reply. A worker that never returns can leave an unresolved promise. Administrative work serialized behind that promise may wait as well. A controlled stop issued after a successful call exercises a different path from an unexpected exit during that call.

The first recovery experiment I would add is a deliberately interrupted read. Record the parent report, the outstanding token and the manager's view of readiness, then terminate the selected worker while the read is outstanding. Observe whether an unrelated administrative request can still complete. The separation between a read and a mutation is important here. Repeating a read is generally easier to reason about. Repeating an increment whose commit status is unknown can change the counter twice. Any retry design must first specify which operation owns the durable record of completion.

### 14.2 The trusted package assumption

This prototype accepts trusted application packages supplied by the local operator. The operator can install executable JavaScript and change which release is stored. Protecting access to that interface is as important as restricting the HTTP listener. The fact that a package declares its imports helps the manager construct a policy. It does not supply independent evidence of the author's identity or of the operator's intention to delegate those rights.

The method type system is deliberately small. It checks declared scalar arguments and results and supports the examples in this application set. A future service that transfers a collection of records would need a data contract for that collection. Passing a serialized object through a string argument would lose the benefit of checking its structure at the broker. Deciding where to validate the structure requires knowing the actual consumer and the cost of decoding the data.

The same limitation appears in live replacement. A compatible manifest can establish that the manager sees the same declared interfaces and resource needs. It cannot prove that new code interprets an existing database correctly. The counter intentionally kept its schema and changed a simple update expression. A deployment that replaces one table layout with another would require a migration protocol and tests at each point where a restart can interrupt it.

### 14.3 Why the small workload was useful

Three programs were sufficient to make different aspects of identity observable. With only Tally, restarting the entire deployment could produce a plausible demonstration of persistence. Tasks supplies a surviving application with a separate window and a known data set. Reader supplies an independent caller whose permission can be narrower than the operator's. The HTTP endpoint supplies an observation outside the GUI. These roles make a larger class of implementation errors detectable without increasing the complexity of the application logic.

The first image failure, the capability shortage and the HTTP authority mismatch each occurred outside the JavaScript methods that implement the counter. They surfaced through different instruments. The package failure was visible in Sculpt. The capability shortage appeared in parent logs. The authority mismatch was isolated by sending two requests to the same listener. The important engineering outcome is that these instruments can be used together with a deterministic sequence of application operations.

## 15. Source and evidence guide

The following links select the public source snapshot at revision `5427632`. The experimental Genode checkout used for the image was `fe8cbb5`. These identifiers come from different repositories. The public repository distributes a source overlay and experiment records, while the working Genode checkout includes the upstream tree. The [upstream revision file](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/UPSTREAM) identifies the base for the overlay.

### Read the code in execution order

1. **Boot and packaging.** Open the [Sculpt configuration](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/sculpt/fleet-pc.sculpt) and the [deployment description](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/sculpt/deploy/fleet) together. Then inspect [`fleet/stage.py`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/fleet/stage.py) to identify the package archives, the startup modules and the checks performed before the image is written.
2. **Application authoring.** Compare [`apps/tally/service.ts`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/apps/tally/service.ts) with [`apps/reader/service.ts`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/apps/reader/service.ts). Follow the package through [`build.mjs`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/build.mjs), [`studio`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/studio) and [`deploy.py`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/deploy.py). The earlier [`supervisor.js`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/supervisor.js) contains the single-application baseline.
3. **Process management.** Start with [`fleet/manager.js`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) and [`fleet/policy.js`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/fleet/policy.js). Follow the configuration across [`services/include/graph.h`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/include/graph.h). Read the matching worker path in [`fleet/worker.js`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/fleet/worker.js) and the native entry point in [`js_services/src/app/js_service/main.cc`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/js_services/src/app/js_service/main.cc).
4. **Calls and storage.** Compare the broker with [`services/include/agent.h`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/include/agent.h), [`services/include/channel.h`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/include/channel.h) and [`services/include/database.h`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/include/database.h). Follow a database operation to [`services/src/app/records/store.cc`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/src/app/records/store.cc). The HTTP request boundary is in [`services/include/http.h`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/services/include/http.h).
5. **Presentation.** Follow [`client.tsx`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/workspace/studio/client.tsx) into the native [`blink/src/app/blink_window/main.cc`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc). Compare the native desktop in [`desktop_shell/src/app/desktop_shell/main.cc`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/desktop_shell/src/app/desktop_shell/main.cc) with its React policy in [`desktop_shell/ui/main.tsx`](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/genode/repos/gems/experiments/desktop_shell/ui/main.tsx).

The upstream portions of the investigation can be reproduced in the pinned checkout. Read `repos/os/src/init/main.cc` for the consumer of the generated configuration and `repos/os/src/init/init.hsd` for the configuration vocabulary. The child lifecycle is implemented in `repos/os/src/lib/sandbox/child.h` and `child.cc`. Read `repos/os/include/os/dynamic_rom_session.h` for the publisher used by the native manager. The existing deployment in `repos/gems/sculpt/deploy/nano3d` provides a small example of a configuration producer. The implementation in `repos/gems/src/app/depot_query/main.cc` explains why a missing ROM is visible before the application has an opportunity to initialize.

### Compare the records

- The [build script](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/scripts/01-build.sh) and [boot launcher](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/scripts/02-boot.sh) specify the image preparation and virtual machine parameters. The [run transcript](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/evidence.txt) records executable hashes, the first boot, the transition sequence and the second boot.
- The [host exercise](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/scripts/04-host.mjs) and [storage test](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/scripts/80-storage.cc) allow a developer to examine service and storage behavior independently of the VM. The [guest replay](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/scripts/06-replay.py) connects the separate observations and checks the lifecycle.
- Compare the [initial child report](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/baseline.txt), [live replacement report](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/live.txt), [restart report](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/restart.txt) and [stopped report](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/stopped.txt). Then use the [cold report](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/cold.txt) with the second-boot transcript. The [first-run log](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/first-run.txt) contains the individual dispatch intervals. The [resource failure log](https://github.com/wesen/sculpt-lab/blob/542763298da9565074168d7a0259a405b3593cab/ttmp/2026/12/18/GENODE-030--independent-javascript-applications-on-sculpt/sources/budget.txt) records the earlier deployment problem.

A useful final check is to cover the application names in the screenshots and work through the child reports first. Determine which two processes changed, which three survived and which values can be recovered from disk. Then inspect the pictures and the HTTP response. Together they establish the central result of this experiment. A developer can change a JavaScript service and its rendered document, restart that particular pair, and recover its durable state while other applications retain their own identities and data.
