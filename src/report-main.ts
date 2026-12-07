// npm run report: the owner's weekly report (step 35), on your API key.
//   --week 2026-11-30    the week, evals/report/week-<week>.json
//   --out reports        where the report is written, <out>/<week>.md and <out>/<week>.json
//   --repeat 3           writes the report that many times, <out>/<week>-<n>.md and .json, and prints the runs' table
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ReportAgent, type ReportRun, ReportWeek, runsTable } from './report.ts'

const { values } = parseArgs({
  options: {
    week: { type: 'string', default: '2026-11-30' },
    out: { type: 'string', default: 'reports' },
    repeat: { type: 'string', default: '1' },
  },
})
const repeat = Number(values.repeat)
if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a whole number from 1.')
const week = ReportWeek.read(join('evals', 'report', `week-${values.week}.json`))
mkdirSync(values.out, { recursive: true })

const runs: ReportRun[] = []
for (let n = 1; n <= repeat; n++) {
  const run = await new ReportAgent(week).write()
  runs.push(run)
  const name = repeat === 1 ? values.week : `${values.week}-${n}`
  writeFileSync(join(values.out, `${name}.md`), run.markdown)
  writeFileSync(join(values.out, `${name}.json`), JSON.stringify(run, null, 2) + '\n')
  console.log(run.markdown)
  const c = run.check
  console.log(
    `${name}: ${c ? `${c.claims} claims, ${c.sourced} sourced, ${c.unsourced} unsourced` : 'no report'}; ` +
      `analysts ${run.spawns.map((s) => `${s.agent} (response ${s.response})`).join(', ') || 'none'}; ` +
      `${run.seconds} s, $${run.costUsd.toFixed(4)}; written to ${join(values.out, `${name}.md`)}`,
  )
}
if (repeat > 1) console.log(`\n${runsTable(runs)}`)
