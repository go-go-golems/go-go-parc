---
title: Character positions and resource lifetimes in a Common Lisp compiler
aliases: [CTK-CL-014C]
tags: [article, project, compiler-toolkit, common-lisp, streams, compilers, input-output]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Character positions and resource lifetimes in a Common Lisp compiler

A Lisp program opens a file containing three characters. It reads one character and asks for the position. The result is four. A reader processing the same text on a JavaScript host places the end of that character at offset two. A Lisp program reading the text from a string reports position one.

All three answers are useful. A file operation needs an address from which the host can resume. The compiler needs to identify a region of its source. A string operation needs a place from which to take the next character. The implementation of a stream has to preserve each of these meanings even when a reader macro calls back into Lisp, asks for a second character and puts it back.

This article traces the implementation in CTK-CL-014C. It concerns the interactive Common Lisp compiler in `apps/common-lisp`. [[CTK-CL-011]] describes the bytecode machine, [[CTK-CL-012]] describes its expansion and compilation phases, and [[CTK-CL-013]] explains nonlocal control flow. The input and output work uses all three. It also provides an example of how to use the compiler toolkit for a language embedded in a string. The compiler for FORMAT separates the analysis of the control string from the execution of the resulting program.

## Observing position

Suppose the file `words` contains the UTF-8 encoding of `😀αZ` with no line terminator. Consider this program.

```lisp
(with-open-file (in "words")
  (values (char-code (read-char in))
          (file-position in)
          (format nil "~A" (read-line in))))
```

The first expression obtains the code of the initial character. The second observes the position before another read. READ-LINE returns the remaining text and a secondary value indicating the absence of a line terminator. As an ordinary function argument, this call contributes only its primary value. FORMAT with a NIL destination returns the formatted string. The enclosing VALUES produces the packet `128512`, `4` and `"αZ"`. The executable example in `scripts/06-streams.mjs` checks all three values.

The following table shows the three positions immediately after each step. A Unicode scalar is one character in this implementation. The host uses UTF-16 code units in strings. The file uses octets.

| Text consumed | Lisp string | JavaScript source | UTF-8 file |
|---|---:|---:|---:|
| Empty | 0 | 0 | 0 |
| 😀 | 1 | 2 | 4 |
| 😀α | 2 | 3 | 6 |
| 😀αZ | 3 | 4 | 7 |

There is a second distinction within each unit. A program can inspect the next character with PEEK-CHAR. To answer, the implementation may already have read the entire file into a buffer. The visible position must still refer to the character that the program has yet to consume. A correct implementation therefore distinguishes the byte interval in its cache from the byte at which the next operation starts.

A string stream has its own initial index. When WITH-INPUT-FROM-STRING starts at a nonzero index, FILE-POSITION can count the characters consumed from that initial point. The optional `:INDEX` place must identify the point in the original string. One application of this distinction is a parser that recognizes part of a larger string and passes the original string and the resulting index to a second parser.

## The objects shared by the reader and the runtime

The bytecode machine represents Lisp objects by words. A word can refer to a managed object whose references are traced by the collector. A host needs additional state to implement a stream. For example, a descriptor, a buffer and a decoding position are useful to a file stream. A synonym stream needs a symbol that the machine can look up in the current dynamic bindings.

`Streams` in `src/world/streams.ts` associates a record in the Lisp heap with a host description of the operation. This description has a discriminating field called `kind`. The register operation tells the heap how to visit any Lisp references retained by the host description. The stream remains an ordinary Lisp value. A program can put it in a list, pass it to a callback, retain it through a closure or bind it to a special variable.

```mermaid
flowchart TD
    Form["Reader or evaluated Lisp operation"] --> Binding["Resolve the stream designator"]
    Binding --> Word["Lisp stream record"]
    Word --> Port["Live port state"]
    Port --> Syn["Synonym symbol"]
    Syn --> Lookup["Lookup in dynamic bindings"]
    Lookup --> Word
    Port --> Group["Composite with borrowed children"]
    Group --> Word
    Port --> Text["String or host text cursor"]
    Port --> Cursor["FileCursor"]
    Cursor --> Handle["Provider byte handle"]
```

The entry points `Streams.input` and `Streams.output` resolve a designator. An omitted stream or NIL selects the current standard input or output. T selects the terminal stream. An explicit stream object is already a target, although it may represent a composition of other streams.

The distinction between an object and its current destination is visible in this example.

```lisp
(let ((a (make-string-output-stream))
      (b (make-string-output-stream))
      (s (make-synonym-stream '*standard-output*)))
  (let ((*standard-output* a)) (write-string "a" s))
  (let ((*standard-output* b)) (write-string "b" s))
  (values (get-output-stream-string a)
          (get-output-stream-string b)))
```

The two results are `"a"` and `"b"`. The word representing S stays the same. Each write resolves the symbol in the dynamic extent of the corresponding LET. Resolving the symbol when MAKE-SYNONYM-STREAM runs would give both operations the wrong destination.

### Traversing a graph with repeated edges

A broadcast stream sends output to each member in order. Suppose X and Y are two string output streams, A broadcasts to X and Y, and B broadcasts to A and X. One write to B must reach X twice. There are two paths to X. A set of every object previously visited during the operation would discard the second visit.

A dynamic synonym can also refer to itself. The implementation must distinguish this situation from legitimate multiple visits. `Streams.walk` maintains the set of composite nodes on the current path. The algorithm below omits value and direction checks.

```text
visit(stream, operation)
    port = live state of stream
    if port is a leaf
        return operation(port)

    if stream belongs to active
        signal a stream error for this cycle
    add stream to active
    try
        if port is a synonym
            return visit(dynamic value of port.symbol, operation)
        return operation(port, visit)
    finally
        remove stream from active
```

A branch leaves the set on completion, including when a Lisp transfer leaves the operation. The operation decides which edges to follow. FRESH-LINE has to examine the column of each output independently. A destination already at the beginning of its line needs no additional newline. If the last child was already at the beginning of its line, FRESH-LINE can return NIL even though an earlier child received a newline. The integration test constructs exactly this state before testing repeated writes.

The input operations on a concatenated stream advance to the next child at the end of the preceding one. A two-way stream selects a child by direction. An echo stream also writes characters as they are consumed. PEEK-CHAR and an immediate UNREAD-CHAR followed by READ-CHAR are useful ways to detect implementations that echo a character more than once.

## Byte input and partial elements

The host interface for a file is small. The code in `src/world/stream-file.ts` uses positioned operations.

```ts
interface ByteFile {
  readonly blockSize?: number
  read(at: number, target: Uint8Array): number
  write(at: number, bytes: Uint8Array): void
  size(): number
  finish(): void
  close(abort: boolean): void
}
```

A read may fill only part of its target. The cursor records the first cached byte and the number of valid bytes. A request for an address outside this interval asks the provider for a new interval starting at that address. The result is checked against the capacity of the target. A zero count indicates that there are no more bytes at that point.

A character can straddle two intervals. When the first byte indicates four octets, the cursor has to obtain the remaining three, even if the provider returns only one at a time. An end of file before the first byte is a normal boundary. An end of file after the first byte of a multibyte character is an incomplete element. Decoding also has to reject invalid UTF-8. The stream error retains the Lisp stream that encountered the problem, so a handler can identify the source.

```text
read(consume)
    first = byte at offset
    if absent return end of file
    width = binary element width or UTF-8 width from first
    obtain exactly width bytes, refilling if necessary
    value = decode the element
    if consume
        previous = offset
        offset = offset + width
    return value
```

The cursor remembers the beginning of the last consumed character for UNREAD-CHAR. Subtracting one byte would put the cursor in the middle of a multibyte character. A successful seek establishes a new position and invalidates the saved history and buffer. A write also invalidates the cached bytes. The test in `test/streams.test.ts` reads the first two characters, puts back the second, reads it again and overwrites the final Z with an exclamation mark. Seeking to the beginning and reading the line then produces `"😀α!"`.

For a binary file, the implementation determines the stored element type through the type service from [[CTK-CL-014B]]. It uses a whole number of octets per element and big-endian storage. For a signed 16-bit stream the bytes FF FE represent −2. The reader interprets the first byte as −1 and computes `(-1 << 8) | 254` with exact integers. The next element begins two octets later. FILE-POSITION advances by one. A write checks that the value is representable in the selected type before converting it into octets.

## Reader callbacks and dynamic extent

A complete Lisp reader can execute user-defined reader macros. Such a macro receives the actual input stream. The function can read characters directly or invoke READ recursively. Consequently the reader cannot privately consume a suffix of input and later expect a callback to read that suffix from the stream. The grammar and the callback have to agree on the current position.

There is a further constraint on a recursive READ. In printed Lisp data the notation `#1=` introduces an object with a numeric label. An occurrence of `#1#` denotes that object. The reference can occur inside the object under construction. Its identity may only be resolved when the outer read completes.

The test in `test/reader-stream.test.ts` installs the following macro in a fresh session.

```lisp
(set-macro-character
 #\!
 (lambda (s c)
   (declare (ignore c))
   (let ((v (read-from-string "#1=(20)")))
     (cons (car v) (read s t nil t)))))

(let ((x (read-from-string "#1=(10 . !#1#)")))
  (values (car x) (cadr x) (eq (cddr x) x)))
```

The outer read begins a definition for label 1. The first operation inside the macro starts an independent read from a different string. That string also defines label 1, this time as the list containing 20. The final argument T in `(read s t nil t)` asks the reader to continue the outer recursive operation. It finds a reference to the still pending first label. When the outer definition completes, the result has two cons cells. Their cars are 10 and 20. The second cdr points to the original cell. The three returned values are 10, 20 and T.

A map in `src/world/read.ts` associates the active reader frame with the stream word for the extent of a callback. Calling a macro saves the old entry. A recursive read can find the current frame. An independent read creates its own frame. Exiting the invocation restores the previous entry in a cleanup clause. A subsequent independent read of `#1#` must signal a reader error because its own input has no definition for that label.

A callback that returns zero values tells the reader to keep looking for an object. A callback returning NIL has supplied one object. This is a practical reason to keep the machine's full value packet at the language boundary. Converting both outcomes into a single false value would cause the next form to be consumed in the second case.

### Waiting only when a character is necessary

The terminal callback accepts a Boolean `wait`. It can return a nonempty chunk, `undefined` for end of input, or `null` if the request was a poll and no input is currently available. The reader must sometimes consume a delimiter to establish the end of a token. It can also recognize a completed list as soon as it consumes the closing parenthesis.

The terminal test supplies four chunks in succession. These contain an opening parenthesis, a Greek letter, a space and the digit 2 together, and a closing parenthesis. It records four requests that may wait, followed by one poll. The poll checks for optional whitespace. Waiting for a fifth chunk would leave an interactive user unable to see the value of a completed form until they typed more input. The callback in the test raises an exception on such a request.

The authority to evaluate code during reading is a separate host choice. In this implementation `#.` requires both permission from `Session.readEval()` and a true dynamic value of `*READ-EVAL*`. The host permission starts disabled. The reader checks again after reading the expression because reading that expression can itself call Lisp. A host that installs arbitrary reader functions is already executing code. This setting governs the specific read-time evaluation operation.

### A difference between two reference hosts

The dispatching macro test provides an instructive example of comparing two implementations. The test installs a function under the sub-character x and reads `!23x`. Lookup must find the function regardless of the case used at installation. The function receives the stream, a character and the integer 23. The question is which character it receives.

The local SBCL returned lowercase x. The older SBCL on the x86-64 build host returned uppercase X. The first historical replay failed before it checked the toolkit result because the test assumed that both SBCL installations would return the first spelling.

[The registration function](https://www.lispworks.com/documentation/HyperSpec/Body/f_set__1.htm) defines case conversion when an entry is installed. [The reader algorithm](https://www.lispworks.com/documentation/HyperSpec/Body/02_add.htm) identifies the callback argument as the actual character consumed after the digits. Our implementation converts the key used to search the table and retains the input character for the callback. The test now records the older reference variant and separately requires lowercase x from the toolkit. An unrestricted case-insensitive comparison would fail to exercise the distinction at issue.

## Files and the lifetime of an acquired resource

A pathname is a Lisp value with components that can be merged, matched and translated. Constructing, printing or compiling one does not require an open filesystem. A host can run a session with no filesystem provider. Literal pathnames have to survive relocation into a different world when a compiled file is loaded there.

The host selects a provider for operations that need a physical filesystem. The file service translates logical pathnames and reduces a physical path to a sequence of components relative to the selected root. This lets the same operations run against the toolkit's in-memory filesystem or a Linux filesystem. The host owns the provider. A file stream owns the handle returned by one OPEN.

The Linux provider in `src/node-files.ts` requires a host-controlled root and procfs. It opens a directory descriptor, walks one component at a time and checks that an opened file is a regular file without multiple links. The provider retains the directory descriptor needed to complete a pending replacement. A host remains responsible for the root's ancestors, mounts and control of aliases. These are deployment assumptions. The provider does not attempt to isolate a hostile process sharing the host filesystem.

### What WITH-OPEN-FILE expands into

Consider a program that replaces a file only if its body completes normally. A THROW may leave that body with two or more values. The file must still be closed. The runtime also has to know whether to request an abort.

The implementation uses the existing macro expander and the ordinary nonlocal control operations. The names RESOURCE and ABORT below stand for fresh symbols. The user chooses the name OUT.

```lisp
(let ((resource (open "result" :direction :output
                               :if-exists :supersede))
      (abort t))
  (unwind-protect
      (multiple-value-prog1
          (let ((out resource))
            (write-string "complete" out)
            (values 3 7))
        (setq abort nil))
    (if resource (close resource :abort abort))))
```

The acquired value is evaluated once. A separate binding records it so that a change to OUT cannot change which stream cleanup closes. The normal path clears the flag only after the body finishes. MULTIPLE-VALUE-PROG1 retains all values from the body across the assignment. If the body transfers control to a caller, the flag still requests an abort when UNWIND-PROTECT executes its cleanup. An OPEN with an appropriate missing-file policy can return NIL. The outer conditional avoids calling CLOSE on NIL.

The file provider determines what the abort can do. For staged replacement the Linux implementation writes to a separate file and checks the identities of the destination and the staged file before publication. On abort it can discard the replacement. An in-place overwrite or an append can change the original before the caller leaves the body. An abort cannot generally undo those writes.

The corresponding test writes `"initial"`, begins a replacement, retains the stream in a global variable, and throws the packet `(1, 2)`. A later observation sees the original data. The retained object still satisfies STREAMP and has its filename. OPEN-STREAM-P is false. This separates three properties that a single flag cannot encode together. The object has an identity, its name remains available, and its handle has been closed.

### What happens when no Lisp reference remains

The collector can discover an unreachable open file. Running host close callbacks during tracing would permit new effects while the machine is computing reachability. Instead the retirement callback enqueues the cursor. `Streams.reap` drains the pending list outside collection. If one abort fails, the drain still attempts the others. Closing a session also arranges to abort the remaining live file handles.

A stress test retains a file through a broadcast stream, forces collection, drops the final reference and collects again. It checks the pending count before the next submission and observes cleanup afterward. Explicit CLOSE and WITH-OPEN-FILE remain the mechanisms for controlling when an output becomes available. The fallback for unreachable files requests an abort.

## Compiling a FORMAT control string

A FORMAT control string can contain arithmetic parameters, calls to named functions, conditionals, iteration, case conversion, field justification and pretty-printing directives. Its syntactic structure is available before any actual arguments or stream exist. Other decisions depend on the arguments remaining at a particular point during execution.

Consider a control that places a comma between successive arguments taken from a list.

```lisp
(format nil "~{~A~^, ~}" '(alpha beta gamma))
```

The opening brace takes the list argument and establishes an iteration. The A directive consumes one element and prints it aesthetically. The escape directive checks the remaining arguments in this iteration. If there are none it exits before emitting the comma and space. The closing brace repeats the body as needed. The resulting string is `"ALPHA, BETA, GAMMA"` under standard print settings.

The source compiler in `src/world/format-plan.ts` builds a graph with three stages. The first contains the source text. The second scans a flat series of literals and directives. The third assembles a nested plan and checks structural constraints. Every node corresponding to syntax retains its source extent. This is useful when a malformed control contains several similar directives.

```mermaid
flowchart LR
    C["Control string"] --> T["Source-positioned tokens"]
    T --> P["Nested FormatPlan"]
    C --> P
    T --> I["Optional inspection"]
    P --> E["Formatter.run"]
    A["Argument cursor"] --> E
    W["Live world and dynamic bindings"] --> E
    E --> S["Stream operations"]
    E --> L["Layout marks"]
    L --> S
```

The main compiler toolkit supplies the graph, its stage descriptions and the ability to extend an analysis by naming its inputs. An inspection can count the directives without having to implement a second scanner.

```ts
const graph = formatCompiler('~{~A~^, ~}')
const inspected = graph.node('count', ['tokens'], tokens =>
  tokens.filter(token => token.kind === 'directive').length)
const plan = inspected.get('plan')
const count = inspected.get('count')
```

The resulting directive count includes the two delimiters. The plan instead represents one iteration containing a print operation, an escape and a literal. Both views refer to the same input. The test in `test/format-plan.test.ts` extends the graph for a more complex control and checks its directive count, clause separation and source intervals.

The scanner also preserves distinctions that the runtime needs. An omitted parameter asks for the default at that position. A quoted character supplies a character. V takes a value from the current argument list. The number sign obtains the number of remaining arguments. A numeric parameter is an exact integer. Resolving V or the number sign while building the plan would make the plan specific to a single invocation.

### Cursors and effects during execution

`Formatter.run` receives a stream, a sequence of plan operations and an argument cursor. A block can own its own cursor, reuse the enclosing one or pass one list per iteration to a child cursor. Escape directives have to identify which iteration to end. The distinction is visible whenever there are remaining arguments after a nested control.

An iteration that has no finite repetition bound must make progress when arguments remain. The implementation records the cursor index before the body. It observes the exit request from the body and checks that the cursor moved forward if the iteration will otherwise continue indefinitely. This detects a control that would repeatedly produce the same text without consuming any arguments.

A FORMATTER form constructs a function usable as a control. When a compiled file containing such a form is loaded into another Lisp world, the target creates its own closure. The implementation retains an immutable-by-convention plan for that closure and makes a fresh argument cursor on each invocation. Calling the function returns the unused argument list. Releasing the heap object associated with the closure releases its host plan entry.

This boundary gives the toolkit a reusable pure computation. The effectful part still depends on the machine. A subsequent write can see a different value of a special variable. A user-supplied function can allocate, signal a condition or redirect output. Reusing the text from a previous run would lose these effects.

### Measuring layout without calling the printer twice

A logical block can fit on one line, or require one or more breaks. A direct algorithm might call a user printer to measure the width and then call it again when it knows where to break. A printer that increments a counter or removes an element from a list would then change the computation.

`LayoutTape` in `src/world/pretty-layout.ts` records text, logical block boundaries, line requests, tabs and indentation. User printers execute as these marks are recorded. A reverse traversal computes the unbroken extent of each group and the following section of each conditional break. A forward traversal uses those measurements and the current layout constraints to decide which lines to emit. Neither traversal calls the Lisp printer a second time.

A second round of testing exposed an interaction between layout and argument scope. Five of six nested field examples initially differed from the reference. The corrections confined fields to their proper scope and sent prefixes and suffixes through the stream path used for ordinary text. All six then matched. One remaining question concerns a callback that observes the column immediately after a deferred conditional break. The decision to take the break may still depend on marks that have yet to be recorded. The current tests do not establish general agreement for such observations.

## Measuring the input implementation

The engineering question was whether a session running the full reader needed a separate implementation of text traversal, and how much provider read size affected file input. `scripts/03-measure.mjs` constructed a corpus from all 978 standard symbol names. Each name was followed by a supplementary Unicode scalar. A string containing the combined text preceded the 978 individual strings. Thus one pass read 979 forms occupying 34,279 bytes. The sum of the recorded range lengths was 29,389 UTF-16 units.

Every path checked the text and the start and end of every form. Timing included decoding, constructing occurrences and the checks. Opening and closing the files were outside the timed interval. The two Gate timing runs on uu used the same timing CPU with the rest of its group idle. Each reported median uses four warm measurements taken in two pairs with reversed traversal order.

| Source | Provider reads | First median in ms | Shared cursor median in ms | Second range in ms |
|---|---:|---:|---:|---:|
| Direct text | 0 | 13.002 | 13.283 | 12.303–16.667 |
| Session source | 0 | 16.892 | 15.020 | 13.248–22.691 |
| File returning one byte | 34,280 | 59.863 | 60.877 | 59.690–62.191 |
| File returning up to four bytes | 8,571 | 28.821 | 28.965 | 28.445–32.836 |
| File using its block size | 10 | 17.530 | 17.204 | 16.879–17.699 |

The one-byte case stresses every boundary of a multibyte character. Four bytes is the maximum width of one UTF-8 scalar. The last case uses the descriptor's 4,096-byte block size. In the second run the median for this last case was about 41 percent below the four-byte case. The call counts explain why this is a useful comparison. A larger block removes thousands of calls across the provider interface while leaving the grammar and the number of resulting strings unchanged.

The two session measurements answer a different question. In the second version, the direct text reader and the session source share a scalar cursor. The observed session median decreased, but the sample intervals overlap. This experiment gives insufficient evidence for a stable speed improvement from sharing. The change still removes a second implementation of the rule for advancing a UTF-16 offset past a supplementary character.

The retention experiment forced collection after each of the first two forms. In the session and file cases the live heap above baseline fell from 13,229 words to 21. The large first occurrence could be collected after the reader advanced. The host's text and file buffer are separate allocations. The observed maximum distance between a prefetched byte boundary and the current offset was 4,099 bytes. Three bytes of an incomplete character can precede the next 4,096-byte block.

## Interpreting the conformance results

The pinned Common Lisp suite registers 21,829 names. Five chapters associated with this work account for 4,176 registrations. A registration may have been generated by a macro. Recovering a printed form for such a case does not by itself establish that the original expression and its environment have been recovered. The review separates literal bodies that can be verified against the registry from unresolved registrations.

| Chapter | Registered | Verified original | Executed | Compared with SBCL | New distinct pairs |
|---|---:|---:|---:|---:|---:|
| Streams | 803 | 546 | 484 | 479 | 467 |
| Pathnames | 214 | 214 | 136 | 136 | 136 |
| Files | 87 | 87 | 77 | 77 | 77 |
| Reader | 674 | 165 | 146 | 146 | 146 |
| Printer | 2,398 | 801 | 341 | 338 | 334 |
| Total | 4,176 | 1,813 | 1,184 | 1,176 | 1,160 |

The driver checked each approved body against its registration, evaluated it in the toolkit and compared the complete returned packet with the original expectation. A fresh in-memory filesystem received a snapshot of the initial archive fixture bytes. The reference process used a disposable directory. These steps avoid sharing the effects of a file operation between the two implementations.

All 1,184 selected programs agreed with the original expectations. Eight cases involving empty or NIL-element strings were checked only against those expectations on the review host. Sixteen of the SBCL pairs had already been counted in preceding work. The union grew from 7,652 to 8,812 distinct pairs. The denominator is the number of registered cases. Some cases test a single fact such as the presence of a name. These numbers cannot be interpreted as a percentage of the language implemented.

Two other comparisons illustrate why the definition of agreement belongs in the report. Among 43 formatter observations, 42 matched as text. One reference printed a character using a long name and the implementation printed its literal glyph. Reading the character recovered code point 127757. In the decimal-field experiment there were 323 fields. Twenty overflow fields agreed exactly. All 303 remaining fields satisfied the half-last-place numerical bound, including 42 that differed in spelling. A test of a prescribed field width must still check the width independently of the numerical value.

The first application checkpoint also exposed two tests that expected the printed symbol `|1+|`. The revised printer produced `1+`. Reading that name gives the same Common Lisp symbol. The new tests check the observed expansion and the recovered symbol identity. The final checkpoint r7123 passed 255 planned items. Both native hosts ran 504 Common Lisp tests with toolkit checks disabled and again with checks enabled. The x86-64 Workbench consumer passed 56 tests in each mode. The combined historical replay r7130 passed 39 items.

## Reproducing the work

The repository contains the full design, four implementation diaries, the numbered Gate configurations and the measurements in `ttmp/2026/12/15/CTK-CL-014C--common-lisp-streams-pathnames-and-formatted-output`. The current source for the integrated implementation includes commits `d465130` and `21e1462`. The conformance evidence is in `c1a4c60` and the cross-host checks are in `a3b7fe9`.

- Start with `apps/common-lisp/test/streams.test.ts` and `test/reader-stream.test.ts` in the same application. They exercise the position, callback, composition and lifetime examples.
- The ticket's `scripts/05-replay.sh` submits the combined checks through Gate. The timing captures for r7072 and r7074 are `sources/cl-streams-03.csv` and `sources/cl-streams-03-shared.csv`. The adjacent JSON lines and machine state files preserve the individual observations.
- `scripts/40-reviewed.tsv` gives the review decision per registration. `sources/40-results.tsv` contains the packet comparison per executed case. `reference/01-reviewing-input-and-output-conformance-and-reader-measurements.md` explains fixture substitutions and the remaining exclusions.

The next implementation in [[CTK-CL-014D]] has a direct measurement opportunity. Of the verified original expressions in these chapters, 546 were set aside because they depend on LOOP. A working LOOP compiler will allow the review to revisit those programs individually. It will also let the harness use the original iteration in a pathname fixture. An increase in the number of comparisons will then have a specific cause that can be checked against the recorded manifest.
