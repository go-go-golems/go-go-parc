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
> - Not done: a change that was typed on the laptop, a build without the internet, the browser.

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

## 9. What holds elsewhere

1. Before you compare two builds, separate what is loaded from what is not. Look at the second list last.
2. Look for names, versions, options, paths, times and leftovers. Most differences are one of these.
3. Try the comparison with two compilers of different origin early. It costs an hour, and it decides which proof is possible.
4. The same length is no evidence. Neither is "it runs".
5. When there are two kinds of build, the folder has to know which one it was used for.
6. Give a guest disks instead of addresses if it only has to take something and return something. There is less to forbid.
7. Test a safety net by its trigger. Ours depended on three words in a text.

## 10. What is missing

- **A change that is typed on the laptop.** This is the next step.
- **A build without the internet.** The tools have to stay on the memory card, with a checksum.
- **The browser.** Its engine alone took 15.7 hours of processor time on the build machine, against 90 seconds for the kernel.
- **The Linux that is installed on the laptop's own drive.** It was the original wish, lies on an encrypted partition, and was not touched.

## Where things are

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/build.sh` and `host/nameless/`: the build, and the two scripts that leave the names out
- `book/kern/devloop/user/guest/disk.c`: the disks of the guest, and the way out
- `ttmp/2026/12/26/F12-SELF-BUILD…`: the guide, the diary; `scripts/recipe` runs in the guest, `03-compare.py` compares two builds, `04-laptop.py` does the whole run
- `notes/hw-runs/2026-12-26-cycle50-our-kernel-built-on-the-laptop.txt`: the record
