---
title: "F12-OS: What has to come back when a cable does"
aliases:
  - F12-OS hotplug
  - USB hotplug in a small kernel
tags:
  - project
  - operating-systems
  - usb
  - xhci
  - networking
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What has to come back when a cable does

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The newest of them, Glimmung, has a single connection to the world: a USB Ethernet adapter, built into a USB hub, in a USB-C socket of the laptop. New programs, the log, the tests and the web pages all go through it. Until 25 December 2026 one pulled plug ended all of that. The kernel went on running, but nobody could reach it, and only a restart helped.

This report explains what a kernel needs so that a device may go and come at any moment. It has three layers, and each has its own difficulty. The hardware reports a change, but in two different ways, and one of them falls silent for ever after a small mistake. The driver has to take a device apart in the right order, and to bring several new ones up without letting them disturb each other. Above the driver, the address, the connections, the log and the running programs have to survive the time without a device.

> [!summary]
> - A port has bits for its *status* and bits for what has *changed*. A hub repeats its report until the change bits are cleared. A socket of the controller itself reports once, and stays silent until **all** of them are clear.
> - After its reset a USB 2 device answers to address 0, and a hub repeats every packet to all enabled ports. So only one device at a time may be between its reset and its address. Our driver did not know this. Three pulls went well by luck, and the fourth lost two devices.
> - What was built on a device has to be divided: slots, rings and buffers die with it; the IP address, the TCP connections and the log must not.
> - A sender cannot know which of its last lines went into a dead cable. The receiver can, if the lines are numbered.
> - A program that needs a device is not broken when the device is missing. It waits. This is a state of its own.
> - On the laptop the hub was pulled out with the network in it. 3.6 seconds after it was put back the network was up, with the same address and no line of the log missing.

**Status.** Everything described here is built and passes its tests in the simulator and on models. On the laptop, four kinds of plug have been pulled by hand: the monitor's cable (it contains a USB hub), the card reader, the Ethernet cable and the whole hub. The charger was pulled out and put back once. The repair of section 5 has not run on the laptop yet, and two pauses of the kernel after a plug are not explained (section 10). The code is in a private repository; short excerpts are shown here. All measurements come from one laptop and one hub, on one morning.

## 1. What a pulled plug destroys

USB is a tree. At its root is the *host controller*, a device in the laptop that carries out every transfer; ours speak the interface called xHCI. The sockets of the controller are its *root ports*. A *hub* adds more ports, and is itself a USB device. How a controller learns where a device behind a hub is, was the subject of [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]].

The old kernel searched all ports once, at its start. For each device it found it asked the controller for a *slot*, the controller's own record of a device, and gave it memory: *rings*, which are lists of transfers to be done, and buffers for the data. After that, nothing in the kernel asked again whether the device was there.

When the plug is pulled, all of this becomes wrong at the same moment, at several layers:

| Layer | What it believes | What happens if nobody tells it |
|---|---|---|
| the controller | slot 6 has an Ethernet adapter | it may still write into the adapter's buffers |
| the driver | frames can be sent | each frame waits for a free buffer until its time is up |
| the network | our address is valid, the other side is slow | TCP repeats, doubles its pauses, and gives up |
| the log | every line that was sent has arrived | the lines are lost, and nothing says so |
| a program | its camera will answer | it waits for ever, also after the camera has come back |

## 2. Two ways to hear of a plug

### 2.1 Status and change

The kernel does not have to look at each socket again and again, because the hardware can report. A port has a register, or an answer to a request, with two groups of bits. The *status* says how the port is now: connected, enabled, in reset. The *change* bits say what has happened since somebody cleared them. `status 0100 change 0001` means that nothing is connected now, and that this has changed.

Both kinds of port have these bits. They differ in when they speak:

| | A root port | A port of a hub |
|---|---|---|
| who tells the kernel | the controller writes an event into memory and raises an interrupt | the hub answers on its *status change endpoint* with a bitmap: which ports |
| who asks | nobody | the controller, by itself, at the hub's interval (16 and 256 ms for ours) |
| when it reports | when the first change bit is set, and all were clear before | at every question, as long as any change bit is set |
| if one bit stays set | **no further report, ever** | the same report again |

A driver for hubs can forget a bit and still work. The same code at a root port works until the forgotten bit is set for the first time. After that the port is dead for the software, although the hardware is well.

### 2.2 Read, clear, and read again

It is not enough to clear every bit that was read. A second change can happen between the reading and the clearing. If it sets the same bit, the clearing removes both. If it sets another bit, that bit is set while the first one is still there, so for the controller nothing new has happened, and it does not report.

```text
loop:
    (status, change) = read(port)
    if change == 0: break
    clear(port, change)         only the bits that were read
    remember(change)
use the last status
```

The loop ends only when a reading shows no change bit. From then on the next change is reported again. In a model that sets a bit in exactly this gap, a driver that reads once loses the port. On real hardware this would happen rarely, and nobody would find out why.

### 2.3 A plug is not one event

While a plug slides in, its contacts open and close several times. USB 2.0 asks the system to wait until the port has been at rest for 100 ms, and each change begins this time anew. This is called the *debounce*. It is needed only on the way in. When a device is gone, there is nothing to wait for, so the driver acts at the first sign. "Gone" includes the case that the port says *connected* with a set change bit: something was unplugged and is there again, and the device that the kernel knew has lost its address.

## 3. One machine for both kinds of port

What follows a report is the same for a root port and for a hub's port. So the driver has one state machine, and only the four questions below it (read, clear, reset, warm reset) are asked in two ways. A port at which something is going on has a small record with its state and the time when it is due. A port at rest has none, and costs nothing.

```mermaid
stateDiagram-v2
    [*] --> SETTLE: a change
    SETTLE --> SETTLE: another change, 100 ms begin again
    SETTLE --> [*]: nobody is there
    SETTLE --> RESET: USB 2, and no other device at address 0
    SETTLE --> FOUND: SuperSpeed, the link has trained itself
    SETTLE --> WARM: the link has failed
    WARM --> SETTLE
    RESET --> RECOVER: the end is reported or seen
    RECOVER --> FOUND: address, descriptors
    RECOVER --> SETTLE: failed, try again
    FOUND --> [*]
```

The kernel has one loop that serves the network, the screen and all programs. So no state may wait inside the loop. Each only notes when it wants to be called again. This removes most of the cost: a device of the last two runs was found 101 to 168 ms after its first sign, but the loop stands still only while the device gets its address and is asked for its descriptors. On the laptop that took between 0.5 and 11.9 ms for each device.

One detail costs time. A hub is asked for changes only at its interval. The slow half of our hub has an interval of 256 ms, and a reset behind a hub takes 10 to 20 ms. If the driver waits for the report, the device waits a quarter of a second for nothing. A driver may also look: after 20 ms it reads the port by itself, and every 10 ms again.

## 4. Taking a device apart

The order follows from one question: who may still write into the kernel's memory?

1. Whoever uses the device is told. Every transfer that a program waits for ends with the answer that the device is gone.
2. The endpoints that still run are stopped by a command, and the controller's last events about them are read.
3. The slot is given back (*Disable Slot*).
4. Only now are rings and buffers free for others.

If step 4 came first, the controller could write a late frame into a page that already belongs to somebody else.

When a hub is pulled out, everything behind it is gone, and no port reports that, because those ports were in the hub. The driver walks through its own list and begins with the furthest device. The laptop's log shows the order, and one thing more:

```text
devloop: usb 1-5: gone, 30 us after the first sign of it
devloop: net: gone: the adapter was pulled out
devloop: usb 0-4.1: gone, 73 us after the first sign of it
devloop: usb 0-4: gone, 2397 us after the first sign of it
```

A person sees one hub. The log has two, `1-5` and `0-4`, because every USB 3 hub is two devices in one case: one for the old pair of wires, one for the fast ones. In this laptop they even belong to two different controllers. Each half comes and goes by itself.

## 5. Two devices with the same address

### 5.1 What happened

The monitor contains a hub with two devices. Its cable was pulled out and put back three times, and each time all three devices were found again. Half an hour later its plug lost contact for a moment. The hub came back. The two devices in it did not:

```text
devloop: usb 1-3.4: Address Device: USB Transaction Error
devloop: usb 1-3.5: Address Device: USB Transaction Error
devloop: usb 1-3.4: Address Device: USB Transaction Error
devloop: usb 1-3.5: Address Device: USB Transaction Error
devloop: usb 1-3.4: Address Device: USB Transaction Error
devloop: usb 1-3.4: 3 tries: left alone until its plug moves
```

The errors come in turn, always for both.

### 5.2 Why

Each USB 2 device has an address from 1 to 127, and every request carries one. A new device has no address yet. After its reset it answers to address 0, until the request *Set Address* gives it its own. A hub does not know addresses. "In the downstream direction, hubs operate in a broadcast mode" (USB 2.0, section 11.1.2.1): it repeats each packet to all enabled ports, and whoever has the address answers.

The state machine of section 3 lets each port go its own way. When a hub comes back with two devices already in it, both ports settle at the same time, both are reset at the same time, and two devices have address 0. Both answer to the same *Set Address*. The controller sees a disturbed answer. A repetition does not help, because both ports wait equally long and meet again.

SuperSpeed devices do not have this problem. Their packets carry a route, and a hub passes each packet on to one port only.

### 5.3 The rules

- On one controller, only one USB 2 device at a time may be between its reset and its address. The others stay at rest a little longer.
- If a device could not be given an address, its port is switched off. Otherwise the device goes on answering to address 0, in the place of the next one.

Linux has a lock for the first rule, one for each controller, with the name `address0_mutex`. We had read that file for this work, had seen the lock, and had not asked what it protects.

### 5.4 What three successes had proved

Nothing about this case. The log of the three good pulls shows that the first device had been at rest for 0.16 to 0.20 s before its reset, and the second for 0.54 to 0.57 s. They did not meet. A test that depends on the time between two events tests only the times that occurred.

## 6. What must outlive the adapter

### 6.1 Two lists

| What | While the adapter is away | When one is there again |
|---|---|---|
| slot, rings, buffers | gone | made anew |
| the IP address | kept, not used | the server is asked whether it still holds |
| the TCP connections | kept, their clocks stand still | each repeats at once what was not confirmed |
| ports that accept connections | kept | nothing to do |
| the lines of the log | collected in 256 KiB of memory | sent, each with its number |

Above the driver nobody has to know that the adapter is a new one. So the object through which the network code sends stays the same for the whole life of the kernel, and only its lower half is exchanged.

### 6.2 The address

A computer usually gets its address by DHCP in four messages: *discover*, *offer*, *request*, *acknowledge*. If it had an address before, it may begin with the third (RFC 2131, section 4.3.2, INIT-REBOOT) and ask for the old one. A server agrees with one answer. On the laptop this took 5 to 9 ms. If the server refuses, the client begins from the start, and every connection that was bound to the old address is over.

### 6.3 The clocks of TCP

TCP repeats what is not confirmed, after 0.2 s, 0.4 s, 0.8 s and so on, and gives up after some tries. If these clocks run while the cable is out, two things go wrong. A long absence ends the connection. A shorter one leaves it in a pause of many seconds, in which the cable is already back and nothing happens. So the clocks stand still while there is no network, and at the return each connection speaks at once.

This works in one direction only. What the *other* side has sent into the gap, only the other side can repeat, and its pauses have doubled meanwhile. In the simulator a request that was made during the gap was answered 2.8 s after everything else worked again.

### 6.4 The log

Each line of the log leaves as one UDP datagram with a number. Nobody confirms it. Between the moment when a contact opens and the moment when the kernel knows it, lines go into a cable that is no longer there, and the kernel cannot tell which ones.

Our first answer was to send everything of the last three seconds again. Three seconds were a guess, and a test soon showed that one line of 488 was missing for another reason: the receiving computer had been busy, its buffer had been full, and Linux had thrown the datagram away. The receiver's own counter said that this had happened 1,176 times by that morning, without any cable being touched.

Only the receiver knows what is missing, and the numbers tell it exactly:

```text
kernel   → receiver    475 …   477 …
receiver → kernel      again 476
kernel   → receiver    476 …
```

This is called a *negative acknowledgment*: the receiver speaks only if something is wrong. In the normal case it costs nothing. Its limits are the memory of the sender, since a line that has been overwritten cannot be sent again, and the end of the stream, since a lost last line is not followed by a higher number.

When the hub was pulled out on the laptop, this happened to the first line of the excerpt in section 4. The slow half of the hub went first. The fast half, with the network, was reported 4.5 ms later. In between the kernel still took its network for a good one and sent `usb 1-5: gone` into the dead cable. The receiver asked for it, and at the end of that run all 477 lines were there.

## 7. A program that waits

One layer higher, the kernel runs *services*: programs in JavaScript that are described with builders. One of them needs a camera, another a Bluetooth radio. Until now such a service failed at the start if its device was missing.

Now *waiting* is a state of its own, between *stopped* and *running*:

```js
service("scales")
  .needs("scales", (d) => d.usb({ vendor: 0x0922 }))
  .start(({ scales, log }) => log(`scales at ${scales.at}`))
  .stop(({ gone, log }) => log(gone ? "pulled out" : "stopped"));
```

The service starts when a matching device comes. When it goes, `stop` is called, and `gone` holds the name of the missing thing, so that the service does not try to say goodbye to a device that cannot hear it. Then it waits again, with its state kept. The same words work for things that are not on USB: a charger, a memory card, a monitor. Whoever knows about such a thing publishes a list of what is there now, and the events *came* and *gone* are found by comparing two lists. So nobody can forget to send one.

A waiting service brought a fault to light. A new version of a service takes the device over from the old one, and the driver asked the device to clear its endpoint first (`CLEAR_FEATURE(ENDPOINT_HALT)`). USB 2.0 requires every such endpoint to know this request, but the keyboard of the simulator does not, and the takeover failed. If a device refuses, both sides now simply go on counting their packets where they are.

## 8. The charger

The charger is reported by the *embedded controller*, a second small computer in the laptop that looks after the battery and the USB-C ports. It would raise an interrupt, but only for a system that interprets the firmware's ACPI code. Our kernel reads one byte of its memory five times a second instead, which costs 26 µs of each second. Only when the bit "a charger gives power" has changed does it ask for more: which port, how many volts and amperes, and what the battery does.

```text
ec: the charger was pulled out; the battery is discharging with 688 mA,
    since 0 ms after the plug; ... 10 00 00 00 00 00 00 04
ec: a charger was plugged in: 20 V × 3 A at port 0; ... 18 00 00 00 00 00 00 04
```

The eight bytes are the controller's own list of waiting events, one bit for each. `10` is "charger disconnected", and `18` adds "connected". They stay set until somebody clears them. So they would show even a plug that was out for less than the 200 ms between two looks. Whether they are set on this machine without an ACPI driver could not be read anywhere; the first pull showed it.

## 9. One pull, measured

![](_assets/f12-hub-pulled-and-put-back.svg)

*The hub with the network adapter in it, pulled out of the laptop and put back 12.4 s later. White: the 100 ms at rest. Grey: reset, if one is needed, and enumeration. Black: the device is there.*

The three waits of 100 ms are the largest part of the kernel's own time, and the specification asks for them. The adapter's wait can begin only when its hub has been found. After 229 ms everything is found. The remaining 3.4 s belong to the adapter, which has just got its power back and has to agree on a speed with the other end of its cable. When only the Ethernet cable was pulled and the adapter kept its power, the network was up 5 ms after the adapter had reported its link.

| Pulled | Result |
|---|---|
| the monitor's cable, 3 times | 3 devices gone and found each time, exactly once each |
| the card reader, 3 times | gone within 0.1 ms, found after 101 ms, all 6,070 rows of the database still there |
| the Ethernet cable, 12 s | same address, network up 5 ms after the link |
| the hub with the network, 12.4 s | same address, network up after 3.6 s, no line of the log missing |

## 10. How it was tested, and what the tests did not see

Three kinds of test were used, and each was blind for something:

- **The driver against a model.** The real driver is compiled for the development computer and talks to a model of a controller and of hubs, with ports that bounce, bits that are set in the wrong moment, and devices that go during their enumeration. This model finds most mistakes, but only those whose rule somebody has put into it. It did not know address 0, so it could not see the fault of section 5. It does now: the old driver fails 7 of its 49 checks.
- **The simulator.** QEMU takes devices in and out while the whole kernel runs. It looks up a new device by its port and hands it the request directly, so address 0 does not exist there. No run in it could have shown the fault.
- **A person at the laptop.** Here the rules for passing were written down before the first pull. This was the only test that found the fault, and only at the fourth pull.

Some failures of tests were not what they seemed:

- A test reported a missing line of the log. The line was there, but it had been cut in two in the middle of the word that the test looked for. Sorting the lines, which was the first idea, would have left a check that fails now and then and looks like lost data.
- After an exchange of the memory card in the simulator, the *other* card had lost its boot sector, although the kernel has a guard that must prevent exactly this. A comparison block by block showed that one single write had crossed over, and that the very next one was refused. QEMU had exchanged the card in the middle of a command. No hand can do that; the test now waits until nobody writes.
- Free memory shrank by two pages with every three plugs. It was not lost. The unit that checks a device's memory accesses makes a table for each region of 2 MiB that a device has used, and keeps it.

## 11. Limits and open questions

- The repair of section 5 has been tested against the model only.
- Each time the card reader came back, the laptop did not answer for 0.32 s, and after the Ethernet cable came back there were 14 pauses of 0.12 to 0.15 s. The causes are not known. The kernel now names in its log whatever stops its loop for 50 ms or more, so the next pull should tell.
- If a hub falls silent just after one of its devices was reset, that device stays at address 0, and nobody can switch it off. Our driver does not treat this case.
- The card reader has not been pulled out in the middle of a write on the laptop.
- The two controllers have 63 slots, and every plug has got a new number so far. Whether they give the old ones back when the numbers run out is a test that has not run on the laptop.

### 11.1 Working rules

- Clear every change bit, and read again until none is left.
- Act on *gone* at once, and on *here* after 100 ms at rest.
- Give memory back only after the controller has given back the slot.
- One USB 2 device at a time between reset and address, for each controller.
- Let clocks stand still while the thing that they measure is absent.
- Let the receiver say what is missing.
- When a mature system holds a lock, find out which rule it protects before leaving it out.
- Before a count is repaired in a test, look for the item that is missing.

### 11.2 An order for building it again

1. A state machine for one port, tested against a model, first for root ports.
2. The hub's status change endpoint, below the same machine.
3. The way out: taking apart from the outside in, also in the middle of an enumeration.
4. The rule about address 0, and a model that knows it.
5. The network: the interface stays, address, clocks, then the log with its numbers.
6. Programs that wait, and only then other things that come and go, such as a charger.

## 12. Added on 25 December, 13:00: a link that is dead from the start

The first eleven sections treat a device that a person takes away and gives back. On the same day the laptop showed another case, three times in seven starts, after twice in about a hundred: nobody had touched anything, and the adapter's SuperSpeed link did not work when a new kernel looked at it for the first time.

### 12.1 How long a state needs says what caused it

A SuperSpeed port names the state of its link in four bits of its status word. *Inactive* means that a device is there and the link has failed. The usual way into it is training that fails three times in a row, and with the times of USB 3.2 that takes more than one second; on this laptop 1.39 s. But the new kernel had looked about 0.1 s after it had reset the controller. In this time no training can have failed three times.

There is a shorter way. A controller's reset is passed on to its SuperSpeed ports, and a hub passes it on to the links below it. A link in use gets a *hot reset*, a message over the link itself, and the device has 12 ms for it. If it needs longer, the port goes to Inactive (USB 3.2, section 7.5.12.3.2). That this is what happened is a conclusion from the times. No register reports it, and why it became so frequent on that day is not known.

### 12.2 Ending a link before the controller stops

If a link in use is what breaks, the old kernel can see to it that none is in use when the new one resets the controller:

```c
/* before the controllers stop, and only for a change of kernel */
port_link_state(hub, port, SS_DISABLED);   /* allowed in every state */
wait_ms(300);                              /* the device goes over to USB 2 */
port_link_state(hub, port, RX_DETECT);     /* allowed only from SS_DISABLED */
```

A USB 3 device that finds no partner on the fast pair must connect itself over the USB 2 pair, because old sockets have nothing else. The new kernel finds it there and resets it, as every USB 2 device. At this reset the device looks for SuperSpeed again, finds it, and moves back; its link is trained from the beginning. The first change of kernel done in this way went as predicted. Nine more are to follow, and one dead link among them would refute the explanation.

### 12.3 A repair needs an end

The driver's answer to a dead link had been a warm reset, which starts the training again. It waited 0.8 s, a limit taken from Linux, and looked. In Linux this limit only decides whether to send another reset. After 0.8 s the third training was about to begin, and between two trainings a port reports that nobody is there. The driver believed it and deleted its record of the port, together with the number of its tries. Half a second later the port reported Inactive, and the count began at one. It did so 137 times, until a person pulled the hub.

The new driver goes from the smallest step to the largest, gives each the time that it needs, and forgets what it has tried only when a device works there or the hub is gone:

| Step | What is known about it on this laptop |
|---|---|
| wait for the training, 2 s | helped once |
| the link off for 200 ms, and on | tested on a model only |
| the power of the hub's ports off for 1 s, at both halves of the hub | in its older form (one half, 0.5 s) it failed three times and helped once |
| a warm reset | about 160 tries, none of them any use |
| the link off for good: the device may come over the USB 2 pair | tested on a model only |
| both halves of the hub off the laptop for 1 s | tested on a model only |
| one line that asks a person to pull the hub, and silence | pulling the hub has always helped |

The third step had been removed from the first version of this list, because it had never helped. Twenty minutes later it did. Three failures of a rare repair say little about it, and the list now keeps what costs only a second.

### 12.4 Working rules, continued

- Ask how long a state takes to reach before asking what has caused it.
- Do not take a limit from another system without the decision that belongs to it.
- Forget the number of tries only when the thing works, or is gone.
- End a connection before resetting what carries it.

## 13. Added on 25 December, 15:00: plugs that move while no kernel is there

Everything so far had a kernel that was running. In S3, suspend to RAM, the USB controller loses its power, and with it the change bits. After waking, every port with a device says "connected, changed", whether somebody has touched it or not. Glimmung starts a new kernel after S3, so its search for devices is right about *now*. It knows nothing about *before*, and that matters in two ways. The results in this part come from the simulator; the laptop has not been tried.

### 13.1 Comparing two lists

A service hands a list of the devices to the next kernel: place, maker and product. The comparison is not a plain difference:

- A device directly in the laptop is known by its place and its identity. With another place it *moved*.
- A device behind a hub is known by its identity only. The network adapter of this laptop hangs behind both halves of its hub, the USB 2.0 one and the SuperSpeed one, and may come up at either after a sleep, although nobody has touched it.
- What went or came with its hub is not told by itself.
- The list is compared 2.5 s after the services have begun, because the slowest device was found up to 1.8 s after the search began. The first version took its time from the processor's clock. S3 begins that clock again, but a change of kernel without a sleep does not, so there it did not wait at all. A device that is found later is first told as gone, and then as back.

A card that was exchanged in the same reader cannot be seen this way. Linux's documentation of USB-persist warns of just that case. Only the content tells, so the kernel reads a mark from the card at each start.

### 13.2 A rule has to live as long as what it protects

One service keeps the blocks of a small database, on a card, or in memory if there is no card. It refused everything while its card was out, by a rule that was written down: without the card there is an error, and not an empty database. The rule was held in a variable of the program. A new kernel starts a new program, so after a sleep without the card reader the service offered its empty memory. The first row that was written there made the memory the current database, and the card with all earlier rows was refused as another one when it came back.

The name of the card is now stored in the memory that goes from one kernel to the next, beside the blocks themselves. A kernel without the card refuses, says why, and names the call by which a person goes on without it.

### 13.3 A value that a format leaves out

The list itself was lost at first, without an error. A service declares its variables with their first values, and the declaration travels as JSON. A variable that begins as `undefined` is left out by JSON, so the kernel never learned its name, and did not give it back. The state of the lid had the same fault since it was written. The grammar now refuses such a declaration with a sentence that says what to write.

### 13.4 Working rules, continued

- For every service, ask what it does if its device is gone when it *begins*, and not only when it goes.
- Store what a program must not do for at least as long as the data that this protects.
- Let a grammar refuse what its transport cannot carry.
- "It is kept" is a claim. Change the kernel in a test, and look.

## 14. Added on 25 December, 16:15: a device that comes back without its program

The laptop's two radios, Wi-Fi and Bluetooth, sit on one card, and each has processors of its own. Their programs, the *firmware*, are lost when the card has no power. Until this afternoon a script on another computer sent 2.5 MB after each start. A service of the laptop does it now. It keeps the files in the database, on the memory card or in memory, and gives them to the radio that says it needs them.

### 14.1 Ask for the state, and let events only say when

The service hears that something has changed at a radio, and then asks the radio for its state. It never acts on the contents of the event. An event can be missed: the service may begin after the radio has spoken. A question gets the truth at any time. Linux makes the file available early instead: it reads all firmware that drivers have asked for into memory before a sleep, because the disk may not answer yet when the drivers wake.

### 14.2 Automatic help needs a mark

If the loading stops the whole machine, a person would not try it again. A service that begins with the kernel does, at every start, and the machine can no longer be used. So a mark is written before the first byte goes to the device, and deleted when the loading has ended, well or badly. The next kernel that finds a mark of another kernel leaves the device alone until a person asks.

```
if a mark of another kernel is there: say so, and stop
write the mark, and wait until it is stored
load
delete the mark
```

Three details decide whether this works. The write must be complete before the loading begins. An orderly end in the middle, such as a change of the kernel, has to delete the mark, or it accuses the loading wrongly. And a loading without a request must have a limit for each start of the driver, or a device that forgets its program at once is loaded in a circle.

### 14.3 A checksum is a bad name for something that is still arriving

The pieces of a file were first stored under the checksum of the whole. The test sent a damaged file and found the good one untouched, but it had sent a *different* file. The same file, sent again and damaged on the way, writes its pieces over the good ones, and the checksum fails only after the last piece. Each sending now has a number of its own, and the name of the file moves to the new number in one step at the end.

### 14.4 "It has none" does not mean "it has lost it"

Our book said that both radios lose their firmware in S3, the sleep in which only the memory keeps its power. For Bluetooth the logs show only that the radio had none after each sleep. They show the same line before each sleep. Nobody had loaded it. The statement is withdrawn until a run begins with a loaded radio.

### 14.5 Measured

On the laptop, once, without a memory card: Wi-Fi had its firmware after 408 ms, Bluetooth after 2,184 ms. No scan was started and no frame was received. In the simulator, with models in the place of the radios, the files went through two changes of the kernel and one loss of power. Fourteen mistakes, planted on purpose in the service, were all found by its tests. A change of the kernel, a sleep and a start from the card have not been tried on the laptop yet.

### 14.6 Working rules, continued

- Whatever helps by itself at each start needs a memory of its last try that outlives the machine's stop.
- Name what is arriving by its arrival, and what is complete by its content.
- A test of a damaged copy has to damage the *same* thing that is stored already.
- To say that a sleep destroyed something, look first whether it was there before.

## 15. Added on 26 December, 12:30: a card that goes while its reader stays, and a port with too much current

Two more things can go wrong at a plug. A person can pull the small memory card out and leave the card reader in. And something broken in a plug can draw too much current. This section is built and tested on the desk computer and in the simulator. Neither has been tried on the laptop with a person yet.

### 15.1 Nobody rings

When the *reader* is pulled out, its port changes, and section 2 applies. When only the *card* is pulled, no port changes. The protocol between a USB disk and the computer, Bulk-Only Transport, consists of questions of the computer and answers of the disk: 31 bytes with a command go out, data go one way, 13 bytes with a result come back. The reader has no way to speak first.

So a kernel can learn it at two moments:

- **At the next command.** The reader ends it with an error, and gives the reason when it is asked: *medium not present*. When a card is there again, the next command fails once more, with *the medium may have changed*.
- **At a look.** If nobody asks for anything, a service sends a command without data every two seconds.

Our service had only told others about the card after its own look. A write that failed because the card was gone was an error for the one who had written, and for up to two seconds nobody else knew. A failed command with this reason is an event for all now. The same holds for the way back: the first command that finds the card tells everybody.

### 15.2 What a confirmed row is

A database keeps its tables on this card. The promise to its users is one sentence: *a row that was confirmed is there when the card is back.* The database writes a transaction into its log, asks the reader to make it safe, and only then says "done". Whoever hears an error instead has no promise. The row may be there or not.

Four things together keep the sentence true:

1. **A card has a name for each time that it is there.** It consists of a random number on the card and the time at which it was found. The same card gets another name after it was away.
2. **Each question names the card that it means.** The driver refuses a question with an old name. So nothing that was meant for the time before is written afterwards, and nothing at all is written onto another person's card.
3. **The database forgets.** When a question has failed, all that it holds in memory about the card is dropped without being written. It opens the card anew, and its log says which transactions are whole.
4. **The kernel checks every write.** The driver of a disk is a program and can have mistakes. A write passes only if the mark of our own cards has been read, and if since then no command has failed and no second has gone by without one.

The first rule has a detail that decides everything. Two looks are two seconds apart, and a quick person needs less to pull a card and put it back. If only the looks gave new names, such a card would keep the old one, and a write from before could still reach it. So the name also changes when any command reports that the medium may have changed.

### 15.3 Pull before every transfer

To pull a card at random moments finds the frequent faults. Three rows are 15 transfers on the bus. So the test on the desk computer pulls the card before the first of them, and again from the beginning before the second, and so on, and does this for a reader that answers with an error and for one that hangs. After each pull the card comes back, and the rows are counted. That makes 311 checks. Six mistakes were put into the code on purpose, one at a time, and each was found.

In the simulator rows were written for 22 seconds, one transaction each, while the card was pulled six times, three of them for only 0.05 seconds. 5,584 rows were confirmed, and 5,587 were in the table at the end. None of the confirmed ones was missing. The three others belong to writes that had ended with an error. An error of a write means that nobody knows the outcome, and a program that repeats the write has to be ready to find the row there already.

The same run showed a fault. Six pulls were told as five. That the card was *gone* had been an event at once, but that it was *back* came only with the look every two seconds. The database had been at work again after 0.2 seconds. When the next pull came within the two seconds, the card had never returned for everybody else, and so its going was no news. A state that is reported quickly in one direction and slowly in the other loses events.

What neither shows is a real card that loses its power in the middle of a block. For the database's file this had been tested before, with 20,000 cuts within blocks. For the card itself only a person can do it.

### 15.4 An error that was waited away

The script that counted the rows at the end first said: *the database, with the card in the reader, did not come in 20,000 ms*. The database was there, and content. The script asked for all rows and repeated the question as long as it got an error, because a card that was just put back needs a moment. This error was another one: an answer has at most 1,000 rows, and there were more than 7,000. It came at once, every time, for 20 seconds.

Whoever repeats a question until it succeeds should say which error they expect, or at least keep the last one and show it when the time is up.

### 15.5 Too much current

A port gives a device 5 V. If too much current flows, a switch in the port takes the voltage away by itself, and the port sets a bit: *over-current*. The hardware is safe without a driver. What remains is a decision: when is the port switched on again? The device may have been pulled out, or the fault may have been the short moment in which a plug goes in. But if the fault is still there, each new attempt puts the current through it again.

Linux waits 100 ms and tries again, as often as it takes. Ours waits a second after the port has said that all is well, and tries three times, as long as less than a minute lies between one fault and the next. Then it leaves the port off until a person asks for it. The limit costs a person one command in a rare case. Without it a broken plug would be heated every second for as long as the laptop is on.

Nobody provokes this on the laptop. There the bits are read, and they should be zero.

### 15.6 Working rules, continued

- For every device, ask which of its changes the hardware cannot report. Look for the answer of a failed command there, and tell everybody.
- Name a thing that can be replaced by its *visit*, and not only by its identity.
- If a few transfers do the work, stop before each of them instead of at random.
- A loop that waits for success hides every other error. Let it keep the last one.
- Give every automatic repair of something electrical an end.

## Sources

- Universal Serial Bus Specification, Revision 2.0: sections 9.1.2, 9.4.5, 11.1.2.1, 11.11 and 11.12; Table 7-13 for the times.
- Universal Serial Bus 3.2 Specification: sections 7.4.2, 7.5, 8.9, 10.3.1, 10.13, 10.16.2.10 and 10.18.1.
- eXtensible Host Controller Interface for USB, Revision 1.2c: sections 4.3, 4.5.3, 4.6.4 and 4.19.2.
- Linux 6.8, `drivers/usb/core/hub.c`: `hub_port_connect()`, `hub_event()`, and the lock `address0_mutex`.
- QEMU 8.2.2, `hw/usb/hcd-xhci.c`, `xhci_address_slot()`; `hw/scsi/scsi-disk.c`, `scsi_write_data()`.
- Universal Serial Bus Mass Storage Class, *Bulk-Only Transport*, Revision 1.0, section 5; USB 2.0, section 11.12.5, and xHCI 1.2c, table 5-27, for too much current; Linux 7.3, `drivers/usb/core/hub.c`, lines 5805 to 5818.
- RFC 2131, Dynamic Host Configuration Protocol, sections 3.2 and 4.3.2.
- Linux 6.8, `Documentation/driver-api/usb/persist.rst`.
- Chrome EC as published by Framework, `include/ec_commands.h`: host events.
- Linux 7.3, `drivers/base/firmware_loader/main.c` (the firmware cache around a sleep) and `Documentation/driver-api/firmware/firmware_cache.rst`.
- In the private repository: ticket F12-FIRMWARE with its guide, section 18.7 of the book, and the log of run 49.
- In the private repository: ticket F12-HOTPLUG with its guide and diary, sections 13.6 and 14.4 of the book, and the logs of runs 34 to 42.
