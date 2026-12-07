// npm run sort-check: is the overnight sort right? (step 34) Scores the recorded sorts of the hand-labelled tickets in
// code, prints a row a category, and decides whether the sort's confidence can route tickets to a person.
//   (no option)          scores every recorded run in evals/sort-check/runs/; no model, no key
//   --run                sorts the labelled tickets as one batch on your key (step 33's sort) and records the run
//   --label night-1      names the recorded run (the time unless given)
//   --threshold          also says what share would go to a person if low (or low and medium) did
//   --labeled FILE       the labelled tickets (evals/sort-check/labeled.json unless given)
//   --runs DIR           where the runs are kept (evals/sort-check/runs unless given)
//   --threshold-file F   where the checked threshold is written (overnight/threshold.json unless given)
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { EFFORT, MODEL } from './agent.ts'
import { costUsd, sortTickets, THRESHOLD_FILE } from './overnight.ts'
import { type CheckRun, checkLabeled, decideThreshold, forSorting, type LabeledTicket, score, scoreTable } from './sort-check.ts'
import { Studio } from './studio.ts'

const { values } = parseArgs({
  options: {
    run: { type: 'boolean', default: false },
    label: { type: 'string' },
    threshold: { type: 'boolean', default: false },
    labeled: { type: 'string', default: join('evals', 'sort-check', 'labeled.json') },
    runs: { type: 'string', default: join('evals', 'sort-check', 'runs') },
    'threshold-file': { type: 'string', default: THRESHOLD_FILE },
  },
})

const fail = (message: string): never => {
  console.log(message)
  process.exit(1)
}

if (!existsSync(values.labeled)) fail(`No labelled tickets: ${values.labeled} doesn't exist.`)
const labeled = JSON.parse(readFileSync(values.labeled, 'utf8')) as LabeledTicket[]
try {
  checkLabeled(labeled)
} catch (error) {
  fail((error as Error).message)
}

if (values.run) {
  if (!process.env.ANTHROPIC_API_KEY) fail('No Anthropic API key. Set it with the command in the README, then run npm run sort-check -- --run again.')
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  // A studio with no chats of its own, so every run sees the same member records.
  const studio = new Studio(`${labeled.at(-1)!.at.slice(0, 10)}T22:00`)
  const name = values.label ?? new Date().toISOString().slice(0, 16).replace(/[-:]/g, '')
  // Only the day file's fields are sent: never the label.
  const tickets = forSorting(labeled)
  const run = await sortTickets(studio, tickets, new Anthropic(), { log: (line) => console.log(line) })
  mkdirSync(values.runs, { recursive: true })
  const path = join(values.runs, `${name}.json`)
  const record = {
    name,
    model: MODEL,
    effort: EFFORT,
    tickets: tickets.length,
    batchId: run.batchId,
    seconds: run.seconds,
    usage: run.usage,
    costUsd: Math.round(costUsd(run.usage, MODEL, true) * 10000) / 10000,
    sorted: run.sorted,
    resend: run.resend,
    forPerson: run.forPerson,
  }
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  console.log(`${run.sorted.length} of ${tickets.length} sorted in ${run.seconds.toFixed(0)} s: $${record.costUsd.toFixed(4)}. Written to ${path}.`)
}

const files = existsSync(values.runs) ? readdirSync(values.runs).filter((f) => f.endsWith('.json')).sort() : []
if (files.length === 0) fail(`No recorded sorts in ${values.runs}/: run npm run sort-check -- --run first.`)
const runs: CheckRun[] = files.map((f) => {
  const r = JSON.parse(readFileSync(join(values.runs, f), 'utf8')) as CheckRun
  return { name: f.replace(/\.json$/, ''), sorted: r.sorted }
})
const s = score(labeled, runs)
console.log(`${labeled.length} hand-sorted tickets, ${runs.length} runs (${runs.map((r) => r.name).join(', ')}).\n`)
console.log(scoreTable(s, { threshold: values.threshold }))

const decision = decideThreshold(s)
console.log(`\n${decision.why}`)
const file = values['threshold-file']
if (decision.threshold) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ threshold: decision.threshold, why: decision.why, runs: runs.map((r) => r.name) }, null, 2)}\n`)
  console.log(`Written to ${file}: the overnight sort sends ${decision.threshold} and below to a person.`)
} else if (existsSync(file)) {
  rmSync(file)
  console.log(`Removed ${file}: the overnight sort's confidence routes nothing.`)
}
