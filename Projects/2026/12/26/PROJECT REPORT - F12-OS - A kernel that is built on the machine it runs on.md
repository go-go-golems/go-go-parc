---
title: "F12-OS: A kernel that is built on the machine it runs on"
aliases:
  - F12-SELF-BUILD report
  - Glimmung builds itself
tags:
  - project
  - operating-systems
  - reproducible-builds
  - virtualization
  - compilers
  - clang
  - testing
status: active
type: project
created: 2026-12-26
repo: 2026-12-24--f12-os
---

# A kernel that is built on the machine it runs on

Glimmung is a small operating system kernel for one laptop, the Framework Laptop 12. In its first days every version of it was compiled on another computer and sent over the network. On 26 December 2026 the laptop compiled its own kernel for the first time, compared the result with a second build, found all 8,257,352 bytes equal, and started it.

The compiler ran in a Linux guest inside of Glimmung. How that guest works is the subject of [[PROJECT REPORT - F12-OS - What Linux needs to find in a computer that a program plays]]. This report is about the question that comes after it: when a program that we did not write hands us a kernel, how do we know that it is ours? The answer was to demand equal bytes. Most of the work was to find out why two builds of the same source are not equal, although no instruction differs.

> [!summary]
> - The same source gave the same kernel, byte for byte, on two computers with clang 18.1.8 from two distributions, once the compiler's name had been taken out of the files.
> - Four things made builds differ: signatures of the tools, a library that records its options, a configuration file of the distribution, and objects left from an earlier build. None was a difference in what the compiler does with the code.
> - One wrong kernel had exactly the right length. It would have worked. Only the comparison of all bytes showed it.
> - The source goes in on one disk and the kernel comes out on another. The guest has no address of the laptop and can send nothing to it.
> - Tools in 26 seconds, build in 90, on one processor. Another service of the desk was not slower meanwhile.
> - Three hours later the laptop built without the internet, and a kernel with one changed sentence that no other computer had supplied. The sentence became three letters longer; 92,414 bytes of the file changed, and its size did not.
> - Not done: a change that a person types on the laptop's own page, and the browser.

## 1. The question

A compiler can be run anywhere. The difficulty begins with its result. A kernel owns the machine: it can write to every device. If the file is damaged, or if an option was missing when it was made, the machine may still start and fail an hour later.

Three ways to judge the file were possible.

| Way | What it shows | What it leaves open |
|---|---|---|
| start it and look | that it starts | everything that is rarely used |
| ask the guest for a checksum | that nothing was lost on the way out | whether the guest built the right thing |
| build it a second time elsewhere and compare all bytes | that both builds did the same | whether the compiler is right |

The third was chosen, with a rule that was written down before the run: the kernel is started only if all bytes are equal. There is no list of permitted differences. Such a list would have to be trusted as well, together with the program that applies it.

This works because a compiler decides nothing by chance. Its output depends on the source, on the options, and on whatever else it reads. The work consists in finding out what else that is.

## 2. The first comparison

The kernel is built by a shell script. It compiles C with clang, links with lld, and uses Python and Node for a few generated files. Programs and services lie inside the kernel's file as data. Everything together is one ELF file of some 8 MB.

Before anything was designed, the same archive was built twice on one computer: by the clang 18.1.3 of its Ubuntu, and by the clang 18.1.8 of an Alpine Linux that was unpacked in a folder. The two are different compilers, built by different people against different C libraries.

Both kernels had the same length. They were not equal. A small script then compared 279 files that the build leaves behind, section by section, and separated sections that are loaded into memory from those that are not. This distinction matters: without it, a harmless difference in every single file hides an important one in a few.

## 3. Four causes

### 3.1 Signatures

```text
0000 00556275 6e747520 636c616e 67207665  .Ubuntu clang ve
0010 7273696f 6e203138 2e312e38 20282b2b  rsion 18.1.8 (++
```

clang writes its name and version into a section `.comment` of each object. The linker adds its own. No program reads this section and it is not loaded. But 31 finished programs lie inside of our kernel as data, each with its signature, and so the kernel differed in 31 places.

### 3.2 A library that knows how it was built

SQLite keeps a list of its compile options, so that a program can ask for them. One entry is `COMPILER=clang-18.1.3`; the other build had an 8 at the end.

That is one byte in one object, and it became 6,477 different bytes of strings and 370 different bytes of addresses in the finished program. The linker merges equal strings of all objects and orders them by a hash of their contents. The changed string has another hash and goes to another place. Its neighbours move, and every instruction that refers to one of them has another address in it.

**The lesson is general:** the size of a difference in the result says nothing about the size of its cause.

### 3.3 A configuration file of the distribution

Alpine's clang reads `/etc/clang18/clang.cfg` before the command line. The file has the option `-fstack-clash-protection`, which adds instructions to functions with large local variables. This is a sensible choice for a distribution, and it is invisible in the command that one types. `CLANG_NO_DEFAULT_CONFIG=1` switches the file off.

### 3.4 What an earlier build has left

The build script does not compile the JavaScript interpreter again if nothing has changed. That saves time, and it was a mistake as soon as there were two kinds of build. In a folder that had been used for a normal build, the build without signatures took over the old, signed objects.

The result had 8,204,104 bytes, exactly as many as the right one. 13,951 of them were wrong. All of them were names or strings that had moved, so this kernel would have worked. It was found because a second build in a new folder had another checksum.

## 4. Taking the name out

Two short scripts stand in front of the compiler and the linker when an option of the build asks for it. In essence:

```sh
clang -fno-ident -U__clang_patchlevel__ -D__clang_patchlevel__=0 "$@"
llvm-objcopy --remove-section=.comment "$output"   # for a linked program
```

The first option leaves the signature out. The definition makes every 18.1.x call itself 18.1.0, which is what SQLite writes down. The last line removes what the linker adds.

With this, Ubuntu's clang 18.1.8 and Alpine's 18.1.8 produced the same 8,204,104 bytes. The normal build is not affected: its result was compared before and after, too.

A detail worth copying: a script named `clang` that calls `clang` must be certain not to find itself. It removes its own folder from the search path wherever it stands there, and it sets a variable that ends a second call at once. A script that starts itself without end fills the memory of a computer within minutes.

## 5. In and out without an address

The guest needs the source, 28 MB, and the laptop needs the kernel. The obvious connection is the network, since Glimmung has a web server. But behind the same address is a call that runs any script. Whoever may reach one path of the server may reach all.

```mermaid
flowchart LR
  subgraph H[Glimmung]
    S[(source archive)]
    C{equal?}
    N[next kernel]
  end
  subgraph G[Linux guest]
    T[tar x]
    B[build]
    O[tar c]
  end
  S -- disk, never written --> T
  T --> B --> O
  O -- disk in memory, read from outside --> C
  C -- all bytes --> N
  C -- one byte differs --> X[stop, say which file]
```

So the way in is a disk whose contents are a `tar` archive, without a file system around it. The way out is a second disk, empty at first, onto which the guest writes another archive. When it has finished, the program that started the guest reads that disk. A disk can be read from outside only if this was said when the machine was described; a disk with a person's data would not have the word.

The guest cannot begin anything by itself. It has a connection to the internet for its packages, and the kernel refuses it the laptop's own address and all private ones.

Glimmung calculates the SHA-256 of what it reads. The guest writes a report with a checksum of its own, and that one is only printed.

## 6. The run

| Rule, written before | Result |
|---|---|
| one object file is equal | yes |
| the kernel is equal | all 8,257,352 bytes |
| it takes over and answers, one generation higher, with the same checksum | after 7.1 s |
| the kernel on the memory card, which is started after a power cut, is unchanged | yes |
| another service answers at most 20 % slower beside the build | 166 µs, 179 without it |

Fetching and installing 74 packages took 26 seconds and 209 MB. The build took 90 seconds on one processor. The guest had been promised 3 GiB and never used more than half of one. 430,459 exits went through the monitor, which is an ordinary program; at 1.7 µs each that is 0.6 % of the time.

The new kernel shows nothing new. It is what the other computer had made of the same commit, and that was the purpose.

## 7. If it goes wrong

Three nets lie behind one another:

1. **Comparison.** One wrong byte, and nothing is started.
2. **The kernel's own check of its successor.** Checksum, ELF header, all segments inside the file and inside their place in memory, a mark, the version of the structure that is handed over. This finds a damaged file or the wrong kind of file. It cannot find a mistake in the program.
3. **The way back.** A new kernel that has no network for three minutes starts the one from the memory card. This happens only if the reason for the change begins with "a new kernel". Our design had chosen other words at first. With those the third net would not have been there, and nothing would have said so until the day it was needed.

## 8. What this does not prove

Equal bytes mean that two builds did the same. If clang 18.1.8 translates a line wrongly, both kernels have the mistake. If the source has one, both have it. And if the source had been changed on its way to both computers, they would agree about that as well.

More important for the next step: **equality needs a second build.** When somebody changes a line on the laptop, no other computer has that change. Something else has to be the reason for trust then: the unchanged source still gives the known bytes, the difference is confined to files that were touched, and the way back works.

## 9. Three hours later: a change

Two things were missing after the first run: a build that needs nothing from outside, and a source that differs from everybody else's. Both were done in the same night.

### 9.1 What lies on the memory card

| | What it is | Size |
|---|---|---|
| the tools | Alpine Linux with clang, the linker, Python and Node, one packed file system (squashfs with zstd) | 148,860,928 bytes |
| the source | the archive of one commit | 28,456,960 bytes |
| the changes | a folder with the changed files only, each one whole | here one file |

The guest mounts the tools read-only, with a layer in memory above them. It has no network. The 26 seconds of fetching and installing are gone.

The archive is never edited. A build unpacks it and then the folder of changes over it. This keeps the most important question cheap: what is different here? The answer is the list of a folder. With each changed file a database keeps the checksum of the original, so that a change made for an older archive is noticed and not silently applied to a newer one.

### 9.2 First the known result

Tools that lie on a card for weeks can be damaged or exchanged. The service that builds has the right checksum in its own text and calculates it before each build; for 149 MB this took 0.11 seconds. As a test, one byte was changed. The build refused, and showed both checksums.

Then the unchanged source was built, although nobody needed the result. It had to be the known kernel, and was: 6,221,640 bytes, all equal, after 96 seconds. This step carries the rest of the argument. When the tools, the way in, the way out and the archive have just produced the known bytes, a difference in the next build can come only from the change.

### 9.3 A mistake, then a sentence

A missing semicolon was reported with its file and line after 53 seconds, and nothing could be started. That is slow, because the build does other work before the compiler reads the changed file. A later version reads the changed files first; in the simulator this took the time from 125 seconds to 9.

Then a sentence that the kernel writes at its start was changed. 101 seconds later there was a kernel, and 6.5 seconds after its start it answered, with this line in its log:

```text
devloop: generation 86, with a file changed on this laptop: a new kernel, built on this laptop in a guest
```

A limit of this result: a script made the calls that the page on the laptop would make. The way behind the page is proved. A person at the page is still to come.

### 9.4 One sentence, 92,414 bytes

The new sentence is three letters longer. The file had exactly the same size, and 92,414 of its bytes were different. All of them follow from one mechanism.

The linker merges the strings of all objects and orders them by a number that it calculates from their contents. The changed sentence has another number, and it landed 18,711 bytes further back:

```text
before:  … | old sentence, 61 bytes | A A A A A A | B B B … | tables
after:   … | A A A A A A | new sentence, 64 bytes | B B B … | tables
```

| What moved | By |
|---|---|
| strings between the two places (A) | −61 |
| strings behind the new place (B) | +3 |
| tables behind the strings, aligned to 8 bytes | +8 |
| everything behind these, aligned to 16 | +16 |

Machine code contains the addresses of what it uses. Its length stayed the same, 703,484 bytes, but 4,159 addresses in it were different. Exactly one of them had moved by 18,711: the instruction that prints the sentence. The size of the file did not change because the next part begins at a multiple of 4,096, and there was room for 16 more bytes.

A script tests this explanation. It takes the old file, applies the moves, corrects each address, and compares with the new file. No place in code, strings, tables or data is left over. The first version knew only the shift of 16. Twelve table entries and five instructions did not fit, and they led to the tables that need only a multiple of 8.

**The consequence:** neither the size of a program nor the number of different bytes says how much was changed. A person who has to decide whether to start such a file cannot learn it from the file.

### 9.5 What takes the place of the second build

1. The unchanged source has just given the known bytes with the same tools.
2. The list of changed files stands beside the button that starts the kernel. A build by itself never starts anything.
3. A new kernel without a network for three minutes gives way to the one from the card. The kernel before says in a field of the data it hands over that its successor is new; the three words in a text, on which this had depended, are only read for older kernels.
4. The kernels on the card stay as they are until somebody says otherwise.

None of these finds a kernel that has a network and is wrong elsewhere. Then the power button is left, and the kernel from the card.

In this run the same change was built on the other computer as well, in a new folder. Both kernels were equal. That was a test of the method and no part of it.

### 9.6 The second build in half the time

A guest forgets its folder when it ends, so every build began with nothing. An hour later the guest gave back its whole folder beside the kernel, 78 MB, and the next guest went on in it. Six states of the source were built in a row, each once more on the other computer in a new folder. All six pairs were equal.

| | What was changed | Folder | Time |
|---|---|---|---|
| 1 | a sentence in the kernel | new | 100 s |
| 2 | and a line in a service | kept | 50 s |
| 3 | both taken back, a sentence in the interpreter's C | kept | 52 s |
| 4 | taken back, a comment in a header | kept | 53 s |
| 5 | taken back, a new file in the kernel, a sentence in the monitor | kept | 53 s |
| 6 | everything taken back | new, because a file is gone | 104 s |

The danger is an object that should have been made again. The linker takes it without a word, and the kernel then contains something that stands in no source file. Three rules keep this out:

- What has changed is decided by SHA-256. A file that goes back to its old text has an old time, and a comparison of times would see nothing. Every changed file therefore gets the present time.
- If a file is gone, the build begins in a new folder. Its object would otherwise be linked.
- There is a list of files for which old objects may stay. Everything that is not in it means a new folder. A list of the dangerous files would be wrong as soon as one was forgotten.

**One of the six tests could not have failed.** States 4 and 6 gave the same kernel. That is right, because state 4 only added a comment to a header, and a compiler makes nothing of a comment. But state 4 was there to show that objects are made again when a header changes. An old object would have had the same bytes, and the test would have passed. The state now adds a constant that every object with this header contains, and the script refuses a kernel that was there before. To be certain, the mistake was made on purpose: with objects that were too old, the comment gave the same kernel as with right ones, and the constant gave another.

On the other computer the same step had saved two thirds, 31 against 90 seconds. There 16 compilers work side by side; the guest has one processor. Measured with one processor, the other computer saved half as well.

## 10. What holds elsewhere

1. Before you compare two builds, separate what is loaded from what is not. Look at the second list last.
2. Look for names, versions, options, paths, times and leftovers. Most differences are one of these.
3. Try the comparison with two compilers of different origin early. It costs an hour, and it decides which proof is possible.
4. The same length is no evidence. Neither is "it runs".
5. When there are two kinds of build, the folder has to know which one it was used for.
6. Give a guest disks instead of addresses if it only has to take something and return something. There is less to forbid.
7. Test a safety net by its trigger. Ours depended on three words in a text.
8. Before you build something new, build something known with the same tools in the same place. It costs one more build and rules out everything but the change.
9. Keep changes apart from the original. A list of changed files is worth more than a comparison of two programs.
10. Ask of each test what it would say if the mistake were there. Then make the mistake once, and look.

## 11. What is missing

- **A person at the laptop's own page** who changes a sentence, builds and starts it.
- **A cold start with a change on the card.** The card's kernel has to come back, and the change has to be there still.
- **The browser.** Its engine alone took 15.7 hours of processor time on the build machine, against 90 seconds for the kernel.
- **The Linux that is installed on the laptop's own drive.** It was the original wish, lies on an encrypted partition, and was not touched.

## Where things are

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/build.sh` and `host/nameless/`: the build, and the two scripts that leave the names out
- `book/kern/devloop/user/guest/disk.c`: the disks of the guest, and the way out
- `ttmp/2026/12/26/F12-SELF-BUILD…`: the guide, the diary; `scripts/recipe` runs in the guest, `03-compare.py` compares two builds, `04-laptop.py` does the whole run
- `book/kern/devloop/js/kept/source/`: the service that builds on the laptop, with its page
- `scripts/08-source.py` of the ticket judges the changed kernel, `scripts/13-one-sentence.py` explains the bytes that differ
- `notes/hw-runs/2026-12-26-cycle50-our-kernel-built-on-the-laptop.txt` and `2026-12-26-cycle50-a-kernel-changed-on-the-laptop.txt`: the records of both runs
