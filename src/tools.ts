// The tools Claude can ask the agent to run, and the code that runs them.
import type Anthropic from '@anthropic-ai/sdk'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { CLASS_TYPES, type ClassType, Studio, StudioError, type StudioClass, StudioUnavailableError } from './studio.ts'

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
      'they have booked or how many credits they have. It searches by email only; if the member gives a name, ask ' +
      'for their email.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { email: { type: 'string', format: 'email', description: "The member's email address." } },
      required: ['email'],
      additionalProperties: false,
    },
  },
  {
    name: 'book_class',
    description:
      'Books one member into one class, using one of their class credits. It refuses a full class, a member with ' +
      'no credits, or a class the member is already booked into, and says which. Take the member id from ' +
      'find_member and the class id from search_classes; never guess either.',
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
      'Hands the chat to a person at the front desk. Use it when the member asks for a person, or asks for ' +
      'something these tools cannot do, such as a refund, a membership change or a complaint. The member is told ' +
      'someone will follow up.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'What the member needs, in one sentence, for the person taking over.' },
      },
      required: ['reason'],
      additionalProperties: false,
    },
  },
]

/** What the code knows about one chat: the member find_member matched first. The chat stays with that member. */
export interface Chat {
  memberId?: string
}

/**
 * The facts about the chat's member that must not drift, as the studio's records have them now: who they are, their
 * class credits and their bookings. Nothing until find_member has matched a member.
 */
export function memberFacts(studio: Studio, chat: Chat): string | undefined {
  const member = chat.memberId ? studio.member(chat.memberId) : undefined
  if (!member) return undefined
  const bookings = studio.bookingsFor(member.id).map((b) => `${b.id} (class ${b.classId})`)
  return [
    `The studio's records for the member in this chat, as they stand now: ${member.name}, ${member.id}, ` +
      `${member.credits} class credits, ${bookings.length ? `bookings ${bookings.join(', ')}` : 'no bookings'}.`,
    'These replace anything said earlier in the chat about this member.',
  ].join(' ')
}

/** A tool call the agent's own rules refuse, whatever Claude asks: acting for a member other than the chat's own. */
export class NotAllowedError extends Error {}

/** What a tool sends back to Claude: what it found, or why it failed, marked as an error. */
export interface ToolOutcome {
  content: string
  is_error?: boolean
}

/**
 * Runs the tool Claude asked for. A failure is marked is_error and says what kind it is, so Claude can act on it:
 * try again when the back office didn't answer, explain when the studio refused. Finding nothing is not a failure.
 */
export async function runTool(studio: Studio, chat: Chat, name: string, input: unknown): Promise<ToolOutcome> {
  const args = input as Record<string, string>
  try {
    return { content: describe(name, args, await run(studio, chat, name, args)) }
  } catch (error) {
    if (error instanceof NotAllowedError) return { is_error: true, content: `Not allowed: ${error.message}` }
    if (error instanceof StudioUnavailableError) {
      return { is_error: true, content: `Temporary failure: ${error.message} Trying again in a moment may work.` }
    }
    if (error instanceof StudioError) {
      return { is_error: true, content: `Refused by the studio: ${error.message} Trying again will not change this.` }
    }
    return { is_error: true, content: `Failed: ${(error as Error).message}` }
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

async function run(studio: Studio, chat: Chat, name: string, input: Record<string, string>) {
  switch (name) {
    case 'search_classes':
      return studio.searchClasses(input.date, input.class_type as ClassType | 'any').map(forClaude)
    case 'find_member': {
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
    case 'cancel_booking': {
      const memberId = matchedMember(chat)
      const booking = studio.bookingsFor(memberId).find((b) => b.id === input.booking_id)
      if (!booking) {
        throw new NotAllowedError(`${input.booking_id} is not one of the bookings of ${memberId}, the member found in this chat.`)
      }
      // Too close to the class: the code refuses, whatever Claude asks, and hands the booking to a person.
      const hours = studio.hoursUntil(booking.classId)
      if (hours < LATE_CANCELLATION_HOURS) {
        studio.handOff(`Late cancellation: ${memberId} asks to cancel ${booking.id}, ${booking.classId}, ${Math.floor(hours)} hours away.`)
        throw new NotAllowedError(
          `${booking.classId} is less than ${LATE_CANCELLATION_HOURS} hours away, so ${booking.id} can't be cancelled here. ` +
            'It has been passed to the front desk, who will decide and get back to the member.',
        )
      }
      return studio.cancelBooking(booking.id)
    }
    case 'hand_off':
      studio.handOff(input.reason)
      return 'The front desk will take over this chat.'
    default:
      throw new Error(`There is no tool called ${name}.`)
  }
}

/** Each tool's inputs for the Claude Agent SDK, which takes them as Zod fields: the same fields as the schemas above. */
const fields = {
  search_classes: { date: z.iso.date(), class_type: z.enum([...CLASS_TYPES, 'any']) },
  find_member: { email: z.email() },
  book_class: { member_id: z.string(), class_id: z.string() },
  cancel_booking: { booking_id: z.string() },
  hand_off: { reason: z.string() },
}

/**
 * The same five tools as an MCP server inside the program, for the Claude Agent SDK: each with its name, description
 * and field descriptions from above, each call run by runTool with this chat's rules. The SDK names them
 * mcp__studio__search_classes and so on.
 */
export function studioServer(studio: Studio, chat: Chat) {
  return createSdkMcpServer({
    name: 'studio',
    // Five tools: Claude sees all of them from the start, rather than searching for them first.
    alwaysLoad: true,
    tools: tools.map(({ name, description, input_schema }) => {
      const about = input_schema.properties as Record<string, { description: string }>
      const shape = Object.entries(fields[name as keyof typeof fields]).map(([key, type]) => [key, type.describe(about[key].description)])
      return tool(name, description!, Object.fromEntries(shape), async (input) => {
        const { content, is_error } = await runTool(studio, chat, name, input)
        return { content: [{ type: 'text', text: content }], isError: is_error }
      })
    }),
  })
}
