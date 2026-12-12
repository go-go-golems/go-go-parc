---
title: "Running a private disk workbench under Slop Desktop authentication"
aliases: ["NCDU-003 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: ncdu-agent
repo: /home/manuel/code/wesen/2026-12-13--ncdu-agent
branch: main
tickets: [NCDU-003]
tags: [project, slop, ncdu, filesystem, security]
status: active
---

# Running a private disk workbench under Slop Desktop authentication

The first real scan counted eight entries. It reported 65,542 bytes of unique file length, 4,096 bytes allocated and one partially readable tree. After the operator withdrew filesystem access, the same numbers remained visible. The next attempt to start a scan failed. Both observations were correct.

NCDU-003 joins the Linux module in [[SLOP3-044 report]] with the persistent index in [[NCDU-002 report]]. The last implementation step was to determine who could reach the application, how to start it without reusing an existing login, how to demonstrate that the results corresponded to real filesystem metadata and how to retire that data. The integration also uncovered a scheduling cost that did not appear in the Node tests.

The relevant ncdu-agent commits are `9b426a8` for the launcher and integration fixture, `e8a9eed` for the scheduling change and `84b4162` for the final UI replay. Slop runs from the dedicated `task/ncdu-hostfs` worktree.

## 1. Why a local service still needs authentication

A listener bound to 127.0.0.1 limits where a network connection can originate. It says nothing about which local process made the connection. Slop's development sign-in accepts an email without proving ownership of that address. The original fixture launcher also grants guests permission to view and interact. This is useful for demonstrating a generated filesystem. It would let people inspect a persistent inventory of real names if used unchanged.

The private launcher uses the authentication protocol already implemented for Slop Desktop. It runs the Go server in desktop mode, without opening Electron or changing a user's normal Desktop installation. On initialization the launcher creates an owner-only directory with a separate database, credentials, staged application and server configuration. It starts the server in a named tmux session and waits for a pidfile that the new server writes after binding its listener.

The distinction between a ready listener and the correct listener matters. A successful HTTP GET on a fixed port could be answered by a preexisting service. Here the new process must successfully bind before the launcher attempts to obtain an owner login. An existing profile is refused by the start command. Restart is a separate operation with different semantics.

### Two ways the owner uses Slop

The command line needs a credential to install the application and invoke its actions. The browser needs a signed-in session. Slop already implements both exchanges. They share the newly generated launch secret, which stays outside the application bundle.

```mermaid
sequenceDiagram
    participant L as Launcher
    participant M as Main host
    participant B as Owner
    participant A as Live app host
    L->>M: Approve CLI device login
    L->>M: Request one-time handoff
    L->>B: Private local page with two links
    B->>M: Redeem one-time callback
    M-->>B: Main session
    B->>A: Begin live sign-in
    A-->>B: State and redirect
    B->>M: Request session handoff
    M-->>B: Live callback
    B->>A: Redeem code and open /ncdu
    A-->>B: Owner view
```

The main and live hosts have different jobs. The main host handles account authentication and administration. The live host serves the application shell and authorizes a view on the mounted store. A successful callback on the first host does not alone demonstrate permission on the second. This is why the temporary owner page contains two instructions, and why the test finishes by creating a live view.

## 2. What is actually installed?

Read the staging list in `private-app/run.sh`. It includes the private manifest, actor and HTML, a compiled React bundle and stylesheet, the SQL and IR helpers, formatting and treemap code, and the index and walk migrations. The two intermediate fixture migrations for query caches and simulated findings are unnecessary. The real deployment never uploads the profile directory.

The launcher creates the app store ncdu and the instance ncdu1. It verifies that the running application is the first snapshot of the new store and has no activation error. It grants that reviewed snapshot access to the configured root. The label is derived from the device and inode of the approved directory. Restart recomputes the label before launching the server. That is a useful check for ordinary replacement of the directory. It cannot eliminate every change possible before the kernel opens the configured path, so the owner must control the selected directory's parent.

The distinction between these two commands prevents a silent privilege change.

- **Start** creates an isolated profile, installs code and grants access to its first version.
- **Restart** reuses the installed code and trust state. It does not push the latest files from a developer's working tree or issue a replacement grant.

A new version deserves review even after host access is revoked. New code might have no access to the original directory and still be able to query names the previous version stored.

## 3. Construct a fixture that can contradict the implementation

A good integration fixture should expose different incorrect implementations with different observations. Here is the final fixture, abbreviated only in the list of empty files.

```text
temporary parent
  outside                     sentinel outside approved tree
  tree/                       approved root
    one/
      a                       six bytes
      0 ... 199               zero-length names
      two/sparse              length 65536
    z                         hardlink to one/a
    denied/                   mode 000
    pipe                      FIFO
    link                      symlink to temporary parent
    <img src=x onerror=alert(1)>    literal filename
```

The hardlink catches naive addition. The sparse file distinguishes logical length from allocation. The inaccessible directory exercises coverage propagation. Following the link would introduce both an outside file and a cycle. Opening the pipe for ordinary reads could block the traversal. The markup in the last name exercises rendering, since the owner did not author every filename a scan may encounter.

The expected result comes from an independent Python walk. It examines regular files with lstat, keys the observations by the pair of device and inode numbers, then sums lengths and allocated blocks. The calculation uses the actual allocation observed on this machine. An integration test that assumes a fixed allocation for a sparse file can fail on a different filesystem even when the scanner is correct.

| Observation | Final result |
|---|---:|
| Names other than directories | 206 |
| Descendant directories | 3 |
| Unique length | 65,542 bytes |
| Allocated | 4,096 bytes |
| Linked allocation excluded | 4,096 bytes |
| Root coverage | Partial |

Count the six-byte file once and add 65,536. The zero-length names change the enumeration and accounting workload without changing that sum. Including them forces the application through the boundary between batches.

## 4. An alarm and a turn have different costs

The first implementation stored each page and scheduled the next alarm. It was correct in SQLite tests. Those tests invoked the scheduled handler immediately. On the real server `pkg/actor/manager.go` uses a one-second ticker to find stores with due alarms. Asking for an alarm one millisecond later does not make the scheduler wake one millisecond later.

There is another way to start a new transaction. A pending hostfs promise returns control to Slop. When the disk operation completes, its handler continues on the actor thread in a fresh turn. That continuation can save the page and directly request the next page. SQL-only batches lack an I/O operation, so they explicitly yield through the existing time module.

```text
one durable start alarm
while generation is running
    read current phase
    if another directory page is needed
        await walk
        check generation, cancellation and cursor
        persist page
    otherwise
        perform bounded accounting or propagation
        await time.sleep(0)
```

| Run | First observation of completion after start reply |
|---|---:|
| Alarm after every page | 8.39 s |
| Continuation between pages | 0.47 s |
| Continuation with final UI fixture | 0.82 s |

These timings include CLI startup, polling and the delay to the initial alarm. They are not samples from a controlled throughput benchmark. The first comparison used the same fixture. The last run replaced one empty numeric filename with a name containing markup. Both revised runs removed the repeated dependence on the one-second ticker.

The tradeoff is recovery. An in-memory continuation disappears if the process dies. SQL preserves previously committed work, but the application does not purport to resume an arbitrary Linux directory position after a restart. If an attempt stalls, cancel it and rescan. The most recent published generation remains readable throughout.

## 5. What the integration test established

`check-login.py` exercised HTTP with separate session state per host. A request for a view before authentication returned 401. The first Desktop callback redirected successfully and replay returned 400. The live sign-in, main handoff and live callback each redirected. The resulting page and authorized view returned 200. The script prints paths without query strings so the receipt does not disclose one-time codes.

The private action test then rejected an anonymous caller and an executable predicate nested inside a batch. The DOM test replayed real actor responses into the exact JavaScript staged for deployment. It checked the displayed byte totals against the independent walk, located an SVG rectangle, selected the literal markup filename and confirmed that no image element appeared. Unexpected page fetch calls fail the controlled test.

No graphical browser was connected. The HTTP exchange and jsdom replay exercise substantial parts of the real system, but they do not verify the full live iframe, browser-specific cookie behavior, visual layout or network isolation of an arbitrary future build. An interactive review should check the sign-in sequence, scan control, cancellation, filtering and navigation in a dedicated browser profile.

## 6. How to reproduce and retire the profile

From the ncdu repository run the disposable integration first. It requires a non-root Linux account, the sibling Slop worktree, Go with SQLite support, Node and pnpm, Python 3, OpenSSL, Bash and tmux. It refuses an existing profile.

```sh
python3 private-app/smoke.py
```

For an interactive run, use a directory approved for indexing. The following path is a placeholder. Open the printed local file promptly and follow both links in order. The live host uses port 18320.

```sh
cd private-app
./run.sh start /absolute/path/to/approved-directory
./run.sh cli call ncdu1 scan.status '{}' -o json
```

After withdrawal, scan.status showed available false while the result still contained the same totals. Starting another scan returned “hostfs grant unavailable”. This is the expected division of responsibility. The filesystem grant governs future collection. Store access governs previous observations.

To retire the data, withdraw access and stop the server. The final command permanently deletes this dedicated local profile. It takes no directory argument and never uses a path selected in the scanned tree.

```sh
./run.sh cli app untrust ncdu hostfs
./run.sh stop
./run.sh purge --confirm-private-profile
```

Browser data and external backups have separate retention policies. The automated qualification removed its generated profile and temporary tree. It did not scan personal directories. The private workbench remains metadata-only. Byte verification, model access and destructive operations would each change which data the owner is authorizing the program to use.
