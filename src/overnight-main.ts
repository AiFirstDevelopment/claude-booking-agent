// npm run overnight: sorts a day's tickets for the morning shift as one Message Batch (step 33), on your API key.
//   --day 2026-12-07     the day's tickets, evals/tickets/<day>.json (the latest file there unless given)
//   --sample 3           sends the first 3 tickets on the Messages API, one call each, and no batch: check the
//                        request's shape there first, since a batch reports an invalid request only once it has ended
//   --resend             sends again, in a new batch, only the tickets the last run left to resend
//   --one-by-one         sends every ticket on the Messages API instead, to compare the cost
//   --due 07:00          when the morning shift starts, the day after the tickets' day (07:00 unless given)
//   --out overnight      where the run is written, <out>/<day>[-label].json; --label names it
//   --max-usd 2          --one-by-one starts no new call once the calls so far have cost that much
// A sort at or below the threshold npm run sort-check wrote (overnight/threshold.json, step 34) goes to a person.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import Anthropic from '@anthropic-ai/sdk'
import { EFFORT, MODEL } from './agent.ts'
import {
  checkIds,
  costUsd,
  type DayTicket,
  dueCheck,
  dueFor,
  mergeResend,
  readSort,
  readThreshold,
  routeToPerson,
  sampleTickets,
  sortParams,
  type SortRun,
  sortTickets,
  toResend,
  type Usage,
} from './overnight.ts'
import { currentStudio } from './studio-mcp.ts'

const TICKETS = join('evals', 'tickets')

const { values } = parseArgs({
  options: {
    day: { type: 'string' },
    sample: { type: 'string' },
    resend: { type: 'boolean', default: false },
    'one-by-one': { type: 'boolean', default: false },
    due: { type: 'string', default: '07:00' },
    out: { type: 'string', default: 'overnight' },
    label: { type: 'string' },
    'max-usd': { type: 'string' },
  },
})

const usage = 'Usage: npm run overnight -- [--day YYYY-MM-DD] [--sample N | --resend | --one-by-one] [--due HH:MM] [--out DIR] [--label NAME] [--max-usd D]'
const fail = (message: string): never => {
  console.log(message)
  process.exit(1)
}

const days = existsSync(TICKETS) ? readdirSync(TICKETS).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : []
const day = values.day ?? days.at(-1)?.slice(0, 10) ?? fail(`No day's tickets in ${TICKETS}/.`)
const file = join(TICKETS, `${day}.json`)
if (!existsSync(file)) fail(`No tickets for ${day}: ${file} doesn't exist.`)
const tickets = JSON.parse(readFileSync(file, 'utf8')) as DayTicket[]
const modes = [values.sample !== undefined, values.resend, values['one-by-one']].filter(Boolean).length
const sample = values.sample === undefined ? 0 : Number(values.sample)
const maxUsd = values['max-usd'] === undefined ? Infinity : Number(values['max-usd'])
if (modes > 1 || (values.sample !== undefined && !(sample >= 1)) || !(maxUsd > 0)) fail(usage)
try {
  checkIds(tickets)
} catch (error) {
  fail((error as Error).message)
}
if (!process.env.ANTHROPIC_API_KEY) fail('No Anthropic API key. Set it with the command in the README, then run npm run overnight again.')

const client = new Anthropic()
const studio = currentStudio()
const localNow = (d = new Date()) => `${d.toLocaleDateString('en-CA')}T${d.toTimeString().slice(0, 5)}`
const mode = sample ? 'sample' : values.resend ? 'resend' : values['one-by-one'] ? 'one-by-one' : 'batch'
mkdirSync(values.out, { recursive: true })
const outFile = (label?: string) => join(values.out, `${day}${label ? `-${label}` : ''}.json`)
const write = (path: string, record: object) => {
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  console.log(`Written to ${path}.`)
}
const record = (extra: object, used: Usage, batch: boolean) => ({
  day,
  mode,
  model: MODEL,
  effort: EFFORT,
  tickets: tickets.length,
  ...extra,
  usage: used,
  costUsd: round(costUsd(used, MODEL, batch)),
  // What the same tokens cost on the Messages API, one call a ticket.
  oneByOneCostUsd: round(costUsd(used, MODEL, false)),
})
const round = (usd: number) => Math.round(usd * 10000) / 10000

if (mode === 'sample') {
  const results = await sampleTickets(studio, tickets, sample, client)
  for (const r of results) console.log(`${r.id}: ${typeof r.sort === 'string' ? `NOT A SORT: ${r.sort}` : JSON.stringify(r.sort)}`)
  const used = results.reduce((u, r) => ({ input: u.input + r.usage.input, output: u.output + r.usage.output }), { input: 0, output: 0 })
  console.log(`${results.length} Messages API calls, no batch: $${costUsd(used, MODEL, false).toFixed(4)}.`)
  write(outFile(values.label ?? 'sample'), record({ results }, used, false))
} else if (mode === 'one-by-one') {
  const started = Date.now()
  const sorted: object[] = []
  const forPerson: object[] = []
  const used = { input: 0, output: 0 }
  let next = 0
  let skipped = 0
  const worker = async () => {
    while (next < tickets.length) {
      if (costUsd(used, MODEL, false) >= maxUsd) {
        skipped += tickets.length - next
        next = tickets.length
        break
      }
      const t = tickets[next++]
      const message = await client.messages.create(sortParams(studio, t))
      used.input += message.usage.input_tokens
      used.output += message.usage.output_tokens
      const sort = readSort(message)
      if (typeof sort === 'string') forPerson.push({ id: t.id, why: sort })
      else sorted.push({ id: t.id, ...sort })
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  const seconds = (Date.now() - started) / 1000
  console.log(`${tickets.length - skipped} Messages API calls in ${seconds.toFixed(0)} s: $${costUsd(used, MODEL, false).toFixed(4)}.`)
  write(outFile(values.label ?? 'one-by-one'), record({ seconds, skipped, sorted, forPerson }, used, false))
} else {
  // Step 34: the sort's confidence routes tickets to a person only once npm run sort-check has checked it. Read before
  // anything is sent, so a bad file stops the night before the batch is paid for, not after.
  let threshold: ReturnType<typeof readThreshold>
  try {
    threshold = readThreshold()
  } catch (error) {
    fail(`Can't read the checked threshold: ${(error as Error).message}`)
  }
  const submittedAt = localNow()
  const due = dueFor(day, values.due)
  console.log(dueCheck(submittedAt, due).message)
  const log = (line: string) => console.log(line)
  let run: SortRun
  const path = outFile(values.label)
  if (mode === 'resend') {
    if (!existsSync(path)) fail(`No earlier run for ${day}: ${path} doesn't exist.`)
    const night = JSON.parse(readFileSync(path, 'utf8')) as SortRun
    const again = toResend(night, tickets)
    if (again.length === 0) fail('Nothing to send again: every request of the last run was sorted or is for a person.')
    console.log(`Sending ${again.length} again: ${again.map((t) => t.id).join(', ')}.`)
    run = mergeResend(night, await sortTickets(studio, again, client, { log }), tickets)
  } else {
    run = await sortTickets(studio, tickets, client, { log })
  }
  run = routeToPerson(run, threshold)
  console.log(threshold ? `Checked threshold: ${threshold} and below go to a person.` : 'No checked threshold: the confidence routes nothing.')
  console.log(
    `${run.sorted.length} sorted, ${run.resend.length} to send again (--resend), ${run.forPerson.length} for a person, ` +
      `in ${run.seconds.toFixed(0)} s: $${costUsd(run.usage, MODEL, true).toFixed(4)} (one by one: $${costUsd(run.usage, MODEL, false).toFixed(4)}).`,
  )
  for (const p of run.forPerson) console.log(`For a person, ${p.id}: ${p.why}`)
  write(path, { ...record({ submittedAt, due, dueCheck: dueCheck(submittedAt, due) }, run.usage, true), ...run })
}
