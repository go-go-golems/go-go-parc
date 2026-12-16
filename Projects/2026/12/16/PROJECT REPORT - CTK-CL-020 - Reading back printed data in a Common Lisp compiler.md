---
title: Reading back printed data in a Common Lisp compiler
aliases: [CTK-CL-020]
tags: [article, project, compiler-toolkit, common-lisp, compilers, character-encoding, floating-point]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Reading back printed data in a Common Lisp compiler

A Common Lisp program writes the list `(#\Space 123)` to a file. It closes the file, reopens it, and reads a list of two elements. The second element is 123. The character code of the first element is 10. The program wrote a space and read a newline. Widening the printed line changes the answer to 32.

The printer converts a Lisp object to text. The pretty printer chooses line breaks and indentation. The reader interprets the resulting text as an object. Each operation completed without reporting an error. The choice to start a new line was valid, but the layout operation discarded a byte that belonged to the first element. A test that examined only the character's printed spelling in isolation would miss this interaction.

The Common Lisp implementation in the compiler toolkit (CTK) uses one runtime for interpreted and native code. CTK-CL-020 examined data exchange through that runtime. We will follow the two-element list through a file, then use the same method to study three other outcomes. A symbol can acquire a different identity, a filename can change during a case conversion and a number can retain its value while losing its precision.

## 1. State the observation before testing the printer

The following expression uses a character stream backed by a file. The writer chooses a narrow line width to make the first possible break necessary. The reader returns the code of the first character, the second element and a final indication that there is no further object in the file.

```lisp
(with-standard-io-syntax
  (with-open-file (out "layout.sexp" :direction :output
                                     :if-exists :supersede
                                     :if-does-not-exist :create)
    (write (list #\Space 123) :stream out
           :readably t :pretty t :right-margin 2))
  (with-open-file (in "layout.sexp")
    (let* ((*read-eval* nil)
           (copy (read in)))
      (values (char-code (first copy))
              (second copy)
              (read in nil :end)))))
```

The intended result is `32`, `123` and `:END`. The third value is the end-of-file indicator selected by this call. The reader has consumed one complete object.

A *dynamic binding* supplies a value for the duration of a computation, including calls made by that computation. [WITH-STANDARD-IO-SYNTAX](https://www.lispworks.com/documentation/HyperSpec/Body/m_w_std_.htm) binds the controls that affect reading and printing. The controls include the current package used to locate symbols, the current readtable used to recognize syntax, the input and output bases and the default floating-point format. The standard macro enables read-time evaluation. We disable it inside the macro while reading this data file. The example consumes data that it produced itself.

The `:readably t` argument asks the printer to produce syntax that the implementation's reader can use to reconstruct a similar object with the standard readtable. [The specification of `*PRINT-READABLY*`](https://www.lispworks.com/documentation/HyperSpec/Body/v_pr_rda.htm) also explains why an object that lacks a readable representation can signal `PRINT-NOT-READABLE`. Cutting a list short with an ellipsis would make it impossible to reconstruct. CTK consequently ignores ordinary limits on length and nesting depth for this operation.

What does it mean for a reconstructed object to agree with the original? The answer depends on what subsequent Lisp code can observe. For the running example a structural comparison with `EQUAL` detects a changed character. The explicit character code identifies which character the reader actually received. The final `READ` checks that the writer did not leave a second object after the first.

| Value in the file | Useful check after reopening |
|---|---|
| A character | Compare `CHAR-CODE`. Separate a Space, a Newline and a Tab. |
| A symbol found in an existing package | Compare the symbol with `EQ` in the same session. Check its package when diagnosing a mismatch. |
| A fresh symbol used twice | Check its spelling, its lack of a home package and the identity of the two references in the copy. |
| A finite float | Check its format, exact value and sign, including the sign of zero. |
| A list shared by two vector elements | Compare the contents, then compare the two vector elements with `EQ` when sharing is requested. |

The study uses the supplied printer for characters, symbols, exact numbers, finite single and double floats, strings, general vectors and lists. A program that defines its own `PRINT-OBJECT` method must supply syntax for its own objects. The study checks the built-in operations inside nested printing calls. It does not assign external representations to arbitrary user classes.

A newly allocated list can be the correct result. Addresses in the original Lisp heap, the runtime's storage for objects, have no meaning in this file. However, a program that changes a list through one reference can test whether a second reference observes the change. The identity of the two references *within the copy* is observable.

## 2. Trace the first three characters of a literal

The compiler described in [[CTK-CL-016]] produces a verified sequence of instructions for a function. A virtual machine (VM) can interpret the sequence. A native compiler can also translate regions of it into machine code. Both paths can invoke runtime services. The runtime owns the current heap, dynamic bindings, packages and streams. The printer and reader operate on that state. Establishing that a particular test entered generated code is useful even though those services are shared.

A `Session` installs a file provider for a private directory. The test evaluates the same Lisp program once in each execution mode. Its third run uses Steel Bank Common Lisp (SBCL) as an independent implementation in another directory. Each process or session closes the file before the comparison. For the two-element list the host also reads the file as UTF-8 without invoking a Lisp reader. We can examine the original character, its spelling in the external representation and the reconstructed character. In the expanded file study, `session.describe().native.invocations` reported zero for the VM and 4,709 for the native session. The count covers machine-code invocations throughout the Lisp study, including the computations that set up each test.

```mermaid
flowchart TD
    Source["Lisp program"] --> Schedule["Verified instructions"]
    Schedule --> VM["Virtual machine"]
    Schedule --> Native["Native code"]
    VM --> Runtime["Runtime calls in a session"]
    Native --> Runtime
    Runtime --> Write["WRITE with current controls"]
    Write --> Print["Object printer"]
    Print --> Layout["Conditional line layout"]
    Layout --> File["Closed UTF-8 file"]
    File --> Observe["Inspect raw characters"]
    File --> Read["Reopen and READ"]
    Runtime --> Read
    Read --> Compare["Examine the reconstructed object"]
```

The distinction between character position, source position and file position is developed in [[CTK-CL-014C]]. Here the interesting portion of the file contains only ASCII characters. A single byte identifies each character in that portion. These are the hexadecimal bytes of the complete list in the first and corrected CTK runs.

```text
before      28 23 5C    0A 20 31 32 33 29
corrected   28 23 5C 20 0A 20 31 32 33 29
```

Byte `28` opens the list. Bytes `23 5C` introduce character syntax, written `#\` in Lisp. The standard character Space is graphic. Under [the Common Lisp character printing rules](https://www.lispworks.com/documentation/HyperSpec/Body/22_acb.htm) the printer uses the graphic character itself after this prefix. A space at this position is part of a token, the sequence of characters the reader must consider together. A separate space normally separates that token from the integer 123.

The [character reader](https://www.lispworks.com/documentation/HyperSpec/Body/02_dha.htm) consumes a character immediately after `#\`. In the first file that character is `0A`, a newline. The following indentation supplies whitespace before the number. In the corrected file the reader consumes `20` as the character, and both the newline and the indentation serve as whitespace. The receiver in the first run followed the syntax of the file it received.

The following lines come from the original file study and the repeated probe on the corrected implementation. The host uses JSON string syntax to display the file. A literal backslash appears as `\\` and a newline as `\n`. The two numbers after `LAYOUT` are the original character code and the recovered code.

```text
Before
vm layout file "(#\\\n 123)"
LAYOUT 32 10

After
vm layout file "(#\\ \n 123)"
LAYOUT 32 32
```

SBCL printed a named character, `#\Space`, and recovered code 32. That observation explains why the two implementations initially differed. The graphic character rule gives us a reason to keep CTK's spelling. It also gives us a more precise problem to solve. How can the layout operation distinguish the space inside the token from the space between tokens?

## 3. Preserve a completed token during layout

For a simple list the printer emits an opening delimiter, the elements separated by gaps and a closing delimiter. A pretty-printing gap records a blank and a *conditional newline*. A conditional newline marks a position at which the renderer can split a line. For a fill-style break the renderer considers how much material remains in the next section and whether it can fit in the available width. [PPRINT-NEWLINE](https://www.lispworks.com/documentation/HyperSpec/Body/f_ppr_nl.htm) describes the break modes.

A logical block groups output whose layout must be considered together. The two delimiters of the list define the block here. In CTK, `Pretty.collect` intercepts writes to a particular destination. The captured sequence of text, logical block boundaries, indentation and possible line breaks is represented by `LayoutTape`. Its reverse traversal measures the sections. Its forward traversal emits the file contents. An output callback can increment a counter, change an object or print a second object. Recording each write once lets both traversals operate on the recorded data without invoking a callback a second time.

During rendering, a run of trailing spaces remains pending. The next nonblank text flushes it. A taken conditional newline discards it. An explicit newline from a character operation keeps the pending spaces. The renderer advances its measured column as text arrives, including any spaces whose emission is still pending.

Before the change, printing the character and then the separator raised the pending count from zero to one and then to two. Taking the break reset it to zero. A simple change that retained all spaces would retain separator padding as well. Searching arbitrary output text for a final `#\` sequence would treat user-written material as Lisp syntax. The component that knows the meaning of the blank is the object printer.

The corrected operation attaches an optional role to a text fragment. `Printer.emit` supplies `'literal'` when emitting an escaped character. The `Output` component directs that fragment to `Pretty.literal`. This operation sends text to the stream in the usual way and records a zero-width mark if the fragment ends in an ASCII space and the destination is captured. The mark means that the pending blanks up to this position must be emitted.

```text
Recording
    text("(")
    text("#\ ")                fragment with role literal
    keep                       emitted by Pretty.literal
    text(" ")                  separator
    line(FILL)
    text("123")
    text(")")

Rendering a keep mark
    emit pending spaces
    pending := 0
```

| Operation | Pending blanks afterward | Bytes newly emitted, in hex |
|---|---:|---|
| Opening delimiter | 0 | `28` |
| Escaped character | 1 | `23 5C` |
| End of the literal | 0 | `20` |
| Separator | 1 | none |
| Taken break | 0 | `0A` |

The mark consumes no additional columns. The character already contributed to the measured width. At a wide margin the renderer emits the ordinary separator when it reaches the integer. At a narrow margin it removes the separator and starts the next line. Both paths preserve the literal. The regression tests derive the flat width from the printed object and try that width, one column less and the forced break at two columns.

### A nested writer can change its own options

Consider the following extract from the regression suite. An enclosing logical block captures a sequence of writes. The first inner write disables pretty printing for its own object.

```lisp
(write #\Space :stream out :pretty nil)
(write-string "   " out)
(pprint-newline :mandatory out)
(format out "~@C" #\Space)
(pprint-newline :mandatory out)
(format out (formatter "~@C") #\Space)
```

The destination still has an enclosing capture while the first write runs. Looking only at the current value of `*PRINT-PRETTY*` would miss it. `Pretty.literal` checks the active capture for that destination directly. The ordinary and compiled versions of `FORMAT` use the same operation for `~@C`, which requests the character's escaped representation.

The complete test opens a block with a left parenthesis. Four characters precede the first newline, namely the parenthesis, the two-character prefix and Space. The three additional padding spaces disappear. The test counts one execution of the block body and reads the resulting list. It also checks ordinary padding and an explicit newline separately. Each assertion distinguishes a different incorrect treatment of the same blank.

Another test writes all 96 standard characters through a file, with and without forced breaks. Alongside them it places several controls, an emoji, a combining accent, a nonbreaking space and letters from other scripts. The reader encounters both graphic spellings and names such as `#\Newline`. Supplied text also includes an embedded newline and an escaped quote and backslash. These cases check that a change to the treatment of Space leaves the other spellings intact.

### Shared values need an independent check

The file study also constructs one list of characters and places the same list in two positions. CTK records sharing for the readable output used here. A representation such as `(#1=(A B) #1#)` defines one list, then refers to it. The reader's label table connects both occurrences. If a reference occurs while its object is still being read, the reader can reserve a location and resolve it when the definition is complete.

The original and corrected outputs for the shared character list illustrate why two comparisons are useful. The first flag after `GRAPH` selects pretty printing.

```text
Before
GRAPH T same NIL shared T
GRAPH NIL same T shared T

After
GRAPH T same T shared T
GRAPH NIL same T shared T
```

The original pretty output represented the same incorrect character list twice by reference. The sharing check passed even though the value had changed. Conversely, SBCL preserved the contents in this example and produced two lists with its default circle setting. CTK's readable printer takes the stronger choice for these shared values. An additional regression test explicitly requests circle printing for a two-element cycle. It checks the returned back-reference directly, avoiding an unbounded structural traversal.

## 4. Preserve a character when changing case

A file can contain all the bytes the writer intended and still reconstruct the wrong object. Consider an unescaped symbol name consisting of `ß`. Reading a bare name first applies the character case rules of the current readtable. The reader then finds or creates a symbol under the resulting spelling in the current package. This operation is called *interning*. Once two spellings have been converted to the same string, the package has no information with which to separate them.

The first study compared several operations on a single input. The following expression groups the five observations.

```lisp
(values (char-upcase #\ß)
        (string-upcase "ß")
        (symbol-name (read-from-string "ß"))
        (format nil "~:@(~A~)" #\ß)
        (eq (read-from-string "ß") (read-from-string "SS")))
```

| Observation | Original | Corrected |
|---|---|---|
| Character uppercase | `#\ß` | `#\ß` |
| String uppercase | `"ß"` | `"ß"` |
| Reader's symbol name | `"SS"` | `"ß"` |
| Uppercase format block | `"SS"` | `"ß"` |
| Same symbol as `SS` | `T` | `NIL` |

A [character with case](https://www.lispworks.com/documentation/HyperSpec/Body/13_adc.htm) has one corresponding character of the opposite case. The correspondence must work in both directions. An implementation can extend its [set of case pairs](https://www.lispworks.com/documentation/HyperSpec/Body/13_adcd.htm). CTK defines pairs for ASCII `A` through `Z` and `a` through `z`. Its character type also represents Unicode scalar values outside these ranges. Those characters have no case partner in the current implementation.

The reader had delegated its conversion to JavaScript uppercasing. That operation accepts an entire string and may return several characters for one input. It can also map a single character into an unrelated ASCII name under the language's narrower definition of case. For example, the uppercase mapping for `ſ` can produce `S`. Truncating the result to one character would still allow these collisions.

A Unicode scalar value represents one code point outside the surrogate range. The live string operations in CTK already classified letters one scalar at a time. The implementation moved them to `world/characters.ts` and applied them at each operation that has to agree about case. A bulk uppercase conversion uses a substitution over the lowercase ASCII range and calls the scalar function on each match. Characters outside that range retain their original spelling. The case-insensitive `EQUALP` comparison and its corresponding hash use the same conversion, so characters that compare equal continue to select the same hash.

```mermaid
flowchart TD
    Rule["ASCII character pairs in characters.ts"] --> Text["String operations and comparisons"]
    Rule --> Fold["Readtable token conversion"]
    Rule --> Dispatch["Dispatch lookup and character names"]
    Rule --> Print["Symbol output and FORMAT"]
    Rule --> Path["Physical pathname components"]
    Rule --> Closed["Closed compiler source reader"]
    Text --> Cases["Shared examples and expected values"]
    Generated["Generated scalar instructions in text.ts"] --> Cases
```

The toolkit also has a closed compiler, which accepts a smaller source language and compiles the definitions of a module together. It generates code for character operations on integer code points. Those instructions compare the code point with the appropriate range and add or subtract 32. The live runtime operates directly on scalar strings. Both implementations can run the same examples even though their operand representations differ. The closed source reader now shares the live reader's character-name table, including `#\U+0000` for the unnamed null character. Its unescaped identifier grammar remains ASCII.

### Distinguish a reader extension from a built-in operation

The reader allows a program to associate a function with a pair of characters. After `#` the subcharacter `S` normally selects structure syntax. A user can register `ſ` as a distinct subcharacter in a private copy of the readtable. Looking up the existing function before and after registration detects whether the operation accidentally replaced it.

```lisp
(let* ((*readtable* (copy-readtable nil))
       (old (get-dispatch-macro-character #\# #\s))
       (fn (lambda (stream sub arg)
             (declare (ignore stream arg))
             sub)))
  (set-dispatch-macro-character #\# #\ſ fn)
  (values (eq old (get-dispatch-macro-character #\# #\S))
          (eq fn (get-dispatch-macro-character #\# #\ſ))
          (read-from-string "#ſ")))
```

All three observations matter. The first verifies the original binding. The second verifies the extension. The third exercises dispatch in the actual reader. CTK now returns `T`, `T` and `#\ſ`. This case also tests how the reader identifies the callback. A correct implementation of `CHAR-UPCASE` alone cannot protect a table that uses a different key conversion.

### An existing test can encode the wrong expectation

The previous `FORMAT` suite expected `"Élève Foo-Bar Word SS"` from the following call.

```lisp
(format nil "~:(~A foo-bar~) ~@(word~) ~:@(ß~)" "élève")
```

The first directive converts words according to `STRING-CAPITALIZE`. The last uppercases each lowercase character. These are the operations specified by [the case conversion directives](https://www.lispworks.com/documentation/HyperSpec/Body/22_cha.htm). CTK's existing `STRING-CAPITALIZE` produced `"éLèVe Foo-Bar"` on the corresponding text. Its alphanumeric predicate recognizes ASCII letters and digits. The uncased characters `é` and `è` separate words in this implementation. Each following ASCII letter starts a new word.

The corrected answer is `"éLèVe Foo-Bar Word ß"`. SBCL recognizes a different alphabet and returns `"Élève Foo-Bar Word ß"`. A terminal-stream test also expected a Greek lowercase alpha to arrive as uppercase alpha. Its character expectation now preserves the input scalar. The assertions about how many times the terminal was polled are unchanged. Both original results are retained in the study so that a future change to the character repertoire can be reviewed against a concrete behavior.

## 5. Apply the reading rule to the whole symbol

A symbol can be accessible in the current package or require an explicit package name. If a symbol is external in another package, the usual separator is a single colon. An internal symbol uses two colons. The printer chooses a spelling for each component, but the reader determines the case of the entire token before separating those components.

In the `:invert` readtable mode the reader inspects the unescaped letters in a token. A uniformly uppercase group becomes lowercase. A uniformly lowercase group becomes uppercase. A group containing both cases remains unchanged. Vertical bars protect the enclosed characters and keep them out of the decision. These rules follow [the readtable's effect on the reader](https://www.lispworks.com/documentation/HyperSpec/Body/23_ab.htm) and [its effect on the printer](https://www.lispworks.com/documentation/HyperSpec/Body/22_accb.htm).

Suppose the internal symbol named `a` belongs to the package `CASE-PORT`. If we apply inversion separately, the package prints as `case-port` and the symbol as `A`. Each spelling, considered alone, inverts to its intended value. Their concatenation is `case-port::A`. This token contains letters in both cases, so the reader preserves them all. It searches for a package named `case-port`.

```text
Printed token          Letters in the decision     Package      Local name
case-port::A           lower and upper             case-port    A
|CASE-PORT|::A         upper only                  CASE-PORT    a
case-port::|a|         lower only                  CASE-PORT    a
```

CTK uses the spelling strategy in the second row for escaped qualified symbols in inversion mode. It quotes the package spelling, including the escapes required for literal bars and backslashes. Only the unprotected letters of the symbol name can affect the remaining decision. This lets the ordinary spelling check for the local name remain independent of the package. A more selective implementation could construct the whole candidate, run a separate case analysis and change one part only if necessary. The simpler rule adds some visible bars and avoids the second analysis.

The reader needs one protection bit for each scalar. The essential algorithm is small.

```text
fold(characters, protected, mode)
    if mode is invert
        U := some unprotected character is uppercase
        L := some unprotected character is lowercase
        if U equals L, mode := preserve
        otherwise, mode := downcase if U else upcase
    for each position i
        if protected[i] or mode is preserve
            keep characters[i]
        otherwise
            apply the scalar mapping for mode
```

The [ordinary escaped printing rule](https://www.lispworks.com/documentation/HyperSpec/Body/22_acc.htm) considers recovery under the same readtable and input base. Readable output must also work under the standard readtable. The implementation checks the bare candidate against those requirements using passive case and syntax operations. Calling `READ` from the printer to check its work could create a symbol or invoke a user-defined reader function while printing.

In the first study, an in-memory string test isolated this step from stream handling. Ordinary escaped printing in inversion mode failed for the names `a`, `MiX` and `A.b` in the package `CASE-PORT`. The expanded test constructs three package names, two visibility states, four readtable modes, three printer case choices and fourteen symbol names. It checks ordinary escaped spelling in the active readtable and readable spelling in a fresh standard readtable. These are 1,008 symbol positions for each recovery rule in each execution mode. The tests include an empty name, embedded whitespace, a vertical bar, a backslash and number-like spellings.

## 6. Recover the same physical file

The pathname API permits a caller to request components in a common case convention and use those components to construct another pathname. On CTK's physical filesystem the customary case is lowercase. In [common case](https://www.lispworks.com/documentation/HyperSpec/Body/19_bbabb.htm), an all-uppercase spelling represents the customary case and an all-lowercase spelling represents the opposite. A mixed-case spelling retains its letters. The translation to common case and back must preserve the local component.

```lisp
(let* ((original (make-pathname :name "aß" :case :local))
       (name (pathname-name original :case :common))
       (copy (make-pathname :name name :case :common)))
  (values name (pathname-name copy :case :local)))
```

The old conversion classified a component by its ASCII letters and converted the entire spelling with a Unicode string operation. For `aß` the first operation selected the lowercase branch and the second produced `ASS`. Reversing it produced `ass`. The character sequence had changed before any file operation began.

| Original local component | Earlier common | Earlier restoration | Corrected common | Corrected restoration |
|---|---|---|---|---|
| `aß` | `ASS` | `ass` | `Aß` | `aß` |
| `aſ` | `AS` | `as` | `Aſ` | `aſ` |
| `Aİ` | `ai̇` | `Aİ` | `aİ` | `Aİ` |
| `aé` | `AÉ` | `aé` | `Aé` | `aé` |
| `MiXß` | `MiXß` | `MiXß` | `MiXß` | `MiXß` |

In the third row the earlier conversion of the second character produced a plain `i` and a separate combining dot. The corrected conversion uses the same paired alphabet for classification and for rewriting. A file regression uses each of the five samples in the table and the ASCII control `file` as directory, name and type. It writes a file containing the original component, reconstructs the three components through `:common`, compares the resulting namestring and reads the original contents from that pathname. This test checks the application's ability to reopen its file. Logical pathname translation and wildcard matching remain separate operations.

## 7. Specify the reading environment for numbers

A reader can choose the wrong object even when the writer emits every digit correctly. Suppose a program writes the integer sixteen in base sixteen without a radix marker. The two output digits are `10`. A reader operating in base ten returns ten. The original study observed this result on both CTK engines and on SBCL.

A *radix* is the number of digit values in a positional notation. Lisp can mark the radix of an integer or ratio explicitly. For instance, `#x10` identifies sixteen in hexadecimal. An unmarked symbol name also depends on the input radix. In decimal input, `FACE` can name a symbol. In base sixteen, `FACE` has four legal digits and denotes 64,206. A spelling such as `|FACE|` protects the name. Checking a token against [the potential-number grammar](https://www.lispworks.com/documentation/HyperSpec/Body/02_caa.htm) helps the printer decide when to supply escapes.

```lisp
(with-standard-io-syntax
  (let ((*print-base* 16) (*read-base* 16)
        (*print-radix* t) (*read-eval* nil))
    (let* ((value (list 16 -19/255 (intern "FACE") 1.25d0))
           (text (write-to-string value)))
      (values text (equal value (read-from-string text))))))
```

The constants in the program have already been read when the `LET` establishes these bindings. The bindings apply to the runtime exchange. The internal test uses actual files for every base from 2 through 36, with radix markers enabled and disabled. The list includes exact integers, a reduced ratio, a complex number, floats and several numeric-looking symbols. All 70 matched configurations recovered the original values. With explicit markers the exact numbers also survived a separate pass using the standard decimal reader.

There is a reason to include names even when testing a numeric printer. In the independent base-two experiment, SBCL read the originally interned name `1E2` as the float `100.0` for this input. CTK preserved the symbol on both branches. The tests establish the expected identity using the value that the program put in the list. They retain SBCL's output as a separate observation.

### Precision can also come from a binding

Consider the floating-point number one in double precision. When the default reader precision is also double, the fixed-point spelling `1.0` is sufficient. Reading that text with a default of single precision returns a single float. The result is numerically equal to the original. Its type controls the precision of later operations. Both implementations reproduced this change in the deliberately unpaired file test.

[Printing a float](https://www.lispworks.com/documentation/HyperSpec/Body/22_acac.htm) uses decimal digits. Zero and magnitudes in the interval `[10⁻³, 10⁷)` use fixed notation. The other finite nonzero magnitudes use scientific notation. When the type must be explicit, the printer supplies a format marker. For example, with a single default, `1.0d0` specifies a double. The test exercises both default settings, keeping each setting throughout its write and read.

The numeric conversion has two separate steps. In `world/format-numbers.ts`, `shortest` starts from an exact fraction describing the magnitude. It tries rounded decimal coefficients of increasing precision. Rounding a candidate back to the source format tests whether it denotes the same binary value. On input, `decimal` in `world/reader.ts` forms a rational from the digits, decimal point and exponent. It then rounds to the destination precision. The reader records the sign of a zero before discarding leading zero digits. A numeric equality check alone would accept a lost negative sign.

## 8. Construct a binary reference independently of the reader

A test that starts by reading a decimal literal has already used the reader before it acquires the reference value. A consistent conversion defect could change the reference and the copy alike. The larger experiment starts with representable binary values. It allocates a Lisp vector in a session and assigns it to `*INPUTS*`, keeping it reachable from Lisp during subsequent allocation. The host checks each newly constructed heap float against its binary input before storing it in the vector. Lisp writes the vector to disk and reads it from a new stream. The host compares the reconstructed elements directly.

We can select informative binary values without enumerating every bit pattern. A binary floating-point format has a precision `p`, a least normal exponent `emin` and a largest finite exponent `emax`. An order `e` denotes the interval from `2^e` inclusive to `2^(e+1)` exclusive. Within a normal order the distance between adjacent values is `2^(e-p+1)`. Below the normal range the distance stops decreasing. These smaller nonzero values are called *subnormal*.

```text
for e from emin - p + 1 through emax
    first := 2^e
    step  := 2^(max(e, emin) - p + 1)
    last  := 2 * first - step               if e < emin
             first * (2 - 2^(1-p))          otherwise
    insert first, first + step, last into the set
```

The second formula for `last` avoids computing a power of two above the largest finite order. In the smallest order the successor of the first sample belongs to the next order. In very small orders two selections can coincide. The set removes such duplications. The study also selects the nearest representable value and a neighbor on either side of each fixed/scientific boundary. It includes both signs of the resulting magnitudes and both signed zeros.

| Format | Precision | Normal exponents | Orders including subnormals | Input elements |
|---|---:|---:|---:|---:|
| Single | 24 | −126 through 127 | 277 | 1,670 |
| Double | 53 | −1022 through 1023 | 2,098 | 12,596 |

A vector therefore contains 14,266 elements. Each element is checked once with each default precision, on each of the two engines. The total on one host is 14,266 × 2 × 2 = **57,064 exact comparisons**. Every comparison succeeded on x86-64 and on AArch64. The host compares both the float tag and the stored value with equality that distinguishes the two signed zeros. No tolerance enters the result. This strategy covers the exponent range with selected significands. It leaves the interior of most orders largely unsampled.

### Formatting to seven digits asks a different question

The original Common Lisp regression archive contains a randomized test named `FORMAT.E.26`. It selects a float, prints it with specified decimal precision, then derives an expected coefficient by rounding a ratio. The test uses `RATIONALIZE`. [RATIONAL and RATIONALIZE](https://www.lispworks.com/documentation/HyperSpec/Body/f_ration.htm) can return different fractions for the same float. `RATIONAL` expresses the stored binary value exactly. `RATIONALIZE` can choose a simpler fraction that converts to that float at its precision.

Take the single float printed in the chapter run as `2.1405364e-12`. For this specific input both implementations returned the following fractions.

```text
RATIONAL       4935741 / 2305843009213693952
RATIONALIZE          1 / 467172587140
```

For [`~,7,,0E`](https://www.lispworks.com/documentation/HyperSpec/Body/22_ccb.htm) the seven digits after the point in this field form a coefficient `c` with value `c × 10⁻⁷ × 10⁻¹¹`. Multiply each fraction by `10^18` to express it in coefficient units. The midpoint between 2,140,536 and 2,140,537 is 2,140,536.5. Subtract the midpoint before rounding.

```text
scaled RATIONAL    minus midpoint      -474898331467 / 8796093022208
scaled RATIONALIZE minus midpoint         2542739939 / 46717258714
```

The first difference is negative and the second is positive. The choice of fraction changes the rounded digit even though the two fractions convert to the same single float. The separate calculation in `scripts/04-coefficients.lisp` checks both inequalities and the conversion back to the input on the VM, in native code and in SBCL.

| Input | Rounded exact coefficient | Rounded rationalized coefficient | CTK field digits | SBCL field digits |
|---|---:|---:|---:|---:|
| `2.1405364e-12` | 2140536 | 2140537 | 2140536 | 2140536 |
| `7.3393574e-31` | 7339357 | 7339358 | 7339357 | 7339358 |

CTK rounds the stored value on both examples. The original archive expects the rationalized coefficients. We retain the archive disagreement. Recovering a float from readable output, printing it with an explicit digit limit and matching a particular choice of fractional reference are three different experimental claims.

## 9. Evaluate the compiler and the historical cases separately

The production implementation and regular file tests are at revision `5a1aa5f` of the compiler toolkit. Later ticket commits add the recorded evidence and coefficient experiment. The repository's Gate scheduler ran checkpoint `r9492` on application tree `865aa659ac60d654`. All 369 scheduled items executed. An item can cover a test file with several tests. Runtime toolkit checks were disabled for one application run and enabled for another.

| Scope | x86-64 | AArch64 |
|---|---:|---:|
| Common Lisp tests in each checking mode | 818 passed | 818 passed |
| Dependent workbench tests in each checking mode | 56 passed | outside this plan |
| Workspace type checks | 2 passed | outside this plan |
| File study with a local SBCL comparison | completed | outside this plan |
| Float elements compared across both engines and defaults | 57,064 matched | 57,064 matched |

The Common Lisp tests include a file suite covering both execution paths. The archive replay is a separate observation. It loads the original regression definitions, preserves registration order and lets the original test driver compare the results. Ten chapters exercise symbol and package operations, hash tables, strings, characters, pathnames, files, streams, printing and reading. The runner records a start marker, an outcome and the number of native invocations for each case. A second program checks the complete sequence against a pinned inventory. It also checks per-chapter counts and a digest over the result rows. This protects the denominator from an early stop.

The x86-64 VM and native runs each matched **6,741 of the 6,747** original expectations. Their result statuses and failure reports agreed for every name. Comparing the same names with the 21,828-case CL-018 release run on the AArch64 VM found no changed status. Only `FORMAT.E.26` had different diagnostic data in the release run. The same initial random state produces different later inputs when intervening chapters consume random numbers.

All six differences occur among the 2,398 printer cases. Four concern the fractional zero in a narrow fixed-point field. For example, `FORMAT.F.45` expects `"1.0"` when the requested width is two and CTK produces `"1."`. `FORMAT.E.6` expects a padding position where CTK supplies a zero fractional digit. SBCL produced the same five fixed results. The sixth difference is the randomized coefficient comparison in Section 8.

### Selecting native execution and invoking generated code

The native profile recorded 273,176 entries into functions selected for native execution and 44,514,166 invocations of generated code. Every case reached a selected entry. Ten of them completed without a machine-code invocation. The following excerpt is from the native run.

```text
START PRINT-BASE.INIT.1
NATIVE 1
RESULT ["PRINT-BASE.INIT.1","pass",0,"pending"]
```

`NATIVE 1` counts an entry. The zero in the result row counts invocations. The final field is the case's historical disposition at registration. The result of this execution is `pass`. As described in [[CTK-CL-RET5]], a compiled function can begin at an instruction that immediately requests a runtime service. When all the state the service needs is already available, the runtime can honor that request without calling machine code. `Machine.drive` in `src/world/machine.ts` records the entry and increments the invocation count only when the request reports that generated code ran. We can therefore attribute actual machine-code execution to 6,737 of the 6,747 cases.

The comparison also joins the same case names to the separate SBCL recording from CL-018. Of these, 6,630 matched the archive on both implementations, 107 matched on CTK and differed on SBCL, four were disabled on SBCL and passed on CTK, and six differed on both implementations. These are counts for a particular archive and chapter selection. They establish neither general language coverage nor a comparison of execution speed.

### Read the implementation and repeat the checks

The source repository is `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. The following locations are relative to `apps/common-lisp/`.

| Question | Source |
|---|---|
| Which controls apply to the current object and stream? | `src/world/output.ts`, `Output.settings` and `Output.graph` |
| Which text denotes a literal? | `src/world/printer.ts`, `literalChar` and `Printer.emit` |
| Which blanks can still be removed? | `src/world/pretty.ts` and `src/world/pretty-layout.ts` |
| Which case pairs apply to a name? | `src/world/characters.ts`, `src/world/readtable.ts` and `src/world/reader.ts` |
| Which physical name reaches the file provider? | `src/world/path-operations.ts` and `src/world/path-pattern.ts` |
| How does the printer choose decimal digits? | `src/world/format-numbers.ts`, `shortest` and `realField` |
| What does Lisp compare after closing the file? | `test/readability.test.ts` |

The experiment directory is `ttmp/2026/12/16/CTK-CL-020--common-lisp-readable-external-representations-and-lexical-case`. From a repository checkout including the evidence scripts, with the workspace dependencies and SBCL installed, the following commands request the focused local tests and independent experiments. Run the commands in a tmux session at the root of an isolated worktree. They link the ticket's Gate definitions for the duration of the request.

```sh
ticket=ttmp/2026/12/16/CTK-CL-020--common-lisp-readable-external-representations-and-lexical-case
npm run -s gate -- link "$ticket/gate/75-readability.ts"
npm run -s gate -- link "$ticket/gate/77-coefficients.ts"
npm run -s gate -- test --here --base 8df03f6 --no-supersede \
  --suites cl/readability,cl/readability-probe,cl/readability-floats,cl/readability-coefficients
npm run -s gate -- unlink 75-readability.local.ts
npm run -s gate -- unlink 77-coefficients.local.ts
```

The original study is in `sources/02-observations.txt`. Compare it with `sources/14-probe.txt` from the corrected tree. The two architecture logs `sources/14-floats-x64.txt` and `sources/14-floats-arm64.txt` contain each count before aggregation. The decimal fractions and distances are recorded in `sources/15-coefficients-log.txt`. The reproduction command above ran all four requested suites, including 18 focused tests per checking mode. Its verdict is in `sources/16-article.txt`. The separate report `sources/13-comparison.txt` lists one row per chapter, all changed diagnostics and the ten tests without an invocation. Run `python3 scripts/03-compare.py` from the ticket directory with the CL-018 reference files present to recompute it from the archived receipts.

> [!summary] What a reader can recover
> - Only the writer knows which blank completes a character literal. The renderer needs that information at the position where it can remove blanks.
> - A character mapping used for lookup must preserve the language's case pairs. Package-qualified names also require a decision about the whole token.
> - Numeric output can depend on bindings at both ends. A test for exact recovery needs an independent original value and an explicit comparison of its type.

Return to `(#\Space 123)`. The corrected printer supplies one additional byte at the narrow margin. No reader instruction needs to change. Once that byte is present, the reader reconstructs the intended character at every tested width. Following the object through the complete exchange located the change at the point where the implementation still knew what the byte meant.
