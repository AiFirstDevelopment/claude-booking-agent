// The tools Claude can ask the agent to run, and the code that runs them.
import type Anthropic from '@anthropic-ai/sdk'
import { createSdkMcpServer, type HookCallbackMatcher, type HookEvent, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { CATEGORIES, CLASS_TYPES, type Category, type ClassType, Studio, StudioError, type StudioClass, StudioUnavailableError, type Ticket } from './studio.ts'

/** A cancellation closer to the class than this is a person's decision, not the agent's. */
export const LATE_CANCELLATION_HOURS = 24

// strict: true makes every tool call Claude sends match its schema exactly: every required input there, nothing
// extra, each value of the right type and format.
export const tools: Anthropic.Tool[] = [
  {
    name: 'search_classes',
    description:
      'Lists the classes on the studio schedule for one date: each class with its id, type, time, instructor and ' +
      'how many places are booked out of its capacity. Use it to find a class to book or to answer what is on. ' +
      "It does not show any member's bookings: for those, use find_member. The schedule covers today and the " +
      'next six days.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', format: 'date', description: 'The date, as YYYY-MM-DD.' },
        class_type: {
          type: 'string',
          enum: [...CLASS_TYPES, 'any'],
          description: 'One type of class, or any for every class that day.',
        },
      },
      required: ['date', 'class_type'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_member',
    description:
      'Looks up one member by their email address and returns their member id, name, class credits and current ' +
      'bookings, each with its booking id. Use it before booking or cancelling, and whenever a member asks what ' +
      'they have booked or how many credits they have. Send exactly one of email or name. Given a name, it says ' +
      'only how many members have that name, never who they are: a name does not identify a member, so ask for ' +
      'their email.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email', description: "The member's email address." },
        name: { type: 'string', description: "The member's name, when they gave a name and no email." },
      },
      // Both optional, exactly one checked in code: the calls with an email alone stay valid.
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'book_class',
    description:
      'Books one member into one class, using one of their class credits. It refuses a full class, a member with ' +
      'no credits, or a class the member is already booked into, and says which. Take the member id from ' +
      'find_member and the class id from search_classes; never guess either. For a full class, offer the member ' +
      'join_waitlist instead.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        member_id: { type: 'string', description: 'The member id from find_member, such as m-101.' },
        class_id: { type: 'string', description: 'The class id from search_classes, such as c-2026-12-07-0700.' },
      },
      required: ['member_id', 'class_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'join_waitlist',
    description:
      'Puts one member on the waitlist of one full class and returns their place on the list, 1 for first. It ' +
      'costs nothing now: when a place frees up, the first member waiting who has a class credit is booked into it ' +
      'at once and that credit is used. Use it only for a class book_class refused as full, and only once the member ' +
      'has said yes to waiting. For a class with places, use book_class instead. Take the member id from find_member ' +
      'and the class id from search_classes; never guess either.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        member_id: { type: 'string', description: 'The member id from find_member, such as m-101.' },
        class_id: { type: 'string', description: 'The id of the full class, from search_classes, such as c-2026-12-08-1200.' },
      },
      required: ['member_id', 'class_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_booking',
    description:
      "Cancels one booking and gives the member's class credit back. Take the booking id from find_member's " +
      'bookings. Confirm with the member which class they mean before cancelling. A class less than ' +
      `${LATE_CANCELLATION_HOURS} hours away can't be cancelled here: the booking goes to the front desk instead.`,
    strict: true,
    input_schema: {
      type: 'object',
      properties: { booking_id: { type: 'string', description: 'The booking id from find_member, such as b-1.' } },
      required: ['booking_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'hand_off',
    description:
      'Hands the chat to a person at the front desk as a ticket they can act on without reading the chat. Use it ' +
      'when the member asks for a person, or asks for something these tools cannot do, such as a refund, a ' +
      'membership change or a complaint. The member is told someone will follow up. Categories: late_cancellation, ' +
      `a booking the member wants cancelled less than ${LATE_CANCELLATION_HOURS} hours before its class; refund; ` +
      'membership, credits or the membership itself; complaint; booking_problem, something wrong with a booking; ' +
      'asks_for_person, the member asks to talk to someone; other, anything else, said in detail. member_id is the ' +
      'id find_member returned in this chat, or null when no member has been found: never a guess.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        member_id: {
          type: ['string', 'null'],
          description: 'The member id find_member returned in this chat, or null if no member was found: never a guess.',
        },
        category: { type: 'string', enum: [...CATEGORIES], description: 'What the hand-off is about.' },
        detail: { type: 'string', description: 'What the category does not say; required for other. Empty if nothing.' },
        booking_id: {
          type: ['string', 'null'],
          description: "The booking it is about, from find_member's bookings, or null. Needed for late_cancellation and booking_problem.",
        },
        what_to_do: { type: 'string', description: 'What the person at the front desk should do, in one sentence.' },
        reason: { type: 'string', description: 'What the member needs, in one sentence, for the person taking over.' },
      },
      required: ['member_id', 'category', 'detail', 'booking_id', 'what_to_do', 'reason'],
      additionalProperties: false,
    },
  },
]

/** What the code knows about one chat: the member find_member matched first. The chat stays with that member. */
export interface Chat {
  memberId?: string
  /** What this chat has handed to the front desk, as category and booking, so a hand-off makes one ticket (step 21). */
  handedOff?: string[]
  /**
   * The member's facts as the SDK agent's hook last gave them to Claude, for each context that has seen them: 'main'
   * for the chat itself, and a subagent's agent_id for each subagent, which starts with a context of its own.
   */
  factsSent?: Record<string, string>
}

/**
 * The facts about the chat's member that must not drift, as the studio's records have them now: who they are, their
 * class credits and their bookings. Nothing until find_member has matched a member.
 */
export function memberFacts(studio: Studio, chat: Chat): string | undefined {
  const member = chat.memberId ? studio.member(chat.memberId) : undefined
  if (!member) return undefined
  const bookings = studio.bookingsFor(member.id).map((b) => `${b.id} (class ${b.classId})`)
  // From step 27, the classes they wait for, only when there are some: the facts before it read as they did.
  const waiting = studio.waitingFor(member.id).map((classId) => `${classId} (number ${studio.waitlist(classId).indexOf(member.id) + 1})`)
  return [
    `The studio's records for the member in this chat, as they stand now: ${member.name}, ${member.id}, ` +
      `${member.credits} class credits, ${bookings.length ? `bookings ${bookings.join(', ')}` : 'no bookings'}` +
      `${waiting.length ? `, waiting for ${waiting.join(', ')}` : ''}.`,
    'These replace anything said earlier in the chat about this member.',
  ].join(' ')
}

/** A tool call the agent's own rules refuse, whatever Claude asks: acting for a member other than the chat's own. */
export class NotAllowedError extends Error {}

/** A hand-off the agent's own rules refuse, for a field Claude can correct from the chat and send again (step 21). */
export class TicketError extends Error {}

/** Inputs that fit the schema but not the tool's rule, which Claude can correct and send again (step 22). */
export class InputError extends Error {}

/** What a tool sends back to Claude: what it found, or why it failed, marked as an error. */
export interface ToolOutcome {
  content: string
  is_error?: boolean
  /**
   * From step 21, on a failure: whether sending the call again can work, for code to read without parsing the words.
   * The content says the same in its last line, for Claude.
   */
  tryAgain?: boolean
}

/**
 * Runs the tool Claude asked for. A failure is marked is_error and says what kind it is, so Claude can act on it:
 * try again when the back office didn't answer, explain when the studio refused. Finding nothing is not a failure.
 * With byHooks, the tool leaves step 9's late cancellations and step 10's trim to the SDK agent's hooks.
 */
export async function runTool(studio: Studio, chat: Chat, name: string, input: unknown, byHooks = false): Promise<ToolOutcome> {
  const args = input as Record<string, string>
  try {
    return { content: describe(name, args, await run(studio, chat, name, args, byHooks)) }
  } catch (error) {
    // Each failure starts with its kind, as since step 5; from step 21 a last line also says whether to try again.
    const failed = (content: string, tryAgain: boolean): ToolOutcome => ({
      is_error: true,
      content: `${content}\nTry again: ${tryAgain ? 'yes' : 'no'}.`,
      tryAgain,
    })
    if (error instanceof TicketError) return failed(`Ticket refused: ${error.message}`, true)
    if (error instanceof InputError) return failed(`Wrong input: ${error.message}`, true)
    if (error instanceof NotAllowedError) return failed(`Not allowed: ${error.message}`, false)
    if (error instanceof StudioUnavailableError) {
      return failed(`Temporary failure: ${error.message} Trying again in a moment may work.`, true)
    }
    if (error instanceof StudioError) {
      return failed(`Refused by the studio: ${error.message} Trying again will not change this.`, false)
    }
    return failed(`Failed: ${(error as Error).message}`, false)
  }
}

/** A result as text for Claude. An empty result is said in words: the tool found nothing, it did not fail. */
function describe(name: string, input: Record<string, string>, result: unknown) {
  if (name === 'search_classes' && Array.isArray(result) && result.length === 0) {
    return `No ${input.class_type === 'any' ? '' : `${input.class_type} `}classes on ${input.date}.`
  }
  if (name === 'find_member' && result === null) return `No member has the email ${input.email}.`
  return typeof result === 'string' ? result : JSON.stringify(result)
}

/**
 * A class as Claude sees it: only the fields a booking uses. Its date is the one Claude searched for, and its length,
 * room, level, equipment and notes stay in the studio, so every search sends fewer tokens and gives Claude less to mix up.
 */
const forClaude = ({ id, type, time, instructor, booked, capacity }: StudioClass) => ({ id, type, time, instructor, booked, capacity })

/** The member this chat has matched. Booking and cancelling are refused in code until find_member has found one. */
function matchedMember(chat: Chat) {
  if (!chat.memberId) throw new NotAllowedError("No member has been found in this chat yet. Use find_member with the member's email first.")
  return chat.memberId
}

/**
 * Step 9's rule: a booking of the chat's member whose class is less than LATE_CANCELLATION_HOURS away is a person's
 * decision. It is handed to the front desk, and the reason it can't be cancelled here is returned; nothing when it can be.
 */
export function lateCancellation(studio: Studio, chat: Chat, bookingId: string): string | undefined {
  const booking = chat.memberId ? studio.bookingsFor(chat.memberId).find((b) => b.id === bookingId) : undefined
  if (!booking) return undefined // Not the member's booking: the tool itself refuses it.
  const hours = studio.hoursUntil(booking.classId)
  if (hours >= LATE_CANCELLATION_HOURS) return undefined
  const reason = `Late cancellation: ${chat.memberId} asks to cancel ${booking.id}, ${booking.classId}, ${Math.floor(hours)} hours away.`
  handOff(studio, chat, reason, {
    member_id: chat.memberId!,
    category: 'late_cancellation',
    detail: `${Math.floor(hours)} hours before the class.`,
    booking_id: booking.id,
    what_to_do: `Decide whether to cancel ${booking.id} this close to the class, and tell the member.`,
    reason,
  })
  return (
    `${booking.classId} is less than ${LATE_CANCELLATION_HOURS} hours away, so ${booking.id} can't be cancelled here. ` +
    'It has been passed to the front desk, who will decide and get back to the member.'
  )
}

async function run(studio: Studio, chat: Chat, name: string, input: Record<string, string>, byHooks: boolean) {
  switch (name) {
    case 'search_classes': {
      const classes = studio.searchClasses(input.date, input.class_type as ClassType | 'any')
      return byHooks ? classes : classes.map(forClaude)
    }
    case 'find_member': {
      // Step 22: exactly one of email or name. A name gives only a count, and never sets the chat's member.
      if ((input.email === undefined) === (input.name === undefined)) throw new InputError('send find_member exactly one of email or name.')
      if (input.name !== undefined) return namedCount(studio, input.name)
      const member = studio.findMember(input.email)
      if (member && chat.memberId && member.id !== chat.memberId) {
        throw new NotAllowedError(`This chat is with ${chat.memberId}. Another member can't be looked up in it.`)
      }
      if (member) chat.memberId = member.id
      return member ? { member, bookings: studio.bookingsFor(member.id) } : null
    }
    case 'book_class': {
      const memberId = matchedMember(chat)
      if (input.member_id !== memberId) throw new NotAllowedError(`Only the member found in this chat, ${memberId}, can be booked.`)
      return studio.bookClass(memberId, input.class_id)
    }
    case 'join_waitlist': {
      // Step 8's rule, as for booking: only the member this chat found, and only once it has found one.
      const memberId = matchedMember(chat)
      if (input.member_id !== memberId) throw new NotAllowedError(`Only the member found in this chat, ${memberId}, can join a waitlist.`)
      const place = studio.joinWaitlist(memberId, input.class_id)
      return (
        `${memberId} is number ${place} on the waitlist for ${input.class_id}. No credit is used now. When a place frees ` +
        'up, the first member waiting who has a class credit is booked into it at once.'
      )
    }
    case 'cancel_booking': {
      const memberId = matchedMember(chat)
      const booking = studio.bookingsFor(memberId).find((b) => b.id === input.booking_id)
      if (!booking) {
        throw new NotAllowedError(`${input.booking_id} is not one of the bookings of ${memberId}, the member found in this chat.`)
      }
      // Too close to the class: the code refuses, whatever Claude asks, and hands the booking to a person.
      const late = byHooks ? undefined : lateCancellation(studio, chat, booking.id)
      if (late) throw new NotAllowedError(late)
      return studio.cancelBooking(booking.id)
    }
    case 'hand_off': {
      const ticket = validateHandOff(studio, chat, input as unknown as Ticket)
      return handOff(studio, chat, ticket.reason, ticket) ? 'The front desk will take over this chat.' : 'This is already with the front desk.'
    }
    default:
      throw new Error(`There is no tool called ${name}.`)
  }
}

/**
 * Step 21: a hand-off's ticket checked against the chat and the studio's records. Strict tool use makes the shape
 * right (every field, a category from the list, a string or null); only this checks the values are true. Each failure
 * names the field and what to send instead. Returns the ticket, its category in lower case.
 */
export function validateHandOff(studio: Studio, chat: Chat, input: Ticket): Ticket {
  // Anthropic's docs: an enum value may come back in another capitalization.
  const category = String(input.category).toLowerCase() as Category
  if (!CATEGORIES.includes(category)) throw new TicketError(`category ${input.category} is not one of ${CATEGORIES.join(', ')}.`)
  const ticket = { ...input, category }
  const { member_id, booking_id } = ticket
  if (member_id !== null) {
    if (!chat.memberId) {
      throw new TicketError(
        "No member has been found in this chat, so member_id must be null. Ask for the member's email if the front desk needs it.",
      )
    }
    if (!studio.member(member_id)) throw new TicketError(`member_id ${member_id} is not a member. Send ${chat.memberId}, the member found in this chat.`)
    if (member_id !== chat.memberId) throw new TicketError(`member_id ${member_id} is not the member found in this chat. Send ${chat.memberId}.`)
  }
  if (booking_id !== null) {
    if (member_id === null) throw new TicketError('booking_id needs a member_id: a booking can only be passed on with its member. Send booking_id null.')
    const booking = studio.bookingsFor(member_id).find((b) => b.id === booking_id)
    if (!booking) throw new TicketError(`booking_id ${booking_id} is not one of ${member_id}'s bookings. Send one from find_member's bookings, or null.`)
  }
  if ((category === 'late_cancellation' || category === 'booking_problem') && booking_id === null) {
    throw new TicketError(`category ${category} needs the booking_id of the booking it is about, from find_member's bookings.`)
  }
  if (category === 'other' && !ticket.detail.trim()) throw new TicketError('category other needs a detail saying what the member needs.')
  if (category === 'late_cancellation') {
    const booking = studio.bookingsFor(member_id!).find((b) => b.id === booking_id)!
    const hours = studio.hoursUntil(booking.classId)
    if (hours >= LATE_CANCELLATION_HOURS) {
      throw new TicketError(
        `${booking_id}'s class is ${Math.floor(hours)} hours away, so it is not a late cancellation: cancel_booking can cancel it.`,
      )
    }
  }
  return ticket
}

/**
 * Hands the chat to the front desk with its ticket, once: a second hand-off of the same category and booking in this
 * chat, such as Claude's own after the code's late cancellation, writes no second ticket. Says whether it wrote one.
 */
export function handOff(studio: Studio, chat: Chat, reason: string, ticket: Ticket): boolean {
  // An other ticket is told apart by its detail too: two different things the tools can't do are two tickets.
  const key = `${ticket.category}:${ticket.booking_id}${ticket.category === 'other' ? `:${ticket.detail}` : ''}`
  if (chat.handedOff?.includes(key)) return false
  chat.handedOff = [...(chat.handedOff ?? []), key]
  studio.handOff(reason, ticket)
  return true
}

/**
 * What a lookup by name says. Never an id or an email. Step 22's test fixes the words for one member and for two, so
 * those still give the count; every other count, none included, gets the same words, so a name nobody has looks like
 * a name many have, and the lookup doesn't say who isn't a member (the fixes after step 22).
 */
export const NAME_NOT_ENOUGH = "A name doesn't say who a member is. Ask for the member's email."

function namedCount(studio: Studio, name: string) {
  const count = studio.membersNamed(name)
  if (count !== 1 && count !== 2) return NAME_NOT_ENOUGH
  if (count === 1) return `One member is named ${name}. Ask for their email to confirm it's them.`
  return `Two members are named ${name}. Ask for the member's email.`
}

/** Each tool's inputs for the Claude Agent SDK, which takes them as Zod fields: the same fields as the schemas above. */
const fields = {
  search_classes: { date: z.iso.date(), class_type: z.enum([...CLASS_TYPES, 'any']) },
  find_member: { email: z.email().optional(), name: z.string().optional() },
  book_class: { member_id: z.string(), class_id: z.string() },
  join_waitlist: { member_id: z.string(), class_id: z.string() },
  cancel_booking: { booking_id: z.string() },
  hand_off: {
    member_id: z.string().nullable(),
    category: z.enum(CATEGORIES),
    detail: z.string(),
    booking_id: z.string().nullable(),
    what_to_do: z.string(),
    reason: z.string(),
  },
}

/**
 * The same six tools as an MCP server inside the program, for the Claude Agent SDK: each with its name, description
 * and field descriptions from above, each call run by runTool with this chat's rules, all but the two that
 * studioHooks applies. The SDK names them mcp__studio__search_classes and so on.
 */
function studioServer(studio: Studio, chat: Chat) {
  return createSdkMcpServer({
    name: 'studio',
    // Six tools: Claude sees all of them from the start, rather than searching for them first.
    alwaysLoad: true,
    tools: tools.map(({ name, description, input_schema }) => {
      const about = input_schema.properties as Record<string, { description: string }>
      const shape = Object.entries(fields[name as keyof typeof fields]).map(([key, type]) => [key, type.describe(about[key].description)])
      return tool(name, description!, Object.fromEntries(shape), async (input) => {
        const { content, is_error } = await runTool(studio, chat, name, input, true)
        return { content: [{ type: 'text', text: content }], isError: is_error }
      })
    }),
  })
}

type Hooks = Partial<Record<HookEvent, HookCallbackMatcher[]>>

/**
 * The SDK agent's hooks, which Claude Code runs around each call to the studio's tools:
 * - before cancel_booking, step 9's rule denies a late cancellation, so the tool never runs; a hook that fails blocks
 *   the call rather than letting it through;
 * - after search_classes, step 10's trim rewrites the classes to the fields a booking uses before Claude sees them;
 * - after any studio tool, step 11's facts about the member go to Claude with the result, once found and after each
 *   change to them.
 */
function studioHooks(studio: Studio, chat: Chat, coordinator = false): Hooks {
  return {
    PreToolUse: [
      // Step 19: the coordinator talks to the member and delegates. Its subagents inherit the studio's tools from it,
      // so the coordinator can't be left without them in config: this hook refuses them on the chat's own thread
      // (no agent_id), and lets a subagent's call (agent_id set) through. hand_off stays the coordinator's own.
      ...(coordinator
        ? [
            {
              matcher: `mcp__studio__(${COORDINATOR_DENIED.join('|')})`,
              onFailure: 'block' as const,
              hooks: [
                async (input: { agent_id?: string; tool_name?: string }) => {
                  if (input.agent_id) return {}
                  const name = String(input.tool_name).replace(/^mcp__studio__/, '')
                  // Step 27: no helper has join_waitlist, so a waitlist request goes to the front desk.
                  const to = name === 'search_classes' ? 'Give the task to class-finder.' : name === 'join_waitlist' ? 'Pass a waitlist request to the front desk with hand_off.' : 'Give the task to bookings.'
                  const reason = `Not allowed: the booking assistant doesn't call ${name} itself. ${to}`
                  return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } }
                },
              ],
            },
          ]
        : []),
      {
        matcher: 'mcp__studio__cancel_booking',
        onFailure: 'block',
        hooks: [
          async (input) => {
            const { booking_id } = (input as { tool_input: { booking_id: string } }).tool_input
            const late = lateCancellation(studio, chat, booking_id)
            if (!late) return {}
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Not allowed: ${late}` } }
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: 'mcp__studio__search_classes',
        hooks: [
          async (input) => {
            // An MCP tool's result arrives as its content blocks: here one text block, the classes as JSON, or the
            // words for an empty search, which stay as they are.
            const [block] = (input as { tool_response: { type: string; text: string }[] }).tool_response
            let classes: unknown
            try {
              classes = JSON.parse(block.text)
            } catch {
              return {}
            }
            if (!Array.isArray(classes)) return {}
            const text = JSON.stringify(classes.map(forClaude))
            return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: [{ type: 'text', text }] } }
          },
        ],
      },
      {
        matcher: 'mcp__studio__.*',
        hooks: [
          async (input) => {
            let facts: string | undefined
            try {
              facts = memberFacts(studio, chat)
            } catch {
              return {} // The back office did not answer; the facts go with the next result instead.
            }
            // Each context gets the facts once: a subagent (agent_id set) starts fresh, so it has not seen what the
            // chat's own context was given.
            const context = (input as { agent_id?: string }).agent_id ?? 'main'
            chat.factsSent ??= {}
            if (!facts || facts === chat.factsSent[context]) return {}
            chat.factsSent[context] = facts
            return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: facts } }
          },
        ],
      },
    ],
  }
}

/**
 * What the SDK agent passes to query() for the studio: its MCP server and the hooks around its tools, always together.
 * The server leaves step 9's and step 10's rules to the hooks, so on its own it would cancel a class an hour away.
 * With coordinator, the chat's own thread is also refused the four tools its subagents use (step 19) and join_waitlist (step 27).
 */
export function studioOptions(studio: Studio, chat: Chat, { coordinator = false } = {}) {
  return { mcpServers: { studio: studioServer(studio, chat) }, hooks: studioHooks(studio, chat, coordinator) }
}

/**
 * The studio tools the coordinator never calls itself (step 19): the four it hands to its subagents, and from step 27
 * join_waitlist, which no subagent has, so a waitlist request in the team agent goes to the front desk.
 */
export const COORDINATOR_DENIED = ['search_classes', 'find_member', 'book_class', 'cancel_booking', 'join_waitlist']
