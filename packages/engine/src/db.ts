import { type Client, createClient } from "@libsql/client"
import { and, asc, desc, eq } from "drizzle-orm"
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql"
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"

export type RunStatus = "candidate" | "accepted" | "rejected" | "failed"

export const runs = sqliteTable("runs", {
  run_id: text("run_id").primaryKey(),
  node_id: text("node_id").notNull(),
  rule: text("rule").notNull(),
  cache_key: text("cache_key").notNull(),
  inputs: text("inputs", { mode: "json" })
    .$type<[string, string][]>()
    .notNull(),
  model: text("model").notNull(),
  params: text("params", { mode: "json" })
    .$type<Record<string, unknown>>()
    .notNull(),
  artifact_hash: text("artifact_hash"),
  tokens_in: integer("tokens_in").notNull().default(0),
  tokens_out: integer("tokens_out").notNull().default(0),
  cost_usd: real("cost_usd").notNull().default(0),
  status: text("status").$type<RunStatus>().notNull(),
  error: text("error"),
  created_at: text("created_at").notNull(),
})

export type RunRecord = typeof runs.$inferSelect

export class RunLog {
  private readonly client: Client
  private readonly db: LibSQLDatabase

  private constructor(client: Client, db: LibSQLDatabase) {
    this.client = client
    this.db = db
  }

  static async open(dbPath: string): Promise<RunLog> {
    const client = createClient({ url: `file:${dbPath}` })
    // v0 keeps DDL inline; graduate to drizzle-kit migrations when the
    // schema starts changing under real users.
    await client.execute(`
      CREATE TABLE IF NOT EXISTS runs (
        run_id      TEXT PRIMARY KEY,
        node_id     TEXT NOT NULL,
        rule        TEXT NOT NULL,
        cache_key   TEXT NOT NULL,
        inputs      TEXT NOT NULL,
        model       TEXT NOT NULL,
        params      TEXT NOT NULL,
        artifact_hash TEXT,
        tokens_in   INTEGER NOT NULL DEFAULT 0,
        tokens_out  INTEGER NOT NULL DEFAULT 0,
        cost_usd    REAL NOT NULL DEFAULT 0,
        status      TEXT NOT NULL,
        error       TEXT,
        created_at  TEXT NOT NULL
      )
    `)
    await client.execute(
      "CREATE INDEX IF NOT EXISTS idx_runs_node ON runs(node_id, status, created_at)"
    )
    return new RunLog(client, drizzle(client))
  }

  async insert(run: RunRecord): Promise<void> {
    await this.db.insert(runs).values(run)
  }

  async setStatus(runId: string, status: RunStatus): Promise<void> {
    await this.db.update(runs).set({ status }).where(eq(runs.run_id, runId))
  }

  async latestAccepted(nodeId: string): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(and(eq(runs.node_id, nodeId), eq(runs.status, "accepted")))
      .orderBy(desc(runs.created_at))
      .limit(1)
    return rows[0] ?? null
  }

  async latestCandidate(nodeId: string): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(and(eq(runs.node_id, nodeId), eq(runs.status, "candidate")))
      .orderBy(desc(runs.created_at))
      .limit(1)
    return rows[0] ?? null
  }

  allCandidates(): Promise<RunRecord[]> {
    return this.db
      .select()
      .from(runs)
      .where(eq(runs.status, "candidate"))
      .orderBy(asc(runs.created_at))
  }

  runsForNode(nodeId: string, limit = 20): Promise<RunRecord[]> {
    return this.db
      .select()
      .from(runs)
      .where(eq(runs.node_id, nodeId))
      .orderBy(desc(runs.created_at))
      .limit(limit)
  }

  recentRuns(limit = 30): Promise<RunRecord[]> {
    return this.db
      .select()
      .from(runs)
      .orderBy(desc(runs.created_at))
      .limit(limit)
  }

  close(): void {
    this.client.close()
  }
}
