---
title: "Restoring Relay conversations through private SQLite stores on Sculpt"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, sqlite, relay]
tickets: [GENODE-043]
---

# Restoring Relay conversations through private SQLite stores on Sculpt

An interrupted answer, a saved document and a generated application are all visible in the same Relay workbench. They have different lifetimes. A partial answer should reopen as a stopped response. A document should keep its sections and revision. A user should be able to reopen either version of the generated application. A live event display, in contrast, can start empty. A storage implementation has to preserve these distinctions even when all the original JavaScript processes have exited.

The Slop Computer port to Sculpt now saves Relay data through a standalone V8 worker and a native SQLite service. The experiment generated a conversation, regenerated an answer, created a widget, edited a document and stored two versions of an artifact. The guest then booted again from the same writable disk. A fresh Relay page recovered eight messages in the test conversation, two alternatives for the regenerated answer, the widget and the edited document.

![Relay in the guest showing the Guest inspection conversation and Sculpt field notes](_assets/genode-043-r3doc.png)

*Figure 1. The first session in QEMU used a deterministic provider. The left column lists two conversations. The chat in the middle contains eight messages. The document to its right is at revision two, with one section still to write. The Events panel at bottom right shows activity during this page session.*

## 1. What exactly must survive a reboot?

The original application already specifies the data model. Its `apps/relay/js/docs.js` defines how to serialize a chat, a message and an object. The companion `store.js` defines when to save each value, how to construct paths and when to load the contents of a chat. The Genode port retains both pieces of application logic. A new storage implementation provides the operations those modules invoke.

The first operation is `ST.init(caps)`. It asks for the local user's ID and creates a base path. The present desktop has one local owner identified as `local`. The resulting root is `data/users/local/relay`. The following table uses example IDs to show the document relationships.

| Relative path | Stored fields | When the application reads it |
| --- | --- | --- |
| `meta/workspace` | Layout tree, focused pane, visible tabs and sidebar state | Workbench startup |
| `chats/a` | Title, model, update time, message count, parent and summary | Recent-chat list |
| `msgs/a.0` | Chat ID, message position, role, status and alternative branches | Opening chat `a` |
| `objs/d` | Document metadata, sections, revision and content | Workbench object list |
| `objs/t` | Artifact title and version metadata | Workbench object list |
| `code/t.2` | Source text of one artifact revision | Selecting artifact version two |
| `objs/i` | Image metadata and a private asset ID | Object restoration |

A reference to a chat and the transcript of the chat are deliberately separate. The function `ST.loadAll()` starts three requests together. It retrieves the workspace, up to 200 chats in descending update order and up to 1,000 objects. When a chat is actually opened, `ST.loadMsgs(c)` selects messages with a matching chat field, sorts them by their numeric position and rebuilds the branch arrays. Sorting by the text of the document ID would place a suffix of `.10` before `.2`.

The message serializer removes transient fields from parts. It also converts an in-progress streaming status to a stopped status. The test suite saves a response with the input status `streaming` and checks that the newly loaded message reports `stopped`. This is one reason to test with the original serializer. A test that saved and loaded an arbitrary JSON object would establish that SQLite preserves the value, while missing the application's recovery semantics.

## 2. Where the storage code runs

Each Relay window has a Blink document and a page JavaScript context. A second JavaScript context runs in a standalone V8 worker. The page owns the editor, local snapshots and pending input. The worker validates storage operations and supplies SQL statements. The C++ Records component owns the SQLite connections.

```text
Slop Relay in relay_ui
    ST.saveMsg(chat, message)
    DOCS.msg(chat, message)
    db.doc(path).set(body)
           │
           │ Report carrying {target, payload}
           ▼
Fleet service in relay
    relay("store", payload)
    createStore(api) → validate and select a statement
    api.query(sql, values)
           │
           │ SDK request on a separate Report connection
           ▼
Records
    Database::run(request, "fleet -> relay -> call")
    Database::sdk → SQLite → app-relay.db
           │
           ▼
    one JSON value returned through the same processes
```

This division makes two types of identity visible. The path prefix expresses the application's idea of a local user. The Genode session label identifies the application to the native service. A worker request for Relay goes to `app-relay.db`. A request from Desktop Notes goes to `app-desktop_notes.db`. The test starts Records twice with these distinct labels, creating the same Relay schema in both private databases. The second application sees zero rows despite the first application's saved work.

The fixed user ID implements the current single-user desktop. It does not authenticate a person or implement multi-user login. The session label selects the database for this route. Those two decisions take place at different layers and have different purposes.

## 3. A document API over a scalar SQL interface

The page receives `db`, `user`, `assets` and `files` through `window.relayStore`. A document read returns a snapshot with `id`, `exists` and a `data()` method. A collection read returns an array of snapshots and its length. This is the interface used by the existing application. For example, opening the messages for one chat involves a call of the following form.

```js
const q = await db.collection('data/users/local/relay/msgs')
  .where('chat', '==', 'a')
  .limit(1000)
  .get()

const messages = q.docs.map(d => d.data()).sort((a, b) => a.n - b.n)
```

The store implements equality on the chat field, descending order on the updated field, direct-child selection and an explicit result limit. A path has at most 16 segments and 1,000 bytes in total, with at most 200 bytes per segment. A document path has an even number of segments. A collection path has an odd number. These constraints come from Slop's runtime. The worker also requires the local Relay prefix.

The private table has a text path as its primary key and a JSON text body. For a collection query, the implementation checks the prefix and rejects a remainder containing another slash. The host test inserts a nested document under a chat. The direct collection still returns exactly the two top-level chats in the requested order.

The native SDK method binds the JSON text of the arguments to `?1` in a prepared statement. The statement returns at most one scalar, which must be valid JSON. A string such as `Atlas` stored in a text column is not itself a complete JSON value. The query can wrap that string with `json_quote` or use `json_object` for a structured reply. The store uses the latter form to return a path, a piece of a body and an indication that more pieces remain.

The current implementation uses one row at a time. The database can repeat the prefix scan and sort for successive row offsets, so this choice carries a cost. For this experiment it supports the existing scalar API and bounded messages. A production implementation could use key-based continuation and pack several small rows within the same response.

## 4. Fitting a large document into a small request

Slop permits a serialized document of up to 256 KiB. The native channel has 65,536 bytes, including transport metadata. A large document cannot fit in a single request. A second complication arises when a field in one JSON envelope contains serialized JSON for the next hop. Each boundary can escape characters again.

The page sends fragments of at most 4,096 UTF-16 code units. Consider a string of control characters requiring the six ASCII characters of a JSON Unicode escape. When this escape enters a second JSON string, its leading backslash needs another backslash. In this case the text accounts for 28,672 bytes before the SQL and request fields. The host test sends 4,096 copies of the character with value one. Its measured sizes were as follows.

| Measurement from the host harness | Bytes |
| --- | ---: |
| Maximum tested serialized document | 262,144 |
| Largest measured page payload or reply in the exercise | 24,661 |
| Largest measured SDK request to Records | 28,830 |
| Working target for each page payload | 32,768 |
| Native channel capacity, including envelope | 65,536 |

The two measured maxima cover different serializations. Their difference is not a fixed per-message overhead. The instrumented host page records the JSON request payload and response. The Records client records the complete serialized SDK request including the statement text. The guest uses its own outer envelope.

There are also three units of length in play. JavaScript indexes strings by UTF-16 code units. SQLite's `substr` on text counts Unicode characters. The channel limits bytes. A supplementary character such as a moon symbol occupies two JavaScript units and four bytes of UTF-8. The writer checks the final code unit of a prospective fragment and moves the split point left if it would separate a surrogate pair. The document reader increments its own part number and lets SQLite apply that number to its character offsets. It never interprets a JavaScript output length as an SQLite offset.

The host test stores 7,000 repetitions of a string containing two CJK characters and one supplementary symbol. It compares the reconstructed string exactly. A separate test creates a JSON body of exactly 262,144 bytes, reads it back, compares the serialized values and deletes it. These tests check different boundaries.

## 5. Atomic publication with a connection per call

A database transaction normally starts and ends on one SQLite connection. Records opens a private database connection for each SDK invocation. A call that sends `BEGIN`, followed by several calls to change records, would therefore fail to put those writes in the intended transaction.

The store gives a batch one visible publication statement. The input is an array of path and data pairs. Validation checks every path and the permitted body size. An individual document can consume its full 256 KiB payload allowance. A multi-document batch includes its metadata in that same budget. The shape of a simple operation is shown here.

```js
await db.commit([
  {path: base + '/chats/a', data: {title: 'Guest inspection', updated: 100}},
  {path: base + '/msgs/a.0', data: {chat: 'a', n: 0, branches: [[]]}}
])
```

For a small batch, SQLite expands the input using the JSON table-valued function `json_each`. Large batches first store ordered pieces in a staging table. Only the final statement changes the visible document table. A deletion uses a null body with an insertion trigger that removes the corresponding document. The essential publication operation for an assembled batch is as follows.

```sql
INSERT OR REPLACE INTO relay_docs(path, body)
SELECT json_extract(value, '$.path'), json_extract(value, '$.data')
FROM json_each((
  SELECT group_concat(part, '')
  FROM (SELECT part FROM relay_stage ORDER BY n)
))
```

The application already chains writes to the same key. The page store adds a queue for complete transfers across keys, since this version has one staging table per application. The worker checks that a continuation has the expected part number, object kind and file name. A new transfer begins at zero and discards earlier higher-numbered fragments. Unpublished pieces are invisible to document readers.

Two negative tests are useful here. First, a batch tries to remove a valid chat while also writing into another user's prefix. Validation rejects the foreign path. Second, a temporary SQLite trigger forces an abort on a later member of a valid batch. The first member tries to delete the same chat. A subsequent lookup still finds it. The latter experiment reaches SQLite after validation and tests actual statement rollback. The expected native output is `Database rc=19 constraint failed`.

An important limit follows from where this operation is used. The explicit `db.commit` call is atomic over its submitted mutations. The original Slop workbench also performs independent writes at different times. A sequence of separate calls saving a chat, a message and a workspace does not constitute one cross-document transaction.

## 6. Revisioned files and images

An exported file has a relative name, a current revision and a set of immutable contents. A write adds a revision. Restoring a file changes which revision is current, while retaining later revisions for explicit reads.

```text
exports/atlas.md ── current ──▶ revision 1 ──▶ ordered file parts
                                 revision 2 ──▶ ordered file parts

image object ── asset ID ─────▶ revision 3 ──▶ data URL parts
```

A trigger on `relay_revisions` copies the staged pieces into the revision's part rows and updates the named file's current reference. A staged transfer that never reaches this operation leaves the old file current. The restore query checks that a reference belongs to the named file. The harness tries to restore a revision under a different path and verifies rejection.

Image bytes use the same part storage. An image has an empty internal file name and a revision ID. The original image object stores the ID alongside its dimensions and MIME type. During restoration the page can retrieve the asset, rebuild its data URL and make the URL available synchronously while the existing UI constructs image elements. This approach retains loaded image data in the page's memory. A bounded cache would be valuable for workspaces with many large images.

The original desktop can obtain a Blob through its browser host. The first Sculpt binary export test encountered Chromium shared-memory errors involving `/shm`. A Markdown export already worked, which narrowed the problem to the binary conversion path. An image that already has a base64 data URL can now enter the storage API directly using `assets.uploadURL`. The generated-application export work in GENODE-046 separately handles PDF and PNG bytes.

## 7. What the persistence experiments establish

The host experiment runs the actual Slop document serializers and persistence module in Chrome. It replaces display bookkeeping with small callbacks, loads the TypeScript worker in a fresh JavaScript context and sends SDK requests to a native test program compiled against the lab's SQLite object. That program calls the same `Database::run` entry point as Records. The first test series made 174 store calls including readback. The request count describes this exercise, which includes the maximum-size document. It is not an estimate for an ordinary chat.

| Experiment | Checked result |
| --- | --- |
| New browser page, worker context and native Records process | Saved chat, workspace and per-chat message restored |
| Two code revisions | The first and second source texts loaded independently |
| Image round trip | The restored data URL matched the canvas source exactly |
| Restoring a file reference | Current read returned version one. Reading version two explicitly still worked |
| Interrupted file transfer | A later read returned the earlier published file |
| Different Fleet caller | The independent database contained no Relay documents |
| Induced constraint failure in a batch | Earlier chat deletion rolled back |
| Full Sculpt reboot, same writable disk | Eight messages, two response alternatives, a widget and a document recovered |

![A recovered Relay workspace with the Observatory application and revised document](_assets/genode-043-restored-workspace.png)

*Figure 2. After restarting the guest, the sidebar contains Guest inspection, Second session and Station 04. Observatory is at version two. The revised document retains the Boot section. The Events panel starts at zero and the preview can be launched in a separate Atlas window.*

Serial evidence corroborates the restored frame. The first session reported the completed eighth message and the existence of the generated document. The restarted application then loaded the saved conversation and inspected its branches.

```text
G045 turn=8 done
G045 workbench chats=2 doc=true

after reboot
G045 restore messages=8 branches=2 widget=true doc=true
```

The screenshot contains a third chat because a later test in the first session created Station 04. The two-chat line was recorded before that step. The figure and serial transcript are observations at different points in the same experiment.

A second image, r4, exercised the private store directly inside the guest. A script committed two documents together. One stored text containing 9,000 JavaScript string units. The second named a PNG asset. The script wrote two revisions of one file, restored the first as current and verified that revision two remained readable. On the next boot the script found the existing documents, reopened the asset through the saved ID and compared both file bodies again.

```text
G043 write docs=2 image=true revisions=2 units=9000
G043 restore docs=2 image=true revisions=2 units=9000
```

The r4 application exercise also sent an additional dashboard proposal. Its original chat therefore reopened with ten messages and two branches. In this run the binary export probes read back a PDF and a PNG after the direct byte conversion change. The logged durations were 161 ms and 68 ms respectively. These are single successful operations with small inputs. The earlier r3 failures and the later r4 results are retained in the ticket.

## 8. Reproduction and review

From the prepared Genode source tree, use the ticket harness with the original Slop checkout. The driver expects the SQLite object compiled for GENODE-022, a configured workspace with Playwright and esbuild, and the Chrome executable used by the existing Studio tests.

```bash
tickets=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/19
slop=/home/manuel/code/wesen/slop-computer
bash "$tickets"/GENODE-043--*/scripts/04-test.sh "$slop"
```

To repeat the guest experiment, the diagnostic image builder in GENODE-042 includes the Relay page and selected test programs. Start the guest with the prepared disk, let the exercise complete, stop it and start again with the same writable overlay. A newly initialized disk cannot establish persistence across runs. The test should inspect both the application drawing and the serial markers from the fresh worker and page.

The working prototype has a single active Relay page and a single writer for the private store. Large workspace performance, simultaneous writers, stale revision reclamation and fault injection during disk writes require separate experiments. An orderly restart on the same disk verifies a different property from recovery after power loss.

### Source references

- The Slop Computer checkout at `8314bd07` contains the caller in `apps/relay/js/store.js`, the persisted shapes in `apps/relay/js/docs.js` and the original constraints in `pkg/rt/paths.go` and `pkg/rt/limits.go`.
- The [page implementation](https://github.com/wesen/genode-sculpt/blob/6c42d6a/repos/gems/experiments/workspace/studio/relay/store.js) supplies snapshots, sequencing and asset retrieval. The [worker implementation](https://github.com/wesen/genode-sculpt/blob/6c42d6a/repos/gems/experiments/workspace/studio/relay/store.ts) validates operations and issues SQL.
- The [private schema](https://github.com/wesen/genode-sculpt/blob/6c42d6a/repos/gems/experiments/workspace/studio/relay/schema.sql) defines the publication triggers. The [native Records service](https://github.com/wesen/genode-sculpt/blob/6c42d6a/repos/gems/experiments/services/include/database.h) supplies the scalar protocol and caller-based database selection.
- The GENODE-043 ticket contains the host driver, browser exercise, diagnostic page script, selected serial lines, build instructions and screenshots. GENODE-045 covers the workbench interactions. GENODE-046 covers the generated application and its separate preview process.
