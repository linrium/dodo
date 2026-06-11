import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { sha256 } from "./hash.ts"

/**
 * Content-addressed store: blobs live at .holo/cas/sha256/<aa>/<rest>.
 * Artifacts are stored here on every run; accepting a run materializes
 * the blob at the rule's `out` path.
 */
export class Cas {
  private readonly root: string

  constructor(root: string) {
    this.root = root
  }

  private pathFor(hash: string): string {
    return join(this.root, "sha256", hash.slice(0, 2), hash.slice(2))
  }

  async put(content: string): Promise<string> {
    const hash = sha256(content)
    const path = this.pathFor(hash)
    if (!(await Bun.file(path).exists())) {
      await mkdir(dirname(path), { recursive: true })
      await Bun.write(path, content)
    }
    return hash
  }

  async get(hash: string): Promise<string> {
    const file = Bun.file(this.pathFor(hash))
    if (!(await file.exists())) {
      throw new Error(`cas: missing blob ${hash}`)
    }
    return file.text()
  }

  has(hash: string): Promise<boolean> {
    return Bun.file(this.pathFor(hash)).exists()
  }
}
