# Installable design policy and original experimental prompts

Published 2026-12-07 alongside the IRWB-018 report. The recommended policy is a **general-purpose adaptation of v4**, not the exact prompt tested in the historical experiment. It has not been benchmarked against the report's six tasks. Historical prompts below are byte-for-byte copies, including their experiment-specific instructions.

## Recommended files

- [codex-v4-general.toml](codex-v4-general.toml): exact `developer_instructions` assignment installed in the author's `~/.codex/config.toml`. This is a **single-setting snippet**, not a complete machine config.
- [developer-instructions-v4-general.md](developer-instructions-v4-general.md): exactly the parsed string value of that setting, for reading or a harness that supports developer instructions.
- [SHA256SUMS](SHA256SUMS): hashes of those two files and the five original prompt assets below.

Do not replace your entire config with the snippet. Back up your config, then replace its existing root-level `developer_instructions` assignment with the snippet; if absent, insert it before the first `[table]`. TOML assignments after a table header belong to that table. Do not append a duplicate key. Preserve any additional policy you need; merging it intentionally means your result will no longer be byte-identical to this snapshot.

For a one-run override from a local vault checkout:

```sh
policy="$HOME/code/wesen/go-go-golems/go-go-parc/Projects/2026/11/26/_assets/irwb018-design-policy/codex-v4-general.toml"
codex -c "$(cat "$policy")" exec 'Your actual task brief here'
```

This launches a real agent task; review the policy and replace the brief first. It overrides only this setting for that invocation. For permanent installation, edit `~/.codex/config.toml` as above and start a new Codex session. Editing Codex config does not configure Pi or retroactively alter the instructions of an already running session.

With Python 3.11+, validate a permanent installation without printing other config values:

```sh
python3 - "$HOME/.codex/config.toml" "$policy" <<'PY'
import pathlib, sys, tomllib
installed = tomllib.loads(pathlib.Path(sys.argv[1]).read_text())
expected = tomllib.loads(pathlib.Path(sys.argv[2]).read_text())
assert installed['developer_instructions'] == expected['developer_instructions']
print('Valid TOML; installed developer instructions match the asset.')
PY
```

The equality check intentionally fails if you merged additional instructions. Syntax validation and equality establish installation, not a measured improvement in agent behavior.

## What changed from original v4

- Generalized compiler/IR-specific framework rules to existing libraries and shared infrastructure.
- Required a concrete second use before generalizing; otherwise prefer a direct implementation.
- Made room for necessary new infrastructure in design-only tasks without requiring it to be implemented in the same session.
- Kept the invitation to try and measure new approaches when the task requests exploration.
- Clarified that the required API cannot be narrowed and existing caller contracts remain relevant.
- Preserved validation and resource/permission boundaries for untrusted inputs.
- Removed the worktree-isolation rule used to control the experiment.

## Verbatim historical assets

Source repository: `2026-11-24--compiler-workbench`, inspected at `1a404177f80444c27a060e3f16646c0d562c04b1`. Paths are relative to its `ttmp/2026/11/26/` directory; the ticket IDs identify the unique ticket directories.

| Asset | Source within ticket | Intended use |
| --- | --- | --- |
| [original-general-policy.md](original-general-policy.md) | IRWB-018 / `various/prompts/developer-instructions.md` | General policy from the original study |
| [original-round2-design-brief.md](original-round2-design-brief.md) | IRWB-018 / `various/prompts/00-common-round2.md` | Full common task brief; supply the separate program specification to reproduce a task |
| [original-round3-self-review.md](original-round3-self-review.md) | IRWB-018 / `various/prompts/round3-self-review.md` | Exact self-review prompt, including commit and isolation instructions |
| [original-developer-instructions-v3r.md](original-developer-instructions-v3r.md) | IRWB-019 / `various/prompts/developer-instructions-v3r.md` | Later exploration-friendly policy |
| [original-developer-instructions-v4.md](original-developer-instructions-v4.md) | IRWB-019 / `various/prompts/developer-instructions-v4.md` | Later compiler/framework-aware policy |

Do not install all historical versions together. Their task-specific restrictions, ticket placeholders and compiler assumptions are preserved for provenance, not recommended as global defaults. The v3r/v4 files come from the later IRWB-019 work, not the conditions scored in IRWB-018.

To verify downloaded files, run `sha256sum -c SHA256SUMS` in this directory. No firmware, private config, project trust settings or credentials are included.
