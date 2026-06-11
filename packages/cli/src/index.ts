#!/usr/bin/env bun
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  acceptCandidate,
  build,
  type NodeOutcome,
  rejectCandidate,
  resolveGraph,
  Workspace,
} from "@holo/engine"
import { Command } from "commander"
import pc from "picocolors"

const program = new Command()
  .name("holo")
  .description("Make for LLM inference: build documents like artifacts")
  .version("0.0.1")

program
  .command("init")
  .description("scaffold a holo.yaml in the current directory")
  .action(async () => {
    const path = join(process.cwd(), "holo.yaml")
    if (await Bun.file(path).exists()) {
      fail("holo.yaml already exists")
    }
    await Bun.write(path, TEMPLATE)
    await appendGitignore(process.cwd())
    console.log(
      `created ${pc.bold("holo.yaml")} — edit it, then run ${pc.bold("holo build -n")}`
    )
  })

program
  .command("build")
  .description("build stale nodes (dependencies first)")
  .argument("[target]", "rule or node id; omit for the whole graph")
  .option("-n, --dry-run", "show what would build and estimated cost")
  .option("-y, --yes", "accept rebuilt artifacts immediately, skip review")
  .action(async (target, opts) => {
    await withWorkspace(async (ws) => {
      const graph = await resolveGraph(ws.config, ws.root)
      const report = await build(ws, graph, {
        target,
        dryRun: opts.dryRun,
        acceptAll: opts.yes,
      })

      for (const id of graph.order) {
        const outcome = report.results.get(id)
        if (outcome) {
          printOutcome(id, outcome)
        }
      }

      if (opts.dryRun) {
        console.log(
          `\n${pc.bold("dry run:")} estimated cost ${pc.yellow(usd(report.estimatedCost))}`
        )
      } else {
        const candidates = [...report.results.values()].filter(
          (o) => o.kind === "candidate"
        ).length
        console.log(
          `\n${pc.bold("build done:")} spent ${pc.yellow(usd(report.totalCost))}`
        )
        if (candidates > 0) {
          console.log(
            `${candidates} candidate(s) awaiting review — ${pc.bold("holo diff <node>")} then ${pc.bold("holo accept <node>")}`
          )
        }
      }
    })
  })

program
  .command("status")
  .description("show every node and its current state")
  .action(async () => {
    await withWorkspace(async (ws) => {
      const graph = await resolveGraph(ws.config, ws.root)
      const report = await build(ws, graph, { dryRun: true })
      for (const id of graph.order) {
        const node = graph.nodes.get(id)
        if (!node) {
          continue
        }
        const pending = await ws.runs.latestCandidate(id)
        const outcome = report.results.get(id)
        if (!outcome) {
          continue
        }
        let state: string
        if (pending) {
          state = pc.magenta("candidate pending")
        } else if (outcome.kind === "fresh") {
          state = pc.green("fresh")
        } else if (outcome.kind === "blocked") {
          state = pc.red("blocked")
        } else {
          state = pc.yellow("stale")
        }
        console.log(`${state.padEnd(28)} ${id} ${pc.dim(`-> ${node.out}`)}`)
      }
    })
  })

program
  .command("diff")
  .description("diff a node's pending candidate against its accepted artifact")
  .argument("<node>", "node id (see holo status)")
  .action(async (nodeId) => {
    await withWorkspace(async (ws) => {
      const graph = await resolveGraph(ws.config, ws.root)
      const node = graph.nodes.get(nodeId)
      if (!node) {
        fail(`unknown node "${nodeId}"`)
      }
      const candidate = await ws.runs.latestCandidate(nodeId)
      if (!candidate) {
        fail(`no pending candidate for ${nodeId}`)
      }

      if (!candidate.artifact_hash) {
        fail(`candidate ${candidate.run_id} has no artifact hash`)
      }
      const currentPath = join(ws.root, node.out)
      const candidateText = await ws.cas.get(candidate.artifact_hash)
      const tmp = join(tmpdir(), `holo-${candidate.run_id}.md`)
      await Bun.write(tmp, candidateText)

      const proc = Bun.spawn(
        ["git", "diff", "--no-index", "--color=always", currentPath, tmp],
        { stdout: "pipe", stderr: "pipe" }
      )
      const out = await new Response(proc.stdout).text()
      await proc.exited
      console.log(out || pc.dim("(no textual difference)"))
      console.log(
        pc.dim(
          `candidate ${candidate.run_id} · ${candidate.model} · ${usd(candidate.cost_usd)} · holo accept ${nodeId} | holo reject ${nodeId}`
        )
      )
    })
  })

program
  .command("accept")
  .description("promote pending candidate(s) to the accepted artifact")
  .argument("[node]", "node id; --all for every pending candidate")
  .option("--all", "accept all pending candidates")
  .action(async (nodeId, opts) => {
    await withWorkspace(async (ws) => {
      const graph = await resolveGraph(ws.config, ws.root)
      let targets: string[]
      if (opts.all) {
        targets = (await ws.runs.allCandidates()).map((c) => c.node_id)
      } else if (nodeId) {
        targets = [nodeId]
      } else {
        fail("pass a node id or --all")
      }
      for (const id of new Set(targets as string[])) {
        const run = await acceptCandidate(ws, graph, id)
        console.log(
          `${pc.green("accepted")} ${id} ${pc.dim(`(${run.run_id})`)}`
        )
      }
    })
  })

program
  .command("reject")
  .description(
    "discard a node's pending candidate, keeping the accepted artifact"
  )
  .argument("<node>", "node id")
  .action(async (nodeId) => {
    await withWorkspace(async (ws) => {
      const run = await rejectCandidate(ws, nodeId)
      console.log(
        `${pc.red("rejected")} ${nodeId} ${pc.dim(`(${run.run_id})`)}`
      )
    })
  })

program
  .command("runs")
  .description("show the run log")
  .argument("[node]", "limit to one node id")
  .action(async (nodeId) => {
    await withWorkspace(async (ws) => {
      const runs = nodeId
        ? await ws.runs.runsForNode(nodeId)
        : await ws.runs.recentRuns()
      if (runs.length === 0) {
        console.log(pc.dim("no runs yet"))
        return
      }
      for (const r of runs) {
        let status: string
        if (r.status === "accepted") {
          status = pc.green(r.status)
        } else if (r.status === "candidate") {
          status = pc.magenta(r.status)
        } else {
          status = pc.red(r.status)
        }
        console.log(
          `${pc.dim(r.created_at)} ${r.run_id} ${status.padEnd(18)} ${r.node_id} ${pc.dim(
            `${r.model} in:${r.tokens_in} out:${r.tokens_out} ${usd(r.cost_usd)}`
          )}${r.error ? pc.red(` ${r.error}`) : ""}`
        )
      }
    })
  })

function printOutcome(id: string, outcome: NodeOutcome) {
  switch (outcome.kind) {
    case "fresh":
      console.log(`${pc.green("fresh".padEnd(12))} ${id}`)
      break
    case "would-build":
      console.log(
        `${pc.yellow("build".padEnd(12))} ${id} ${pc.dim(
          `~${outcome.estTokensIn} tok in, est ${usd(outcome.estCost)}`
        )}`
      )
      break
    case "built":
      console.log(
        `${pc.cyan("built".padEnd(12))} ${id} ${pc.dim(usd(outcome.cost))}`
      )
      break
    case "candidate":
      console.log(
        `${pc.magenta("candidate".padEnd(12))} ${id} ${pc.dim(
          `${usd(outcome.cost)} — review with holo diff ${id}`
        )}`
      )
      break
    case "blocked":
      console.log(
        `${pc.red("blocked".padEnd(12))} ${id} ${pc.dim(`missing: ${outcome.missing.join(", ")}`)}`
      )
      break
    case "failed":
      console.log(
        `${pc.red("failed".padEnd(12))} ${id} ${pc.dim(outcome.error)}`
      )
      break
    default:
      break
  }
}

async function withWorkspace(fn: (ws: Workspace) => Promise<void>) {
  const ws = await Workspace.open(process.cwd())
  try {
    await fn(ws)
  } finally {
    ws.close()
  }
}

function fail(message: string): never {
  console.error(pc.red(`error: ${message}`))
  process.exit(1)
}

function usd(n: number): string {
  return `$${n.toFixed(4)}`
}

async function appendGitignore(dir: string) {
  const path = join(dir, ".gitignore")
  const file = Bun.file(path)
  const existing = (await file.exists()) ? await file.text() : ""
  if (!existing.includes(".holo/")) {
    await Bun.write(
      path,
      `${existing + (existing.endsWith("\n") || !existing ? "" : "\n")}.holo/\n`
    )
  }
}

const TEMPLATE = `# holo.yaml — Make for LLM inference
defaults:
  model: anthropic/claude-fable-5   # or openai/gpt-4o, or mock (offline testing)
  budget_per_build: 15              # USD; build halts before exceeding this

rules:
  summarize:
    map: sources/*.md               # fan-out: one node per matched file
    prompt: prompts/summarize.md
    out: build/summaries/{name}.md

  digest:
    in: [build/summaries/*.md]      # reduce: all summaries -> one node
    prompt: prompts/digest.md
    out: build/digest.md
`

program.parseAsync()
