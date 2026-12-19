---
title: "GLZ-STRING-ARRAY: comma-safe repeatable flags in glazed, a stringArray type and one-pair keyValue flags"
aliases:
  - "GLZ-STRING-ARRAY report"
  - "glazed stringArray"
  - "glazed keyValue commas"
type: project-report
created: 2026-12-18
date: 2026-12-18
project: glazed
repo: /home/manuel/code/wesen/go-go-golems/glazed
worktree: /home/manuel/workspaces/2026-12-18/glazed-string-array/glazed
branch: task/string-array-key-value
tickets: [GLZ-STRING-ARRAY, SLOP3-055]
pr: https://github.com/go-go-golems/glazed/pull/648
revisions:
  base: "1124d61"
  design: "5476c04"
  code: "ab6d67f"
  docs: "58645db"
tags: [project, glazed, cli, cobra, pflag, parsing, agents]
status: active
---

# GLZ-STRING-ARRAY: comma-safe repeatable flags in glazed

A glazed command declares its inputs as fields, and glazed turns each field into a cobra flag. A field of type `stringList` becomes a flag that can be given several times, and each value given to it may also carry several items separated by commas: `--tag web,api --tag prod` gives `[web api prod]`. That rule is convenient for names. It is wrong for text. A program that accepts `--set key=value` through a `stringList` cannot accept `--set note="switched to a join, faster"`, because the flag delivers two values, `note=switched to a join` and ` faster`, and the second one is not a pair. A value containing a double quote anywhere but at its start is rejected outright.

This report explains where that rule lives, why it is in pflag and not in glazed, every place in glazed that splits or re-joins list values, and the change that fixes it: a new field type, `stringArray`, whose flag takes exactly one item per occurrence, and a `keyValue` type whose flag takes exactly one pair per occurrence. The change is PR #648 on `go-go-golems/glazed`, three commits on top of `1124d61`, with ticket GLZ-STRING-ARRAY in the repository's `ttmp/`.

> [!summary]
> - **The split happens in pflag.** glazed registers list fields as pflag `StringSlice` flags, and a `StringSlice` reads every occurrence as one CSV record. Commas split; a double quote after the first character is a parse error.
> - **The fix is a second registration, not a new parser.** pflag's `StringArray` appends each occurrence unchanged. `stringArray` (new) and `keyValue` (changed) use it; `stringList` keeps `StringSlice`.
> - **The flag is only one of seven places.** Environment variables, `GatherFlagsFromStringList`, the logging section's own read of `--log-area`, alias creation and cliopatra's command-line rendering each split or join list values themselves; each needed a decision.
> - **One behaviour change.** `--labels a:1,b:2` in one occurrence of a `keyValue` flag is now one pair, `{a: "1,b:2"}`. `--log-area` follows the same rule: the first version kept its comma form, the review showed that version lost the order of overrides, and the comma form was removed (5.3).

## 1. Where the defect showed up

The defect was found by an agent, not by a person. SLOP3-055 measures how a coding agent (pi with deepseek, in a sandbox) uses the command line of Tap, a slop app that collects telemetry events, while it develops a small Node service. Tap's commands are JavaScript functions declared through go-go-goja's jsverbs, which builds a glazed command for each of them. Three of Tap's flags take `key=value` pairs, and all three are declared as `stringList`; Tap splits each value at `=` itself, because its keys may be dotted paths and its values may be JSON:

| verb | flag | declaration |
|---|---|---|
| `push <type>` | `--set key=value` | `apps/tap/verbs/index.js:49` |
| `describe <type>` | `--field name=note` | `apps/tap/verbs/index.js:146` |
| `board …` | `--param name=value` | `apps/tap/verbs/index.js:198` |

The agent used these flags the way a person would, with prose in the values, and was refused:

```
$ slop tap $S push og.note --set text="switched to a join, faster"
error: Error: --set takes key=value (dots make nested keys: mm.zone=Normal):  faster

$ slop tap $S describe pantry.request --field 'route=route pattern such as /items, /orders'
error: Error: --field takes name=note
```

Every pilot run hit the defect, and most of round 1's twelve runs did; one run had thirteen `--field` values refused, others four to seven. The error text quotes only the fragment after the comma, so the agent could not tell what was wrong. It recovered by deleting commas from its notes or by calling `describe` once per field, which is the kind of cost the persona runs exist to find. The fix belongs in glazed, because any glazed program that takes free text in a repeatable flag has the same problem.

## 2. How a field becomes a flag and comes back

A glazed field is a `fields.Definition`: a name, a `fields.Type`, a default, help text. A command's fields are grouped into sections, and when the command is built for cobra, each section adds its fields to the cobra command as flags. After cobra has parsed the command line, glazed reads the flags back, parses the raw strings according to each field's type, and stores the result with a record of where it came from. The previous article on this pipeline, [[ARTICLE - Glazed Chain - From Cobra Flags to Typed Values]], follows it through all sources; this report needs only the cobra leg.

```mermaid
flowchart TD
    A["fields.New(&quot;set&quot;, TypeKeyValue)"] --> B["Definitions.AddFieldsToCobraCommand<br/>pkg/cmds/fields/cobra.go"]
    B --> C["pflag flag &quot;set&quot;<br/>StringSlice (before) / StringArray (after)"]
    D["argv: --set 'note=a, b' --set n=1"] --> C
    C -->|"Set(v) once per occurrence"| E["[]string held by pflag"]
    E --> F["GatherFlagsFromCobraCommand<br/>GetStringSlice / GetStringArray"]
    F --> G["Definition.ParseField([]string)<br/>pkg/cmds/fields/parse.go"]
    G --> H["FieldValue: map{note: 'a, b', n: '1'}"]
    H --> I["DecodeSectionInto(&settings)"]
    style C fill:#fde68a
```

The highlighted box is where text becomes a list. pflag calls the flag value's `Set` method once per occurrence on the command line, and what `Set` does with its argument depends on the kind of flag. glazed's later steps (`GatherFlagsFromCobraCommand`, `ParseField`) receive whatever list pflag built; by then a comma inside a value has already become a boundary between two values.

## 3. pflag's two repeatable string flags

pflag has two flag kinds that hold a list of strings and accept repetition. They differ only in `Set`:

- `StringSlice.Set(v)` reads `v` with Go's `encoding/csv` as one record and appends every field of it.
- `StringArray.Set(v)` appends `v` unchanged.

A throwaway test against pflag, run before any design decision, shows what that means for the inputs that matter:

| one occurrence | `StringSlice` | `StringArray` |
|---|---|---|
| `text=a join, faster` | `["text=a join", " faster"]` | `["text=a join, faster"]` |
| `"text=a join, faster"` (whole value CSV-quoted) | `["text=a join, faster"]` | `["\"text=a join, faster\""]` |
| `text="a join, faster"` | error: `bare " in non-quoted-field` | `["text=\"a join, faster\""]` |
| `say "hi"` | error: `bare " in non-quoted-field` | `["say \"hi\""]` |
| `--set a=1 --set b=2` | `["a=1", "b=2"]` | `["a=1", "b=2"]` |
| `""` | `[]` | `[]` |

Two facts in this table were not known before the probe. First, the defect is wider than commas: CSV treats a double quote as the start of a quoted field only at the beginning of a field, so a value such as `say "hi"` fails to parse at all. Second, the only way to pass a comma through a `StringSlice` is to CSV-quote the whole value (`--set '"text=a, b"'`), which works but is not discoverable, and still cannot carry a value that contains a quote after its first character.

glazed registered `stringList`, `choiceList`, `keyValue` and the `…FromFiles` types as `StringSlice` (`AddFieldsToCobraCommand`), and nothing as a `StringArray`.

## 4. The decision

The change adds one type and changes one:

- **`fields.TypeStringArray` (`"stringArray"`)** is a list of strings registered as a pflag `StringArray`. Each occurrence of the flag is one item. Outside the command line it is the same as `stringList`: it parses to `[]string`, accepts `[]string` and `[]interface{}` defaults, decodes into `[]string` struct fields, maps to a JSON-schema array of strings, reads a Lua table, generates `[]string` in codegen, and can be the last, unbounded positional argument.
- **`fields.TypeKeyValue`** is registered as a pflag `StringArray`. Each occurrence is one pair, split as before at the first `=`, else at the first `:` (`splitKeyValueArgument` in `parse.go`).
- **`stringList` is unchanged.** It still splits at commas.

Three alternatives were considered and rejected:

- **A per-field option** such as `fields.WithSplitAtCommas(false)`. It solves the same problem without a new type name, but it is invisible in YAML command files, in JSON schema and in jsverbs, all of which choose parsing behaviour by type name, and every place that switches on `TypeStringList` would have to consult it.
- **Changing `stringList` to stop splitting.** It would fix free text at once and break every command that documents `--fields a,b,c` or `--type 'mm.*,irq'`, including glazed's own output flags.
- **Splitting `keyValue` only when every comma-separated piece is a pair.** `--set 'msg=a, b=c'` would become two pairs. A rule that guesses wrong on ordinary prose is worse than a rule that requires repetition.

Changing `keyValue` as well as adding `stringArray` is deliberate. `stringArray` serves programs that parse their own pair syntax, like Tap; the `keyValue` change serves programs that let glazed parse the pairs. A key-value type whose values cannot contain a comma has the same defect as the `stringList` Tap was using.

## 5. Every place a list is split or joined

Changing the flag registration fixes the command line, but a field can be filled from other sources, and a parsed value can be turned back into text. Reading the code for every use of `IsList()`, `TypeStringList`, `TypeKeyValue` and `GetStringSlice` found seven places that split text into a list or join a list into text:

| place | what it did | what it does now |
|---|---|---|
| cobra registration (`fields/cobra.go`) | `StringSlice` for `stringList` and `keyValue` | `StringArray` for `stringArray` and `keyValue`; `StringSlice` for `stringList` |
| cobra gathering (`fields/cobra.go`) | `GetStringSlice` | `GetStringArray` for `stringArray` and `keyValue` |
| `GatherFlagsFromStringList` (`fields/strings.go`) | split `--x a,b` and `--x=[a,b]` for every `IsList()` type | splits only when `Type.SplitsAtCommas()` |
| env source (`sources/update.go`) | split every `IsList()` value at commas | `stringArray`: a JSON array, or the whole value as one item; others unchanged |
| logging (`logging/init.go`) | `cmd.Flags().GetStringSlice("log-area")` | reads `GetStringArray`; both `--log-area` flags are `StringArray`s; one `area=level` per occurrence (after review) |
| create-alias (`cli/cobra.go`) | stored unknown kinds as `flag.Value.String()` | stores a `StringArray` flag's single value; refuses several |
| cliopatra (`cli/cliopatra/program.go`) | one `--flag a,b` per list | one `--flag v` per item (`fields.RenderValues`) |

The rest of this section explains the four that needed a judgement.

### 5.1 `SplitsAtCommas()`

`GatherFlagsFromStringList` is a small flag parser for argument lists that never pass through cobra, and the env source parses environment variables. Both used `Type.IsList()` to decide whether to split a value at commas. `IsList()` answers a different question (whether a type is parsed from a list of strings), and `stringArray` and `keyValue` are lists in that sense. The change adds a separate predicate:

```go
// SplitsAtCommas reports whether one textual value of this type may carry several
// items separated by commas (--names a,b). It is false for TypeStringArray and
// TypeKeyValue, whose every value is exactly one item and may contain commas and
// quotes, and for every type that is not a list.
func (p Type) SplitsAtCommas() bool {
	switch p {
	case TypeStringArray, TypeKeyValue:
		return false
	default:
		return p.IsList()
	}
}
```

### 5.2 Environment variables

An environment variable holds one string and cannot be repeated, so a list in a variable needs an encoding. For `stringArray`, splitting at commas would reintroduce the defect, so the env source reads a value that is a JSON array of strings as that array, and any other value as one item:

```go
func envStringArray(v string) []string {
	s := strings.TrimSpace(v)
	if s == "" {
		return []string{}
	}
	if strings.HasPrefix(s, "[") {
		var items []string
		if err := json.Unmarshal([]byte(s), &items); err == nil {
			return items
		}
	}
	return []string{v}
}
```

`APP_NOTE="a, b"` gives `["a, b"]`; `APP_NOTES='["a, b", "c"]'` gives two items. For `keyValue`, the env source keeps splitting pairs at commas (`APP_LABELS="a:1,b:2"`). The command line and the environment therefore differ for `keyValue`; changing the environment rule would break existing configurations without helping the command line, and the help page says so.

### 5.3 The logging section's two `--log-area` flags

glazed's logging section has a `log-area` field of type `keyValue` (`area=level` overrides). Its documentation advertised one occurrence with several overrides, `--log-area app.view=debug,app.db=warn`. Two findings made this the most delicate part of the change.

First, `InitLoggerFromCobra` bypasses glazed's gathering and reads the flag itself with `cmd.Flags().GetStringSlice("log-area")`. pflag refuses to read a flag as the wrong kind, so once the section's field is a `StringArray`, that call returns `trying to get stringSlice value of flag of type stringArray`. Second, there are two `--log-area` flags: the section's field, registered by glazed, and the root command's, registered by hand in `AddLoggingSectionToRootCommand` as `PersistentFlags().StringSlice`. The first version of the new test asserted the flag kind on a root command and failed with `expected: "stringArray" actual: "stringSlice"`, which is how the second flag was found.

The logging code now reads whichever kind it finds:

```go
func repeatedStringFlag(flags *pflag.FlagSet, name string) ([]string, error) {
	if f := flags.Lookup(name); f != nil && f.Value.Type() == "stringArray" {
		return flags.GetStringArray(name)
	}
	return flags.GetStringSlice(name)
}
```

and it already passed those strings through `ParseAreaOverrides`, which splits at commas on its own. On the other path, where the section's values are decoded into `LoggingSettings`, the comma form now arrives as `{app.view: "debug,app.db=warn"}`, and `splitAreaLevels` splits it before the levels reach logcopter. A log level never contains a comma, so for this flag the comma form looked unambiguous, and the first version kept it on both paths.

**What the review found.** The automated reviewer on PR #648 showed that the decoded path had lost information. By the time `splitAreaLevels` runs, the flag's occurrences have already been folded into a map, and a map has no order. With

```bash
myapp serve --log-area app.view=debug,app.db=warn --log-area app.db=error
```

the decoded map is `{app.view: "debug,app.db=warn", app.db: "error"}`, and expanding it assigns `app.db` either `warn` or `error` depending on Go's map iteration order, where the command line clearly means `error`. The direct path did not have the problem, because it parses the ordered list of occurrences. A test that runs the real decoded path (cobra flags, `sources.Execute` with `sources.FromCobra`, `GetLoggingSettings`) reproduced it, along with a second regression the review had not named: the section's `areas` field had lost its comma form entirely.

Two fixes are possible. One keeps the comma form by expanding each occurrence before the map is built, which needs a per-field option on `keyValue` (it was written as `fields.WithPairSeparator(",")`, and it worked). The other removes the comma form, so there is nothing to expand. The maintainer chose the second ("no need for backwards compatibility … simplicity and elegance, noone used those options anyway"), and the option was taken out again. `--log-area` now follows the `keyValue` rule on both flags, which are both `StringArray`s: one `area=level` per occurrence, the last occurrence for an area winning. `ParseAreaOverrides` no longer splits at commas, `splitAreaLevels` and `repeatedStringFlag` are gone, and `InitLoggerFromCobra` reads the flag with `GetStringArray`. Because a comma-joined value would otherwise reach logcopter as a level like `debug,app.db=warn`, `checkAreaLevels` rejects a level containing a comma, on both paths, with a message that says what to type instead:

```text
log area app.view: level "debug,app.db=warn" is not a level; --log-area takes one
area=level per occurrence, so repeat the flag (--log-area app.view=debug --log-area app.db=warn)
```

The same review found a smaller problem in the cobra leg: an empty `keyValue` occurrence next to others (`--set '' --set a=1`) reached the pair parser and failed with `Could not parse argument  as key=value pair`. A lone `--set ''` had worked only by accident: `GetStringArray` reads the flag back through its CSV string form, and one empty CSV field comes back as an empty list. Empty occurrences are now dropped before parsing; given alone, the flag still clears the default.

### 5.4 Turning values back into a command line

Two features turn parsed values back into flags. `create-alias` stores a command's flags as a `map[string]string`, one string per flag, and an alias applies them with `cmd.Flags().Set(name, value)`, which for a `StringArray` appends the whole string as one item. A `StringArray` flag given once is stored as its value; given several times, alias creation fails with a message naming the flag, because the alias format has no way to hold several values without a separator. Before the change a `keyValue` flag was stored as pflag's `String()` form, `[a:1,b:2]`, which did not round-trip either.

cliopatra rebuilds a program's command line from parsed values with `RenderValue`, which returns one string per field and joins lists with commas. The change adds `fields.RenderValues`, which returns one string per flag occurrence: one per item for `stringArray`, one `key=value` per pair for `keyValue`, sorted by key. It renders `key=value` rather than `key:value` because the parser splits at the first `=`: `a=x:y` parses back to `{a: "x:y"}`, while `a:x=y` would split at the `=`. cliopatra now emits `--flag v` once per string, and a `stringArray` positional argument as one argument per item.

## 6. What changes for users

- `stringList` flags behave as before.
- `stringArray` is new; nothing used it before.
- `keyValue` flags take one pair per occurrence. `--labels a:1,b:2` gave `{a: "1", b: "2"}` and now gives `{a: "1,b:2"}`; the fix is to repeat the flag. A `keyValue` value may now contain commas and quotes.
- Code that reads a `keyValue` flag straight from cobra must use `GetStringArray`; `GetStringSlice` returns an error. In glazed only the logging section did this.
- `keyValue` environment variables are unchanged.
- `--log-area a=debug,b=warn` is an error that says to repeat the flag: `--log-area a=debug --log-area b=warn`.
- An empty `keyValue` occurrence adds no pair; given alone, it clears the default.

## 7. Verification

| check | result |
|---|---|
| `go test ./...` | 48 packages `ok` |
| new tests | 18, across `fields` (cobra path, defaults, positional arguments, Use string, `SplitsAtCommas`, `RenderValues` round trip, value validity), `GatherFlagsFromStringList`, env, logging (both `--log-area` registrations and the decoded path), JSON schema, cliopatra |
| changed test | the `key-value` case of `strings_test.go`, which asserted one occurrence giving two pairs |
| `golangci-lint run --max-same-issues=100` (v2.11.2) | `0 issues.` |
| `go vet -vettool=glazed-lint ./cmd/... ./pkg/...` | clean |
| gosec (pre-commit hook) | passed |
| govulncheck (pre-commit hook) | 23 vulnerabilities in dependencies and the standard library; the same 23 on origin/main `1124d61` |

The repository's pre-commit and pre-push hooks run `make lintmax gosec govulncheck` as one command. govulncheck fails on main for reasons unrelated to this change (for example `pkg/help/publish/jwt_auth.go` → `oidc.NewProvider` → `idna.ToASCII`), so the commits and the push excluded that command (`LEFTHOOK_EXCLUDE=lint`) after golangci-lint and gosec had passed; the test hook and the goreleaser snapshot build ran and passed.

The field-types example shows the new behaviour end to end:

```
$ field-types field-types \
    --string-array-field 'switched to a join, faster' --string-array-field 'say "hi"' \
    --key-value-field key1:value1 --key-value-field 'note=a join, faster'
| string-array-field | stringArray | [switched to a join, faster say "hi"] | …
| key-value-field    | keyValue    | map[key1:value1 note:a join, faster]  | …
```

## 8. Documentation

The help pages are what `glaze help` shows, and the prompto template and the command-authoring skill are what agents read when they write glazed commands, so all of them changed in the same PR: `writing-yaml-commands` (the type list, `keyValue`, and a section on lists in environment variables), `commands-reference`, `adding-field-types` (how to choose `StringSlice` or `StringArray` for a new type; its credentials example now registers a `StringArray`, since a secret may contain a comma), `using-gatherflagsfromstringlist`, `template-command`, `logging-section-reference`, the field-types example and its README, `changelog.md`, `prompto/glazed/create-yaml-command.md` and `skills/glazed-command-authoring/SKILL.md`. Two older errors were fixed on the way: `template-command` pointed to a help page, `field-types`, that does not exist, and the example's README invoked the binary without its subcommand, which fails with `unknown flag`.

## 9. What remains

- **go-go-goja:** `glazedFieldType` in `pkg/jsverbs/command.go` maps a verb field's `type` string to a glazed type. `"keyvalue"` is already mapped; `"stringarray"` needs one line, after a glazed release.
- **slop:** bump glazed and go-go-goja.
- **Tap:** declare `--set`, `--field` and `--param` as `stringArray`, and quote the whole argument in its errors. The next persona round measures whether the refusals disappear.
- **Open question:** `RenderValue` still joins `stringArray` and `keyValue` values with commas for display (help defaults, the example's `rendered_value` column). It is accurate as display and lossy as input; `RenderValues` is the round-trip form.

## Source revisions and further reading

- PR: https://github.com/go-go-golems/glazed/pull/648 (branch `task/string-array-key-value`; `5476c04` ticket and design, `ab6d67f` code and tests, `58645db` docs, `0df76f4` diary; after review: `9617872` the review fixes, `e9a8283` CI lint with the module's Go, `62bfe73` diary step 6).
- Ticket: `ttmp/2026/12/18/GLZ-STRING-ARRAY--comma-safe-repeatable-flags-a-stringarray-field-type-and-keyvalue-flags-that-never-split-at-commas/` (design doc and diary).
- Code: `pkg/cmds/fields/field-type.go`, `pkg/cmds/fields/cobra.go`, `pkg/cmds/fields/strings.go`, `pkg/cmds/fields/render.go`, `pkg/cmds/sources/update.go`, `pkg/cmds/logging/init.go`, `pkg/cli/cobra.go`, `pkg/cli/cliopatra/program.go`.

## Related notes

- [[ARTICLE - Glazed Chain - From Cobra Flags to Typed Values]]: the whole parsing chain, of which this change touches the cobra leg and the env source.
- [[glazed]]: the glazed project map.
- [[PROJECT REPORT - SLOP3-052 - Tap - Live boards over a kernel event log, an agent that builds them, and persona runs that tuned it]]: Tap, whose `--set`, `--field` and `--param` flags exposed the defect.
- [[ARTICLE - Agent Persona Testing - Measuring an in-page agent with a simulated person, checkers and a judge]]: the persona method behind SLOP3-055.
- [[PLAYBOOK - Measuring an In-Page Agent with Persona Runs]]: the maintained playbook.
- [[PROJ - go-go-goja jsverbs - JavaScript to Glazed Commands]]: jsverbs, which maps a verb's field types to glazed types.
