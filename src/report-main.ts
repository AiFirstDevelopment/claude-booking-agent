// npm run report: the owner's weekly report (step 35), on your API key.
//   --week 2026-11-30    the week, evals/report/week-<week>.json
//   --out reports        where the report is written, <out>/<week>.md and <out>/<week>.json
//   --repeat 3           writes the report that many times, <out>/<week>-<n>.md and .json, and prints the runs' table
//   --door off           step 37: the door system doesn't answer (its tool fails, as if the door were down);
//                        the files are named <week>-door-off
//   --resume             step 38: take up a run that stopped, from <out>/<name>/manifest.json: only the analysts not
//                        done are started, and the coordinator is given the saved findings
//   Each analyst's findings are saved to <out>/<name>/<agent>.json as they arrive, with manifest.json beside them.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ReportAgent, ResumeRefused, type ReportRun, ReportWeek, RunStore, runsTable, sourcesTable } from './report.ts'

const { values } = parseArgs({
  options: {
    week: { type: 'string', default: '2026-11-30' },
    out: { type: 'string', default: 'reports' },
    repeat: { type: 'string', default: '1' },
    door: { type: 'string', default: 'on' },
    resume: { type: 'boolean', default: false },
  },
})
const repeat = Number(values.repeat)
if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a whole number from 1.')
if (values.door !== 'on' && values.door !== 'off') throw new Error('--door takes on or off.')
const doorOff = values.door === 'off'
mkdirSync(values.out, { recursive: true })

const runs: ReportRun[] = []
for (let n = 1; n <= repeat; n++) {
  const week = ReportWeek.read(join('evals', 'report', `week-${values.week}.json`))
  week.door.available = !doorOff
  const name = `${values.week}${doorOff ? '-door-off' : ''}${repeat === 1 ? '' : `-${n}`}`
  const store = new RunStore(join(values.out, name))
  let run: ReportRun
  try {
    run = await new ReportAgent(week, undefined, undefined, store).write(values.resume)
  } catch (error) {
    if (!(error instanceof ResumeRefused)) throw error
    console.error(error.message)
    process.exit(1)
  }
  if (run.resumed) console.log(`Resumed from ${store.manifestPath}: ${run.resumed.join(', ') || 'no analyst'} read from their files, not started again.`)
  runs.push(run)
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
if (repeat > 1) console.log(`\n${runsTable(runs)}\n\n${sourcesTable(runs)}`)
