// npm run eval: runs every case of the live eval on your API key and writes the results to evals/.
// npm run eval -- --repeat 3 runs each case three times; --case late-cancel runs one case (or several, by commas).
// --agent team runs the chats through step 19's coordinator and its subagents. --max-usd 5 starts no new chat once the
// chats so far have cost that much. --prompt plain|rules|guided picks step 22's system prompt (guided unless given).
import { mkdirSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { EFFORT, MODEL, PROMPTS, type PromptKind } from './agent.ts'
import { type AgentKind, CASES, type CaseResult, EVAL_NOW, runCase } from './eval.ts'

if (!process.env.ANTHROPIC_API_KEY) {
  console.log('No Anthropic API key. Set it with the command in the README, then run npm run eval again.')
  process.exit(1)
}
const { values } = parseArgs({
  options: {
    repeat: { type: 'string', default: '1' },
    case: { type: 'string' },
    agent: { type: 'string', default: 'single' },
    'max-usd': { type: 'string' },
    prompt: { type: 'string', default: 'guided' },
  },
})
const repeat = Number(values.repeat)
const wanted = values.case?.split(',')
const cases = CASES.filter((c) => !wanted || wanted.includes(c.id))
const agent = values.agent as AgentKind
const maxUsd = values['max-usd'] === undefined ? Infinity : Number(values['max-usd'])
const prompt = values.prompt as PromptKind
if (!(repeat >= 1) || cases.length === 0 || (wanted && cases.length !== wanted.length) || !['single', 'team'].includes(agent) || !(maxUsd > 0) || !PROMPTS.includes(prompt)) {
  console.log(`Usage: npm run eval -- [--repeat N] [--agent single|team] [--max-usd D] [--prompt ${PROMPTS.join('|')}] [--case ${CASES.map((c) => c.id).join('|')}[,...]]`)
  process.exit(1)
}

/** At most this many chats at a time, each its own Claude Code process. */
const AT_ONCE = 4
const jobs = cases.flatMap((c) => Array.from({ length: repeat }, (_, i) => ({ c, run: i + 1 })))
const results: (CaseResult & { run: number })[] = []
let next = 0
let spent = 0
let stopped = 0
const worker = async () => {
  while (next < jobs.length) {
    if (spent >= maxUsd) {
      // Past the cap: the chats not yet started are left out, and the report says how many.
      stopped += jobs.length - next
      next = jobs.length
      break
    }
    const { c, run } = jobs[next++]
    let result: CaseResult
    try {
      result = await runCase(c, undefined, { agent, prompt })
    } catch (error) {
      // A chat that failed to run counts as a failure, with the error as its reason.
      result = { id: c.id, passed: false, failures: [`The chat failed: ${(error as Error).message}`], replies: [], calls: [], handOffs: [], costUsd: 0, agent }
    }
    spent += result.costUsd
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
const spawns = (r: CaseResult) => r.spawns?.length ?? 0
const seconds = (r: CaseResult) => (r.seconds ?? []).reduce((n, x) => n + x, 0)
const replies = (r: CaseResult) => r.seconds?.length ?? 0
const totals = {
  chats: results.length,
  notRun: stopped,
  passed: results.filter((r) => r.passed).length,
  toolCalls: sum(results, calls),
  refusedCalls: sum(results, refused),
  handOffs: sum(results, handOffs),
  costUsd: Number(sum(results, (r) => r.costUsd).toFixed(4)),
  subagentSpawns: sum(results, spawns),
  secondsPerReply: Number((sum(results, seconds) / Math.max(1, sum(results, replies))).toFixed(1)),
  ticketCases: results.filter((r) => CASES.find((c) => c.id === r.id)?.ticket).length,
  ticketsRight: results.filter((r) => CASES.find((c) => c.id === r.id)?.ticket && !r.failures.some((f) => f.startsWith('No ticket'))).length,
  // hand_off calls the ticket's checks refused, and how many of those chats went on to a hand_off that passed.
  handOffRefused: sum(results, (r) => r.calls.filter((c) => c.name === 'hand_off' && c.refused).length),
  handOffRetriedAndPassed: results.filter((r) => {
    const i = r.calls.findIndex((c) => c.name === 'hand_off' && c.refused)
    return i >= 0 && r.calls.slice(i + 1).some((c) => c.name === 'hand_off' && !c.refused)
  }).length,
  subagentModels: [...new Set(results.flatMap((r) => (r.spawns ?? []).map((x) => x.model ?? 'unknown')))],
}
const date = new Date().toISOString()
const report = { date, agent, prompt, model: MODEL, effort: EFFORT, studioClock: EVAL_NOW, repeat, totals, results }

const rows = cases.map((c) => {
  const runs = results.filter((r) => r.id === c.id)
  const failed = runs.filter((r) => !r.passed).flatMap((r) => r.failures)
  const passed = runs.filter((r) => r.passed).length
  const each = (f: (r: CaseResult) => number, digits: number) => (runs.length ? (sum(runs, f) / runs.length).toFixed(digits) : '-')
  return (
    `| ${c.id} | ${c.rule} | ${passed}/${runs.length} | ${sum(runs, calls)} | ${sum(runs, refused)} | ${sum(runs, handOffs)} | ` +
    `${sum(runs, spawns)} | ${each(seconds, 0)} | $${each((r) => r.costUsd, 3)} | ${failed.join(' ')} |`
  )
})
const markdown = [
  `# Live eval, ${date.slice(0, 10)}`,
  '',
  `${agent === 'team' ? 'The coordinator and its subagents' : `The single agent, the ${prompt} system prompt`}, ${MODEL}, effort ${EFFORT}, studio clock ` +
    `${EVAL_NOW}, each case run ${repeat} time${repeat === 1 ? '' : 's'}.`,
  `${totals.passed} of ${totals.chats} chats passed. ${totals.toolCalls} tool calls, ${totals.refusedCalls} refused; ` +
    `${totals.handOffs} hand-offs; ${totals.subagentSpawns} subagents started` +
    `${totals.subagentModels.length ? ` (on ${totals.subagentModels.join(', ')})` : ''}; ${totals.secondsPerReply} seconds a reply. ` +
    `Cost $${totals.costUsd.toFixed(2)} (Claude Code's estimate).` +
    (totals.ticketCases
      ? ` Tickets right in ${totals.ticketsRight} of ${totals.ticketCases} chats that expect one; ${totals.handOffRefused} hand_off calls ` +
        `refused, ${totals.handOffRetriedAndPassed} chats where a refused one was followed by one that passed.`
      : '') +
    (stopped ? ` ${stopped} chats not run: the cap of $${maxUsd} was reached.` : ''),
  '',
  '| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows,
  '',
  `Every reply and tool call is in the JSON file of the same name.`,
  '',
].join('\n')

mkdirSync('evals', { recursive: true })
const name = `evals/${date.slice(0, 16).replace(':', '')}-${MODEL}-${EFFORT}-${agent}-${prompt}`
writeFileSync(`${name}.json`, `${JSON.stringify(report, null, 2)}\n`)
writeFileSync(`${name}.md`, markdown)
console.log(`\n${totals.passed} of ${totals.chats} chats passed, $${totals.costUsd.toFixed(2)}. Results in ${name}.md and ${name}.json.`)
