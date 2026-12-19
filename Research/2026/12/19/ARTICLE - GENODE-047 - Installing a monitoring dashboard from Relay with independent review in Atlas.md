---
title: "Installing a monitoring dashboard from Relay with independent review in Atlas"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, relay]
tickets: [GENODE-047]
---

# Installing a monitoring dashboard from Relay with independent review in Atlas

A conversation in Relay requested a window that would show memory consumption, completed application calls and capability usage. The first request produced a pending package named *Component ledger*. I selected Decline in Atlas. The application did not appear in the catalog. A second request produced *Fleet readings*. This time I selected Install. The new program appeared in a native window, populated its rows from Monitor and continued to work after a cold restart with Relay stopped.

![The second proposal in Relay and its installed application in a separate Atlas window.](_assets/genode-047-r4-dash.png)

This article describes the authority, data representation and process lifecycle behind that result. The work is part of an experiment in which Genode services execute JavaScript in standalone V8 processes and graphical applications use native Blink windows. The test used a deterministic model fixture to obtain specific tool requests. The window manager, manager service, database, guest processes and measurement source were real. The live Qwen4 experiment in GENODE-044 exercised a different tool, the inline widget renderer.

## The question an installation test must answer

A chat application can already display a table of numbers. If all the user needs is the answer to a question about current memory consumption, a single query and a table are sufficient. A monitoring application has additional requirements. It needs a stable identity, a way to get another sample after the chat has ended, a user-visible declaration of access, and a definition that can be loaded again after the originating service exits.

Three existing interfaces in the lab address different parts of that problem.

* Relay can execute a named tool with structured input. Its chat mode determines whether a write is proposed to the user before the local handler runs.
* Fleet can check the imports of an application against the exports of running services. It owns an installed catalog, a separate set of pending candidates and an instance of Genode init.
* Atlas presents pending changes to the person using the desktop. Its review screen shows the package ID, version, imports, network flag, database mode and worker and window budgets.

The simplest persistent implementation would install a fixed monitoring app ahead of time and let the model open it. That is a useful product behavior. It cannot tell us whether a program proposed in a conversation can be reviewed and then saved under its own identity. This experiment creates an actual catalog entry after the human decision. Its code comes from a reviewed template. The requesting model chooses the title and the ordered subset of metrics.

## Two tools with different effects

The bindings are in [relay/system.js](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/system.js). Relay already maintains a list of tool definitions, a lookup table by name and a collection of implementations. The integration registers the new tools in those structures before the application starts. This preserves the normal sequence of tool calls, approvals, result events and assistant turns.

The inspection tool has a single field called `source`. Its allowed values designate the four observations below. Each method has an existing signature in its provider's manifest. The browser never supplies the spelling of a target method or the path for a file listing.

| Input | Fleet grant | Argument | Result in the diagnostic run |
| --- | --- | --- | --- |
| tasks | tasks.summary | null | One task |
| documents | files.list | /data/Documents | Zero names |
| notebook | notebook.summary | null | Zero documents |
| monitor | monitor.sample | null | Seven catalog entries and a report of 2,537 characters |

An empty listing was a successful result from the running Files provider. If a provider is unavailable, the manager returns an error to the calling tool. Substituting a zero in that case would make the two conditions indistinguishable.

The proposal tool is a write. For the second submission the fixture delivered these arguments.

```json
{
  "title": "Fleet readings",
  "metrics": ["memory", "calls", "capabilities"]
}
```

The first metric becomes the initial selection. All three appear as clickable controls in the order requested. The model cannot specify a package ID, a program, a network session, a database or an additional provider. A raw executable package would be more general. Reviewing arbitrary source and its effects would require a different user interface and admission policy. The template makes the scope of the decision small enough to inspect directly.

![A typed fixture request produced a proposal through the ordinary chat tool path. The answer asks the user to open Review.](_assets/genode-047-second-proposal.png)

## What Fleet authorizes

In this system a service identity has both a name and a running epoch. If the operator restarts a service, the next incarnation has a new epoch. [The Fleet manager](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js) reads the label supplied with the native Report session, finds the live instance and checks its epoch before dispatching a worker request. A model-supplied string cannot stand in for that label.

Relay's standalone service has a desktop operation. Its manager handler is available to the Relay worker. The handler resolves a requested source through a fixed table, then invokes the provider using the ordinary broker. The broker checks the caller's declared import and the provider's actual signature. The response is a serialized string that the manager parses into structured data before returning it.

```text
Relay page                         Atlas shell
    |                                  |
    | proposed arguments               | independent decision
    v                                  v
relay worker                       desktop session
    |                                  |
    +-------> Fleet manager <----------+
                  |
                  +---- pending candidate in memory
                  |
                  +---- approved package in Records
                  |
                  +---- graph published to Genode init
                                    |
                           desk_metrics worker
                                    |
                             monitor.sample
                                    |
                             Monitor worker
```

Ordinarily Fleet starts imported providers when it starts the consumer. Making every inspection grant an eager dependency would open several graphical programs to answer even a simple chat message. I added an optional subset of the ordinary imports. Each optional entry must also occur in the import list. The planner skips those entries during automatic startup. Invocation still goes through the same grant and readiness checks.

Relay keeps `vault.run` as a normal dependency. The inspection methods are optional. The generated dashboard has just one required dependency, `monitor.sample`. This difference is directly testable. The desktop can launch Relay without opening Monitor. A newly booted system that launches the dashboard brings Monitor up first.

## From an argument object to a candidate

The [system handler](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/relay/system-manager.js) uses the title limit already enforced for Studio packages. It requires a nonempty selection of distinct metric names from the supported set. It then copies the fixed template and assigns the accepted data fields. The title stays a display string. The selected names are values read by the service. They never become JavaScript source or native init configuration text.

```text
when the current Relay worker requests a dashboard
    validate title and metric selection
    copy the compiled desk_metrics template
    set title and selection on the candidate
    check that its identity is available
    check its dependencies and the prospective resource graph
    request the existing Fleet stage operation
    return identity, version and review instructions
```

The template is an ordinary Studio application. During staging the existing compiler bundles its TypeScript service and React view. The package measured 4,102 bytes before the per-proposal fields were applied. The manager includes the template in its ROM. It can therefore create the package in the guest without a compiler inside Sculpt.

Two negative requests tested the boundary before any candidate was offered. The diagnostic script requested the operation named install through the desktop tool interface. The manager refused it. It also refused a dashboard containing an undeclared metric. These tests exercise two particular paths. They do not constitute a general isolation proof.

### The human decision

The review screen received a candidate with the fixed ID `desk_metrics` and version one. It displayed the Monitor import, an offline window, no database and the component budgets. The operator controls in Atlas send their decisions through a different session from the worker proposing the change.

![The first candidate is visible in the trusted Atlas review panel with the exact grant and resource budgets.](_assets/genode-047-r4-review.png)

I clicked Decline. The manager recorded the rejection and removed the candidate. I then closed the generated Observatory preview, created another chat and typed the second fixture request through the emulated PS/2 keyboard. The replacement used the same reserved ID. Its title and ordering differed from the first request.

![A new candidate after declining Component ledger. The package is awaiting the operator's second decision.](_assets/genode-047-r4-offer.png)

The resulting manager trace provides a way to distinguish the operations.

```text
Fleet desk_metrics pending installation
Fleet desk_metrics declined version=1
Fleet desk_metrics pending installation
Fleet desk_metrics install version=1
Fleet desk_metrics start epoch=12
Fleet desk_metrics ready epoch=12
```

Installation and execution were separate actions. I used the private Studio operator to start the installed app after accepting it in Atlas. The operator could also install trusted software directly. The independent review property here concerns the Relay tool path. The privileged development socket and the host controlling QEMU must remain trusted.

## Reading the numbers on the screen

The dashboard service calls Monitor, parses the existing nested init report with [Monitor's child parser](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/monitor/report.ts) and joins the rows to Fleet profiles by application name. The React view orders the rows by the selected metric. It uses Monitor's one-second refresh interval and allows the user to pause it.

The first captured dashboard showed 14 components, 1,171.2 MiB used, 1,864 capabilities used and 53 completed Fleet calls. Relay's view accounted for 192.0 MiB and its service for 33.2 MiB. These figures are observations of one guest configuration, with several programs already open.

| Quantity | Source | Interpretation |
| --- | --- | --- |
| Used MiB | Nested init child RAM report | Observed guest component resource use |
| Used caps | Nested init child capability report | Capabilities accounted to the child |
| Fleet calls | Broker completion counter | Completed calls recorded against the provider |

The bar length for a row is proportional to its value divided by the largest value in the current selection. The display uses one as a denominator when all observations are zero. A full bar identifies the largest observation in that sample. It says nothing about how close the child is to exhausting its quota.

In particular, the review screen advertises a 704 MiB budget for the window and a 64 MiB budget for the service. The first display showed 146.2 MiB for the dashboard UI. The difference between that figure and 704 MiB is significant. A quota constrains admission and future allocation. The resource report describes a running component at a particular instant. Neither quantity is a measurement of the host process's resident set or a detailed census of live JavaScript objects.

The completed-call column also has a specific interpretation. The manager measures calls dispatched through its broker. A framebuffer refresh, a database operation on a direct service route and an individual kernel IPC can all take place without increasing that counter. The sampling loop itself does generate a broker call. A program measuring activity can therefore contribute to the activity it reports.

![The user selected the calls metric. Sorting and bar lengths change using the same component rows.](_assets/genode-047-r4-calls.png)

## What survived a cold restart

I shut down QEMU, kept the writable disk and booted the same image again. Fleet recovered eight installed packages. The operator requested `start desk_metrics` first. Monitor became ready at epoch one and the dashboard at epoch two. The list operation showed Relay, the model vault and the other providers stopped.

![After reboot, only the Monitor pair and the dashboard pair are running inside Fleet. Both views show the same 350.7 MiB and 464 capabilities.](_assets/genode-047-r4-reboot.png)

The two windows provide a useful consistency check. Each reported four children, 350.7 MiB and 464 capabilities. Monitor displayed three completed calls while the dashboard displayed two. Each window requested a sample independently. Their observation times differed, and the act of providing a sample changes the next counter. A comparison that required identical counter values on unsynchronized screens would have rejected a valid result.

Persistence comes from the approved package stored in Fleet's catalog database. The dashboard declares no private database. It reconstructs the rows from each new Monitor sample. The title, chosen metrics and packaged implementation survive because they belong to the installed definition. The previous timer and JavaScript objects belong to the retired instance.

## Repeating the experiment

On the prepared release, start the fixture profile and start Monitor from Atlas. Open a new Relay chat. Use the fixture's tool syntax to request a reproducible proposal.

```text
[tool:propose_dashboard] {"title":"Fleet readings","metrics":["memory","calls","capabilities"]}
```

Open **Atlas → Review**. Before accepting, inspect the ID and the one declared provider. Declining the first proposal allows a second proposal with the same ID. After installation, start the dashboard through Atlas or use the normal Studio start command. The fixture text is a test input understood by the explicit offline model. Human requests to a live provider go through that provider's normal tool-selection logic.

The ticket contains `scripts/desktop.js` for the structured observations, `sources/protocol.txt` for the selected guest trace and the original full-resolution frames. The negative requests, two decisions, independent start and cold boot answer different questions. Taken together they establish a narrow result. A conversation can describe a useful monitoring program, a separate desktop session can approve it, and the installed program can obtain new observations after the conversation process is gone.

The current implementation allows one reviewed dashboard under a reserved name. Additional layouts, changes to an installed definition and explicit selection of a new grant set require further design. Keeping the template fixed allowed this experiment to isolate installation, authority and persistence without introducing a second general-purpose program loader.
