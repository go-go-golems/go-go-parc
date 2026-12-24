---
title: "Why drawing text made a remainder wrong"
aliases: ["GENODE-068 crash", "MMX without emms in Skia", "5.5 % 2 is NaN after a repaint"]
tags: [article, project, debugging, x86, gcc, skia, v8, blink]
type: article
status: active
created: 2026-12-24
repo: /home/manuel/code/others/sculpt-lab/g66
tickets: [GENODE-068]
---

# Why drawing text made a remainder wrong

In our Linux build of Blink, the JavaScript expression `5.5 % 2` sometimes gave `NaN`. It did so once after each repaint of a window that contained text. The next evaluation gave `1.5` again.

The fault became known through a crash in a different place. The desktop shell ended with a segmentation fault whenever it switched from Tiles to Atlas. This report follows the crash to its cause, which lies in the machine code that a compiler wrote for the text drawing of Skia. No line of C++ or JavaScript in the system is wrong.

> [!summary]
> - **Cause.** GCC 13.3 moved 64-bit values through MMX registers in four functions of Skia. Three of them draw text masks. It did not add the instruction `emms`, which has to follow such a use.
> - **Effect.** The MMX registers share their storage with the x87 floating point registers. After each repaint the x87 unit treated all its registers as occupied, and the next `fprem` instruction returned `NaN`.
> - **Crash.** V8 used that `NaN` as an index into a table of digits while it evaluated `Math.random().toString(36)`, which React does when it starts.
> - **Fix.** The Linux build now compiles Skia with `-mno-mmx`. No function that the compiler wrote uses these registers any more.
> - **A visible sign was missed.** Gradients had lost their first color since the first pictures of this build, including one that was published.

## 1. The program in which it happened

The project runs the applications of a Genode desktop on Linux. Each window is a process of its own that contains Blink, V8 and Skia. **Blink** calculates the layout of an HTML page. **V8** executes its JavaScript. **Skia** draws the result into memory, here with the processor and without a graphics card.

All three run on the same thread. The main loop of a window handles input, lets V8 run, and then draws if something has changed:

```
repeat
    receive input                 → Blink → V8 runs event handlers
    run timers and promises       → V8
    if the page has changed
        calculate the layout      → Blink
        draw into the picture     → Skia
```

This order matters for the fault. State that Skia leaves in the processor is still there when V8 runs next.

The desktop shell is such a window too. Its page contains two window managers, Atlas and Tiles, and the keys Alt+W switch between them. A switch starts the other one again from its JavaScript bundle, which includes React.

## 2. What was known at the beginning

After Alt+W the shell disappeared and a new one started, because the launcher restarts a shell that has ended. The picture therefore showed Tiles before and after the key, as if nothing had happened. Only the log had the line `Tiles ready` twice.

The window program did not say why a client had ended. A few added lines made it wait for the exit status, and then it reported:

```
display: the shell ended by itself with status 139
```

The value 139 is 128 + 11, and signal 11 is a segmentation fault. It happened on every switch.

### Getting one address out of a sandbox

The usual tools did not work here. This computer does not allow a debugger to attach to a process that it did not start, the sandbox starts the process, and core files go to a system service. A signal handler inside the program was the remaining way. Its first versions printed nothing, for two reasons that had nothing to do with the crash:

- `backtrace_symbols_fd` writes with the system call `writev`. The filter of the sandbox forbids that call.
- `backtrace` itself did not return from the handler. I did not examine why.

The version that worked first writes the registers with `write` and only then attempts anything else:

```c
static void crashed(int, siginfo_t *info, void *context)
{
    auto &r = static_cast<ucontext_t *>(context)->uc_mcontext.gregs;
    /* print info->si_addr, r[REG_RIP] minus the start of the program, r[REG_RSP] */
    ...
}
```

One instruction address is enough when a copy of the program with symbols exists. `addr2line` gave the function:

```
FAULT address=0x61587cf30c40 rip=0x256da87 thread=2 pid=2
v8::internal::DoubleToRadixCString(double, int)
```

## 3. From a number to an invalid address

`DoubleToRadixCString` implements `Number.prototype.toString(radix)`. React calls it once when it starts, to give its internal properties an unpredictable name:

```js
const randomKey = Math.random().toString(36).slice(2)
```

The function converts the part before the decimal point digit by digit. Each digit is a remainder:

```cpp
do {
  double remainder = modulo(integer, radix);
  buffer[--integer_cursor] = chars[static_cast<int>(remainder)];
  integer = (integer - remainder) / radix;
} while (integer > 0);
```

`Math.random()` is smaller than 1, so `integer` is 0, and the remainder of 0 divided by 36 is 0. The table `chars` has 36 entries. With a correct remainder this code cannot read outside the table.

The machine code shows what happens with an incorrect one:

```
fprem                      calculate the remainder
fstpl  -0x8c8(%rbp)        store it
cvttsd2si %xmm1,%eax       convert it to an integer
cltq                       extend it to 64 bits
movzbl (%rsi,%rax,1),%eax  read the digit        ← the fault
```

The instruction `cvttsd2si` has a defined result for a value that does not fit, and for `NaN`: the smallest 32-bit integer, −2,147,483,648. The next instruction then reads two gigabytes before the table.

So the remainder was probably `NaN`. The question was how `0 mod 36` can be `NaN`, and why only on the second start of React.

## 4. Two sets of registers in one storage

The answer needs some knowledge of old parts of the x86 processors.

The **x87 unit** is the original floating point unit. It has eight registers that work as a stack. An instruction such as `fldl` puts a value on top, and `fstpl` removes one. For each register the processor stores a **tag** that says whether it is occupied. Loading a value into an occupied register is a stack fault. In the usual configuration the processor does not raise a signal for that. It puts `NaN` into the register and sets a bit in the status word.

Compilers for 64-bit x86 calculate with the newer SSE registers, called `xmm0` and so on. The x87 unit is still used for a few operations, because SSE has no instruction for them. The remainder is one: `fprem`.

**MMX** is an extension from 1997 for calculations with several small integers at once. Its eight registers `mm0` to `mm7` are not separate. They are the lower 64 bits of the eight x87 registers. Every MMX instruction except `emms` marks all eight as occupied and sets the top of the stack to 0. The instruction `emms` marks all of them as empty.

This leads to a rule in the calling convention for 64-bit x86 systems: a function that uses MMX registers has to execute `emms` before it returns or calls another function. Otherwise the next function that uses the x87 unit finds a full stack.

A small program shows the consequence without Blink. It moves a value through `mm0`, as the disassembled code does, and then calculates a remainder three times:

```
start                        top 0, registers 0 to 7: ........, stack fault 0
5.5 % 2 = 1.5
after a move through mm0     top 0, registers 0 to 7: xxxxxxxx, stack fault 0
5.5 % 2 = -nan
5.5 % 2 = 1.5
5.5 % 2 = 1.5
after three remainders       top 0, registers 0 to 7: xxxxxx.., stack fault 1
```

Only the first remainder is wrong. It loads two operands into occupied registers and gets `NaN` for both. Afterwards it removes them from the stack, which marks these two registers as empty. The second remainder uses the same two registers and finds them free. Each new MMX instruction starts this again.

## 5. Evidence from the running program

The explanation makes predictions, and each can be tested.

**The state at the crash.** The signal handler can read the saved x87 state of the interrupted program. It reported:

```
FPU control=37f status=3841 tags=9f
```

In the status word `3841`, bit 6 is the stack fault, and bit 0 means an invalid operation. The tags `9f` say that six of eight registers were occupied. Forgetting to remove one x87 value would occupy one register. All eight, minus the two that `fprem` had just released, point to MMX.

**The place that leaves it.** A probe after each call into Blink read the tags. It was silent after input, timers and JavaScript, and reported full registers after every call of `blink_paint`, in every window.

**The effect on ordinary JavaScript.** A few lines in the page evaluated `5.5 % 2` six times with pauses of 150 ms. Text was drawn in between. This is the output of four processes:

```
5.5 % 2 = 1.5 NaN NaN NaN 1.5 1.5
5.5 % 2 = 1.5 NaN 1.5 1.5 1.5 1.5
5.5 % 2 = 1.5 NaN 1.5 1.5 1.5 1.5
5.5 % 2 = 1.5 NaN 1.5 1.5 1.5 1.5
```

This also answers why the first start of React succeeded. Nothing had been drawn yet.

```mermaid
sequenceDiagram
    participant S as Skia
    participant F as x87 registers
    participant V as V8
    Note over F: empty
    V->>F: first start of React: 0 mod 36
    F-->>V: 0
    S->>F: draw text: mm0, mm1, no emms
    Note over F: all eight occupied
    V->>F: Alt+W, React starts again: 0 mod 36
    F-->>V: NaN, two registers released
    Note over V: index −2147483648, segmentation fault
```

## 6. Who used the MMX registers

Skia's source contains no MMX instruction at this place. A disassembly of the whole program lists the functions that use the registers. Most are hand-written decoders for video formats, which do not run in these windows. Four were compiled from C++. One blends rows of pixels, and three were variants of one function template, `Sk4px::MapDstAlpha`:

```
movdqa -0x30(%rbp),%xmm7
movq   -0x30(%rbp),%mm1        load 8 bytes into an MMX register
paddw  %xmm3,%xmm0
movq2dq %mm1,%xmm3             copy them to an SSE register
```

This template combines a color with a **mask**, a small image of coverage values between 0 and 255. Skia draws the letters of small text in this way. The loop handles eight pixels at a time, then four, then two, then one. Two pixels are 64 bits, the size of an MMX register.

GCC treats 64-bit vectors as values that can live in SSE or in MMX registers. When it assigned registers in this function, it chose `mm0` and `mm1` as intermediate storage. It did not add `emms`. The C++ code gives no hint of this, and neither compiler warnings nor sanitizers report it.

GCC's bug tracker has a report about the same class of fault, [bug 44578](https://inbox.sourceware.org/gcc-bugs/20100618104613.1639.qmail@sourceware.org/T), "GCC generates MMX instructions but fails to generate emms". I did not find a report about this exact case, and I have not reported it.

### Why the remainder reached the x87 unit

V8 generates `fprem` for the operator `%` with values that are not small integers. That explains the JavaScript expression. `DoubleToRadixCString` is C++ code and calls the library function `fmod`. The build uses the option `-fno-math-errno`, which says that nobody reads the error variable of mathematical functions. GCC then replaces the call by `fprem` completely. Without that option GCC still emits `fprem`, and calls the library in addition for special cases.

The program has 85 functions that contain `fprem`. They calculate angles of gradients, hues of colors, positions in animations, dashes of lines, dates and conversions of numbers. Each of them could have received the one wrong remainder after a repaint.

### Why the original system was not affected

The version of this program for Genode is compiled with GCC 14.2 and other options. A search in its machine code finds none of these places. I did not test whether the newer version or the other options make the difference. The Linux version from Ubuntu is GCC 13.3.

## 7. The sign that was visible all the time

After the fix, the title bars in the new pictures faded from pink to cyan. In all earlier ones they were cyan.

![The title bar and the progress bar of Tasks. Before the fix both are cyan. After it they begin with pink.](_assets/genode-068-gradient-before-after.png)

*The same application before and after the fix. The number of tasks differs because the second picture comes from a test that adds one.*

A CSS gradient has an angle, and Blink begins with `angle = fmodf(angle, 360)`. After that it compares the angle with 0, 90, 180 and 270. `NaN` is equal to none of them, so the general formula calculates both end points from `NaN`. The function is one of the 85. That the last color then fills the whole area is what the pictures show. I did not follow this last part through Skia.

The picture in the earlier report on this port, [[PROJECT REPORT - GENODE-066 - Running Fleet applications as native Linux windows - A Technical Deep Dive]], has the same fault in the line under "Add a task". I looked at those pictures many times and took the plain color for the design.

The tests did not notice it either. The tests of the application logic run the interface in another browser, and the window tests check processes, keys and memory. None compared a picture with one from the original system.

## 8. The fix, and a check that first proved nothing

The build description for Linux now contains one more patch, for the configuration of Skia:

```python
config("skia_library_config") {
  cflags = [ "-mno-mmx" ]
```

The option forbids GCC to use the MMX registers. Skia needs no MMX instruction, so nothing is lost. Compiling its files again took 93 seconds on a machine with 32 threads.

The alternative was an `emms` at the end of `blink_paint`. It would have cured these symptoms, and it is one line. But it leaves functions in the program that break the calling convention, and a new call path to them would bring the fault back. `emms` in the wrong place also hides that something is wrong elsewhere.

The next question was whether other compiled code does the same. A script disassembled all 10,962 object files and reported zero functions of a compiler with MMX registers. That number was worthless. The script recognized compiled files by the signature of GCC, and the build uses `-fno-ident`, which removes this signature. The script had skipped the files it was meant to examine.

The corrected script excludes files with the signature of the assembler NASM instead. It also compiles one file of Skia a second time without the new option, as a control:

| Files | Functions with MMX registers |
|---|---|
| Control, compiled the old way | 3 |
| FFmpeg and libvpx, with their hand-written decoders | 310 |
| libaom, assembler | 1 |
| All others | 0 |

The control shows that the method finds the fault. Video decoders have their own rule: they execute `emms` once after a frame instead of in each function. I did not check whether they follow it, because these windows play no video.

With the new program, the test of section 5 printed `1.5` six times in each process, and the probe found no occupied register after any repaint. Ten switches between Atlas and Tiles in a row ended no process.

## 9. What can be learned from it

- **Processor state is shared between all code of a thread.** Skia and V8 have no common data at this place, and both are correct as C++ programs. They still depend on each other through eight tags in the floating point unit.
- **An effect that repairs itself looks random.** The first remainder after a repaint failed and freed the registers for the next one. A test that evaluated the expression twice in a row could have passed or failed depending on the time of the last repaint.
- **Reading the exact state was faster than guessing.** The status word and the tags distinguished MMX from a forgotten x87 value, and a probe after each step named the function in one run.
- **A check that finds nothing needs a control.** Zero results had two explanations, and only a file with the known fault separated them.
- **Pictures have to be compared with a reference.** The wrong gradients were in every picture from the first day. Looking at them without a correct picture beside them did not reveal it.

## Sources

- Code: branch `genode-066-native` in `/home/manuel/code/others/sculpt-lab/g66`, commit `85e6c55`, file `repos/gems/experiments/blink/linux-patches/skia/BUILD.gn.patch`.
- Ticket GENODE-068, scripts `02-mmx-check.sh` (all object files), `03-mmx-in-program.py` (a finished program without symbols) and `05-x87-after-mmx.c` (the small program of section 4).
- V8: `src/numbers/conversions.cc`, `src/compiler/backend/x64/code-generator-x64.cc` (`kSSEFloat64Mod`). Skia: `src/core/Sk4px.h`. Blink: `renderer/core/css/css_gradient_value.cc` (`EndPointsFromAngle`).
- Versions: Chromium 122.0.6261.171 with V8 12.2.281.28, compiled from source with GCC 13.3.0 of Ubuntu 24.04.
- [GCC bug 44578](https://inbox.sourceware.org/gcc-bugs/20100618104613.1639.qmail@sourceware.org/T), MMX instructions without `emms`. [GCC bug 115374](https://inbox.sourceware.org/gcc-bugs/bug-115374-4-W7bPfE9Mhe@http.gcc.gnu.org%2Fbugzilla%2F), `fmod` and a `NaN` from `fprem`.
