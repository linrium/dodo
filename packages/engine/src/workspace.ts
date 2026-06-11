import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { Cas } from "./cas.ts"
import { RunLog } from "./db.ts"
import { Pricing } from "./pricing.ts"
import { type HoloConfig, parseConfig } from "./schema.ts"

export class Workspace {
  root: string
  config: HoloConfig
  runs: RunLog
  cas: Cas
  pricing: Pricing

  private constructor(
    root: string,
    config: HoloConfig,
    runs: RunLog,
    cas: Cas,
    pricing: Pricing
  ) {
    this.root = root
    this.config = config
    this.runs = runs
    this.cas = cas
    this.pricing = pricing
  }

  get holoDir(): string {
    return join(this.root, ".holo")
  }

  /** Walk up from `cwd` to the nearest holo.yaml and open the workspace. */
  static async open(cwd: string): Promise<Workspace> {
    const root = await findRoot(cwd)
    if (!root) {
      throw new Error(
        "no holo.yaml found here or in any parent directory (run `holo init`)"
      )
    }
    const config = parseConfig(await Bun.file(join(root, "holo.yaml")).text())
    const holoDir = join(root, ".holo")
    await mkdir(holoDir, { recursive: true })
    const runs = await RunLog.open(join(holoDir, "holo.db"))
    const cas = new Cas(join(holoDir, "cas"))
    const pricing = new Pricing(config.pricing)
    return new Workspace(root, config, runs, cas, pricing)
  }

  close(): void {
    this.runs.close()
  }
}

async function findRoot(start: string): Promise<string | null> {
  let dir = start
  while (true) {
    if (await Bun.file(join(dir, "holo.yaml")).exists()) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return null
    }
    dir = parent
  }
}
