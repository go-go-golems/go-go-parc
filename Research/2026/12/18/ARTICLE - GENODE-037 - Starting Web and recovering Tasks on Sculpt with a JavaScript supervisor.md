---
title: "Starting Web and recovering Tasks on Sculpt with a JavaScript supervisor"
created: 2026-12-18
type: article
status: active
tags: [article, genode, sculpt, v8, supervision]
tickets: [GENODE-037]
---

# Starting Web and recovering Tasks on Sculpt with a JavaScript supervisor

Starting Web in the guest launched five workers in order. Indexer became ready first. Notebook followed, then Pulse, Tasks and finally Web. Later the operator asked the Tasks worker to exit. Fleet observed the exit, replaced Tasks and received its new readiness message 319.226 milliseconds after the first exit record in the manager's log. When that replacement exited, Fleet stopped the application. An attempt to uninstall Tasks failed with `required by web`. Asking to start the already running Web service brought Tasks back under a new execution identity. Web retained its original identity.

These events exercise three separate decisions in a small operating system. A package manager decides what can be installed. A launch planner decides which components have to become available before a selected application can run. A supervisor decides what to do when one of those components exits. In this implementation the three decisions occur in a JavaScript program running in its own Genode component. A separate instance of Genode init actually starts and retires the workers and their graphical clients. The experiment gives us enough evidence to follow a request across both programs, identify which state survives a restart and distinguish a working recovery mechanism from a general solution to service availability.

![The Tasks window beside the Atlas activity list after recovery](_assets/genode-037-activity.png)

*Figure 1. Atlas shows the most recent activity first. Read the Tasks records from the bottom of the group upward. The first exit concerns epoch 4, the automatic restart creates epoch 10, the second exit stops the application and a later request starts epoch 11. The Tasks window at right displays release 1 and instance 11. The empty task list is visible evidence of a functioning window. It does not establish preservation of task data across a failure.*

## 1. The application, the worker and the supervisor

The word *application* has several meanings on this desktop. In the Atlas library, Tasks is a named item that a user can start or stop. In the package catalog, Tasks is a serialized release containing executable JavaScript, visual assets, a database declaration and a method interface. In the process report, a running graphical Tasks application occupies two rows. One is a worker called `tasks`. The other is a Blink client called `tasks_ui`. A single user action can change the state of both children.

The worker runs the application service in a standalone V8 runtime. Its job includes processing typed method calls, updating state and preparing data for the interface. The graphical client runs a local HTML document through Blink and uses V8 for the JavaScript in that document. It receives application state through a routed session to the worker. Each process has its own lifetime, resources and service connections. The common manager treats them as a single unit when it changes the application lifecycle.

Web provides a useful contrast within this system. It is a headless worker with a network route. It has no `web_ui` companion. Its HTTP responses contain application data obtained through methods offered by other workers. The package declares three imported methods. A service that supplies one of those methods can itself depend on a further provider. Starting Web consequently requires more than creating the process that owns its network connection.

The supervisor maintains a current description of the application instances it expects to be running. It receives observations from the program that owns the actual children. When the observations include a termination, it checks whether the identity of the terminated child still matches the current execution. If the match holds, it applies the recovery policy. This separation explains how JavaScript can supervise processes without implementing process creation, a scheduler or a kernel.

### The components in the experiment

The guest is Sculpt running on Genode's x86-64 base-hw kernel under QEMU with KVM. The integrated launcher used two virtual CPUs and 12,288 MiB of guest RAM. The standalone V8 service runtime, the native application window and the Atlas desktop are project components built from local sources. The graphical clients use the project's source-built Chromium document renderer. The lifecycle policy is JavaScript packaged with a native service runtime. The nested init that receives its configuration is a Genode depot component.

The administrative operator reaches the manager over a private QEMU channel. The Atlas desktop has a separate routed request session. The networked Web application exposes selected JavaScript functionality. No administrative command in the experiment is submitted through its public HTTP interface. The distinction matters for both the implementation and the interpretation of the test. A controlled process exit is an explicitly requested operation on the private operator path.

```mermaid
flowchart TD
    O[Host Studio operator] -->|private QEMU terminal| M[Fleet manager]
    A[Atlas desktop] -->|desktop Report session| M
    M -->|catalog and settings| D[Records and SQLite]
    M -->|configuration ROM| I[Nested Genode init]
    I -->|child state report| M
    I --> W[Web worker]
    I --> T[Tasks worker]
    I --> U[Tasks Blink client]
    I --> N[Other workers and windows]
    W -->|method request| M
    M -->|job through waiting request| T
    U -->|view requests| T
    U -->|Gui session| G[Genode GUI]
    A -->|layout and focus| G
```

The two directions between Fleet and init are the basis of the design. Fleet publishes configuration describing the children it wants. Init reports facts about the children it operates. These messages have different formats, different producers and different timing. A published configuration can request a component that has yet to become operational. A report can contain information about a previous execution that the manager has already replaced.

| Participant | Main responsibility in this study | Observation it can supply |
| --- | --- | --- |
| Host Studio operator | Submit trusted packages and administrative commands | Command replies, catalog entries and inspection results |
| Atlas | Present package review, launch controls and activity | Which package the user selected and which view is visible |
| Fleet manager | Validate packages, decide dependencies, route calls and recover exits | Epochs, readiness, recent activity and generated configuration |
| Nested init | Create and retire child components under the configuration | Child names, binary names, version fields, IDs, exit values and resource use |
| Records | Persist packages, settings and application data through scoped database operations | Data reloaded on another boot |
| Worker | Initialize a service and receive method calls | Readiness through its first waiting request and individual job responses |
| Blink client | Construct and draw a graphical interface | A registered graphical view, rendered state and user actions |

There are two useful ways to read this table. To diagnose an application that appears in the library but has no window, first determine whether it declares a window, then examine the running entry, then the child report and finally the GUI registration. To diagnose a failed method call, begin with the caller's declared imports, the selected provider's exported signature, its readiness and whether it currently has an outstanding request through which a job can be delivered. A screenshot alone cannot answer either question completely.

## 2. The identities that make recovery possible

A package can be installed, launched, reloaded, stopped and launched again. The catalog still has to answer which release is installed. The manager separately needs to know which execution is currently allowed to issue requests and receive jobs. Genode needs a way to distinguish two native children that happen to have the same name at different times. Atlas needs a handle for the particular native window it can place on the screen.

A reliable trace keeps these identifiers separate. In the experiment, the string `tasks` remains stable. The operator reports a release version of 1 throughout the controlled failures. The worker epoch changes from 4 to 10 and then to 11. The final inspection shows the worker with Genode child ID 18 and its companion with child ID 19. The version on both child rows is 11. The number 11 in that report is the value the manager placed in init's version field. It denotes the current execution, even though the installed application is still release 1.

| Identifier | Example in the run | Assigned by | When its meaning changes |
| --- | --- | --- | --- |
| Package ID | `tasks` | Package author and catalog | A different application uses a different ID |
| Package version | 1 | Package release | An accepted replacement can advance it |
| Manager epoch | 4, 10, 11 | Fleet's instance counter | A new instance is created within a manager lifetime |
| Child configuration version | 11 for both `tasks` and `tasks_ui` | Fleet's graph generator | The pair is replaced together |
| Child numeric ID | 18 and 19 | Nested init | Init creates particular child objects |
| UI instance | 11 on the final Tasks window | Worker bootstrap and activation | A new worker supplies an initial value, and a live activation can advance it |
| Window registration | A handle for `fleet/tasks` | Graphical window infrastructure | The previous view is removed and a new view registers |

An epoch is a number allocated from one manager-wide counter. The intervening applications explain the apparent jump from 4 to 10. Web, Files, Console, Monitor and the developer project had already received 5 through 9. The counter is local to a manager lifetime. A reboot constructs a fresh manager and a fresh sequence. Reading a historical trace therefore requires identifying the boot as well as the epoch.

The value zero has a special role in the user-facing description. A package with no entry in the running map is reported as stopped with epoch zero. A log line such as `stop epoch=0` describes that resulting absence. There was no replacement worker numbered zero. The line immediately before the stop records retirement of the actual preceding epoch.

The worker maintains an additional UI instance value. At boot, `epoch=instance=r.epoch` sets both from the manager's reply. A successful live activation subsequently increments the UI instance. A view action includes the instance for which it was prepared. The worker can reject an action from an earlier UI instance after a replacement. The manager continues to use the execution epoch when it identifies the worker. Treating a live reload and a process restart as the same transition would lose this distinction.

### Which state survives the life of a process?

The manager has four maps whose separate purposes are visible in the source. `installed` contains accepted package definitions. `staged` contains candidates waiting for a decision. `running` contains the current execution objects. `logs` retains recent messages for the current boot. A separate array of events supports the activity panel. The persistence boundary runs through database operations that store the package catalog and the selected desktop settings.

```text
Catalog entry                         Execution entry
    id                                    package reference
    title                                 epoch
    release version                       ready flag
    resources                             readiness listeners
    imports and exports                   pending wait
    database and network choices          current job and token
    worker and view source                counters for calls
    presentation assets                   recovery used, when applicable
```

A staged package can exist before its first installation. An installed package can be stopped. A running package can be waiting for its first request. A pending replacement can coexist with an installed, running release. Those are separate facts, and the manager represents them independently. A single enumeration combining every possibility would also need to account for pending candidates, active generations and whether recovery has already been used.

The installed catalog is stored in a SQLite table with a text primary key and a serialized package. The manager obtains it through the Records interface. On restoration the manager reads each package, validates it and populates the in-memory catalog. A separate table stores the desktop settings, including the selected program list. Restoring an execution means creating a new worker from a package. The old V8 heap, pending promises, native connections and per-process counters are not reconstructed by that operation.

These lifetimes explain a common debugging error. Seeing Tasks in a fresh library after a reboot demonstrates that the catalog was available. Seeing a new Tasks process indicates that startup occurred. Seeing the expected tasks in the application would require a separate check of its stored data. The controlled failure test in this report concerns the first two questions. It does not perform an application-data recovery test.

## 3. From an application directory to a reviewable package

The Studio build reads a manifest and bundles the service implementation. For graphical packages it also prepares a view, style data and HTML content. A package with private storage can supply a schema. The resulting object contains both descriptive metadata and JavaScript source. The application builder checks the module shape and serializes the package for delivery. This prototype assumes trusted, locally prepared application code. Review presents requested authority and resource costs to an operator. It is not a mechanism for proving arbitrary uploaded code safe to execute.

The manager checks identifier forms, positive release versions, title shape, declared resource amounts and the requested kinds of access. The ID syntax permits a lowercase initial letter and up to 31 following lowercase letters, digits or underscores. An application ID ending in `_ui` is reserved because the graph generator constructs a companion name by appending that suffix. The check also requires each import to contain a provider name and method name. Each export declares a supported argument and result signature. The signature language accepts scalar values and nonempty flat records of those scalar types.

The worker service and, when present, the view pass a JavaScript syntax check. In the final source a compilation error identifies either `service.js` or `view.js`. Compiling a function for a syntax check is different from invoking the application factory. During worker preparation the factory actually receives the available API, constructs a service and exposes functions. Only then can the worker check that the methods declared in its manifest exist as callable methods.

The following abbreviated package declaration shows the Web application's dependencies. The actual manifest also names resource requests and the application version.

```json
{
  "id": "web",
  "version": 1,
  "database": "none",
  "window": false,
  "network": true,
  "resources": { "ram": 64, "caps": 1024 },
  "imports": ["notebook.summary", "pulse.next", "tasks.summary"],
  "exports": {}
}
```

An import serves two purposes in Fleet. It records which service method this caller is permitted to invoke, and it creates an edge in the startup plan. This is a deliberate simplification for the current application set. Even a method used by an infrequent HTTP route contributes a mandatory startup dependency. Pulse illustrates the consequence. The ordinary Web snapshot reads Tasks and Notebook. A separate route streams samples from Pulse. The planner still launches Pulse before Web because the import declaration is explicit.

### The size of a package depends on the transport

There are several serialized representations of the same application. The operator sends one JSON command containing the package. A catalog operation can embed JSON text as an argument inside another JSON message. Quotes, backslashes and non-ASCII text can change the wire size. A manifest that appears short in a text editor is insufficient evidence that all of its encodings fit.

The private operator path uses a local Unix socket connected through QEMU to the guest. `deploy.py` encodes compact JSON using UTF-8 and places a newline after the payload. Its payload bound is 65,536 bytes. The native channel uses `16 * 4096` bytes, and the native V8 host entry checks the UTF-8 byte length before accepting a string. The packaging step also evaluates a nested serialized form and leaves the existing 2,048-byte allowance for surrounding data. This is the project's current build policy. The host experiment supplies a direct measurement for one multibyte example, rather than an estimate of every possible serialized expansion.

The host manager test includes 8,192 copies of the character 漢 in a source comment. These characters alone occupy 24,576 UTF-8 bytes. The captured SDK message for the completed example occupied 25,020 bytes. The test also reopens the project and compares the returned source with the original. The size check concerns a serialized SDK operation. It does not measure the native code footprint of the resulting application, and it should not be used as a capacity estimate for the heap.

### Three decisions at the desktop

The operator installed seven applications and submitted Monitor for review. The manager's response to staging identified `monitor` and version 1. No Monitor process was launched by that response. In the activity stream the corresponding message reads `Fleet monitor pending installation`. The Atlas Review tab reads the pending part of the catalog snapshot and exposes the choice to install or decline the candidate.

![Atlas Review identifies Monitor release 1 and lists separate worker and window budgets](_assets/genode-037-permissions.png)

*Figure 2. The revised review surface in the follow-up guest shows the title, package ID, version, requested application features and separate worker and window assignments. This later capture documents the final display. The detailed exit timings below are from the first integrated run.*

The Monitor package asks for a graphical window. It has no network connection or private database. The worker requests 64 MiB and 1,024 caps, and Fleet assigns the companion a further 704 MiB and 2,048 caps. Showing only the worker's resource request would omit most of the assignment associated with the application. The updated review panel names both amounts. The general panel also displays declared imports and identifies the special shared-text operations available to Files and Notebook.

The selected ID and version travel back to the manager. Its `apply` operation looks up the candidate and checks that the selected version is still present. For a new package, approval follows the ordinary install path and writes the catalog entry. For an existing installation, the manager follows the compatible live-reload path. Decline removes the candidate. A second attempt to stage the same pending version is rejected in the revised manager until that decision has been made. The test verifies the same-version check and a mismatched-version approval. The identity check is a check of current ID and version. It is not a content signature or a durable audit trail of the approval.

![The Atlas search result lists Monitor as stopped after approval](_assets/genode-037-search.png)

*Figure 3. The first guest now lists eight installed applications. Searching for Monitor finds the accepted release with status stopped. The separate Start action is visible. The operator pressed Enter to launch it.*

After approval the stopped application appears in the library. In the exercise, keyboard search selected Monitor and Enter launched it. The manager subsequently reported `monitor start epoch=8` and `monitor ready epoch=8`. A later console project received epoch 9. The sequence demonstrates the distinctions among staging a candidate, retaining an installed package and running an instance. The visible status in Figure 3 is particularly useful because the intermediate state would be easy to miss in a script that immediately followed installation with startup.

### The trusted route into the manager

Atlas calls the same administrative implementation as the operator for the subset exposed to the desktop. The connection originates in the native desktop shell, which constructs a channel labeled `desktop`. The Sculpt option routes that report to the manager. The manager obtains the actual request label using the native host operation and recognizes `shell -> desktop` paired with the desktop operation. The label comes from the session routing infrastructure. A field called `id` inside the JSON body only identifies the selected target.

Workers follow a different path. The manager recognizes a routed label such as `fleet -> tasks -> control` and selects the running entry named by that route. A boot request obtains the package and epoch. Subsequent worker requests must refer to the matching epoch. The implementation reserves observation for Monitor and Console, and project operations for Console. The host fixture attempts a project operation from the Tasks route and checks the rejection. This demonstrates one concrete restriction on worker requests in the current design.

The trusted operator has broader control. It can install packages and request a controlled exit for lifecycle testing. The public Web handler receives HTTP traffic through its network-enabled worker. It executes the specific snapshot and route logic of that package. The runtime does not route an arbitrary HTTP body into the private operator dispatcher. This architecture depends on the integrity of the deployed service code, the correct session labels and the trust assigned to the local package author.

## 4. Computing the launch order for Web

The first operator command that requested an execution was `start web`. The exercise did not issue individual start commands for Indexer, Notebook, Pulse and Tasks. The single request is a stronger experiment than starting the services manually in a known good order. If the dependency code is missing, the worker cannot obtain the initial calls it requires from an empty running set.

The graph for Web has a small but important feature. Notebook imports two methods from Indexer. Those two grants require only one execution of the provider. The manager must preserve the distinction between permissions on individual methods and the unit of process creation.

```mermaid
flowchart TD
    W[Web] -->|notebook.summary| N[Notebook]
    W -->|pulse.next| P[Pulse]
    W -->|tasks.summary| T[Tasks]
    N -->|indexer.index| I[Indexer]
    N -->|indexer.search| I
    F[Files] -->|notebook.openfile| N
```

The direction of each edge is from the consumer to the declared provider. The direction of startup is from a provider to its consumers. Files appears in the diagram to illustrate reuse when it is started later. Web does not import Files. The first plan therefore contains five packages. The later Files plan revisits Notebook and Indexer but finds their executions already available.

The planner implements a depth-first traversal with two collections. A set called `visiting` contains the package IDs on the current traversal path. Encountering one of those IDs again implies a cycle. The ordered map `order` contains completed package visits. Encountering an already completed provider requires no second visit. Before recursing, the planner checks that the provider exists in the installed catalog and has an export with the requested name.

```text
visit(package)
    if the package is already in order
        return
    if the package is already in visiting
        report a dependency cycle
    put the package in visiting
    for each imported provider.method
        look up the installed provider
        verify that it declares method
        visit(provider)
    remove the package from visiting
    append the package to order
```

A package is appended only after all of its imports have been visited. That placement gives a valid provider-first order in an acyclic dependency graph. The insertion order of Web's imports selects one particular valid ordering of unrelated providers. The algorithm does not claim that this order minimizes startup time. It has the practical advantage that the sequence is directly predictable from the packages and straightforward to inspect.

The path through the actual packages illustrates each branch. Web first visits Notebook, which visits Indexer through its index method. Indexer declares no imports and enters the result. When Notebook next visits the search method on Indexer, the provider is already in the completed map. Notebook is then appended. Web visits Pulse and Tasks in turn. Finally Web is appended after all three direct providers. The visit order is reflected in the manager's serial output.

```text
Fleet indexer start epoch=1
Fleet indexer ready epoch=1
Fleet notebook start epoch=2
Fleet notebook ready epoch=2
Fleet pulse start epoch=3
Fleet pulse ready epoch=3
Fleet tasks start epoch=4
Fleet tasks ready epoch=4
Fleet web start epoch=5
Fleet web ready epoch=5
```

The excerpt removes the common Genode component prefix. The archived transcript preserves it. The output from the host exercise also contains a dictionary keyed by application name. Its iteration order reflects the installed catalog. To reconstruct the launch sequence, use the event order or the execution epochs, rather than the order in which the dictionary happens to display its entries.

The traversal examines each distinct package in the reachable set and checks every declared import in those packages. With ordinary map and set operations its traversal work grows with the number of reachable packages and import edges. That statement concerns the graph walk. The total launch cost includes waiting for real services and generating a full configuration for each lifecycle change. A linear traversal does not imply a linear startup time or a single publication.

### Preflight before making the first change

Once the planner has an ordering, it creates a tentative map from the current executions. It inserts each missing package once. A call to the shared graph generator checks the combined deployment, including running packages unrelated to the new request. If the graph would exceed Fleet's resource budget, the planner can reject the request before publishing even the first newly requested provider.

The tentative map gives missing entries a provisional epoch value so that the ordinary graph generator can process them. The provisional value is not used to identify a real worker. The manager allocates an actual epoch through `instance` as it performs each individual start. The preflight call generates text and discards it. Only the lifecycle operation supplies a new configuration to the native host.

The simplest alternative would be to create providers immediately while descending the dependency tree. A missing method in a later branch could then leave a newly started provider behind even though the selected consumer could never be launched. Preflight handles the errors that can be determined from the installed packages and declared budgets in advance. It does not make the complete launch transactional. A worker can fail to initialize after a valid plan has been admitted, and the planner has no general rollback procedure for every previously started component.

The host fixture deliberately exercises four reasons to stop during preflight. It first omits the provider for `b.read`, then installs the provider with a missing method reference in the caller, then introduces a cycle from B back to A. Finally it requests the entire 5,120 MiB parent assignment for one worker alongside another worker and the init reserve. After the four rejected attempts it asserts that the captured graph-publication list is empty. This distinguishes a detected error from an error detected only after a partial deployment.

## 5. Fitting a desktop into the parent budget

Genode's parent supplies RAM and capability budgets to the nested init. The manager translates the package declarations into assignments inside that budget. A graphical package consumes the worker's declared assignment and an additional fixed assignment for the Blink client. A headless package consumes only the worker assignment. The network rule is independent of both sums. The graph admits at most one package with the network flag set.

For the final application set, the first seven installed packages, the approved Monitor and the developer-created project yield nine workers. Six packages have views. The two counts are different because Indexer, Pulse and Web are headless. Each of the workers in this specific deployment requests 64 MiB and 1,024 caps. Each window receives 704 MiB and 2,048 caps. The parent has 5 GiB of RAM budget and 22,528 capabilities assigned to the nested init.

| Allocation in this deployment | Count | RAM per item in MiB | RAM total in MiB | Caps per item | Caps total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Worker | 9 | 64 | 576 | 1,024 | 9,216 |
| Blink window | 6 | 704 | 4,224 | 2,048 | 12,288 |
| Reserve for init | 1 | 64 | 64 | 1,024 | 1,024 |
| Planned total | | | 4,864 | | 22,528 |
| Assigned to Fleet | | | 5,120 | | 22,528 |
| Remaining after the reserve | | | 256 | | 0 |

This table accounts for declared assignments. It does not say the applications simultaneously consumed 4,864 MiB of resident data or held 22,528 live objects. The check concerns the resources the parent promises to make available. A developer looking at Monitor may see substantially less in the used columns. The remaining assignment in one component cannot automatically satisfy a request to start another component when the parent has already allocated its budget.

The preceding deployment allowed 768 MiB per view and gave Fleet 20,480 caps. With six views, nine workers and the same reserve, the former plan would have required 5,248 MiB and 22,528 caps. This exceeds the older parent bounds by 128 MiB and 2,048 caps. The new window assignment saves 384 MiB of declared RAM across the six clients. The desktop shell's packaged capability assignment changes from 10,000 to 7,952. The corresponding 2,048 slots permit Fleet's new cap budget. The source change is visible both in policy and in the package staging scripts.

RAM and capabilities therefore produce different answers to a request for an additional application. There is 256 MiB of RAM margin in the table, but the cap assignments and init reserve use the entire capability budget. Another minimum-size headless worker would violate the capability check. A package that asks for a second network route would also violate the network check independently. A count of visible desktop windows is a poor predictor of admission because three headless services in this example consume resources without contributing any native window.

The declarations in the package metadata, the policy constants and the outer deployment must agree. Increasing a limit in the JavaScript validator alone would permit the manager to publish a request its parent cannot satisfy. Increasing only the parent assignment would leave the existing preflight unchanged. Making the budgets visible in the review dialog exposes the cost to the operator but grants no extra resources. The graph generator and parent remain authoritative for admission and allocation.

### How a graph becomes a running set of native components

The graph generator produces Genode's textual configuration. It declares the parent-provided services, enables the child state report and emits a start node for each desired worker. For packages with an interface it emits a second node with the `_ui` suffix. The worker binary is `js_service` and the window binary is `blink_window`. Both nodes receive the same epoch as their version. The following fragment illustrates the fields for the final Tasks pair. It omits routes and other children.

```text
+ start tasks | version: 11 | ram: 64M | caps: 1024
  + binary js_service
  + provides | + service Report
  + route
    ...
+ start tasks_ui | version: 11 | ram: 704M | caps: 2048
  + binary blink_window
  + route
    ...
    + service Report | label: call | + child tasks
```

The graph includes a request for an init report with numeric IDs, child RAM and child caps. The native `Services::Graph` owns a dynamic ROM session consumed by the nested init. Publishing replaces the text and triggers the session update. The content producer checks the destination size and writes the current text to the supplied buffer. This operation delivers a new description of the intended component arrangement. It does not synchronously return confirmation that every child has completed startup.

There is a reason the graph contains identifiers, quotas and service routes instead of JavaScript function bodies. The native children run established binaries with defined interfaces. A worker's specific package arrives through a separate bootstrap exchange with the manager. This separates the structural input that init consumes from the application data the worker consumes. It also explains why the same binary appears repeatedly under different child names.

The lifecycle operation constructs a desired map, generates its graph and requests publication. For a replacement, it retires the old execution and records the new entry. For a stop it removes the entry. Retiring an execution rejects any still-waiting readiness listeners and an outstanding job attached to that execution. It records retirement with the preceding epoch. The new child must independently establish readiness.

There is no special native process-creation API exposed to an application package here. The manager's role has the graph object. An ordinary worker has control and inbox channels instead. The native host function checks which objects were constructed for its role before performing the corresponding operation. The manager makes the policy decision, the ROM transports the new configuration and init manages the native children.

## 6. The precise meaning of readiness

A newly published worker can exist before it can answer a method request. It may still need its package, schema, application service and initial state. Starting a dependent component immediately after publication would create an ordering problem even when the dependency list is correct. This experiment defines a readiness event in the worker's existing job-delivery protocol.

The worker first asks the manager for the package belonging to its routed identity. It initializes its execution epoch and UI instance. A package with private storage performs its schema initialization during boot. The worker constructs an API according to its role and grants, invokes the service factory and checks the implementation of each declared export. For a graphical or networked package the worker also awaits an initial snapshot. It arms its system facilities and sends its first waiting request through the inbox.

The manager receives that request, marks the current instance ready and resolves the dependency listeners waiting for it. It also retains the response continuation for a later job. This waiting request performs two functions. It proves that the worker reached a known point in initialization and supplies a response path through which the manager can deliver the next command.

```mermaid
sequenceDiagram
    participant O as Operator
    participant M as Fleet manager
    participant I as Nested init
    participant T as Tasks worker
    participant W as Web worker
    O->>M: start web
    M->>M: Check dependencies and capacity
    M->>I: Include Tasks at epoch 4
    I->>T: Start js_service
    T->>M: Boot on routed control session
    M-->>T: Package and epoch 4
    T->>T: Prepare service and snapshot
    T->>M: First wait on inbox
    M->>I: Include Web at epoch 5
    M-->>O: Web is starting
    I->>W: Start js_service
    W->>M: Request tasks.summary
    M-->>T: Complete waiting request with a job
    T->>M: Return result and wait again
    M-->>W: Summary
    W->>M: First wait after initial snapshot
```

The diagram concentrates on Tasks and Web. The earlier provider starts and the second Web summary call are omitted for clarity. The first command response in the archived operator log is `state: starting` for Web at epoch 5. The next observation is a successful readiness check for all five named services. The response and the subsequent check answer different questions. The direct providers were already ready when the manager published Web. The root application could still be preparing itself when the start command returned.

The core of the launch loop can be written as follows.

```text
for package in plan(root)
    if this is the requested root of a manual restart
        replace the root execution
    otherwise if package has no execution
        create an execution
    if package is a dependency and its execution is not ready
        await its readiness listener
return a description of root
```

The explicit wait on dependencies is necessary for this particular Web service. Its initialization calls `snapshot()`, which performs requests for the Tasks and Notebook summaries. If these providers cannot accept a job when that code executes, the startup procedure has an application-level failure even if the corresponding native processes exist. A dependency relation that constrains only process creation would leave that race unresolved.

The readiness event has limits. It indicates a worker reached its first waiting request. It is not a measurement of the first visible frame, a proof that every future method will succeed, or a continuous check for a responsive event loop. A graphical companion has a separate registration and rendering sequence. In the first recovery trace the manager reports the replacement Tasks worker ready before the shell records mounting the new Tasks view. That ordering is expected.

### How a waiting request becomes a method call

A Genode Report session provides a request and response path. The worker keeps a waiting request outstanding on one channel and uses its control connection for other manager operations. The manager can return a job as the answer to the outstanding wait. The worker later submits the completed result with the next wait. This organization lets the manager deliver work without giving every caller a direct session to every provider.

The manager's `invoke` checks the caller's import when the caller is a worker. It checks that the provider is ready and exports the method, verifies the argument type and calls `dispatch`. Dispatch consumes the waiting continuation and allocates a job token. When a worker sends its result back, the manager compares the supplied token with the outstanding job. A successful method result goes through its declared result-type check before it returns to the caller.

```text
Caller                     Manager                         Provider
   |                          |                                |
   |                          | <------ wait(epoch) ----------- |
   | -- call(id, method) ---> |                                |
   |                          | -- job(token, method, args) --> |
   |                          |                                | execute
   |                          | <-- wait(epoch, token, value) - |
   | <------ value ---------- |                                |
   |                          |   next wait is outstanding      |
```

A provider has one such delivery slot. A ready provider can be busy because its current wait has already been consumed by another job. The dispatch check requires both readiness and an available waiting continuation. A request that finds neither an available slot nor an acceptable replacement state is not silently added to an unbounded queue. The visible readiness flag should therefore be read as an initialization state. It does not imply spare concurrent capacity.

A job token and an execution epoch answer different questions. The epoch identifies the worker lifetime to which the message belongs. The token identifies which outstanding job the worker is completing. After a replacement, a matching token from an old execution would still carry the wrong epoch. Within the same execution, a reply carrying an unrelated token does not complete the current job. Retiring a worker also rejects its outstanding job so a caller need not continue waiting on an execution the manager has explicitly discarded.

### Progress while a command is waiting

The manager uses JavaScript promises to sequence selected catalog operations. It places mutating operations such as installation, staging, application, reload, removal and project changes behind `catalogQueue`. Selected desktop actions also advance that queue. Requests that must respond to progress in the worker protocol use paths that can run while an administrative operation awaits a response.

The distinction is visible in the source comment above the manager's registry declarations.

> Worker replies must still run while a command waits for a provider or a reload acknowledgement.

Consider a reload that has dispatched a preparation job and is awaiting its result. Putting the worker's reply behind completion of that same reload would introduce a circular wait. The worker protocol therefore reaches `receive` independently of the administrative continuation waiting on it. The implementation also avoids making an ordinary stalled method invocation the new tail of the catalog queue. A separate operator stop can retire such a worker.

There is still no general liveness bound inside the launch loop. An execution that stays alive but never issues its first wait can leave a dependency listener pending. The host exercise has a separate test deadline. A timeout in that harness is diagnostic evidence. It does not imply the guest has a watchdog that automatically detects a hung provider.

## 7. Following an actual exit from init to JavaScript

A supervisor needs evidence that the execution it intends to manage has terminated. A temporarily absent report, a late response and an explicit termination have different meanings. The Genode sandbox implementation supplies a direct observation. Its `Child::report_state` writes the child's name and binary. It also writes a version when present and the numeric ID when requested. For a child with a recorded exit, it includes the exit value.

```cpp
if (_version.valid())
    g.attribute("version", _version);

if (detail.ids())
    g.attribute("id", _id.value);

// Other state attributes omitted.
if (_exited)
    g.attribute("exited", _exit_value);
```

The manager can therefore identify the specific execution that exited. The native agent recognizes a Report request whose routed label is `fleet -> state`. It retains the report for inspection, acknowledges consumption and emits a `child_exit` event when the received text contains `exited`. The runtime script forwards that event to `supervise(text)`. This path uses the state report already produced for inspection, without adding a separate process monitor or a polling interval.

The manager examines the child lines. It reads the name and version, requires an explicit exit field and maps the companion suffix back to the application ID. It looks for the current instance and compares its epoch with the version on the report. Only a report that identifies the current execution can change its lifecycle. An old report can still be delivered after a later publication. The comparison gives the manager a reason to ignore it.

```text
for child in the reported exits
    id = remove a trailing _ui from the child name
    execution = running[id]
    if no current execution or report version differs from its epoch
        continue
    record the exit with the actual child name
    if this execution already used automatic recovery
        stop the application
    otherwise
        replace the application and mark the new execution recovered
```

The implementation recognizes the presence of an exit attribute. It does not distinguish exit values when deciding whether to apply this policy. The controlled experiment uses exit value 1. A deliberate operator stop follows a different path. The manager publishes a desired set without the application and removes its current execution. A later observation about a retired lifetime cannot satisfy the current-instance check.

The same normalization applies to `tasks_ui` and `tasks`. If the worker and its companion both appear as exited in the same report for epoch 4, processing the first matching line can create a new execution. A second line still naming epoch 4 then compares against that new epoch and is ignored. A single application failure consumes one automatic recovery even when the two children report the same lifetime separately. The host exercise later in this report covers this specific ordering.

### How the controlled failure is induced

The operator's `exit tasks` command calls the manager's ordinary job dispatch machinery with an exit operation. The target worker processes that operation through its inbox. Its implementation calls the native host exit operation, which invokes `env.parent().exit(1)` for a worker with the control connection. The normal parent and report mechanisms then carry the termination back to Fleet.

The test deliberately asks the real child to exit. It does not inject a fabricated exit line into the guest manager. The distinction is visible in two records with different component prefixes.

```text
[init -> runtime -> fleet] child "tasks" exited with exit value 1
[init -> runtime -> manager] Fleet tasks exit tasks epoch=4
```

The first line comes from the nested init. The second is a policy decision recorded by the manager after matching the execution. This is a useful test of the native exit path, the actual report format and the delivery of a JavaScript event. It is a narrower claim than recovery from a deadlocked service, a stalled kernel, a failed storage device or an abrupt host shutdown. In particular, a worker that cannot process any more jobs might never execute this test command.

The reply to the initial exit request describes the current state at dispatch. The archived operator output still says `ready` at epoch 4. The value is consistent with the asynchronous protocol. It would be incorrect to conclude that the child failed to exit merely because that immediate reply contains its prior state. The harness waits for a ready instance with an epoch greater than the original before it records success.

## 8. Reading the recovery timeline

The first exit occurred after the manager had assigned epochs 1 through 9. The worker and graphical client for Tasks still belonged to epoch 4. The operator captured the manager's timestamped log before and after the second failure. The timestamps are readings from the manager's elapsed microsecond timer. Their differences describe intervals between log sites in that process.

| Manager time in microseconds | Event | Interpretation |
| ---: | --- | --- |
| 26,639,155 | `install version=1` | Tasks release 1 enters the catalog |
| 29,756,264 | `start epoch=4` | The initial execution is requested as part of starting Web |
| 30,209,829 | `ready epoch=4` | The first worker reaches its waiting request |
| 31,768,538 | `rpc ok us=5440` | A method job completed |
| 47,137,962 | `rpc ok us=3749` | A later method job completed |
| 165,340,140 | `exit tasks epoch=4` | The manager recognizes the current child's exit |
| 165,340,813 | `retired epoch=4` | Pending work for the previous execution is retired |
| 165,342,401 | `restart epoch=10` | The replacement enters the running map |
| 165,659,366 | `ready epoch=10` | The replacement reaches its first wait |
| 178,307,747 | `exit tasks epoch=10` | The replacement has exited |
| 178,308,431 | `retired epoch=10` | The replacement execution is retired |
| 178,309,077 | `stop epoch=0` | No Tasks execution remains in the running map |

Subtracting the first exit time from the replacement readiness time gives 319,226 microseconds. Of this, 2,261 microseconds lie between the exit record and the restart record. The remaining 316,965 microseconds lie between the restart record and the new ready record. The original start-to-ready interval was 453,565 microseconds. The second exit-to-stop interval was 1,330 microseconds.

| Observed interval | Elapsed time in ms |
| --- | ---: |
| First startup record to readiness | 453.565 |
| First exit record to restart record | 2.261 |
| Restart record to replacement readiness | 316.965 |
| First exit record to replacement readiness | 319.226 |
| Second exit record to stop record | 1.330 |

The first two startup intervals differ. A later instantiation may encounter a different mix of CPU scheduling, already loaded resources, persistent data and concurrent application work. One observation for each case cannot isolate a cause. The first exit timestamp is already downstream of the actual parent exit operation. The ready timestamp precedes confirmation of a visible replacement window. These measurements are useful for locating time within the observed manager sequence. They do not provide a recovery-time guarantee or the time for which a user saw an unavailable interface.

### Why the second exit leads to a stop

The manager records whether the current execution was created by automatic recovery. The first matching termination leads to a replacement. The replacement receives the recovery-used marker. A matching termination of that replacement reaches the stop branch. There is no elapsed-time test that automatically replenishes the allowance while the replacement stays alive.

This policy bounds automatic recovery to one attempt for a manually initiated execution sequence. A permanently failing package cannot repeatedly acquire resources under an unlimited immediate restart loop. The cost of that choice is explicit intervention after a second failure. More elaborate policies could include a stability period and delayed retries. The present system does not contain evidence for choosing such intervals. One recorded bit and a visible stopped state make the decision reproducible.

```mermaid
stateDiagram-v2
    [*] --> Stopped: install
    Stopped --> Starting: start
    Starting --> Ready: first wait
    Starting --> Recovering: matching exit
    Ready --> Recovering: matching exit
    Recovering --> Recovered: replacement first wait
    Recovering --> Stopped: replacement exits before ready
    Recovered --> Stopped: matching exit
    Ready --> Stopped: deliberate stop
    Recovered --> Stopped: deliberate stop
    Stopped --> [*]: uninstall if no installed importer
```

The diagram describes the recovery policy. The public `describe` operation presents the shorter vocabulary `stopped`, `starting` and `ready`. The recovered state is represented internally by the marker on the execution. It is visible to an operator through events such as the restart and subsequent stop. The diagram omits live package replacement and explicit restart operations to keep the observed termination path clear.

### A stopped provider can still be required

The next operation in the transcript was an attempt to uninstall Tasks. At this point no Tasks execution existed. The immediate liveness condition for removal was therefore satisfied. The manager nevertheless returned the following response.

```json
{"error":"required by web"}
```

Removal examines the imports of installed consumers. Web still declared `tasks.summary`. Deleting the package definition would leave an installed package with an unsatisfied requirement. The manager therefore prevented the removal. It checks the installed catalog, so the relation can continue to matter even if the consumer is itself stopped. The host fixture verifies that case with its A and B packages.

This rule intentionally differs from the stop operation. A provider can be stopped while a consumer is still running. The manager preserves the consumer's current execution. Calls for the missing provider cannot succeed through the ordinary ready-provider path during the gap. There is no automatic recursive shutdown of all consumers and no general promise that previously submitted application operations will be retried. This policy makes maintenance and controlled failure testing practical, but it requires a caller to handle service unavailability.

The operator next requested `start web`. The manager walked the dependency plan again even though Web already had an execution. It found that Tasks was missing, created epoch 11 and waited for it. The existing Web worker retained epoch 5. The operator's subsequent inspection of Tasks reported release 1, epoch 11 and state ready. The result demonstrates that a repeated start can repair a missing dependency without restarting an already running consumer.

```text
+ child tasks_ui | binary: blink_window | version: 11 | id: 19
+ child tasks    | binary: js_service   | version: 11 | id: 18
+ child web      | binary: js_service   | version: 5  | id: 7
```

The excerpt aligns the columns and omits intermediate rows. The complete operator report in `sources/guest.txt` retains the original fields. The application status, child report and activity screen agree about the final lifetime. The companion window and worker have distinct native IDs. Both carry the new lifecycle version. Web's own version field still contains its earlier epoch.

The follow-up source also applies dependency planning to an explicit manual restart of an application. A restart requests a replacement for the selected root after checking its providers. This path is distinct from the immediate automatic recovery decision in `supervise`, which invokes `lifecycle` directly for the failed package. The controlled Tasks experiment deliberately chose a provider with no imports. It does not show automatic reconstruction of a failed service's entire dependency set.

## 9. Restoring a saved desktop starts a new sequence

After the recovery exercise, Atlas saved the desktop session. The manager persisted the selected appearance, a restore flag, placement data for installed graphical applications and the current running IDs. It does not serialize native child handles as durable application identities. The nested init in a new boot is free to create new child objects in a different order.

The second guest boot illustrates the practical difference. Fleet reloads its package catalog, finds the saved desktop settings and initiates launches for installed IDs selected for restoration. It uses the same planner, which can reuse an existing starting provider and wait for its readiness. The launch attempts for independent applications need not run in exactly the same order as the original host requests.

| Package | First boot initial epoch | Restored boot epoch |
| --- | ---: | ---: |
| Indexer | 1 | 1 |
| Notebook | 2 | 7 |
| Pulse | 3 | 2 |
| Tasks | 4 | 6 |
| Web | 5 | 8 |
| Files | 6 | 9 |
| Console | 7 | 3 |
| Monitor | 8 | 4 |
| Developer counter | 9 | 5 |

The table compares initial launches within each boot. The last Tasks execution before the shutdown had already advanced to epoch 11. After restoration it ran at epoch 6. A design that persisted a reference to `tasks` at epoch 11 and expected the same epoch after reboot would fail to locate the restored execution.

The restore serial stream begins with starts for Indexer, Pulse, Console, Monitor, the developer project and Tasks. The manager then prints `Fleet ready packages=9`. Readiness events for individual workers arrive later. Indexer becomes ready before the manager starts Notebook. Notebook becomes ready before the manager starts Web and Files. This is consistent with the declared dependency graph even though independent starts overlap.

The phrase “ready packages” in the manager log describes completion of the catalog restore path and the number of packages loaded. It is not evidence that nine workers have already reached their first wait. The operator's separate status check is necessary for that conclusion. The companion GENODE-036 second-boot record also shows successful discovery of Web's imports and requests for the Web summary and Pulse samples. These checks provide application-level evidence after restoration in addition to the presence of child records.

There are two further distinctions. A staged candidate has no database-backed catalog entry just because it appeared on the review screen. A recovered execution has no durable automatic-recovery counter in the saved application list. Both candidate review and failure history belong to the manager's current lifetime. A production policy that needed to retain either across a machine reset would require explicit storage and a decision about how to handle superseded records.

## 10. Testing the policy independently of the guest

A full desktop boot is valuable for checking the native report format and the connection between a real exit and a visible replacement window. Several important conditions are easier to reproduce with a small host fixture. In particular, a duplicate exit for an old execution needs to arrive at a precise point relative to replacement. The test can construct that ordering deterministically.

The ticket fixture reads the same `policy.js` and `manager.js` files used in the guest deployment. A small host implementation captures the generated configurations. A stand-in for the database interface records SDK messages and checks their encoded size. The fixture arranges a routed identity for its worker-command tests. It exposes the manager's actual functions and maps to the test without changing the guest API. It supplies readiness and exit observations directly. No native Genode child or SQLite transaction occurs in this host fixture.

The negative cases check both an error and a useful consequence of where it occurred. The four failed plans precede the first graph publication. The valid plan then shows only B in the running map until the test signals B's first receive. The resulting consumer A is still starting when the launch operation returns. The test changes epochs by delivering a matching exit, a stale duplicate and a second matching exit for the replacement. The expected sequence of running entries differentiates a missing check from a correct recovery decision.

| Question | Host fixture | Guest observation |
| --- | --- | --- |
| Are invalid dependencies detected before publication? | Missing provider, missing method, cycle and capacity all leave the capture empty | The real Web graph starts with installed providers |
| Is readiness distinct from a requested start? | A waits for B's first receive | Web initially returns starting, then appears ready |
| What happens to a stale exit? | Repeating the previous version leaves the replacement intact | The real worker exit reaches the manager with the expected version |
| Can an automatic replacement exit again? | Second matching exit removes A | Tasks stops after epoch 10 exits |
| Can a required package be removed? | A stopped importer prevents removal of B | Tasks removal is refused because Web imports it |
| Can approval identify a missing candidate? | Version mismatch fails and decline leaves the catalog unchanged | Atlas approves the pending Monitor release |
| Do worker commands share all operator privileges? | A project request through the Tasks route fails | Console starts a project with the reserved development identity |

The host run reproduced the saved `sources/manager.txt` output exactly. It also exercised a reserved project name, the separate compiler labels, fixed project grants and a multibyte source round trip. Those cases support the developer-console work described in GENODE-038. They are useful here because the console's output becomes another managed application and participates in the same resource calculation.

### An additional check for the companion window

The controlled guest test exits the worker. An additional host exercise used the same fixture definitions to test the companion name and the explicit restart path. It first created a graphical A importing B, marked both ready and deliberately stopped B. An explicit restart of A started a new B at epoch 3 while preserving A at epoch 2 until B became ready. The manager then replaced A with epoch 4.

The next simulated report contained two lines, one for `a_ui` and one for `a`, both referring to epoch 4. The first matching exit created epoch 5. The sibling line was ignored because its epoch was already retired. Finally a matching `a_ui` exit at epoch 5 stopped A. The captured list contained seven publications, and B remained at epoch 3. This experiment verifies that a companion termination consumes the same recovery allowance as the worker and that a stale sibling report cannot spend it again.

The following code reproduces the supplemental exercise using the definitions at the start of the ticket's host fixture. Run it from the Genode checkout with `ticket` set as in the following section. It pipes the fixture setup and the additional assertions to Node, leaving the original test file unchanged.

```bash
{
  sed '/^const p=app/,$d' "$ticket/scripts/01-manager.mjs"
  cat <<'JS'
const a={...app("a",["b.read"]),window:true}, b=app("b")
installed.set("a",a)
installed.set("b",b)
const one=command({op:"start",id:"a"})
receive(running.get("b"),{})
await one
receive(running.get("a"),{})
await command({op:"stop",id:"b"})
const two=command({op:"restart",id:"a"})
assert.equal(running.get("a").epoch,2)
assert.equal(running.get("b").epoch,3)
receive(running.get("b"),{})
assert.equal((await two).epoch,4)
supervise("state\n+ child a_ui | version: 4 | exited: 1\n+ child a | version: 4 | exited: 1")
assert.equal(running.get("a").epoch,5)
supervise("state\n+ child a_ui | version: 5 | exited: 1")
assert.equal(running.get("a"),undefined)
assert.equal(graphs.length,7)
assert.equal(running.get("b").epoch,3)
JS
} | node --input-type=module
```

The fixture changes the system's observations with direct calls to `receive` and `supervise`. These tests do not prove that the GUI process itself will always produce a report for every way in which a window can disappear. A window hidden by its layouter still has a different meaning from a child that has reported an exit. Testing that distinction end to end would require observing the exact native action and subsequent child state.

## 11. Reproducing and auditing the evidence

Begin with the host test and the saved transcripts. The test imports the live source files relative to the current working directory, so change to the root of the Genode checkout. The paths below refer to the directory layout of the experiment. The commands check the captured host output without altering a guest.

```bash
day=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/18
ticket="$day/GENODE-037--fleet-application-lifecycle-and-supervision"
desktop="$day/GENODE-036--atlas-desktop-and-session-restoration"
studio=repos/gems/experiments/workspace/studio

node "$ticket/scripts/01-manager.mjs" | diff -u "$ticket/sources/manager.txt" -
grep 'Fleet tasks' "$ticket/sources/guest.txt"
```

The guest transcript starts with operator responses and then includes selected serial messages. The last inspection response contains an escaped multiline child report inside JSON. Decode the JSON before reading child fields. To reconstruct the timeline, read the timestamped Tasks log records and compare the epoch in each exit with the immediately following retirement and action. The relative time for the first recovery is the ready timestamp for epoch 10 minus the exit timestamp for epoch 4.

A live replay changes the application's state and deliberately terminates two workers. Use a disposable instance of the integrated desktop with a fresh writable overlay and its private operator socket. The Atlas ticket's staging, boot and input scripts document the image and guest procedure. The original exercise used the guest name `desk36`. The guest's operator socket is relative to the source checkout. The sequence below assumes that guest is booted and the manager has initialized an empty catalog.

```bash
python3 -B "$desktop/scripts/05-exercise.py" desk36 install
```

The installation phase builds any missing packages and issues `start web`, then waits for the five services. It starts Files and Console separately. Monitor remains pending for a desktop decision. Open Atlas, select Review, check the Monitor identity and resource requests and select Install. Return to the library, search for Monitor and press Enter. The original test also created the developer counter through the guest console. Including that project before the exit exercise reproduces the intervening allocation of epoch 9. Omitting it will change subsequent numbers without changing the policy.

```bash
python3 -B "$desktop/scripts/05-exercise.py" desk36 exit
op() { python3 -B "$studio/studio" --socket ../desk36.operator "$@"; }
op exit tasks
op logs tasks
```

The scripted phase waits for the first recovery. The separate command requests the second exit. Inspect the log until it includes retirement of the replacement and a stop. The next command is expected to return an error because Web still imports Tasks. Run it independently if the surrounding shell exits on a nonzero status.

```bash
op uninstall tasks
```

Finally, ask the manager to start the already running consumer and inspect the resulting provider. Verify the current Web epoch against its earlier value. Check the Tasks package version, worker epoch and both native child rows.

```bash
op start web
op inspect tasks
op list
```

For a repeatable comparison, preserve the initial and replacement epoch values from the run itself. A different catalog order can change the allocation sequence. A different workload can change timing. The essential observations are the provider ordering, the existence of one automatic replacement, the stop on the next matching exit, the rejected removal and the later start of a missing provider while the consumer retains its execution.

### What is established and what remains open

The integrated experiment confirms that the application's declared dependencies can determine its startup sequence, that a selected package can be reviewed and launched from the guest desktop, and that a matching exit reported by init can drive a bounded recovery decision in a JavaScript manager. A real Tasks worker exited twice. The later inspection confirmed the repaired worker and graphical client while the Web application retained its earlier epoch. The host fixture separately checks preflight rejections, stale reports, version selection and the companion exit case.

Several system properties remain outside that evidence.

- **Unresponsive workers.** An event loop that stops processing jobs can remain alive without reporting an exit. A separate liveness policy would need to define how much delay is acceptable for each kind of work.
- **Failure during a multi-package launch.** Preflight detects structural and declared-capacity errors. A provider failing after earlier providers have started requires a separate cleanup policy if atomic launch is a requirement.
- **Dependent callers during an outage.** The consumer can remain alive while a required provider is down. Recovery of the provider does not replay interrupted application operations.
- **Durable review and failure history.** The candidate map, automatic-recovery marker and recent events are in memory. A durable audit or retry policy would need an explicit persistence model.
- **Desktop restoration and data integrity.** Restoring a package and its window does not verify every application record. Check the persistence and revision behavior of the application's own storage separately.

The design question that remains most relevant to this prototype is how a client should experience the interval in which a dependency is unavailable. The current experiment can identify the missing lifetime, measure part of the outage and request a new execution. The next application-level test should hold a specific operation across that interval and observe what the caller receives. That would establish whether any proposed retry is safe for the operation's actual semantics.

## Source and measurement references

The initial integrated experiment and the later review refinement used related revisions of the same code. The early lifecycle and activity captures belong to the first run. The permissions capture shows the revised interface. The implementation links below use the revised source where applicable, and the two change records identify the differences.

- [Initial lifecycle, launch planning and budget changes](https://github.com/wesen/genode-sculpt/commit/0536a04ce9d1afab7503c690b110544df21881f4) connect the desktop session, configure the nested init and introduce the planning and recovery policy.
- [Review identity, compiler diagnostics and manual restart changes](https://github.com/wesen/genode-sculpt/commit/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e) show the follow-up revision. It displays the window budget and package ID, checks a repeated pending version and replans explicit restarts.
- [Fleet manager](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio/fleet/manager.js) contains `plan`, `launch`, `lifecycle`, `receive`, `dispatch`, `supervise`, `restore` and the command routes.
- [Fleet policy](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio/fleet/policy.js) defines the accepted manifest and type shapes, compares package permissions and generates the child configuration. [Fleet staging](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio/fleet/stage.py) assembles the role-specific scripts and runtime package.
- [Worker runtime](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio/fleet/worker.js) implements boot, preparation, wait delivery, activation and controlled exit. [Application sources](https://github.com/wesen/genode-sculpt/tree/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio/apps) supply the individual manifests and the Web snapshot and sample route.
- [Studio directory](https://github.com/wesen/genode-sculpt/tree/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/workspace/studio) includes the operator CLI `studio`, transport `deploy.py` and application builder `build.mjs`.
- [Native service interfaces](https://github.com/wesen/genode-sculpt/tree/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/services/include) include `agent.h`, `graph.h` and `channel.h`. The [JavaScript runtime](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/services/js/runtime.js) translates the native event into the manager callback.
- [Genode sandbox child implementation](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/os/src/lib/sandbox/child.cc) defines `Child::report_state` and the version, ID and exit fields. [Atlas shell](https://github.com/wesen/genode-sculpt/tree/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/experiments/desktop_shell) contains the desktop connection, package review and activity rendering. [Sculpt routing option](https://github.com/wesen/genode-sculpt/blob/c78bd53e5b55d6d778fcdfd7a3426c5c9013525e/repos/gems/sculpt/option/atlas_wm) connects the desktop report to the manager.
- [GENODE-037 ticket](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-037--fleet-application-lifecycle-and-supervision) includes the intern guide, diary, `scripts/01-manager.mjs`, `sources/manager.txt`, `sources/guest.txt` and the three original screenshots used here. The guest excerpt preserves the installation and exit command logs and the relevant first-run serial records.
- [GENODE-036 integrated desktop evidence](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration) includes `scripts/02-boot.sh`, `scripts/03-build.sh`, `scripts/05-exercise.py`, `scripts/06-input.py`, `sources/guest.txt` and `sources/second-boot.txt`. The restore ordering also comes from the local `sources/local/restore.serial` trace. The complete first and revised serial streams were retained locally as `sources/local/first.serial` and `sources/local/final.serial`.
