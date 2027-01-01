---
title: "GLIMMUNG-OS - Stopping and replacing the nucleus on AArch64"
aliases: ["Stopping a processor that only stops itself", "Glimmung OS monitor on AArch64", "Hold and replace on Arm", "FIQ instead of NMI"]
tags: [project, operating-systems, glimmung, aarch64, interrupts, debugging, monitor]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T22:25-05:00
commit: 602f2f3
code: https://github.com/go-go-golems/glimmung-os/tree/602f2f3
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Stopping and replacing the nucleus on AArch64

Our kernel hangs. It waits in an endless loop for something that never comes, and it has told its processor to ignore all interrupts. On our Intel version this is no disaster. A second, separate kernel runs in the same machine, on a processor of its own. It stops the first one, says at which line of the source it stands, and puts a corrected one into its place, all without a restart of the machine.

On Arm the same request had no answer for a while. Intel has a message with which one processor stops another one, whatever that one is doing. Arm has none. An Arm processor can be switched off only by one: itself. So we had to ask a kernel that does not listen to please go away.

It works now. This is a kernel for Arm that hangs with its interrupts off:

```text
$ tools/glim freeze
nucleus: build 2d5a8a5505054c5e, start 1 of boot 1: held
processor 1 of the nucleus: held
  stands at ffffffff800059c0 (trial_hang + 40)  nucleus/aarch64/trials.c:19
  called from ffffffff800056e0 (trial_start + 140)  nucleus/trials.c:56
  called from ffffffff80005644 (kernel_main + 336)  nucleus/main.c:43

$ tools/glim start
nucleus: build 2d5a8a5505054c5e, start 2 of boot 1: running
```

This report explains how, where the method ends, and what we found when we did it two thousand times in a row.

> [!summary]
> - An Arm processor has two ways to be interrupted, and each can be switched off by itself. Our kernel only ever switches off one. The other one is the way in.
> - Taking a processor away is a request here: a word in memory and a signal. Whether the processor has left, we ask the firmware and not the kernel that we do not trust.
> - There is a kernel that this cannot reach. The monitor says so and offers a restart. Intel can do more.
> - 24 tests of the monitor, nearly all written for the Intel version, run on Arm. With one new test they found three mistakes in code that both share and that had been there before.
> - One of these mistakes looked like slowness. A longer wait would have hidden it for good.

## Who is there

Glimmung OS is a small operating system with two kernels during development:

| Name | What it does |
|---|---|
| **nucleus** | the real kernel. It runs the programs |
| **monitor** | a second, small kernel with a processor, memory and network adapter of its own. It watches the nucleus from outside, and `tools/glim` on another computer talks to it |

To **hold** the nucleus means: all of its processors write down their registers and wait, so that somebody can look. To **replace** it means: another nucleus is copied into the same memory and starts on the same processors.

The monitor for Intel is described in [[PROJECT REPORT - GLIMMUNG-OS - Holding, reading and replacing a running kernel|an earlier report]]. We wanted this monitor on Arm, and not a second one. Most of it did not care: network, history and web page came along with the USB driver, about which [[PROJECT REPORT - GLIMMUNG-OS - No interrupt ever came and it worked anyway|the last report]] tells. What remained were four questions to another processor: can I hold you, stand still, go away, begin here.

Everything below ran in virtual machines, on a computer with Arm processors (Cortex-X925, with Linux's KVM) and in the simulator QEMU. No machine has started this Arm version without something below it.

## The way in

An **interrupt** makes a processor leave its work and run a function of the kernel. While a kernel changes something that must not be seen half done, it switches interrupts off for a moment. A kernel that hangs may hang exactly there.

Intel therefore has one interrupt that cannot be switched off, the NMI. The Arm processors that we can count on have nothing like it. But they have two kinds of ordinary interrupts, for historical reasons:

| Kind | Switched off by | Who uses it in our nucleus |
|---|---|---|
| IRQ | bit I of the processor's state | timer, devices, messages between processors |
| FIQ | bit F | nobody |

Our function `interrupts_off()` sets bit I, and has never touched bit F. So a signal that comes as an FIQ arrives while the nucleus believes that it hears nothing.

That was a thought from reading. Before we designed anything on top of it, we tried it with a few lines: a processor sets bit I, sends an FIQ to itself, waits, and looks. On the real processor and on the simulated one it printed "with interrupts off, seen 1".

Which kind an interrupt is, a separate device decides: the interrupt controller, which all processors share. Each interrupt has a number there. Some numbers belong to devices, and a few are free for messages from one processor to another. For each number the kernel can choose a group, and the controller sends group 0 as FIQ and group 1 as IRQ. The nucleus puts the number of one such message into group 0. This is the signal for being held.

### Where it has to be closed after all

When an interrupt arrives, the processor stores two things in special registers: where it was, and in which state. There is only one such pair. If a second interrupt arrives before the first one has been saved, it overwrites them, and the way back is lost.

So there are short pieces in which F has to be set as well:

| Step | Bit F |
|---|---|
| an interrupt arrives | set by the processor itself |
| the nucleus copies the pair and all other registers into memory | set |
| the nucleus works | clear |
| it loads the registers of a program and returns to it, about 25 instructions | set by the nucleus |
| the program runs | clear |

If our signal comes in one of the short pieces, it waits. It is not lost, and arrives a moment later.

## Please leave

Holding is only half. To replace the nucleus, its processors must be out of its memory before we overwrite it. On Intel the monitor sends the message INIT, and the processor forgets everything.

On Arm the firmware offers three functions, under the name **PSCI**:

| Function | Who can call it |
|---|---|
| `CPU_OFF` | a processor, for itself |
| `CPU_ON` | anybody, for a processor that is off |
| `AFFINITY_INFO` | anybody: is that one off? |

So leaving becomes a request. Monitor and nucleus share a word in the nucleus's memory, called `wanted`. It had two values, "go on" and "hold still". Now there is a third one:

```mermaid
sequenceDiagram
    participant M as monitor
    participant N as processor of the nucleus
    participant F as firmware (PSCI)
    M->>N: wanted = leave (in memory)
    M->>N: FIQ
    Note over N: saves its registers,<br/>reads wanted
    N->>F: CPU_OFF, for myself
    M->>F: is it off?
    F-->>M: yes
    Note over M: copies the new nucleus<br/>into the memory
    M->>F: CPU_ON, begin at this address
    F->>N: starts
```

The nucleus is what we suspect of being broken. That is why its word counts for nothing: the monitor asks the firmware whether a processor is off, and only then touches the memory.

Processors are not the only ones that use the nucleus's memory. The interrupt controller keeps lists there about interrupts of devices, and reads and writes them without any processor. So the monitor switches this part of the controller off, too. A register says when it has finished what it had begun, and the monitor waits for that. The new nucleus switches it on again with lists of its own.

A nucleus that has *crashed* needs one more thought. It has written its report and has nothing to do any more. So it waits in a loop, with the instruction WFI ("wait for interrupt"), and it does so inside of the function that handles the crash, where F is still set. The signal cannot interrupt it there. But WFI ends as soon as an interrupt is waiting, even one that is switched off. So the loop looks at `wanted` each time after WFI, and a crashed nucleus can leave as well.

## Where it ends

A processor can set bit F, too. For our tests there is a trial that does it on purpose:

```text
$ tools/glim freeze                 (trial=deaf)
processor 1 of the nucleus: does not answer
$ tools/glim start
glim: one of its processors does not let go. Only a restart of the machine helps
```

There is no way to that processor. The monitor changes nothing then, and `glim reset` restarts the machine. The same holds if the kernel has destroyed its table of functions for interrupts: the signal arrives, and the processor jumps to something that is no code. On Intel both cases can be replaced, because INIT needs nothing from the kernel. **This is less than Intel can do**, and we know no way around it on the processors that we have.

There is a second limit that we have not met yet. On many real computers a firmware runs at a higher level than any kernel and keeps group 0 for itself. A kernel cannot take it back. What we have for this case:

| | Written | Tried |
|---|---|---|
| The monitor reads in the interrupt controller whether group 0 is ours, and refuses to start a nucleus if not | yes | no, we have no such computer |
| Another signal for such computers, as Linux has it: `interrupts_off()` no longer sets bit I, but raises the importance that an interrupt needs to get through | no, only in the design | no |

## Two thousand times

It worked at the first attempt. The nucleus was held, named at the right line, and replaced. That proves little: a nucleus in an endless loop is the easy case, because it is always in the same place.

We had better tests already, for Intel. They hold and replace, break the network, fill the memory card, pull the plug. In our test script these tests named a few files of the Intel version. We made these names variables, and 23 of them ran on Arm. Two had to learn that Arm calls some things by other names. The 24th is new, for the processor that hears nothing.

Then we wrote one more. It holds, continues and replaces a nucleus *whose programs are running*, at random moments, for 50 seconds. On the real processor:

```text
{'held': 1612, 'replaced': 1112} slowest 13 ms
{'held': 1657, 'replaced': 1126} slowest 9 ms
```

Not one failure. The test sends its orders to the monitor's web server, as `tools/glim` does, and "replace the nucleus" is one such order. On the simulated processor it got this answer after a while:

```text
'REFUSED one of its processors does not let go. Only a restart of the machine helps': 1
```

The simulated processor is slow. The monitor waits for 100 ms, and four processors share a busy computer there. The obvious explanation was that 100 ms were not enough, and the obvious repair a larger number.

We let the test give the same order a second time instead:

```text
'a second order: 200 after 14 ms'
```

200 is the web server's word for success. It happened every time: the first order had waited for 100 ms in vain, and the second one was obeyed after 14 to 35. A processor that is too slow does not become fast because one asks again. So the first signal had been *lost*.

It was lost at the beginning of a processor's life. A processor that has just been started sets up its part of the interrupt controller. One step is to throw away old interrupts that still wait there. If the monitor's signal arrives before this step, it is thrown away with them:

| Processor of the nucleus | Monitor |
|---|---|
| starts | |
| | `wanted` = leave |
| | sends the signal, which waits |
| throws old interrupts away | |
| switches its interrupts on, and hears nothing | waits for 100 ms, and gives up |

Now a processor that is ready to be held first writes "I am ready" and then looks at `wanted`. The monitor writes `wanted` first and then looks who is ready. Whoever comes second sees what the other one has written. After that: 2,401 replacements on the simulated processor, and none was refused. Two of 3,651 holds took longer than the 10 ms that we allow, and were there when we looked again.

The repair is in shared code, so the Intel version has it as well. We concluded from the source that a processor which started there while the others were being held would not have been held. We did not try to see that.

## Two more old mistakes

**A memory card that filled up.** The monitor stores the history of all runs on a card and removes the oldest events when there is little room. After each save it removed 5,000. A save can add 20,000. On Intel a run brought about 10,000 events, and the test for a full card passed. On the Arm computer the monitor kept up better and collected up to 75,000 events in a run. There the same test failed, and the log said 77 times "history: database or disk is full". Now the monitor removes events until there is room.

**A wait for 584 years.** A program that waits for ever passes the largest number of nanoseconds that there is. The nucleus converts it to ticks of the processor's clock, and recognised "for ever" by the fact that the result was too large. On a processor whose clock ticks slowly, it is not too large. It is a time 584 years from now. We saw it with a debugger: all five programs waited until tick `105260f5fa9f344d` instead of `ffffffffffffffff`. Nothing broke, except one thing: the nucleus says "end of run" when nobody waits for a time any more, and it never said that. The simulated Arm processor has a clock with 62.5 million ticks per second, and many real ones are as slow.

All three needed a repair in code that both processors share, and none of them was new.

## Would we do it like this again?

**We would keep** the short experiment before the design. The whole design hangs on one sentence, that an FIQ arrives while IRQs are off, and it cost a few minutes to see it. We would keep the decision for one monitor. A small one for Arm existed, and growing it would have been quicker for a day. Its tests would have been new ones, and at least two of the three mistakes would still be there.

**We would change** the tests' names for files earlier. They were tied to Intel by a few paths, and nobody had noticed, because there was nothing else.

Three things should still be true in five years:

1. **If the second attempt always works, something was lost.** A longer wait repairs slowness and hides a loss. Asking again tells them apart.
2. **Do not ask the patient whether it has left.** Whoever overwrites the memory of something broken needs the answer from somebody else.
3. **A second, faster machine tests assumptions about speed.** That a run brings about 10,000 events was assumed by two numbers, 20,000 and 5,000, which did not fit together.

## Try it

You need Linux. The source is public: `github.com/go-go-golems/glimmung-os`.

```sh
sudo apt install qemu-system-arm qemu-efi-aarch64 mtools unzip clang lld llvm python3
python3 tools/aarch64/build.py
UEFI=1 KEEP=1 WAIT=600 PROCESSORS=3 RUN=arm tools/aarch64/qemu.sh monitor=on trial=hang &
export RUN=arm NUCLEUS=out/arm64/card/nucleus.elf CARD=out/arm64/card
tools/glim freeze
tools/glim start
```

`freeze` names the line `while (!answer) {}` in `nucleus/aarch64/trials.c`. `start` puts another nucleus into its place, and "start 2" in the answer says that it is the second one since the machine began.

Now close the way in. In `arch/aarch64/cpu.h`, the function `interrupts_off()` has the instruction `msr daifset, #2`. The 2 is bit I. Bit F is 1, so write `#3` for both. What will `freeze` say, and what `start`? Write it down, end the simulator (`kill %1`), build, and begin again. We got this:

```text
processor 1 of the nucleus: does not answer
glim: one of its processors does not let go. Only a restart of the machine helps
```

One character decides whether a kernel that hangs can be reached. What this experiment does not show is a computer whose firmware keeps the second kind of interrupt for itself. We have not seen one yet.

## Read on

- [[PROJECT REPORT - GLIMMUNG-OS - Holding, reading and replacing a running kernel|Stopping, inspecting and replacing the nucleus]] is the same subject on Intel, and explains how the monitor reads the memory of another kernel.
- [[PROJECT REPORT - GLIMMUNG-OS - No interrupt ever came and it worked anyway|UEFI boot, USB, network and storage on AArch64]] tells how USB and the network came to Arm.
- `monitor/others.h` in the repository has the four questions, and `monitor/aarch64/others.c` the answers.
- The design and the diary: `ttmp/2026/12/28/GLIM-ARM-MONITOR--hold-and-replace-the-nucleus-from-the-monitor-on-aarch64/`.
