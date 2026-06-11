This is a fun one to chew on — Patrick is essentially describing "Make for LLM inference": a dependency graph over documents where prompts are build rules, model calls are the compiler, and outputs are cached artifacts that only rebuild when their inputs change. Here's my take.

Why the idea is good

The "GNU Autotools x Notion" framing captures a real gap. Today there are two worlds that don't talk:

- Build-system world (Make, Bazel, CI): incremental recomputation, caching, reproducibility, DAGs — but file-based, single-player, hostile to non-engineers.
- Doc-collab world (Notion, Google Docs): real-time multiplayer, comments, nice editing — but no concept of derivation, "this section was computed from those five docs," or rebuilding when a source changes.

Lots of knowledge work is secretly a build graph: "summarize these 40 interview transcripts → cluster the themes → draft the report → have a critic agent review it → compile the exec summary." People do this today by hand-shuttling text between ChatGPT tabs, or engineers do it with a folder of Markdown + Claude Code + a Makefile. The latter actually works shockingly well — which is evidence the primitive is right and what's missing is the product layer (collaboration, UI, sharing).

The genuinely hard problems

1. Cache invalidation with non-deterministic compilers. Make works because gcc is deterministic. With LLMs, identical inputs give different outputs, so "is this artifact stale?" gets fuzzy. You probably want content-hash caching on (inputs + prompt + model + temp), pinned artifacts ("I like this output, freeze it"), and semantic invalidation — a typo fix in a source doc shouldn't trigger a $40 rebuild of the whole graph. Nobody has solved the last one well.
2. Diffing outputs. In a build system, you rarely read the .o files. Here the artifacts are the point, and when you re-run a node you need to answer "is the new version better?" That drags you into evals/review UX, which is where most workflow tools quietly die. A "diff two inference runs side by side, with an LLM judge annotating changes" view might be the killer feature.
3. The coding-agent bullet changes the architecture. Note Patrick says agents, not chat models. A chat-model node is a pure function (text → text), easy to cache. An agent node has tools, side effects, and variable cost. The clean way to square this: agents run in sandboxes against the workspace's file tree, and their file writes are the artifacts. Which implies the substrate really is files + VCS underneath, with the Notion-ish layer projected on top — not the other way around.
4. Real-time collab vs. snapshots is a genuine tension. CRDTs give you Google-Docs editing; builds need immutable snapshots to be reproducible. The resolution is probably "live editing, but every build pins a commit" — i.e., git semantics under a multiplayer skin. Doable, but it's the part Notion-like products consistently get wrong.

Who's near it (and why nobody's hit it)

Dust.tt is probably the closest in spirit (and founded by an ex-Stripe person, fittingly); Wordware, Respell, n8n's AI nodes, and DSPy/BAML on the dev side all have pieces. But they all cluster at the two ends — either dev frameworks (no collab, no doc UX) or no-code automation (no build semantics, no VCS, toy-ish). And honestly, Claude Code + a git repo of Markdown + CI already covers ~70% of the spec for engineers, which both validates the idea and compresses the engineer market. The defensible product is for mixed teams — researchers, writers, analysts working alongside engineers — where git is a non-starter but the build-graph mental model still applies.

My overall read

Strong idea, correctly shaped (files + DAG + cache, not chat + automation), and the timing is right because agents finally make the nodes powerful enough to be worth orchestrating. The two existential risks: (a) it's a thin layer that Notion, GitHub, or Anthropic/OpenAI absorb as a feature, and (b) the cache/eval problem makes "incremental rebuild" feel unreliable, at which point it degrades into yet another run-button workflow tool. The wedge I'd pick: nail one painful, repeated pipeline (e.g., research synthesis or doc-heavy due diligence) with great rebuild-diff UX, rather than launching as a general platform.

If you want, we could go a level deeper on any of these — e.g., sketch the data model (what's a node, what's hashed, how runs are stored), or prototype a minimal file-based version of it to feel out the caching semantics.
