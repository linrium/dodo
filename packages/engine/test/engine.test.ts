import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  acceptCandidate,
  build,
  cacheKey,
  resolveGraph,
  Workspace,
} from "../src/index.ts"

const CONFIG = `
defaults:
  model: mock
rules:
  summarize:
    map: sources/*.md
    prompt: prompts/p.md
    out: build/sums/{name}.md
  digest:
    in: [build/sums/*.md]
    prompt: prompts/d.md
    out: build/digest.md
`

let root: string
let ws: Workspace

async function file(path: string, content: string) {
  const abs = join(root, path)
  await mkdir(join(abs, ".."), { recursive: true })
  await Bun.write(abs, content)
}

function freshGraph() {
  return resolveGraph(ws.config, ws.root)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "holo-test-"))
  await file("holo.yaml", CONFIG)
  await file("prompts/p.md", "summarize this")
  await file("prompts/d.md", "digest these")
  await file("sources/a.md", "alpha content")
  await file("sources/b.md", "beta content")
  ws = await Workspace.open(root)
})

afterEach(async () => {
  ws.close()
  await rm(root, { recursive: true, force: true })
})

describe("cacheKey", () => {
  test("is order-insensitive for inputs and params", () => {
    const a = cacheKey({
      promptHash: "p",
      model: "m",
      params: { temperature: 1, maxOutputTokens: 5 },
      inputs: [
        ["x.md", "h1"],
        ["a.md", "h2"],
      ],
      out: "o.md",
    })
    const b = cacheKey({
      promptHash: "p",
      model: "m",
      params: { maxOutputTokens: 5, temperature: 1 },
      inputs: [
        ["a.md", "h2"],
        ["x.md", "h1"],
      ],
      out: "o.md",
    })
    expect(a).toBe(b)
  })
})

describe("graph", () => {
  test("expands map rules and wires reduce deps", async () => {
    const graph = await freshGraph()
    expect([...graph.nodes.keys()].sort()).toEqual([
      "digest",
      "summarize:a",
      "summarize:b",
    ])
    expect(graph.nodes.get("digest")?.deps.sort()).toEqual([
      "summarize:a",
      "summarize:b",
    ])
    // deps come before dependents
    expect(graph.order.indexOf("digest")).toBeGreaterThan(
      graph.order.indexOf("summarize:a")
    )
  })
})

describe("build loop", () => {
  test("first build auto-accepts; second is fully fresh", async () => {
    const r1 = await build(ws, await freshGraph())
    expect([...r1.results.values()].map((o) => o.kind)).toEqual([
      "built",
      "built",
      "built",
    ])
    expect(await Bun.file(join(root, "build/digest.md")).exists()).toBe(true)

    const r2 = await build(ws, await freshGraph())
    expect([...r2.results.values()].map((o) => o.kind)).toEqual([
      "fresh",
      "fresh",
      "fresh",
    ])
  })

  test("editing one source rebuilds only its node, as a candidate", async () => {
    await build(ws, await freshGraph())
    await file("sources/a.md", "alpha content CHANGED")

    const r = await build(ws, await freshGraph())
    expect(r.results.get("summarize:a")?.kind).toBe("candidate")
    expect(r.results.get("summarize:b")?.kind).toBe("fresh")
    // digest still reads the previously accepted summary -> fresh
    expect(r.results.get("digest")?.kind).toBe("fresh")
  })

  test("accepting a candidate cascades staleness downstream", async () => {
    const graph = await freshGraph()
    await build(ws, graph)
    await file("sources/a.md", "alpha content CHANGED")
    await build(ws, await freshGraph())

    await acceptCandidate(ws, await freshGraph(), "summarize:a")
    const out = await Bun.file(join(root, "build/sums/a.md")).text()
    expect(out).toContain("sources/a.md")

    const r = await build(ws, await freshGraph())
    expect(r.results.get("summarize:a")?.kind).toBe("fresh")
    expect(r.results.get("digest")?.kind).toBe("candidate")
  })

  test("identical pending candidate is not re-run (no double spend)", async () => {
    await build(ws, await freshGraph())
    await file("sources/a.md", "alpha content CHANGED")
    await build(ws, await freshGraph())
    const before = (await ws.runs.runsForNode("summarize:a")).length

    await build(ws, await freshGraph())
    const after = (await ws.runs.runsForNode("summarize:a")).length
    expect(after).toBe(before)
  })

  test("dry run spends nothing and reports would-build", async () => {
    const r = await build(ws, await freshGraph(), { dryRun: true })
    expect(r.totalCost).toBe(0)
    expect(r.results.get("summarize:a")?.kind).toBe("would-build")
    // digest is blocked until summaries exist on disk
    expect(r.results.get("digest")?.kind).toBe("blocked")
    expect(await Bun.file(join(root, "build/sums/a.md")).exists()).toBe(false)
  })

  test("prompt edits invalidate every node of the rule", async () => {
    await build(ws, await freshGraph())
    await file("prompts/p.md", "summarize this DIFFERENTLY")
    const r = await build(ws, await freshGraph(), { dryRun: true })
    expect(r.results.get("summarize:a")?.kind).toBe("would-build")
    expect(r.results.get("summarize:b")?.kind).toBe("would-build")
    expect(r.results.get("digest")?.kind).toBe("fresh")
  })

  test("target selection builds only the target and its deps", async () => {
    const r = await build(ws, await freshGraph(), { target: "summarize:a" })
    expect(r.results.has("summarize:a")).toBe(true)
    expect(r.results.has("summarize:b")).toBe(false)
    expect(r.results.has("digest")).toBe(false)
  })
})
