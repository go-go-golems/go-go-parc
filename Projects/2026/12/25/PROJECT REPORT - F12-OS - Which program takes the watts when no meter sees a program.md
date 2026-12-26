---
title: "F12-OS: Which program takes the watts when no meter sees a program"
aliases:
  - F12-TASKS report
  - F12-OS power budget
  - Accounts of time, memory, questions and energy in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - measurement
  - accounting
  - rapl
  - power-management
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which program takes the watts when no meter sees a program

On the morning of 25 December 2026 a Framework Laptop 12 showed a screensaver on its own screen and on a monitor. The desk said that the processor was busy for more than half of the time. The laptop's owner asked for a list: which service takes how much of the processor, of the memory, and of the questions that services ask each other? In the afternoon they looked at the battery and asked a second question. Why does the laptop take 20 W when it does almost nothing?

The two questions sound alike, and they have answers of a different kind. The time of the processor can be divided among programs without a gap, because only one of them has the processor at any moment. Energy cannot be divided like that. The processor counts the joules of the whole chip, of all cores together and of the graphics, and nothing else. No register says what one program took. This report describes both kinds of account in the small kernel Glimmung: what is counted, how one can know that the counting is right, and how far one gets with the energy by measuring differences.

F12-OS is a set of small kernels, written for this laptop and explained in a textbook. Glimmung is the one that runs every day. Its core is written in C. Above it run several dozen *services*, programs with a name that answer questions from others. How they do that is the subject of [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]. How the chip rests is explained in [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]. Both are only used here.

> [!summary]
> - One reading of the processor's clock ends one account and begins the next. So the time of all programs, of the kernel and of the rest adds up to the whole: 100.00 % in seven of seven runs in the simulator.
> - A load that was built to take 30 % was shown with 14.9 %. The account was right. The load had used the clock on the wall, and it had not had the processor all that time.
> - The laptop's counters give energy for the whole laptop and for the chip. For a program or a plug there is only the difference between two states, and it is worth something only if nothing else has changed.
> - "The laptop less the chip" is a much quieter number than the laptop: 0.12 W between three equal phases, where the laptop itself moved by half a watt.
> - At rest the laptop took 19.64 W. Of these, 1.8 W went away with a deeper rest. The largest parts that are left are outside the chip, and most of them have no number yet.

**Status.** The accounts of time and questions passed their test on the laptop twice (run 37 and run 49, generation 39). The watts of this report were measured on one laptop on 25 December 2026, most of them once or twice. The part of the program that measures a plug by itself has been tested against made-up numbers only. The logs are in a private repository, and this report names them without a link.

## 1. The processor's time

### 1.1 Sixty percent of what

The laptop's chip, a Core i3-1315U, has eight *logical processors*, places where a program can run. When this was measured, the kernel and all its programs used the first one. The seven others slept, except in a few tests. So 60 % means 60 % of one processor, which is 7.5 % of the chip. A system that uses all eight would say 7.5 % for the same work, or "60 % of 800". Every display of a load has to say which of these it means, and the page `tasks` says it in its second line:

![The page of the service tasks in a simulator with two processors: 73 % busy, 38.9 % programs, 34.1 % the kernel itself, 27 % rest](_assets/f12-tasks-page.png)

### 1.2 Accounts without a gap

The kernel has a loop. In each turn it looks after the devices, delivers messages, and then gives the processor to one program for at most 1 ms. If no program wants to run, it stops the processor until the next interrupt.

Every change of the processor from one to the other goes through a single function, `change_to()` in `kernel/proc.c`. It contains these three lines:

```c
    u64 now = rdtsc();
    p->cpu += now - p->on;
    n->on = now;
```

`rdtsc` reads a counter in the processor that counts at a fixed speed, here about 2.5 thousand million times a second. `p` is the one who gives the processor away, and `n` is the one who gets it. There is one reading for both. It ends the account of `p` and begins the one of `n`, so no moment falls between them and none is counted twice.

The loop is entry 0 in the table of programs and has an account like the others. The time in which it has stopped the processor is counted apart. That gives three kinds of time:

```mermaid
flowchart LR
  whole["the whole time"] --> programs["programs<br/>each with its account,<br/>system calls included"]
  whole --> loop["the account of the loop"]
  loop --> rest["rest:<br/>the processor stood still"]
  loop --> kernel["the kernel itself:<br/>devices, network,<br/>delivering messages"]
```

What the kernel does for a program inside a system call is on the program's account, because the program still has the processor. "The kernel itself" is what remains of the loop when its rest is taken away.

This settled the first open question of the day. By hand the main conversation had measured, in generation 31 at 10:55:

| Situation | Busy | Of this, the screensaver |
|---|---:|---:|
| nothing to do | 6 % | |
| the saver on the monitor | 44 % | 37 points |
| the saver on both screens | 60 % | 52 points |

Who had the missing 7 and 8 points? No list of programs could say it, because the kernel is no program. Now it has a line of its own.

### 1.3 From readings to shares

The kernel only adds up. It gives all its sums since the start as one text in JSON, with `bench.load()`. The service `tasks` compares two such readings and divides by the time between them. If 200 ms were added to an account in two seconds, that is 10 %.

This division of work keeps the kernel small, and it has a second advantage. Anybody can take two readings at a distance of their own choice, for example around a test. The service has two rules. It takes no reading unless somebody asks. And it takes at most one in 0.9 s, whoever asks, so ten open pages cost hardly more than one.

A program can end between two readings. Then its last milliseconds are in no list any more, and the sum has a gap. The page does not hide this. What is missing gets a line called "ended".

## 2. The questions between services

A program can look idle and still cause much work, by asking others all the time. Services ask by sending messages through the kernel, so the kernel can count them. Three calls into the file `kernel/load.c` are enough: when a question is asked, when it is answered, and when it was not accepted. For each name the kernel keeps

- how often it was asked,
- how many answers had a value and how many an error,
- how long the askers waited, all together,
- and how many bytes were carried.

A second table says who asked whom. It has a row for each service and one for everybody else, and a column for each name that can be asked. When it was built, there was room for 48 services and 24 names of the kernel, and it had 49 × 72 × 4 = 14,112 bytes. Its size is fixed, so counting never needs memory.

A counter that costs much would measure itself. On the development machine a question takes 44 to 63 ns inside `message.c`, and 3 to 4 ns of that are the counting.

The table showed something on its first day. This is one line of the page, in the simulator:

```text
Asks screen 943 /s, kernel 2.9 /s, battery 1.0 /s, bluetooth 1.0 /s, …
```

The line belongs to `tiles`, the service that draws small frames with letters on the laptop's screen. Each second it draws all of them again, and each piece of a line is a question of its own. No one had seen this, because no one had counted it. Whether `tiles` should draw only what has changed was still open when this report was written.

Memory is the simplest of the accounts. A page of 4 KiB belongs to the program that touched it first, and a service can have pieces of 2 MiB that outlive its program. Both are added to its line.

## 3. How to check a page that says 30 percent

A display of a load can be wrong in a way that nobody notices, because the reader has nothing to compare it with. So the rules were written before the code. One of them needs a program of which one knows what it takes. The first attempt ran every 100 ms:

```js
for (const end = now() + 30; now() < end;);
```

It should take 30 %. The page said 14.9 %.

The search began in the kernel, and the mistake was in the program. `now()` is the clock on the wall. During those 30 ms other programs had turns as well, and the clock went on for the loop, too. It took 30 ms from beginning to end, but it did not have the processor for 30 ms. These are two different times, *real time* and *processor time*, and every statement about the duration of a program has to say which one it means.

A program can find out by itself when it has the processor. While it runs, two readings of the clock are very close to each other. If somebody else had a turn, there is a gap. So the repaired load adds up only steps below 0.1 ms, until these make 30 ms. That sum is the least that it can have had, and the time from beginning to end is the most. The account has to lie between them.

In the simulator it did, but the two limits were far apart:

```text
30 ms of every 100 are 24.5 % by its account; by its own clock 1.8 to 108.0 %
```

A histogram of the steps explained it. In one loop of 200 ms, 4,174 steps were shorter than 0.002 ms and took 5 ms together. Nine steps were longer than 5 ms, and these nine took 217 ms. A turn in the simulated kernel is 1 ms long, so gaps of 24 ms cannot come from inside. The computer around the simulator was overloaded and had given its processors to others. The kernel in the simulator cannot see that. By its accounts the program was running the whole time. Linux shows such time as *steal*, if the machine outside reports it.

In a quieter minute the same test said 32.3 % by the account, and 30.0 to 33.9 % by the program's own clock. Now the limits were narrow. On the laptop nobody takes the processor from the kernel, and there the test demands 30 % within 3 points, and that a call which sleeps for 50 ms is shown with 50 to 60 ms. It passed there twice, in run 37 and in generation 39 of run 49, with all five checks.

### 3.1 A display that takes what it shows

One rule for the page was that it must be honest about itself: `tasks` should take at most 1 %, and say so. The page can cost in another way that this rule does not catch. In the evening the desktop, which a browser engine draws, was asked what it paints while nobody does anything. In 12 seconds it had painted 153 pictures and had used some 505 ms of the processor for them (run 49, generation 37).

The place that was painted most lay in the window of `tasks`. Its bars had a soft movement, `transition: width 0.4s`. The page looks every two seconds, and after each look it moved its bars for 0.4 s at 60 pictures a second. Six looks times 24 pictures are 144 of the 153. The movement was removed, and the bars jump now. None of this work was on the account of `tasks`. It was on the account of the browser, where it belongs by the rule of section 1.2, and where nobody would look for it.

That is a general limit of accounts. They say who did the work, and not who caused it.

## 4. What the laptop counts about energy

Power in watts is energy in joules divided by time. Intel's processors keep sums of energy in *model-specific registers*, numbers that only the kernel can read. Two readings and the time between them give the watts, as for the shares of section 1.3. Four of them count on this laptop:

| Register | What it counts |
|---|---|
| 611h | the *package*: the chip with cores, graphics and memory controller |
| 639h | all cores together |
| 641h | the graphics |
| 64Dh | the *platform*: the whole laptop, measured by the chip that charges the battery |

There is none for a single core. The manual lists the domains (Intel SDM, volume 3B, section 17.10.4), and a core is not among them. If there is none for a core, there is certainly none for a program that shares this core with others.

How good are they? The package counter and the platform counter grow in step when the processor works, which the neighbouring report shows. On the battery there is a third witness, the battery's own voltage and current. In run 42 it gave 12.95 W where 64Dh said 14.23, over 32 readings. So the platform counter says about 10 % too much. For a difference between two states this matters little. For the question "how long will the battery last" it does.

The battery's number has a weakness of its own: it follows slowly. Directly after the charger was pulled, a test compared the two and failed, with 16.9 W from the battery and 20.4 W from the counter. A minute later they were at 18.89 and 20.34.

## 5. Can the shares be turned into watts?

It would be convenient to multiply. If a program has the processor for 18 % of the time, and a busy processor takes so many watts, then the product is its energy. Run 36 has the numbers to try this. The laptop was on its battery, and each line is a mean of 12 s after 5 s of waiting:

| State | Laptop | Package | Busy |
|---|---:|---:|---|
| nothing | 20.34 W | 6.78 W | |
| the saver on the laptop's screen | 23.44 W | 9.37 W | saver 17.7 % |
| the saver on both screens | 26.57 W | 11.71 W | saver 35.7 % |
| nothing again | 20.74 W | 7.03 W | |

The package took 2.5 W more in the second line and 4.8 W more in the third, against the mean of the two empty ones. Divided by the shares, that is 13.9 and 13.5 J for each second in which the saver had the processor. The two agree well, and the method seems to work.

It does not work for other programs. In a test of another run one large core did nothing but calculate, for 100 % of the time, and the package took 7.36 W more. That is 7.4 J for a second, about half. The factor depends on the speed at which the core runs, on what the program calculates and how much memory it moves, and on whether the chip could have rested otherwise. These divisions are calculated for this report, and the runs had different kernels.

So the page of `tasks` shows shares and no watts. The energy of one program can be measured, but as in the table: with it and without it, everything else unchanged.

### 5.1 The energy of being woken

A program that hardly calculates can still cost energy. If it wakes the processor from its rest, the chip has to raise its voltage, fill its caches and wake the memory, and afterwards all of that goes back. For the energy it matters little what the program does in between. In a test, an otherwise resting chip was woken 100 and 1,000 times a second without any work, and each wake cost 1.3 and 1.5 mJ.

So the kernel keeps one more account, of *wakes*. Before each rest it notes for whom it has set the timer. The first line of its interrupt handler notes which interrupt came. After the rest it adds one to the row of whoever was the reason. The rows together have to give the number of rests, and in the first test, in the simulator, 982 rests had 982 reasons. On the laptop a test of about one second gave this list, in run 49:

```text
kernel the tick 852, program browser 62, program power.wakes 47, usb 0-4.1 13, program ec 10
```

The *tick* is a timer that wakes the kernel every millisecond, so that it can look whether there is something to do. Mostly there is nothing. Section 6 is about a rest without it.

## 6. Twenty watts for doing nothing

With the desk on its screen, a monitor on one USB-C port and a hub on the other, the resting laptop took 19.64 W. The package had 7.04 W of these. That gave two questions: why does a chip without work take 7 W, and who takes the other 12.6?

### 6.1 Inside the chip

One processor was woken a thousand times a second, and the seven others stood in the lightest state of rest. The kernel can choose both now while it runs, with one line at the prompt. The measurement compared the old way A with the new way B in the order A, B, A, B, because the power of a laptop changes by itself from one minute to the next. A difference counts only if it appears in both pairs. Run 49 gave

| How it rests | Laptop | Package | Wakes a second | Package at rest |
|---|---:|---:|---:|---:|
| light, with the tick | 19.64 W | 7.04 W | 988 | 0 % |
| deep, with the tick | 18.24 W | 6.08 W | 871 | 76 % |
| deep, without the tick | 17.82 W | 5.33 W | 110 | 91 % |

The laptop takes 1.8 W less, which is about 17 minutes more from a full battery. The guide of this work had predicted 2.1 W before the code existed. Three things in this table need a comment:

- The first line stands on one phase only. In the other one the owner pulled the monitor's plug and turned it round, and the laptop fell to 16.64 W. That was the missing monitor and no better rest.
- 25 to 45 wakes a second had been expected, and 110 were left. About 60 of them came from the browser that draws the desktop. It did not run on the laptop when the prediction was made.
- Without the tick the package saved 0.76 W, but the whole laptop only 0.42. Nobody has found the other 0.34 W. The ticket has three explanations and says what each of them predicts.

What wakes the browser when nothing moves? In one case it was a sign as small as a letter. The page of the prompt had an animation for a running line, and it went on in a window that nobody saw. In 5 seconds the browser painted 308 pictures of a place of 8 by 16 points. The animation stands still now.

### 6.2 Outside the chip

The screen's light, the monitor, the hub, the radios and the fan have no meter. For each of them there is only the difference between two states.

The first attempt was wrong. With the monitor's picture switched off for six seconds, the laptop took 0.82 W less, and the owner was told "0.8 W". But the chip had also done a little less in those seconds, for reasons of its own. Three phases in which nothing was changed show how much that matters:

| Nothing changed | Laptop | Package | Laptop less package |
|---|---:|---:|---:|
| first | 17.92 W | 5.50 W | 12.42 W |
| second | 17.44 W | 4.99 W | 12.45 W |
| third | 17.96 W | 5.42 W | 12.54 W |

The laptop's number moves by half a watt when nothing happens. The last column moves by 0.12 W. So for a part outside the chip one subtracts the package first, and compares then. The monitor's picture gives 0.4 W in this way, half of the first answer.

All differences of the day that were measured on this laptop:

| Part | Watts | How often seen | Run |
|---|---:|---|---|
| the monitor with the port that feeds it | 4.1 | once off, once on again | 36, generation 0 |
| sending the picture to this monitor | 0.4 | once | 49, generation 1 |
| the screen's light at 25 %, against its least | 0.5 | once | 49, generation 1 |
| the screen's light at 100 %, against 25 % | 1.8 | once | 49, generation 1 |
| the Wi-Fi card, ready and in no network | 0.2 | a few readings | 49, generation 2 |
| the same, joined to a network, nobody sends | 0.6 more, and 0.5 in the package | nine readings, once | 49, generation 2 |
| charging the battery with 34.7 W | 2.55 | once | 49, generation 2 |

Two of these were found by accident. The laptop was being read every four seconds, to learn how still its numbers are, when another program tried to join a network for the first time. The kernel's log and the watts moved in the same second. A joined radio that has nothing to say takes 1.15 W more than one that sleeps, more than twice the screen's light at 25 %. A likely reason is that our driver forbids the card to switch its receiver off between two signals of the access point. How much of the 1.15 W a permission would save is not known.

## 7. A service that weighs a plug

One could press a button "measure" and pull plugs in a fixed order. But things change all day by themselves. A monitor is taken away, a radio joins a network, somebody makes the screen brighter. Each of these is a measurement, if someone writes it down.

The service `power` takes a sample every two seconds. Since 25 December it also notes what is there: what hangs on the ports, how bright the screen is, what the two radios say about themselves. When this list changes, it compares:

```text
sample   -5 -4 -3 -2 -1 | 0 | 1  2  3 | 4  5  6  7  8
         before           ^   wait       after
                          the plug is pulled           16 s later: the result
```

The three samples after the change are thrown away, since a monitor looks for its picture in this time and a network for its address. The calculation is a subtraction of two means. The larger part of the function is about the cases in which it must say nothing (shortened from `judge()` in the service):

```js
  if (!one) return { why: "it was back too soon to be measured" };
  if (all.length > 1)
    return { why: `at the same time: ${all.map((m) => m.name).join(", ")}` };
  if (!one.kind) return { why: `${one.name}: the meters change with it` };
  if (before.length < COUNT)
    return { why: `${one.name}: nothing was measured before it` };
  if (one.kind === "light" && Math.abs(one.amount) < LEAST)
    return { why: `${one.name}: too small a change` };
```

The third line is for the charger and for the way in which the processors rest. Both change what the meters themselves say. The charging of section 6.2 shows why: 2.55 W appear outside the chip, and no part of the laptop has begun to work.

![The page of the service power with made-up numbers: 16.9 W, divided into cores, the rest of the chip, monitor, light, and a hatched part that is not known](_assets/f12-power-watts-by-part.png)

The numbers in this picture are made up, to test the page. Three things in it are meant to keep the reader from believing too much. Each part says how often it was measured, and "once" is a first value and no proof. A dash is a part that is there and that nobody has weighed. The hatched piece at the end is always shown and is called "not known".

What is tested is the arithmetic, against a made-up laptop whose parts take known watts. When this report was written, no plug had been pulled for it on the real one. The predictions stand in the project's diary: 4.1 ± 1 W for the monitor, 1.8 W for the light between 25 and 100 percent, and 1 ± 0.7 W for the hub, which is a guess.

## 8. Mistakes, and what found them

| What was believed | What was the case | What found it |
|---|---|---|
| The page is wrong, it shows 14.9 % for 30 % | the test's load used the wrong clock | a histogram of the steps between two readings |
| The program took 1.8 % or 108 %, so the kernel's account is broken | the computer around the simulator had taken the processor away | the same histogram: gaps of 24 ms with turns of 1 ms |
| The picture on the monitor takes 0.8 W | 0.4 W; the chip had changed by itself | three phases in which nothing was changed |
| The fan explains steps of 0.3 to 0.5 W | its number jumped between 2,607 and 3,150 while the watts stood at 12.5: an uneven reading | both numbers side by side |
| Without the tick 25 to 45 wakes a second are left | 110, about 60 of them from the browser | the account of wakes |
| "All 21 checks have passed", said the text of a commit | one of them failed in that commit, because the test expected an older order | it was run again; the service was right and the test was corrected |

The mistake with the fan deserves a second look. The explanation was plausible, the fan does run all the time, and nobody had measured it. It was already half written into the diary when the columns stood beside each other. The guess could be refuted within a minute, because both values had been recorded with the same clock.

## 9. What holds elsewhere

**On this laptop only.** All watts, and the joules for a wake. The register 64Dh does not exist on every processor. The seven unused processors were a property of this kernel at this time. Work on using all eight has begun, and then the accounts need one loop for each processor, and "100 %" needs a new definition.

**On other machines.** These points need no register and no special kernel:

- One reading of the clock that ends one account and begins the next leaves no gap. Two readings, one for the end and one for the beginning, lose the time between them at each change.
- An interrupt is where systems differ. Here an interrupt that ends a rest counts as rest until its handler is done. Linux has columns of its own for interrupts.
- A share of time does not say how much work was done. At a quarter of the speed the same calculation takes about four times the share.
- A part without a meter can be weighed by its absence, on any laptop that knows its battery's voltage and current. The measurement needs a quantity that stands still while nothing changes, and somebody has to check that it does.

## 10. Limits and open questions

- Three rules of the ticket have no result from the laptop: that the page agrees with two readings made by hand, that `tasks` takes at most 1 % there, and the small tile on the laptop's own screen.
- 0.34 W disappear between the package and the laptop when the tick stops. The first step to an answer is to change the state of rest and the tick one at a time, with the battery as a third meter.
- Of the 17.8 W that the laptop takes at rest, 5.3 are the chip's, about 4 belong to the monitor, and about half a watt to the light. Some 8 W have no name: the hub, the fan, the memory, the converters, the panel without its light.
- In the deepest states of the chip the counter 64Dh is in doubt, because something inside the chip has to add it up. The rule for these states is to use the battery's own charge as the witness.
- (Since 26 December the accounts cover all processors: section 12.)
- An event that one service sends to many is not counted as a question. A service that sends too many can be seen only through the time of its listeners.

## 11. Working rules

- Say what 100 % is, beside every percentage.
- Let the kernel add up and somebody else divide. Two readings answer questions that the kernel's author did not think of.
- Test a meter with a load that knows by itself what it has had.
- Count what does not calculate, too: questions and wakes.
- Before a difference is believed, measure the same thing twice with nothing changed. That gives the smallest difference that means something.
- Go back and forth between two states, and throw away a pair in which somebody has moved a plug.
- Always show the part that nobody can explain. A list whose sum is right by its form would hide it.

## 12. Added on 26 December: accounts for eight processors, and a program that seemed to grow

### 12.1 What 100 percent means now

Section 9 said that "100 %" would need a new definition once programs use more than one processor. They can now, for long calculations, if somebody allows it ([[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]). The kernel keeps its lists on the first processor only and lends the others to single threads.

The kernel's text `bench.load()` therefore has one more part, `out`: for each other processor, for how long threads were on it. The same time is also in the account of the program to which the threads belong. This gives an equation that can be checked:

```text
sum of all accounts  =  time on the clock  +  sum of "out"
```

On the page, 100 % is still one processor. With made-up accounts in which 70 and 50 % of two others are used, a program shows 157 %, of which 37 were on the first processor. A thin bar for each other processor stands under the main one.

Is the new account right? Each processor has a counter of its own that runs only while it is awake. On the laptop, two processors were awake for 86.7 and 85.3 % of the time by their own counters, and the kernel's account said 81.3 and 79.8. The rule had been fixed before: the counter may be up to 10 % of the time above the account, and hardly below it. The account counts the program's thread. What the processor does before and after it, such as fetching the thread and going back to rest, is time awake that belongs to nobody. The account is therefore a lower limit for the work of a processor.

Since the morning of 26 December the pages also say in words who uses which processor, and why no other one is used:

```text
Programs use one processor only.
Programs use one processor. No other one is needed now.
page uses processor 4, too.
```

The first line means that the switch is off, the second that it is on and nobody has asked. Before, both looked the same, seven resting processors, and the laptop's owner asked whether that was normal. A display that shows a state without its reason leads to exactly this question.

### 12.2 The question about memory

During the night of 25 to 26 December, free memory had fallen by about 1.1 MB a minute. That is a small number, and in some days it would fill the laptop. Which program was it?

A script read the memory of every service once a minute while nobody did anything. After 20 minutes the answer looked clear:

```text
free memory -1358.6 KB a minute, the programs' own +1135.7, over 20 minutes
  saver         +1151.7 KB a minute, 1368 to 44520 KB, up in 19 of 20 steps
```

The number agrees with that of the night. `saver` paints the picture that appears when nobody is there. Everything seemed to fit: name, rate and time.

A mean over time says nothing about the course. The script was changed so that it prints every value, and ran again for 34 minutes:

```text
saver, KB: 1368 1368 41436 41504 41512 41524 41524 41524 … 41532 41532
free memory, KB a minute: -2309.9 in the first half, -12.9 in the second
```

The program takes 40 MB once, when it begins to paint, and then stands still. From the first to the last value that is a straight line only for somebody who sees nothing but these two. "1,151.7 KB a minute" was the size of one step, divided by the length of the observation. With 34 minutes instead of 20 the same step became 416.9.

A second script then divided all pages into free ones, those of each program and those of the kernel, and let the machine work hard for eleven minutes on up to eight processors. The kernel took 71 more pages with the first load, the stacks of the seven other processors, and none after that.

So two suspects are cleared, and the question of the night is open. Its rate did not come back in either run. That the first number agreed with it so well was chance.

Two rules follow. When a quantity is said to grow, print its course, or at least the two halves. And a number that agrees with an earlier one confirms it only if the length of the measurement would not have changed it.

## Sources

All paths are in the private repository `/home/manuel/code/wesen/2026-12-24--f12-os`.

- Tickets in `ttmp/2026/12/25/`: F12-TASKS (`design-doc/01`, the rules and their notes; `reference/01-diary.md`), F12-LOW-POWER (`design-doc/02`, sections 3, 4, 12 and 14; `reference/01-diary.md`, steps 7 and 8), F12-POWER (`scripts/14-power-budget.py`).
- Code in `book/kern/devloop/`: `kernel/proc.c`, `kernel/load.c`, `kernel/wakes.c`, `js/services/tasks/service.js`, `js/services/power/service.js`, `js/tests/tasks.js`, `js/tests/power.js`.
- Runs in `notes/hw-runs/`, all of 25 December 2026: `cycle36-gen0-power-budget`, `cycle37-bench1`, `cycle42-sleep-S3-battery`, `cycle49-gen1-power-idle`, `cycle49-gen1-power-light-and-picture`, `cycle49-gen2-watts-of-the-radio-and-of-charging`, `cycle49-desk-at-rest`, `cycle49-gen37-tasks-paints`, `cycle49-gen39-first-step-of-smp`.
- Entries of the project's diary in `notes/diary/`: 2026-12-25-42, 61, 74 and 77.
- Intel, *Software Developer's Manual*, volume 3B, section 17.10; Linux man-pages 6.7, `proc_stat(5)`, for "steal". Both as cited in the entries above.

## Related notes

- [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
- [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep]]
- [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]]
- [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]
