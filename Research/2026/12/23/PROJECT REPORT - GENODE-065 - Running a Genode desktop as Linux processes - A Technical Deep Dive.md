---
title: "Running a Genode desktop as Linux processes"
aliases: ["GENODE-065", "Fleet on Linux", "V8 and Blink components on base-linux"]
tags: [article, project, genode, linux, blink, v8, ipc, memory-management]
type: article
status: active
created: 2026-12-23
repo: /home/manuel/code/others/sculpt-lab/g65
tickets: [GENODE-065]
---

# Running a Genode desktop as Linux processes

The Fleet desktop consists of small programs that run on the Genode operating system inside a virtual machine. Each application has a worker, which runs JavaScript in V8, and usually a window, which renders React in Blink. This report describes how the same program files came to run directly on a Linux host, with one Linux process for each program and Genode's own remote procedure calls between them.

Genode has a Linux version, so the calls between the programs worked at once. Memory did not. Blink fills a large address range one page at a time, and parts of it are only filled when a program touches them. Genode's Linux layer had never been used in this way. One missing function kept Blink from starting. Reading the code then showed a fixed limit, a wrong address and page faults that were ignored. Most of this report is about that layer: what it does when a program asks for memory, what was changed, how to test a change whose mistakes only appear under rare timing, and which of the changes the desktop needs today.

> [!summary]
> - **`tool/fleet-linux start` opens the desktop on Linux.** The shell draws its first frame after about 1.5 seconds. Applications can be installed, updated and removed, and a saved task was still there after a restart.
> - **The programs are unchanged.** Blink, V8, the database and the window manager are the files from the current disk image. Only core, the loader, a few basic services and the device drivers were built for Linux.
> - **One missing function kept Blink from starting.** With it, even the old Linux layer can run the desktop.
> - **The larger change made the start one second faster**, 1.5 instead of 2.5 seconds. It also removes a limit of 4,096 attachments and delivers page faults. The desktop has not needed these two so far. A window reached about 1,150 attachments in the longest test.
> - **One limit remains.** Core needs three file descriptors for each piece of memory. This host allows 8,192, and the sixth application exceeds that. The desktop then stops answering.
> - **All runs used an invisible screen.** The desktop has not been tried on a real display yet.

![Five applications on Linux.](_assets/genode-065-01-five-applications.png)

*The desktop on Linux with five applications. Four have windows, and Indexer works without one. This picture shows 31 Linux processes. The last two belong to a sixth application, which has just failed to start.*

## 1. What "the same programs" means

The usual way to test a change to this desktop is to build a disk image and boot it in QEMU. A direct start on Linux would be faster, and it would make `strace`, `perf` and `gdb` available for every single component. This is only useful if the programs under test are the ones that run in the guest. A second build of Blink for Linux could behave differently, and a result obtained with it would say little about the guest.

Genode makes this possible because of the way it is divided. A Genode program is called a **component**. It is linked against a library named `ld.lib.so`, which is also its loader, and all kernel-specific code of the component is in that library. The component itself contains no system calls. To run it on another kernel, one exchanges the library and the first program of the system, called **core**.

| Part | In the guest | On Linux |
|---|---|---|
| core | contains the kernel `base-hw` | `core-linux`, an ordinary process |
| `ld.lib.so` | version for `base-hw` | version for Linux |
| Timer | uses the timer of the kernel | `linux_timer` |
| Display, input | device drivers | `fb_sdl`, a window of the host |
| Files | disk drivers and file-system servers | `lx_fs`, one directory of the host |
| Clock | driver for the clock chip | `linux_rtc` |
| Installing applications | second serial port | `lx_terminal`, a Unix socket, new in this project |
| `blink_window`, `js_service`, `records`, `wm` | from the package | **the same file** |

A first experiment tested this claim before any design work. Four V8 workers were copied out of the disk image and started on Linux. They stored a record, read it back, changed it and received a notification, without any change to a file. A Blink window was less successful. It loaded, printed nothing and never drew a frame. Section 4 explains why.

![The first page that Blink rendered as a Linux process.](_assets/genode-065-02-first-blink-page.png)

*The second experiment after one function had been added to the Linux layer. Blink renders HTML, and the script on the page has run.*

## 2. A call between two processes

Components have no access to each other's memory and no global names for each other. To use a service, a component needs a **capability**. This is a reference to one object in another component, together with the right to call it. A component receives capabilities from its parent when it starts, and later as arguments or results of calls. It cannot construct one.

Linux has an object with these two properties: the file descriptor of a socket. A process can pass a descriptor to another process inside a message, and it cannot use a descriptor that it was never given. Genode's Linux layer builds on this. Each object that can be called has a pair of connected Unix sockets. The server keeps one end and waits on it. The other end is the capability.

A call consists of one message in each direction:

```text
call(target, message):
    a, b = socketpair()
    sendmsg(target.socket, message, descriptors = [b] + capabilities in message)
    answer = recvmsg(a)                      # blocks until the server has replied
    close(a); close(b)

serve():
    loop:
        socket = epoll_wait(own ends of all my objects)
        request, descriptors = recvmsg(socket)
        result = object_of(socket).dispatch(request)
        sendmsg(descriptors[0], result)
```

The caller creates a private pair of sockets for the answer and sends one end along with the request. The server needs no knowledge of the caller. It replies to whatever descriptor arrived first in the message. Capabilities that are arguments of the call travel as further descriptors.

A call to another process and back took about 15 µs on this host when it was idle, and about 41 µs while a build was running. The number matters in section 4, where a single page of memory needed four such calls. There is no measurement of the same call on `base-hw`, so this report does not compare the two.

Large data does not travel in messages. When a view sends a request to its worker, it writes JSON text into memory that both can see and then makes a short call with the length of the text. This memory is the second subject.

### What keeps the processes apart

All components run under the same user account, and Linux would normally let that account open any of the user's files. A capability system without further measures would therefore be a convention. The loader prevents this. Just before it starts the program's own code, it installs a **seccomp** filter, a list of permitted system calls that the process cannot remove again. A component can use its existing sockets, map memory and create threads. It cannot call `open`, `socket` or `connect`.

The drivers in the table above are exceptions. They need Linux libraries such as SDL, so they are started by the loader of Linux and run without the filter. Genode calls them **hybrid** components.

## 3. Memory as an object

Memory in Genode is an object with a capability, called a **dataspace**. A component allocates one from core. The memory becomes visible when the component **attaches** the dataspace to its address space. Two components share memory by attaching the same dataspace.

The table that says which dataspace is visible at which address is a **region map**. Every component has one for its address space. It can create more of them and attach such a map in the place of a dataspace. The result is a **managed dataspace**: a range of addresses whose content the owner decides piece by piece.

```text
address space of the component
┌──────────────┬────────────────────────────────────┬─────────┐
│ program      │ managed dataspace, 1 GiB of range  │ stack   │
└──────────────┴───────┬────────────────────────────┴─────────┘
                       │ described by its own region map
          ┌────────────▼───┬───────────┬──────────┬──────────┐
          │ dataspace A    │ empty     │ A again  │ empty    │
          │ pages 0 to 31  │ no access │ page 7   │          │
          └────────────────┴───────────┴──────────┴──────────┘
```

Blink depends on this for its main allocator, PartitionAlloc. The allocator wants one range of 512 MiB, uses a small part of it, and makes single pages accessible and inaccessible as objects come and go. Our code for Genode, `pool.cc`, creates a managed dataspace of almost 1 GiB and uses the part of it that is suitably aligned. It obtains memory from core in pieces of 128 KiB, and it attaches each page of 4 KiB separately. Genode can only detach a whole attachment, and Chromium returns single pages, so a larger unit would not work.

```text
enable(first, end):                          # Chromium wants to use these pages
    for page in first .. end:
        piece = pieces[page / 32]  or  alloc_ram(128 KiB)
        map.attach(piece, offset = (page % 32) * 4 KiB, at = page * 4 KiB)
```

### Where the region map lives

On `base-hw`, core contains the kernel. It owns all region maps and writes the page tables. On Linux, core is a process like any other, and a Linux process can only change its own address space. The region map therefore has to be inside the component that uses it, as an object in `ld.lib.so`:

```text
base-hw                                    Linux
component ──call──► core: region map       component: region map in ld.lib.so
                    core: page tables          │ asks core for the descriptor
                                               └─► mmap() in its own process
```

For each dataspace, core holds a descriptor of a memory file. To attach the dataspace, the library requests a copy of this descriptor and calls `mmap`. A managed dataspace begins as a range that is reserved with `PROT_NONE`, so that every access fails. Attaching a page replaces a part of this range by a mapping of the memory file, with the option `MAP_FIXED`. Detaching replaces it by `PROT_NONE` again.

Every problem in the next section follows from this difference. An operation that core performs on other kernels has a second, separate implementation on Linux, and that implementation had only been used for simple cases.

## 4. Four weaknesses of the region map

The first of the following problems stopped Blink. The other three were found by reading the code with Blink's use of memory in mind.

**The window that waited forever.** A component that uses a service can donate memory to it, with a call named `upgrade`. `pool.cc` does this for the service that manages region maps, because on other kernels each attachment costs that service a little memory. On Linux the library recognizes requests for this service and creates the session inside the component. It handled opening and closing such a local session, but not `upgrade`. The request went to the parent component, which had never heard of the session and did not answer. Blink waited for the answer without printing anything. The repair is a function of ten lines that recognizes the local session and reports success.

**An array with 4,096 entries.** The region map stored its attachments in an array of fixed size and searched it from the beginning for every operation. With one entry per page, 4,096 entries cover 16 MiB of Blink's allocator. After that, the next attachment fails. The array is now a balanced tree, ordered by address. The regions of one map never overlap, so a single search finds a conflict with an existing region, and also the region that contains a given address. The array had no operation for the second question, and section 5 needs it. The nodes of the tree cannot come from the component's heap, since the heap itself is built on the region map. They come from blocks of 64 KiB that the library maps for this purpose.

**Four calls for one page.** To attach a dataspace, the library asked core for its size, for its size again, whether it is writable, and for its descriptor. A new function, `map_info`, returns all of this in one answer:

```cpp
struct Map_info { size_t size; bool writeable; };
virtual Untyped_capability map_info(Map_info &) = 0;
```

It would be possible to keep the descriptor in the component and make no call at all for the next page of the same dataspace. This would be wrong. An open descriptor keeps the memory alive, so the memory would stay allocated after the component had returned it to core.

**A mistake in the address.** A region map can be filled first and attached to the address space later. In this case the library has to map each region that is already there. It computed the target address as `base + region.start() + region.offset()`. The offset says where in the *dataspace* a region begins, and it has nothing to do with the address where the region appears. The result is correct as long as every offset is zero. No existing user had tried anything else, and the mistake was found by reading.

The next table shows the combined effect on the cost of attaching a page. Both versions attached 4,000 pages, in alternating runs on the same busy host. The third row was measured on a quieter host with 20,000 pages, which the original cannot do.

| Version | Clock ticks per page | Time at 2.8 GHz |
|---|---|---|
| Original, 4,000 pages | 405,000 to 545,000 | 145 to 195 µs |
| New, 4,000 pages | 109,000 to 129,000 | 39 to 46 µs |
| New, 20,000 pages, quieter host | 66,600 | 24 µs |

### Which of this the desktop needs

The changes were made in this order: the missing function first, then everything else at once. To see what the second step contributed, the complete desktop was also started on the original layer with only the missing function added. Both versions received the same work. A program added 100 tasks to Tasks, the maximum, and changed the last one 100 times.

| | Only the missing function | All changes |
|---|---|---|
| Workload completed | yes | yes |
| First frame of the shell, four alternating runs | 2.51 to 2.52 s | 1.46 to 1.53 s |
| Pages attached by Blink's allocator, at the start | 386 | 371 |
| Pages attached by Blink's allocator, at the end | 1,153 | 983 |
| Two desktops at the same time | conflict of file names, not tried | works |

The desktop runs on both, and the final pictures are identical in every pixel. This contradicts an assumption in the design document for this project, which said that a React application would exceed 4,096 attachments. The window used about a quarter of that number.

The first attempt to count them gave a wrong answer. It counted all pages that belong to dataspaces of 128 KiB, the size that Blink's allocator requests, and arrived at 6,003. This could not be right, because the old layer would have failed at 4,096. A list by address range, from `/proc/PID/maps`, explained the difference. In all ranges but one, the number of pages was exactly 32 times the number of mappings. The dataspaces there are attached as a whole, which takes one entry in the region map for 32 pages. Most of them are executable and belong to V8, which uses dataspaces of the same size. Only the remaining range is Blink's allocator.

The second step is therefore justified by the start time, by the second instance, and by the distance from a limit that a larger document could reach. It was not a condition for running the desktop. The gain of one second has not been divided among the tree, the single call and the memory files.

### Files that nobody can read

The original core kept each dataspace in a file under `/tmp` and deleted its name immediately. The open descriptor kept the content alive. On this host `/tmp` is on a disk, and Linux writes changed pages of such files back to it, although no program can ever read them again. Core now uses `memfd_create`, which returns a descriptor for memory without a name and without a disk. This also removed a conflict: two instances of core used the same file names, so two desktops of one user could not run at the same time.

## 5. Delivering a page fault

An access to an empty part of a managed dataspace need not be an error. The owner can register a **fault handler**. When a thread touches a missing page, it is paused, the handler receives a notification, attaches memory at that address, and the thread continues. Our Blink build uses this for about 4 MiB of codec tables that a desktop window hardly ever reads. Their pages are only allocated on first use.

The Linux layer ignored fault handlers. A comment in the code said so. A read of such a table would have ended the program. In the tests with the desktop, no window has read one, so the mechanism in this section has only been exercised by the test program of section 6.

### From a Linux signal to a Genode handler

Linux reports an invalid access to the thread that made it, as the signal `SIGSEGV`. (Genode has signals of its own, which are notifications between components. In this section, *signal* means the one of Linux.) A process can install a function for `SIGSEGV`. The function receives the address and, on x86-64, a code from the processor that distinguishes reads, writes and attempts to execute. When the function returns, the processor repeats the instruction that failed. If the page is present by then, the program continues without noticing the interruption.

```mermaid
sequenceDiagram
    participant T as Thread that touches the page
    participant R as Region map (shared, with a lock)
    participant H as Fault handler (another thread)
    T->>T: access fails, SIGSEGV
    T->>R: lock, find managed dataspace and region
    alt a region now permits the access
        R-->>T: unlock, repeat the instruction
    else page is missing
        T->>R: add myself to the waiting list, unlock
        T->>H: notify
        T->>T: sleep on my own futex
        H->>R: fault() returns address and type
        H->>R: attach(page), under the lock: mmap, add region
        R->>T: remove from the list, set variable, wake
        T->>T: return, repeat the instruction
    end
```

This is the central function, shortened. It returns `true` if the instruction should be repeated:

```cpp
bool Region_map_mmap::resolve_fault(addr_t addr, Fault::Type type)
{
	mutex().acquire();

	Region_map_mmap *rm = managed_dataspace_at(addr);
	if (!rm) { mutex().release(); return false; }

	Region const region = rm->_rmap.region_at(addr - rm->_base);
	if (region.used() && permitted(region, type)) {
		mutex().release();
		return true;                       /* resolved in the meantime */
	}
	if (!rm->_fault_handler.valid()) { mutex().release(); return false; }

	Signal_context_capability const handler = rm->_fault_handler;
	Faulter faulter { type, addr - rm->_base };
	rm->append(faulter);
	mutex().release();

	Signal_transmitter(handler).submit();

	while (!__atomic_load_n(&faulter.resolved, __ATOMIC_ACQUIRE))
		lx_futex(&faulter.resolved, LX_FUTEX_WAIT, 0);
	return true;
}
```

Four properties of this function are easy to get wrong.

- **It looks at the region map again before it waits.** Two threads can touch the same page. The first one reports the fault, and the handler attaches the page. The second thread may have failed just before that and only now enter the function. Without the second look, it would report a fault for a page that is present. The handler would then attach the page again and fail, or the thread would wait for a wakeup that has already happened. The look and the entry into the waiting list happen under one lock, and `attach` takes the same lock.
- **It distinguishes reads from writes.** A page can be attached for reading only. A handler may use this to attach one common page of zeros for all reads and to provide a private page at the first write. If the function treated both alike, the write would find a region, conclude that all is well, and fail again without end.
- **It uses no lock that the interrupted code might hold.** The access can have failed anywhere, also in the middle of Genode's own locking code. The thread therefore sleeps on a variable that belongs only to this fault. The kernel function `futex` blocks until another thread changes the variable.
- **It runs on the stack that is in use.** This deserves a longer explanation.

### Which stack a signal uses

Linux can run a signal function on an alternative stack, and Genode had configured one for each thread: the thread's own primary stack. This was sensible for the existing purpose, which was to print a message and end the program. A thread that has used up its stack cannot run a function on it, but it can still print a message from another one.

A function that returns must obey a stricter rule. Genode's libc runs application code on a second stack, and while it does so the primary stack still holds the state to which the thread will return later. If the signal function ran on the primary stack, it would overwrite this state. The thread would repeat its instruction correctly and fail at some later point that has no visible connection to the page fault.

The function for `SIGSEGV` therefore runs on the stack that is in use at the moment of the access. The price is that a stack overflow now ends the program without a message from Genode, because there is no space left for the function that would print it.

### What it cannot do

If a program passes a pointer to a missing page to a system call, the kernel makes the access. Linux then returns the error `EFAULT` and sends no signal, so the handler is never asked. Genode's own code passes only stack and ordinary memory to system calls. The restriction is documented and has no solution in this design.

Linux has another interface for missing pages, `userfaultfd`. It was considered and not used. It normally fills a page by copying data into it, while Genode needs to make a page of an existing, possibly shared, dataspace visible. The seccomp filter would also have to permit it.

## 6. Testing the test

A test for this layer has to fail if the layer is wrong, and several of the possible mistakes only matter under rare timing or on an unusual stack. The new test program, `test-managed_ds`, covers each property on its own: the upgrade, a map that is filled before it is attached, 20,000 attachments of which half are removed again, reads and writes on missing pages, the exchange of the zero page, a fault on a second stack, and eight threads that touch the same 500 pages. Three further programs make an access that is truly invalid. They have to be ended.

The original layer fails at the first step and the new one passes all of them. This alone does not show that the later steps can detect anything, since the original never reaches them. So four mistakes were put into copies of the new code, one at a time:

| Mistake put into the code | What the test reported |
|---|---|
| The offset is added to the address, as in the original | Stops in the case with the map that was filled first |
| No second look at the region map | `region conflicts with existing region`, with eight threads |
| A write is reported as a read | `unexpected number of faults: 2 reads, 0 writes` |
| The signal function runs on the primary stack | Stops in the case with the second stack, after `encountered dead signal context` |

Each mistake was detected by the case that had been written for it. The last one shows why this procedure is worth its three minutes. The message mentions a signal context, a part of Genode that is not involved in page faults at all. Without a test for this case, such a message would have been the first sign of the problem in the running desktop.

## 7. Starting the whole desktop

In the guest, Sculpt reads package descriptions, starts components and connects them. On Linux, one configuration file and a script do this. The file names the same components as the deployment in the guest, with the same routes between them. A **route** decides which component answers a request for a service:

```text
+ start shell
  @package desktop_shell
  + route
    @files desktop_shell
    + service ROM    | label: window_list   | + child wm
    + service Gui                           | + child wm
    + service Report | label_last: desktop  | + child manager
    + service Report                        | + child wm
    + service Rtc                           | + child rtc
    + any-service                           | + parent
```

The two lines with `@` are filled in by the script. `@package` becomes the program and its limits, taken from the package. `@files` solves a problem of names. Core serves files by name from a single directory, but several packages contain an `index.html` or a `service.js` with different content. The script creates a directory of symbolic links, compares files with equal names, gives those that differ a prefix, and adds a route from the original name to the prefixed one. The components see the names they expect.

```mermaid
flowchart LR
    H["Window on the host"] <--> S["screen<br/>fb_sdl"]
    S --> EF["event_filter"] --> G["nitpicker"]
    G --> S
    G <--> WM["wm"]
    WM <--> SH["shell<br/>blink_window"]
    SH <--> M["manager<br/>js_service"]
    M -->|"configuration"| F["fleet"]
    F --> T["tasks<br/>js_service"]
    F --> TU["tasks_ui<br/>blink_window"]
    TU <--> T
    TU <--> WM
    T <--> R["records"]
    R <--> FS["lx_fs"]
    FS <--> D["one directory"]
    O["Unix socket"] <--> LT["lx_terminal"] <--> M
    style S fill:#f6e9f1
    style FS fill:#f6e9f1
    style LT fill:#f6e9f1
```

*The desktop with one application. Coloured boxes are hybrid components. Timer, clock, clipboard, pointer and the helper that connects reports with their readers are left out.*

### The first start

The first start showed a black screen and four segmentation faults. The new fault handler was the obvious suspect, since it had replaced the function that deals with such faults. Running the same program on the original layer settled the question in one step: it crashed there too. A trace of its system calls showed that the clock had been started with Genode's loader, although it is a hybrid component and needs the loader of Linux. Genode's configuration has an attribute for this, `ld: no`. Four components needed it, and there had been four crashes.

After that, two files were missing that Sculpt generates at run time. With fixed versions of them, the shell appeared.

![The launcher.](_assets/genode-065-03-launcher.png)

*The launcher on Linux, opened with Super and Space. It lists only commands of the desktop, because a new data directory contains no applications.*

### Installing an application

In the guest, a new application arrives over a serial port, which QEMU presents to the host as a Unix socket. The manager opens this connection when it starts and would not work without it. A small new server, `lx_terminal`, now provides it. It offers Genode's terminal service on one side and a Unix socket on the other. The existing command-line tool works without a change.

The server has two threads and no lock. One thread only waits for activity on the socket. It then notifies the other thread and pauses. The other thread performs all reads, writes and changes of state, and lets the first one continue when it has nothing left to read. Since only one of them ever touches the state, there is nothing to protect.

### What works

An automatic test starts the desktop, installs Tasks, types a task with the keyboard, ends the desktop, starts it again, opens Tasks from the launcher and asks for the number of tasks. It then replaces the running application by a newer version, asks again, and removes it. All twelve checks passed.

![A task after a restart.](_assets/genode-065-04-task-after-restart.png)

*The task that was typed before the restart. It is stored by the database component in a file of the host, the only directory that the desktop can use.*

| Measured on the host | Result |
|---|---|
| From the command to the first frame of the shell, three runs | 1.46, 1.48 and 1.60 s |
| From installing an application to its drawn window | 0.7 to 0.8 s |
| Resident memory of an application window, without program files | 14 to 19 MiB |
| Resident memory of a worker, without program files | about 3 MiB |
| Ending the desktop by closing the window, Ctrl-C or a termination signal | under 0.1 s, no process left |

The memory figures come from Linux and count pages that are present. The figures in the earlier reports of this series count what Genode charged to a component. The two should not be compared directly. Program files are excluded because Linux keeps one copy of the 135 MB Blink program for all windows.

## 8. The limit that remains

Linux gives every process a maximum number of open files. On this host it is 8,192, set in `/etc/security/limits.conf`. The first process of the system may open 1,048,576, so the small number is a decision made for this machine and not a property of Linux.

Core reaches it. A dataspace is an object that can be called, so it has a pair of sockets as described in section 2, and it has a memory file. That makes three descriptors in core for each dataspace in the whole system:

| Running | Descriptors in core | Added |
|---|---|---|
| Desktop without applications | 3,243 | |
| and Tasks | 4,318 | 1,075 |
| and Indexer, without a window | 4,647 | 329 |
| and Notebook | 5,719 | 1,072 |
| and Files | 6,787 | 1,068 |
| and Monitor | 7,882 | 1,095 |
| and Console | 8,191 | does not start |

An application with a window needs about 1,070 descriptors, of which the worker accounts for about 330. With three applications running, core had 1,398 files and 4,316 sockets open. Three descriptors for each file make 4,194, about three quarters of the total. The rest belongs to other objects such as sessions, threads and signal contexts.

The failure itself is worse than the limit. When Linux refuses another pair of sockets, core prints one line and calls `sleep_forever()`:

```text
Kernel: 4187629:4187630 lx_socketpair failed with -24
```

The thread that does this also serves requests from other components. They wait for an answer that never comes. What the user sees is an application that does not open and a desktop that no longer accepts commands. The start script now raises the limit as far as the user is permitted to, and prints a note if the result is low.

Several repairs suggest themselves, and they are not equally good.

- **Raise the limit on the host.** This is one line in a configuration file and needs an administrator. For a development machine it is the appropriate solution.
- **Let core report an error.** The component that asked for memory would receive a refusal, which Genode programs can handle. This does not make room for more applications, but it confines the failure to one of them. It should be done in any case.
- **Request fewer, larger dataspaces.** With three applications, 454 of the memory files had a size of only 4 KiB. It is not known yet which part of the system allocates them.
- **Put many dataspaces into one memory file.** This would save the most and must not be done. Whoever receives a descriptor can map the whole file, so a component would gain access to every other dataspace in it. The descriptor is the capability on Linux, and it can only be as precise as the file behind it.

## 9. What the results do not cover

- **A real display.** Every run used Xvfb, an X server without a screen. The window manager of a real session may keep the Super key for itself, and the desktop depends on that key.
- **Isolation.** The seccomp filter is part of Genode and was not examined here. The drivers run without it. The guest remains the place for statements about security.
- **Speed in the guest.** No measurement was repeated on `base-hw`, and none of the times in this report predict one.
- **Other processors.** The distinction between reads and writes uses a code that is specific to x86-64. On other processors every fault counts as a write. This has not been run.
- **Network.** Applications get a network session without a network behind it.
- **Long use.** The longest run took less than a minute. The windows held text and icons, with no large pictures or video.

## 10. Rules worth keeping

**Run the real files before designing.** Copying two programs out of a disk image and starting them took less time than reading the layer they depend on. It showed that communication was not the problem, and it directed the design to memory.

**Look for the second implementation.** The programs were independent of the kernel, as promised. The problems were in the one service that core provides on other kernels and a library provides on Linux. When a system replaces a component by a local version, the local version has usually been tested only with the cases of its first user.

**Test a test with known mistakes.** A test that passes shows little until it has failed for the right reason. Four deliberate mistakes needed about three minutes of computing time and confirmed that each case detects what it was written for.

**Run the suspect and its predecessor on the same input.** The four crashes at the first start looked like the work of the new fault handler. The original layer crashed as well, and this excluded the suspicion before any time was spent on it.

**Compare with the smallest change that could work.** The limit of 4,096 entries was real, and reading the code made it look like an obstacle. Running the desktop with only the first repair took three minutes and showed that no window had come near it. Without this run, the report would have presented a precaution as a necessity.

**Count the resource that every object uses.** Memory, processor time and capabilities were all budgeted. The desktop stopped at the number of open files, which no component of Genode accounts for.

## Where to find it

The code is on the local branch `genode-065-linux` of the Genode fork. It is not pushed yet. The branch starts at `f74d0f7`, the current desktop, and changes 27 files.

| Subject | Files | Commit |
|---|---|---|
| Region maps, page faults, `memfd_create`, test | `repos/base-linux`, mainly `src/lib/base/region_map_mmap.cc`, `src/include/base/internal/region_registry.h`, `src/lib/base/thread_env.cc`, `src/test/managed_ds` | `f98191d` |
| Start script, configuration, socket server | `tool/fleet-linux`, `repos/gems/experiments/linux`, `repos/os/src/server/lx_terminal` | `0ce5edd` |
| Limit of open files | `tool/fleet-linux` | `ef1a0b9` |
| Ending the desktop by closing its window | `repos/os/src/driver/framebuffer/sdl` | `8933435` |

To start the desktop from a checkout with staged packages:

```sh
tool/fleet-linux build      # about two minutes, once
tool/fleet-linux start

cd repos/gems/experiments/workspace && pnpm install --frozen-lockfile
studio/studio --socket ../../../../build/linux/fleet/run/operator install studio/apps/tasks
```

The ticket `GENODE-065--run-the-fleet-desktop-as-linux-processes-with-genode-rpc` contains a guide for new developers, a diary of six steps, all logs, and numbered scripts for each experiment in this report.

### Next steps

- Make core report an error when it has no descriptors left.
- Raise the limit of open files on the development machine, and find the origin of the small dataspaces.
- Try the desktop on a real display, including the Super key.
- Measure the time of a call and the memory of a window in the guest with the same programs.
- Decide whether to offer the changes in `base-linux` to the Genode project.

### Related notes

- [[ARTICLE - GENODE-063 - Building a low-memory Blink desktop on Genode]] describes the build whose programs run here without a change.
- [[ARTICLE - GENODE-061 - Reducing private memory in independent Blink windows on Genode]] explains the page allocator and the codec tables.
- [[ARTICLE - GENODE-057 - Reading page activity and allocating sparse memory on base-hw]] covers page faults on the other kernel.
- [[ARTICLE - GENODE-030 - Running independent JavaScript applications on Sculpt with Genode init, V8 and Blink]] explains the manager, the workers and the packages.
- [[PROJECT REPORT - GENODE-060 - A tiling desktop on Sculpt and the input its windows were missing - A Technical Deep Dive]] describes the shell and the widgets in the pictures.
