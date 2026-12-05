// npm run eval: runs every case of the live eval on your API key and writes the results to evals/.
// npm run eval -- --repeat 3 runs each case three times; --case late-cancel runs one case.
import { mkdirSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { EFFORT, MODEL } from './agent.ts'
import { CASES, type CaseResult, EVAL_NOW, runCase } from './eval.ts'

if (!process.env.ANTHROPIC_API_KEY) {
  console.log('No Anthropic API key. Set it with the command in the README, then run npm run eval again.')
  process.exit(1)
}
const { values } = parseArgs({ options: { repeat: { type: 'string', default: '1' }, case: { type: 'string' } } })
const repeat = Number(values.repeat)
const cases = CASES.filter((c) => !values.case || c.id === values.case)
if (!(repeat >= 1) || cases.length === 0) {
  console.log(`Usage: npm run eval -- [--repeat N] [--case ${CASES.map((c) => c.id).join('|')}]`)
  process.exit(1)
}

/** At most this many chats at a time, each its own Claude Code process. */
const AT_ONCE = 4
const jobs = cases.flatMap((c) => Array.from({ length: repeat }, (_, i) => ({ c, run: i + 1 })))
const results: (CaseResult & { run: number })[] = []
let next = 0
const worker = async () => {
  while (next < jobs.length) {
    const { c, run } = jobs[next++]
    let result: CaseResult
    try {
      result = await runCase(c)
    } catch (error) {
      // A chat that failed to run counts as a failure, with the error as its reason.
      result = { id: c.id, passed: false, failures: [`The chat failed: ${(error as Error).message}`], replies: [], calls: [], handOffs: [], costUsd: 0 }
    }
    results.push({ ...result, run })
    console.log(`${result.passed ? 'pass' : 'FAIL'}  ${c.id}${result.passed ? '' : `: ${result.failures.join(' ')}`}`)
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, worker))
results.sort((a, b) => cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id) || a.run - b.run)

const sum = (runs: CaseResult[], f: (r: CaseResult) => number) => runs.reduce((n, r) => n + f(r), 0)
const calls = (r: CaseResult) => r.calls.length
const refused = (r: CaseResult) => r.calls.filter((c) => c.refused).length
const handOffs = (r: CaseResult) => r.handOffs.length
const totals = {
  chats: results.length,
  passed: results.filter((r) => r.passed).length,
  toolCalls: sum(results, calls),
  refusedCalls: sum(results, refused),
  handOffs: sum(results, handOffs),
  costUsd: Number(sum(results, (r) => r.costUsd).toFixed(4)),
}
const date = new Date().toISOString()
const report = { date, model: MODEL, effort: EFFORT, studioClock: EVAL_NOW, repeat, totals, results }

const rows = cases.map((c) => {
  const runs = results.filter((r) => r.id === c.id)
  const failed = runs.filter((r) => !r.passed).flatMap((r) => r.failures)
  const passed = runs.filter((r) => r.passed).length
  return `| ${c.id} | ${c.rule} | ${passed}/${runs.length} | ${sum(runs, calls)} | ${sum(runs, refused)} | ${sum(runs, handOffs)} | ${failed.join(' ')} |`
})
const markdown = [
  `# Live eval, ${date.slice(0, 10)}`,
  '',
  `${MODEL}, effort ${EFFORT}, studio clock ${EVAL_NOW}, each case run ${repeat} time${repeat === 1 ? '' : 's'}.`,
  `${totals.passed} of ${totals.chats} chats passed. ${totals.toolCalls} tool calls, ${totals.refusedCalls} refused; ` +
    `${totals.handOffs} hand-offs. Cost $${totals.costUsd.toFixed(2)} (Claude Code's estimate).`,
  '',
  '| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Why it failed |',
  '|---|---|---|---|---|---|---|',
  ...rows,
  '',
  `Every reply and tool call is in the JSON file of the same name.`,
  '',
].join('\n')

mkdirSync('evals', { recursive: true })
const name = `evals/${date.slice(0, 16).replace(':', '')}-${MODEL}-${EFFORT}`
writeFileSync(`${name}.json`, `${JSON.stringify(report, null, 2)}\n`)
writeFileSync(`${name}.md`, markdown)
console.log(`\n${totals.passed} of ${totals.chats} chats passed, $${totals.costUsd.toFixed(2)}. Results in ${name}.md and ${name}.json.`)
