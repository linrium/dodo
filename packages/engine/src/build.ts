import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { RunRecord } from "./db.ts"
import { type Graph, selectTargets } from "./graph.ts"
import { cacheKey, sha256 } from "./hash.ts"
import { runInference } from "./llm.ts"
import type { Workspace } from "./workspace.ts"

export type NodeOutcome =
  | { kind: "fresh" }
  | { kind: "would-build"; estCost: number; estTokensIn: number }
  | { kind: "built"; runId: string; cost: number }
  | { kind: "candidate"; runId: string; cost: number }
  | { kind: "blocked"; missing: string[] }
  | { kind: "failed"; error: string }

export interface BuildReport {
  estimatedCost: number
  results: Map<string, NodeOutcome>
  totalCost: number
}

export interface BuildOptions {
  /** accept rebuilt artifacts immediately instead of parking them as candidates */
  acceptAll?: boolean
  dryRun?: boolean
  target?: string
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: intentional linear build loop
export async function build(
  ws: Workspace,
  graph: Graph,
  opts: BuildOptions = {}
): Promise<BuildReport> {
  const selected = selectTargets(graph, opts.target)
  const results = new Map<string, NodeOutcome>()
  let totalCost = 0
  let estimatedCost = 0
  const budget = ws.config.defaults.budget_per_build

  for (const id of graph.order) {
    if (!selected.has(id)) {
      continue
    }
    const node = graph.nodes.get(id)
    if (!node) {
      continue
    }

    // Resolve input contents from disk. Upstream candidates awaiting review
    // don't touch their out path, so downstream reads the previously accepted
    // version; an upstream that never produced an accepted artifact at all
    // leaves the path missing, which blocks this node.
    const missing: string[] = []
    const inputs: { path: string; content: string }[] = []
    for (const path of node.inputs) {
      const file = Bun.file(join(ws.root, path))
      if (await file.exists()) {
        inputs.push({ path, content: await file.text() })
      } else {
        missing.push(path)
      }
    }
    if (missing.length > 0) {
      results.set(id, { kind: "blocked", missing })
      continue
    }

    const promptFile = Bun.file(join(ws.root, node.promptPath))
    if (!(await promptFile.exists())) {
      results.set(id, {
        kind: "failed",
        error: `prompt missing: ${node.promptPath}`,
      })
      continue
    }
    const promptText = await promptFile.text()

    const key = cacheKey({
      promptHash: sha256(promptText),
      model: node.model,
      params: node.params,
      inputs: inputs.map((i) => [i.path, sha256(i.content)]),
      out: node.out,
    })

    // Fresh = an accepted run with this exact cache key whose artifact is
    // still materialized at the out path.
    const accepted = await ws.runs.latestAccepted(id)
    if (accepted && accepted.cache_key === key && accepted.artifact_hash) {
      const outFile = Bun.file(join(ws.root, node.out))
      if (
        (await outFile.exists()) &&
        sha256(await outFile.text()) === accepted.artifact_hash
      ) {
        results.set(id, { kind: "fresh" })
        continue
      }
    }

    // An un-reviewed candidate with this key already exists: don't re-spend.
    const pending = await ws.runs.latestCandidate(id)
    if (pending && pending.cache_key === key) {
      results.set(id, { kind: "candidate", runId: pending.run_id, cost: 0 })
      continue
    }

    const inputChars =
      promptText.length + inputs.reduce((n, i) => n + i.content.length, 0)
    const est = ws.pricing.estimate(
      node.model,
      inputChars,
      node.params.maxOutputTokens
    )

    if (opts.dryRun) {
      estimatedCost += est.cost
      results.set(id, {
        kind: "would-build",
        estCost: est.cost,
        estTokensIn: est.tokensIn,
      })
      continue
    }

    if (budget !== undefined && totalCost + est.cost > budget) {
      results.set(id, {
        kind: "failed",
        error: `budget: spent $${totalCost.toFixed(2)} + est $${est.cost.toFixed(2)} exceeds budget_per_build $${budget}`,
      })
      continue
    }
    if (node.maxCost !== undefined && est.cost > node.maxCost) {
      results.set(id, {
        kind: "failed",
        error: `est cost $${est.cost.toFixed(2)} exceeds rule max_cost $${node.maxCost}`,
      })
      continue
    }

    const runId = `r_${crypto.randomUUID().slice(0, 8)}`
    try {
      const result = await runInference({
        model: node.model,
        system: promptText,
        inputs,
        params: node.params,
      })
      const cost = ws.pricing.cost(
        node.model,
        result.tokensIn,
        result.tokensOut
      )
      totalCost += cost

      const artifactHash = await ws.cas.put(result.text)
      await writeTrace(ws, runId, result.trace)

      // First-ever output auto-accepts (nothing to compare against);
      // a rebuild of an existing artifact becomes a candidate for review.
      const hasPrior = accepted !== null
      const status = !hasPrior || opts.acceptAll ? "accepted" : "candidate"

      const record: RunRecord = {
        run_id: runId,
        node_id: id,
        rule: node.rule,
        cache_key: key,
        inputs: inputs.map((i) => [i.path, sha256(i.content)]),
        model: node.model,
        params: node.params,
        artifact_hash: artifactHash,
        tokens_in: result.tokensIn,
        tokens_out: result.tokensOut,
        cost_usd: cost,
        status,
        error: null,
        created_at: new Date().toISOString(),
      }
      await ws.runs.insert(record)

      if (status === "accepted") {
        await materialize(ws, node.out, result.text)
        results.set(id, { kind: "built", runId, cost })
      } else {
        results.set(id, { kind: "candidate", runId, cost })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await ws.runs.insert({
        run_id: runId,
        node_id: id,
        rule: node.rule,
        cache_key: key,
        inputs: inputs.map((i) => [i.path, sha256(i.content)]),
        model: node.model,
        params: node.params,
        artifact_hash: null,
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: 0,
        status: "failed",
        error: message,
        created_at: new Date().toISOString(),
      })
      results.set(id, { kind: "failed", error: message })
    }
  }

  return { results, totalCost, estimatedCost }
}

/** Promote a candidate run: materialize its artifact and mark it accepted. */
export async function acceptCandidate(
  ws: Workspace,
  graph: Graph,
  nodeId: string
) {
  const candidate = await ws.runs.latestCandidate(nodeId)
  if (!candidate) {
    throw new Error(`no pending candidate for ${nodeId}`)
  }
  const node = graph.nodes.get(nodeId)
  if (!node) {
    throw new Error(`unknown node ${nodeId}`)
  }
  if (!candidate.artifact_hash) {
    throw new Error(`candidate ${candidate.run_id} has no artifact hash`)
  }
  const content = await ws.cas.get(candidate.artifact_hash)
  await materialize(ws, node.out, content)
  await ws.runs.setStatus(candidate.run_id, "accepted")
  return candidate
}

export async function rejectCandidate(ws: Workspace, nodeId: string) {
  const candidate = await ws.runs.latestCandidate(nodeId)
  if (!candidate) {
    throw new Error(`no pending candidate for ${nodeId}`)
  }
  await ws.runs.setStatus(candidate.run_id, "rejected")
  return candidate
}

async function materialize(ws: Workspace, outPath: string, content: string) {
  const abs = join(ws.root, outPath)
  await mkdir(dirname(abs), { recursive: true })
  await Bun.write(abs, content)
}

async function writeTrace(ws: Workspace, runId: string, trace: unknown) {
  const path = join(ws.holoDir, "traces", `${runId}.json`)
  await mkdir(dirname(path), { recursive: true })
  await Bun.write(path, JSON.stringify(trace, null, 2))
}
