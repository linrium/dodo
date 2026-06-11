import YAML from "yaml"
import { z } from "zod"

export const paramsSchema = z
  .object({
    temperature: z.number().min(0).max(2).optional(),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict()

export const ruleSchema = z
  .object({
    // exactly one of `map` (fan-out: one node per matched file) or `in`
    map: z.string().optional(),
    in: z.array(z.string()).optional(),
    prompt: z.string(),
    out: z.string(),
    model: z.string().optional(),
    params: paramsSchema.optional(),
    max_cost: z.number().positive().optional(),
  })
  .strict()
  .refine((r) => (r.map ? !r.in : !!r.in), {
    message: "rule needs exactly one of `map` or `in`",
  })
  .refine((r) => !r.map || r.out.includes("{name}"), {
    message: "`map` rules need a {name} placeholder in `out`",
  })

export const configSchema = z
  .object({
    defaults: z
      .object({
        model: z.string().default("anthropic/claude-fable-5"),
        params: paramsSchema.optional(),
        budget_per_build: z.number().positive().optional(),
      })
      .default({}),
    // per-1M-token USD overrides: { "anthropic/claude-fable-5": { in: 10, out: 40 } }
    pricing: z.record(z.object({ in: z.number(), out: z.number() })).optional(),
    rules: z.record(ruleSchema),
  })
  .strict()

export type HoloConfig = z.infer<typeof configSchema>
export type Rule = z.infer<typeof ruleSchema>

export function parseConfig(yamlText: string): HoloConfig {
  const raw = YAML.parse(yamlText)
  return configSchema.parse(raw)
}
