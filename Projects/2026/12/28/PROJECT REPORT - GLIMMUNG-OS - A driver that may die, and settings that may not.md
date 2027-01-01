---
title: "GLIMMUNG-OS - User-space drivers, IOMMU and persistent settings"
aliases: ["A driver that may die, and settings that may not", "Glimmung OS drivers", "USB driver behind an IOMMU", "Settings that survive"]
tags: [project, operating-systems, glimmung, drivers, iommu, sqlite, smp]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T16:49-05:00
commit: eb10f9d
code: https://github.com/go-go-golems/glimmung-os/tree/eb10f9d
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: f1f1c34d-855b-4a38-9697-7c1aa0d7b09b
---

# User-space drivers, IOMMU and persistent settings

A small service in JavaScript has a goal that a person can set:

```js
service('heater')
  .state({ now: 15 })
  .state({ goal: 50 }, { until: 'changed' })
  .call('set', { takes: { goal: 'number' }, returns: 'number',
                 run: ({ state, goal }) => (state.goal = goal) })
```

Somebody installs it over the network and sets the goal. As soon as the answer is there, the machine loses its power:

```text
$ tools/glim service heater heater.js
heater: version 1 serves
$ tools/glim js 'const h = await use("heater"); await h.set(63)'
63
        ... no power, power again ...
$ tools/glim js 'const h = await use("heater"); await h.look()'
{"now":15,"goal":63}
```

The service is there again. The goal is 63. `now` is 15 again, because nothing in its description says that it should be kept.

On its way to the memory card, the number 63 went through a USB driver. In this system the driver is an ordinary program. It can crash, and in one of our tests it ended every 700 milliseconds in the middle of its work. During 25 seconds it ended 35 times. A client that asked for the same text again and again got 2,685 right answers and no wrong one. Two of its connections broke without an answer.

This report is about these two promises, and about what the hardware has to confirm before anybody may give them.

> [!summary]
> - A driver outside of the kernel is only safe if the *device* is limited, too. A second set of page tables, in a unit called IOMMU, does that.
> - When a driver ends, the order counts: the device stops, the unit confirms that nothing is on its way, and only then does the memory go to somebody else.
> - While the store works, a call that changes a setting is answered after the change is safe on the card. That takes about 3 ms. Other calls take a tenth of a millisecond, as before. Without a card, calls are answered as well, and the list of services says that nothing is kept.
> - Every test in the simulator was good while the code would have refused every driver on the laptop. A register value in an old log showed it.
> - Everything ran in a simulated computer (QEMU 8.2.2 with KVM). Nothing has run on the laptop yet.

## Who is there

Glimmung OS is an operating system that we write for one laptop. Its kernel, the **nucleus**, runs programs in memory of their own and carries messages between them. The first program, **init**, starts all others and starts them again when they fail. **http** answers a developer on another computer. Each service in JavaScript is a process of its own. The [[PROJECT REPORT - GLIMMUNG-OS - Changing a service while others use it|report before this one]] tells how services are replaced.

Until now the machine had a network only when a second kernel for development, the *monitor*, was running and drove the USB controller. Two programs are new:

```mermaid
flowchart LR
    H[http] <-->|frames| U[usb<br/>the driver]
    S[store<br/>SQLite] <-->|blocks| U
    U <-->|registers| C[USB controller]
    C --- A[network adapter]
    C --- K[memory card]
    I[init] -->|keep, install| S
    J[js: heater] -->|keep| I
```

- **usb** drives the controller. A network adapter and a card reader hang on it.
- **store** keeps settings and installed services in an SQLite database on the card.

The arrows with *frames* and *blocks* are pages that two programs share. `init` has made them, and they never go away.

## Why a driver is dangerous even as a program

A driver tells its controller: "Write the next frame to this address." The controller does so later, by itself. This is called **direct memory access**, DMA.

The page tables that keep programs apart belong to the processor. The controller does not use them. A wrong address in a driver, and the controller writes into the kernel, although the driver itself could never write there.

It is worse when the driver ends. The kernel takes its pages back and gives them to the next program. The controller still has the old addresses. When the next frame arrives, it is written into the memory of somebody who has nothing to do with it. Nobody gets an error, and the damage is noticed much later in another place.

PCs have a unit for this, the **IOMMU**. It stands between the devices and the memory, and translates every address of a device with tables that belong to this device. An address without an entry is refused.

```text
 processor  -- page tables of the program --+
                                            +--> memory
 controller -- page tables of the device ---+
```

The nucleus begins with an empty table for each device. A driver calls `device_memory(device, address, bytes)`. The nucleus takes new pages of 4096 bytes and puts each of them into both sets of tables, **at the same address**. A driver usually has to compute for every pointer which address the device needs. Here it writes its own pointer into the command, and it is right.

A test makes the driver give the controller addresses from 256 MiB on, which belong to others. The log says:

```text
nucleus: device 02.0 was refused the address 10002000
```

The driver has no network then, and nobody else notices.

## The end of a driver

When a program ends, its pages go back at once. For a driver, the nucleus does three steps before:

```mermaid
sequenceDiagram
    participant N as nucleus
    participant D as device
    participant U as IOMMU
    participant M as free memory
    N->>D: start no new accesses
    N->>N: remove the device's tables
    N->>U: forget them, and finish what has begun
    U-->>N: done (written into memory)
    N->>M: now the pages are free
```

1. **The device may start nothing new.** One bit in its PCI registers, "bus master", takes this right away.
2. **The unit forgets the tables.** It remembers parts of them, as a processor does. The nucleus gives it an order to forget, and to finish all accesses that have begun. Behind it goes a second order: write this number into memory. When the number is there, both are done.
3. **Only then** do the pages go back.

What if the number never comes? Then the pages are never given back, a line in the log says how many, and nobody gets this device again. It would be easy to wait for a while and go on. But a time that has passed says nothing about what a device still does.

The next driver begins by resetting the controller. The frames that were on their way are lost, and TCP sends them again. The ring of frames that `http` and `usb` share still has its counters, so the new driver goes on where the last one stopped.

## When is a setting safe?

The promise is: while the store works, a change of a setting survives a loss of power as soon as the call has been answered. The way of the number 63:

```mermaid
sequenceDiagram
    participant C as client
    participant H as heater
    participant I as init
    participant S as store
    participant U as usb and card
    C->>H: set(63)
    H->>H: state.goal = 63
    H->>I: keep {"goal":63}
    I->>S: keep heater {"goal":63}
    S->>U: write blocks, flush
    U-->>S: safe
    S-->>I: +
    I-->>H: +
    H-->>C: 63
```

Three decisions are in this picture.

**The answer comes last.** The service's function has long returned when the client gets its 63. In between, the host, which is the part of the JavaScript program that we have written, compares all settings with what it has sent last. If nothing has changed since then, it only waits until that last one is safe, if it is not yet, and answers.

**`init` adds the name.** The heater says only "keep this". It does not say who it is. `init` knows which process the message came from, writes `heater` in front, and passes it on. So no service can write into the settings of another one, and no check is needed that somebody could forget.

**The store ends after any error.** If a write fails or the card is gone, it does not try to repair its state. It ends, and `init` starts it again. What is safe is on the card, and a new process reads it from there. So there is one path, the beginning, and it is used at every start.

What happens to a change that was on its way when the store ended? The host learns that it failed. It forgets that it has sent it, and the call is answered. So for this moment the promise does not hold, and the list of services says so: `init` marks the store as away as soon as it hears of its end. When the store is back, usually within a second if the card is there, `init` sends each service its settings from the card. The host compares, finds that its own value is newer, and sends it again. A test takes the card out, changes a setting twice, puts the card back, cuts the power, and finds the last value.

We could also have refused the call. But then a heater without a card could not be set at all. A person can see in the list whether settings are kept. That is a decision and not a law. Whoever needs the other answer has to ask for the list.

What it costs, as the mean of 300 calls:

| Call | driver is `usb` | driver is the monitor |
|---|---|---|
| changes no setting | 0.10 ms | 0.07 ms |
| sets the value that it has | 0.13 ms | 0.07 ms |
| changes a setting | 2.7 to 3.5 ms | 1.1 to 1.3 ms |

The simulated card is a file on a fast disk. A real card will take longer to say that something is safe.

### A card that comes late

`http` must not wait for a card. So the machine starts with the services that are in its bundle, and the store opens whenever a card is ready. That can be a second later, or never. Then two values exist for the same setting, and one has to win.

The rule is short: *what somebody has changed since the start is newer than the card; everything else comes from the card.* The first version compared the value with the one at the start. That is wrong in one case. Somebody changes the goal from 50 to 60, and back to 50 while the card is out. The value is the same as at the start, so the card would win, and it says 60. Now the host notes for each setting *that* it was changed.

Installed services follow the same rule. A version from the store takes the place of the one in the bundle, unless somebody has installed a newer one meanwhile. That one is then written to the store.

Without a card everything works, and the list of services says "nothing is kept".

## Where we were wrong

**The simulator agreed with us, and the laptop would not have.** IOMMUs differ in how deep their tables are. The nucleus asked for tables with three levels, because the simulated unit has them unless one asks for more, and every test was good. Before the commit I looked up what the laptop's own unit says about itself. The project before this one had printed it at each start: `cap d2008c40660462`. Bits 9 and 10 of this number stand for three and for four levels. On the laptop only bit 10 is set. Each driver would have been refused with "the unit is of a kind that we do not know". Now four levels are used where they exist. The simulated unit can be told to have four (`aw-bits=48`), and both kinds are tested.

The simulator can only show that the code fits the simulator's idea of the hardware. One line in the log of the real machine was worth more here than another hundred runs.

**We forgot who else has a device.** With the monitor running, the monitor drives the USB controller. The first nucleus that switches the IOMMU on would have cut it off. And when the monitor replaces a crashed nucleus, the new one finds the unit switched on, with tables in memory that is about to be used for something else. Neither case was in the plan. Now the monitor's devices pass, and a new nucleus first makes all other devices quiet, then switches the unit off, and then begins.

**A slow test looked like a deadlock.** The nucleus now runs programs on several processors behind one lock. In the first complete test run one test with four processors printed nothing for 20 seconds, and so did four repeats. A deadlock behind a new lock is easy to believe. But the computer was very busy at that moment. On another computer with free processors, 24 of 24 runs were good, in 3 seconds each. When we allowed the four simulated processors only one real one, the runs took 18 seconds, and one did not finish in time. While a processor that holds the lock is not running, the others wait for it and use up the time that it needs. More real processors would not cure a deadlock. They cured this.

**The other computer found a real mistake.** Its processor is from AMD, ours is from Intel. The monitor stops a nucleus with an interrupt that cannot be switched off, an NMI. Until the processor executes the instruction IRET, it keeps further NMIs back. If the monitor replaces a nucleus while it is stopped, that instruction never comes. In the simulator on the AMD computer the new nucleus could not be stopped any more, although its processor had been started anew. On ours it could. The nucleus now executes an IRET when a processor begins.

## What this does not show

- **The laptop.** Its controller, adapter, card and IOMMU have not run with this code.
- **A real loss of power.** The test ends the simulator without a warning. What the simulator had already given to our own computer survives that. Another test cuts the power inside of the file layer, with torn and reordered blocks. It has done so 5,000 times without losing a change.
- **Interrupts of a hostile device.** A device causes an interrupt by writing to an address from FEE00000 on. The unit does not look into its tables for these. A driver can therefore make its controller cause any interrupt in the nucleus. A second function of the unit, *interrupt remapping*, closes this. *(Added on the same day: it is built now. [[PROJECT REPORT - GLIMMUNG-OS - An interrupt is a write to memory|The next report]] is about it.)*
- **A battery.** The driver has no interrupt yet. It looks once every millisecond whether there is something to do, and every 50 microseconds while something moves. That works, and wakes a processor a thousand times each second. *(Added: it has one now, and wakes 3 times a second.)*

## If we began again

We would keep the same address for driver and device. It removed a whole class of mistakes, and the USB code of the monitor could be used without a change in its logic. We would keep the store that ends after an error.

We would read the registers of the real hardware *before* writing the plan. The log had been there for days. And we would write down for each piece of hardware who else uses it, at a start, in a crash, and in a replacement. Both forgotten cases were of this kind.

What will still be useful in five years: memory that a device has used is free when *the hardware* has confirmed it, and neither a timer nor the end of a program can stand in for that. You can test this in any system. End a driver many times while data is moving, let another program use the pages at once, and check every byte that it reads.

## Try it

```sh
tools/build.sh
tools/make-card out/card-disk.img
DISK=out/card-disk.img KEEP=1 WAIT=600 tools/qemu.sh network=on &
tools/glim service heater tests/heater.js
tools/glim js 'const h = await use("heater"); await h.set(63)'
```

End the simulator with `kill`, start it again with the third line, and ask with `await h.look()`. You should see 63. Then look at a machine whose driver keeps ending:

```sh
KEEP=1 WAIT=600 tools/qemu.sh network=on usb=short &
tools/glim services          # again and again
```

It answers, sometimes late, and the log shows a new "the USB driver has ended" every 700 milliseconds. This does not show whether a real controller obeys as quickly when it is told to stop. That is a question for the laptop.

## Where to read on

- `nucleus/device/iommu.c` and `device.c`: the tables, and the end of a driver
- `services/usb/main.c`: the driver as a program; the files in `lib/usb/` are shared with the monitor
- `services/store/main.c`: the store, with all of its SQL
- `js/host.js`, the functions `keep` and `take`
- `tests/keeps.py` and `tests/driver-ends.py`: the two promises as tests
- The guide and the diary of the ticket GLIM-DEVICES in `ttmp/2026/12/28/`
