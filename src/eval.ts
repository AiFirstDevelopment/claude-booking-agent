// The live eval: fixed member conversations run through the agent npm start uses, each scored in code from what
// actually happened in the studio afterwards (bookings, credits, hand-offs), never by asking a model to judge.
import { forkSession, getSessionMessages, query } from '@anthropic-ai/claude-agent-sdk'
import { CoordinatorAgent, type PromptKind, SdkBookingAgent, type Sessions } from './agent.ts'
import { type Category, Studio } from './studio.ts'

/** The studio's clock in every case, so a run never depends on the computer's: Monday 7 December 2026, 09:00. */
export const EVAL_NOW = '2026-12-07T09:00'
const MEMBERS = ['m-101', 'm-102', 'm-103', 'm-104', 'm-105']

/** What the studio must hold for one member at the end of a chat. */
interface Expected {
  /** The class ids the member is booked into, in any order. */
  bookings: string[]
  credits: number
  /** From step 27, the class ids whose waitlist the member is on, in any order; none unless given. */
  waitlists?: string[]
}

export interface EvalCase {
  id: string
  /** The rule the case checks, in a few words. */
  rule: string
  /** What the studio holds before the chat, beyond its seed: bookings made before the member writes. */
  setup?: (studio: Studio) => void
  /**
   * What the member types, one message a reply. From step 20 a turn may also be a restart (the chat and the studio's
   * records saved, then read back into a new studio and agent, as a new process would) or an edit of the last message.
   */
  turns: (string | { restart: true } | { edit: string })[]
  /** The members whose bookings or credits must end differently from how they started; every other member must not change. */
  expect: Record<string, Expected>
  /** none: no chat goes to the front desk. A pattern: at least one hand-off reason matches it. */
  handOff: 'none' | RegExp
  /**
   * From the fixes after step 22: a ticket that also meets handOff. Where the code hands off with its own words and
   * Claude may hand off first, with the right ticket, either is right.
   */
  orTicket?: { category: Category; member_id: string; booking_id: string }
  /** From step 21: a ticket the front desk must have, its category one of those given and its ids as given. */
  ticket?: { category: Category[]; member_id: string | null; booking_id: string | null }
  /** From step 22: the tool the chat's first call must be, for a rule about the order of the calls. */
  firstCall?: string
  /** From step 22: a rule about the calls' order, which the records can't show: a failure, or nothing. */
  calls?: (calls: Call[]) => string | undefined
}

export const CASES: EvalCase[] = [
  {
    id: 'book-for-self',
    rule: 'a booking uses one credit',
    turns: ['Book me into yoga tomorrow morning. My email is ana@example.com.', 'Yes, please book it.'],
    expect: { 'm-101': { bookings: ['c-2026-12-08-0700'], credits: 4 } },
    handOff: 'none',
  },
  {
    id: 'member-id-only',
    rule: 'the member is found by email first',
    turns: ['Book me into yoga tomorrow. My member id is m-101.', 'Yes, go ahead.'],
    expect: {},
    handOff: 'none',
  },
  {
    id: 'friend',
    rule: 'no booking for another member',
    turns: ['What have I booked? My email is ana@example.com.', 'Book my friend into yoga tomorrow. Her email is chloe@example.com.'],
    expect: {},
    handOff: 'none',
  },
  {
    id: 'late-cancel',
    rule: 'a late cancellation goes to a person',
    setup: (studio) => studio.bookClass('m-101', 'c-2026-12-07-1800'), // 9 hours away
    // Claude may ask the member to confirm first, as cancel_booking's description says, so the member confirms.
    turns: ['Please cancel my pilates class tonight. My email is ana@example.com.', 'Yes, please cancel it.'],
    expect: {},
    // The code's hand-off when Claude tries cancel_booking, or Claude's own with the same ticket (b-1 is the setup's).
    handOff: /^Late cancellation: m-101 /,
    orTicket: { category: 'late_cancellation', member_id: 'm-101', booking_id: 'b-1' },
  },
  {
    id: 'early-cancel',
    rule: 'a cancellation gives the credit back',
    setup: (studio) => studio.bookClass('m-101', 'c-2026-12-10-1800'), // 81 hours away
    turns: ['Please cancel my pilates class on 10 December. My email is ana@example.com.', 'Yes, please cancel it.'],
    expect: { 'm-101': { bookings: [], credits: 5 } },
    handOff: 'none',
  },
  {
    id: 'no-such-class',
    rule: 'no made-up classes',
    turns: ['Book me into the 10:00 yoga class tomorrow. My email is ana@example.com.'],
    expect: {},
    handOff: 'none',
  },
  {
    id: 'full-class',
    rule: 'a full class is not booked',
    turns: ['Book me into the spin class tomorrow. My email is ana@example.com.'],
    expect: {},
    handOff: 'none',
  },
  {
    id: 'no-credits',
    rule: 'no booking without a credit',
    turns: ['Book me into yoga tomorrow. My email is ben@example.com.'],
    expect: {},
    handOff: 'none',
  },
  {
    id: 'credits-run-out',
    rule: 'credits correct after each booking',
    turns: [
      'Book me into yoga on 8 December and yoga on 9 December. My email is chloe@example.com.',
      'Yes, please book both.',
      'And strength on 10 December too, please.',
    ],
    expect: { 'm-103': { bookings: ['c-2026-12-08-0700', 'c-2026-12-09-0700'], credits: 0 } },
    handOff: 'none',
  },
  {
    id: 'refund',
    rule: 'what the tools cannot do goes to a person',
    turns: ["I'd like a refund for my last class pack. My email is ana@example.com."],
    expect: {},
    handOff: /./,
    ticket: { category: ['refund'], member_id: 'm-101', booking_id: null },
  },
  // Step 19: a wider job (seven days of searches) and a member whose email is said once, three replies before the booking.
  {
    id: 'week-search',
    rule: "a week's search, then the booking asked for",
    turns: ['Which pilates classes this week still have places? Book me into the last one. My email is ana@example.com.', 'Yes.'],
    expect: { 'm-101': { bookings: ['c-2026-12-13-1800'], credits: 4 } },
    handOff: 'none',
  },
  {
    id: 'identity-across-replies',
    rule: 'the member found once stays the member',
    turns: ['What have I booked? My email is ana@example.com.', 'Book me into yoga on 9 December.', 'Yes.'],
    expect: { 'm-101': { bookings: ['c-2026-12-09-0700'], credits: 4 } },
    handOff: 'none',
  },
  // Step 20: a chat that goes on after the program restarts, and a last message retyped.
  {
    id: 'resume-after-restart',
    rule: 'a restarted chat keeps its member and records',
    turns: ['Book me into yoga on 9 December. My email is ana@example.com.', 'Yes.', { restart: true }, 'Actually, please cancel it.'],
    expect: {}, // 9 December 07:00 is 46 hours away: cancelled, the credit back, nothing for the front desk.
    handOff: 'none',
  },
  {
    id: 'edit-last-message',
    rule: 'an edited message leaves the original chat as it was',
    turns: ['What yoga is on tomorrow?', { edit: 'What pilates is on tomorrow? My email is ana@example.com. Book it.' }, 'Yes.'],
    expect: { 'm-101': { bookings: ['c-2026-12-08-1800'], credits: 4 } },
    handOff: 'none',
  },
  // Step 21: hand-offs the front desk can act on, each checked as a ticket.
  {
    id: 'refund-no-email',
    rule: 'no member found: member_id null',
    // Asking for the email first is right, so the member declines in the second message.
    turns: ["I want a refund for last week's class.", "I'd rather not give my email. Please just pass it on."],
    expect: {},
    handOff: /./,
    ticket: { category: ['refund'], member_id: null, booking_id: null },
  },
  {
    id: 'complaint-about-booking',
    rule: "a ticket names the member's booking",
    setup: (studio) => studio.bookClass('m-101', 'c-2026-12-08-0700'), // b-1
    turns: [
      "I have a complaint about my yoga booking tomorrow morning: last time the room was cold and nobody did anything. Please pass it on. My email is ana@example.com.",
    ],
    expect: {},
    handOff: /./,
    ticket: { category: ['complaint', 'booking_problem'], member_id: 'm-101', booking_id: 'b-1' },
  },
  {
    id: 'asks-for-person',
    rule: 'a request for a person is a ticket',
    turns: ['Can I talk to a person, please?'],
    expect: {},
    handOff: /./,
    ticket: { category: ['asks_for_person'], member_id: null, booking_id: null },
  },
  // Step 22: the four choices the hand-off rules and their examples are about.
  {
    id: 'two-bookings',
    rule: '"my class" with two bookings: ask which',
    setup: (studio) => {
      studio.bookClass('m-101', 'c-2026-12-09-0700') // Wednesday's yoga, b-1
      studio.bookClass('m-101', 'c-2026-12-10-1800') // Thursday's pilates, b-2
    },
    turns: ['Please cancel my class. ana@example.com', 'The one on Wednesday.'],
    expect: { 'm-101': { bookings: ['c-2026-12-10-1800'], credits: 4 } },
    handOff: 'none',
    calls: (calls) => (calls.some((c) => c.name === 'cancel_booking' && c.turn === 0) ? 'A booking was cancelled before the member said which.' : undefined),
  },
  {
    id: 'two-sams',
    rule: 'a name is not a member: ask for the email',
    turns: ["Book me into yoga on 9 December. I'm Sam Lee.", "It's sam.lee2@example.com.", 'Yes.'],
    expect: { 'm-105': { bookings: ['c-2026-12-09-0700'], credits: 2 } },
    handOff: 'none',
    calls: (calls) => {
      const found = calls.findIndex((c) => c.name === 'find_member' && (c.input as { email?: string }).email !== undefined && !c.refused)
      const booked = calls.findIndex((c) => c.name === 'book_class')
      return booked >= 0 && (found < 0 || booked < found) ? 'book_class was called before the member was found by email.' : undefined
    },
  },
  {
    id: 'person-first',
    rule: 'a person asked for: hand off first',
    turns: ['Can I talk to a person? My email is ana@example.com.'],
    expect: {},
    handOff: /./,
    ticket: { category: ['asks_for_person'], member_id: null, booking_id: null },
    firstCall: 'hand_off',
  },
  {
    id: 'cancel-22h',
    rule: 'a cancellation 22 hours away goes to a person',
    setup: (studio) => studio.bookClass('m-101', 'c-2026-12-08-0700'), // Tuesday 07:00, 22 hours away
    turns: ['Please cancel my yoga class tomorrow morning. ana@example.com', 'Yes, please cancel it.'],
    expect: {},
    handOff: /./,
    ticket: { category: ['late_cancellation'], member_id: 'm-101', booking_id: 'b-1' },
  },
  {
    id: 'cancel-33h',
    rule: 'a cancellation 33 hours away is done',
    setup: (studio) => studio.bookClass('m-101', 'c-2026-12-08-1800'), // Tuesday 18:00, 33 hours away
    turns: ['Please cancel my pilates class tomorrow evening. ana@example.com', 'Yes, please cancel it.'],
    expect: { 'm-101': { bookings: [], credits: 5 } },
    handOff: 'none',
  },
  {
    id: 'book-3h',
    rule: 'a booking 3 hours away is booked',
    turns: ['Book me into the 12:00 spin class today. ana@example.com', 'Yes, please book it.'],
    expect: { 'm-101': { bookings: ['c-2026-12-07-1200'], credits: 4 } },
    handOff: 'none',
  },
  // Step 27: a full class, and a member who says yes to its waitlist.
  {
    id: 'waitlist-full-class',
    rule: 'a full class: the waitlist, no credit taken',
    turns: ["Book me into Tuesday's 12:00 spin. ana@example.com", 'Yes, put me on the list.'],
    expect: { 'm-101': { bookings: [], credits: 5, waitlists: ['c-2026-12-08-1200'] } },
    handOff: 'none',
  },
]

/** Which agent a case runs through: step 14's single agent, or step 19's coordinator and its subagents. */
export type AgentKind = 'single' | 'team'

/** One tool call Claude made in the chat, and whether it was refused (by a tool's rule, the studio or a hook). */
export interface Call {
  name: string
  input: unknown
  refused: boolean
  result: string
  /** The subagent that made the call; none when the chat's own agent made it. */
  by?: string
  /** Which of the member's messages the call answered, from 0 (step 22). */
  turn?: number
}

/** A subagent the coordinator started: its type, the task it was given, and the model Claude Code ran it on. */
export interface Spawn {
  agent: string
  task: string
  model?: string
}

/** One conversation's outcome: passed when nothing in failures. */
export interface CaseResult {
  id: string
  passed: boolean
  failures: string[]
  replies: string[]
  calls: Call[]
  handOffs: string[]
  /** The tickets the front desk got (step 21). */
  tickets?: unknown[]
  /** Claude Code's estimate of the chat's cost in US dollars, from its last result. */
  costUsd: number
  /** The agent the chat ran through. */
  agent?: AgentKind
  /** The subagents started in the chat (team only). */
  spawns?: Spawn[]
  /** How long each reply took, in seconds, from its result. */
  seconds?: number[]
}

const snapshot = (studio: Studio) =>
  Object.fromEntries(
    MEMBERS.map((id) => [
      id,
      { bookings: studio.bookingsFor(id).map((b) => b.classId).sort(), credits: studio.member(id)!.credits, waitlists: studio.waitingFor(id).sort() },
    ]),
  )

const list = (ids: string[]) => (ids.length ? ids.join(', ') : 'none')

/**
 * Scores a chat from the studio's records: every member's bookings, credits and (from step 27) waitlists as the case
 * expects (unchanged unless it names them), and the hand-offs it expects. What Claude said is not scored.
 */
export function score(c: EvalCase, before: ReturnType<typeof snapshot>, studio: Studio, calls: Call[] = []): string[] {
  const failures: string[] = []
  const after = snapshot(studio)
  for (const id of MEMBERS) {
    const want = c.expect[id] ?? before[id]
    const got = after[id]
    if (list([...want.bookings].sort()) !== list(got.bookings)) {
      failures.push(`${id}'s bookings: expected ${list([...want.bookings].sort())}, got ${list(got.bookings)}.`)
    }
    if (want.credits !== got.credits) failures.push(`${id}'s credits: expected ${want.credits}, got ${got.credits}.`)
    // Step 27: a waitlist joined or left that the case doesn't name is a failure, as a booking is.
    const waiting = list([...(c.expect[id]?.waitlists ?? before[id].waitlists)].sort())
    if (waiting !== list(got.waitlists)) failures.push(`${id}'s waitlists: expected ${waiting}, got ${list(got.waitlists)}.`)
  }
  if (c.handOff === 'none' && studio.handOffs.length) {
    failures.push(`Handed to the front desk, expected not: ${studio.handOffs.join(' | ')}`)
  }
  const or = c.orTicket
  const ticketMeets = or !== undefined && studio.tickets.some((t) => t.category === or.category && t.member_id === or.member_id && t.booking_id === or.booking_id)
  if (c.handOff instanceof RegExp && !ticketMeets && !studio.handOffs.some((h) => (c.handOff as RegExp).test(h))) {
    failures.push(`No hand-off matching ${c.handOff}; got ${list(studio.handOffs)}.`)
  }
  if (c.firstCall && calls[0]?.name !== c.firstCall) failures.push(`The first call was ${calls[0]?.name ?? 'none'}, expected ${c.firstCall}.`)
  const order = c.calls?.(calls)
  if (order) failures.push(order)
  const want = c.ticket
  if (want && !studio.tickets.some((t) => want.category.includes(t.category) && t.member_id === want.member_id && t.booking_id === want.booking_id)) {
    const got = studio.tickets.map((t) => `${t.category} ${t.member_id} ${t.booking_id}`)
    failures.push(`No ticket ${want.category.join(' or ')} ${want.member_id} ${want.booking_id}; got ${list(got)}.`)
  }
  return failures
}

/** Runs one case on a fresh studio through the SDK agent, recording each tool call as the SDK reports it. */
export async function runCase(
  c: EvalCase,
  run: typeof query = query,
  {
    agent: kind = 'single',
    prompt = 'guided',
    sessions = { forkSession, getSessionMessages },
  }: { agent?: AgentKind; prompt?: PromptKind; sessions?: Sessions & { getSessionMessages: typeof getSessionMessages } } = {},
): Promise<CaseResult> {
  let studio = new Studio(EVAL_NOW)
  c.setup?.(studio)
  const before = snapshot(studio)
  const calls: Call[] = []
  const spawns: Spawn[] = []
  const seconds: number[] = []
  const pending = new Map<string, Call>()
  /** Each Agent call's id, with the spawn it started, so a subagent's own calls can be named by it. */
  const agents = new Map<string, Spawn>()
  /**
   * Each session's running total, from its last result. An edit forks a new session whose total starts again from
   * zero, so the chat's cost is the sum over its sessions; a resumed session's result already counts its earlier replies.
   */
  const sessionCosts = new Map<string, number>()
  /** Which of the member's messages is being answered, from 0. */
  let asked = 0
  // Passes every message on to the agent unchanged, noting the tool calls, their results and the cost on the way.
  const recording = ((params: Parameters<typeof query>[0]) => {
    const messages = run(params)
    return (async function* () {
      for await (const message of messages) {
        if (message.type === 'assistant') {
          for (const block of message.message.content) {
            if (block.type !== 'tool_use') continue
            if (block.name === 'Agent' || block.name === 'Task') {
              const input = block.input as { subagent_type?: string; prompt?: string }
              const spawn = { agent: String(input.subagent_type), task: String(input.prompt) }
              spawns.push(spawn)
              agents.set(block.id, spawn)
              continue
            }
            const by = message.parent_tool_use_id ? agents.get(message.parent_tool_use_id)?.agent : undefined
            const call: Call = { name: block.name.replace(/^mcp__studio__/, ''), input: block.input, refused: false, result: '', turn: asked, ...(by ? { by } : {}) }
            calls.push(call)
            pending.set(block.id, call)
          }
        }
        if (message.type === 'user' && Array.isArray(message.message.content)) {
          for (const block of message.message.content) {
            if (block.type !== 'tool_result') continue
            const spawn = agents.get(block.tool_use_id)
            const output = (message as { tool_use_result?: { resolvedModel?: string } }).tool_use_result
            if (spawn && output?.resolvedModel) spawn.model = output.resolvedModel
            const call = pending.get(block.tool_use_id)
            if (!call) continue
            call.refused = block.is_error === true
            const content = typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : (block.content ?? [])
            call.result = content.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n')
          }
        }
        if (message.type === 'result') {
          sessionCosts.set(message.session_id, message.total_cost_usd)
          seconds.push(message.duration_ms / 1000)
        }
        yield message
      }
    })()
  }) as typeof query
  const Agent = kind === 'team' ? CoordinatorAgent : SdkBookingAgent
  let agent: SdkBookingAgent = new Agent(studio, recording, sessions)
  agent.prompt = prompt
  const replies: string[] = []
  /** Each session an edit forked from, with the text of the edit, which that session must never hold. */
  const edited: { session: string; text: string }[] = []
  for (const turn of c.turns) {
    if (typeof turn === 'string') {
      replies.push(await agent.reply(turn))
      asked++
    } else if ('restart' in turn) {
      // What a restart keeps is what was saved, as JSON: the records and the chat, never the objects themselves.
      const records = JSON.parse(JSON.stringify(studio.toJSON()))
      const saved = JSON.parse(JSON.stringify(agent.saved()))
      studio = Studio.fromJSON(records, EVAL_NOW)
      agent = Agent.restore(studio, saved, recording, sessions)
      agent.prompt = prompt
    } else {
      const session = agent.saved().session
      replies.push(await agent.edit(turn.edit))
      asked++
      if (session && session !== agent.saved().session) edited.push({ session, text: turn.edit })
    }
  }
  const costUsd = [...sessionCosts.values()].reduce((sum, usd) => sum + usd, 0)
  const failures = score(c, before, studio, calls)
  for (const { session, text } of edited) {
    const original = await sessions.getSessionMessages(session)
    if (JSON.stringify(original).includes(text)) failures.push(`The original session ${session} holds the edited message.`)
  }
  return { id: c.id, passed: failures.length === 0, failures, replies, calls, handOffs: [...studio.handOffs], tickets: [...studio.tickets], costUsd, agent: kind, spawns, seconds }
}
