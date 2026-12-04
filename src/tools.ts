// The tools Claude can ask the agent to run, and the code that runs them.
import type Anthropic from '@anthropic-ai/sdk'
import { CLASS_TYPES, type ClassType, Studio } from './studio.ts'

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

/** Runs the tool Claude asked for and returns what it found, as text for Claude to read. */
export async function runTool(studio: Studio, name: string, input: unknown): Promise<string> {
  try {
    return JSON.stringify(await run(studio, name, input as Record<string, string>))
  } catch (error) {
    return `Error: ${(error as Error).message}`
  }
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
