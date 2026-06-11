/**
 * USD per 1M tokens. Approximate defaults — override per-model via the
 * `pricing:` section of holo.yaml when these drift.
 */
const DEFAULT_PRICING: Record<string, { in: number; out: number }> = {
  "anthropic/claude-fable-5": { in: 10, out: 40 },
  "anthropic/claude-opus-4-8": { in: 15, out: 75 },
  "anthropic/claude-sonnet-4-6": { in: 3, out: 15 },
  "anthropic/claude-haiku-4-5-20251001": { in: 1, out: 5 },
  "openai/gpt-4o": { in: 2.5, out: 10 },
  "openai/gpt-4o-mini": { in: 0.15, out: 0.6 },
}

export class Pricing {
  private readonly overrides: Record<string, { in: number; out: number }>

  constructor(overrides: Record<string, { in: number; out: number }> = {}) {
    this.overrides = overrides
  }

  rates(model: string): { in: number; out: number } {
    // local inference is free: mock provider and anything served by ollama
    if (model.startsWith("mock") || model.startsWith("ollama/")) {
      return { in: 0, out: 0 }
    }
    return this.overrides[model] ?? DEFAULT_PRICING[model] ?? { in: 5, out: 20 }
  }

  cost(model: string, tokensIn: number, tokensOut: number): number {
    const r = this.rates(model)
    return (tokensIn * r.in + tokensOut * r.out) / 1_000_000
  }

  /**
   * Pre-run estimate for `build -n`: input tokens from byte size (~4 chars/token),
   * output assumed at maxOutputTokens if set, else a 1k-token guess.
   */
  estimate(
    model: string,
    inputChars: number,
    maxOutputTokens?: number
  ): { tokensIn: number; tokensOut: number; cost: number } {
    const tokensIn = Math.ceil(inputChars / 4)
    const tokensOut = maxOutputTokens ?? 1000
    return { tokensIn, tokensOut, cost: this.cost(model, tokensIn, tokensOut) }
  }
}
