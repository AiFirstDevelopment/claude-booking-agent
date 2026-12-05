// The booking agent: the conversation with Claude, one turn at a time.
import Anthropic from '@anthropic-ai/sdk'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { Studio } from './studio.ts'
import { type Chat, memberFacts, runTool, studioOptions, tools } from './tools.ts'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type Effort = (typeof EFFORTS)[number]

export const MODEL = process.env.CLAUDE_MODEL ?? 'claude-opus-5-5'
export const EFFORT: Effort = EFFORTS.find((e) => e === process.env.CLAUDE_EFFORT) ?? 'low'
export const MAX_TOKENS = 8000
/** A response cut off at MAX_TOKENS is asked for once more with this much room (the SDK allows about 21,000 without streaming). */
export const RETRY_MAX_TOKENS = 20000
/** The most rounds of tool calls in one reply. A safety stop, not the normal way to finish. */
export const MAX_TOOL_ROUNDS = 10
/**
 * When a request reaches this many input tokens, the API first summarizes the chat so far, on the server, and goes on
 * from the summary: the lowest trigger it allows, since a booking chat needs little of its past.
 */
export const COMPACT_AT_TOKENS = 50000
/** The summary's own prompt. With tools defined, Claude might call one instead of summarizing, so this says not to. */
export const COMPACT_INSTRUCTIONS = [
  'Summarize this booking chat so it can go on from the summary alone.',
  "Keep the member's name, email and member id, the ids of the classes and bookings discussed, what was booked or",
  'cancelled, anything handed to the front desk, and what the member asked for last.',
  'Do not call any tools while writing this summary; respond with text only.',
].join(' ')

export const HANDED_OFF = "I've passed this chat to our front desk, and someone will get back to you shortly."

/** The text Claude wrote in a response, its text blocks joined. */
export const textOf = (response: Anthropic.Beta.BetaMessage) =>
  response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

/** A compaction block that holds a summary. One with no summary (content null) changes nothing, and the API ignores it. */
const isSummary = (block: { type: string; content?: unknown }) => block.type === 'compaction' && block.content != null

/** Input and output tokens, the input split three ways: new, written to the cache, and read from it. */
export interface Usage {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

/** What the agent is told before the chat: who it is, what it does, and the date and time on the studio's clock. */
export const systemPrompt = (studio: Studio) =>
  [
    'You are the booking assistant of Juniper Street Studio, a fitness studio.',
    'You help members find, book and cancel classes. Be brief and friendly.',
    'When you need several lookups that do not depend on each other, ask for them all at once.',
    `Today is ${studio.today}, and the time now is ${studio.time}.`,
  ].join('\n')

export class BookingAgent {
  /** The whole conversation, sent with every request. Earlier messages are never changed; an unfinished exchange may be dropped. */
  readonly messages: Anthropic.Beta.BetaMessageParam[] = []
  /** The member this chat has found. The code, not Claude, decides who can be booked or cancelled. */
  readonly chat: Chat = {}
  /** The tokens this chat's requests used, summed over every request and every step in one, compactions included. */
  readonly usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }

  constructor(
    private readonly client: Anthropic,
    private readonly studio: Studio,
  ) {}

  /**
   * The system prompt, one text block marked for caching: the tools and the system prompt, the same on every request,
   * are kept on the server and read back at a tenth of the input price or less, and stay cached when a compaction
   * changes the chat.
   */
  private get system(): Anthropic.Beta.BetaTextBlockParam[] {
    return [{ type: 'text', text: systemPrompt(this.studio), cache_control: { type: 'ephemeral' } }]
  }

  private async send(maxTokens = MAX_TOKENS) {
    // Server-side compaction is a beta: the beta client sends its header. The response, with any compaction block in
    // it, goes back into the conversation as usual, and the API ignores everything before the block from then on.
    const response = await this.client.beta.messages.create({
      // The top-level cache_control caches the conversation too, up to its last block, moving forward as it grows:
      // the conversation is only ever appended to, so each request reads all of the last one from the cache.
      cache_control: { type: 'ephemeral' },
      betas: ['compact-2026-01-12'],
      context_management: {
        edits: [
          {
            type: 'compact_20260112',
            trigger: { type: 'input_tokens', value: COMPACT_AT_TOKENS },
            instructions: COMPACT_INSTRUCTIONS,
          },
        ],
      },
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort: EFFORT },
      system: this.system,
      tools,
      messages: this.messages,
    })
    // With compaction on, usage.iterations lists every step of the request: the top-level counts leave out a
    // compaction.
    for (const step of response.usage.iterations ?? [response.usage]) {
      this.usage.input += step.input_tokens
      this.usage.cacheWrite += step.cache_creation_input_tokens ?? 0
      this.usage.cacheRead += step.cache_read_input_tokens ?? 0
      this.usage.output += step.output_tokens
    }
    return response
  }

  /** Sends what the member typed and returns Claude's answer. */
  async reply(text: string): Promise<string> {
    const start = this.messages.length
    try {
      return await this.agentLoop(text, start)
    } catch (error) {
      // A request that failed leaves no half-finished exchange behind, so the chat can go on.
      this.messages.length = start
      throw error
    }
  }

  private async agentLoop(text: string, start: number): Promise<string> {
    this.messages.push({ role: 'user', content: text })
    this.addFacts() // After a compaction that came with an answer, the facts go with the member's next message.
    for (let round = 1; ; round++) {
      let response = await this.send()
      if (response.stop_reason === 'max_tokens') {
        // Cut off before it finished, perhaps in the middle of a tool call: ask once more with more room.
        response = await this.send(RETRY_MAX_TOKENS)
      }
      switch (response.stop_reason) {
        case 'end_turn':
          if (response.content.length === 0) return this.giveUp(start, 'Claude sent an empty answer.')
          // Claude's whole response goes back into the conversation unchanged, thinking blocks included.
          this.messages.push({ role: 'assistant', content: response.content })
          return textOf(response)
        case 'tool_use':
          this.messages.push({ role: 'assistant', content: response.content })
          break
        case 'refusal':
          return this.giveUp(start, 'Claude declined to answer.')
        case 'max_tokens':
        case 'model_context_window_exceeded':
          return this.giveUp(start, 'The answer did not fit.')
        default:
          // pause_turn comes only from server tools and stop_sequence only from stop sequences; this agent uses neither.
          return this.giveUp(start, `Unexpected stop reason ${response.stop_reason}.`)
      }
      if (round === MAX_TOOL_ROUNDS) return this.giveUp(start, `${MAX_TOOL_ROUNDS} rounds of tool calls in one reply.`)
      // Claude asked for tools: run them all at the same time, send every result back in one message, results
      // before anything else in it, and ask Claude again.
      const calls = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
      const results = await Promise.all(
        calls.map(async (call): Promise<Anthropic.ToolResultBlockParam> => ({
          type: 'tool_result',
          tool_use_id: call.id,
          ...(await runTool(this.studio, this.chat, call.name, call.input)),
        })),
      )
      this.messages.push({ role: 'user', content: results })
      this.addFacts()
    }
  }

  /**
   * Once a member is found, and each time a tool changes their credits or bookings, the studio's facts about them are
   * added after the tool results as a system message: Claude takes them as the operator's word, above anything said in
   * the chat. Added, never rewritten: the top-level system prompt and every earlier message stay exactly as they were.
   * A compaction summarizes the system messages before it too, so after one the facts are added again.
   */
  private addFacts() {
    let facts: string | undefined
    try {
      facts = memberFacts(this.studio, this.chat)
    } catch {
      return // The back office did not answer; the facts go with the next round instead.
    }
    const compacted = this.messages.findLastIndex((m) => Array.isArray(m.content) && m.content.some(isSummary))
    const last = this.messages.slice(compacted + 1).findLast((m) => m.role === 'system')
    if (facts && facts !== last?.content) this.messages.push({ role: 'system', content: facts })
  }

  /**
   * Drops the unfinished exchange, back to the member's message that started it, and hands the chat to a person.
   * Any partial answer is discarded, as Anthropic's docs say for a refusal, and no tool call is left unanswered.
   */
  private giveUp(start: number, reason: string) {
    this.messages.length = start
    this.studio.handOff(reason)
    return HANDED_OFF
  }
}

/**
 * The same agent with the Claude Agent SDK running the loop: the SDK sends the requests, runs the tools Claude asks for
 * through the studio's MCP server inside this program, and sends the results back, until Claude answers. Each reply
 * goes on from the SDK's session for this chat, so Claude sees the chat so far.
 */
export class SdkBookingAgent {
  /** The member this chat has found. The tools' rules still decide who can be booked or cancelled. */
  readonly chat: Chat = {}
  /** The tokens this chat's replies used, from each reply's result. */
  readonly usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
  /** The SDK's session for this chat, from the first reply's result. */
  private session?: string

  constructor(
    private readonly studio: Studio,
    private readonly run = query,
  ) {}

  /** Sends what the member typed and returns Claude's answer. */
  async reply(text: string): Promise<string> {
    const messages = this.run({
      prompt: text,
      options: {
        model: MODEL,
        effort: EFFORT,
        systemPrompt: systemPrompt(this.studio),
        // Not a coding agent: none of Claude Code's built-in tools, none of your own Claude Code settings, CLAUDE.md,
        // hooks or MCP servers; only the studio's MCP server.
        tools: [],
        settingSources: [],
        // Claude Code reads its auto memory whatever the setting sources: turned off here.
        settings: { autoMemoryEnabled: false },
        strictMcpConfig: true,
        // A title of its own, so Claude Code does not ask a second model to name the chat from the member's message.
        title: 'Booking chat',
        // The studio's MCP server, and hooks around its tools for step 9's late cancellations, step 10's trim and
        // step 11's member facts: one function gives both, so the server never runs without its rules.
        ...studioOptions(this.studio, this.chat),
        // The studio's five tools run without asking; any other call is refused, never asked about.
        allowedTools: tools.map((t) => `mcp__studio__${t.name}`),
        permissionMode: 'dontAsk',
        maxTurns: MAX_TOOL_ROUNDS,
        resume: this.session,
      },
    })
    for await (const message of messages) {
      if (message.type !== 'result') continue
      this.session = message.session_id
      this.usage.input += message.usage.input_tokens
      this.usage.cacheWrite += message.usage.cache_creation_input_tokens
      this.usage.cacheRead += message.usage.cache_read_input_tokens
      this.usage.output += message.usage.output_tokens
      if (message.subtype !== 'success') return this.giveUp(`The Agent SDK stopped: ${message.subtype}.`)
      if (message.is_error) throw new Error(message.result)
      if (message.stop_reason === 'refusal') return this.giveUp('Claude declined to answer.')
      return message.result
    }
    throw new Error('The Agent SDK ended without a result.')
  }

  private giveUp(reason: string) {
    this.studio.handOff(reason)
    return HANDED_OFF
  }
}
