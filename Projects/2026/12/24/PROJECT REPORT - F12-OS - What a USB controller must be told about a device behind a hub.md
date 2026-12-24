---
title: "F12-OS: What a USB controller must be told about a device behind a hub"
aliases:
  - F12-OS USB hub support
  - USB hubs in a small kernel
tags:
  - project
  - operating-systems
  - usb
  - xhci
  - drivers
  - testing
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a USB controller must be told about a device behind a hub

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. While a kernel runs on the laptop, it should send its log to a second computer over a USB Ethernet adapter. On the first run on the real machine, no log arrived. The adapter was plugged into a USB hub, and the kernel only searched the sockets of the laptop itself.

This report explains what it took to search behind the hub. Finding a device there is not difficult: the hub answers questions about its ports. The harder part is that the USB controller, the hardware that carries out every transfer, has to be told where each device is, in a format that allows small mistakes with large effects. The harder part still is to know whether it was told correctly, because the usual simulator does not check.

> [!summary]
> - A device behind hubs is described to the controller by a root port, a *route string* with one hexadecimal digit for each hub, and, for slow devices, the hub that translates between speeds.
> - The hub itself must also be declared: the controller does not learn from a device's descriptors that it is a hub.
> - The simulator accepted almost everything. Of 34 mistakes put into the driver on purpose, a full simulator run noticed 3.
> - A test that runs the same driver against a strict model of a controller noticed all 34. It also found a real fault: a flag left over from one attempt was taken for the success of the next.
> - On the laptop, the kernel found the adapter on its first try, but not where it was expected. The log then arrived out of order, and on the next run without its last line.
> - A run that passed every check was followed by one that found no adapter. Its connection was still being set up, and the driver had read "not yet" as "nothing". The strict model had not caught this, because it did not know that state either.
> - Only repeated runs showed the remaining faults. Of the first 14 runs, six passed every check. In three, the log had reached the receiving computer, which then discarded part of it.
> - With all corrections in place, the next eight runs passed, one after the other.

**Status.** The kernel has made 22 ordinary runs on the laptop, 21 of them with hub support. Of the first 14, six passed every check, and five different reasons made the others fail (sections 7 to 9). Runs 15 to 22, with all corrections, passed without exception (section 9.7). One correction has still not been needed there: the warm reset for a failed link has run only against the model. The code is in a private repository; short excerpts are shown here. All measurements come from one laptop and one desktop computer, on one day.

## 1. A log that has to leave the machine

A kernel that fails usually cannot tell anyone. There is no operating system beneath it that would keep a file, and a hang leaves only the last picture on the screen. The development loop of this project therefore makes two copies of the log.

- The **saved log** is written into variables of the laptop's firmware near the end of a run. After the reset, Linux starts on the laptop and reads it back. This copy exists only if the kernel reached the point of saving.
- The **live log** is sent line by line while the kernel runs, one UDP packet for each line. Its last line is the last thing that happened before a hang.

One command on the development computer builds the kernel, copies it to the laptop, restarts the laptop into it, listens for the live log, waits for Linux to return, and compares the two copies. This takes about 50 seconds. A timer in the laptop's chipset resets the machine if the kernel stops responding, so that a failed run costs a minute and not a visit to the power button. This is how it was meant to work. A later test showed that the timer does not run on this laptop, which is the subject of [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]].

```mermaid
flowchart LR
    D[Development<br/>computer] -- "kernel, by ssh" --> L[Laptop<br/>under Linux]
    L -- "restart, once" --> K[Laptop<br/>under our kernel]
    K -- "live log, UDP" --> D
    K -- "saved log" --> V[(firmware<br/>variables)]
    V -- "after the reset" --> L2[Laptop<br/>under Linux]
    L2 -- "saved log, by ssh" --> D
```

The live log needs a network. The laptop has no Ethernet socket, and a driver for its Wi-Fi hardware would be a project of its own. A USB Ethernet adapter is much simpler, because many adapters offer a standard protocol, CDC ECM, in addition to their own. The kernel already had a driver for it, and that driver had passed every simulated run.

On the laptop, the first run ended with these two lines about USB:

```text
05e3:0610, USB 2.10, high speed, 480 Mb/s, class 09 (hub)
no CDC Ethernet adapter on USB: the log stays on the screen and in the
UEFI variables
```

The kernel had found a hub, recognized it as one, and stopped, because it had no code for what comes next.

## 2. What USB looks like from the host

### 2.1 A tree in which only the root speaks first

USB connects one **host**, the computer, to many **devices**. The connections form a tree. The host's own ports are the **root ports**. A **hub** is a device with further ports. Up to five hubs may follow one another.

```text
 USB controller
   |
   +-- root port 5 --- hub A
   |                    |
   |                    +-- port 1 --- keyboard
   |                    +-- port 2 --- hub B
   |                                    |
   |                                    +-- port 4 --- Ethernet adapter
   +-- root port 6 --- (empty)
```

A device never starts a conversation. It answers when it is addressed. This has a direct consequence for a kernel: if nobody asks the hub, nobody learns that something is plugged into it.

Devices run at different speeds: low (1.5 Mb/s), full (12 Mb/s), high (480 Mb/s) and SuperSpeed (5 Gb/s). The first three share a pair of wires. SuperSpeed has its own wires in the same cable, and this changes the tree. A USB 3 hub is electrically two hubs in one case, one on the old wires and one on the new. The controller shows them on two different root ports, and a device behind the hub appears on one of the two sides. The laptop's hub is of this kind. Where to look for the adapter was therefore a real question, and section 7 shows that I answered it wrongly.

### 2.2 Asking a device a question

Every device accepts requests on its **endpoint 0**. A request, called a control transfer, begins with eight bytes: the kind of request, its number, two arguments and the length of the data that follows. In this kernel it is one function call:

```c
/* the device descriptor: its first 18 bytes */
usb_control(d, 0x80, 6, 0x0100, 0, 18, &got);
```

The answer to this request is a **descriptor**, a small record in which the device says what it is. It contains the vendor, the product and a class number. Class 9 is a hub.

The function returns 0 if the device did what was asked. Otherwise it returns a code. Two codes will matter later: the device *refused* the request, or *nothing answered* within one second.

## 3. What the controller remembers

The kernel does not send bits over the wire. It describes the work in memory, and the **controller** carries it out. The laptop's controllers follow the xHCI specification, as those of nearly all current computers do.

Because the controller schedules all traffic, it needs its own record of every device. The record is called a **slot**. The kernel asks for a slot, receives its number, and then describes the device. The first part of this description, the **slot context**, says where the device is:

| Word | Bits | Field |
|---:|---|---|
| 0 | 0–19 | Route string: the path through the hubs |
| 0 | 20–23 | Speed |
| 0 | 26 | This device is a hub |
| 1 | 16–23 | Root port at which the path begins |
| 1 | 24–31 | Number of ports, if this device is a hub |
| 2 | 0–7 | Slot of the translating hub |
| 2 | 8–15 | Port of the translating hub |
| 2 | 16–17 | Think time, for a high-speed hub |

The kernel never writes into the controller's copy of this record. It fills a second copy, the *input context*, and gives a command. The controller checks the input and takes it over. I compared these positions with the definitions in Linux 6.8 before using them, because a wrong bit here does not look like a wrong bit. It looks like a broken device.

### 3.1 The route string

The **route string** has one digit of four bits for each hub on the way. The digit is the number of the port to take. The digit for the hub nearest the root is the lowest.

In the tree of section 2.1, the simulator's log shows these values:

| Device | Path | Route string |
|---|---|---|
| Hub A | root port 5 | `00000` |
| Keyboard | port 1 of hub A | `00001` |
| Hub B | port 2 of hub A | `00002` |
| Adapter | port 2 of hub A, port 4 of hub B | `00042` |

Read `00042` from the right: port 2 at the first hub, then port 4 at the second. The rule for a child follows from this, with `depth` as the number of hubs above the parent:

```text
child.route = parent.route | port << (4 * parent.depth)
child.root_port = parent.root_port
```

The second line is easy to get wrong. The root port of the adapter is 5, the port at which the whole branch begins, and not 4, the port it is plugged into.

### 3.2 A slow device behind a fast hub

A high-speed hub exchanges data with the controller at 480 Mb/s even when a slow keyboard is plugged into it. It accepts a request at high speed, repeats it to the keyboard at 1.5 Mb/s, and keeps the answer until the controller collects it. The part of the hub that does this is the **transaction translator**.

The controller has to divide these exchanges into two steps, so it must know which hub translates, and at which of its ports. This is needed for a low-speed or full-speed device with a high-speed hub somewhere above it. "Somewhere above" is the important part:

```text
 root port 2
   hub A, high speed, slot 1        route 00000
     port 6: hub B, full speed      route 00006   translated by slot 1, port 6
       port 3: mouse, low speed     route 00036   translated by slot 1, port 6
```

The mouse is plugged into hub B, but hub B is slow itself and translates nothing. The translating hub is A, and its port is 6, the one that leads to hub B. The mouse therefore takes both values from hub B's own record. All of this fits into one function that needs no hardware, `place()`:

```c
d->port = up->port;                 /* one root port for the whole branch */
d->depth = up->depth + 1;
d->route = up->route | (port < 15 ? port : 15) << (4 * up->depth);
if (up->speed == 3 && d->speed < 3) {
    d->tt_slot = up->slot;          /* the hub above translates */
    d->tt_port = port;
} else if (d->speed < 3) {
    d->tt_slot = up->tt_slot;       /* or whoever translates for it */
    d->tt_port = up->tt_port;
}
```

The numbers for the speeds are the controller's own: 1 is full speed, 2 is low speed, 3 is high speed. Although 2 is slower than 1, `speed < 3` still means "slower than high speed".

## 4. Going through a hub

With the record understood, the search itself is short. Finding a device on a root port and finding one on a hub's port have the same steps. They differ in how the port is reached:

| Step | Root port | Port of a hub |
|---|---|---|
| Is something there? | Read a register of the controller | Ask the hub for the port's status |
| Reset the port | Write a bit in that register | Ask the hub to do it |
| Place in the tree | Root port, route 0 | From `place()` |
| Address the device, read its descriptors | `address()` | `address()` |

The last row is why the change stayed small. One function, `address()`, serves both cases and receives the hub above as an argument, or nothing. The hub's part is this:

```text
hub(h, room):
    stop if five hubs are already in a row
    configure h
    if h is SuperSpeed: tell it its depth
    ask h for its number of ports and its characteristics
    tell the controller: slot h.slot is a hub with that many ports
    ask h to turn on the power of each port
    wait until the set of connected ports stays the same for 300 ms
    for each port with a device:
        stop if there is no room for another
        ask h to reset the port, and wait for the end of the reset
        address(child, above = h, port, speed)
        if the child is a hub: hub(child, the room that is left)
```

### 4.1 Declaring the hub

The fifth step surprises at first. The controller has just carried the descriptor that says "class 9, a hub". But it only transports descriptors and does not read them. The hub bit and the number of ports are set by a second command, after the kernel has understood what the device is. Section 5 returns to this step, because nothing in the simulator depends on it.

### 4.2 How long to wait

A device does not appear at the moment its port gets power. USB asks the host to wait until a connection has been stable for 100 ms. That is not enough for an adapter that first tries the SuperSpeed wires and appears on the old ones only when that fails, and I did not know how long this takes.

The driver reads all ports every 25 ms and goes on when nothing has changed for 300 ms, or after two seconds in any case. It prints the time it took. An empty hub costs 300 ms, a late device has a chance, and the first run on real hardware shows whether the number was reasonable. On the laptop, the two halves of the hub settled in 311 and 310 ms. Nothing changed after the first look, and I concluded that the wait was longer than necessary for this hub. Section 9 shows that this conclusion was wrong, and that the rule itself had a gap.

### 4.3 Every wait has an end

A hub or a device can stop answering at any point. The search must then go on without it, for two reasons. Another device may still be the adapter. And the timer that resets a hung laptop is not restarted during the search, so the whole search has to fit into its 60 seconds.

Each wait therefore has a limit and prints a line when the limit is reached. One case needed more thought. A hub that has died costs one second for each request, because that is how long the driver waits for an answer. Turning on the power of 15 ports one by one would take 15 seconds. But a hub may also *refuse* this request without harm, if it cannot switch its power at all. The driver must tell the two apart: after a refusal it continues, and after silence it leaves the hub. In the tests of section 6, a hub with four ports that falls silent at the worst possible moment costs 4.6 seconds.

A failed device also has to give its slot back. The driver reuses the memory of a failed device for the next one. If the old slot remained active, a late message about the failed device would be credited to its successor.

## 5. How little the simulator notices

The kernel runs in QEMU, which simulates a complete computer, including a USB controller and a hub. The adapter was found behind one hub and behind two on the first attempt. It would have been easy to stop there.

Before trusting this result, I removed the step of section 4.1. The controller was then never told that any device is a hub. The run passed as before, with every check satisfied. QEMU finds the device by its route string and does not ask whether the hubs on the way were declared.

There is a second limit. QEMU's hub runs at full speed. The laptop's hub runs at high speed on one side and at SuperSpeed on the other. No simulated run therefore uses the translator fields, reads the high-speed bit of a port, or takes the path for SuperSpeed hubs.

One removed step is an example, not a measurement. For this report I made it one. Section 6 describes a list of 34 mistakes, each a plausible error in the driver. Each broken driver was built into a complete kernel and run in the simulator, with two hubs, a keyboard and the adapter. The run was then judged by the same checks as always.

| Judge | Mistakes noticed |
|---|---:|
| Complete run in the simulator | 3 of 34 |
| Strict model, section 6 | 34 of 34 |

The three were a route string shifted by one digit, a route string without the upper hubs, and the wrong root port. In all three, the adapter becomes unreachable. This is what the simulator can judge: whether the adapter was found, on the one path that the simulated machine contains. The others concern hubs it does not have, fields it does not read, rules it does not enforce, and devices that fail, which its devices do not do.

This is no fault of QEMU, which is made to run correct software and not to examine it. But it means that a passing run says less than it seems to.

## 6. A model that refuses

A run on the laptop is the real test, but it restarts someone's computer, takes a minute, and shows only the hub that happens to be there. A test was needed that is strict, fast, and can contain any tree.

### 6.1 The same driver, other hardware

The test is an ordinary Linux program. It does not contain a copy of the driver or a simplified version. It includes the kernel's source file and replaces the few functions through which the driver touches the machine:

```c
#define rdtsc model_rdtsc
#define pause nothing
#include "../kernel/xhci18.c"
```

`rdtsc` reads the processor's clock. It is the key to the method. The driver waits for hardware in only one way: it looks at the clock, looks at memory, and repeats. So each look at the clock can be used to let the simulated hardware do one step:

```c
static u64 model_rdtsc(void) {
    now_us += 20;
    step();          /* the controller works for 20 microseconds */
    return now_us;
}
```

Time in the model passes only when the driver looks at the clock. A timeout of one second is 50,000 calls and is over in a fraction of a real second. No threads are needed, and every run is exactly repeatable. This makes it possible to test all the waits of section 4.3, including the ones that end in failure.

Behind `step()` is a small controller. It reads the driver's commands from memory, passes requests to a tree of model devices, and writes back results in the format of the real one.

### 6.2 The rules

What makes the model useful is what it refuses. When the driver asks to address a device, the model follows the route string through its own tree and checks each step:

- There must be a device on the given root port.
- Each hub on the way must have been declared as a hub, with its true number of ports.
- A SuperSpeed hub must have been told its depth.
- The device at the end must have the stated speed. It must be waiting for an address, and its rest after the reset must be over.
- If a high-speed hub translates for it, slot and port must name exactly that hub and that port.

The test then compares the result with the tree: exactly the expected devices, in the expected order, with no slot left over, within a time limit. There are 25 such checks. One uses 2,000 random trees of up to eight devices. Another lets a hub fall silent after its first request, then after its second, and so on through the entire conversation. A device on another port must be found every time. All of it takes about five seconds.

### 6.3 Testing the test

Once the test itself worked, the driver passed all of its checks. That result is ambiguous: the driver may be right, or the test may be unable to fail. A list of deliberate mistakes decides between the two. A script makes one change to a copy of the driver, runs the test, and expects it to fail. Then it makes the next change.

| Mistake | How it showed |
|---|---|
| The hub's port is used as the root port | Fewer devices than expected |
| The translator is not inherited | The mouse of section 3.2 is refused |
| The hub is never declared | Everything behind it is refused |
| The search starts after 100 ms without change, not 300 | A late device is missed |
| No limit on the wait for a reset | The test never ends |
| No check for remaining room | The program crashes |
| A failed device keeps its slot | One slot too many in use |

These are 7 of the 34. The test noticed all of them.

### 6.4 The fault that nobody had put there

One check failed without a deliberate mistake. It examines a second attempt. If no adapter is found, the kernel waits a second and looks again at the root ports where it has found no device. In the test, one port fails to finish its reset in time on the first look and works normally on the second. The driver skipped it on the second look too.

The cause is a flag. When a port has finished its reset, the controller sets a bit in the port's register, and the bit stays set until the driver clears it.

```text
 first look     driver starts the reset
                driver waits 200 ms, gives up
                                              the reset finishes: flag = 1
 second look    driver starts another reset
                driver reads the flag: 1      (from the first reset)
                driver goes on at once; the port is still in its reset
                port not enabled: skipped
```

The flag does not say *which* reset has finished. The driver assumed that it was its own, which is true on a first attempt and only then. The same fault existed for the ports of hubs. The correction is to clear the flag before starting a reset. Two checks now cover it, and leaving out either correction is among the 34 mistakes.

This fault would have been hard to find on the laptop. It would have appeared rarely, with a slow device, as a port that did not work for no visible reason. The laptop did show that such flags occur: when the driver first asked the real hub about the adapter's port, the "reset finished" flag was already set, although the driver had not reset anything. In that case it did no harm, because a SuperSpeed port that is already enabled needs no reset.

## 7. The laptop, and a wrong prediction

Before the run I had written down what I expected. Linux on the same laptop uses the adapter through the SuperSpeed half of the hub. In the first run, our kernel had seen nothing at all on that controller. A USB 3 device without a SuperSpeed connection should appear on the old wires, so I expected it behind the high-speed half.

The log showed something else. It is shortened here:

```text
xhci0: port 4: connected, enabled, link U0, SuperSpeed, 5 Gb/s
usb 0-4: 05e3:0626, SuperSpeed, 5 Gb/s, class 09 (hub); slot 1
usb 0-4: hub: 4 ports; its ports settled in 311 ms
usb 0-4: port 1: status 0203, change 0030: connected
usb 0-4.1: 0bda:8153, SuperSpeed, 5 Gb/s; slot 2
usb 0-4.1: behind 1 hub: root port 4, route string 00001
cdc: 0bda:8153 configuration 1 (value 2): a CDC Ethernet (ECM) function
```

Controller 0, which had been empty the first time, now showed the hub on its port 4. The adapter was behind port 1 of that hub, at 5 Gb/s, with the route string `00001`. The high-speed half was present on the other controller, with four empty ports.

The run succeeded because the code for SuperSpeed hubs had been written although the prediction said that it would not be needed. That code had never run in the simulator, which has no such hub. Only the model had exercised it: the depth request, the different descriptor, the different meaning of the status bits, and the ports that need no reset. It worked on real hardware on its first run.

Why did controller 0 see devices this time? The new kernel starts both controllers before it searches the first, so the connections had more time to come up. This agrees with the observation: the first run remains the only one in which the hub was missing. But it does not prove the reason. The experiment that would is to go back to the short wait and see the devices disappear, and it has not been done.

## 8. What the live log lost on the way

### 8.1 The order of the lines

One check failed on this run. Every line of the saved log must also be in the live log, in the same order. All of them were there. The order was wrong.

![](_assets/usb-hub-arrival-order.png)
*Each point is one packet of the run: when it arrived, and which line it carried. If nothing had been overtaken, all points would lie on one rising line.*

When the network comes up, the kernel first sends everything it has printed since the start, at full speed. The figure shows that this burst arrived as two streams. Lines 224 to 277 arrived mixed with lines 1 to 56, long before line 223. Within each stream, the order is perfect.

The kernel's own code limits where this can have happened. It has eight buffers for outgoing packets. When all are in use, it waits until the controller reports that one has been sent. Line 1 must therefore have left the kernel long before line 224 was handed over. The order was changed later, in the adapter or somewhere in the network. To narrow this down further, I sent six bursts of 300 packets from Linux on the laptop, through the same adapter to the same computer. All 1,800 arrived in order. So the place is unknown, and I can only say that it is not the kernel.

The correction does not depend on the cause. UDP does not promise to preserve order. The kernel has always numbered its lines for this reason. But the program that receives them used the numbers only to report missing lines, and wrote the lines to its file as they came. It now writes the file in the order of the numbers. The last line needed special care: it tells the receiver to stop, and it can overtake others too. The receiver now waits up to two seconds for lines that are still missing.

The next run on the laptop confirmed this. The order was wrong again, with 214 lines arriving late. The receiver put them in order, and the check passed.

### 8.2 The last line

In the same run, another check failed. The kernel's last line, which says "end of run", never arrived. Everything before it did.

The end of the kernel's run looked like this:

```c
pr("devloop: end of run: ...");
/* the last line has gone; now the controllers can stop */
netlog_stop();
for (int x = 0; x < nx; x++) xhci_stop(&xh[x]);
```

The comment is wrong. Printing a line puts a packet into a buffer and tells the controller that there is work. It does not wait for the packet to leave. For every other line this does not matter, because the kernel goes on running. After the last line, the next thing it does is to stop the controller. If the controller is quicker, the packet is sent. If not, it is lost.

This code is older than the hub support. The run before had the same code and did not lose the line, which is what one expects when two things compete. The simulator has never lost it in any run of this work.

The kernel now waits until the controller has reported every packet as sent, for at most 200 ms. It then gives the adapter another 50 ms, because "sent" here means that the adapter has the packet, not that it is on the cable. This is the most likely cause and not a proven one: a single packet can also be lost in the network. The simulator never showed the fault, so its approval says little here. On the laptop, "end of run" arrived in all nine later runs in which the network came up.

## 9. Not connected, or not connected yet

A lost packet can be a matter of luck, so one good run would not have shown that the last line now arrives. I ran the kernel three times in a row. The first run passed every check, the first ever to do so on the laptop. The second found no adapter at all. The third passed again.

Stopping after the first run would have been easy, and the work would have been declared finished with a fault in it.

### 9.1 What the port had said

The hub was found in the failed run too. The driver asked it about its four ports, as always, and printed the answers. Compare the same port in a good and in the failed run, together with a port that is really empty:

| Port | Status | Connected (bit 0) | Link state (bits 5–8) |
|---|---|---|---|
| The adapter's, in a good run | `0203` | yes | 0, U0: working |
| The adapter's, in the failed run | `02e0` | no | 7, Polling: being set up |
| An empty one | `02a0` | no | 5, RxDetect: nobody there |

On the old wires, a port is either connected or not. On the SuperSpeed wires, two ends first have to agree on how to talk to each other. This is called *training*, and until it is complete, the port does not count as connected. The hub reports the difference. In the failed run it said, in effect, that something was there and not ready. The driver looked at bit 0 only and printed "nothing connected".

Linux has a rule for this case. When it starts a hub, `hub_activate()` in `drivers/usb/core/hub.c` allows extra time if a SuperSpeed port is in the state Polling, with a comment that the link will become usable by itself when the training is complete. I had taken my waiting times from that file and had missed the rule.

### 9.2 Two decisions that missed it

The driver has two provisions for slow devices, and this one passed through both.

The first is the wait of section 4.2. It ends when the set of connected ports has not changed for 300 ms. A port that is training is not connected, before and after each look. The set was empty and stayed empty, so the driver found it perfectly settled. The rule measured the absence of change, but the question was whether a change was still coming.

The second is the second look. It searched only the root ports, not hubs that had already been searched. The design guide gives the reason: slow devices behind a hub are covered by the wait. Each provision was right only if the other one worked.

### 9.3 Why the strict model did not notice

The model had a check with a late device, and the driver passed it. The device was 350 ms late, behind a high-speed hub, where a port really cannot say more than "connected" or "not". The model's SuperSpeed ports did not report their link state at all. I had not thought about training when I wrote the driver, and so I did not think about it when I wrote the model.

This is the limit named in section 11, in a concrete case. The list of deliberate mistakes shows whether the test notices errors in what the driver does. It cannot show what both the driver and the test leave out. Only the hardware could.

The laptop's failure then improved the model. Its ports now report their link state, and two new checks describe what happened: a link that trains for 900 ms, and devices that appear behind known hubs only at the second look. The old driver failed both. Only after that did I change the driver:

```c
/* a SuperSpeed port whose link is Polling has a device that is
 * not there yet */
if (h->speed >= 4 && (st >> 5 & 15) == 7) training = 1;
...
if (now != was || training) same = rdtsc();
```

A training port now keeps the wait going, for at most the two seconds that already limited it. The second look goes back to the hubs it knows. For this, each hub remembers which of its ports have been dealt with, so that no device is found twice. Three more mistakes joined the list, and the model noticed them.

### 9.4 Eight more runs

The new driver ran eight times in a row. All runs so far:

| Run | Lines received | Missing | The adapter's port | Result |
|---:|---:|---:|---|---|
| 1 | 0 | all | no hub seen; no hub support yet | failed |
| 2 | 296 | 0 | working | failed: order of the lines |
| 3 | 294 | 1 | working | failed: the last line |
| 4 | 296 | 0 | working | **passed** |
| 5 | 0 | all | `02e0`, Polling | failed: no adapter |
| 6 | 296 | 0 | working | **passed** |
| 7 | 0 | all | `02c0`, Inactive | failed: no adapter |
| 8 | 297 | 0 | working | **passed** |
| 9 | 297 | 0 | working | **passed** |
| 10 | 298 | 0 | working | **passed** |
| 11 | 261 | 38 | working | failed: missing lines |
| 12 | 298 | 0 | working | **passed** |
| 13 | 283 | 15 | working | failed: missing lines |
| 14 | 288 | 9 | working | failed: missing lines |

Four of the eight failed, for two new reasons.

### 9.5 A link that has given up

In run 7 the driver did wait for the training link, for 1.4 seconds. But the training did not succeed. The port ended with the status `02c0`: link state 6, *Inactive*. This state does not end by itself. The host has to send a *warm reset*, which starts the training from the beginning. An ordinary reset is signalled over a working link, and there is none here.

Linux decides this in a function whose name says what it does. This is the version of Linux 6.8, and the one of 7.3, which the laptop runs, is the same:

```c
static bool hub_port_warm_reset_required(struct usb_hub *hub, int port1,
        u16 portstatus)
{
    ...
    link_state = portstatus & USB_PORT_STAT_LINK_STATE;
    return link_state == USB_SS_PORT_LS_SS_INACTIVE
        || link_state == USB_SS_PORT_LS_COMP_MOD;
}
```

Our driver now asks the same question about every port of a SuperSpeed hub while it waits. It sends up to three warm resets and allows two more seconds after each. The model learned the two states first: one check has a link that only a warm reset repairs, and another has a link that nothing repairs, next to a device that must still be found.

Linux's own boot logs on the same laptop add something. In the last 14 boots that had this hub attached from the start, Linux found the hub at once in seven, and about half a second later in the other seven. The first run of our kernel had waited a tenth of a second and had seen no hub at all. This is the best explanation so far for that run, although no experiment has confirmed it.

### 9.6 Lines lost after they had arrived

In runs 11, 13 and 14 the adapter worked, and 38, 15 and 9 lines were missing. It would have been natural to look for the loss in the driver, the adapter or the cable. The place was the receiving computer.

A program that receives UDP packets does not take them from the network itself. The operating system puts each packet into a buffer, and the program fetches it from there. If the buffer is full, the system discards the packet and tells nobody, except by increasing a counter, `RcvbufErrors` in `/proc/net/snmp`. I had read this counter between runs:

| Interval | Increase of the counter, without my own tests | Lines missing |
|---|---:|---:|
| Over run 13 | 15 | 15 |
| Over run 14 | 9 | 9 |

For run 11 there is no reading from before the run. The counter covers all programs on that computer, so it cannot name the packets. But two exact agreements leave little doubt about where those lines were lost.

The reason is the first burst. When the network comes up, the kernel sends the whole log so far, about 300 packets. The buffer has room for 222. This is enough as long as the receiver keeps fetching, and it did in most runs. If it pauses for a moment, the rest is lost. An experiment confirms it: with the receiver stopped during a burst of 300 lines, the old version loses 78 of them each time.

Three changes now work together. The receiver asks for twice the buffer, which holds 444 packets, and loses none in the same experiment. It empties the buffer before it prints anything, and it reports what the system had to discard. The kernel pauses for 5 ms after every 32 lines of the burst.

### 9.7 Eight runs with every correction

The corrected kernel and receiver then ran eight times in a row, runs 15 to 22. All eight passed every check. The receiver got between 296 and 300 lines each time, and none was missing.

How much does this show? Before the corrections, four of eight runs had failed. If nothing had changed, eight passes in a row would have a probability of 0.5⁸, or about 0.4 %. So the corrections as a whole had an effect. The runs do not show that each of them works:

- **The larger buffer** and the pauses in the burst were in use every time, and no packet was discarded.
- **The warm reset** was never needed. The adapter's port was working at the first look in all eight runs. Whether the reset repairs a failed link on the real hub is still unknown.

A rare state cannot be confirmed by waiting for it in a few runs. The log prints the state of every port, so the first run in which a link fails again will show what the driver did about it.

## 10. What went wrong on the way

- **The first version of the test found no devices at all.** The model updated its ports when the driver looked at the clock, but the driver looks at the ports first. The fault was in the test, not in the driver.
- **A test ran against the wrong version.** I was dividing the finished code into separate commits. A script that should have removed the later parts failed, and the check after it passed, because it examined the unchanged code. The error message was visible above the passing result.
- **The test of the test could not compile.** All 24 broken drivers of its first version were reported as failures to build, because a header was missing. A script that counted every failure as "mistake noticed" would have reported success.
- **A list of mistakes was judged by a test that was failing.** One new check of the model had a wrong expectation, so the test failed with the correct driver too. The script counted this as "34 of 34 mistakes noticed". It now runs the unchanged driver first, and stops if that does not pass.
- **A first experiment did not reproduce the fault.** Sending 400 packets quickly to the old receiver lost none of them. Only when the receiver was stopped during the burst did the loss appear, and then every time.
- **An older test turned out to be broken.** A stand-in for the laptop, which tries the complete loop on one computer, refused to start unless it ran as the administrator. This was already so before this work. The stand-in now also replaces the command that checks this, and the loop passes.

## 11. Limits and open questions

- The model and the driver were written from the same understanding of the specifications. The model finds errors in the code, but not an error in that understanding, and not an omission that both share. Section 9 describes one.
- The high-speed path with a translator has never run on real hardware. The laptop's hub had only the SuperSpeed adapter behind it.
- The kernel searches once or twice at its start. A device that is plugged in later is not noticed.
- It is not known why the first run saw no devices on controller 0, where the packets change their order, or whether the adapter falls back to the old wires when it has to.
- The warm reset has not been needed on the laptop since it was added.
- The watchdog was tested later by a deliberate hang, and it does not work on this laptop: see [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]].

### 11.1 Working rules

1. Before trusting a passing run, remove a step that must matter, and see whether the run still passes.
2. A flag that says "finished" does not say what has finished. Clear it before starting the thing it will report.
3. Test second attempts. The hardware remembers the first one.
4. Distinguish a refusal from silence. They need different reactions and take different amounts of time.
5. Write the prediction down before the experiment, and support the outcome you do not expect if it is cheap to do so.
6. "Sent" often means "queued". Before stopping the hardware, wait for its report that the work is done.
7. If data is missing, ask the receiving side first whether it dropped any. The system keeps a counter.
8. "Nothing is there" and "nothing is there yet" are different answers. Find out whether the hardware distinguishes them before relying on a waiting time.
9. Repeat a passing run on real hardware before believing it.
10. When the real machine finds a fault that the test missed, teach the test first, see it fail, and then correct the code.

### 11.2 An order for building it again

1. Compute the place of a device from its parent, without touching hardware, and check it by hand for a tree of three levels.
2. Give the addressing function its parent, and confirm that nothing changes for devices on root ports.
3. Add the hub's requests, and run one hub in the simulator, then two.
4. Write the strict model, and break the driver on purpose until every mistake is noticed.
5. Only then use the real machine, with a log that shows the state of every port, and more than once.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/kernel/xhci18.c` | The driver: `place()`, `address()`, `hub()`, `hub_scan()`, `hub_settle()`, `xhci_enumerate()` |
| `book/kern/devloop/kernel/kmain.c` | Starting both controllers, and the second look |
| `book/kern/devloop/host/hubtest.c` | The model and its 25 checks |
| `book/kern/devloop/host/logsink.py` | The receiver of the live log |
| `ttmp/2026/12/24/F12-USB-HUB…/design-doc/` | The design guide, written before the implementation was finished |
| `ttmp/2026/12/24/F12-USB-HUB…/reference/` | The detailed diary |
| `ttmp/2026/12/24/F12-USB-HUB…/scripts/` | The simulator runs, the 34 mistakes, and both ways of judging them |
| `ttmp/2026/12/24/F12-USB-HUB…/sources/` | The comparison with Linux, and the results of both ways of judging the mistakes |
| `notes/hw-runs/` | The logs of all runs on the laptop, Linux's boot times, and the experiment with the receiver |

Specifications: *xHCI* 1.2, section 6.2.2 (slot context); *USB 2.0*, chapter 11 (hubs); *USB 3.2*, chapter 10 (SuperSpeed hubs). The field positions, request numbers and rules were compared with Linux 6.8:

- [`hub_port_warm_reset_required()`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/usb/core/hub.c#L2854-L2868), [`hub_activate()`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/usb/core/hub.c#L1188-L1197) with the rule for links in training, and [the waiting times](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/usb/core/hub.c#L128-L130), in `drivers/usb/core/hub.c`;
- [the slot context](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/drivers/usb/host/xhci.h#L609-L647), in `drivers/usb/host/xhci.h`;
- [the link states](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/include/uapi/linux/usb/ch11.h#L156-L167), in `include/uapi/linux/usb/ch11.h`.

The functions for waiting and for warm resets are unchanged in Linux 7.3, the version on the laptop. The changes that Ubuntu makes to Linux were not examined. `sources/01-linux.md` in the ticket lists every place and also what our driver does differently; a script beside it fetches the files and checks their hashes.

With this report:

- [usb-hub-arrival-order.txt](_assets/usb-hub-arrival-order.txt) holds the order in which the lines arrived.
- [usb-hub-figures.py](_assets/usb-hub-figures.py) draws the figure from it.

Related: [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]], about the program in which this code and its diary can be read.
