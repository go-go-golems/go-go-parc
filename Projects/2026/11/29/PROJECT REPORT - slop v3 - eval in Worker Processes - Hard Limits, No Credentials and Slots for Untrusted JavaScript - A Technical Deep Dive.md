---
title: "PROJECT REPORT - slop v3 - eval in Worker Processes - Hard Limits, No Credentials and Slots for Untrusted JavaScript - A Technical Deep Dive"
aliases:
  - slop eval workers
  - SLOP3-029 P1w
  - slop eval-worker
status: active
type: article
created: 2026-11-29
repo: /home/manuel/code/wesen/slop-computer
branch: task/slop3-029-eval-workers
pr: https://github.com/go-go-golems/slop-computer/pull/61
ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/29/SLOP3-029--eval-in-worker-processes-memory-and-cpu-limits-no-secrets-slots-p1w
tags:
  - article
  - project-report
  - slop
  - go
  - sandboxing
  - linux
  - javascript
---

# slop v3: eval in Worker Processes

slop has a verb called `eval`. It takes a JavaScript program from any signed-in caller, runs it on the server, and lets the program call every other slop verb as that caller. Agents use it to do twenty operations in one request. Until this change the program ran inside the server process, in the same Go heap as every request and every store, with nothing to bound how much memory it used. One line of JavaScript could make the kernel kill the server.

This report describes P1w, the change that moves each program into a separate `slop eval-worker` process with hard resource limits and no credentials, while every permission check stays in the server. Chapters 1 to 3 explain how `eval` worked and measure why a timeout inside the process was not enough. Chapters 4 to 8 describe the worker, the protocol, the server's loop, the pool and the slots. Chapters 9 and 10 cover how the result was verified and what the implementation found that the design had not predicted.

> [!summary]
> - goja, the JavaScript interpreter slop embeds, has no memory limit, and its interrupt is checked only between JavaScript instructions. Measured: a backtracking regular expression ignored a 200 ms interrupt for 21.6 s; one `'x'.repeat(2**28)` allocated 256 MiB before the interrupt took effect.
> - Each program now runs in a worker process that limits itself with `RLIMIT_DATA`, a per-job `RLIMIT_CPU`, `RLIMIT_NOFILE`, `RLIMIT_FSIZE` and `RLIMIT_CORE`, sets `oom_score_adj` to 1000, and runs a heap watchdog. It starts with an explicit minimal environment, an empty working directory and only stdin, stdout and stderr.
> - Verb calls cross a bounded NDJSON pipe and are checked in the server as the caller. The server treats every byte from the worker as untrusted and kills the worker on a timeout, a cancel or a protocol violation.
> - A fixed `RLIMIT_DATA` killed the worker at start, because slop links SQLite through cgo and every Go runtime thread then has an 8 MiB pthread stack that the limit counts. The limit is now the idle footprint plus the program's allowance.

---

## 1. What eval is

slop's operations are **verbs**, entries in one Go table (`verbs.Table`). Every door into slop (the HTTP API, MCP for agents, the CLI over HTTP) ends in the same call, `Table.Call(ctx, principal, name, args)`. The **principal** is the value that says who is acting; since the One Principal refactor (SLOP3-028) it is opaque and only two packages can create one.

`eval` is a verb whose argument is a program. Inside the program every other verb is a synchronous function:

```js
slop.store.new({ id: 'inbox' });
slop.files.put({ store: 'inbox', path: 'books.csv', text: args.csv });
const rows = slop.files.cat({ store: 'inbox', path: 'books.csv', as: 'csv' });
slop.docs.set({ store: 'library', batch: rows.map(r => ({ path: 'books/' + r.isbn, data: r })) });
return { books: rows.length };
```

Each call is a separate verb call, checked as the caller. The program never sees the principal: the functions close over it.

```go
// pkg/commands/eval.go before P1w (shape)
vm := goja.New()
inner := p.Through("eval")                  // the caller, plus a step for the log
fn := func(call goja.FunctionCall) goja.Value {
	args := call.Argument(0) as a map
	if readOnly && v.Effect != access.EffectRead { throw permission_denied }
	res, err := e.Verbs.Call(ctx, inner, v.Name, args)   // the normal check
	return toJS(vm, res)                                 // through JSON
}
timer := time.AfterFunc(60*time.Second, func() { vm.Interrupt("eval timed out") })
val, err := vm.RunScript("eval.js", "(function(){"+source+"\n})()")
```

Two properties of this code made the move to another process tractable. The principal stays in Go, so only verb names and arguments need to cross a boundary. And values already cross the JavaScript/Go boundary as JSON (`toJS` and `exportJSON` marshal through it), so the boundary is a serialization boundary in all but name.

`eval` declares the effect `program`, meaning each step is checked as it runs, so even a read-only delegate may start one. A server setting, `eval.access: admins`, restricts it; it was added earlier as the stopgap for the problem this report fixes, and its default stayed `everyone`.

## 2. Why the timeout was not enough

goja allocates JavaScript values on the Go heap, and Go has no per-goroutine memory accounting. A program like `const a = []; for (;;) a.push(new Array(1e6))` grows the server's heap until the kernel's out-of-memory killer kills the server. Memory grows faster than a timeout can matter.

The CPU side is less obvious. `vm.Interrupt` sets a flag that goja's virtual machine checks between JavaScript instructions. A builtin implemented in Go executes no JavaScript instructions until it returns. A small experiment (`scripts/01-goja-interrupt` in the ticket) ran four programs with an interrupt after 200 ms:

| Program | Returned after | Heap growth |
| --- | ---: | ---: |
| `for(;;){}` | 200 ms | 0 MiB |
| a loop pushing 2×10⁷ numbers | 201 ms | 23 MiB |
| `'x'.repeat(2**28)` | 701 ms | 256 MiB |
| `/(a+)+$/.test('a'.repeat(27)+'b')` | 21.583 s | 0 MiB |

JavaScript loops stop on time. A single builtin can allocate a quarter of a gigabyte before the flag is seen, and the regular expression, which backtracks exponentially inside the `dlclark/regexp2` engine goja uses, ignored the interrupt for 108 times its delay. Three more `a`s turn seconds into minutes. Nothing inside the server process can bound such a program. Only killing the process it runs in can, which requires a process of its own.

## 3. What had to stay true

Moving the program must not change what `eval` means. Six properties were fixed before the design started, and existing tests (`TestEvalProgram`, `TestEvalReadOnlyRefusesAppVerb`, `TestEvalAccessAdmins`) enforce most of them:

1. Every verb call is checked as the caller, with the door's principal narrowed by `Through("eval")`; the store log records `via: eval:<delegate>`.
2. `readOnly` is checked per call by effect.
3. `eval.access: admins` still works.
4. Verb errors keep their codes; a timeout answers `unavailable`.
5. Error line numbers match the source.
6. The answer is `{result, logs}`.

## 4. Architecture

```mermaid
flowchart LR
  subgraph server["slop serve"]
    door["/api/v1, /mcp, CLI"] --> ev["eval: slots, Pool.Run"]
    ev <-->|"ServerCall(verb, args)"| tbl["verbs.Table.Call(p.Through('eval'), …)"]
    tbl --> st[("stores")]
  end
  subgraph w["slop eval-worker (child)"]
    vm["goja: the program"]
  end
  ev <-->|"stdin / stdout, NDJSON, bounded"| vm
  style w fill:#fbeae8,stroke:#b42318
```

The worker runs JavaScript. For each `slop.x.y(args)` it writes a `call` message and blocks until the server answers. The server checks the call as the principal it already holds and writes back the result or the error. No message has a field for a principal, so even a worker completely controlled by its program can only ask for verb calls that the server checks as the caller anyway.

The code is a new package, `pkg/jseval` (about 2,400 lines with tests), plus a hidden command, `slop eval-worker`. The scope-building code (the `slop` object, `console`, the wrapper, JSON conversion, error mapping) moved there from `pkg/commands/eval.go` and now calls a `Caller` function instead of the verb table, so the in-process code and the worker share one implementation. An architecture-test rule keeps `pkg/jseval` from importing `access`, the doors, the host or any domain package: it cannot touch a principal even by accident.

## 5. The worker process

### 5.1 How it starts

The worker is the slop binary itself, so it always has the same goja, the same TypeScript compiler and the same `jsrt.ForAppCode` setup (which stops source maps from opening files). The pool starts it with an explicit environment and nothing inherited:

```go
// pkg/jseval/pool.go
func (p *Pool) WorkerEnv() []string {
	return []string{"GOMAXPROCS=2", fmt.Sprintf("GOMEMLIMIT=%dMiB", p.cfg.MemoryMB*9/10), "TZ=UTC"}
}
// start(): cmd.Env = p.WorkerEnv(); cmd.Dir = a fresh empty temp directory;
//          stdin, stdout, stderr only;
//          SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL} on Linux
```

slop's secrets are files named in `slop.yaml` (the OIDC client secret, the Stripe keys, the HMAC key) and the model provider's credentials in Pi's agent directory. The worker receives none of these paths, no `--data`, no `--config`, no `HOME`. Go's `os/exec` opens everything else with close-on-exec, so the server's SQLite files and sockets are not inherited. `Setpgid` lets the server kill the worker and anything it started with one signal; `Pdeathsig` kills the worker if the server dies.

### 5.2 The limits it sets on itself

Before reading any job, the worker calls `setrlimit` on its own process. JavaScript cannot undo the limits, because goja has no way to make system calls and no JavaScript has run yet.

| Limit | Value | Purpose |
| --- | --- | --- |
| `RLIMIT_DATA` | idle data size + `memory_mb` (512 MiB default) | the kernel refuses heap growth past it |
| `RLIMIT_CPU` | soft: per job (timeout + margin); hard: the worker's lifetime | a backstop if the server's kill fails |
| `RLIMIT_NOFILE` | 16 | no room to open files |
| `RLIMIT_FSIZE` | 0 | no file can be written |
| `RLIMIT_CORE` | 0 | no core dump containing the program's data |
| `oom_score_adj` | 1000 | the kernel's OOM killer picks a worker before the server |

`RLIMIT_DATA` rather than `RLIMIT_AS` is a deliberate choice. Since Linux 4.7, `RLIMIT_DATA` counts private, writable anonymous mappings, which is what the Go heap is. `RLIMIT_AS` counts all address space, including reservations the Go runtime makes and never touches. A second experiment (`scripts/02-rlimit-child`) confirmed the mechanism: a Go child that set `RLIMIT_DATA` to 256 MiB and allocated without bound died with `fatal error: runtime: out of memory` and exit status 2, and its parent kept running.

Why the limit is "idle size plus allowance" rather than a fixed number is the most instructive part of the implementation, and Chapter 10 explains it.

Two softer controls sit inside the hard limit. `GOMEMLIMIT` at 90% of the allowance makes the garbage collector work harder as the heap grows, so programs that allocate and free do not die needlessly. A watchdog goroutine samples the live heap through `runtime/metrics` and exits with a dedicated status when it passes 90%:

```go
// pkg/jseval/watchdog.go (shape)
max := limit / 10 * 9
for range time.Tick(WatchInterval) {
	if heap := read(); heap > max {
		os.Exit(ExitMemory)      // 3: the server answers resource_exhausted
	}
}
```

The watchdog gives a clean error in the common case. `RLIMIT_DATA` catches the case where one builtin allocates faster than the watchdog samples.

`RLIMIT_CPU` is per job because workers are reused. Before each job the worker sets the soft limit to its CPU time so far plus the job's allowance, under a hard limit for its lifetime. Go ignores `SIGXCPU` by default, so the worker handles it and exits with its own status.

### 5.3 One job

Per job the worker creates a fresh goja runtime, so nothing one program defines is visible to the next. TypeScript is compiled in the worker, not in the server, so esbuild never sees untrusted source in the server's heap. The worker also keeps its own interrupt timer, so an ordinary JavaScript loop ends with a clean "eval timed out"; the server's kill is for the cases Chapter 2 showed.

The worker exits with a status that says why: 0 when its stdin closes, 2 for Go's own out-of-memory exit, 3 for the watchdog, 4 for `SIGXCPU`, 5 for a protocol error.

## 6. The protocol

Messages are JSON objects, one per line, in both directions:

```text
server → worker  {"t":"job","job":7,"source":"…","args":{…},"ts":false,
                  "verbs":[{"name":"store.ls","group":"store","short":"ls"},…],
                  "limits":{"timeoutMs":60000,"calls":1000,"logs":1000,…}}
worker → server  {"t":"call","job":7,"n":1,"verb":"store.ls","args":{}}
server → worker  {"t":"ret","job":7,"n":1,"value":[…]}
                 {"t":"err","job":7,"n":1,"error":{"code":"permission_denied","message":"…"}}
worker → server  {"t":"log","job":7,"line":"imported 3"}
worker → server  {"t":"done","job":7,"value":…,"heap":…}
```

The protocol's real job is to keep the server from becoming the new target. If the worker could send an unbounded line, a program could return a 2 GiB string and make the server allocate it, and the memory problem would come back through the pipe. So the reader refuses a line longer than 16 MiB before holding it, logs are capped at 1000 lines and 1 MiB in total, and the server also caps the verb answers it sends to the worker. Every message must carry the current job's id and the next call number, and name a verb the program was given; anything else is a protocol violation.

## 7. The server's loop

`Pool.Run` replaces the in-process runtime. Its core is a loop over the worker's messages:

```go
// pkg/jseval/pool.go, Pool.Run (abridged)
release, serr := p.slots.Acquire(job.Who)          // Chapter 8
defer release()
w, err := p.get(ctx)                               // a warm worker or a new one
jctx, cancel := context.WithTimeout(ctx, p.cfg.Timeout+killGrace)
defer cancel()
stop := context.AfterFunc(jctx, w.kill)            // timeout or caller gone: SIGKILL the group
defer stop()
w.w.Send(&Msg{T: MsgJob, Job: id, Source: job.Source, Args: args, Verbs: job.Verbs, Limits: lim})
for {
	select {
	case <-jctx.Done():
		w.kill(); return fail(p.ended(ctx, jctx, w, nil))
	case m, ok = <-w.msgs:
	}
	if !ok { return fail(p.ended(ctx, jctx, w, w.readErr)) }   // the worker exited
	if m.Job != id { return fail(p.violation(w, "a message for job %d during job %d", m.Job, id)) }
	switch m.T {
	case MsgCall:
		calls++
		if m.N != calls      { return fail(p.violation(w, "call %d after %d", m.N, calls-1)) }
		if !known[m.Verb]    { return fail(p.violation(w, "a call of %q, which the program was not given", m.Verb)) }
		if calls > MaxCalls  { reply quota_exceeded; continue }
		reply = call(jctx, m.Verb, m.Args)   // eval's ServerCall: readOnly by effect, then Table.Call as the caller
	case MsgLog:  logs.Add(m.Line)
	case MsgDone: p.put(w); return result or error
	}
}
```

The `ServerCall` that `eval` supplies is the old closure: it checks `readOnly` by effect and calls `Table.Call(ctx, p.Through("eval"), verb, args)`. That is how properties 1 and 2 of Chapter 3 survive unchanged.

Telling why a worker ended is a small function with a careful order (`exitError`): killed by the server, exit 3, exit 4 or `SIGXCPU`, an out-of-memory text in the worker's stderr, a `SIGKILL` the server did not send (CPU time at the limit means a timeout; otherwise the kernel's OOM killer), and only then `internal`. The worker's stderr is kept as its first 8 KiB, because Go writes `fatal error: runtime: out of memory` as the first line, before a long goroutine dump.

The errors a caller can see:

| Situation | Code |
| --- | --- |
| a verb error, uncaught | the verb's code (unchanged) |
| a JavaScript error | `eval_error` (unchanged) |
| timeout, or CPU limit | `unavailable: eval timed out` (unchanged message) |
| memory limit | `resource_exhausted: eval exceeded its memory limit (512 MiB)` (HTTP 429) |
| more than 1000 verb calls | `quota_exceeded`, thrown inside the program |
| result over 16 MiB | `invalid_argument` |
| no slot, or no worker within 2 s | `rate_limited` with `Retry-After` |

A timeout or a dead worker does not roll anything back. Verbs that already ran have committed, as they did before when a program threw halfway.

## 8. The pool and the slots

Starting a process costs time, so the pool keeps workers started. At most `eval.workers` (default 4) exist at once, counting ones being started, so two concurrent requests cannot both start the last allowed worker. `eval.idle` (default 1) are kept warm; the server warms the pool when it starts listening. A worker is reused after a normal job and retired after 100 jobs, after any timeout or protocol violation, or after a job whose heap passed half its limit, which bounds anything a leak in the worker's own Go code could accumulate.

The pool bounds the server's total; **slots** bound one caller's share. The keys come from the principal's accessors:

```go
// pkg/commands/eval.go
func evalWho(p access.Principal) jseval.Who {
	cred := "sub:" + p.ID()
	if id, _ := p.Token(); id != "" {
		cred = "dlg:" + id                  // a delegate: an agent, the CLI's login
	} else if c := p.Cred(); c.SessionID != "" {
		cred = "ses:" + c.SessionID         // a browser session
	}
	return jseval.Who{Credential: cred, Person: p.ID(), Admin: p.IsAdmin()}
}
```

| Limit | Default |
| --- | --- |
| concurrent programs per credential | 2 |
| concurrent programs per person (all their delegates) | 6 |
| programs per credential per minute | 120 |
| workers per server | 4 |

A refusal is `rate_limited` with `extra.retry_after`, which the HTTP door turns into a `Retry-After` header. A platform administrator's per-person limit is the pool size, so an administrator can still run a program when members hold their slots.

The configuration, all optional, with these defaults:

```yaml
eval:
  access: everyone      # or admins
  workers: 4
  idle: 1
  memory_mb: 512
  timeout_s: 60
  max_calls: 1000
  slots: { per_credential: 2, per_person: 6, per_minute: 120 }
```

At start the server reads its own cgroup v2 `memory.max` when it can and warns if `workers × (memory_mb + 64 MiB)` exceeds three quarters of it, because workers share the container's memory with the server. On macOS, where neither `RLIMIT_DATA` nor `RLIMIT_AS` works for this purpose, it warns that only the watchdog and the timeout apply.

## 9. Verification

**Tests.** Every behaviour in Chapter 7 has a test: the memory bomb, the regexp, an infinite loop, an oversized result, the call cap, the source cap, the slots, the worker's environment and limits, seven fake workers that each break the protocol a different way, and a fresh runtime per job. Tests start workers by re-executing the test binary: `TestMain` checks an environment variable and, if set, becomes a worker. The full suite passes, and `-race` finds nothing in the new code.

**Each safety test fails without its mechanism.** A script (`scripts/05-without-mechanism/run.py`) patches one mechanism out at a time, runs the matching test and restores the file. The memory case is the instructive one. A bounded bomb of 40 strings of 16 MiB (640 MiB) was refused with `RLIMIT_DATA` alone and with the watchdog alone, and completed only with both removed:

```text
## memory: no RLIMIT_DATA (watchdog only): PASS
## memory: no watchdog (RLIMIT_DATA only): PASS
## memory: neither: FAIL  want resource_exhausted, got 200 {result: 40}
## regexp: no kill by the server: FAIL  after 11.968s: eval timed out   (the worker's own CPU limit ended it)
## environment: inherited: FAIL  env = [the test process's whole environment]
## limits: not set: FAIL  RLIMIT_DATA = [18446744073709551615 …]
```

The regexp row shows defence in depth working: with the server's kill removed, the worker's `RLIMIT_CPU` still ended the program, at 12 s instead of 1.25 s.

**Measurements** on a linux/amd64 machine with 8 CPUs (`scripts/03-measure/out.txt`):

| What | Median |
| --- | ---: |
| a trivial program on a warm worker | 0.14 ms |
| a cold start (start a worker, then the job) | 137 ms |
| one verb call's round trip | 50 µs |
| the next job right after a kill (reap, start, job) | 123 ms |
| an idle worker | 59 MiB resident, 143 MiB data, 7 threads |

The cold start is almost entirely process start; `slop --version` takes as long. One warm worker is therefore enough for interactive use, and the default stayed at 1.

**Live.** A built `slop serve --local` with a five-second timeout, and a CLI logged in as an ordinary member:

```text
$ slop eval -e "console.log('start'); const a = []; for (;;) a.push(new Array(1e6));"
  start
  error: resource_exhausted: eval exceeded its memory limit (512 MiB)
  healthz: 200  server RSS: 70056 kB
$ slop eval -e "return /(a+)+$/.test('a'.repeat(32) + 'b')"
  error: unavailable: eval timed out          (5.348 s)
  healthz: 200  server RSS: 70144 kB
$ slop eval -e "for (;;) {}"
  error: unavailable: eval timed out          (5.112 s)
  healthz: 200  server RSS: 70168 kB
$ slop eval -e "return slop.docs.get({store: 'live', path: 'notes/a'}).body.n + 1"
  2
```

The server's memory stayed at about 70 MB throughout, and a later program read what an earlier one wrote.

## 10. What the implementation found

**A fixed `RLIMIT_DATA` killed the worker before it ran anything.** The design set the limit to 512 MiB, and tests used 128 MiB. The first worker died at start:

```text
runtime/cgo: pthread_create failed: Resource temporarily unavailable
SIGABRT: abort
```

slop links SQLite through cgo. In a cgo binary the Go runtime creates its threads with `pthread_create`, and each thread gets an 8 MiB stack mapped with `MAP_STACK`. Linux counts such a mapping as a data mapping (`MAP_STACK` does not set `VM_GROWSDOWN`, so `is_data_mapping` is true), so `RLIMIT_DATA` counts every thread's stack. An idle worker has 7 threads and 143 MiB of data before any program runs. The design had worried that thread stacks might escape `RLIMIT_DATA`; the opposite was true. The fix reads `VmData` from `/proc/self/status` immediately before setting the limit and adds `memory_mb` to it:

```go
base, _ := vmData()                              // VmData from /proc/self/status
mem := base + uint64(c.MemoryMB)<<20
syscall.Setrlimit(syscall.RLIMIT_DATA, &syscall.Rlimit{Cur: mem, Max: mem})
```

`memory_mb` now means "what a program may add to an idle worker", which is also the number the container check needs.

**The worker has three file descriptors it was not given.** The environment test asserted that only 0, 1 and 2 are open. A worker actually holds three more, all opened by the Go 1.26 runtime itself: its cgroup's `cpu.max` (read to set `GOMAXPROCS`) and the network poller's `eventpoll` and `eventfd`. They are not inherited, so the test now allows exactly these.

**A dying worker writes the useful line first.** The server first kept the last 8 KiB of the worker's stderr, but Go's `fatal error: runtime: out of memory` comes before the goroutine dump, so the memory case was reported as `internal`. Keeping the first 8 KiB fixed it. Under `-race` the out-of-memory message comes from ThreadSanitizer instead (`failed to allocate`), and the mapping matches that too.

**`Pdeathsig` is per thread.** Linux sends the signal when the thread that forked the child exits, not the process. Go threads exit only when a goroutine that called `LockOSThread` ends without unlocking. slop has none today; a future one could kill workers spuriously. The failure would be a failed job, not a security problem, and it is recorded in the code.

**`resource_exhausted` already existed.** The page runtime and `app.verb` used it, as HTTP 500. It is now 429 for all of them.

## 11. What remains

- **The residual risk is a goja escape.** If a bug let JavaScript run arbitrary Go code in the worker, that process would run as the same OS user as the server, with an empty environment and working directory and no inherited files, but able to guess default paths such as `/var/lib/slop`. Landlock (an unprivileged filesystem restriction, Linux 5.13+), seccomp, or a separate OS user would close it; each is a follow-up, not part of this change.
- **Production sizing.** The pod's memory limit must hold four workers at 576 MiB within three quarters of it, or `eval.workers` and `memory_mb` must be lowered. The cold start should be measured in the container on staging.
- **Other in-process JavaScript.** Actors and app verbs still run in the server, because only platform administrators can install that code. If that changes, the same pool and protocol can carry them.
- **Accounting.** The pool already counts started, retired and killed workers; a per-person usage verb was deferred.

## Where things are

- Repository: /home/manuel/code/wesen/slop-computer, branch `task/slop3-029-eval-workers`, PR #61, stacked on #60 (SLOP3-028).
- Ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/29/SLOP3-029--eval-in-worker-processes-memory-and-cpu-limits-no-secrets-slots-p1w
  - `design-doc/01-…`: the intern guide, with implementation notes where the code differs.
  - `reference/01-diary.md` (coordination) and `reference/02-diary-implementing-the-eval-workers.md` (nine implementation steps).
  - `scripts/01-goja-interrupt`, `scripts/02-rlimit-child`: the two experiments; `scripts/03-measure`, `scripts/04-live`, `scripts/05-without-mechanism`: measurements, the live trace and the mechanism checks.
- Code: `pkg/jseval/{scope,protocol,serve,worker,pool,slots,limits_linux,watchdog,warnings}.go`, `cmd/slop/cmds/evalworker.go`, `pkg/commands/eval.go`, `pkg/host/eval_workers_test.go`. The branch changed 37 files, adding 2,878 lines and removing 225.

## Related notes

- [[PROJECT REPORT - slop v3 - One Principal - Grants, Delegates and an API Where Widening Cannot Be Written - A Technical Deep Dive]]
- [[PROJECT REPORT - slop v3 - Persona Testing of the JavaScript APIs - Browsers, New Personas and the Fixes They Found - A Technical Deep Dive]]

## Report log

- 2026-11-29: written after PR #61.
