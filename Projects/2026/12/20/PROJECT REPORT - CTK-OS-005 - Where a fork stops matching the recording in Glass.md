---
title: "Where a fork stops matching the recording in Glass"
aliases:
  - CTK-OS-005 report
  - Glass in compiler-toolkit
type: project-report
created: 2026-12-20
date: 2026-12-20
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/ctk-os-research
ticket: CTK-OS-005
tickets: [CTK-OS-005, CTK-OS-004]
branch: ctk-os/research
revision: "30a1348"
tags: [project, compilers, operating-systems, glass, continuations, debugging, webassembly]
status: implemented
---

# Where a fork stops matching the recording in Glass

At request 2 of a recursive program, change an answer from 10 to 25. The computation finishes with a new result, 225. At request 2 of a file reader, change a successful read to end of file. The computation reaches request 3 and stops. Both edits are valid. Why can Glass compute an answer in one case and only show the next question in the other?

> [!summary]
> Glass resumes compiled WebAssembly at the point before a recorded reply. A fork can substitute one answer. Every later request must still match the call recorded at that position. When the calls diverge, Glass retains the newly reached state and withholds the unrelated answer.

## Read a stop before supplying its answer

The browser contains two example recordings. Open **tree** and select request 2. The program began as `tree(3)`. At the selected stop it is evaluating a subtree of depth one. The current request, `os.ask(1)`, has been issued. The recorded answer is visible beside it. That answer has yet to become a value in the suspended computation.

![Glass at request 2 with three saved frames, os.ask(1), recorded answer 10 and original result 210.](_assets/ctk-os-005-glass-original.png)

*Figure 1. A reconstructed stop in the original recording.* The left column groups calls by the worker that handled them. The center shows the three suspended frames, outermost first. The right column identifies alpha’s first generation. The result at the top belongs to the entire recorded run.

The first two frames contain 3 and 2. Each caller needs its depth after its recursive call returns. The innermost frame contains 1 and 0. The first value is the current depth. The second is the completed left subtree’s result. These are precisely the values needed to continue from this point. The debugger can display them because Courier records logical call frames at chosen stopping points.

A reconstructed stop and a saved checkpoint have different origins. Glass runs the program from its entry, obtains the pending call and captures an image before delivering the recorded reply. If the journal contains a save or park for this request, Glass compares that image with the saved bytes. Otherwise the state comes from reconstruction alone. Figure 1 shows a reconstructed 208-byte image.

## Predict the result of a fork

The tree program has a leaf case and a recursive case. Each occurrence of `ask` is a separate request, even when two subtrees have the same depth. The program evaluates the left branch before asking for the value at the current node.

```text
tree(d):
    if d == 0:
        return ask(0)
    left = tree(d - 1)
    here = d * ask(d)
    right = tree(d - 1)
    return left + here + right
```

In the recording, the reply at depth d is 10 times d. The eight leaves contribute zero. Four nodes of depth one contribute 40 in total, two nodes of depth two contribute 80, and the root contributes 90. The full result is 210.

Choose **Replay from #02**. The resumed computation also produces 210. Enter 25 in **Override reply** and select **Fork & resume**. The substituted answer changes a single term by (25 − 10) × 1. Neither the recursive structure nor the argument to any later call depends on that term. All remaining requests therefore match.

![Glass shows a local fork at request 2 with answer 25, original result 210 and fork result 225.](_assets/ctk-os-005-glass-fork.png)

*Figure 2. The selected image is still 208 bytes.* The edit changes the answer supplied to that image. The authority panel has no recorded owner for the local fork. The browser never requested admission from the running system.

The root gives a useful second measurement. Request 8 asks at depth three. Its only frame contains the depth 3 and the completed left result 60. Increasing the answer by the same 15 now changes the result by 45. These are the results of running `Trace.resume` on the bundled tree recording.

| Request | Depth | Original reply | Supplied reply | Result |
| --- | ---: | ---: | ---: | ---: |
| 2 | 1 | 10 | 10 | 210 |
| 2 | 1 | 10 | 25 | 225 |
| 8 | 3 | 30 | 25 | 195 |
| 8 | 3 | 30 | 45 | 255 |

## Compare two states at request 3

Return to the recording and choose **wc**. Request 1 opens a file and obtains handle 3. Request 2 reads 32 bytes into guest address 256. At request 3 the guest wants to print a progress character. The screenshot shows several ways of checking which effects have already happened.

![The original wc request 3 calls os.putc(46). Address 0x100 contains file bytes and handle 3 has a cursor of 32.](_assets/ctk-os-005-glass-wc.png)

*Figure 3. A verified 238-byte save.* The changed words begin at hexadecimal address `0x100`. The file cursor is 32. The console is empty because the selected stop precedes the reply to `os.putc(46)`. Character 46 is a period.

Move back to request 2 and choose **Fork at EOF**. Glass supplies a zero count and zero data bytes. The loop terminates immediately. The next operation closes the file. Compare the following screen with Figure 3 at the same request number.

![The EOF fork stops at request 3 with os.close(3), a zero cursor, no modified words and the reply withheld.](_assets/ctk-os-005-glass-eof.png)

*Figure 4. Request 3 now means close.* The fork reaches a different call site with a 182-byte image. The handle still exists because the close has yet to receive an answer. The cursor remains at zero and the memory panel reports no changed words.

The third recorded answer belongs to a print operation. Even if two operations return the same number of result words, their effects may differ. Reusing the old answer here would make the debugger attribute a console write to a close. Stopping at the first unmatched call exposes the exact point at which the recording no longer supplies evidence for the fork.

## How replay keeps service effects separate

`Trace.resume(n, replacement)` thaws the selected image in a fresh WebAssembly instance and keeps the earlier stops as a prefix. The worker and the debugger use the same `outgoing` routine to build the request, including the guest bytes sent by the call. The debugger compares that request with the recorded operation, arguments and payload before calling `deliver`. The override is consumed once. The next iteration must consult the recording again.

`Trace.inspect(run, n)` reconstructs the visible handles and console from replies preceding n. This ordering explains both the empty console in Figure 3 and the live handle in Figure 4. The inspector has no channel for sending a request to a file service. An exported recording can still contain file contents, program arguments and output. Keep the HTML private when working with real journals.

## Reproduce the figures

Use Node 24 in the compiler-toolkit checkout at `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/ctk-os-research`. After installing the workspaces with `npm ci`, run `npm run build -w os/glass` and open `os/glass/dist/glass.html`. These screenshots came from the two bundled recordings with network access disabled in the browser. The labels alpha and beta describe the example’s in-process workers. The separate [[PROJECT REPORT - CTK-OS-003 - Moving compiled processes between machines with Courier - A Technical Deep Dive|Courier report]] covers the measured transfer between physical hosts.

- `os/courier/examples/programs.ts` defines the recursive guest and the multiplier in the tree experiment.
- `os/glass/src/record.ts` generates the examples and groups a journal’s decisions by process.
- `os/glass/src/trace.ts` reconstructs the run, verifies saves and stops when a call differs.
- `os/courier/src/replay.ts` builds outgoing calls and applies reply data to guest memory.
- `os/glass/src/app.tsx` renders the request list, decoded frames, memory, console and authority.
- `ttmp/2026/12/19/CTK-OS-005--glass-time-travel-debugger-for-courier/scripts/check-ui.py` exercises both recordings in an offline browser.
