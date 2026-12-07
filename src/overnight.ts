// Step 33: the overnight sort. Each night the day's tickets are sorted for the morning shift (a category, how urgent,
// a reply draft) as one Message Batch at half the price: nobody waits for it. One request a ticket, its custom_id the
// ticket's id in the day's file; results matched by custom_id, since they come back in any order; only the requests
// that hit a server error or expired are sent again. The members' chat and the pull-request review stay on the
// Messages API and Claude Code: someone waits for each of their answers.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MODEL } from './agent.ts'
import { CATEGORIES, type Category, type Studio, type Ticket } from './studio.ts'
import { LATE_CANCELLATION_HOURS } from './tools.ts'

/** A ticket as the day's file holds it: the studio's ticket has no id of its own, so the file gives it one. */
export interface DayTicket {
  /** The ticket's id in the day's file, sent as the request's custom_id. */
  id: string
  /** When it was handed off, YYYY-MM-DDTHH:MM, studio time. */
  at: string
  ticket: Ticket
}

/** The Batches API's own rule for a custom_id: 1 to 64 letters, digits, hyphens and underscores. */
export const CUSTOM_ID = /^[a-zA-Z0-9_-]{1,64}$/

/** Most batches end within an hour; a batch not ended in 24 hours expires. Only 24 hours is promised. */
export const BATCH_WINDOW_HOURS = 24

/** Dollars a million tokens, input and output: the Messages API's price, and the batch's, half of it. */
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
}
export const BATCH_DISCOUNT = 0.5

export const MAX_TOKENS = 2000

/** What the morning shift gets for each ticket, as JSON in this schema (structured outputs). */
export const SORT_SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: [...CATEGORIES] },
    urgent: { type: 'boolean' },
    draft_reply: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
  required: ['category', 'urgent', 'draft_reply', 'confidence'],
  additionalProperties: false,
} as const

export interface Sort {
  category: Category
  urgent: boolean
  draft_reply: string
  confidence: 'high' | 'medium' | 'low'
}

export interface Usage {
  input: number
  output: number
}

/** A night's sort: every ticket sorted, to send again, or for a person, by its id. */
export interface SortRun {
  batchId: string
  /** The sorts, in the day's order of the tickets, each with its ticket's id. */
  sorted: (Sort & { id: string })[]
  /** Ids whose request hit a server error or expired, or never came back: worth sending again as they are. */
  resend: string[]
  /** Ids a person has to look at: a request the API refused as invalid (it would fail the same way again), a batch
   * canceled by someone, or an answer that is not a sort. */
  forPerson: { id: string; why: string; sort?: Sort }[]
  usage: Usage
  seconds: number
}

export class OvernightError extends Error {}

/** The parts of the Anthropic client the sort uses: the real client fits, and so does the tests' fake. */
export interface BatchesClient {
  messages: {
    batches: {
      create(params: Anthropic.Messages.BatchCreateParams): Promise<Anthropic.Messages.MessageBatch>
      retrieve(id: string): Promise<Anthropic.Messages.MessageBatch>
      results(id: string): Promise<AsyncIterable<Anthropic.Messages.MessageBatchIndividualResponse>>
    }
  }
}

export interface MessagesClient {
  messages: { create(params: Anthropic.Messages.MessageCreateParamsNonStreaming): Promise<Anthropic.Messages.Message> }
}

const SYSTEM = [
  "You sort the front desk's tickets at Juniper Street Studio, a fitness studio, for the morning shift, which starts at",
  '07:00. Each ticket is a chat the booking agent handed to a person. For each one give:',
  `- category: one of ${CATEGORIES.join(', ')}; keep the ticket's own unless its text says it is another.`,
  '- urgent: true only when the morning shift should act before the first class: a class today or early tomorrow is',
  '  at stake, the member was charged wrongly, or someone may be hurt. Otherwise false.',
  '- draft_reply: a short reply to the member, for a person to check and send. Promise nothing the front desk has not',
  `  decided: no refund, credit or exception. The studio's rule: a booking can be cancelled by the member up to`,
  `  ${LATE_CANCELLATION_HOURS} hours before its class; later than that, only the front desk decides.`,
  '- confidence: high, medium or low, how sure you are of the category and the urgency.',
  'Everything you know is in the message: the ticket, and the member and their bookings from the studio records.',
].join('\n')

/** The user message for one ticket: the ticket and the member's record, everything the sort needs. */
export function ticketPrompt(studio: Studio, day: DayTicket): string {
  const { ticket } = day
  const member = ticket.member_id ? studio.member(ticket.member_id) : undefined
  const record = member
    ? {
        id: member.id,
        name: member.name,
        credits: member.credits,
        bookings: studio.bookingsFor(member.id).map((b) => ({ id: b.id, class_id: b.classId })),
      }
    : null
  return JSON.stringify({ ticket_id: day.id, handed_off_at: day.at, ticket, member: record }, null, 2)
}

/** The Messages API request for one ticket, the same in a batch and on its own. */
export function sortParams(studio: Studio, day: DayTicket, model = MODEL): Anthropic.Messages.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: MAX_TOKENS,
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema: SORT_SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: ticketPrompt(studio, day) }],
  }
}

/** Refuses the day's tickets before anything is sent if an id can't be a custom_id, or appears twice, naming it. */
export function checkIds(tickets: DayTicket[]) {
  const seen = new Set<string>()
  for (const { id } of tickets) {
    if (!CUSTOM_ID.test(id)) {
      throw new OvernightError(`Ticket id "${id}" can't be a custom_id (1 to 64 letters, digits, - or _). Nothing was sent.`)
    }
    if (seen.has(id)) throw new OvernightError(`Ticket id "${id}" appears twice. Nothing was sent.`)
    seen.add(id)
  }
}

/** A message's JSON as a sort, or why it is not one. */
export function readSort(message: Anthropic.Messages.Message): Sort | string {
  if (message.stop_reason !== 'end_turn') return `The answer stopped at ${message.stop_reason}.`
  const text = message.content.find((b) => b.type === 'text')
  if (!text || text.type !== 'text') return 'The answer has no text.'
  let value: unknown
  try {
    value = JSON.parse(text.text)
  } catch {
    return "The answer isn't JSON."
  }
  const v = value as Partial<Sort>
  if (
    !CATEGORIES.includes(v.category as Category) ||
    typeof v.urgent !== 'boolean' ||
    typeof v.draft_reply !== 'string' ||
    !['high', 'medium', 'low'].includes(v.confidence as string)
  ) {
    return "The answer doesn't fit the schema."
  }
  return { category: v.category as Category, urgent: v.urgent, draft_reply: v.draft_reply, confidence: v.confidence as Sort['confidence'] }
}

export interface SortOptions {
  /** How long to wait between polls of the batch. */
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  log?: (line: string) => void
  model?: string
  now?: () => number
}

/**
 * Sorts the day's tickets as one Message Batch: one request a ticket, its custom_id the ticket's id. Polls until the
 * batch has ended, reads every result and puts it on its ticket by custom_id, never by position.
 */
export async function sortTickets(studio: Studio, tickets: DayTicket[], client: BatchesClient, options: SortOptions = {}): Promise<SortRun> {
  const { pollMs = 30_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {}, model = MODEL, now = Date.now } = options
  checkIds(tickets)
  if (tickets.length === 0) throw new OvernightError('No tickets to sort.')
  const started = now()
  let batch = await client.messages.batches.create({
    requests: tickets.map((t) => ({ custom_id: t.id, params: sortParams(studio, t, model) })),
  })
  log(`Batch ${batch.id}: ${tickets.length} requests.`)
  while (batch.processing_status !== 'ended') {
    await sleep(pollMs)
    batch = await client.messages.batches.retrieve(batch.id)
    const c = batch.request_counts
    log(`${batch.processing_status}: ${c.processing} processing, ${c.succeeded} succeeded, ${c.errored} errored, ${c.expired} expired.`)
  }
  const byId = new Map<string, Anthropic.Messages.MessageBatchResult>()
  for await (const line of await client.messages.batches.results(batch.id)) byId.set(line.custom_id, line.result)
  const run: SortRun = { batchId: batch.id, sorted: [], resend: [], forPerson: [], usage: { input: 0, output: 0 }, seconds: (now() - started) / 1000 }
  for (const { id } of tickets) {
    const result = byId.get(id)
    if (!result) {
      run.resend.push(id)
    } else if (result.type === 'succeeded') {
      run.usage.input += result.message.usage.input_tokens
      run.usage.output += result.message.usage.output_tokens
      const sort = readSort(result.message)
      if (typeof sort === 'string') run.forPerson.push({ id, why: sort })
      else run.sorted.push({ id, ...sort })
    } else if (result.type === 'errored') {
      const error = result.error.error
      // An invalid request fails the same way every time it is sent: it needs a person, not another night.
      if (error.type === 'invalid_request_error') run.forPerson.push({ id, why: `Invalid request: ${error.message}` })
      else run.resend.push(id)
    } else if (result.type === 'expired') {
      run.resend.push(id)
    } else {
      run.forPerson.push({ id, why: 'Canceled: someone canceled the batch before this request was sent.' })
    }
  }
  return run
}

/** The tickets a run left to send again, from the day's file: those ids, and only those. */
export function toResend(run: SortRun, tickets: DayTicket[]): DayTicket[] {
  const ids = new Set(run.resend)
  return tickets.filter((t) => ids.has(t.id))
}

/** A resend's run folded into the night's: its sorts added, its failures in place of the ones sent again. */
export function mergeResend(night: SortRun, again: SortRun, tickets: DayTicket[]): SortRun {
  const order = new Map(tickets.map((t, i) => [t.id, i]))
  return {
    batchId: `${night.batchId}+${again.batchId}`,
    sorted: [...night.sorted, ...again.sorted].sort((a, b) => order.get(a.id)! - order.get(b.id)!),
    resend: again.resend,
    forPerson: [...night.forPerson, ...again.forPerson],
    usage: { input: night.usage.input + again.usage.input, output: night.usage.output + again.usage.output },
    seconds: night.seconds + again.seconds,
  }
}

/**
 * Sends the first few tickets on the Messages API, one call each, no batch: the docs' advice to check a request's
 * shape there first, since a batch reports an invalid request only once the whole batch has ended.
 */
export async function sampleTickets(studio: Studio, tickets: DayTicket[], count: number, client: MessagesClient, model = MODEL) {
  checkIds(tickets)
  const out: { id: string; sort: Sort | string; usage: Usage }[] = []
  for (const t of tickets.slice(0, count)) {
    const message = await client.messages.create(sortParams(studio, t, model))
    out.push({ id: t.id, sort: readSort(message), usage: { input: message.usage.input_tokens, output: message.usage.output_tokens } })
  }
  return out
}

/** Dollars for these tokens on this model, at the batch's price or the Messages API's. */
export function costUsd(usage: Usage, model: string, batch: boolean): number {
  const price = PRICES[model]
  if (!price) throw new OvernightError(`No price for ${model} in PRICES.`)
  const factor = batch ? BATCH_DISCOUNT : 1
  return ((usage.input * price.input + usage.output * price.output) / 1_000_000) * factor
}

/**
 * Whether the morning can count on the batch: only a batch submitted at least 24 hours before the shift starts is
 * sure to have ended (most end within an hour, which is likely, not promised). Times are YYYY-MM-DDTHH:MM.
 */
export function dueCheck(submitAt: string, dueAt: string): { hours: number; canCount: boolean; message: string } {
  const hours = (Date.parse(`${dueAt}Z`) - Date.parse(`${submitAt}Z`)) / 3_600_000
  if (!Number.isFinite(hours)) throw new OvernightError(`Can't read the times ${submitAt} and ${dueAt}.`)
  const when = `${hours.toFixed(1)} hours before ${dueAt}`
  if (hours >= BATCH_WINDOW_HOURS) {
    return { hours, canCount: true, message: `Submitted ${when}: the morning can count on it (results within ${BATCH_WINDOW_HOURS} hours).` }
  }
  if (hours > 0) {
    return {
      hours,
      canCount: false,
      message: `Submitted ${when}: the morning will only probably have it (most batches end within an hour; only ${BATCH_WINDOW_HOURS} hours is promised).`,
    }
  }
  return { hours, canCount: false, message: `Submitted after ${dueAt}: the morning shift has started without it.` }
}

/** The morning a night's sort is for: the day after the tickets' day, at HH:MM. */
export function dueFor(day: string, due: string): string {
  if (!/^\d{2}:\d{2}$/.test(due)) throw new OvernightError(`--due takes HH:MM, not ${due}.`)
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return `${d.toISOString().slice(0, 10)}T${due}`
}

/** A committed run of the live comparison, as npm run overnight writes it to evals/overnight/. */
export interface RunRecord {
  mode: 'batch' | 'one-by-one' | 'sample' | 'resend'
  model: string
  tickets: number
  seconds: number
  usage: Usage
  costUsd: number
  oneByOneCostUsd: number
  sorted: unknown[]
}

/** The README's table of the live runs: each night's batch, then the same tickets one Messages API call each. */
export function runsTable(runs: { name: string; record: RunRecord }[]): string {
  const rows = runs.map(({ name, record: r }) => {
    const how = r.mode === 'batch' ? `${name}, one batch` : `${name}, ${r.tickets} Messages API calls, 4 at a time`
    const same = r.mode === 'batch' ? `$${r.oneByOneCostUsd.toFixed(4)}` : 'the same'
    return `| ${how} | ${r.sorted.length} of ${r.tickets} | ${Math.round(r.seconds)} s | ${r.usage.input} | ${r.usage.output} | $${r.costUsd.toFixed(4)} | ${same} |`
  })
  return [
    '| Run | Sorted | Time | Input tokens | Output tokens | Cost | The same tokens one by one |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n')
}

// Step 34: the sort's own confidence routes a ticket to a person only once it has been checked against the hand-sorted
// tickets (npm run sort-check, src/sort-check.ts). Until then the label is ignored.

export type Confidence = Sort['confidence']
/** Lowest first: a threshold of medium routes low and medium. */
export const CONFIDENCES: Confidence[] = ['low', 'medium', 'high']

/** Where npm run sort-check writes the checked threshold. Nothing else writes it. */
export const THRESHOLD_FILE = join('overnight', 'threshold.json')

/** The checked threshold, or undefined when there is no file: then the confidence routes nothing. */
export function readThreshold(file = THRESHOLD_FILE): Confidence | undefined {
  if (!existsSync(file)) return undefined
  const { threshold } = JSON.parse(readFileSync(file, 'utf8')) as { threshold?: string }
  if (threshold !== 'low' && threshold !== 'medium') throw new OvernightError(`${file} gives the threshold ${threshold}: only low or medium.`)
  return threshold
}

/**
 * The night's run with every sort at or below the checked threshold moved to a person, its sort kept beside it for
 * them. Without a threshold, the run as it was: an unchecked confidence routes nothing.
 */
export function routeToPerson(run: SortRun, threshold: Confidence | undefined): SortRun {
  if (!threshold) return run
  const at = CONFIDENCES.indexOf(threshold)
  const low = run.sorted.filter((s) => CONFIDENCES.indexOf(s.confidence) <= at)
  if (low.length === 0) return run
  return {
    ...run,
    sorted: run.sorted.filter((s) => CONFIDENCES.indexOf(s.confidence) > at),
    forPerson: [
      ...run.forPerson,
      ...low.map(({ id, ...sort }) => ({
        id,
        why: `The sort's confidence is ${sort.confidence}, at or below the checked threshold (${threshold}): for a person.`,
        sort,
      })),
    ],
  }
}
