---
title: "Running Fleet applications as native Linux windows"
aliases: ["GENODE-066", "Fleet windows on Linux", "Our own Blink on Linux"]
tags: [article, project, linux, blink, sandbox, x11, shared-memory]
type: article
status: active
created: 2026-12-23
repo: /home/manuel/code/others/sculpt-lab/g66
tickets: [GENODE-066]
---

# Running Fleet applications as native Linux windows

Fleet is a set of small JavaScript applications written for a desktop on the Genode operating system. This report describes how the same applications came to run as ordinary windows on Linux, without Genode. Each window is a separate process that contains our own build of Blink, the part of Chromium that turns HTML into pictures. The process runs in a sandbox and has no connection to the screen, the network or the user's files.

Drawing without a screen is the central problem of the design. A second program owns the windows, and the two share memory for the picture. Most of this report explains what they exchange, and why the program that owns the windows must not trust the other one.

> [!summary]
> - **It works.** Tasks, Notebook, Files, Monitor and the developer console run side by side under the window manager i3. A typed task reached its worker and was stored.
> - **Blink needed two small patches for Linux.** The renderer has a C interface of about fifteen functions, and nothing in it refers to Genode.
> - **Drawing on the processor is fast enough up to 1600 × 1000 pixels.** A key press costs about 5 ms there. At 3840 × 2160 it costs about 19 ms, which is longer than one frame at 60 Hz.
> - **A test with hostile applications found a real fault.** One application could block the input of all others. This is fixed.
> - **The sandbox covers windows only.** All workers still share one Node process with the rights of the user. This is the largest gap.
> - **All runs used an invisible screen.** Nobody has used the windows on a real display yet.

![Five applications as separate Linux windows.](_assets/genode-066-01-five-windows.png)

*Five applications under i3 on Linux. The first task in the left window was typed during the test. The memory figures in Monitor are fixed placeholders in this setup and not measurements.*

## 1. Two ways to run the applications on Linux

A Fleet application has two halves. The **worker** is a JavaScript program without a user interface. It stores data and answers requests. The **window** is a React program that draws the interface and sends requests to its worker. A third program, the **manager**, installs applications and decides which of them run.

In the Genode system, V8 executes the worker, and Blink together with V8 executes the window. V8 is the JavaScript engine of Chromium. Each half is a process of its own.

There are now three ways to run these applications on a Linux machine, and they answer different questions.

| | Development host | GENODE-065 | GENODE-066, this report |
|---|---|---|---|
| Starts with | `dev.mjs` | `tool/fleet-linux` | `native.mjs` |
| Windows are drawn by | the browser of the developer | Blink, the file from the Genode disk image | Blink from the same sources, compiled for Linux |
| Workers run in | Node | V8, the file from the disk image | Node |
| Needs Genode | no | yes, as Linux processes | no |
| Good for | changing an interface | debugging components of the guest | using the applications on Linux |

GENODE-065 starts the unchanged program files of the guest, so its results say something about the guest. The version in this report compiles Blink again with another compiler configuration and another memory allocator below it. Its memory figures therefore do not predict those of the guest. In return it needs no Genode services and avoids the limit of open files that stopped the sixth application in GENODE-065.

## 2. What the renderer needs from its surroundings

The work was small because an earlier project had already separated Blink from the operating system. All of Blink is reached through one header, `document.h`, and implemented in one file of 882 lines, `document.cc`. The program around it calls functions such as these:

```c
int  blink_start(const struct Blink_callbacks *, const char *html, size_t length,
                 const char *icu_path, const struct Blink_packs *packs,
                 int width, int height);
void blink_key(unsigned codepoint, unsigned keycode, int action, unsigned modifiers);
void blink_state(const char *topic, const char *text, size_t length);
int  blink_paint(struct Blink_raster const *raster);
```

`blink_key` delivers a key press, and `blink_state` delivers an answer from the worker. `blink_paint` draws the complete document into a block of memory. The caller supplies this memory, and Blink never learns what happens to it afterwards. In the other direction, the caller passes a table of callbacks for log lines, requests to the worker and the clipboard.

A port to another system has to supply the other side of this interface.

| Needed | On Genode | On Linux |
|---|---|---|
| Memory for the picture | GUI session | `memfd` shared with the window program |
| Keys and pointer | input session | messages on a socket |
| Requests to the worker | Report and ROM sessions | a Unix socket |
| HTML, fonts, resources | ROM modules | read-only files |
| Memory for Blink itself | region map of the component | `mmap`, `mprotect`, `madvise` |

The changes that reduce Blink's memory on Genode test the macro `OS_GENODE`. They are part of the compiled sources but have no effect on Linux.

## 3. Why the window belongs to another program

The obvious design gives each application process its own X11 connection. X11 is the protocol between a program and the server that controls the screen, and every toolkit works this way. For a sandbox it is unsuitable. By default, a client of an X server can read the contents of other windows, observe keys that are typed into them and send them artificial input. An application with an X11 connection could therefore read a password from a terminal, even if it had no access to a single file.

For this reason the application process has no X11 connection. A program named `display` owns all windows. It is trusted, and it is small: 486 lines of C++ that use only the X11 libraries. The complete system consists of three kinds of processes.

```mermaid
flowchart LR
  subgraph trusted["Trusted, with the rights of the user"]
    N["native.mjs in Node<br/>manager, workers, databases"]
    D["display<br/>all windows, input, clipboard"]
  end
  subgraph s1["Sandbox"]
    A["blink_app<br/>Tasks"]
  end
  subgraph s2["Sandbox"]
    B["blink_app<br/>Files"]
  end
  X["X server"]
  N -- "open, close" --> D
  D -- "closed" --> N
  D <--> X
  D <-- "input, changed rows" --> A
  D <-- "input, changed rows" --> B
  A <-- "requests, answers" --> N
  B <-- "requests, answers" --> N
  style trusted fill:#eef6f0,stroke:#4a8f63
  style s1 fill:#f7eef6,stroke:#a0508f
  style s2 fill:#f7eef6,stroke:#a0508f
```

- **`native.mjs`** contains the manager, all workers and their SQLite databases. It opens one Unix socket for each window, so a window can only reach its own worker.
- **`display`** starts one sandbox per window, translates X11 events and copies pictures to the screen.
- **`blink_app`** contains Blink and one application. If it crashes, `display` reports this to the manager, which starts the application again.

The sandbox itself needs two additional processes per window, which section 6 explains. Five windows therefore amount to 17 processes.

## 4. One click, step by step

Assume that a person ticks off a task. The following sequence takes place.

```mermaid
sequenceDiagram
  participant X as X server
  participant D as display
  participant A as blink_app (Tasks)
  participant W as worker in native.mjs
  X->>D: ButtonPress in window 7
  D->>A: BUTTON x, y, button, pressed
  A->>A: Blink runs the React handler
  A->>W: request over /service
  A->>D: DAMAGE first row, last row, serial
  W->>W: change the database
  W->>A: answer
  A->>A: blink_paint, compare rows
  A->>D: DAMAGE first row, last row, serial
  D->>D: copy these rows to the X image
  D->>X: show these rows
```

`display` and `blink_app` exchange messages of a fixed form. Each has a type and five integers, and some are followed by text.

```cpp
struct Message { uint32_t type; int32_t v[5]; };
```

They travel over a socket pair of the type `SOCK_SEQPACKET`. This type preserves the boundaries between messages. The receiver gets either one complete message or none, so it needs no code to find the beginning of the next one. Such code is a frequent source of mistakes when the sender is hostile.

Blink always draws the whole document into private memory. `blink_app` then compares each row with the shared picture and copies only rows that differ. While a task is being typed, the log shows what this saves:

```text
PRESENT frame=3 size=1596x978 rows=978 raster_us=5821 copy_us=5750
PRESENT frame=4 size=1596x978 rows=21  raster_us=2750 copy_us=733
PRESENT frame=5 size=1596x978 rows=16  raster_us=4722 copy_us=908
PRESENT frame=6 size=1596x978 rows=0   raster_us=2171 copy_us=681
```

Frame 3 is the first in a new window size, so all 978 rows are new. Frame 4 changed 21 rows. In frame 6 Blink drew the document and nothing had changed, so no message was sent.

## 5. A picture in shared memory

The picture is the only memory that both programs use. `display` creates it with `memfd_create`, which returns a file descriptor for a file without a name. It sends the descriptor to `blink_app` over the socket, and both programs map the file into their address spaces.

### The size must not change

Shared memory of this kind has a hazard. A file can be shortened. If one program shortens it while the other reads beyond the new end, the reader receives the signal `SIGBUS` and normally dies. An application could end the window program this way and take all other windows with it.

Linux offers **seals** for this case. A seal permanently forbids an operation on the file, for every process that holds a descriptor.

```cpp
fd = memfd_create("picture", MFD_CLOEXEC | MFD_ALLOW_SEALING);
ftruncate(fd, width * height * 4);
fcntl(fd, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL);
```

The last of the three seals forbids adding others. `display` maps the memory for reading only. The application can still write any pixels at any time, also while they are being copied. This affects only the content of its own window.

### Changing the size

When the person resizes a window, `display` needs a picture of another size. The application is drawing into the old one at this moment, and the two programs do not wait for each other. Every picture therefore has a serial number, and `display` keeps two of them.

```text
window has a new size:
    next = new picture with serial + 1
    send BUFFER(width, height, serial) with the descriptor

DAMAGE(first, past, serial) arrives:
    if serial belongs to next:      the first frame in the new size is complete
        current = next, show all rows
    else if serial is not current:  a message about an older picture
        ignore it
    else:
        check the rows, copy and show them
```

The old picture stays visible until the first frame in the new size is complete. If the size changes again in the meantime, `display` waits for that frame before it creates another picture. During a long drag, Blink therefore draws as many sizes as it can and skips the others.

### The price in memory

Each window needs its picture three times: the private memory that Blink draws into, the shared picture, and the image that the X server reads. The private copy makes the comparison of rows possible. The third copy ensures that the X server never reads memory that the application is changing. At 1600 × 1000 pixels each copy takes 6.1 MiB, and at 3840 × 2160 it takes 31.6 MiB.

## 6. The sandbox

A Linux process normally sees all processes, all network interfaces and every file its user may read. **Namespaces** replace this view with a separate one for a group of processes. The program `bwrap` creates a new namespace of every kind, builds a small file tree and then starts another program in it. `native.mjs` generates its arguments, shortened here:

```sh
bwrap --bind /tmp/fleet-…/tasks-… /service \
      --unshare-all --die-with-parent --new-session --clearenv \
      --proc /proc --dev /dev --tmpfs /tmp \
      --ro-bind /lib/x86_64-linux-gnu/libc.so.6 /lib/x86_64-linux-gnu/libc.so.6 \
      --ro-bind …/blink_app /app/blink_app \
      --ro-bind …/fonts /fonts \
      --remount-ro / \
      /app/blink_app
```

Every file is named explicitly. `blink_app` needs only four system libraries, so the list stays short. One `bwrap` process remains outside to wait for the end of the sandbox. The second is the first process inside and collects ended children.

A test examined a running window from outside. The following lines are its output, with the path of the log shortened.

```text
own net; own pid; own mnt; own user; own ipc;
network interfaces: lo
files it can reach: app dev etc fonts lib lib64 proc service tmp
open: 1 /app/icudtl.dat 1 /dev/null 2 isolation1.log 1 0 3 anon_inode 4 socket
privileges: CapEff: 0000000000000000 NoNewPrivs: 1 Seccomp: 0
```

- **The network namespace also blocks X11.** The X server listens on an abstract Unix socket, and these belong to a network namespace. The socket file in `/tmp` is absent because `/tmp` is empty.
- **The IPC namespace protects the third copy of the picture.** The X11 extension for shared memory uses numbered segments that other processes of the same user could attach. A process in another IPC namespace cannot.
- **`Seccomp: 0` marks a gap.** The process may still use every system call. A fault in the Linux kernel could be reached from the sandbox.

The test then ended Tasks with the signal for a memory fault. The four other processes kept their process numbers, and Tasks returned as a new process.

## 7. Attacking the window program

The sandbox leaves the application one path to a trusted program, the socket to `display`. A sandbox is only as good as the program at the other end of that path. A small hostile program took the place of Blink to test this. It used the message format in five wrong ways while a second, quiet window received ten key presses within about a second.

| Attack | Result |
|---|---|
| Shorten the shared picture | The kernel refuses with `Operation not permitted` |
| Send wrong rows, wrong serial numbers and unknown message types, then a message that is too long | Wrong values are ignored, and the message that is too long ends the application |
| Send three bytes instead of a message | The application is ended |
| Never read any input, while 1,600 letters are typed into its window | The quiet window still gets its keys |
| Send valid messages without a pause | **0 of 10 keys reached the quiet window** |

The hostile program also tried to use the clipboard while the quiet window had the focus. It received an empty text, and the clipboard kept its content.

### The fault

The last attack found a mistake in `display`. The program read messages from one application until none was left:

```cpp
for (;;) {
    auto const r = receive(v.fd, m, text, nullptr, MSG_DONTWAIT);
    if (r == NOTHING) return true;
    …
}
```

The loop is correct for an application that pauses at some point. If messages arrive faster than they are handled, it never returns. X11 events, other windows and the command to end the program all wait outside this loop. With ordinary applications this had not shown, because each frame takes Blink several milliseconds.

The correction limits the number of messages in one turn:

```cpp
for (int budget = 16; budget; --budget) {
```

Nothing is lost when the budget runs out. `poll` reports a socket as readable as long as it contains messages, so the remaining ones are handled in the next turn. In between, every other window and the X server are served. With this change, all ten keys arrive during the attack, and the four other attacks give the same results as before.

### A launcher that never ended

A second fault appeared during the clean-up. A process from a test that had failed an hour and a half earlier was still running, without a window. Its sandbox had ended before `blink_app` could connect to its worker. The server for that connection stayed open, and Node continues to run as long as a server is open. The signal to stop had no effect, because the program had already begun to end.

The server now closes together with its window. A new test starts the launcher once with an application that fails immediately and once without a usable screen. The launcher ends in both cases, and it also removes its temporary folder, which it had previously left behind after an error.

## 8. Compiling Blink for Linux

The sources are those of the guest: Chromium 122.0.6261.171 with V8 12.2.281.28, compiled with GCC 13.3. The build has about 18,800 steps. Only two files needed a patch. The first problem exists because the sources had been prepared for Genode, whose C library is derived from FreeBSD.

| File | Problem | Change |
|---|---|---|
| Fontconfig, `config.h` | The generated configuration names functions and headers of FreeBSD | Four lines name those of Linux |
| `oss_output.cc` | The file calls `ioctl` without including its header | Include `<sys/ioctl.h>` |

One build option changed as well. Chromium normally reads the certificates of the system through the library NSS. A window without a network has no use for them, so `use_nss_certs = false` removes the dependency.

The compilation ran on a second machine with 32 cores. The first round took 12 minutes and 10 seconds and completed nearly everything, and shorter rounds followed after each repair. An earlier build for Genode had used `distcc`, which sends single files to the other machine, and had taken 81 minutes. With `distcc`, the slower machine still has to preprocess every file. This time the sources were copied once and the whole build ran remotely, inside a container with the compiler files of the first machine.

Copying the sources had its own difficulty. The complete tree has about 245,000 files, and the connection carried 2 MB per second. A script therefore asked Ninja, the build program, which files it needs. The first lists were incomplete. Ninja prints names that contain `@` in quotation marks, some `.c` files are included by other files, and generators read JSON files that no rule mentions.

A final detail concerns the result. `libdocument.a` is a thin archive. It contains the paths of the object files but not their contents. Copying it to another machine gives an archive without code, so the last link step has to run where the objects are.

## 9. Measurements

All measurements ran on a laptop with an Intel Core i7-1165G7 and an invisible X server. Other programs were in use at the same time, so the times are typical values and not the best possible ones.

### Start

| | Median of five runs | Range |
|---|---|---|
| Tasks alone | 2.27 s | 2.26 to 2.55 s |
| Five windows | 2.62 s | 2.52 to 2.80 s |

The times run from the start command to the first frame of the last window. A separate run with time stamps shows where they come from.

```text
1666 ms  manager ready
1722 ms  manager starts Tasks
1780 ms  Blink and V8 initialized
1931 ms  HTML and scripts loaded
1946 ms  first frame
```

Most of the first 1.7 seconds is spent on building the application packages from their TypeScript sources, which happens at every start. Measured alone, this step takes about 1.5 seconds. The window itself needs about 0.22 seconds from the command of the manager to its first frame. Packages that were built in advance would remove most of the waiting time.

One earlier run reported 0.87 seconds for five windows. Ten other runs took between 2.3 and 3.2 seconds. The cause of the difference is unknown, and the value is not used here.

### Drawing

A script typed 25 characters into two applications at three window sizes. The table shows medians for one frame.

| Window size | Application | Draw | Compare and copy | Sum |
|---|---|---|---|---|
| 800 × 768 | Tasks | 2.4 ms | 0.4 ms | 2.8 ms |
| 800 × 768 | Notebook | 2.0 ms | 0.3 ms | 2.3 ms |
| 1600 × 1000 | Tasks | 3.7 ms | 1.0 ms | 4.7 ms |
| 1600 × 1000 | Notebook | 3.3 ms | 0.9 ms | 4.2 ms |
| 3840 × 2160 | Tasks | 12.9 ms | 5.8 ms | 18.7 ms |
| 3840 × 2160 | Notebook | 12.3 ms | 5.9 ms | 18.2 ms |

At 60 Hz, one frame lasts 16.7 ms. The two smaller sizes leave ample time. A window that fills a 4K screen exceeds the limit, although only a few rows change with each key. The reason is visible in the design: Blink draws the entire document, and the comparison reads every row. Restricting both to the changed area would help more than a faster copy. These times do not include the copy in `display` or the work of the X server.

### Memory

| Window | Private memory | Proportional share |
|---|---|---|
| Five windows of 316 × 978, each | 16.1 to 19.6 MiB | 28.6 to 33.8 MiB |
| Tasks alone, 1596 × 978 | 23.6 MiB | 84.9 MiB |
| Tasks after 3840 × 2160 | 49.5 MiB | 96.4 MiB |

Private memory is what each additional window really costs. The proportional share divides shared pages among the processes that use them. This includes the program file of 121 MB, and it explains why the share of a single window is so much higher: nobody else shares the cost. The increase of about 26 MiB from the second to the third row matches the larger drawing memory, which grows from 6.0 to 31.6 MiB.

An idle window used 10 to 50 ms of processor time in five seconds.

## 10. What is still missing

- **Workers have no sandbox.** `native.mjs` runs each worker in a separate context of Node's `vm` module. The documentation of Node states that this module is not a security mechanism. A worker that breaks out has the rights of the user and can reach the data of every application.
- **System calls are not filtered.** The window needs only a small part of them.
- **Memory has no limit.** One window can use all memory of the machine.
- **The log is shared.** Applications write directly to the terminal that started them. They can print misleading lines or control sequences there.
- **The window with the focus can read the clipboard at any time**, also without a key press.
- **Animations are slow.** Without input, `blink_app` looks for due timers every 50 ms. This limits an animation to about 20 frames per second.
- **The engine is old.** Chromium 122 lacks all later security corrections. It should show only our own applications and no pages from the Internet.

Some things were not tested: a real display, use over a longer time, large pictures, long scrolling pages and input methods for other scripts. The socket between a window and its worker was not attacked either.

## 11. How the Atlas desktop could follow

Atlas and Tiles are the two window managers of the Genode desktop. They are JavaScript programs themselves. Neither runs in this version, where i3 arranges the windows. The following is a design and has not been built.

On Genode, a component named nitpicker combines the pictures of all programs. The window manager only tells it which picture belongs where. `display` could take over this role. The shell would run as another `blink_app` that draws the background, the bars and the menus. In addition, it would send a list of layers:

```text
layer 0   shell    0, 0       1600 × 1000
layer 1   tasks    8, 40       520 × 952
layer 2   files    536, 40    1056 × 952
layer 3   shell    600, 200    400 × 300     an open menu
```

`display` would open a single X11 window. For each change, it would go through the list from the back to the front and copy the visible part of each picture. For a click, it would search the list from the front to the back and send the event to the first layer that contains the position. The applications would not notice a difference, since they already receive only a picture and the input for it.

The shell would gain power over positions but not over contents. It could cover a window, but it could not read its pixels.

## 12. Rules worth keeping

**Decide first who owns the screen.** On X11, a sandbox for a graphical program is incomplete as long as the program has its own connection. This one decision produced the separate window program, the shared picture and the message format.

**Attack the trusted side.** The first tests asked whether the sandbox was closed, and it was. The fault was in the program that the sandbox deliberately leaves reachable. A hostile client of about 50 lines found it on the first run.

**Limit the work in every turn.** A loop that reads until nothing is left gives control to the sender. Any program that serves several clients in one thread needs a limit at this point.

**Check what is still running after a test.** The launcher that never ended had passed every test of its functions. It was found only because the clean-up looked for remaining processes.

**Repeat a measurement before publishing it.** The first start time came from a single run, and a later single run was almost three times faster. Five runs in a row gave a stable value and showed that neither should stand alone.

**Keep the interface to a large library narrow.** Fifteen functions and a table of callbacks separated 882 lines of our code from the operating system. This is why millions of lines of Chromium could move to another system with two small patches.

## Where to find it

The code is in `/home/manuel/code/others/sculpt-lab/g66` on the local branch `genode-066-native`. The branch has not been pushed.

| Part | File below `repos/gems/experiments` |
|---|---|
| Message format | `blink/linux/wire.h` |
| Window program | `blink/linux/display.cc` |
| Application process | `blink/linux/app.cc` |
| Launcher and sandbox arguments | `host/native.mjs` |
| Patches for Linux | `blink/linux-patches/` |
| Build configuration | `blink/configure.py --linux`, `native_html/gn/BUILD.gn` |

To start the applications with sample data:

```sh
cd /home/manuel/code/others/sculpt-lab/g66/repos/gems/experiments/host
node native.mjs --demo --apps tasks,files,notebook,indexer
```

Ctrl+Q closes a window. Without `--demo`, data is kept in `host/.data`.

The ticket `GENODE-066--native-linux-windows-for-fleet-applications` contains the diary, the results and a numbered script for each step, including the hostile program.

### Next steps

- Run each worker in our own V8, in a sandbox of its own.
- Add a filter for system calls and a limit for memory.
- Build the application packages in advance.
- Try the windows on a real display.
- Draw and compare only the changed area, before considering the graphics processor.
- Combine Atlas or Tiles and the applications in one window.

### Related notes

- [[PROJECT REPORT - GENODE-065 - Running a Genode desktop as Linux processes - A Technical Deep Dive]] runs the unchanged files of the guest on Linux.
- [[ARTICLE - GENODE-063 - Building a low-memory Blink desktop on Genode]] describes the renderer and the desktop in the guest.
- [[ARTICLE - GENODE-061 - Reducing private memory in independent Blink windows on Genode]] explains the memory changes that are inactive here.
- [[PROJECT REPORT - GENODE-060 - A tiling desktop on Sculpt and the input its windows were missing - A Technical Deep Dive]] describes Tiles and the widgets in the picture.
