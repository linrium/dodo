# Brainstorm: "Make for LLM Inference" (Patrick Collison's LLM Workflow Tool)

> Source: [@patrickc tweet, Jun 7 2026](https://x.com/patrickc) — "I want some kind of LLM workflow tool… GNU Autotools x Notion or something. Is anyone building this?"

## The idea in one line

A dependency graph over documents where prompts are build rules, model calls are the compiler, and outputs are cached artifacts that only rebuild when their inputs change — wrapped in a collaborative, Notion-like editing surface.

## What Patrick asked for

- Manage a set of input files (Markdown or similar) plus general-purpose context
- Real-time collaboration, with snapshots / VCS integration
- Create/manage inference workflows and a stored set of prompts
- Access to general-purpose **coding agents** (not just chat models)
- Compiled outputs / inference results, shareable externally

## Why the idea is good

The "GNU Autotools x Notion" framing captures a real gap between two worlds that don't talk:

- **Build-system world** (Make, Bazel, CI): incremental recomputation, caching, reproducibility, DAGs — but file-based, single-player, hostile to non-engineers.
- **Doc-collab world** (Notion, Google Docs): real-time multiplayer, comments, nice editing — but no concept of derivation, "this section was computed from those five docs," or rebuilding when a source changes.

Lots of knowledge work is secretly a build graph: *summarize 40 interview transcripts → cluster themes → draft report → critic agent reviews → compile exec summary*. People do this today by hand-shuttling text between chat tabs, or engineers approximate it with a folder of Markdown + Claude Code + a Makefile. That hack working as well as it does is evidence the **primitive is right** — what's missing is the product layer (collaboration, UI, sharing).

## The genuinely hard problems

### 1. Cache invalidation with non-deterministic compilers

Make works because `gcc` is deterministic. LLMs give different outputs for identical inputs, so "is this artifact stale?" gets fuzzy. Likely needed:

- Content-hash caching on `(inputs + prompt + model + params)`
- Pinned artifacts ("I like this output, freeze it")
- **Semantic invalidation** — a typo fix in a source doc shouldn't trigger a $40 rebuild of the whole graph. Nobody has solved this well.

### 2. Diffing outputs

In a build system you rarely read the `.o` files. Here the artifacts are the point. Re-running a node forces the question "is the new version better?" — which drags you into evals/review UX, where most workflow tools quietly die. A *diff two inference runs side by side, with an LLM judge annotating changes* view might be the killer feature.

### 3. Coding agents change the architecture

Patrick explicitly says *agents, not chat models*. A chat-model node is a pure function (text → text), easy to cache. An agent node has tools, side effects, and variable cost. The clean resolution: agents run in sandboxes against the workspace's file tree, and their **file writes are the artifacts**. Which implies the substrate really is files + VCS underneath, with the Notion-ish layer projected on top — not the other way around.

### 4. Real-time collab vs. snapshots is a genuine tension

CRDTs give you Google-Docs editing; builds need immutable snapshots for reproducibility. Resolution: live editing, but **every build pins a commit** — git semantics under a multiplayer skin. Doable, but it's the part Notion-like products consistently get wrong.

## Competitive landscape

- **Dust.tt** — probably closest in spirit (founded by an ex-Stripe person, fittingly)
- **Wordware, Respell, n8n AI nodes** — no-code automation end; no build semantics, no VCS
- **DSPy, BAML, LangChain** — dev-framework end; no collab, no doc UX
- **Claude Code + git repo of Markdown + CI** — already covers ~70% of the spec *for engineers*, which both validates the idea and compresses the engineer market

Everyone clusters at the two ends. The defensible product is for **mixed teams** — researchers, writers, analysts working alongside engineers — where git is a non-starter but the build-graph mental model still applies.

## Overall read

Strong idea, correctly shaped (files + DAG + cache, not chat + automation). Timing is right because agents finally make the nodes powerful enough to be worth orchestrating.

**Existential risks:**

1. It's a thin layer that Notion, GitHub, or the model labs absorb as a feature.
2. The cache/eval problem makes "incremental rebuild" feel unreliable, degrading it into yet another run-button workflow tool.

**Wedge:** nail one painful, repeated pipeline (research synthesis, doc-heavy due diligence) with great rebuild-diff UX, rather than launching as a general platform.

---

# Deep dive

Working name: **holo** (matches this repo). Substrate-first design: a git-backed file tree is the source of truth; the collaborative UI and the build engine are both projections over it.

## 1. Data model

### Core objects

```
Workspace   = git repo + CRDT session layer + artifact store + run log
Node        = addressable unit in the build graph
Rule        = how a derived node is produced (prompt or agent + inputs)
Run         = one execution of a rule (immutable record)
Artifact    = content-addressed output blob, produced by a run
Build       = a set of runs pinned to one workspace commit
```

### Node types

| Type | Produced by | Cacheable | Example |
|---|---|---|---|
| `source` | humans (CRDT editor) | n/a — it's an input | interview transcript |
| `fetch` | connector/URL pull | by content hash + TTL | competitor pricing page |
| `derived` | prompt rule (pure: context → text) | strongly | per-transcript summary |
| `agent` | sandboxed agent run | weakly (see §4) | "restructure the report dir" |
| `reduce` | prompt rule over a collection | strongly | themes across all summaries |

### What gets hashed

A derived node's **cache key**:

```
key = H(rule_text, model_id, params, sorted([H(input_1), …, H(input_n)]), tool_defs?)
```

Two distinct hashes per text input:

- `content_hash` — exact bytes. Any change → node is **stale**.
- `semantic_hash` — embedding (or cheap-model summary fingerprint). If content changed but semantic distance < threshold → node is **soft-stale**: marked, not rebuilt, surfaced in UI as "input changed trivially, skipped ($est. saved)".

Staleness states: `fresh → soft-stale → stale → building → fresh`, plus `pinned` (human froze this artifact; rebuilds are suggested, never automatic).

### Run records

Runs are append-only, stored as JSONL/sqlite next to the artifact CAS:

```json
{
  "run_id": "r_8f3a",
  "rule": "summarize-transcript",
  "cache_key": "k_77c1",
  "inputs": ["b_t01.md@a3f9"],
  "model": "claude-fable-5", 
  "params": {"temp": 0.3},
  "artifact": "cas/sha256/1be2…",
  "tokens": {"in": 18200, "out": 1450}, 
  "cost_usd": 0.41,
  "trace": "traces/r_8f3a.json",
  "status": "accepted",      // candidate | accepted | rejected
  "parent_build": "bld_12", 
  "commit": "9d41c2e"
}
```

Key move: **a run produces a *candidate*; the artifact is the *accepted* run.** Re-running a node doesn't clobber the current artifact — it creates a sibling candidate you diff against (§3). This is how you reconcile non-determinism with build semantics: each run is a sample; "the build output" is a human- or judge-promoted sample.

## 2. The workflow file

A Makefile-equivalent, but data-shaped and editable from the UI. One per workspace (or per directory, composable):

```yaml
# holo.yaml
defaults:
  model: claude-fable-5
  budget_per_build: $15

rules:
  summarize:
    map: transcripts/*.md          # fan-out: one node per file
    prompt: prompts/summarize.md   # prompts are themselves source nodes
    out: build/summaries/{name}.md
    checks:
      - max_words: 400
      - must_cite_source: true

  themes:
    in: [build/summaries/*.md]     # reduce: all summaries → one node
    prompt: prompts/cluster-themes.md
    out: build/themes.md

  report:
    agent: claude-code              # agent node, sandboxed
    in: [build/themes.md, style-guide.md]
    writes: [build/report/]        # declared output dir (Bazel-style)
    task: prompts/draft-report.md
    max_cost: $5

  review:
    in: [build/report/report.md]
    prompt: prompts/critic.md
    out: build/review.md
    gate: true                      # failing review blocks `publish`

  publish:
    in: [build/report/report.md, build/review.md]
    out: dist/exec-summary.md
    share: external                 # gets a stable public URL on accept
```

Build semantics borrowed straight from Make/Bazel:

- `holo build publish` walks the DAG, rebuilds only stale nodes.
- `holo build -n` = dry run with **estimated cost per node** ("this rebuild will run 12 nodes, ~$8.20") — the LLM equivalent of `make -n` and arguably the most trust-building single feature.
- `map` gives per-item incrementality: edit transcript 7, only summary 7 + downstream rebuilds.
- `checks` are cheap deterministic/judge assertions that run post-inference; failures mark the run `rejected` and keep the prior artifact. Golden artifacts double as regression tests for prompt changes.

## 3. The diff/eval layer (the actual product)

When a node rebuilds, the unit of review is **run-vs-run**, not file-vs-file:

1. **Semantic diff** — align paragraphs/claims, not lines; show added/dropped/changed claims.
2. **Judge annotation** — a cheap model labels each diff hunk: improvement / regression / neutral / hallucination-risk, with one-line rationale.
3. **Provenance pane** — for any paragraph in any artifact: which inputs, which prompt version, which run, what cost. ("Why does the report say this?" → click → the transcript line.)
4. **Accept / reject / pin** — accepting promotes the candidate, commits, and propagates staleness downstream.

This is where the moat is. The DAG engine is a weekend of work; *making humans confident about rebuilding* is the product. If accept/reject feels like reviewing a good PR, the tool wins; if it feels like rolling dice, it degrades into a run-button toy.

## 4. Agent nodes, precisely

Agent runs break purity, so constrain them like Bazel constrains actions:

- **Sandbox**: agent gets a worktree snapshot at the build's pinned commit; network/tool access per-rule allowlist.
- **Declared writes**: only paths under `writes:` are captured as artifacts. Undeclared writes → build warning (strict mode: error). This keeps the graph honest.
- **Cache policy**: cache key includes the task + inputs as usual, but agent nodes default to `soft` caching — a hit offers "reuse last result?" rather than silently reusing, because the agent's value is often in re-exploring.
- **Cost ceiling**: `max_cost` hard-stops the run; partial work is kept as a rejected candidate with its trace, never silently discarded.
- **Trace as first-class artifact**: the full tool-call trace is stored and diffable, so "why did the agent restructure it this way" is answerable.

## 5. Collaboration ↔ reproducibility

The CRDT/git tension, resolved by layering:

- **Live layer**: source docs and prompts are CRDT documents (Yjs-style), multiplayer, comment threads anchored to ranges.
- **Snapshot layer**: every build does an auto-commit of the CRDT state (`build: bld_12` commits). Builds are therefore always reproducible against a commit; the live layer can drift ahead freely.
- **Branches = drafts**: "try a different prompt strategy" forks the workspace; merging brings prompt + accepted artifacts back. Non-engineers see "Drafts", engineers see git branches — same object.
- **Publishing**: `share: external` artifacts get immutable versioned URLs (`/p/exec-summary/v3`) with provenance optionally redacted. This is the output the rest of the org consumes without ever entering the tool.

Comments deserve a special mention: a comment on a *derived* node is ambiguous (the text will be regenerated). Resolve it by letting comments attach to either the **artifact** ("fix this sentence" → becomes a patch/pin) or the **rule** ("summaries are too long" → becomes a prompt edit). The UI asking "is this feedback about this output, or about how it's produced?" is a genuinely novel interaction that nothing on the market has.

## 6. Cost model & analytics

- Per-node and per-build cost attribution (the run log makes this free).
- Budget gates at build level and rule level; exceeding → pause + notify, never silent overrun.
- Cache analytics: "$ saved by cache hits this month", "top 5 most expensive rules" — directly monetizable framing for the buyer (head of research/ops), and rhetorically the same pitch as RTK's token-savings counter: make the savings visible.

## 7. Build order (MVP path)

1. **v0 — CLI on a git repo** (`holo build`, `holo diff`, `holo accept`). Single-player, file-based, no UI. Validates: cache keys, map/reduce incrementality, dry-run cost estimates, candidate/accept flow. ~Make-for-LLMs; engineers adopt it bare.
2. **v1 — Web viewer**: read-only DAG view, run diffs with judge annotations, provenance pane, shareable published artifacts. Still git-native; the reviewer persona (non-engineer) enters here.
3. **v2 — Multiplayer editing**: CRDT layer over sources/prompts, comments, drafts-as-branches. Now it's the Notion half.
4. **v3 — Connectors & scheduling**: fetch nodes (Drive, web, email), cron rebuilds with "inputs changed → here's the diff awaiting your accept" notifications. This turns documents into living artifacts and is the retention hook.

Sequencing rationale: every stage is independently useful, and the risky bets (semantic invalidation thresholds, judge-annotated diffs) are validated in v0/v1 before the expensive collab build in v2.

## 8. Sharpest open questions

- **Semantic invalidation thresholds**: embedding distance is a blunt instrument; a typo and a negation can be equidistant. Likely needs a cheap-model "did the meaning change in a way that affects *this rule's* task?" check — which is itself an inference cost to manage.
- **Prompt edits invalidate everything**: changing `summarize.md` makes all 40 summaries stale. Mitigations: sampled rebuild ("rebuild 3, show me diffs, then decide"), which has no Make equivalent and needs inventing.
- **Mixed determinism**: structured-output nodes (JSON, schema-validated) can be near-deterministic and silently cacheable; prose nodes can't. The rule schema should let authors declare which regime a node lives in.
- **Where does eval ground truth live?** Golden artifacts work for regressions but not for "is the new prompt better in general". Maybe out of scope — be a build system, not an eval platform — but the boundary needs drawing.

## 9. Tech stack

**Recommendation: TypeScript end-to-end.** The engine is I/O-bound (waiting on model APIs and git), not compute-bound, so a systems language buys nothing in v0–v2 — while one language across CLI, server, and UI buys a lot. And the two hardest ecosystem dependencies, CRDTs (Yjs) and rich-text editing (ProseMirror/Tiptap), are JS-native.

### v0 — CLI engine

| Concern | Choice | Why |
|---|---|---|
| Runtime | **Bun** | Fast startup, `bun build --compile` → single distributable binary |
| CLI framework | commander or clipanion | Boring, fine |
| Git | **Shell out to `git`** | isomorphic-git lags on edge cases; the system git is always right |
| Run log | **libSQL** (`@libsql/client`, local file) | SQLite fork: same file format and SQL, plus native vector type; embedded replicas/Turso sync as a free cloud path later |
| Artifact CAS | Flat `cas/sha256/…` files on disk | Content-addressed blobs need nothing fancier; maps 1:1 to S3 later |
| LLM calls | **Vercel AI SDK** | Multi-provider from day one; rule schema's `model:` field maps to any provider id |
| Agent nodes | **Claude Agent SDK** | "Access to general-purpose coding agents" is literally the product spec; sandboxing, tool traces, and cost tracking come built in |
| Semantic hash | Embeddings via AI SDK `embed()`, cached in libSQL | Provider-agnostic like inference; local fastembed as offline fallback |
| Workflow file | YAML via zod-validated schema | Schema doubles as the docs and the UI form model |

### Search (FTS + vector, both in libSQL)

- **Full-text**: **FTS5**, inherited from SQLite — BM25 ranking over sources, prompts, and artifacts. External-content tables keep the index in sync with the CAS without duplicating blobs.
- **Vector**: **native** in libSQL — `F32_BLOB(dims)` column type, `vector_distance_cos()` in plain SQL, plus a DiskANN-based index (`libsql_vector_idx`) when brute-force stops being enough. No extension to load, no macOS wrinkle; the semantic-hash embeddings double as the search index, same file and same transaction as the run log.
- Cloud path: libSQL's embedded replicas sync a local file to Turso, so v3 can defer (or skip) the Postgres migration for the run log; upgrade path at serious scale remains Postgres FTS + pgvector.

### v1 — Web app

- **Next.js (App Router)** — server components and route handlers import the engine package directly and read the same SQLite/CAS the CLI writes; no separate API server. Public sharing pages (§5 published artifacts) get SSR/OG cards for free.
- DAG view: **reactflow**; diffs: render semantic-diff JSON (computed engine-side) rather than client-side text diffing.
- Monorepo (`packages/engine`, `packages/cli`, `apps/web`) via Bun workspaces; the engine package is the single owner of SQLite/CAS access.
- Note: self-host or run `next start` on a box where the workspace files live — the SQLite/CAS-on-disk model means serverless deployment waits until the v3 Postgres/S3 migration.

### v2 — Multiplayer

- **Yjs** + **Hocuspocus** (or PartyKit/y-sweet if going edge) for the live layer.
- **Tiptap** (ProseMirror) with the Yjs binding for the Notion-like editor — the standard, battle-tested stack for exactly this.
- Auto-commit bridge: a small service that serializes Yjs state → Markdown → git commit on every build (the §5 snapshot layer).

### v3 / cloud — keep it boring

- Run log: start with **Turso sync** of the existing libSQL file (zero migration); graduate to **Postgres** only if multi-writer concurrency demands it. **S3** for the CAS, **pg-boss** (or Turso-backed queue table) for builds — no Redis/Kafka until proven necessary.
- Agent sandboxes: Docker locally; **E2B or Fly Machines** per-run in the cloud.

### The alternative considered and rejected (for now)

Rust core (with automerge instead of Yjs) + TS frontend: better CLI distribution story and raw performance, but slower iteration on exactly the parts that need the most experimentation (cache semantics, diff UX), and it splits the team across an FFI boundary. Revisit only if the engine itself becomes a bottleneck — unlikely, since the expensive operations are network calls to model APIs.

## 10. Monetization & OSS strategy

**Thesis: local-first + OSS is the go-to-market, not a concession.** Documents, prompts, and API keys never leave the user's disk — exactly the property that gets tools into companies that ban cloud uploads. So don't fight "we can't upload our data"; sell the things that are *genuinely collaborative or genuinely compute*, which can't be local by definition. Closest analogies: **Obsidian** (free local app; paid Sync + Publish — people pay for the network, not the editor) and **Turborepo/Bazel remote caching**.

### Paid seams, ranked by architectural fit

1. **Sync server** (v2) — the Yjs relay + CRDT→git bridge. Real-time collab requires a server; that's physics, not artificial gating. Per-seat, and it lands exactly when non-engineers (budget owners) join the workspace.
2. **Publish** — hosted immutable URLs for `share: external` artifacts (§5). Tiny infra cost, high perceived value, Obsidian-Publish-shaped.
3. **Shared build cache** — when one teammate rebuilds a $40 graph, nobody else pays again. Sells *measurable inference savings*: "cache saved your team $1,240 this month" is the dashboard headline. Easy to meter, easy to justify, no data-residency objection (it's their own artifacts, optionally self-hosted).
4. **Cloud agent sandboxes** — metered compute for agent nodes (E2B/Fly), usage-priced with margin.
5. **Enterprise self-hosted** — SSO, audit, RBAC; sync server + cache as a licensed binary in their VPC. The "cannot use cloud at all" companies are the enterprise tier, not lost revenue.

### Licensing

- **Engine + CLI: Apache-2.0.** Permissive is what passes corporate tooling review; this layer is distribution, not product.
- **Sync/publish/cache server: proprietary or PostHog-style `ee/`** in the same monorepo.
- Avoid AGPL on the core (scares the exact corporate users being courted) and avoid the HashiCorp relicense-later path (burns the community). Strip-mining risk is low: the value is the collab network and shared cache, not the runnable binary.

### Pricing sketch

| Tier | Gets | Price shape |
|---|---|---|
| OSS | CLI + engine + local web viewer, BYO API keys | Free forever |
| Team | Sync, Publish, shared cache, dashboards | Per-seat + metered sandbox compute |
| Enterprise | Self-hosted everything, SSO/audit/RBAC | Annual license |

### The free-rider period is the plan (indie context)

OSS + local-first means a long period (v0–v1) where engineers use the CLI and pay nothing. For an indie dev with no marketing team, that's not a risk to tolerate — **it's the only zero-spend distribution channel that works.** Stars, HN posts, and word of mouth do the marketing hire's job; free riders carry the tool into companies where the team tier later lands. The conversion moment stays structural: the first time a non-engineer needs to review a diff or edit a prompt, the workspace needs sync, and sync is the product.

Indie-specific adjustments:

- **Optimize early features for shareability.** Community forms around things people can show off: `holo build -n` printing a cost-estimated DAG and the judge-annotated run diff are screenshot-able — front-load those.
- **Keep the paid surface one-person-operable.** Publish (static hosting, near-zero ops) and the shared cache (KV store + auth) first; the multiplayer sync server has SLA expectations, so defer it longest and build on managed infra (PartyKit/Cloudflare/managed Hocuspocus) when it comes.
- **Blueprint: Obsidian** — two people, no marketing, community-first for years, then Sync/Publish monetized the already-converted. Plausible and tldraw are the same shape.

## 11. Multi-format inputs (docx, pdf, xlsx, image, video)

**Principle: the engine stays text-native; formats are handled by `convert` nodes in the graph, not by teaching the core about every file type.** A binary source's first build step normalizes it into canonical Markdown (+ extracted assets), and everything downstream — semantic hashing, caching, FTS, diffing — keeps working on text unchanged.

### Two consumption modes per file

1. **Normalize** (default): a `convert` rule produces `build/normalized/<file>.md` + assets. This is what gets hashed, indexed, and diffed.
2. **Native** (`input_mode: native`): the raw file goes straight into a multimodal model's context (Claude and the AI SDK accept PDFs and images directly). Right for "analyze this chart" where layout matters; the cache key hashes the raw bytes.

### Converter matrix

| Format | Deterministic path (cheap, strongly cached) | LLM path (when the cheap path fails) |
|---|---|---|
| docx | `pandoc` (shell out) or mammoth | — rarely needed |
| pdf | text layer via unpdf/pdf-parse | vision model page-by-page for scans/complex layout (it's a `derived` node: costed, candidate/accept) |
| xlsx | SheetJS → one Markdown table or CSV per sheet | LLM summary only for huge sheets (sample + schema instead of full dump) |
| image | EXIF/metadata only | vision caption + OCR → alt-text Markdown; or `native` |
| audio/video | `ffmpeg` audio extract (shell out) | AI SDK `transcribe()` (Whisper et al.) → timestamped transcript Markdown; keyframes via ffmpeg → image pipeline |

### Build semantics

- **Deterministic converters** (pandoc, SheetJS, ffmpeg) cache strongly on raw-bytes hash — true Make semantics, rebuilt only when the binary changes.
- **LLM converters** (OCR, transcription, captioning) are ordinary `derived` nodes: they cost money, produce candidates, and show up in `build -n` estimates. A 2-hour video transcript is an artifact you pin.
- **Semantic hash** runs on the *normalized* text, so re-exporting a docx with identical content stays soft-stale — no downstream rebuild.
- Conversion failures (encrypted PDF, corrupt file) mark the node `failed` with the prior artifact retained, same as a failed check.

### Storage

Binaries don't belong in git proper: route them through the **CAS with pointer files** (git-LFS-style, or git-lfs itself). Video especially is CAS-only with a content hash; the *transcript* is the thing that lives in the text pipeline. Published artifacts embed extracted assets, never the raw source.

### OSS angle

Converters are the natural **plugin surface**: a small `Importer` interface (`match(file) → canConvert`, `convert(bytes) → {markdown, assets[]}`) lets the community add formats (EPUB, MSG, DICOM…) without touching the engine — the kind of contribution-shaped hole that builds a plugin ecosystem early.
