---
title: When a compiler test result belongs to another program
aliases: [CTK-CL-RET7]
tags: [article, project, compiler-toolkit, common-lisp, testing, build-systems, reproducibility]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# When a compiler test result belongs to another program

Two requests to compare Common Lisp compiler diagnostics against SBCL returned the same failing output. The first driver invoked SBCL with `--script`. The second used a non-interactive process and an explicit `LOAD`. The second failure still quoted the first command line.

The output came from the same job. Gate had assigned job `j9285` to both requests, even though the repository snapshots contained different comparison programs. Neither the SBCL reader nor the Lisp compiler had seen the revised experiment.

This chapter examines how to determine which program produced a compiler test result. The investigation led to a change in how Gate selects work, identifies previous runs and attributes a verdict to the current checkout. It also led to a second execution of 155 historical Common Lisp checks. The distinction matters to anyone using the measurements in [[CTK-CL-016]] or the runtime comparisons in [[CTK-CL-RET5]]. A result that remains available after a change needs an explicit account of the inputs it describes.

The implementation is commit `e9d46aa` in `compiler-toolkit`. The experiment, complete request ledgers and reconstruction code are in `ttmp/2026/12/16/CTK-CL-RET7--review-compiler-evidence-and-declared-gate-inputs`. All project file references below are relative to that repository. The examples use the existing configuration API.

## 1. Define the object of a test

Consider a source program consisting of one definition and an expression that calls it. A differential test can run the source in our virtual machine, in the two native implementations and in SBCL. Some observations have to be normalized. A printed symbol can have different package qualifications in the two processes. An implementation can assign a different numeric value to a particular named limit. An error can reach the comparison driver at a different point in the compilation process.

A test therefore includes several programs. The compiler and the generated application determine one part of the outcome. The reference program, the launcher, the observation code and the comparison rules determine the remainder. A change to the launcher can affect which conditions are printed, handled or propagated. Changing a normalization rule can change the verdict while leaving the bytes of both compilers untouched.

The following minimal comparison illustrates the dependency.

```text
run driver
    read program.lisp
    start SBCL with a chosen set of startup options
    record each compiler condition in order
    run the toolkit on the same source
    compare the observed lists
    report the difference
```

The compiler sources can remain fixed throughout. If the driver changes from recording every condition to recording only warnings, the expected contents of the lists change. Reusing a previous result would skip the only operation that could detect the effect of that edit.

In Gate, a **family** is the resolved definition of a unit of work, including its input declaration. A **request** applies a plan to one repository snapshot. A request contains individual obligations, or **items**. A **job** is an actual execution that can supply one or more of those items. The request ledger connects each item to its job and records how the result was obtained.

| Ledger value | Meaning for the investigator |
| --- | --- |
| `run` | This request caused a job to execute. Inspect its log and tree. |
| `shared` | The request used a job already in progress. Locate the request that started it. |
| `cache` | A previous result satisfied the request. Locate the execution that produced it. |

These distinctions concern the provenance of the observation. A previously executed check can provide exactly the evidence needed for the new snapshot. A fresh run can still use the wrong source if its dependency declaration is incomplete. The investigation needs both the recorded provenance and the declaration.

## 2. Separate three questions about a changed file

The repository contains thousands of files under `ttmp/`. Most of them are plans, reports, measurements and diaries. The same tree contains Lisp fixtures, Node workers, Python analysis programs and the configuration of ticket-specific test suites. Some of the scripts are executed on each architecture. Others compute the expected answer independently.

Ordinary project work should allow a developer to edit an implementation diary without repeating the Common Lisp conformance run. A change to the script that enumerates the tests does require another run. The difference is whether that family reads the changed file.

An explicit suite can declare its script and data with the existing ordered patterns. Here is the input portion of a small family.

```ts
const inputs = {
  paths: [
    'ttmp/A/scripts/**',
    '!ttmp/A/scripts/rejected.*',
    'ttmp/A/data.json',
  ],
};
```

The first pattern includes the script directory recursively. The second removes one file. The final pattern includes a separate data file. Gate resolves the owning workspaces and their library dependencies as well. An ordered match gives precedence to the last pattern that decides a given path. The example needs no special exception for a particular programming language.

For an ordinary declared file, three decisions should agree on a test where every other input is fixed.

1. **Membership.** Is the path in the set of files the job may read?
2. **Reachability.** Does changing the path reach this family when the planner considers changes since the base?
3. **Identity.** Does changing the file's Git content record change the identifier the client uses for this family?

Membership is a property of a family and a path. Reachability is a property of the changed paths and the event policy. A family can be scheduled for an independent reason. For example, a checkpoint can request a representative set of programs. Identity includes all of the family inputs and the execution context. The three decisions can only be compared directly in a controlled experiment.

There is a fourth operation. `status --head` can attribute a nearby request to a worktree after a change to documentation. Even when the scheduler uses the correct job identity, an independent comparison in the reporting command can display an obsolete result. A complete review has to cover this use of the same path information.

## 3. Change one byte and compare the decisions

The experiment in `scripts/00-probe.mjs` uses a separate temporary Git repository. It starts with six small files. Each file initially contains the digit 1 followed by a newline. One observation replaces the digit with 2 in a single file, constructs a new snapshot, asks the Gate implementation for the affected families and fingerprints, and restores the original contents. Restoring all files also restores the initial tree identity.

A same-length edit isolates a content change. A checker that used only the path or size would have no basis for distinguishing the two files. A Git object record distinguishes them. The local configuration, family names, tool versions and pins remain constant throughout.

The matrix has three columns of decisions. Within each decision the first bit belongs to the family reading the scripts and data of ticket A. The second bit belongs to the reader of ticket B. The third bit denotes an unenforced control that ordinarily takes the non-ticket repository as input. A bit of one means that the predicate is true for that family.

| Path changed | Read by family | Reached before fix | Key changed before fix | Reached and key changed after fix |
| --- | --- | --- | --- | --- |
| `ttmp/A/scripts/check.mjs` | 100 | 000 | 000 | 100 |
| `ttmp/A/data.json` | 100 | 000 | 000 | 100 |
| `ttmp/A/scripts/rejected.ts` | 000 | 000 | 000 | 000 |
| `ttmp/A/notes.md` | 000 | 000 | 000 | 000 |
| `ttmp/B/control.mjs` | 010 | 000 | 000 | 010 |
| `README.md` | 001 | 001 | 001 | 001 |

The first two rows show the same defect for a directory pattern and a literal file. The third row tests the exclusion. The fourth row is a document under the same ticket as the affected script. The fifth row checks independence between the two ticket readers. The last row exercises ordinary broad inclusion outside the ticket tree.

The experiment recorded three disagreements on the original client. In the first row, for instance, the first family had permission to read `check.mjs`. Changing that program did not select the family and did not invalidate the job key. Explicitly specifying the family when submitting a request addresses selection only. If the earlier key remains available, Gate can still satisfy that explicit request using the earlier program.

The initial results are archived in `sources/00-probe.txt` and the corrected results in `sources/02-fixed.txt`. The corrected fixture also checks the vectors in code. A future regression can be detected by executing the fixture without a remote scheduler.

## 4. Locate where the information was lost

A repository change is visible in Git before it has any meaning to a compiler test. A changed path can belong to a package, a file outside any package, a project configuration or a working document. The planner first constructs a description of affected inputs and then considers the families that read them.

The original handling of the configured `ttmp/` prefix discarded those paths before the relevant readers ran. There were two independent sites where the information disappeared.

- The affected-path calculation discarded an edit to the driver before checking whether any family had included it.
- The Git index used to construct a job key excluded the same path. The family matcher could have recognized the path, but the path was absent from its input.

The job's actual input copy could still contain the new script. The copy was selected using the family's declaration. In a fresh execution, the worker could therefore run the correct script. The defect was visible when a previous observation was available or when planning omitted a required family.

```text
                  Git tree and changed paths
                          │
          ┌───────────────┴────────────────┐
          ▼                                ▼
   paths affected                    complete Git index
          │                                │
          │           resolved family      │
          │              reader            │
          └─────────► includes(path) ◄─────┘
                             │
              ┌──────────────┼──────────────────┐
              ▼              ▼                  ▼
       selected families  file records     execution copy
                             │
                      job fingerprint
                             │
                 run, share or use cache
```

The corrected implementation keeps a complete repository index until a family applies its selection. Only selected records contribute to that family's file digest. Keeping the full index changes the amount of information available to the reader. It does not make every ticket an input to every family.

### Resolve the declaration once

The relevant code is `tools/gate/inputs.ts`. The function `resolve` combines workspace membership, the workspace dependencies and explicit paths. The function `matcher` compiles the ordered patterns. The function `reader` supplies the predicate that can be reused across a scan of the repository.

The essential rule is short. The real implementation includes handling for npm's workspace identity and the paths needed to make a usable copy.

```text
reader(resolved):
    match = compiled ordered patterns of resolved

    includes(path):
        if the suite is unenforced and the path is outside inert prefixes
            return true
        if the path denotes the npm workspace inventory
            return whether this family uses that inventory
        return match(path)

    return includes
```

On an enforced job the declared paths define the source files available to the job. On an unenforced job the client conservatively includes the ordinary repository as well. An explicit declaration still has a purpose under an otherwise inert prefix. It identifies a file that the author actually depends on there.

The npm case is useful for understanding the difference between copying and hashing. `filesOf` can include workspace manifests needed to establish the package layout. For that use Gate fingerprints a normalized workspace list. An unrelated textual edit to a manifest is not necessarily a change to that layout. When the family also reads the manifest as source, its ordinary content rule applies. A reviewer should check which property of a file is being used before equating every copied byte with a semantic dependency.

### Retain the Git records

In `tools/gate/cache.ts`, `treeIndex(repo, tree)` iterates the records of `git ls-tree -r -z --full-tree`. The result maps repository-relative paths to Git's mode, object type and object identifier. A change to the executable mode can matter even when the text is unchanged. The NUL-delimited form of the command also keeps the boundaries between file names explicit.

The job identifier is derived in `fingerprint`. The following pseudocode shows the inputs to the digest.

```text
begin with version ctk-inputs/6
for path in sorted(paths selected by the family)
    append path and its Git record
append the resolved definition
append the execution harness records
append client context and workspace inventory
append pinned data identities
append tool versions supplied for this host
finish the digest and indicate missing evidence where necessary
```

The client retains the existing representation of 16 hexadecimal digits and marks an incomplete key with a question mark. The incident did not depend on two different digests happening to have the same short representation. The old client constructed the same input sequence for both edits because it had removed the distinguishing record.

A deletion explains the version change. Suppose the original program depended on a file that the old index omitted. The file is subsequently removed. A corrected index for the new tree also has no record of that file. If all other contributions were identical and both computations used the same version, the older result could still appear eligible. A new version distinguishes which dependency procedure produced the key. Existing cached jobs can remain in the database.

### Handle the reporting decision separately

`tools/gate/select.ts` now preserves an otherwise inert edit for explicit path matching and skips the ordinary expansion into broad workspace effects. The visible change is at `affected`, followed by the family test in `reachOf`. An ordinary note can appear in the list of changed paths even though none of the loaded readers selects it.

`tools/gate/src/cli.ts` makes an additional comparison for `status --head`. Two nearby trees can be treated alike for this display when all differences lie under inert prefixes and none is declared by the active catalogue. The second test uses the resolved family readers. A single declared driver is enough to decline the nearby attribution.

The catalogue-wide check can exclude a valid nearby observation whose own particular suite never read the changed driver. It is conservative and easy to inspect. A per-request version would require reconstructing the exact historical selection for each neighbouring tree. The current display can fall back to direct inspection by request identifier. That tradeoff keeps the reporting fix independent of a new historical configuration service.

## 5. Determine which previous compiler results were affected

A small repository demonstrates the mechanism. It gives no estimate of the consequences for earlier release work. For that the relevant objects are the actual request ledger and pairs of Git trees.

The investigation began with the old and revised SBCL diagnostic requests. The old tree used a script invocation for which the reference failed. The next request reported three shared items, covering the two compiler hosts and the x64 reference. The executable comparison had changed. All three items came from the previous executions.

The archived inventory also contains three requests from the work that qualified the Common Lisp system loader. One of the comparison programs had acquired support for an octet-vector result. Its callers include the virtual-machine reference study and a series of grouped language checks. Several of them share one script. Editing a single program can invalidate many separately named tests.

### Join from an item back to an execution

The reconstruction uses the existing Git repository while the temporary trees are still accessible. `scripts/01-project.py` reduces the raw ledgers to the identities needed for comparison. It saves the changes in ticket paths between the corresponding trees. That projection lets another reader repeat the subsequent classification without retaining the scheduler database.

`scripts/01-lineage.mjs` then loads the actual family declarations and resolves the path rules. The program does not infer ownership from a test's spelling. A file under another ticket can be a real input to the selected family.

```text
for each request in the study
    for each shared or cached item
        find its originating execution by family, architecture and job ID
        determine the ticket paths changed between those two trees
        resolve the receiving family's declared paths
        report each changed path selected by that family
```

When following a chain of reused results, the comparison must reach the executing job. Comparing only two adjacent requests can miss the edit that originally separated the current tree from the producer. The small historical projection includes the originating runs. The reconstruction checks that every reused job can be located.

| Request | Purpose | Items | Shared or cached | Items with differing declared ticket input |
| --- | --- | ---: | ---: | ---: |
| r8598 | Initial system comparison | 155 | 0 | 0 |
| r8755 | System comparison after driver edits | 155 | 152 | 23 |
| r8856 | Release candidate comparison | 155 | 20 | 0 |
| r9282 | First diagnostic probe | 3 | 0 | 0 |
| r9286 | Revised diagnostic probe | 3 | 3 | 3 |

The 23 mismatches in r8755 invalidate the attribution of those observations to the amended test. They do not establish 23 errors in the Common Lisp implementation. The revised driver may accept every observation produced by the compiler. A further run is the direct way to find out.

The system comparison was repeated under an independent configuration in r9302. It executed all 155 items with no sharing or previous results. All passed. The diagnostic comparison received its own replacement run, r9287. The later diagnostics checkpoint, r9476, passed 372 items. The observations used to evaluate the candidate in r8856 had no differing declared ticket path in this audit.

The scope of that last statement matters. The reconstruction compared the available Git trees, selected ticket paths and the family definitions used in these experiments. It cannot establish equivalence of arbitrary external data, changes to a library absent from the declaration or unrelated historical requests. The per-item observations are in `sources/03-lineage.txt`.

## 6. Observe the corrected client on two machines

The decisive operational experiment used the same running Gate service with an updated submitting client. An x86-64 worker on uu and an AArch64 worker on bling executed a small declared Node program. The initial program printed `OBSERVED first`. A second program printed `OBSERVED other`. The text replacement preserved file length. No configuration was changed between the requests.

The driver returned success in both cases. The distinction was carried in the output and in the identities of the workers' jobs. A final request included an unrelated note and the reports from the first two requests. The program itself remained unchanged.

| Request | Snapshot | x86-64 | AArch64 | Literal |
| --- | --- | --- | --- | --- |
| r9511 | `bdab3c811714929a` | ran j9512 | ran j9513 | first |
| r9519 | `1d00dbac4ac476b0` | ran j9520 | ran j9521 | other |
| r9522 | `90c9da91219c7826` | reused j9520 | reused j9521 | other |

The three trees were different. Both hosts observed the updated program. The final request reused exactly the two jobs that had printed the second value. In particular it did not go back to the original jobs or launch two more jobs in response to the note.

An implementation that simply included the whole repository in every key would have run the new driver correctly. It would also have invalidated the second result on the note-only edit. The third request tests this distinct property. Similarly, one might reject all sharing for ticket suites. That approach would discard the useful observation that two independently prepared snapshots can describe identical executable inputs.

The two-host test also delineates deployment. The client constructs the keys. An existing service can accept the corrected identities. Another checkout still running the previous client can continue to submit work using its older rules. The measurement does not imply that the service binary or those independent worktrees have been upgraded.

## 7. Apply the procedure during compiler work

A reviewer of compiler evidence can follow the path from the experimental claim to a precise artifact.

| Question | First place to inspect |
| --- | --- |
| Which application, comparison driver and fixtures were selected? | The suite declaration and `tools/gate/inputs.ts`, especially `resolve` |
| Which edit caused the family to be requested? | `tools/gate/select.ts`, `affected` and `reachOf` |
| Which records participated in the job key? | `tools/gate/cache.ts`, `treeIndex`, and `tools/gate/inputs.ts`, `fingerprint` |
| Which job actually produced the result? | The request's per-item ledger and the worker log |
| Why does the current checkout show a neighbouring result? | `tools/gate/src/cli.ts`, `inertOnly` and the code for `status --head` |
| Which specific regressions protect the correction? | `tools/gate/test/cache.test.ts` and `tools/gate/test/toy.test.ts` |

The Gate checkpoint r9514 executed all 30 scheduled items. The Node runner inside that plan reported 287 passing tests and five skips. Two tests require Git history absent from the enforced checkout. Three depend on tracing facilities unavailable inside another traced process. The separate two-host experiment exercised the configured input copy and the real relationship between the submitter, scheduler and executors.

For an offline review, enter the ticket directory and run the following commands on the preserved data.

```sh
python3 scripts/03-edits.py
grep '^TOTAL ' sources/03-lineage.txt
grep '^CHANGE ' sources/00-probe.txt sources/02-fixed.txt
```

The first command joins each architecture's recorded ledger with its log, checks its reported directory and literal, and verifies the two pairs of job identities. It checks a particular archived experiment. A new submission of the same programs can find valid evidence already available under their corrected identifiers. A future investigator should inspect the provenance and literal of a reused observation rather than demanding new job numbers on every repetition.

To repeat the controlled Git experiment, start in a worktree containing the fix and the ticket. Use Gate's local execution path.

```sh
t=ttmp/2026/12/16/CTK-CL-RET7--review-compiler-evidence-and-declared-gate-inputs
npm run -s gate -- link "$t/gate/50-proof.ts"
npm run -s gate -- test --here --base 8df03f6 \
  --also cl/proof-identity --suites cl/proof-identity
npm run -s gate -- unlink 50-proof.local.ts
```

The corresponding reconstruction is registered in `gate/51-lineage.ts`. The live experiment is `scripts/02-edit.sh`. It rewrites its own fixture and observations and belongs in an independent worktree. For the precise archived commands and outputs, use `log/01-implementation-diary.md` and the two commits `e9d46aa` and `ffd535f`.

The remaining engineering question is how to make declarations complete for new experiments. A script loaded indirectly by a configuration module still needs an accountable dependency. The change here uses the existing resolved inputs and does not derive a complete transitive import graph. In each new suite, declare the executable driver, its reference inputs and the data it consumes. Then change one such dependency in isolation and observe both the selected job and the result it produces.

The measured outcome of this review is a narrower and verifiable claim. Three controlled edits previously changed declared programs without changing the selected work or key. All six controlled cases now agree, the real driver edit reached both target machines, and an unrelated report preserved valid results. The corrected historical run also supplied fresh evidence for all 155 obligations used by the Common Lisp system work.
