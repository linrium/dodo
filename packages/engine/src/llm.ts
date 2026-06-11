import { anthropic } from "@ai-sdk/anthropic"
import { openai } from "@ai-sdk/openai"
import { generateText } from "ai"
import { ollama } from "ai-sdk-ollama"
import { sha256 } from "./hash.ts"

export interface InferenceInput {
  inputs: { path: string; content: string }[]
  model: string // "provider/model-id", e.g. "anthropic/claude-fable-5" or "ollama/gemma4"
  params: { temperature?: number; maxOutputTokens?: number }
  system: string // the prompt file's content
}

export interface InferenceResult {
  text: string
  tokensIn: number
  tokensOut: number
  trace: unknown
}

export function buildUserMessage(
  inputs: { path: string; content: string }[]
): string {
  return inputs
    .map((i) => `<input path="${i.path}">\n${i.content}\n</input>`)
    .join("\n\n")
}

export async function runInference(
  req: InferenceInput
): Promise<InferenceResult> {
  const userMessage = buildUserMessage(req.inputs)

  // "mock" provider: deterministic offline output so the full build/cache/
  // accept loop is testable without API keys.
  if (req.model.startsWith("mock")) {
    const digest = sha256(req.system + userMessage).slice(0, 12)
    const text = [
      `<!-- mock output ${digest} -->`,
      "# Mock result",
      "",
      ...req.inputs.map(
        (i) => `- processed \`${i.path}\` (${i.content.length} chars)`
      ),
    ].join("\n")
    return {
      text,
      tokensIn: Math.ceil((req.system.length + userMessage.length) / 4),
      tokensOut: Math.ceil(text.length / 4),
      trace: { mock: true, digest },
    }
  }

  const [provider, ...rest] = req.model.split("/")
  const modelId = rest.join("/")
  let model:
    | ReturnType<typeof anthropic>
    | ReturnType<typeof openai>
    | ReturnType<typeof ollama>
    | null = null
  if (provider === "anthropic") {
    model = anthropic(modelId)
  } else if (provider === "openai") {
    model = openai(modelId)
  } else if (provider === "ollama") {
    model = ollama(modelId)
  }
  if (!model) {
    throw new Error(
      `unknown provider "${provider}" in model "${req.model}" (expected anthropic/, openai/, ollama/, or mock)`
    )
  }

  const result = await generateText({
    model,
    system: req.system,
    prompt: userMessage,
    temperature: req.params.temperature,
    maxOutputTokens: req.params.maxOutputTokens,
  })

  return {
    text: result.text,
    tokensIn: result.usage.inputTokens ?? 0,
    tokensOut: result.usage.outputTokens ?? 0,
    trace: {
      model: req.model,
      system: req.system,
      prompt: userMessage,
      response: result.text,
      usage: result.usage,
      finishReason: result.finishReason,
    },
  }
}
