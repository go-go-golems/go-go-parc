---
title: "PROJECT REPORT - slop v3 - Slop Desktop - Packaging a Host-Routed Server as a Desktop App - What localhost Names Resolve To - A Technical Deep Dive"
aliases:
  - SLOP-014
  - Slop Desktop
  - slop desktop app
  - localhost name resolution on macOS
status: active
type: article
created: 2026-12-10
repo: /Users/manuel.odendahl/code/go-go-golems/slop-computer
branch: task/SLOP-014-desktop-app
ticket: /Users/manuel.odendahl/code/go-go-golems/slop-computer/ttmp/2026/12/10/SLOP-014--slop-desktop-a-self-contained-app-to-start-and-manage-a-local-slop-server
tags:
  - article
  - project-report
  - slop
  - desktop
  - electron
  - networking
---

# slop v3: packaging a host-routed server as a desktop app

Slop Desktop is a proposed application that installs slop on a person's computer, starts the server with one click, shows it in a window, and manages it: state, logs, settings, backups and updates, plus a working `slop` command in the terminal. The question that started SLOP-014 was short ("what would a self-contained Electron-or-something app look like?"), and most of the answer turned out to depend on one property of slop that is easy to overlook: the server decides what a request is for by its `Host` header, and every default host name ends in `.localhost`.

That property moved the design from a matter of taste to a matter of measurement. Which programs on a Mac actually resolve `apps.localhost` or `s3f9c...sbx.localhost` to the loopback address? A small set of probes answered it: Chromium and curl do; WebKit, Go, Node and Python do not. That one result chose the desktop toolkit (Electron, not Tauri or Wails), exposed a bug in the existing CLI (it cannot reach a local server on macOS at all), and shaped how the desktop app's own main process has to talk to the server. The rest of the design (a launch-secret sign-in, a port that never changes, backups before upgrades) follows from other properties of slop described below.

This report explains how slop routes requests and why its host names carry the port (chapters 1 and 2), the resolution experiment and its consequences (chapters 3 and 4), the sign-in design (chapter 5), supervision and the port policy (chapter 6), data safety across upgrades (chapter 7), packaging (chapter 8), the plan (chapter 9), what was built and what the tests showed (chapter 10), and the rules that generalize beyond slop (chapter 11). The design was implemented on branch `task/SLOP-014-desktop-app` after this report was first written; chapter 10 describes the result and where the build departed from the plan.

> [!summary]
> - slop routes by `Host`, and its default hosts are `slop.localhost:<port>`, `apps.localhost:<port>`, `site.localhost:<port>` and the wildcard `*.sbx.localhost:<port>`. A desktop shell has to render all of them, including wildcard names inside iframes.
> - On macOS 15.8.3, Electron (Chromium) reached every host kind with working cookies; WKWebView, Go's resolver (pure and cgo), Node's `dns.lookup` and Python's `getaddrinfo` all failed to resolve the names. curl succeeded because it maps `.localhost` itself. Electron is therefore required, and the Go CLI needs a loopback dialer.
> - The existing `--local` sign-in gives an admin session to any process that knows an admin email. The design replaces it in desktop mode with a per-launch secret that the Electron main process trades for a one-time handoff code, reusing slop's existing handoff table.
> - Sandbox origins include the port, so the port is chosen once and never changed automatically; `system.db` migrates forward only, so every update stops the server and backs up the data directory first.

---

## 1. What has to be packaged

slop is a server that hosts apps on **stores**. A store is a durable container (documents, files, SQL tables, a commit log) held in its own SQLite database. An **app** is a store whose file tree contains `app.json`; other stores run it, with pages in the browser and optionally an **actor** (`actor.js`) on the server. Every operation the server performs is a **verb** (`store.new`, `docs.get`, `mount.set`), and one verb table serves the HTTP API, the back office UI and the CLI.

Two facts about the binary make a desktop package plausible in the first place. The first is that `slop` is a single Go executable that is both the server (`slop serve`) and the CLI (every other subcommand), with the back office and the page runtime compiled in through `go:embed`. The second is that all server state lives in one data directory:

| Path under `data/` | Holds |
|---|---|
| `system.db` | people, sessions, delegates, grants, mounts, policy, LLM usage |
| `stores/<id>/` | one SQLite database per store |
| `blobs/` | file contents, content-addressed |
| `agent/` | agent sessions |
| `secret.key` | the server's HMAC key, generated on first start |

A desktop app therefore does not need its own UI for slop's content, and it does not need to understand slop's storage. It needs to start a process, know when it is ready, show its pages, stop it cleanly, and copy one directory at the right moments.

The server already exposes what a supervisor needs, in `cmd/slop/cmds/serve.go` and `pkg/host/host.go`:

- `--pidfile` writes the server's own PID after the port is bound and removes the file on exit. A second server that fails to bind never touches the first one's file.
- `GET /healthz` answers `ok` while the process is up; `GET /readyz` answers `{"ok":true}` once `system.db` responds. Both answer on any `Host`, so a probe can use `127.0.0.1`.
- SIGINT and SIGTERM trigger `http.Server.Shutdown` with a five-second deadline, after which the eval worker processes are closed.

In the scratch run that preceded the design, sending SIGTERM to the PID in the pidfile stopped the server and the pidfile disappeared, as the code says it should.

## 2. Routing by host name

### 2.1 Four kinds of host

The central dispatch in slop is a switch on the request's host, not its path. `Config.HostKind` in `pkg/config/config.go` classifies the `Host` header, and `Server.ServeHTTP` sends the request to one of four handlers:

```go
switch s.Cfg.HostKind(r.Host) {
case "main":    // back office, /auth/*, /api/v1, /device
case "live":    // mounted apps, the shell, guests
case "static":  // published files, no sessions
case "sandbox": // s<label>.<sandbox>: store pages
default:        // /healthz, /readyz, else 421
}
```

Without a configuration file, `Config.Defaults` derives all four names from the listen address, and the port becomes part of each name:

```go
if c.Hosts.Main == "" {
    c.Hosts.Main = "slop.localhost" + port
}
if len(c.Hosts.Live) == 0 {
    c.Hosts.Live = []string{"apps.localhost" + port}
}
// static: site.localhost<port>
// sandbox: sbx.localhost<port>
```

A request whose host matches none of the configured names gets `421 unknown host`. This is why "just use `http://127.0.0.1:18300`" does not work: that host is not one slop answers to.

```mermaid
flowchart TD
    L["TCP listener 127.0.0.1:18300"] --> D{"HostKind(r.Host)"}
    D -->|slop.localhost:18300| M["main: back office, sign-in, API, device login"]
    D -->|apps.localhost:18300| V["live: shell and mounted apps"]
    D -->|site.localhost:18300| S["static: published files"]
    D -->|"s‹label›.sbx.localhost:18300"| X["sandbox: one store+app per origin"]
    D -->|anything else| E["/healthz, /readyz, otherwise 421"]
    style E fill:#fdd
```

### 2.2 Why sandbox names carry a hash and a port

A store's pages do not run on the live host. The live host serves a shell page that embeds the app in an iframe on an origin of its own, so that one app cannot read another app's cookies or browser storage. The origin's first label is computed in `pkg/doors/pages/views.go`:

```go
func (s *Door) label(storeID, app string) string {
    m := hmac.New(sha256.New, s.rt.key)
    m.Write([]byte(storeID + "\x00" + app))
    return "s" + hex.EncodeToString(m.Sum(nil))[:20]
}
```

and `sandboxURL` assembles `http://<label>.sbx.localhost:18300/v/<n>/`. A browser partitions `localStorage`, IndexedDB and cookies by origin, which is the triple of scheme, host and port. The label is stable while the secret key is, so an app keeps its browser storage across new versions of its code. It keeps it across restarts only if the key file, the sandbox host name and the port also stay the same. The desktop app owns two of those three, which is the origin of the port policy in chapter 6.

### 2.3 Sessions are per host, and the live host gets them by handoff

Sign-in happens on the main host. `Door.signIn` in `pkg/doors/auth/auth.go` finds or creates the person (`People.SignInUser`, which makes addresses listed in `admin_emails` admins), creates a session row (`People.CreateSession`) and sets an HttpOnly, `SameSite=Lax` cookie on the main host. Because cookies belong to one host, the live host cannot see that cookie. It obtains its own session through a **handoff** (`pkg/doors/pages/live.go`):

```mermaid
sequenceDiagram
    participant B as Browser
    participant Live as apps.localhost
    participant Main as slop.localhost
    B->>Live: GET /_site/login
    Live-->>B: set state cookie, 303 to Main /auth/handoff?host&state
    B->>Main: GET /auth/handoff (main session cookie)
    Main->>Main: CreateHandoff{person, host, return, state} (2 min, one use)
    Main-->>B: 303 to Live /_site/callback?code=hnd_…
    B->>Live: GET /_site/callback?code=…
    Live->>Live: TakeHandoff(code, host), compare state cookie, CreateSession
    Live-->>B: set live session cookie, 303 to return path
```

The handoff table is a general mechanism: a one-time code, bound to a host and a state string, valid for two minutes. Chapter 5 reuses it for the desktop sign-in with a new state value.

## 3. The experiment: who resolves `.localhost`

RFC 6761 reserves `localhost` and every name under it for the loopback address, and many developers assume that this reservation is enforced by the operating system. It is not, at least not on macOS. Each client decides for itself, and the decision determines whether that client can talk to slop.

Three probes were run on macOS 15.8.3 (build 24H241) against a scratch server started with:

```bash
slop serve --local --llm fake --data $S/data \
  --listen 127.0.0.1:18399 \
  --admin-email admin@example.com --pidfile $S/slop.pid
```

The Electron probe (`scripts/01-electron-localhost-probe.js` in the ticket) loads each host kind in a hidden `BrowserWindow` and then signs in through the local form from inside the page, to check that a main-host session cookie is kept:

```js
out.push(await load(win, `${main}/readyz`));
out.push(await load(win, `http://apps.localhost:${port}/`));
out.push(await load(win,
  `http://s0123456789abcdef0123.sbx.localhost:${port}/`));
await load(win, `${main}/auth/login`);
// in the page: POST /auth/local, then GET /auth/session
```

The WKWebView probe (`scripts/02-wkwebview-localhost-probe.swift`) loads the same three URLs in a `WKWebView` inside a minimal `NSApplication`, and reports either the page text or the navigation error. The Go, Node and Python checks call each runtime's name lookup directly. The results:

| Client | `slop.localhost` | `*.sbx.localhost` | Result text |
|---|---|---|---|
| Electron 33.2.1 | reached | reached | `{"ok":true}`; slop's 404 page; `signedIn: true, role: admin` |
| WKWebView | failed | failed | "A server with the specified hostname could not be found." |
| Go `net.LookupHost` (pure and `netdns=cgo`) | failed | failed | `lookup slop.localhost: no such host` |
| Node `dns.lookup` | failed | failed | `ENOTFOUND` |
| Python `getaddrinfo` | failed | failed | `nodename nor servname provided, or not known` |
| curl | reached | reached | connection attempt to 127.0.0.1 |

The table splits cleanly into clients that implement the `.localhost` rule themselves (Chromium, curl) and clients that ask the macOS resolver (WebKit through CFNetwork, Go, Node, Python). The resolver does not map subdomains of `localhost` to loopback. On Linux the situation differs: systemd-resolved and the `nss-myhostname` module do map them, which is a plausible reason the problem had not surfaced in slop's development, much of which happens on Linux.

Two details in the results are worth reading closely. Electron's "reached" for the sandbox name returned slop's own 404 page ("Not found. There is nothing at this address."), which proves the request arrived at the server and was dispatched as a sandbox host with an unknown label; a resolution failure would have produced a network error instead. And curl's evidence is an exit code: against an unused port it exited with 7 ("could not connect"), not 6 ("could not resolve host"), so it had resolved the name.

## 4. Consequences of the resolution result

### 4.1 The toolkit

A desktop wrapper for a web UI has three common shapes. Electron bundles Chromium and Node.js (around 100 MB or more). Tauri and Wails render with the operating system's web view (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux) and are an order of magnitude smaller. A tray-only launcher opens the person's default browser and is smaller still.

The probe rules out the system web view on macOS. Making WKWebView work would need one of two changes, and both are expensive. An `/etc/hosts` entry needs administrator rights and cannot express the wildcard `*.sbx.localhost`. Changing slop's host scheme (for example to path-based sandboxes, or to a domain with public DNS pointing at 127.0.0.1) would touch sign-in, cookies and the sandbox isolation model, which are the parts of slop that are hardest to change safely. A default-browser launcher works for Chrome, Edge and Firefox and is expected to fail for Safari, which uses the same engine as WKWebView (Safari itself was not tested).

Electron was chosen. Its cost is size and the obligation to ship updates whenever Electron ships Chromium security fixes. The decision record in the design guide marks the choice as revisitable: if a later macOS resolves `*.localhost` in WKWebView, the probe script answers the question in a minute.

### 4.2 The CLI cannot reach a local server on macOS

The same result explains a bug that exists today, independent of the desktop app:

```text
$ slop auth login --local admin@example.com \
    --server http://slop.localhost:18399
error: Post "http://slop.localhost:18399/auth/device":
  dial tcp: lookup slop.localhost: no such host

$ slop auth login --local admin@example.com \
    --server http://127.0.0.1:18399
Error: http_421: unknown host 127.0.0.1:18399
```

The first command fails in name resolution; the second resolves but is refused by host routing. The fix is in the client's dialer, not in the server. The CLI's transport rewrites the dial address for `localhost` and `*.localhost` to `127.0.0.1` and keeps the `Host` header unchanged, so routing on the server is untouched:

```go
func loopbackDial(ctx context.Context,
    network, addr string) (net.Conn, error) {
    host, port, err := net.SplitHostPort(addr)
    if err == nil && isLocalhost(host) {
        addr = net.JoinHostPort("127.0.0.1", port)
    }
    return dialer.DialContext(ctx, network, addr)
}
```

Every HTTP client the CLI builds has to use it, including the separate cookie-jar client in `approveLocally` (`cmd/slop/cmds/auth.go`). This is phase 1 of the plan because it is small, useful on its own, and a dependency of the desktop app's CLI integration.

### 4.3 The desktop app's own main process

The first draft of the design had the Electron main process (Node.js) call the server at `http://slop.localhost:<port>` to obtain the sign-in handoff. The second reading of the draft caught the error: Node's resolver is in the failing half of the table. The design now separates two kinds of call:

- Probes (`/healthz`, `/readyz`) go to `http://127.0.0.1:<port>`, which works because those two paths answer on any host.
- Calls that need a named host also go to `127.0.0.1`, through Node's `http.request` with an explicit `Host: slop.localhost:<port>` header (`desktop/src/main/net.ts`). Node's global `fetch` cannot do this, because the Fetch standard does not allow a caller to set `Host`. The first version of the design proposed Electron's `net.fetch` here, on the expectation that Chromium's network stack would resolve the names; the implementation never needed that expectation, and the plain-Node path can be tested without Electron.

## 5. Signing in without a password, safely

### 5.1 Why `--local` is not acceptable

slop's development sign-in, `POST /auth/local`, accepts any email and no secret. Anyone who can reach the port and knows an admin's address gets an admin session. During the scratch run, a single curl with only a `Host` header returned `303` and a session cookie. The configuration documentation already says "never on a reachable server", and a desktop server is reachable by every process on the machine every day, not just during a development session.

A desktop app nonetheless needs a sign-in with no password, because the person who started the app is by definition the owner and should land in a signed-in window. The requirement is therefore narrower than "no authentication": only the program that started the server may complete the sign-in.

### 5.2 The launch secret and the desktop handoff

The design gives that program a secret that nothing else has. On each launch the Electron main process generates 32 random bytes and starts the server with them in an environment variable, `SLOP_DESKTOP_SECRET`. The variable is chosen over an argument because other local users can read a process's arguments with `ps`. A new configuration block turns on desktop mode:

```yaml
desktop:
  owner_email: me@desktop.local
```

In desktop mode the server refuses to start without a secret of at least 32 bytes, and refuses to start if `local: true` is also set, so the password-less form is never available on a desktop server.

Two endpoints use the secret. The first, `POST /auth/desktop/handoff`, is called by the Electron main process with `Authorization: Desktop <secret>`. The server compares the secret in constant time, signs in the owner through the same `People.SignInUser` every other sign-in uses, and creates a handoff code with a new state value:

```go
code, err := s.People.CreateHandoff(ctx, identity.Handoff{
    Person: owner.ID,
    Host:   s.Cfg.Hosts.Main,
    Return: web.SafeReturn(in.Return),
    State:  "desktop-v1",
})
```

The second, `GET /auth/desktop/callback?code=...`, is loaded by the window. It takes the code (once, within two minutes, only on the main host), creates the session, sets the main-host cookie exactly as `signIn` does, and redirects. From there the live host signs in through the existing handoff of chapter 2.3, unchanged.

```mermaid
sequenceDiagram
    participant E as Electron main
    participant S as slop (main host)
    participant W as Window
    E->>S: POST /auth/desktop/handoff (Authorization: Desktop secret)
    S->>S: constant-time compare, SignInUser(owner), CreateHandoff(desktop-v1)
    S-->>E: {url: …/auth/desktop/callback?code=hnd_…}
    E->>W: loadURL(url)
    W->>S: GET /auth/desktop/callback?code=…
    S->>S: TakeHandoff, CreateSession
    S-->>W: Set-Cookie (main host), 303 to /
```

Why a code rather than letting Electron set the session cookie itself through `session.cookies.set`? Setting the cookie directly would make the desktop shell a second component that creates sessions, with its own idea of session lifetime and host. The code keeps the server as the only issuer of sessions, and it keeps the secret out of every renderer process and every URL. The code that does appear in a URL is useless after one use or two minutes.

### 5.3 The CLI login

The CLI's stored login is a **delegate**: a credential that acts as a person, limited by scopes (`read`, `write`, `admin`) and a lifetime. Today `slop auth login` obtains one through device login: the CLI requests a code (`POST /auth/device`), a signed-in person approves it in the browser (`POST /device`), and the CLI collects the delegate (`POST /auth/device/token`) and stores it in `credentials.json` under the OS configuration directory (`~/Library/Application Support/slop/` on macOS).

The design reuses the device flow rather than inventing a second way to mint a CLI login. A third endpoint, `POST /auth/desktop/approve`, takes the launch secret and a user code and calls `People.ApproveDevice` as the owner with every scope the owner's role allows. A new command, `slop auth desktop`, drives the three requests and then calls the existing `saveLogin`, so the result is an ordinary login delegate: listed on the People and agents page, revocable with `slop auth logout`, and never moved into the default slot if the person already has a default server. Because a delegate with the `admin` scope must expire within 90 days (`identity.MaxAdminDays`), the supervisor reruns the command whenever the stored login expires within 14 days.

## 6. Supervising the server

### 6.1 The state machine

The supervisor in the Electron main process owns at most one child process. Its states and transitions:

```mermaid
stateDiagram-v2
    [*] --> Stopped
    Stopped --> External: /healthz answers and no child
    Stopped --> Starting: start()
    Starting --> Running: /readyz ok
    Starting --> Failed: child exits or 30 s timeout
    Running --> Failed: child exits
    Running --> Stopping: stop()
    Stopping --> Stopped: child exits (SIGKILL after 10 s)
    Failed --> Starting: start()
```

`External` deserves its own explanation. A developer may already have a server running on the same port, started from a terminal. The supervisor detects it with `/healthz` before spawning anything, shows it in the tray as attached, and never stops or restarts it. In that state the app has no launch secret, so it cannot sign the window in; the window opens the main host and the person signs in by whatever method that server offers.

The stop path sends SIGTERM and waits ten seconds before SIGKILL. The server's own shutdown deadline is five seconds, so the margin covers the HTTP drain plus closing eval workers. On Windows, Node's `child.kill('SIGTERM')` terminates the process without a signal Go can catch, so the Windows build needs a different stop path; this is listed as an open question rather than solved.

### 6.2 The port policy

Chapter 2.2 established that sandbox origins include the port. If the app picked a free port at random on each launch, every app would lose its browser storage on every launch, and every stored CLI login (keyed by server URL) would point at an address nobody listens on. The policy is therefore:

- On first run, try 18300; if something that is not slop holds it, try 18301 to 18310, and save the first free port.
- After that, never change the port automatically. If the saved port is busy at launch, enter `Failed` with a message naming the port, and offer a manual change in settings that warns about lost browser storage.

The generated `slop.yaml` writes all four hosts explicitly rather than relying on `Config.Defaults`, so that host names cannot drift if defaults change in a future slop version.

### 6.3 What the shell does not do

The main window loads slop's own main host with `contextIsolation`, the Chromium sandbox, and no preload script. Pages served by slop include apps written by other people, and none of them should be able to reach the desktop app's IPC. Only the settings window, which loads a local file, gets a preload script with a narrow API (`getSettings`, `saveSettings`, `restart`, `backupNow`, `installCli`), and the main process checks each IPC sender's URL. Navigation to hosts outside the configured set opens in the default browser instead of the slop window.

## 7. Data safety across upgrades

slop's databases run in WAL mode, and the documented backup procedure is to copy the data directory with the server stopped. `system.db` migrates forward when a new binary starts and has no down-migrations; the documented rollback is to restore a backup and run the previous binary. A desktop app that updates itself automatically will apply those migrations on a schedule the person does not choose, so the update flow must create the rollback point itself:

```mermaid
flowchart LR
    A["update downloaded"] --> B["ask to restart"]
    B --> C["stop() the server"]
    C --> D["copy data/ to backups/pre-‹version›/"]
    D --> E["quitAndInstall()"]
    E --> F["new app starts new slop"]
    F --> G["system.db migrates forward"]
    style D fill:#dfd
```

The backup includes `secret.key`. Losing the key would change every sandbox origin (chapter 2.2) and make stored app secrets unreadable, so a backup without it would restore data that apps can no longer use as before. "Back up now" in the tray follows the same stop, copy, start sequence and keeps the five most recent copies. Blobs never change once written, so a later version can hard-link unchanged blob files from the previous backup instead of copying them.

## 8. Packaging

The `slop` binary links SQLite through `mattn/go-sqlite3`, which needs cgo, so it is built natively on each target rather than cross-compiled by setting `GOOS` and `GOARCH`. On macOS the arm64 and amd64 builds are joined with `lipo` into one universal binary, which `electron-builder` copies into the bundle as an extra resource (`Contents/Resources/bin/slop`). The binary is signed with the app's Developer ID and the hardened runtime, and the bundle is notarized.

One detail of slop matters here. The eval verb runs JavaScript programs in worker processes that are the same executable started with `eval-worker` (`pkg/jseval/pool.go`, `SelfCommand` uses `os.Executable()`). The bundled binary must therefore remain executable and signed at its installed path; a packaging step that strips the executable bit, or a signing configuration that covers the app but not the extra binary, would break eval without breaking anything else, which is the kind of failure that survives a smoke test.

The probe setup also surfaced a build pitfall. `npm install electron@33.2.1` skipped Electron's postinstall script because npm now asks for approval of install scripts, and running the script by hand produced an `Electron.app` without `Contents/Frameworks`, which failed at launch with `Library not loaded: @rpath/Electron Framework.framework`. Extracting the cached zip with `ditto -x -k` produced a working bundle. A CI build must approve the install script explicitly or use `electron-builder`'s own download, and should check that the framework directory exists.

## 9. The plan

The design guide splits the work into five phases, each mergeable and testable on its own:

1. **CLI loopback dialer** in `pkg/client` and in `approveLocally`, with an integration test that runs `slop auth login --local` against `http://slop.localhost:<port>` (this test fails on macOS today).
2. **Desktop sign-in**: the `desktop` configuration block and its start-time checks, `pkg/doors/auth/desktop.go` with the three endpoints, the `slop auth desktop` command, and a help page. Tests in `pkg/host`: a wrong secret gets 401, a callback code works once and only on the main host, desktop plus local refuses to start, the stored login is a login delegate.
3. **Electron spike, then the supervisor**: `desktop/` with esbuild like the rest of `web/`, the state machine, the window with the handoff, navigation rules, the tray.
4. **First run, settings, CLI install, backups**, including the owner's LLM access (`slop llm set me@desktop.local on`).
5. **Packaging and updates**: one package per architecture, signing, notarization, `electron-updater` with the pre-update backup.

Open questions that do not block phases 1 to 4: the Windows stop path, whether the owner email should be a real address (it is only used inside slop, and the default `me@desktop.local` sends nothing anywhere), and whether network sharing should ever be offered (it would turn the desktop server into a small production server with OIDC and real host names, which is out of scope).

## 10. What was built and what the tests showed

All five phases were implemented, in five code commits (`b574c57d`, `d1999d2f`, `be610c1c`, `cb786b09`, `9ec2d5e5`) plus diary and guide updates. This chapter reports the result in the order of the plan, then the failures that taught something, then the state of the package.

### 10.1 The CLI fix, and a test that had been failing

The loopback dialer (`pkg/client/dial.go`) is twenty lines: `IsLocalhost` recognizes `localhost` and every name under it, and `DialContext` rewrites only the dial address. Its value became visible before it was written. The repository already contained `TestAuthLoginLocal`, which logs in against `http://slop.localhost:<port>`, and on macOS it failed:

```text
--- FAIL: TestAuthLoginLocal (0.06s)
    auth_test.go:91: admin login: Post "http://slop.localhost:53339/auth/device":
    dial tcp: lookup slop.localhost: no such host
```

With the dialer it passed. The test had been passing on Linux, where the resolver maps `*.localhost`, which is consistent with the platform split measured in chapter 3.

### 10.2 The server side

Desktop mode is a `desktop:` block in `slop.yaml` (`owner_email`, `owner_name`) plus a launch secret of at least 32 bytes in `$SLOP_DESKTOP_SECRET`. `slop serve` refuses to start without the secret, or with both desktop mode and the local sign-in. Three routes exist only in desktop mode (`pkg/doors/auth/desktop.go`): the handoff that trades the secret for a one-time code, the callback that redeems the code in the window, and an approval that completes a device login as the owner for `slop auth desktop`.

Two details were not in the design. First, the server removes the secret from its own environment right after reading it. Eval workers are the `slop` binary re-executed by the server (`pkg/jseval/pool.go`), and a child process inherits its parent's environment, so without the removal every eval worker would hold the launch secret. Second, approving a device login requires an `access.Principal` for the owner, because `Mint` refuses anything but a signed-in person. The approval creates a real session for the owner, authenticates it through the same `People.Authenticate` every request uses, approves, and deletes the session. Constructing a principal by hand would have bypassed the invariants `Mint` depends on.

### 10.3 Two layers in the app, tested differently

The Electron app (`desktop/`) is split by what can be tested without Electron:

```mermaid
flowchart TD
    subgraph Node["Plain Node.js (node --test)"]
        S["settings.ts: desktop.json, slop.yaml"]
        N["net.ts: 127.0.0.1 + Host header"]
        V["supervisor.ts: state machine"]
        A["auth.ts: handoff, slop auth desktop"]
        B["logs.ts, backup.ts, cli.ts"]
    end
    subgraph E["Electron (Playwright smoke test)"]
        I["index.ts: window, tray, IPC, quit"]
        R["renderer: settings, first run, log"]
    end
    I --> V
    I --> A
    V --> X["real slop binary"]
    style X fill:#dfd
```

Eleven unit tests cover the bottom layer; three of them start the real `slop` binary and check the supervisor's states (`starting`, `running`, `stopping`, `stopped`), that a server left behind by a crashed run is replaced, that an occupied port fails with a message naming it, and that a server the app did not start is shown as external and survives `stop()`. The top layer is covered by one end-to-end script that drives the real app through a first run, checks that the main and live hosts are signed in as the owner (an admin), that the CLI login and the `desktop` remote exist, that `slop --server desktop eval -e 'return 6 * 7'` answers 42, that quitting stops the server, that a second launch opens signed in without renewing the CLI login, and that an ended session is signed in again from `/auth/login`.

### 10.4 Refinements made while building

Four decisions changed during implementation, each for a reason found in the code:

| Planned | Built | Reason |
|---|---|---|
| `net.fetch` for named hosts | `http.request` to 127.0.0.1 with `Host` | no resolver needed; testable in plain Node |
| skip only non-slop programs on the first-run port | skip every occupied port | a first run must not attach to a developer's own server |
| any server on the port is external | a server in the app's own pidfile is replaced | its launch secret died with the crashed app, so its window could never sign in |
| "Open apps" in the default browser | in the app's window | Safari's engine cannot resolve the names |

### 10.5 Failures that taught something

Three failures took longer than they should have, and each has a general lesson.

**A test server that never closed.** The occupied-port test used `net.createServer()` with no connection handler as a blocker, and its cleanup hung for 120 seconds. The first hypothesis was a socket leak in the probe. A reproduction counted the blocker's open connections after a probe timed out: one with Node's default agent, one with `agent: false`, and zero once the blocker's handler called `socket.resume()`. A `net.Server` without a connection handler never reads its sockets, so it never observes the client closing, and `close()` waits for connections that will not end. The probe was correct; the test's blocker was not.

**A fetch that failed every time.** The re-sign-in check evaluated `fetch('/auth/session')` in the window after returning to `/agents`, and failed with `TypeError: Failed to fetch` on every retry. The page `/agents` sends `Content-Security-Policy: default-src 'none'`, which forbids `fetch` from that document. The check now returns to the back office instead. The general point is that a page's CSP constrains test code injected into it exactly as it constrains the page's own scripts.

**A screenshot that looked broken.** The welcome window appeared clipped and offset in a screenshot. Measuring inside the page gave `innerWidth` 1152 and window bounds of one third of a 3456-pixel display: a tiling window manager had resized the window. The page itself was correct.

### 10.6 The package

`make desktop` builds `slop` for arm64 and x86_64 (cgo; clang with `-arch x86_64` for the second) and one package per architecture. The arm64 package is a 340 MB app bundle, a 144 MB disk image and a 140 MB zip, with `slop` at `Contents/Resources/bin/slop`. The smoke test was run against the package with `SLOP_BINARY=/nonexistent`, so that the development fallback could not hide a wrong resource path, and the eval step confirmed that the server can re-execute the bundled binary. The package is unsigned: signing and notarization need a Developer ID, and on macOS automatic updates install only into signed apps. The x86_64 package, Windows (where Node cannot deliver a catchable SIGTERM to a Go process) and Linux packaging remain open.

### 10.7 What it looks like

The figures below are the real application (the development build of Slop Desktop and the real `slop` binary) in a throwaway profile. The data is staged: an owner named "Sam Example", three stores, a backup. Each figure is a window's own page rendered by Chromium at twice the resolution, through the DevTools protocol with an emulated viewport. That makes the size exact whatever a window manager does to the window, and needs no screen-recording permission. It also means native parts (title bars, the tray icon and its menu) are not in the pictures. The script that stages and captures them is in the SLOP-015 ticket (`scripts/01-report-screenshots.mjs`, framed by `02-frame-screenshots.py`).

The first run asks for three things (a name, an email and a model backend) and offers the port and data folder as advanced settings. Nothing is sent anywhere; the email is only an identity inside slop.

![The first-run form of Slop Desktop](_assets/slop-desktop-welcome.png)

After the first save, the same window becomes the settings window, with the server's state and its controls at the top. The run that produced this figure caught a bug. The form had been filled once, before the first save picked the port, so it showed the default 18300 under a status line saying 18470, and pressing Save would have moved the server back. The form now refills when the first run completes, and the smoke test asserts the field shows the chosen port.

![The settings window with the server running](_assets/slop-desktop-settings.png)

The Slop window opens signed in as the owner, an admin, on the back office. Its Stores tab shows a store mounted at `apps.localhost:18470/desktop/notes` by Slop Desktop itself (SLOP-015), with commits made both through the CLI login and through that store's own delegate.

![The back office's Stores tab, signed in as the owner](_assets/slop-desktop-backoffice-stores.png)

Backups, the `slop` command and the folders sit below the settings form. A backup stops the server, copies the data folder and starts it again; the five newest are kept, and updates make one first.

![Backups, the command line and the folders](_assets/slop-desktop-backups.png)

## 11. What generalizes

Several rules from this work apply to any server that routes by host name and is packaged for local use.

- **Measure name resolution per client, not per operating system.** "`*.localhost` resolves to loopback" is true for Chromium and curl on macOS and false for WebKit, Go, Node and Python on the same machine. A design that depends on a name must list the clients that need it and test each one.
- **Rewrite the dial address, not the Host header.** When a client cannot resolve a reserved loopback name, mapping the dial to `127.0.0.1` while keeping `Host` intact fixes the client without touching the server's routing.
- **Treat every component of an origin as persistent state.** Scheme, host name and port all partition browser storage. A launcher that chooses ports dynamically silently deletes its pages' data on every launch.
- **Keep one issuer of sessions.** A desktop shell that needs a password-less sign-in should exchange a launch secret for a one-time code that the server redeems, rather than minting cookies itself.
- **Put the rollback point inside the update flow.** When a server's migrations are forward-only, an auto-updater that does not back up first removes the only documented way back.
- **Make the fallback fail when testing a package.** A development build that falls back to a local binary will pass even when the package's own copy is missing. Pointing the fallback at a nonexistent path proves which binary the package runs.
- **Clear secrets from the environment of a process that spawns children.** A secret handed to a server in an environment variable reaches every process the server starts unless the server removes it after reading.
- **Probe before choosing a toolkit.** The decision between Electron and a system web view looked like a size-versus-convenience trade-off until a forty-line probe showed that one option cannot render the application at all.

## Related

- Design guide: `ttmp/2026/12/10/SLOP-014--slop-desktop-a-self-contained-app-to-start-and-manage-a-local-slop-server/design-doc/01-slop-desktop-analysis-design-and-implementation-guide.md` in the slop-computer repo (also on the reMarkable under `/ai/2026/12/10/SLOP-014/`).
- Diary with the exact probe commands and failures: `reference/01-diary.md` in the same ticket.
- Probes: `scripts/01-electron-localhost-probe.js`, `scripts/02-wkwebview-localhost-probe.swift`.
- The implementation: `desktop/` (developer notes in `desktop/README.md`), `pkg/client/dial.go`, `pkg/doors/auth/desktop.go`, `cmd/slop/cmds/auth_desktop.go`; for users, `slop help desktop-app`.
- Earlier slop reports: [[PROJECT REPORT - slop v3 - Ten Agents Design the Same Feature - Design Policies, Blind Judges and Over-Engineering - A Technical Deep Dive]], [[PROJECT REPORT - slop v3 - Four Agents Build Three Apps From the Docs - Hidden Tests, Self-Diagnosis and Transcript Friction - A Technical Deep Dive]].
