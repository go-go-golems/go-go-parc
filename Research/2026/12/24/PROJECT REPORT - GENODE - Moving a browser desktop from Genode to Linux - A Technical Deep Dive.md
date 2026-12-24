---
title: "Moving a browser desktop from Genode to Linux"
aliases: ["The Linux port of Fleet, Atlas and Tiles", "Fleet on Linux, complete report"]
tags: [article, project, linux, genode, blink, v8, sandbox, window-manager, x11]
type: article
status: active
created: 2026-12-24
repo: /home/manuel/code/others/sculpt-lab/g66
tickets: [GENODE-065, GENODE-066, GENODE-067, GENODE-068]
---

# Moving a browser desktop from Genode to Linux

Fleet is a set of small JavaScript applications for the Genode operating system. Each one stores its data through a worker that runs in V8 and draws its interface with React in Blink. Two programs named Atlas and Tiles arrange the windows, and they are React programs as well. All of this now runs on Linux too, without Genode, with our own build of Chromium's engine and with one Linux process for each part.

The applications did not have to change for this. The work was in what surrounds them. On Genode, a program can do nothing except call the services it was given. On Linux, a process begins with all rights of its user, and every restriction has to be added. This report explains the complete system: which processes exist, what each may do, how they exchange requests and pictures, how several pictures become one desktop, and which faults the tests found.

It covers four pieces of work that were done one after the other. Three of them have reports or guides of their own, which are linked at the end. No knowledge of them is required here.

> [!summary]
> - **It works.** `node native.mjs --desktop` opens Atlas or Tiles in one Linux window with the applications inside. Without `--desktop`, each application is a separate window.
> - **Every application consists of two sandboxed processes**, one for its worker and one for its window. Both have a limit for memory and a filter for system calls. No code of an application runs in a trusted process.
> - **Six applications, five of them with windows, use about 170 MiB** in 44 processes, and 28 of those processes only maintain the sandboxes.
> - **A key press changes the screen after 5 to 9 ms**, and a window in Atlas follows the pointer after 9 ms. Everything is drawn by the processor.
> - **The tests found faults that ordinary use had not shown.** Two of them let one application act on the data or requests of another. A third made `5.5 % 2` return `NaN` after text had been drawn.
> - **Nobody has used it on a real display yet**, and its engine receives no security updates.

![Tiles on Linux with five applications.](_assets/linux-port-01-tiles.png)

*Tiles on Linux. Tasks has the focus, and "Buy stamps" was typed during the test. The memory figures in Monitor are measured by the Linux kernel.*

## 1. One application and its two halves

Tasks is a list of things to do. Its two halves are two JavaScript programs that never share a variable.

- The **window** is the React program. It draws the list and reacts to the mouse and the keyboard. It needs an engine with HTML, CSS and fonts, which is Blink.
- The **worker** decides what a task is and stores it. It needs only JavaScript and a database.

When a person adds a task, the window sends a request with the name of the operation and the text of the task. The worker checks it, stores it and publishes a new state. The window receives this state and draws it.

A third program, the **manager**, knows all installed applications and which of them should run. It is itself a worker with additional rights. When Tasks is started, the manager writes a new list of programs. The surrounding system reads the list and starts or ends programs until reality agrees with it.

These JavaScript programs are the same files on Genode and on Linux. The question for the port was therefore what has to exist around them.

| The application needs | On Genode | On Linux |
|---|---|---|
| A program that runs a worker | component `js_service` | process `fleet_worker` |
| A program that draws a window | component `blink_window` | process `blink_app` |
| A database | component `records` | process `fleet_records` |
| Something that starts and connects programs | `init` with a configuration | `native.mjs` |
| Something that owns the screen | `nitpicker` and `wm` | process `display` |

## 2. Two ways to Linux

There were two possible routes, and both were taken.

Genode can use Linux as its kernel. Each component then becomes a Linux process, and the calls between components travel over Unix sockets. **GENODE-065** started the desktop in this way, with the unchanged program files from the disk image of the guest. This is the right tool for finding a fault in the guest, because the programs under test are the ones that run there. It was less suitable for daily use. Genode's core process needs three file descriptors for each piece of memory, and the limit of 8,192 was exceeded when the sixth application started.

The second route leaves Genode out. Blink and V8 are compiled for Linux, and small new programs supply what Genode supplied before. **GENODE-066**, **067** and **068** did this in three steps:

1. Every application gets a native window, drawn by our own Blink in a sandbox. The workers still run inside of Node.
2. The workers, the manager and the database leave Node and become sandboxed processes too.
3. Atlas and Tiles run as a program in the same kind of sandbox, and all pictures are combined in one window.

The rest of this report describes the result of the second route.

## 3. The processes

```mermaid
flowchart TB
  subgraph trusted["Trusted: runs with the rights of the user"]
    N["native.mjs (Node)<br/>starts programs, passes requests on"]
    D["display (C++)<br/>window, input, pictures, clipboard"]
  end
  subgraph core["Sandboxed, one for the whole system"]
    M["fleet_worker<br/>manager"]
    R["fleet_records<br/>SQLite"]
    S["blink_app --shell<br/>Atlas or Tiles"]
  end
  subgraph app["Sandboxed, two for each application"]
    W["fleet_worker<br/>worker of Tasks"]
    B["blink_app<br/>window of Tasks"]
  end
  X["X server"]
  N <--> M
  N <--> R
  N <--> W
  N <--> B
  N <--> S
  N <--> D
  D <--> B
  D <--> S
  D <--> X
  style trusted fill:#eef6f0,stroke:#4a8f63
  style core fill:#eef1f7,stroke:#5070a0
  style app fill:#f7eef6,stroke:#a0508f
```

Two properties of this picture are deliberate.

**No sandboxed program has a connection to another one.** A window that wants something from its worker sends the request to `native.mjs`, which passes it on. This costs time, and section 9 states how much. In return there is one place where every request can be checked, and a program that has been taken over by hostile code can reach only that place.

**The trusted programs contain no code of an application.** `native.mjs` never evaluates JavaScript from a package. It hands the text to a `fleet_worker`. The source text of all trusted parts is short: about 700 lines of JavaScript for the launcher and about 1,100 lines of C++ for `display`. Blink, V8 and SQLite have millions of lines, and all of them are on the other side.

This second property did not exist in the first step. All workers then ran in Node's `vm` contexts. Node's documentation says that `vm` is not a security mechanism, and a worker that left its context would have had the rights of the user.

## 4. Taking rights away from a process

A Genode component starts with no access to anything. Its parent hands it references to the services it may use, and it cannot name any other service. Linux has the opposite starting point. Four mechanisms of the kernel are combined to approach the first situation.

**Namespaces** decide what a process can name. The tool `bwrap` starts a program with a file system of its own that contains only the listed files. The process sees no other processes, no network and no home directory. A worker sees its own program, three library files, the data file for Unicode and one JavaScript file, which belongs to Fleet. The code of the application arrives as a message.

**Control groups** decide how much a process can use. The kernel adds up the memory of all processes in a group and ends the group if it exceeds its limit.

| Program | Memory limit | Used in the test |
|---|---|---|
| Worker | 64 MiB | 2.7 to 3.3 MiB |
| Manager | 128 MiB | 4.7 MiB |
| Database | 96 MiB | 1.3 MiB |
| Window | 704 MiB | 19 to 22 MiB |
| Atlas or Tiles | 704 MiB | 30 to 31 MiB |

Creating such groups normally requires an administrator. The launcher instead asks `systemd` for a part of the tree and receives the right to divide it further.

**A filter for system calls** decides which requests the kernel accepts at all. The worker needs 29 kinds of calls: for memory, time, waiting, and for descriptors that are already open. It cannot open a file, even one that its namespace contains. The filter is installed by the program itself after V8 and Fleet's own JavaScript have started and before the first line of the application runs. From this moment on it cannot be removed.

**A single descriptor** decides whom the process can talk to. Each worker inherits one connected socket under the number 3. `native.mjs` created both ends, so it knows who is speaking by looking at the socket. No message contains a field for its sender that anybody would believe.

```text
start(program):
    ours, theirs = socketpair()
    group = new control group (memory, number of processes, no swap)
    process:
        join group
        bwrap: new namespaces, listed files read-only, no capabilities
            fleet_worker with theirs as descriptor 3
                start V8
                install the filter
                ask for the program of the application and run it
    remember: whatever arrives on ours was sent by this program
```

### Finding out which calls a program needs

A list of system calls is wrong in one of two ways. If it is too long, it allows what nobody needs. If it is too short, the program fails, possibly weeks later and in a place that has no visible connection with the filter.

The first list came from a recording with `strace`. It was too short. V8 calls `pkey_mprotect` when it protects generated code, and the recorded run of Tasks had not contained this call. For this reason there is a strict mode, `FLEET_STRICT=1`. In it, a forbidden call ends the program at once and prints its number. All tests run in this mode. It later found three more calls that only Atlas causes, because Atlas uses a font that no application uses.

## 5. One request and its checks

This is the path of the request for a new task, with everything that is checked on the way.

```mermaid
sequenceDiagram
  participant B as blink_app (Tasks)
  participant N as native.mjs
  participant W as fleet_worker (Tasks)
  participant R as fleet_records
  B->>N: request: add "Buy stamps"
  Note over N: socket belongs to the window of Tasks,<br/>so the target is the worker of Tasks
  N->>W: request 41, from "tasks_ui"
  W->>N: call: SQL statement
  Note over N: socket belongs to Tasks,<br/>so the database file is that of Tasks
  N->>R: owner "tasks", statement
  R->>N: result
  N->>W: response
  W->>N: reply 41
  Note over N: 41 was sent to Tasks,<br/>so Tasks may answer it
  N->>B: answer
  W->>N: changed
  N->>B: new state is available
```

Each message on these sockets is a **frame**: 16 bytes with the size, a number and the name of the operation, followed by at most 64 KiB of text. A larger size, an unknown operation or a second request before the first is answered ends the program that sent it. An honest program never does any of this, so there is no reason to continue.

### Two holes between applications

While planning the separation, I looked for ways in which one application could act on another *without* leaving its context. There were two. For both, a test was written first, and both attacks succeeded.

**Reading a foreign database.** Every application may send SQL to the database service, which opens the file of that application. SQLite has a statement `ATTACH`, which opens another file and makes its tables available. An application could name the file of another one and read it:

```sql
ATTACH '…/notebook/data.sqlite' AS other;
SELECT body FROM other.notes;
```

The Genode version refuses this statement. The development version for Linux had not. A sandbox around the worker does not help here, because the worker does nothing forbidden. It sends text to a service that is allowed to open files. The service has to refuse the statement.

**Answering a foreign request.** Requests carry numbers that start at 1. A worker answers with the number of the request. The launcher accepted an answer from any program, so an application could guess the number of an open request to somebody else and answer it first. In the test, it told the caller that a balance was zero. Now the launcher remembers to whom each request was sent and ignores answers from others.

Both holes have the same cause. A message was judged by what it said and not by where it came from.

## 6. Pictures without access to the screen

A window program normally opens a connection to the X server. On X11, every client can by default read the contents of other windows and observe the keyboard. A sandboxed program must therefore not have such a connection. `blink_app` has none. It draws into memory, and `display` shows the result.

`display` creates the memory for a picture as a file without a name, with `memfd_create`, and sends its descriptor over a socket. Both programs map the same memory. Afterwards the exchange consists of small messages:

| Message | Direction | Content |
|---|---|---|
| `BUFFER` | to Blink | width, height, serial number, and the descriptor |
| `KEY`, `MOTION`, `BUTTON`, `WHEEL` | to Blink | input |
| `DAMAGE` | from Blink | first and last changed row, serial number |
| `COPY`, `PASTE` | from Blink | clipboard, accepted only from the window with the focus |

Three details decide whether this is safe and whether it looks right.

- **The size of the memory is sealed.** If the application could shorten the file, `display` would read beyond its end and be killed by the kernel. The kernel now refuses this change to everybody.
- **Each picture has a serial number.** When a window changes its size, the old picture stays visible until the first complete frame of the new one has arrived. Messages about an older picture are ignored.
- **Each client gets a limited number of turns.** `display` handles at most 16 messages of one application before it looks at the others. The first version read until nothing was left. An application that sent without a pause then blocked the input of all others, and in a test 0 of 10 key presses arrived.

Blink itself moved to Linux with small changes. All of it is used through one C header, and nothing in this header refers to Genode. The build uses Chromium 122.0.6261.171 with V8 12.2.281.28, compiled from source with GCC 13.3. Three patches belong to Linux. Two of them repair files that had been prepared for the C library of Genode, and section 8 is about the third.

## 7. Atlas and Tiles

With separate windows, the window manager of the user arranges the applications. The next step was to use Atlas and Tiles instead. They have to decide where every window is, and they draw title bars, menus and the background around them.

The first question was how much Atlas should be able to see. In many desktops the window manager also combines the pictures, so it has access to all of them. This would give the largest and most complicated React program in the system the content of every window. On Genode it is different: Atlas only says where a window is, and another program combines the pictures. The Linux version keeps this division.

**The shell** is Atlas or Tiles in a `blink_app` of its own. It has one picture, which covers the complete desktop. **`display`** sends it a list of windows with a number, a name and a size for each:

```json
{"serial":7,"windows":[{"id":3,"app":"fleet/tasks","w":798,"h":951},
                       {"id":4,"app":"fleet/files","w":798,"h":475}],"activate":0}
```

The shell answers with a **scene**. This is a list of rectangles, from the one furthest back to the one in front:

```text
scene | serial: 7 | focus: 3
+ layer | id: 3 | x: 1 | y: 48 | w: 798 | h: 951
+ layer | id: 4 | x: 801 | y: 48 | w: 798 | h: 475
+ layer | id: 0 | x: 560 | y: 120 | w: 480 | h: 300
-
```

Layer 0 is the shell itself. The last rectangle in this example shows a part of the shell's own picture *in front of* the windows, and this is how a menu can cover an application.

![A menu of Tiles in front of the windows.](_assets/linux-port-03-palette.png)

*The palette of Tiles. It is part of the shell's picture and is shown in front of Tasks by a layer with the number 0.*

### From a scene to pixels

`display` first determines which part of each rectangle is visible. For every layer it begins with the complete rectangle and removes all later ones from it. Removing one rectangle from another leaves at most four.

```text
visible(layers):
    for each layer i:
        parts = [ layer i, cut to the size of the desktop ]
        for each later layer k:
            parts = for each part: up to four rectangles around layer k
        remember parts for layer i
```

A changed row in one application then needs no new decision about the arrangement. `display` copies this row where it intersects the visible parts and sends only these rectangles to the X server. The function was tested without a screen. A second, simple method painted the numbers of the layers into a small grid from back to front, and both had to agree for thousands of random scenes.

A scene is accepted completely or not at all. The rules are few:

- The serial number must be that of the latest list. A scene that was calculated for an older list is dropped, because the shell will receive the newer list and answer again.
- Every window appears at most once and exactly in the size of its current picture.
- The window with the focus must be part of the scene.
- Every layer must touch the desktop, and there are at most 256 layers.

The pixels of the shell and the new places arrive in one message. If they came separately, the title bar of a moved window would sometimes be one frame ahead of its content.

![Atlas with a window that has been moved and resized.](_assets/linux-port-02-atlas.png)

*Atlas after Tasks has been moved and made smaller. The two windows overlap, and Atlas knows their places but not their contents.*

### Keys

A window manager has to receive some keys before the applications. On Genode, the Super key serves this purpose. On Linux, the window manager of the user often uses it already, so Alt takes its place. `display` translates Alt into Super, and Atlas and Tiles work without a change. Keys with Alt go to the shell, and all others go to the window with the focus.

Atlas opens its menu when Super is pressed alone. `display` knows this only when the key is released without another one in between, and it then sends a message `MENU`.

### When the shell fails

If the shell crashes, `display` keeps showing the last arrangement, and the launcher starts a new shell. The applications are separate processes and continue. The new shell receives the list of windows and arranges them again. The same procedure would allow an update of the shell while applications are open. The change between Atlas and Tiles with Alt+W does not need a new process, since both are pages of the same program.

## 8. A remainder that was not a number

One fault deserves a section, because its cause and its effect were in different programs.

Alt+W sometimes ended the shell with a memory error. The crash was in a function of V8 that writes numbers with letters and digits, as in `Math.random().toString(36)`. React calls this when it starts. The function calculates a remainder, and the remainder was `NaN`. It was then used as an index.

V8 calculates remainders with the instruction `fprem`. This instruction uses the eight registers of the old floating-point unit of the x86 processor. The same registers have a second use under other names: the MMX instructions treat them as registers for small vectors. A program that has used MMX must execute `emms` before it uses the floating-point unit again. Otherwise all eight registers count as occupied. The next number does not fit, and the processor supplies `NaN`.

GCC 13 had used two MMX registers in the function of Skia that draws text, without `emms`. The programmer had not asked for MMX. The compiler had only looked for a place for 64 bits. The chain was this:

```text
Skia draws text      -> all eight registers count as occupied
V8: 5.5 % 2          -> NaN, and two registers are released
V8: 5.5 % 2          -> 1.5
```

Exactly one remainder after each drawing was wrong. This explains why ordinary use had hardly shown it.

It had shown something else, however. Blink calculates the direction of a CSS gradient with a remainder as well, and the wrong value made pink gradients plain cyan. This is visible in the published picture of the first report, where I had taken it for the design.

![Gradients before and after the correction.](_assets/genode-068-gradient-before-after.png)

*The same bar before and after the correction. It is meant to run from pink to cyan.*

The third patch compiles Skia with `-mno-mmx`. A script then examined all 10,962 object files of the engine. The only remaining MMX instructions are in video codecs, which use them on purpose. The Genode build uses GCC 14.2 and does not contain the fault. The article [[PROJECT REPORT - GENODE-068 - Why drawing text made a remainder wrong - A Technical Deep Dive]] has the complete analysis.

## 9. Measurements

All values come from a laptop with an Intel Core i7-1165G7, eight hardware threads and an invisible X server. Other programs kept about seven threads busy at the same time. The times are therefore rather high, and small differences between rows mean nothing.

### From input to pixel

A test program sent one input event and looked at the screen until a pixel changed.

| | Median | 9 of 10 below |
|---|---|---|
| Key in a separate window, 1600 × 1000 | 9.0 ms | 13.0 ms |
| Key in Tiles, one application over the whole desktop | 6.7 ms | 8.0 ms |
| Key in Atlas, application of 800 × 768 | 4.8 ms | 9.1 ms |
| Pointer in Atlas, moving that application | 8.9 ms | 11.8 ms |

At 60 frames per second, one frame lasts 16.7 ms. The rows were measured with different window sizes and at different times. They show that combining the pictures adds no large cost, and not that it makes anything faster.

Moving a window had first taken 47 ms. The shell draws its complete page for every frame, and two soft gradients behind the windows cost ten times as much as everything else on it. They are now drawn once and kept in a canvas element. The first attempt changed nothing, because the page still painted the original gradients under the canvas.

### Requests

| | Workers inside of Node | Workers as processes |
|---|---|---|
| Smallest request | 0.03 to 0.04 ms | 0.10 to 0.12 ms |
| A window reads its state | 0.11 to 0.12 ms | 0.38 to 0.47 ms |
| A task is stored on disk | 6.5 to 6.7 ms | 7.3 to 13.5 ms |

A request now changes between processes several times. The relative cost is high and the absolute cost is low: a third of a millisecond disappears in the time for one frame. Storing depends mostly on the disk.

### Memory

The desktop in this table shows five applications and also runs Indexer, which has no window. The values include memory of the programs and of the kernel for them, and exclude program files, which the kernel keeps once for all processes.

| Part | Memory |
|---|---|
| Five application windows | 101 MiB |
| Tiles | 30 MiB |
| Six workers | 17 MiB |
| Manager and database | 6 MiB |
| Launcher and `display` | 15 to 24 MiB |
| **Together** | **about 170 to 180 MiB** |

The launcher has a range because the kernel charges memory to the group in which it was first used, and Node starts before its group exists. Its private memory alone is 23 MiB, and that of `display` is 1 MiB.

There are 44 processes. Fourteen are sandboxed programs, each with two processes of `bwrap`, and the last two are Node and `display`. Six applications did not exceed any limit of open files, which had been the end of the first route.

The desktop with its shell and five windows was ready after 1.1 to 4.3 seconds, depending on the other load of the machine.

## 10. Attacking it

A sandbox is a claim about programs that do not behave. Three groups of tests replace honest programs with hostile ones. In each, a second and quiet application must continue to work.

| The attacker replaces | What it tries | Result |
|---|---|---|
| A worker (14 tests) | Never return from a loop | The other application still answers, usually within 2 ms |
| | Fill the memory, with objects or with buffers | Only its own group ends |
| | SQL that attaches files, changes limits or runs for a long time | Refused or stopped. If the service is silent for three seconds, it is replaced |
| | Frames that are too large, unknown operations, foreign answers | The program is ended or the answer ignored |
| A window | Shorten the picture, send wrong rows, half a message, or without a pause | 10 of 10 keys reach the quiet window |
| The shell | 24 wrong scenes, 17,406 scenes in five seconds, 3,000 changes of size, never read a message | 10 of 10 keys, and the arrangement stays |
| | Paste without the focus | An empty text |
| An application that acts as a shell | Send scenes and requests to close others | Ignored, because its socket is not that of the shell |

The memory of `display` stayed at or below 9 MiB in all of these runs.

Some of the tests were wrong themselves, and this was as instructive as the faults they found:

- A test of the database used a slow text pattern that SQLite simply gives up on. It would have passed without any protection.
- Five hostile windows shared one invisible screen by mistake, and 0 of 10 keys arrived. The fault was in the script.
- Three hostile shells were weaker than their descriptions. One sent sizes that the parser refused, so it never reached the code it was written for.
- The first search for MMX instructions reported none in 10,962 files. It had skipped all of them. Since then it also examines a file that is known to contain three.

## 11. What the port does not give

- **It has not been used on a real display.** All runs had an invisible screen. Fonts, colours, input methods and the feeling of a moved window need a person.
- **The engine is old.** Chromium 122 lacks all later security corrections. The sandbox reduces what a fault can do, and it is still no reason to open pages from the Internet. No application here has access to the network.
- **Processor time and disk space have no limit.** An application can slow down the others or fill the disk with its database.
- **`display` shows what a window draws at that moment.** A picture can change while it is copied. A torn frame then stays until the next one.
- **The whole page is drawn for each change.** At 3840 × 2160 this took about 19 ms in an earlier measurement of a separate window. A smaller change should cost less, and at present it does not.
- **Two programs are missing.** Web and Sketch are Genode components with their own windows and have no Linux version.
- **It proves little about the guest.** The compiler, the memory allocator and the kernel are different. The gradient fault existed only here, and a fault in the guest might not exist here.

This report also corrects two earlier statements. I had written that Ctrl+Q closes a window. With more than one window open, the manager took this for a crash and started the application again. Closing now works in both modes. The pictures in the report on GENODE-066 show wrong gradients, and its memory figures in Monitor were placeholders, which that report did say.

## 12. Rules worth keeping

**Judge a message by its socket.** Names, numbers and sender fields inside of a message are claims. The launcher created the socket and knows who holds the other end. Both holes between applications were places where a claim had been believed.

**A sandbox does not protect a service from its permitted requests.** `ATTACH` would have worked from the strictest sandbox. Each trusted service needs its own rules, and they should be compared with those of the original system.

**Give each part only the information its decision needs.** Atlas has to know sizes and places. It does not need pixels, and withholding them took no additional work, since the pictures were in other processes from the beginning.

**Let forbidden actions fail loudly in tests.** The strict mode turned missing entries in a filter into a number on the screen. Without it, one of them had appeared as a failed check deep inside of V8.

**Check that a test can fail.** Four tests in this work passed or failed for reasons that had nothing to do with their subject. Removing the protection once, or adding a known bad case, takes a minute and shows this.

**Look at wrong pictures twice.** The cyan gradients were visible in every picture before the crash. They had the same cause, and they would have been easier to explain than the crash.

## Where to find it

The code is in `/home/manuel/code/others/sculpt-lab/g66` on the local branch `genode-066-native`, with 14 commits and about 3,000 new lines. The branch has not been pushed.

| Part | File below `repos/gems/experiments` |
|---|---|
| Launcher, sandboxes, control groups | `host/native.mjs`, `host/processes.mjs`, `host/groups.mjs` |
| Rules for requests between programs | `host/fleet.mjs` |
| Worker, database, frames, filters | `services/linux/` |
| `display`: common part, separate windows, desktop | `blink/linux/desk.h`, `windows.h`, `desktop.h` |
| Scenes and visible parts | `blink/linux/scene.h` |
| Messages and `blink_app` | `blink/linux/wire.h`, `app.cc` |
| Atlas and Tiles | `desktop_shell/ui/` |
| Patches of the engine for Linux | `blink/linux-patches/` |

To start the desktop with sample data:

```sh
cd /home/manuel/code/others/sculpt-lab/g66/repos/gems/experiments/host
node native.mjs --desktop --demo
```

| Key | Effect |
|---|---|
| Alt+W | change between Atlas and Tiles |
| Alt | menu of Atlas |
| Alt+Space, Alt+/ | palette of Tiles, all keys of Tiles |
| Ctrl+Q | close the application with the focus |

`--super` uses the real Super key, and `--size 1920x1080` sets the first size. Without `--demo`, the data is kept in `host/.data`.

The tickets GENODE-065 to GENODE-068 contain the guides, the diaries, all test scripts and their results.

### Next steps

- Use the desktop on a real display for a day.
- Compare pictures of the Linux version with pictures of the guest automatically. This would have found the gradients.
- Draw only the part of a page that has changed.
- Add limits for processor time and for the size of a database.
- Try the canvas for the background of Atlas in the guest, which still draws both gradients for every frame.

### Related notes

- [[PROJECT REPORT - GENODE-068 - Why drawing text made a remainder wrong - A Technical Deep Dive]] analyses the fault in section 8.
- [[PROJECT REPORT - GENODE-066 - Running Fleet applications as native Linux windows - A Technical Deep Dive]] describes the first step in detail, including the build of Blink.
- [[PROJECT REPORT - GENODE-065 - Running a Genode desktop as Linux processes - A Technical Deep Dive]] describes the other route.
- [[ARTICLE - GENODE-063 - Building a low-memory Blink desktop on Genode]] describes the desktop in the guest.
- [[PROJECT REPORT - GENODE-060 - A tiling desktop on Sculpt and the input its windows were missing - A Technical Deep Dive]] describes Tiles.
