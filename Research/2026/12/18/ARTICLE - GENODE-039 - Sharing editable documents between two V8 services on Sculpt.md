---
title: "Sharing editable documents between two V8 services on Sculpt"
created: 2026-12-18
type: article
status: active
tags: [article, genode, sculpt, v8, filesystems]
tickets: [GENODE-039]
---

# Sharing editable documents between two V8 services on Sculpt

Suppose two applications display the same text. A user edits the first copy and saves it. A second user action then saves a different edit based on the original text. If the storage service accepts both saves unconditionally, the first edit disappears. The application that issued the second save has no way to detect the loss after it reads the new contents back.

In this experiment the two writers are Files and Notebook on a Sculpt desktop. Each application runs a standalone V8 service and a Blink window. Both can edit a small text file in the same persistent directory. A third interface on the Linux host imports and exports these files through the developer console's operator connection. Each interface can initiate a write. One native Genode component decides whether the supplied edit still applies.

The central question is where to place that decision. A browser window has the unsaved text. An application service knows which document is selected. A filesystem server has the persistent bytes. The implementation described here sends the proposed body and its original contents to the only process authorized by the desktop to update the shared file. It then uses separate tests for storage behavior, user interaction and recovery across guest boots.

![Files on the Sculpt guest showing two shared documents and their application handlers](_assets/genode-039-files.png)

*Files v2 reads the guest directory. The Markdown document opens in Notebook, while the text file opens in Files. Atlas also shows the developer console to the right.*

## 1. The data model of a shared document

The desktop installed in the preceding experiment already had a fully functional Notebook. Its document table stored a title, a body, a revision and the last revision acknowledged by an indexer. The table belonged to the Notebook service. A search request could run while an earlier save was still waiting to be indexed. The service could determine whether an indexing result was current by comparing revision numbers.

A shared document has a different identity. In this experiment the identity is a filename within a fixed directory. The filename `Field journal.md` refers to a regular file containing UTF-8 text. Files can list it and inspect its size. Notebook can request its contents, display the same bytes as Markdown source and commit a new version. Neither the filename nor the body needs to enter Notebook's private table.

The distinction determines which operations are meaningful. A query that counts private notes should return the same number before and after opening an existing Markdown file. A search through the private full-text index should continue to depend on the privately submitted documents. An export should return the shared file's current bytes, including a final newline if one exists.

| Property | Private note | Shared document |
| --- | --- | --- |
| Identity | Integer primary key in Notebook | Leaf name under `/data/Documents` |
| Representation | SQLite row | UTF-8 file |
| Update condition | Stored revision equals the expected revision | Stored body equals the expected body |
| Persistence operation | Conditional SQL update or insert | Staged file creation followed by rename |
| Editor behavior | Autosave with a private draft | Explicit save with a shared draft |
| Search | Asynchronous indexing through Indexer | No indexing |
| Other application access in this experiment | Declared application methods | Selected file methods in Files and Notebook |

This distinction also changes what the user can observe after an interrupted operation. A private note may be committed and waiting for the indexer. A shared document may have a saved body and an unsaved local draft. Sharing changes the second editor's ability to replace the saved body. It does not make the draft visible to the other editor.

### A bounded workload

The experiment targets one locally administered desktop with trusted applications. The supported documents have one direct filename component. A name begins with an ASCII letter or digit and continues with letters, digits, spaces, periods, hyphens and underscores. The suffix is `.txt` or `.md`. The 128-character name budget follows the existing private editor's title budget. The body can contain up to 2,048 UTF-8 bytes without NUL. Empty bodies are valid. The list operation retains the small-directory limit established by the preceding Files browser.

The byte bound serves two purposes. Records can load the complete file into a bounded string and compare it with the requested base. The command can include two complete bodies and still fit in the transport. The later measurements show how much of the available space is consumed by JSON escaping. These facts let us test a content comparison without adding a persistent metadata database or a streaming protocol.

This choice excludes large files, executable content and nested paths. It also excludes concurrent updates from arbitrary independent filesystem clients. A design that accepted such clients would need a means to coordinate their writes with the comparison performed here.

## 2. Processes, names and routing

An application in this desktop consists of code executing in distinct address spaces. Fleet is the manager that supplies the package and constructs the child configuration consumed by Genode init. A graphical package contributes a worker process running the JavaScript service and a presentation process running Blink. The worker owns the application's in-memory service state. The window owns the DOM, trusted React view and user interactions. A serializable snapshot crosses the boundary between them.

Records is a separate component. It opens its database at `/data/notes.db`. The startup configuration attaches a writable filesystem session labelled `recall` under the data directory in its local virtual filesystem. That mapping is what gives the path meaning. A Linux command executed in the host checkout cannot read the guest file by opening the same absolute pathname.

```mermaid
flowchart TD
    Host["Studio CLI on Linux"] -->|operator socket| Fleet["Fleet manager"]
    Fleet -->|exported method| Files["Files worker · V8"]
    FilesUI["Files window · Blink"] -->|action| Files
    Files -->|openfile through Fleet| Notes["Notebook worker · V8"]
    NotesUI["Notebook window · Blink"] -->|action| Notes
    Files -->|labelled Report| Records["Records · native component"]
    Notes -->|labelled Report| Records
    Records -->|libc and Genode VFS| Recall["Persistent recall filesystem"]
    Recall --> Text["Documents/Field journal.md"]
    Recall --> Private["app-notebook.db"]
```

The diagram distinguishes three ways of referring to data. The operator supplies a host path to its own process. A worker identifies a file by one name. The native component combines that name with a directory it controls. An import therefore transmits the text and the proposed guest name. It never asks the guest to interpret a Linux path.

### How Records identifies the caller

The JavaScript service has access to a set of functions constructed during worker initialization. Fleet's policy generator supplies the route for the worker's Report session. The Files package needs this route to enumerate directories. Notebook needs it to run its private SQLite queries. This experiment uses the existing routes and adds methods to the worker API for those two package identities.

There are two distinct decisions here. Supplying a function determines what normal package code can request through the SDK. Accepting a request determines what the native implementation will do. The second decision must be made even when a caller can construct a request by hand. The Report handler obtains the session label from the native root and passes it to `Database::run` with the request data.

```cpp
auto const caller = root->request_label(id);
auto result = database.run(value, caller.string());
```

A label of the form `fleet -> files -> call` identifies the Files worker. The route parser also accepts the form with the final service suffix removed. The request can contain a field called `name` identifying the document. That field has no effect on caller identity.

The operation dispatch is short enough to inspect directly.

```cpp
if ((owner=="files" || owner=="notebook") &&
    (op=="readfile" || op=="writefile"))
    return document(r,op=="writefile");
```

After this check, the existing Files dispatch still permits only the directory operation. The private database operation continues through the existing owner selection for workers that have that interface. Files cannot acquire a private database operation by changing a filename to the name of a database.

The label identifies a service, so the policy grants access to the directory as a whole. It does not encode the user's choice of a particular file. A trusted package installed under either of the two reserved identities receives the corresponding methods. In addition, the privileged installation and operator interfaces can initiate application calls. The controlled prototype assumes that the package administrator and the operator are trusted.

### What is shared across packages

The worker API has two functions for text access. Neither function returns an open descriptor to JavaScript. The promise resolves when the worker has received and decoded a Records reply.

```ts
type SharedText = {
  readFile(name: string): Promise<string>
  writeFile(name: string, body: string,
            expected: string | null): Promise<number>
}
```

The worker translates these functions to the existing Report request mechanism. A successful read carries a JSON string in `value`. A successful write carries the number of bytes committed. The native service adds a `storageUs` observation around the dispatch. The worker unwraps the returned value before handing it to the application.

The applications share the source code that selects and edits a file. The package builder compiles that code into each bundle, and the two service factories construct independent editor objects. This distinction matters when diagnosing a stale display. A write in one worker can complete without changing the selected body stored by the other worker. Reload is an explicit action in the editor.

## 3. A conditional replacement without a revision table

A document operation starts with the state of one directory entry. The entry is absent or contains a body. The empty string describes a present file of length zero. A create request supplies a null expected value. A replacement request supplies the exact previous string, which may itself be empty.

The resulting conditions can be expressed with a table. Here `A` and `B` represent distinct byte strings.

| Existing state | Expected value | Proposed value | Decision |
| --- | --- | --- | --- |
| Absent | null | Empty string | Create an empty file |
| Empty string | null | A | Reject an attempt to create over an existing file |
| Empty string | Empty string | A | Replace the empty file |
| A | A | B | Replace the current file |
| B | A | A | Report a changed document |

The caller can distinguish an accepted empty write from an error because the response contains `value: 0`. Code that tests the truth of the returned number would misclassify that response. The implementation tests for the error field in the envelope.

The Files and Notebook methods both accept a compound edit. The operator-facing methods encode it as a JSON string so that the same call can carry a null expected value during creation and a string during replacement.

```ts
type Edit = {
  name: string
  body: string
  expected: string | null
}
```

Passing the entire previous body has a measurable cost. It also makes the comparison independent of timestamp resolution and removes the need to commit a separate version record alongside the file. A numeric version would distinguish a sequence in which a document changes from A to B and then back to A. A comparison against A accepts that sequence. This workload requires detecting a different current body. It does not require detection of intervening edits that leave identical bytes.

### Why comparison runs inside Records

Consider two independent requests. Files reads A and prepares B. Notebook also reads A and prepares C. Both editors have accurate information at the time of their reads. If each editor checks the current file before a separate unconditional write, both checks can complete before either write. The final state then depends on the order of those writes.

This implementation places the read, comparison and replacement together in the serialized Records request handler. For the supported clients, either Files commits B first and Notebook observes B during its comparison, or Notebook commits C first and Files observes C. Both writers cannot pass the comparison against A when their replacements differ from A.

```mermaid
sequenceDiagram
    participant F as Files
    participant R as Records
    participant N as Notebook
    F->>R: read(name)
    R-->>F: A
    N->>R: read(name)
    R-->>N: A
    N->>R: write(name, C, A)
    R-->>N: bytes written
    F->>R: write(name, B, A)
    R-->>F: document changed
    F->>R: reload(name)
    R-->>F: C
```

This property comes from the current execution model. Starting another process that writes directly to the directory would change the assumptions. In particular, it could replace an entry between a path check and an open, or between the comparison and the rename. A direct mount in every editor would require a different concurrency protocol.

### From a leaf name to a regular file

The native code derives the storage directory from the database path supplied to `Database::open`. A host regression test supplies a temporary path. The guest supplies the path in the Records filesystem. Both cases use the same implementation of directory creation and document access.

The filename check excludes separators and leading punctuation. The resulting string can name a single entry below the document root. The service checks the root with `lstat`, which exposes the type of the entry itself, and requires a directory. It creates the root on first use if necessary. It checks an existing child for the regular-file type and for a length within the supported bound. The read opens with `O_NOFOLLOW` and checks the number of bytes returned against the observed length.

Name checks and file-type checks solve separate problems. A string can be a well-formed text filename while the filesystem entry it names is a symbolic link. The native test constructs such a link and submits a read and a write through the Files label. It also replaces the directory itself with a link and verifies that listing and Notebook access are refused.

Metadata access has its own policy. The root, data, temporary and device directories remain available for inspection in Files. The Documents directory adds a fifth location. The metadata listing contains names, directory flags and sizes. A visible SQLite filename does not qualify as a text document.

### The replacement sequence

After the comparison succeeds, Records creates a staging file inside the same directory. The fixed name `.pending` cannot be supplied through the application filename rules. The single writer can therefore reclaim a remnant from an interrupted earlier request before beginning a new replacement.

```text
validate the routed caller and direct filename
inspect the current entry
read and validate existing text if present
compare presence and body with the supplied expectation
validate the proposed text
remove an abandoned .pending file if present
open .pending with exclusive creation
write the body and check the exact byte count
synchronize the file and close it
rename .pending to the selected name
return the written byte count
```

Writing directly into a truncated destination exposes an intermediate state when a write is short or interrupted. Staging keeps the original target available during preparation. The implementation treats a short read or write as an unsuccessful operation. A failed replacement attempts to remove the temporary file. The file is synchronized before its descriptor is closed.

The protocol does not synchronize the containing directory after the rename. Its recovery experiment uses a controlled guest restart, and its conclusions are limited to the tested configuration. Properties under physical power loss depend on the filesystem and storage implementation. They require a separate experiment.

## 4. The cost of serializing an edit

The transport limit applies to a complete serialized request. A limit on the displayed character count cannot establish that bound. Even knowing the number of UTF-8 bytes in the original text is insufficient on its own. The representation changes again when a JSON string contains control characters, and some commands carry a second JSON encoding inside the first.

One example is a two-byte accented letter. A file containing 1,024 instances of `é` occupies 2,048 bytes in UTF-8. The same byte budget holds 512 instances of the four-byte character `🌙`. A JavaScript string containing those 512 characters has length 1,024 because the JavaScript length counts UTF-16 code units. The editor therefore uses a `TextEncoder` to compute the byte count. Records repeats validation on the received bytes.

For a more demanding input, consider U+0001. This value occupies one byte in UTF-8. JSON encodes it as the six ASCII characters in `\u0001`. An outer string encoding introduces another backslash. A guarded write can contain two complete bodies, so the difference is significant even for a small document.

### Measuring four representations

I measured the byte length of the JSON serialization at four points. The first object is a native write request. The second is the operator method call carrying the edit as a string. The last two objects are Files and Notebook view replies assembled with the compiled packages and a shared document selected. The Notebook fixture contains no private notes. The filename occupies the full 128-byte ASCII budget. The staged comparison uses the same body for the expected and replacement values.

| Input | Body bytes | Records write | Operator call | Files snapshot | Notebook snapshot |
| --- | ---: | ---: | ---: | ---: | ---: |
| ASCII letters | 2,048 | 4,276 | 4,324 | 7,575 | 9,487 |
| Accented UTF-8 letters | 2,048 | 4,276 | 4,324 | 7,575 | 9,487 |
| U+0001 controls | 2,048 | 24,756 | 28,900 | 17,815 | 19,727 |

The two ordinary text samples occupy the same number of bytes after serialization because neither sample requires extra JSON escapes. The control sample expands the Records write by 20,480 bytes. The arithmetic follows from 4,096 input bytes across the two bodies, each requiring five additional bytes. The nested operator encoding adds another backslash per escaped character.

The common Report capacity is 16 times 4,096 bytes, or 65,536 bytes. The largest operator sample occupies approximately 44.1 percent of that capacity. This comparison establishes that the measured objects fit in one message. Other combinations of package code, private rows, directory entries and future fields require independent measurement.

The Files service omits the listing when the editor is active. Returning the directory and the editor simultaneously would consume capacity without displaying the directory. Notebook retains its private state during a shared edit so the user can return to the previous selection. The resulting difference is visible in the measured snapshot sizes.

### A failure before any filesystem operation

Records already used SQLite's JSON functions to extract fields from service requests. A small host probe against the pinned SQLite 3.44.2 object exposed a case where validation after extraction would have been too late.

```sql
SELECT hex(json_extract('{"a":"x\u0000Y"}', '$.a'));
```

The result was `78`, the hexadecimal encoding of `x`. The suffix of the value had disappeared. Checking the returned string for a zero byte would therefore find none. A second probe with an escaped lone high surrogate returned `EDA080`. Those bytes do not encode a Unicode scalar value.

The implementation checks the encoded document request for a NUL escape before asking SQLite to extract the fields. This scan must distinguish an escape from a literal backslash followed by the characters `u0000`. Each time it encounters a backslash, it consumes the escaped character as well. A pair of backslashes therefore represents one literal backslash and does not introduce a Unicode escape.

```text
JSON spelling           Intended document data
"x\u0000Y"              a NUL between x and Y
"x\\u0000Y"             x, a literal backslash, u0000 and Y
```

The native regression writes the second form and verifies that it reads back unchanged. It also supplies a malformed surrogate escape and a regular file containing an invalid UTF-8 byte sequence. The service checks lead bytes and continuation counts, excludes overlong encodings, rejects the surrogate range and excludes values above U+10FFFF. This validation also covers files created outside the desktop before it starts. The ordinary transport supplies valid JSON text, but that alone does not validate the content retrieved from disk.

## 5. Two editors and a private draft

The shared editor has to keep track of two different observations of a document. The worker knows the last body it read or wrote. The user may have started typing against an earlier body. A fresh worker snapshot cannot be allowed to change the basis of an unsaved edit.

The worker representation contains a filename, an optional saved body, an editor generation and a possible error message. The view creates a local draft when the first edit occurs. That draft contains the current filename, the proposed text and the body against which editing began. Each additional keystroke updates the proposed text while retaining the original expectation.

```tsx
const [draft, set] = React.useState<Edit>()
const edit = draft ?? {
  name: s.name,
  body: s.body ?? '',
  expected: s.body
}
```

The draft belongs to React. The worker receives no keystroke events while a user types the body. When the user selects Save, the action includes the draft object. The shared worker code submits the guarded write to Records and updates the selected body's generation only after the operation succeeds. React uses that generation as the editor key. A new key replaces the draft component with a fresh instance initialized from the acknowledged body.

If the comparison fails, the worker records the message and leaves the generation unchanged. React retains the draft. The user can copy that text before choosing Discard & reload. An explicit reload increments the generation and starts the next edit against a new base.

| Event | Worker state | Local editor |
| --- | --- | --- |
| Select an existing filename | Read and select the body | Display the selected text |
| Type a character | Unchanged | Store the base and proposed body |
| Another worker saves | Selected body may be stale | Retain the draft |
| Save succeeds | Update the body and increment the generation | Replace the draft with the acknowledged text |
| Save conflicts | Retain selection and report the error | Keep the unsaved text |
| Discard and reload | Read again and increment the generation | Use the newly read body |
| Close | Clear the shared selection | Return to the application |

The generation belongs to the local editor. It is distinct from the instance counter used by Fleet to distinguish loaded packages and from the revision field in a private note. Incrementing the editor generation affects local presentation only. The persistent write condition remains the body comparison.

### Opening a file from Files

Files displays a filename and a separate application button. Selecting the filename requests a local edit. Selecting the application button requests the associated handler. The association table is small enough to be expressed as a suffix check. A plain text file opens in Files. A Markdown file is offered to Notebook through an imported method.

```ts
async function open(name: string) {
  if (name.endsWith('.md')) {
    await api.rpc<string>('notebook', 'openfile', name)
    return 'notebook'
  }
  await editor.openfile(name)
  return 'files'
}
```

The actual implementation also records the result for display. Fleet checks that Files imports `notebook.openfile`, that Notebook exports the method, and that the request and result match the declared signatures. Notebook obtains the body from Records under its own label. The call argument contains the name. It cannot convey a descriptor, a host path or a direct reference to the originating worker's memory.

Choosing Notebook selects the file in that application's service. Window position and focus remain under Atlas control. A user may have to bring the receiving window to the front. Each worker keeps one shared selection at a time and asks the user to close it before switching to a different shared file.

![Notebook shared editor on the Sculpt guest](_assets/genode-039-notebook.png)

*Notebook v3 displays the Markdown source in its shared editor. The saved byte count matches the 180 bytes reported in Files.*

### Preserving Notebook's existing work

Notebook presents the shared editor from within its existing view. Its private draft state remains allocated in the parent component while the shared editor is visible. This allows a user to begin typing an untitled private note, receive a Markdown document from Files, edit that file and return to the unfinished note.

The title field is significant in the regression test. The existing private editor requires a nonempty title before autosave. I left the title empty and typed a body. The resulting draft could exist only in the React state. After closing the shared document, the browser test compared the text of the private editor with the original draft and queried the private note count. The text was present and the count was zero. A test using an already saved note would have been unable to distinguish preserved React state from a fresh query of the database.

The shared editor does not disable Notebook's existing autosave for a titled private draft. These are independent mechanisms. Saving a shared document never inserts its text into the private notes table. Any private saves still follow the original private editor rules.

## 6. Host transfer through the operator

The developer can reach a running Fleet installation through its local QEMU operator socket. Studio already serializes commands as UTF-8 JSON, appends a newline and waits for a reply. Import and export use this connection and the existing method dispatch. They do not require a network listener in Files or a file-upload feature in the web application.

The command-line interface accepts the host path and guest name as separate positional arguments. The order follows the direction of data movement.

```sh
studio=repos/gems/experiments/workspace/studio/studio
socket=../desk36.operator

"$studio" --socket "$socket" import ./observations.md observations.md
"$studio" --socket "$socket" call files open '"observations.md"'
"$studio" --socket "$socket" export observations.md ./observations-copy.md
cmp ./observations.md ./observations-copy.md
```

These commands assume a running guest with both packages available, a new guest name and a new local export path. The `call` argument is JSON. Its two levels of quoting preserve the JSON string through shell argument parsing. Import and export take ordinary paths and names.

An import reads at most one byte beyond the allowed size. That extra byte distinguishes a complete 2,048-byte source from the leading bytes of a longer file. The CLI opens the input in binary mode so that the host runtime performs no newline conversion. It checks the byte count and absence of NUL, decodes UTF-8, then sends a `files.write` request with a null expectation. An existing file therefore cannot be replaced accidentally by another import.

An export calls `files.read` and obtains text. The client encodes the result as UTF-8 and opens the human-supplied host destination with exclusive creation. A guest-supplied string never selects the output path. The export reports the byte count. The regression compares the actual file contents separately because equal lengths do not establish equal bytes.

Line endings deserve a specific test. Browsers can normalize the line breaks of edited textarea values. The byte-for-byte transfer test imports a mixture of CRLF and LF line endings and exports it before any editor modifies the text. A second test exports the edited value and compares it against the new text. Neither claim assumes the original line endings survive interactive editing.

The method set is deliberately small. The two service methods named `write` and `savefile` both call the same underlying guarded write. The latter is also available to the operator through Notebook for exercising a cross-service edit. It does not insert a note into the private library.

| Method | Argument | Result |
| --- | --- | --- |
| `files.list` | Allowed directory name | Serialized metadata array |
| `files.read` | Leaf name | Text |
| `files.write` | Serialized edit | Byte count |
| `files.open` | Leaf name | Selected application identifier |
| `notebook.openfile` | Leaf name | Selected document name |
| `notebook.savefile` | Serialized edit | Byte count |

## 7. Testing the implementation by layer

The behavior of interest spans several independent programs. A comparison test inside C++ can establish that a stale write is detected. It cannot show whether the rejected draft survives in a React component. A browser test can verify draft retention, but a simulated transport cannot tell us whether the guest's filesystem supports the required replacement operation. I used three tests to separate those claims.

### Native storage checks

The native harness compiles the same `database.h` used in Records against the SQLite object retained by the earlier database experiment. Each execution supplies a new temporary directory. The harness calls `Database::run` with explicit labels and checks complete JSON replies for the expected successful operations.

The first test reuses the earlier manager and application database regression. That regression distinguishes the private rows belonging to the manager, Tasks and another worker. It checks that extending the native dispatch does not remove the previous behavior. The second test exercises document operations specifically.

| Experiment | Observation |
| --- | --- |
| List an initially absent Documents directory | Directory created and returned as an empty list |
| Read or create through unrelated labels | Operation refused |
| Create the same empty file twice | First write returned zero, second write reported a conflict |
| Read the empty file through Notebook | Empty string returned |
| Replace it with accented and multibyte text | Eight bytes reported and listed |
| Submit the same expectation again | Changed-document reply |
| Leave an incomplete staging file | Subsequent replacement succeeded |
| Submit a body of 2,047 ASCII bytes and one accented character | Oversize body refused |
| Submit 2,044 ASCII bytes and one four-byte character | Exactly 2,048 bytes accepted |
| Supply a symbolic link as the document or root | Access refused |

The native harness passes a label explicitly. The guest serial log supplies independent evidence that the running system constructs the labels used in the harness. Both checks are required to connect a local policy test to an actual guest application.

### Browser interaction

The second test used host Chrome through Playwright. It loaded the Studio renderer, compiled the two real application packages and supplied an in-memory implementation of the worker exchange. The private note queries ran against an in-memory SQLite database. The document operations used a map and a body comparison. This test isolates the application behavior from Genode scheduling and filesystem operations.

The script opened a new file in Files, entered 513 moon characters and verified that the Create button was disabled. It replaced them with the short text `First draft`, created `Field journal.md` and selected Notebook from the association column. Both applications then displayed the original document.

The next sequence deliberately created divergent edits. Files contained the unsaved text `Local edit`. Notebook saved `Revised in Notebook · β`. The Files save produced a changed-document message. The test read the textarea value directly and verified that the text was still `Local edit`. Only after the explicit reload did Files display the new Notebook text. The test also verified the private draft and the plain text association.

This is evidence about the actual package code running in the host browser. The deliberately controlled scheduling makes the conflict reproducible. The host screenshot alone would show one editor state at a time and could not establish the sequence. The browser test asserts each intermediate value.

### Integrated guest

The third test used the desktop image assembled for the integrated Fleet experiments. The QEMU guest ran Sculpt on Genode base-hw with two virtual CPUs and 12 GiB of guest RAM. The build reused the project's source-built standalone V8 and Blink components. The native service and application packages came from this experiment. The host Chrome process used in the preceding test did not participate in the guest transfer.

The filtered guest log identifies both workers and the two native sessions. It also records the versions that Blink displayed.

```text
[init -> runtime -> fleet -> notebook] standalone V8 12.2.281.28 role=svc_worker
[init -> runtime -> records] Report session label=fleet -> notebook -> call
[init -> runtime -> fleet -> files] standalone V8 12.2.281.28 role=svc_worker
[init -> runtime -> records] Report session label=fleet -> files -> call
```

The operator began by reading the number of private notes. It then created a host file whose exact text, written with escaped line endings, was `Observations · première journée\r\nRain at 07:15.\n`. The original contained 51 bytes. The first import reported 51, the first export reported 51, and the two host files compared equal byte for byte. A second create attempt with the same guest name was refused. Exporting to the already occupied host path was also refused.

Files then saved a new draft with the original body as its expectation. An application call to `files.open` selected Notebook. The script submitted another replacement through `notebook.savefile` with the Files draft as its expectation. The replacement contained a Markdown heading, the survey observations and a list of tasks for the next visit. The new body occupied 180 UTF-8 bytes.

The test submitted a stale edit through Files, still based on the intermediate text. Records returned `document changed`. The script attempted an out-of-directory read, which produced `document name`. It imported a second, plain text document and exported the Markdown file again. The exported bytes matched the 180-byte expected body. A fresh list showed the following entries.

| Name | Bytes | Associated application |
| --- | ---: | --- |
| Field journal.md | 180 | Notebook |
| Reading list.txt | 40 | Files |

The private document count was zero at both ends of the sequence. This comparison checks that the association and saves did not create a private note. The guest script used the operator methods to drive the worker behavior. The browser test exercised the editor buttons and conflict presentation separately.

### Reading the same file after a second boot

The integrated runner restarted the guest on the same writable disk. The second phase of the document script used the restored services. It called `files.open` for the existing Markdown document, requested the body through Files and exported it under a newly allocated host path. The script compared that host file with the expected UTF-8 encoding of the complete edited text.

The comparison succeeded. The guest listing still contained the 180-byte Markdown file and the 40-byte text file. The private Notebook count remained zero. The recovery check compared the full contents of the Markdown document and inspected only the size of the second file.

```text
Documents {'Field journal.md': 180, 'Reading list.txt': 40}
Private Notebook count unchanged 0
PASS recover reopened and exported Field journal.md
```

This second read distinguishes persistent data from the first worker's memory. A process-local cache from the initial run could not supply the new guest's response. The restored directory and exported contents establish recovery across this controlled boot sequence.

## 8. Reproducing the measurements

The project has separate repositories for the working Genode tree, ticket history and public source overlay. The source commands below run from the Genode root. Set `ticket` to the corresponding ticket directory in the research checkout. The native check also needs the SQLite object from GENODE-022 and the previous database harness from GENODE-030. The browser check uses the workspace dependencies and the built Studio renderer document. These prerequisites matter when reproducing the work from the public overlay because generated build products are excluded from source control.

```sh
ticket=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations
bash "$ticket/scripts/check-native.sh"
node "$ticket/scripts/02-browser.mjs"
node "$ticket/scripts/04-wire.mjs"
```

The browser script writes freshly compiled packages into the ticket's local evidence directory. The serialization script reads those packages to measure the actual view, style and header strings. If the package implementation changes, the measured snapshot sizes can change even when the body limit stays fixed.

After installing the desktop, run the first guest phase against an operator socket that has both applications available. Use a guest with unused fixture filenames for this phase. The script derives the operator socket from the supplied guest name and the source root's parent directory.

```sh
python3 -B "$ticket/scripts/03-guest.py" desk36 initial
```

The recovery phase expects the same writable disk after boot and the two services available again. It reads the existing document and exports it to a new temporary path. It does not import either fixture.

```sh
python3 -B "$ticket/scripts/03-guest.py" desk36 recover
```

This separation is important for a recovery test. Repeating the initial phase would attempt to create a new object. Using a new writable overlay would omit the previous state. Either change would answer a different question.

## 9. Boundaries of the result

The experiment demonstrates a small shared document interface across separately scheduled applications. The application-specific decisions remain visible in the code. Files selects a handler from two known suffixes. Notebook distinguishes shared editing from private indexing and autosave. Records supplies a single conditional replacement operation to both clients.

Several extensions would change the assumptions.

- **Large files** require incremental transfer and an explicit backpressure policy. Sending two complete bodies becomes expensive before it becomes impossible.
- **Untrusted applications** need narrower grants than the two trusted package identities. A user selecting one file could authorize access to one object without authorizing directory-wide access.
- **Multiple independent filesystem writers** require a serialization mechanism understood by all writers. The current compare-and-replace property follows from the one native entrypoint.
- **Automatic merging** requires retaining the base, local edit and current remote version and presenting a decision when the edits overlap.
- **Power-loss recovery** requires fault injection around staging, synchronization and rename on the actual filesystem and storage device.

The main result is the relationship between persistent state and editing state. Only the storage component can compare a proposed replacement against the bytes it is about to change. Only the editor can preserve work that the user has not yet submitted successfully. Keeping those responsibilities separate allowed a stale save to fail visibly while the local draft remained editable.

## Source and evidence guide

The implementation is published in the [Sculpt lab repository](https://github.com/wesen/sculpt-lab). The links below locate the code that defines the experiment and the tests that qualify each claim. The working source changes were committed as `3ea6799` for native storage, `998e494` for host transfer and `434647e` for the two applications. The shared worker API was added in `9b7d6ce` and `7392b50`.

- [Storage deployment](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/build), [Records entrypoint](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/src/app/records/store.cc), [database and document implementation](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/database.h) and [Report transport](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/services/include/channel.h) define the guest namespace, session handling, comparison and capacity.
- [Fleet routing](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/policy.js), [manager](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/manager.js), [worker](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/fleet/worker.js) and [TypeScript API](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/api.ts) describe the worker interface and method checks.
- [Shared worker state](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/files/shared.ts) and [React text editor](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/files/editor.tsx) contain the selection, draft and generation handling.
- [Files service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/files/service.ts), [Files view](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/files/view.tsx), [Notebook service](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/notebook/service.ts) and [Notebook view](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/apps/notebook/view.tsx) show how the two packages use the common code.
- [Studio command parser](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/studio) and [socket exchange](https://github.com/wesen/sculpt-lab/blob/main/genode/repos/gems/experiments/workspace/studio/deploy.py) implement local transfer and framing.
- [Native assertions](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/scripts/01-documents.cc), [native driver](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/scripts/check-native.sh) and [native output](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/native.txt) cover the real C++ dispatch on the host.
- [Browser interaction script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/scripts/02-browser.mjs) and [browser results](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/browser.txt) cover the user interaction under host Chrome.
- [Serialization script](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/scripts/04-wire.mjs) and [measurements](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/wire.txt) give the byte counts for the four message types.
- [Guest driver](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/scripts/03-guest.py), [first boot](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/guest-initial.txt), [session labels and view versions](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/guest-workers.txt) and [recovery](https://github.com/wesen/sculpt-lab/blob/main/ttmp/2026/12/18/GENODE-039--shared-documents-and-file-operations/sources/guest-recover.txt) supply the integrated evidence.
