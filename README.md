# holo

**Make for LLM inference.** A dependency graph over documents where prompts are
build rules, model calls are the compiler, and outputs are cached artifacts that
only rebuild when their inputs change.

See [docs/brainstorm.md](docs/brainstorm.md) for the full design.

## Layout

- `packages/engine` — config schema, DAG resolution, content-addressed artifact
  store, libSQL run log (Drizzle ORM), build executor with candidate/accept review flow
- `packages/cli` — the `holo` command
- `examples/demo` — a working workspace (defaults to local `ollama/gemma4`)

## Try it

```bash
bun install
cd examples/demo
bun ../../packages/cli/src/index.ts build -n   # dry run: what would build, est. cost
bun ../../packages/cli/src/index.ts build      # build everything
echo "new detail" >> transcripts/t01.md
bun ../../packages/cli/src/index.ts build      # only the affected node rebuilds, as a candidate
bun ../../packages/cli/src/index.ts diff summarize:t01
bun ../../packages/cli/src/index.ts accept summarize:t01
bun ../../packages/cli/src/index.ts build      # downstream nodes rebuild
```

Models are addressed as `provider/model-id`: `ollama/gemma4` (local, free, the
demo default), `anthropic/claude-fable-5` (needs `ANTHROPIC_API_KEY`),
`openai/gpt-4o` (needs `OPENAI_API_KEY`), or `mock` (offline, deterministic —
used by the test suite). Local ollama models are priced at $0 in build estimates.

Link the CLI globally with `cd packages/cli && bun link`, then use `holo` anywhere.

## Commands

| Command | Does |
|---|---|
| `holo init` | scaffold a `holo.yaml` |
| `holo build [target] [-n] [-y]` | build stale nodes; `-n` dry-run with cost estimate, `-y` skip review |
| `holo status` | every node and its state |
| `holo diff <node>` | pending candidate vs. accepted artifact |
| `holo accept <node> \| --all` | promote candidate(s) |
| `holo reject <node>` | discard a candidate |
| `holo runs [node]` | run log with tokens and cost |

## Semantics (v0)

- **Cache key** = hash(prompt text, model, params, input content hashes, out path).
  Unchanged key + materialized artifact = fresh, skipped.
- **First build auto-accepts** (nothing to compare). Rebuilds of an existing
  artifact become **candidates**: the accepted file stays in place until you
  `holo accept`, so downstream nodes never silently consume unreviewed output.
- **`map`** fans a rule out per matched file; editing one input rebuilds one node.
- **Budgets**: `defaults.budget_per_build` and per-rule `max_cost` stop the build
  before overspending, using pre-run estimates.
- Runs are append-only in `.holo/holo.db` (libSQL); artifacts are content-addressed
  in `.holo/cas/`; traces in `.holo/traces/`.

## Test

```bash
bun test
```
