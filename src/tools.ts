// The tools Claude can ask the agent to run, and the code that runs them.
import type Anthropic from '@anthropic-ai/sdk'
import { CLASS_TYPES, type ClassType, Studio, StudioError, StudioUnavailableError } from './studio.ts'

export const tools: Anthropic.Tool[] = [
  // search_classes and find_member start with one-line descriptions; step 6 shows what full ones change.
  {
    name: 'search_classes',
    description: 'Searches the class schedule.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string' },
        class_type: { type: 'string', enum: [...CLASS_TYPES, 'any'] },
      },
      required: ['date', 'class_type'],
    },
  },
  {
    name: 'find_member',
    description: 'Finds a member.',
    input_schema: {
      type: 'object',
      properties: { email: { type: 'string' } },
      required: ['email'],
    },
  },
  {
    name: 'book_class',
    description:
      'Books one member into one class, using one of their class credits. It refuses a full class, a member with ' +
      'no credits, or a class the member is already booked into, and says which. Take the member id from ' +
      'find_member and the class id from search_classes; never guess either.',
    input_schema: {
      type: 'object',
      properties: {
        member_id: { type: 'string', description: 'The member id from find_member, such as m-101.' },
        class_id: { type: 'string', description: 'The class id from search_classes, such as c-2026-12-07-0700.' },
      },
      required: ['member_id', 'class_id'],
    },
  },
  {
    name: 'cancel_booking',
    description:
      "Cancels one booking and gives the member's class credit back. Take the booking id from find_member's " +
      'bookings. Confirm with the member which class they mean before cancelling.',
    input_schema: {
      type: 'object',
      properties: { booking_id: { type: 'string', description: 'The booking id from find_member, such as b-1.' } },
      required: ['booking_id'],
    },
  },
  {
    name: 'hand_off',
    description:
      'Hands the chat to a person at the front desk. Use it when the member asks for a person, or asks for ' +
      'something these tools cannot do, such as a refund, a membership change or a complaint. The member is told ' +
      'someone will follow up.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'What the member needs, in one sentence, for the person taking over.' },
      },
      required: ['reason'],
    },
  },
]

/** What a tool sends back to Claude: what it found, or why it failed, marked as an error. */
export interface ToolOutcome {
  content: string
  is_error?: boolean
}

/**
 * Runs the tool Claude asked for. A failure is marked is_error and says what kind it is, so Claude can act on it:
 * try again when the back office didn't answer, explain when the studio refused. Finding nothing is not a failure.
 */
export async function runTool(studio: Studio, name: string, input: unknown): Promise<ToolOutcome> {
  const args = input as Record<string, string>
  try {
    return { content: describe(name, args, await run(studio, name, args)) }
  } catch (error) {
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

async function run(studio: Studio, name: string, input: Record<string, string>) {
  switch (name) {
    case 'search_classes':
      return studio.searchClasses(input.date, input.class_type as ClassType | 'any')
    case 'find_member': {
      const member = studio.findMember(input.email)
      return member ? { member, bookings: studio.bookingsFor(member.id) } : null
    }
    case 'book_class':
      return studio.bookClass(input.member_id, input.class_id)
    case 'cancel_booking':
      return studio.cancelBooking(input.booking_id)
    case 'hand_off':
      studio.handOff(input.reason)
      return 'The front desk will take over this chat.'
    default:
      throw new Error(`There is no tool called ${name}.`)
  }
}
