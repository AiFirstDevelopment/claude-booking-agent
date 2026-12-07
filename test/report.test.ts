// Step 35: the owner's weekly report. A coordinator sends two analysts out, each with its own read-only tool; the
// report comes back with every claim's sources, checked in code. Nothing here calls Claude: the Agent SDK is the
// scripted fake of step 19, and the week is the committed invented one.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkReport,
  FINDINGS_FORMAT,
  MAX_REPORT_USD,
  type Report,
  ReportAgent,
  type ReportRun,
  REPORT_TOOLS,
  reportAgents,
  reportHooks,
  reportPrompt,
  ReportWeek,
  runsTable,
} from '../src/report.ts'
import { FakeAgentSdk, type FakeReply, type FakeSpawn } from './fake-agent-sdk.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WEEK_FILE = join(ROOT, 'evals', 'report', 'week-2026-11-30.json')
const week = () => ReportWeek.read(WEEK_FILE)
const WEEK = { week: '2026-11-30' }

const findings = (claim: string, kind: string, id: string, date: string) => JSON.stringify({ findings: [{ claim, sources: [{ kind, id, date }] }] })

const bookingsAnalyst = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'bookings-analyst',
  task: 'Find what the owner should know about the bookings, week of 2026-11-30.',
  rounds: [[{ name: 'bookings_week', input: WEEK }]],
  text: findings('Pilates at 18:00 was full on Monday.', 'class', 'c-2026-11-30-1800', '2026-11-30'),
  ...over,
})
const deskAnalyst = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'desk-analyst',
  task: 'Find what the owner should know about the front desk, week of 2026-11-30.',
  rounds: [[{ name: 'tickets_week', input: WEEK }]],
  text: findings('A refund ticket has been open almost five days.', 'ticket', 't-2026-12-02-01', '2026-12-02'),
  ...over,
})

/** A report as the coordinator returns it, with one table. */
const REPORT: Report = {
  summary: [{ claim: 'Pilates at 18:00 was full on Monday.', sources: [{ kind: 'class', id: 'c-2026-11-30-1800', date: '2026-11-30' }] }],
  sections: [
    {
      title: 'How full the classes were',
      table: { columns: ['Class', 'Booked'], rows: [{ cells: ['Pilates 18:00', '8 / 8'], sources: [{ kind: 'class', id: 'c-2026-11-30-1800', date: '2026-11-30' }] }] },
      claims: [],
    },
    { title: 'Front desk', claims: [{ claim: 'A refund ticket has been open almost five days.', sources: [{ kind: 'ticket', id: 't-2026-12-02-01', date: '2026-12-02' }] }] },
  ],
}

/** Writes one report on the fake, the coordinator's rounds and its report scripted. */
async function writeReport(rounds: NonNullable<FakeReply['rounds']>, report: Report = REPORT) {
  const sdk = new FakeAgentSdk([{ rounds, text: JSON.stringify(report) }])
  const run = await new ReportAgent(week(), sdk.query as never).write()
  sdk.done()
  return { sdk, run }
}

test('step 35: each analyst has only its own read-only tool, no Agent, and the output format in its prompt', () => {
  const agents = reportAgents(week())
  assert.deepEqual(Object.keys(agents).sort(), ['bookings-analyst', 'desk-analyst'])
  assert.deepEqual(agents['bookings-analyst'].tools, [REPORT_TOOLS.bookings])
  assert.deepEqual(agents['desk-analyst'].tools, [REPORT_TOOLS.desk])
  for (const [name, definition] of Object.entries(agents)) {
    assert.ok(!definition.tools?.includes('Agent'), `${name} could start an agent of its own.`)
    assert.ok(definition.prompt.includes(FINDINGS_FORMAT), `${name}'s prompt doesn't give the output format.`)
    assert.ok(definition.prompt.includes('2026-11-30 to 2026-12-06'), `${name}'s prompt doesn't bound it to the week.`)
  }
  // The coordinator: only the Agent tool, no forks, step 19's team settings, a budget, both analysts at once.
  const options = new ReportAgent(week()).options()
  assert.deepEqual(options.tools, ['Agent'])
  assert.ok(options.disallowedTools?.includes('Agent(fork)'))
  assert.equal(options.env?.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1')
  assert.equal(options.env?.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, '1')
  assert.equal(options.maxBudgetUsd, MAX_REPORT_USD)
  assert.equal(options.outputFormat?.type, 'json_schema')
  assert.deepEqual(options.settingSources, [])
  assert.ok(reportPrompt(week()).includes('send both analysts in one response'), "The coordinator isn't told to send both analysts in one response.")
})

test('step 35: both analysts start in one coordinator response, each calling only its own tool', async () => {
  const { sdk, run } = await writeReport([[bookingsAnalyst(), deskAnalyst()]])
  assert.deepEqual(run.spawns, [
    { agent: 'bookings-analyst', response: 1 },
    { agent: 'desk-analyst', response: 1 },
  ])
  assert.equal(run.bothInOneResponse, true)
  const results = sdk.calls[0].results
  assert.deepEqual(
    results.map((r) => [r.agent, r.name, r.isError]),
    [
      ['bookings-analyst', 'bookings_week', false],
      ['desk-analyst', 'tickets_week', false],
    ],
  )
  // What each tool sent back is the week's own records.
  assert.equal(JSON.parse(results[0].text).classes.length, 28)
  assert.equal(JSON.parse(results[1].text).tickets.length, 18)
  assert.deepEqual(run.findings.map((f) => [f.agent, f.findings]), [
    ['bookings-analyst', 1],
    ['desk-analyst', 1],
  ])
  assert.deepEqual(run.sourcesNotInFindings, [])
})

test("step 35: an analyst that calls the other's tool fails the fake's check", async () => {
  const sdk = new FakeAgentSdk([{ rounds: [[bookingsAnalyst(), deskAnalyst({ rounds: [[{ name: 'bookings_week', input: WEEK }]] })]], text: JSON.stringify(REPORT) }])
  await assert.rejects(new ReportAgent(week(), sdk.query as never).write(), /desk-analyst called mcp__report__bookings_week, which is not in its tools/)
})

test("step 35: the coordinator's own call to an analyst's tool is refused", async () => {
  const { sdk } = await writeReport([[{ name: 'bookings_week', input: WEEK }], [bookingsAnalyst(), deskAnalyst()]])
  const [own] = sdk.calls[0].results
  assert.equal(own.denied, true)
  assert.match(own.text, /Not allowed: mcp__report__bookings_week is bookings-analyst's tool/)
})

test("step 35: the hook refuses an analyst's tool to the other analyst", async () => {
  const [{ hooks }] = reportHooks().PreToolUse!
  const decide = async (tool_name: string, agent_type: string) =>
    (await hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input: WEEK, agent_id: 'agent-1', agent_type } as never, 'tool-use-1', { signal: new AbortController().signal }))
  assert.deepEqual(await decide(REPORT_TOOLS.bookings, 'bookings-analyst'), {})
  const denied = (await decide(REPORT_TOOLS.bookings, 'desk-analyst')) as { hookSpecificOutput?: { permissionDecision?: string } }
  assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny')
})

test('step 35: analysts started one after the other are recorded as two responses', async () => {
  const { run } = await writeReport([[bookingsAnalyst()], [deskAnalyst()]])
  assert.deepEqual(run.spawns.map((s) => s.response), [1, 2])
  assert.equal(run.bothInOneResponse, false)
})

test("step 35: a claim whose source isn't in the week, as given, is marked unsourced", async () => {
  const report: Report = {
    summary: [
      { claim: 'Pilates at 18:00 was full on Monday.', sources: [{ kind: 'class', id: 'c-2026-11-30-1800', date: '2026-11-30' }] },
      { claim: 'A member cancelled late nine times.', sources: [{ kind: 'cancellation', id: 'x-99', date: '2026-12-01' }] },
    ],
    sections: [
      {
        title: 'Front desk',
        claims: [
          { claim: 'A ticket from the wrong day.', sources: [{ kind: 'ticket', id: 't-2026-12-02-01', date: '2026-12-03' }] },
          { claim: 'A ticket cited as a class.', sources: [{ kind: 'class', id: 't-2026-12-02-01', date: '2026-12-02' }] },
          { claim: 'A claim with nothing behind it.', sources: [] },
        ],
      },
    ],
  }
  const { run } = await writeReport([[bookingsAnalyst(), deskAnalyst()]], report)
  assert.deepEqual({ claims: run.check!.claims, sourced: run.check!.sourced, unsourced: run.check!.unsourced }, { claims: 5, sourced: 1, unsourced: 4 })
  const line = (start: string) => run.markdown.split('\n').find((l) => l.startsWith(`- ${start}`))!
  assert.match(line('Pilates'), /\(sources: class c-2026-11-30-1800, 2026-11-30\)$/)
  assert.match(line('A member cancelled'), /\*\*unsourced\*\* \(cancellation x-99 is not in the week\)/)
  assert.match(line('A ticket from the wrong day'), /\*\*unsourced\*\* \(ticket t-2026-12-02-01 is dated 2026-12-02, not 2026-12-03\)/)
  assert.match(line('A ticket cited as a class'), /\*\*unsourced\*\* \(class t-2026-12-02-01 is not in the week\)/)
  assert.match(line('A claim with nothing'), /\*\*unsourced\*\* \(no source\)/)
  // A source the report cites that no analyst gave is recorded too.
  assert.deepEqual(run.sourcesNotInFindings, ['cancellation x-99', 'class t-2026-12-02-01'])
})

test('step 35: the report opens with the summary, then a section a topic, the class numbers as a table', async () => {
  const { run } = await writeReport([[bookingsAnalyst(), deskAnalyst()]])
  const lines = run.markdown.split('\n')
  assert.equal(lines[0], '# Weekly report: 2026-11-30 to 2026-12-06')
  assert.deepEqual(lines.filter((l) => l.startsWith('## ')), ['## Summary', '## How full the classes were', '## Front desk'])
  const table = lines.indexOf('## How full the classes were') + 2
  assert.equal(lines[table], '| Class | Booked | Sources |')
  assert.equal(lines[table + 1], '|---|---|---|')
  assert.equal(lines[table + 2], '| Pilates 18:00 | 8 / 8 | sources: class c-2026-11-30-1800, 2026-11-30 |')
})

test("step 35: the analysts' tools read the week as the studio's rules count it", async () => {
  const w = week()
  const { cancellations, members_out_of_credits } = w.bookingsWeek()
  // Late is under 24 hours before the class (step 9): 20.3 hours is late, 26.4 is not.
  assert.equal(cancellations.find((c) => c.id === 'x-13')!.late, true)
  assert.equal(cancellations.find((c) => c.id === 'x-09')!.late, false)
  assert.deepEqual(members_out_of_credits.map((m) => m.id).sort(), ['m-102', 'm-111', 'm-119', 'm-133'])
  const open = w.ticketsWeek().tickets.filter((t) => t.open && (t.days_open ?? 0) > 2)
  assert.equal(open.length, 6)
  // A tool asked for another week says so, and gives nothing.
  const sdk = new FakeAgentSdk([{ rounds: [[bookingsAnalyst({ rounds: [[{ name: 'bookings_week', input: { week: '2026-12-07' } }]] }), deskAnalyst()]], text: JSON.stringify(REPORT) }])
  await new ReportAgent(w, sdk.query as never).write()
  assert.deepEqual([sdk.calls[0].results[0].isError, sdk.calls[0].results[0].text], [true, 'Only the week of 2026-11-30 is loaded.'])
})

test("step 35: the README's table is the committed runs, each re-checked in code", () => {
  const dir = join(ROOT, 'evals', 'report', 'runs')
  const runs: ReportRun[] = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  assert.equal(runs.length, 3)
  for (const run of runs) {
    assert.ok(run.report, 'A committed run has no report.')
    assert.deepEqual(checkReport(week(), run.report).check, run.check, 'A committed run\'s check is not what the code finds now.')
    assert.deepEqual(run.sourcesNotInFindings, [], 'A committed report cites a source no analyst gave.')
  }
  const table = runsTable(runs)
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes(table), `the README should hold the runs' table:\n${table}`)
})
