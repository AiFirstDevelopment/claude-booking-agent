// The booking agent: the conversation with Claude, one turn at a time.
import Anthropic from '@anthropic-ai/sdk'
import { Studio } from './studio.ts'
import { runTool, tools } from './tools.ts'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORTS)[number]

export const MODEL = process.env.CLAUDE_MODEL ?? 'claude-opus-5-5'
export const EFFORT: Effort = EFFORTS.find((e) => e === process.env.CLAUDE_EFFORT) ?? 'low'
export const MAX_TOKENS = 8000

/** The text Claude wrote in a response, its text blocks joined. */
export const textOf = (response: Anthropic.Message) =>
  response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

export class BookingAgent {
  /** The whole conversation, sent with every request. Earlier messages are never changed. */
  readonly messages: Anthropic.MessageParam[] = []

  constructor(
    private readonly client: Anthropic,
    private readonly studio: Studio,
  ) {}

  private get system() {
    return [
      'You are the booking assistant of Juniper Street Studio, a fitness studio.',
      'You help members find, book and cancel classes. Be brief and friendly.',
      `Today is ${this.studio.today}.`,
    ].join('\n')
  }

  private send() {
    return this.client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      output_config: { effort: EFFORT },
      system: this.system,
      tools,
      messages: this.messages,
    })
  }

  /** Sends what the member typed and returns Claude's answer. */
  async reply(text: string): Promise<string> {
    const start = this.messages.length
    try {
      return await this.agentLoop(text)
    } catch (error) {
      // A request that failed leaves no half-finished exchange behind, so the chat can go on.
      this.messages.length = start
      throw error
    }
  }

  private async agentLoop(text: string): Promise<string> {
    this.messages.push({ role: 'user', content: text })
    for (;;) {
      const response = await this.send()
      // Claude's whole response goes back into the conversation unchanged, thinking blocks included.
      this.messages.push({ role: 'assistant', content: response.content })
      if (response.stop_reason !== 'tool_use') return textOf(response)
      // Claude asked for tools: run each one, send back what it found, and ask Claude again.
      const results: Anthropic.ToolResultBlockParam[] = response.content
        .filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
        .map((call) => ({ type: 'tool_result', tool_use_id: call.id, content: runTool(this.studio, call.name, call.input) }))
      this.messages.push({ role: 'user', content: results })
    }
  }
}
