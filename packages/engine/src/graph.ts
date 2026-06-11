import { basename, extname } from "node:path"
import { Glob } from "bun"
import type { HoloConfig, Rule } from "./schema.ts"

export interface Node {
  // node ids this node consumes outputs from
  deps: string[]
  id: string // "summarize:t01" for map rules, rule name otherwise
  // input patterns resolved to concrete workspace-relative paths
  inputs: string[]
  maxCost?: number
  model: string
  out: string
  params: { temperature?: number; maxOutputTokens?: number }
  promptPath: string
  rule: string
}

export interface Graph {
  nodes: Map<string, Node>
  // topological order (dependencies first)
  order: string[]
  // out path -> producing node id
  producers: Map<string, string>
}

const stem = (path: string) => basename(path, extname(path))

/**
 * Expand rules into concrete nodes against the workspace file tree.
 * Input globs are matched against declared outputs of other rules first,
 * then against files on disk — so `in: [build/summaries/*.md]` wires up
 * dependencies even before any build has run.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: intentional two-pass graph resolution
export async function resolveGraph(
  config: HoloConfig,
  root: string
): Promise<Graph> {
  const nodes = new Map<string, Node>()
  const producers = new Map<string, string>()

  // Pass 1: expand rules into nodes and declare their outputs.
  for (const [name, rule] of Object.entries(config.rules)) {
    for (const node of await expandRule(name, rule, config, root)) {
      if (nodes.has(node.id)) {
        throw new Error(`duplicate node id ${node.id}`)
      }
      const prior = producers.get(node.out)
      if (prior) {
        throw new Error(`both ${prior} and ${node.id} produce ${node.out}`)
      }
      nodes.set(node.id, node)
      producers.set(node.out, node.id)
    }
  }

  // Pass 2: resolve input globs against declared outs + disk, wire deps.
  const declaredOuts = [...producers.keys()]
  for (const node of nodes.values()) {
    const rule = config.rules[node.rule]
    if (!rule) {
      continue
    }
    const patterns = rule.map ? [rule.map] : (rule.in ?? [])
    const resolved = new Set<string>()

    if (rule.map) {
      // map nodes were expanded per-file in pass 1; keep that single input
      for (const i of node.inputs) {
        resolved.add(i)
      }
    } else {
      for (const pattern of patterns) {
        const glob = new Glob(pattern)
        let matched = false
        for (const out of declaredOuts) {
          if (glob.match(out)) {
            resolved.add(out)
            matched = true
          }
        }
        for await (const file of glob.scan({ cwd: root })) {
          if (!producers.has(file)) {
            resolved.add(file)
            matched = true
          }
        }
        if (!matched) {
          throw new Error(
            `rule ${node.rule}: input pattern "${pattern}" matches no files and no rule outputs`
          )
        }
      }
    }

    node.inputs = [...resolved].sort()
    node.deps = node.inputs
      .map((path) => producers.get(path))
      .filter((id): id is string => !!id && id !== node.id)
  }

  return { nodes, order: topoSort(nodes), producers }
}

async function expandRule(
  name: string,
  rule: Rule,
  config: HoloConfig,
  root: string
): Promise<Node[]> {
  const base = {
    rule: name,
    promptPath: rule.prompt,
    model: rule.model ?? config.defaults.model,
    params: { ...config.defaults.params, ...rule.params },
    maxCost: rule.max_cost,
    deps: [] as string[],
  }

  if (rule.map) {
    const matches: string[] = []
    for await (const file of new Glob(rule.map).scan({ cwd: root })) {
      matches.push(file)
    }
    if (matches.length === 0) {
      throw new Error(
        `rule ${name}: map pattern "${rule.map}" matches no files`
      )
    }
    return matches.sort().map((file) => ({
      ...base,
      id: `${name}:${stem(file)}`,
      inputs: [file],
      out: rule.out.replaceAll("{name}", stem(file)),
    }))
  }

  return [{ ...base, id: name, inputs: [], out: rule.out }]
}

function topoSort(nodes: Map<string, Node>): string[] {
  const order: string[] = []
  const state = new Map<string, "visiting" | "done">()

  const visit = (id: string, path: string[]) => {
    const s = state.get(id)
    if (s === "done") {
      return
    }
    if (s === "visiting") {
      throw new Error(`dependency cycle: ${[...path, id].join(" -> ")}`)
    }
    state.set(id, "visiting")
    for (const dep of nodes.get(id)?.deps ?? []) {
      visit(dep, [...path, id])
    }
    state.set(id, "done")
    order.push(id)
  }

  for (const id of [...nodes.keys()].sort()) {
    visit(id, [])
  }
  return order
}

/** Select a target node plus its transitive deps; no target = whole graph. */
export function selectTargets(graph: Graph, target?: string): Set<string> {
  if (!target) {
    return new Set(graph.order)
  }
  const roots = [...graph.nodes.keys()].filter(
    (id) => id === target || graph.nodes.get(id)?.rule === target
  )
  if (roots.length === 0) {
    throw new Error(`no rule or node named "${target}"`)
  }
  const selected = new Set<string>()
  const visit = (id: string) => {
    if (selected.has(id)) {
      return
    }
    selected.add(id)
    for (const dep of graph.nodes.get(id)?.deps ?? []) {
      visit(dep)
    }
  }
  for (const id of roots) {
    visit(id)
  }
  return selected
}
