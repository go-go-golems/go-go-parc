---
title: "Editing a running V8 service and its Blink window from inside Sculpt"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt, blink]
tickets: [GENODE-038]
---

# Editing a running V8 service and its Blink window from inside Sculpt

The first release of a small program displayed the number 1 after a single click. I changed a line of JavaScript in the running desktop, changed the label on the button and selected **Run project**. The next click displayed 5. The service still had child ID 14. The process displaying the window still had child ID 15. When I shut down the virtual machine and booted the same disk, the edited source came back, the two children had new IDs, and the number on the screen was zero.

These observations distinguish three kinds of state in an application. A release contains the program that should run. A process contains a particular execution of that program. An application can also have data whose lifetime extends beyond execution. The counter keeps its number in a JavaScript closure, so each new factory invocation starts the count again. The project stores its source in a database managed by a different component. A developer can therefore recover the code even when the program has no database of its own.

![The edited counter and its service and view source](./_assets/genode-038-second-release.png)

*The second release in the automated run. The left window displays the result of one click. On the right, the developer console shows both source files, package version 2, execution epoch 9 and the messages returned by the worker. The bottom left of the application frame identifies instance 10.*

The experiment ran on the x86-64 base-hw build of Sculpt under QEMU with KVM, two virtual CPUs and 12 GiB of guest RAM. The desktop uses Atlas to place independent Genode clients. Fleet manages their lifetimes. Studio supplies a common React document for graphical applications. The development tools described here are themselves an application in that environment.

## What a development environment must do

A source editor can change a string of text without changing any running computation. For the edit to affect the desktop, some component must decide which program the text belongs to, identify its execution context and deliver the change. The program must then either restart or arrange to accept new code during its current execution. The distinction is observable when the program owns a window, a connection or a pending request.

The previous experiment could replace an application by building a package on Linux, sending it over the virtual machine's operator connection and asking Console to select the staged release. That established that the worker could activate compatible code. It left compilation, source selection and package construction on the development machine.

The additional question was whether the running desktop contained enough machinery to construct its next program. The test begins after the operator has installed the developer console and the other system applications. From that point through creation and replacement of the counter, the automated editor test uses mouse and keyboard input, serial observations and screen capture. There is no package transfer for the counter. The host still runs the virtual machine and the test harness. It also built the system and the editor that start the experiment.

The supported project is deliberately small. Its two source fields contain plain ECMAScript function bodies. One returns a factory for a service. The other returns a React component. Both fields are editable. A project has a stable name and a sequence of installed releases. The guest has no TypeScript compiler, JSX translator, module resolver or npm client on this path. A user who wants an imported source tree still uses the existing host package compiler.

## Four execution contexts involved in an edit

Consider two applications, Console and the counter. Each has a service and a window. The window owns the DOM. The service owns application operations. Both execute JavaScript, but their objects are local to separate V8 contexts in different address spaces.

```text
                 user edits two source fields
                              |
                      console_ui / Blink
                              |
                      edit action and draft
                              v
                     console / standalone V8
                              |
                       project operation
                              v
         Records <------ Fleet manager ------> nested init
       app-_studio.db         |                  |
                              |          creates the pair
                              v                  v
                   dev_counter / V8 <---- dev_counter_ui / Blink
                        snapshot         action and read
```

The diagram shows two further participants. The manager knows which packages have been installed and which workers it expects to run. The nested init component reads a generated configuration and creates the requested children. Records owns the SQLite connections and the filesystem path used to store the catalog.

An action in the editor passes through the Console application's own service before it can reach those participants. This arrangement gives the operation a specific process identity. It also makes the development environment a direct test of the application model. The editor uses the same snapshot, action and notification operations it supplies to the newly created counter.

### The draft belongs to the editor window

The [Console view](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/console/view.tsx) holds an object with three string fields, `id`, `service` and `view`. The two text areas are controlled React inputs. The current value of each field comes from the draft. A keystroke produces a new draft in that renderer. Typing does not cause Fleet to construct an application on every edit.

A subtle issue arises when the developer needs to inspect another service halfway through an edit. A React component that is removed from the tree loses its local state. Console therefore keeps the editor mounted when the user selects the services panel. Visibility changes while the editor retains its identity. Ordinary refreshes of the runtime report also leave that identity unchanged.

Opening a saved project has the opposite requirement. The user wants the stored fields to replace the local fields. The [Console service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/console/service.ts) records the successful Open response and increments a revision. React uses that revision as the editor key. The next render creates a new editor initialized with the loaded draft. This revision belongs to the editor and has no effect on the counter's process lifetime.

## Compiling source in the correct context

The service editor supplies the body of a function constructed by the runtime. The return statement is significant. Evaluating the body yields a second function, the factory. Calling that factory with the worker API creates the application object. The following example contains the operations used in the second run.

```js
return function counter(api) {
  let value = 0
  return {
    snapshot: () => ({ value }),
    actions: {
      increment: async () => {
        value += 5
        await api.log('value ' + value)
      }
    }
  }
}
```

The variable `value` belongs to this invocation of `counter`. Both functions in the returned object retain access to it. A read calls `snapshot` and obtains a new object containing a number. An action calls `increment` and modifies the captured variable. The service can emit an observation through the API supplied to it. In this example the log records the value after the addition.

The critical line in [fleet/worker.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/worker.js) is short.

```js
const service=new Function(pkg.service)()(api)
```

There are three distinct operations on this line. Construction compiles the body. The first pair of parentheses executes it to obtain the factory. The last pair calls that factory with the local API. A syntax error can be detected during the first operation. A body that returns a number instead of a factory can compile successfully and fail later. A factory can return an object whose snapshot fails when called. A test that ends after construction covers only the first case.

The view field has a different calling convention. Its body can refer to React because the Studio client supplies React as a parameter. The component receives an application snapshot, an action function and the state of the current request.

```js
return function View({state,act,busy}) {
  const h = React.createElement
  return h('section', null,
    h('h1', null, 'Count · ' + state.value),
    h('button', {
      disabled: busy,
      onClick: () => act('increment')
    }, 'plus Increment'))
}
```

The view can ask the service to increment the number. It has no direct reference to the service closure. The number it renders came from a serialized snapshot. If the view simply changed its own copy of the number, the next read would produce the value still held by the service. This distinction is why the test checks the log message as well as the painted digits.

The [Studio client](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/client.tsx) compiles the view with `new Function('React',s.view)(React)`. Its memoization dependency is the view source. A new snapshot containing a different number and identical source can reuse the existing component definition. A new view body causes the client to construct a different definition. The instance key also lets the client discard UI state belonging to a previous activation.

## How an editor acquires permission to install code

The editor cannot choose an arbitrary target by putting a process name into the draft. Fleet obtains the sender's session label from the native Report connection, identifies the active worker and checks its epoch. The project operation is accepted on the Console path. The worker runtime supplies the project method to the Console identity. The [manager](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) checks that identity again when it receives the request.

The project name follows the ordinary application identifier rules and must begin with `dev_`. The manager reserves the `_ui` suffix for the companion window. If the catalog already contains the requested name, the manager checks that the release came from the editor. A separately installed application called `dev_reserved` cannot be overwritten merely because its name begins with the correct prefix.

The operation constructs a package from an explicit selection of fields. The client supplies the source strings. Fleet supplies the release version, resource request and permissions.

| Property | Value selected for the counter | Interpretation |
| --- | --- | --- |
| Origin | editor | Allows subsequent Open and Run operations on this project |
| Worker | 64 MiB, 1,024 capabilities | Budget assigned to the service |
| Window | 704 MiB, 2,048 capabilities | Budget for the separate Blink child |
| Database | none | No application database route |
| Network | false | No NIC route |
| Imports and exports | empty | No broker methods declared |
| Project source | Service and view bodies | Stored verbatim in the package |

A quota describes resources the component can draw on. The existing memory measurements do not support interpreting the sum of the two quotas as the physical cost of executing the counter. The allocator and presentation experiment in GENODE-041 examines the distinction more closely.

The host tests passed an extra `network: true` field to the project operation and verified that the resulting package still declared no network. They also attempted to use a system ID, replace a separately installed project and issue a project operation from Tasks. These checks establish how the current manager handles the tested operations. They do not establish safe execution of arbitrary third-party programs. The experiment assumes a trusted developer. The worker executes real JavaScript with access to its runtime, and a nonterminating body can prevent the worker from responding.

## The first run

The first launch has a useful negative test. I inserted the character `9` before the service body's first return statement. The source now began with `9return`. Selecting Run produced a syntax diagnostic. In the first implementation, V8's diagnostic was displayed without any indication of which of the two text fields it described. The source remained visible, but the developer had to infer which compiler invocation failed.

I changed [the policy check](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js) to annotate each compilation independently. On the second disk the message read “service.js · Invalid or unexpected token”. The corresponding host test also checked a malformed view. No worker or renderer needs to execute the project to perform this check.

![A malformed service rejected while Monitor lists the existing clients](./_assets/genode-038-diagnostic.png)

*The invalid service is still editable. Monitor reports thirteen children, consisting of eight workers and five windows. The proposed counter has no entry yet.*

After the offending character was removed, Fleet checked the requested graph against its budget and inserted the new release in the catalog. Records associates the label `manager -> call` with the database owner `_studio`. The [database component](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/database.h) uses that owner to select `app-_studio.db`. The package table has a text primary key for the ID and a text column containing the serialized release. Consequently the source editor and the installed application use one durable representation.

The launch changes the configuration of the nested init component. It adds a `js_service` child named `dev_counter` and a `blink_window` child named `dev_counter_ui`. The worker asks for its boot package, constructs the service, calls its first snapshot and submits a receive request. Fleet records worker readiness on this receive path. Atlas sees the new window through a separate window registry. Worker readiness and the first frame are therefore distinct observations.

![The first release displaying one and the corresponding log entry](./_assets/genode-038-first-release.png)

*After the first click the service log contains “value 1”. The counter was moved from the right column to the left so the code and its result remain visible together. Moving the window changed placement only.*

## Replacing an active release

When the project already exists, Run has to account for its current state. A stopped project can receive new source in the catalog and then start from that release. A running project already has a service object, a view and possibly an outstanding operation. Fleet uses the existing compatible package reload protocol.

The following pseudocode omits the operator framing and the checks already discussed. The order of the three awaited operations is material.

```text
replace(live, candidate)
    compare the old and proposed permission declarations
    mark the live service as updating
    try
        ask the worker to prepare the candidate
        write the candidate into the installed catalog
        ask the worker to activate the prepared object
        publish the new package identity in the manager
    finally
        clear the updating flag
```

A package replacement has to retain the declared identity, resource requests, database and schema, networking, window choice, imports and exports. A compatible source change can be applied to an existing worker because that worker already has the routes it needs. A request for a new network interface would involve the configuration of the child itself. The editor has no operation for acquiring that permission.

### Preparation and activation

Preparation executes the proposed factory in the destination worker. The worker builds a fresh API owner, checks the declared method implementations and requests an initial snapshot for graphical programs. If these steps succeed it retains the resulting object as the prepared candidate. The active object remains separately identifiable while the catalog update is in progress.

The worker's activation branch contains the following sequence.

```js
active=prepared
active.system.arm()
prepared=null
instance++
schedule()
changed()
```

The new service object becomes active. Its system API can schedule work. The activation increments the instance counter and issues a change notification. The existing Blink process then fetches the new snapshot, which includes the new view source. The experiment can therefore replace both the behavior of the button and the text painted on it.

The order has a failure boundary. After a successful catalog write and before the activation acknowledgement, a restarted worker would load the new durable release while the current worker might still have the old object. This implementation does not perform a distributed transaction across SQLite, the service object and the displayed document. A developer investigating an interrupted activation should inspect both installed version and current runtime observations. The test exercised successful replacement and rejection during compilation. It did not inject a power loss between the two acknowledgements.

### A delayed click

A useful consistency question is what should happen to a click generated by the old view if it reaches the worker after activation. The button refers to an action by name. Both releases can export a local action called `increment`, even when those actions have different effects. Matching on the method name alone would allow the old button to invoke the new behavior.

The worker's view handler compares the action's instance with its current instance. The worker returns “stale instance” at that comparison if they differ. It also requires the requested action to be an own property of the active action table. A successful action produces another snapshot and advances the change generation. These checks are local to the activation being addressed. They do not provide durable deduplication of arbitrary repeated actions.

## Reading the measurements

There are several numbers on the screen and in the logs that can all appear to identify the current application. They have different issuers, and an experiment needs to record each one in its own column.

| Identifier | Assigned by | What a change establishes |
| --- | --- | --- |
| Package ID | Project author and manager | The selected catalog identity changed |
| Release version | Manager | Another version of the package was selected |
| Execution epoch | Fleet | A new worker execution was requested within this manager lifetime |
| Child ID | Nested init | A different child appears in this parent's lifetime |
| Instance | Worker | Another service activation within this execution, after initialization from the epoch |
| Generation | Worker | Another change notification was emitted |
| View handle | Window manager | A particular native client view is available for placement |

The first run used an increment of seven for release 2. I recorded the nested init report before and after the edit. The initial `inspect tasks` request may seem unusual as a way to examine the counter. The manager attaches the complete child report to each inspection. Its top-level epoch describes Tasks, while the child rows describe the individual children. The comparison selects only the two named counter rows. The second inspection targeted the counter directly.

```text
+ child dev_counter_ui | binary: blink_window | version: 9 | id: 15
+ child dev_counter | binary: js_service | version: 9 | id: 14
```

These lines were identical before and after replacement. Here `version: 9` is the version written into the init configuration for an execution epoch. The manager had changed the **package** version to 2. Neither child ID changed. The captured window continued to use its existing native view, and the JavaScript instance increased from 9 to 10. [The extracted reports and serial observations](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-038--an-in-guest-javascript-development-workstation/sources/processes.txt) preserve the original field names.

I repeated the test from a fresh disk derived from the same native build. On this pass the [input script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-038--an-in-guest-javascript-development-workstation/scripts/01-editor.py) performed the entire edit. It positioned the cursor on the increment line, used End and Backspace to remove the digit and typed `5`. In the other field it inserted `plus ` at the beginning of the button label. It then selected Run project, waited for the release notification, clicked the button and read the logs. The script uses the QEMU monitor to send PS/2 events and waits for the same messages a human operator can observe on the serial console.

| Second run | Release | Epoch | Instance | Generation | Observation |
| --- | ---: | ---: | ---: | ---: | --- |
| First snapshot | 1 | 9 | 9 | 0 | Initial count 0 |
| First action | 1 | 9 | 9 | 1 | Worker logged 1 |
| Activate replacement | 2 | 9 | 10 | 2 | New body and label available |
| First action on replacement | 2 | 9 | 10 | 3 | Worker logged 5 |
| After cold boot | 2 | 5 | 5 | 0 | Reopened source adds 5, count 0 |
| Action after boot | 2 | 5 | 5 | 1 | Worker logged 5 |

The activation itself accounts for the change from generation 1 to generation 2. There was only one user increment in each release before the reboot. Reading the logs did not increment the counter. The result after replacement distinguishes a new closure from a continuation of the old one. A continuation would have displayed 6 after adding 5 to the previous 1.

The difference between the two experiments is intentional. The first established continuity of both native children with independent reports. The second supplied an automated input sequence and exercised the improved diagnostic. The [evidence extractor](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-038--an-in-guest-javascript-development-workstation/scripts/02-processes.py) compares the first pair of reports and checks the different expected values in each trace. It needs the recorded local runs. The exported text is sufficient for a reader to repeat the comparisons by inspection.

## Reopening a project after a cold boot

I saved the workspace in Atlas and stopped QEMU. The following boot used the same writable disk overlay. No operator package command was issued to install or start the counter. Fleet loaded the catalog, found the saved application IDs and started the required workers. The creation order changed. The counter received epoch 5, worker ID 7 and window child ID 8. These identifiers are meaningful within the new boot. The release remained 2.

The developer console initially supplies its starter draft. Selecting **Open** for `dev_counter` requests the stored source through the manager. In the automated test's recovered session both fields contained the edited text. The increment was five, the label still began with “plus” and the application displayed zero. There was no step that copied a host source file into the editor.

![After a cold boot the saved source adds five while the fresh counter shows zero](./_assets/genode-038-open-project.png)

*The console has loaded the stored project. The recovered worker started at epoch 5. Its log contains the start and readiness events. The number on the left has been initialized by the service factory.*

The next click exercises the restored code. The button and log must agree. This is an important test because a code editor could reopen the correct source while a previously bundled application continued executing a different release.

![The first click after recovery produced five in both applications](./_assets/genode-038-final-desktop.png)

*The first action after reboot produced the log entry “value 5”. The application footer identifies release 2, instance 5 and change 1. The two windows were rendered in the guest.*

The restored label establishes that the view code survived. The amount added and the worker log establish that the service code survived. The zero observed before the click establishes that the old in-memory value did not survive. An application that needs durable values requires another explicit decision about ownership and storage. The shared-document work in GENODE-039 provides one example of how two applications can cooperate over durable data.

## Limits on the source path

Each request is serialized into a finite Report buffer. The native [channel definition](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/channel.h) allocates sixteen 4,096-byte records, or 65,536 bytes. This number is a transport capacity. It is not the number of text characters the developer can enter in each field.

Consider an editor action containing a source file. Its quotes, newlines and backslashes can require escaping in the JSON string. The catalog write can enclose the serialized package inside another JSON request as the SQL argument. A single non-ASCII character can occupy more than one UTF-8 byte. The request carrying the draft, the catalog write, the worker boot reply and the window snapshot do not have identical overhead.

The [manager fixture](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-037--fleet-application-lifecycle-and-supervision/scripts/01-manager.mjs) used a source comment containing 8,192 copies of a three-byte character. The resulting SDK write envelope measured 25,020 bytes. Reopening that project returned exactly the original service string. This is a host measurement for one payload. The fixture uses a captured database call and checks the packaged text held by the manager. The cold boot provided the separate storage test for the small counter. The experiment does not establish a maximum editable project size for every combination of source and runtime state.

A second limit concerns the program's semantics. Compiling a function body can identify malformed JavaScript. It cannot determine whether a service will eventually return a snapshot or whether rendering the proposed component will succeed. A compact additional experiment would supply a syntactically valid view that throws during its first render and record which parts of the previous application remain usable. The current procedure has no successful-first-paint acknowledgement in its installation transaction.

## How to reproduce the experiment

The public [Sculpt Lab repository](https://github.com/wesen/sculpt-lab#running-the-current-desktop-and-editing-an-application) contains the source overlay and the build prerequisites. Start with a prepared native checkout. The following commands use the numbered scripts in the public ticket directories. `TICKETS` is the absolute path of the lab's `ttmp/2026/12/18` directory. The first command group starts the build. Wait for image readback and its digest before starting the next group.

```sh
s=$(echo "$TICKETS"/GENODE-036--*/scripts)
e=$(echo "$TICKETS"/GENODE-038--*/scripts)
tmux new-session -d -s build36 "bash '$s/03-build.sh'"
```

Use a clean, named overlay. The default guest uses loopback port 8082. After Fleet reports an empty catalog, install the initial packages. The Monitor package remains staged so the editor replay can also exercise the desktop review path.

```sh
tmux new-session -d -s desk36 "bash '$s/02-boot.sh' desk36 example"
# Wait for Fleet ready packages=0 in sources/local/desk36.serial.
python3 -B "$s/05-exercise.py" desk36 install
```

The editor replay assumes an untouched 1920 × 1080 desktop with the Sculpt overview visible and the standard input mapping. The measurements used one uninterrupted replay. The script stores screenshots in the GENODE-036 local run directory and refuses to overwrite a capture of the same name. Use a fresh test directory for a repeat. In a separate terminal, observe the guest serial output.

```sh
tmux new-session -d -s editor38 "python3 -uB '$e/01-editor.py' desk36"
tail -f "$s/./_assets/genode-038-local/desk36.serial"
```

Look for the compiler diagnostic, release 1, the first value, release 2 and the new value. Inspect the child report using the local operator connection. To observe the same transition manually, issue the inspection once before Run on the modified project and once after it.

```sh
studio=repos/gems/experiments/workspace/studio/studio
"$studio" --socket ../desk36.operator inspect dev_counter
"$studio" --socket ../desk36.operator logs dev_counter
```

The [integrated save script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-036--atlas-desktop-and-session-restoration/scripts/08-save.sh) also tests the storage, web and recovery milestones. It deliberately stops Tasks during supervision testing. A manual editor test can instead select **Settings**, enable launch at boot and save the workspace. Stop the guest with the monitor, wait for its tmux session to exit and boot the same overlay again. Select Code editor, enter the saved ID and choose Open before changing any source.

## What the experiment established

The desktop can create a graphical application from text entered in the running guest. It can replace the service and view together, preserve their native process identities during that replacement and load the installed release after a cold boot. The service receives a restricted package declaration, while the privileged development operation belongs to Console. The program's in-memory data follows the lifetime of its service object.

The strongest evidence comes from combining observations that answer different questions. The screen records what the user saw. The worker log records which operation changed the value. The nested init report records which children remained alive. The second boot establishes which parts of the project had reached persistent storage. No single one of those observations would have been sufficient to establish the full result.
