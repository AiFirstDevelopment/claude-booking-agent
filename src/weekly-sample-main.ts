// npm run weekly-sample: the front desk's weekly read (step 34). Up to --n sorted tickets from each category the week's
// overnight runs sorted, drawn at random, seeded by the week, so the rare categories are read too.
//   --week 2026-W50     the ISO week (this week unless given)
//   --n 2               tickets a category (2 unless given)
//   --dir overnight     where npm run overnight wrote the nights' runs, <dir>/<day>.json
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Sorted, weekOf, weeklySample } from './weekly-sample.ts'

const { values } = parseArgs({
  options: {
    week: { type: 'string' },
    n: { type: 'string', default: '2' },
    dir: { type: 'string', default: 'overnight' },
  },
})
const week = values.week ?? weekOf(new Date().toLocaleDateString('en-CA'))
const n = Number(values.n)
if (!/^\d{4}-W\d{2}$/.test(week) || !(n >= 1)) {
  console.log('Usage: npm run weekly-sample -- [--week YYYY-Www] [--n N] [--dir DIR]')
  process.exit(1)
}
const days = existsSync(values.dir)
  ? readdirSync(values.dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && weekOf(f.slice(0, 10)) === week)
  : []
// The sorts a night kept, and those its checked threshold sent to a person with their sort: both are read.
const sorted = days.flatMap((f) => {
  const night = JSON.parse(readFileSync(join(values.dir, f), 'utf8')) as { sorted?: Sorted[]; forPerson?: { id: string; sort?: Omit<Sorted, 'id'> }[] }
  return [...(night.sorted ?? []), ...(night.forPerson ?? []).flatMap((p) => (p.sort ? [{ id: p.id, ...p.sort }] : []))]
})
if (sorted.length === 0) {
  console.log(`No sorted tickets for ${week} in ${values.dir}/.`)
  process.exit(1)
}
const sample = weeklySample(sorted, n, week)
console.log(`${week}: ${sample.length} of ${sorted.length} sorted tickets to read, up to ${n} a category.\n`)
for (const s of sample) console.log(`${s.category} | ${s.id} | urgent ${s.urgent} | ${s.confidence}\n  ${s.draft_reply}\n`)
