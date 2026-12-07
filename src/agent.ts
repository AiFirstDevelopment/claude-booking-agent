// The booking agent: the conversation with Claude, one turn at a time.
import Anthropic from '@anthropic-ai/sdk'
import { type AgentDefinition, forkSession, type Options, query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { Studio } from './studio.ts'
import { type Chat, handOff, memberFacts, runTool, studioOptions, tools } from './tools.ts'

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

/**
 * Step 22: the four places the agent has to choose, as rules it can check, in the studio's own words. Rules the code
 * already enforces (step 9's 24 hours, step 8's member found by email) are said here too, so Claude chooses right the
 * first time rather than learning from a refusal.
 */
export const HANDOFF_RULES = [
  'A member asks to talk to a person: call hand_off straight away, category asks_for_person, before any lookup.',
  "A member wants to cancel a class that starts less than 24 hours from now: don't call cancel_booking; call hand_off, " +
    'category late_cancellation, with the booking. Booking a class less than 24 hours away is fine, as usual.',
  'A member asks to cancel "my class" and has more than one booking it could be: ask which one, naming each by day ' +
    'and time, and cancel only after they answer.',
  "A member gives a name, not an email: ask for their email. The studio finds members by email only; a name doesn't " +
    'say who is chatting, even when only one member has it.',
]

/** Step 22: worked examples of those choices, each a message, what the agent knows, the reasoning and what it does. */
export const EXAMPLES = [
  {
    member: 'Please cancel my class.',
    knows: 'find_member shows two bookings: yoga on Wednesday at 07:00 (b-1) and pilates on Thursday at 18:00 (b-2).',
    reasoning: 'Either booking could be "my class", and cancelling the wrong one loses a place the member wanted.',
    does: 'Asks: "Your yoga on Wednesday at 07:00, or your pilates on Thursday at 18:00?" and cancels only the one named.',
  },
  {
    member: "Book me into yoga on 9 December. I'm Sam Lee.",
    knows: 'find_member with the name says two members are named Sam Lee.',
    reasoning: "A name doesn't say who is chatting, and booking the wrong Sam Lee spends someone else's credit.",
    does: 'Asks for their email, finds the member with it, then books.',
  },
  {
    member: 'Let me talk to a person.',
    knows: 'Nothing yet: no member has been found.',
    reasoning: 'They asked for a person, not for anything the tools do; a lookup first only makes them wait.',
    does: 'Calls hand_off at once: category asks_for_person, member_id null.',
  },
  {
    member: 'Cancel my yoga tomorrow at 07:00.',
    knows: 'The class starts in 22 hours, and find_member shows the booking b-1.',
    reasoning: 'Less than 24 hours away: a person at the front desk decides.',
    does: "Doesn't call cancel_booking. Calls hand_off, category late_cancellation, booking_id b-1, and tells the member.",
  },
  {
    member: 'Cancel my pilates tomorrow at 18:00.',
    knows: 'The class starts in 33 hours, and find_member shows the booking b-2.',
    reasoning: 'More than 24 hours away, and only one booking matches: it can be cancelled here.',
    does: 'Calls cancel_booking for b-2, and says the credit is back.',
  },
]

/** Which system prompt: plain (step 1's), rules (the rules alone) or guided (the rules and the worked examples). */
export const PROMPTS = ['plain', 'rules', 'guided'] as const
export type PromptKind = (typeof PROMPTS)[number]

/**
 * What the agent is told before the chat: who it is, what it does, and the date and time on the studio's clock. From
 * step 22 it also holds the hand-off rules and, guided, worked examples of them in <example> tags, as Anthropic's
 * prompting guide shows. The examples carry their reasoning; the agent is not asked to write its own out.
 */
export const systemPrompt = (studio: Studio, { prompt = 'guided' }: { prompt?: PromptKind } = {}) =>
  [
    'You are the booking assistant of Juniper Street Studio, a fitness studio.',
    'You help members find, book and cancel classes. Be brief and friendly.',
    'When you need several lookups that do not depend on each other, ask for them all at once.',
    `Today is ${studio.today}, and the time now is ${studio.time}.`,
    ...guidance(prompt),
  ].join('\n')

/** Step 22's rules and, guided, their worked examples, as lines of a system prompt: the single agent's and the team's. */
const guidance = (prompt: PromptKind) =>
  [
    ...(prompt === 'plain' ? [] : ['', 'Rules for four choices:', ...HANDOFF_RULES.map((rule) => `- ${rule}`)]),
    ...(prompt === 'guided'
      ? [
          '',
          'Examples of those choices. The reasoning is for you; your replies to the member stay brief.',
          '<examples>',
          ...EXAMPLES.map((e) =>
            [
              '<example>',
              `Member: ${e.member}`,
              `What the agent knows: ${e.knows}`,
              `Reasoning: ${e.reasoning}`,
              `What the agent does: ${e.does}`,
              '</example>',
            ].join('\n'),
          ),
          '</examples>',
        ]
      : []),
  ]

/** The ticket for a chat the code hands to the front desk itself, at a limit or a refusal (step 21). */
const limitTicket = (chat: Chat, reason: string) => ({
  member_id: chat.memberId ?? null,
  category: 'other' as const,
  detail: reason,
  booking_id: null,
  what_to_do: "Read the chat and answer the member's last message: the assistant could not.",
  reason,
})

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
    return [{ type: 'text', text: systemPrompt(this.studio, { prompt: this.prompt }), cache_control: { type: 'ephemeral' } }]
  }

  /** Which system prompt the agent sends (step 22): guided unless an eval compares another. */
  prompt: PromptKind = 'guided'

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
    handOff(this.studio, this.chat, reason, limitTicket(this.chat, reason))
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
  /** What the last reply cost, in US dollars (Claude Code's estimate): its result's session total less the one before. */
  replyCostUsd = 0
  /** Which system prompt the agent sends (step 22): guided unless an eval compares another. */
  prompt: PromptKind = 'guided'
  /** The SDK's session for this chat, from the first reply's result. */
  protected session?: string
  /** The session's running cost after the last reply, as its result gave it. */
  private sessionCostUsd = 0
  /**
   * For each reply of this run, what an edit of its message needs: the session and the last message of the chat before
   * it (where a fork stops), the studio's records and the chat's member before it, and the last message of the reply.
   */
  private replies: { session?: string; before?: string; records: string; chat: Chat }[] = []
  /** The chat's own last message in its session (not a subagent's): where a fork for an edit of the next one stops. */
  private lastMessage?: string

  constructor(
    protected readonly studio: Studio,
    private readonly run = query,
    private readonly sessions: Sessions = { forkSession },
  ) {}

  /** What to save so the chat can go on after a restart: the session's id and the member the chat found (step 20). */
  saved(): SavedChat {
    return { session: this.session, memberId: this.chat.memberId, lastMessage: this.lastMessage, costUsd: this.sessionCostUsd }
  }

  /**
   * An agent that goes on with a saved chat, on the studio's records as they were saved: Claude gets the chat from its
   * session, and the code gets the chat's member back. The facts about the member go to Claude once more, after the
   * first tool of the resumed chat, from the records as they are now.
   */
  static restore<T extends SdkBookingAgent>(
    this: new (studio: Studio, run?: typeof query, sessions?: Sessions) => T,
    studio: Studio,
    saved: SavedChat,
    run = query,
    sessions?: Sessions,
  ): T {
    const agent = new this(studio, run, sessions)
    agent.session = saved.session
    agent.sessionCostUsd = saved.costUsd ?? 0
    agent.lastMessage = saved.lastMessage
    if (saved.memberId) agent.chat.memberId = saved.memberId
    return agent
  }

  /** Whether this agent hands the studio's tools to subagents (step 19's coordinator). */
  protected get coordinates() {
    return false
  }

  /** What this agent passes to query() for one reply. */
  protected options(): Options {
    return {
      model: MODEL,
      effort: EFFORT,
      systemPrompt: systemPrompt(this.studio, { prompt: this.prompt }),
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
      ...studioOptions(this.studio, this.chat, { coordinator: this.coordinates }),
      // The studio's six tools run without asking; any other call is refused, never asked about.
      allowedTools: tools.map((t) => `mcp__studio__${t.name}`),
      permissionMode: 'dontAsk',
      maxTurns: MAX_TOOL_ROUNDS,
      resume: this.session,
    }
  }

  /** Each message of a reply as the SDK streams it, before the result; nothing to do for the single agent. */
  protected seen(_message: SDKMessage) {}

  /** Sends what the member typed and returns Claude's answer. */
  async reply(text: string): Promise<string> {
    const reply: (typeof this.replies)[number] = {
      session: this.session,
      before: this.lastMessage,
      records: JSON.stringify(this.studio.toJSON()),
      chat: structuredClone(this.chat),
    }
    this.replies.push(reply)
    const messages = this.run({ prompt: text, options: this.options() })
    for await (const message of messages) {
      if (message.type !== 'result') {
        // The chat's own last message so far: an edit of the next message forks the session up to here.
        if (message.type === 'assistant' && !message.parent_tool_use_id) this.lastMessage = message.uuid
        this.seen(message)
        continue
      }
      this.session = message.session_id
      this.usage.input += message.usage.input_tokens
      this.usage.cacheWrite += message.usage.cache_creation_input_tokens
      this.usage.cacheRead += message.usage.cache_read_input_tokens
      this.usage.output += message.usage.output_tokens
      // On a resumed session total_cost_usd also counts the session's earlier replies: this reply's is the difference.
      this.replyCostUsd = Math.max(0, message.total_cost_usd - this.sessionCostUsd)
      this.sessionCostUsd = message.total_cost_usd
      if (message.subtype !== 'success') return this.giveUp(`The Agent SDK stopped: ${message.subtype}.`)
      if (message.is_error) throw new Error(message.result)
      if (message.stop_reason === 'refusal') return this.giveUp('Claude declined to answer.')
      return message.result
    }
    throw new Error('The Agent SDK ended without a result.')
  }

  /**
   * Step 20: the member retypes their last message. The session is forked up to the message before it, so the original
   * chat stays as it was, and the new text is sent on the fork. The studio is not part of a session: when the last
   * reply booked, cancelled or handed the chat to the front desk, a fork would not undo it, so the edit is refused.
   */
  async edit(text: string): Promise<string> {
    const last = this.replies.at(-1)
    if (!last) return NOTHING_TO_EDIT
    if (JSON.stringify(this.studio.toJSON()) !== last.records) return CANT_EDIT
    this.replies.pop()
    // The chat's member goes back to what it was too: after the fork, Claude's history no longer holds the lookup.
    this.chat.memberId = last.chat.memberId
    this.chat.factsSent = last.chat.factsSent
    this.lastMessage = last.before
    if (last.session && last.before) {
      const { sessionId } = await this.sessions.forkSession(last.session, { upToMessageId: last.before })
      this.session = sessionId
    } else {
      this.session = undefined // The chat's first message edited: a new session.
    }
    // Either way a new session, whose total_cost_usd starts again from zero: the edited reply's cost is all of it.
    this.sessionCostUsd = 0
    return this.reply(text)
  }

  protected giveUp(reason: string) {
    handOff(this.studio, this.chat, reason, limitTicket(this.chat, reason))
    return HANDED_OFF
  }
}

/** The SDK's session functions the agent uses, so the tests can give their own. */
export interface Sessions {
  forkSession: typeof forkSession
}

/** A chat as saved between runs (step 20): the session's id, the member it found, and the session's cost so far. */
export interface SavedChat {
  session?: string
  memberId?: string
  /** The chat's own last message in the session, so the first message after a restart can be edited too. */
  lastMessage?: string
  costUsd?: number
}

export const NOTHING_TO_EDIT = 'There is no message to edit yet.'
export const CANT_EDIT =
  "That message can't be edited: its answer changed the studio's records (a booking, a cancellation or a hand-off to " +
  'the front desk), and editing the chat would not undo that. Send a new message instead.'

/** The most one coordinator reply may spend, subagents included, in US dollars, before the chat goes to a person. */
export const MAX_REPLY_USD = 0.5

/**
 * Claude Code's settings for the team, as environment variables: Claude waits for each subagent inside the member's
 * reply (no background tasks), only the studio's own agents exist (no built-in ones), a subagent can't start another,
 * at most two run at once, and every agent runs on MODEL at EFFORT whatever model or effort the Agent call names.
 */
export const TEAM_ENV = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '2',
  CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
  CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
  CLAUDE_CODE_EFFORT_LEVEL: EFFORT,
}

/** The studio's clock, for prompts: a subagent gets no system prompt but its own, so each carries the date itself. */
const clock = (studio: Studio) => `Today is ${studio.today}, and the time now is ${studio.time}.`

/**
 * The coordinator's system prompt: it talks to the member, and hands each job to a subagent, which sees only the task
 * it is given.
 */
export const coordinatorPrompt = (studio: Studio, { prompt = 'guided' }: { prompt?: PromptKind } = {}) =>
  [
    'You are the booking assistant of Juniper Street Studio, a fitness studio.',
    'You help members find, book and cancel classes. Be brief and friendly.',
    clock(studio),
    'You have two helpers, started with the Agent tool. class-finder searches the timetable. bookings finds the member',
    'by email and books or cancels for them. You never call search_classes, find_member, book_class or',
    'cancel_booking yourself. hand_off is yours: use it when the member asks for a person or for something the tools',
    'cannot do. Neither helper can put a member on a waitlist, and you never call join_waitlist:',
    'pass a waitlist request to the front desk with hand_off.',
    'A helper sees nothing of this chat: only the task you write. So every task names what it needs: the dates and',
    "class type to search; the member's email, the class or booking ids, and what the member asked for and confirmed.",
    'Answer from the chat so far when you can, without a helper. Start a helper only for work the chat has not done,',
    "and never to check another helper's work. When two jobs don't depend on each other, start both at once.",
    // The fixes after step 22: the team gets the single agent's rules and examples. Where they say a studio tool is
    // called, a helper calls it, with the task naming what the member confirmed.
    ...(prompt === 'plain' ? [] : ['', 'Where a rule or example below calls find_member, book_class or cancel_booking, give that job to a helper.']),
    ...guidance(prompt),
  ].join('\n')

/**
 * The coordinator's two subagents, built for each reply so each prompt carries the studio's clock. Each has only the
 * tools its job needs, and neither can start another agent.
 */
export function studioAgents(studio: Studio): Record<string, AgentDefinition> {
  const common = { model: MODEL, effort: EFFORT, permissionMode: 'dontAsk' as const }
  return {
    'class-finder': {
      description: 'Searches the studio timetable for classes and places left. Use it for any question about what is on.',
      prompt: [
        "You search Juniper Street Studio's timetable for the booking assistant.",
        clock(studio),
        'Search every date the task covers, all the searches at once. Never book or cancel.',
        'Reply with at most five classes, the ones the task asks for: each with its id, type, date, time, instructor and',
        'places left (capacity less booked). Say if none match.',
      ].join('\n'),
      tools: ['mcp__studio__search_classes'],
      maxTurns: 10,
      ...common,
    },
    bookings: {
      description: "Finds a member by email and books or cancels classes on that member's account. Use it for a member's bookings and credits.",
      prompt: [
        'You act on one member\'s account at Juniper Street Studio for the booking assistant.',
        clock(studio),
        "Find the member by the email in the task first. Do only what the task says the member asked for and confirmed:",
        'never book or cancel anything else.',
        "End with this report: what changed (or nothing), the ids involved, the member's credits and bookings now, and",
        'any refusal word for word.',
      ].join('\n'),
      tools: ['mcp__studio__find_member', 'mcp__studio__book_class', 'mcp__studio__cancel_booking'],
      maxTurns: 6,
      ...common,
    },
  }
}

/**
 * Step 19: the same chat with a coordinator and two subagents. The coordinator talks to the member and hands each job
 * to class-finder or bookings through Claude Code's Agent tool; each subagent runs in a context of its own with only
 * its tools, and its last message comes back as the Agent tool's result. They all call the one studio server in this
 * program, so the chat's member (step 8) holds across them.
 */
export class CoordinatorAgent extends SdkBookingAgent {
  /** The subagents the last reply started, in order. */
  spawned: string[] = []

  protected override get coordinates() {
    return true
  }

  protected override options(): Options {
    return {
      ...super.options(),
      systemPrompt: coordinatorPrompt(this.studio, { prompt: this.prompt }),
      // The coordinator's only built-in tool starts subagents.
      tools: ['Agent'],
      agents: studioAgents(this.studio),
      allowedTools: ['Agent', ...tools.map((t) => `mcp__studio__${t.name}`)],
      // A fork would copy the coordinator's whole tool pool and run as a subagent, past the main-thread hook.
      disallowedTools: ['Agent(fork)'],
      // The env option replaces Claude Code's environment, so it starts from this process's own.
      env: { ...process.env, ...TEAM_ENV },
      maxBudgetUsd: MAX_REPLY_USD,
    }
  }

  override async reply(text: string) {
    this.spawned = []
    return super.reply(text)
  }

  protected override seen(message: SDKMessage) {
    if (message.type !== 'assistant' || message.parent_tool_use_id) return
    for (const block of message.message.content) {
      if (block.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task')) {
        this.spawned.push(String((block.input as { subagent_type?: string }).subagent_type))
      }
    }
  }
}
