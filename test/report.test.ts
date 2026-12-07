// Step 35: the owner's weekly report. A coordinator sends two analysts out, each with its own read-only tool; the
// report comes back with every claim's sources, checked in code. Nothing here calls Claude: the Agent SDK is the
// scripted fake of step 19, and the week is the committed invented one.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkReport,
  type Claim,
  doorAgent,
  FINDINGS_FORMAT,
  MAX_REPORT_USD,
  MAX_SENT_BACK,
  renderReport,
  type Report,
  ReportAgent,
  type ReportRun,
  REPORT_TOOLS,
  reportAgents,
  reportHooks,
  reportPrompt,
  REPORT_QUESTIONS,
  ResumeRefused,
  type RunFiles,
  RunStore,
  type ReportSection,
  ReportWeek,
  runsTable,
  type Source,
  sourcesTable,
  type WeekFile,
  WHEN_YOUR_TOOL_FAILS,
} from '../src/report.ts'
import { type DoorCheckIn, doorForClaude, STUDIO_TZ } from '../src/door.ts'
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

// Step 36: times from the door system. The door keeps Unix seconds (UTC); a PostToolUse hook gives Claude the studio's
// time in the bookings' format. 1796166000 is 2026-12-01 23:00 UTC (18:00 in New York, UTC-5); 1773093600 is
// 2026-03-09 22:00 UTC (18:00 in New York, UTC-4: the day after the clocks went forward).
const DEC_1_1800 = 1796166000
const MAR_9_1800 = 1773093600

const doorAnalyst = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'door-analyst',
  task: 'Find who actually came in, week of 2026-11-30.',
  rounds: [[{ name: 'checkins_week', input: WEEK }]],
  text: JSON.stringify({ findings: [] }),
  ...over,
})

/** The committed week with the door's records replaced by the test's own. */
const weekWithDoor = (door: DoorCheckIn[]) => new ReportWeek({ ...(JSON.parse(readFileSync(WEEK_FILE, 'utf8')) as WeekFile), door })

/** Runs the door analyst on the fake against a week; what its tool call sent Claude, and the call itself. */
async function doorRun(w: ReportWeek) {
  const sdk = new FakeAgentSdk([{ rounds: [[bookingsAnalyst(), deskAnalyst(), doorAnalyst()]], text: JSON.stringify(REPORT) }])
  await new ReportAgent(w, sdk.query as never).write()
  sdk.done()
  const call = sdk.calls[0].results.find((r) => r.name === 'checkins_week')!
  return { call, seen: JSON.parse(call.text) }
}

test("step 36: every check-in time Claude sees is the studio's time in the bookings' format, daylight saving included", async () => {
  const { call, seen } = await doorRun(
    weekWithDoor([
      { id: 'd-dec', member_id: 'm-101', at: DEC_1_1800 },
      { id: 'd-mar', member_id: 'm-102', at: MAR_9_1800 },
    ]),
  )
  assert.equal(call.rewritten, true, 'The PostToolUse hook did not rewrite the door tool\'s output.')
  assert.equal(seen.time_zone, STUDIO_TZ)
  assert.deepEqual(seen.checkins, [
    { id: 'd-dec', member_id: 'm-101', at: '2026-12-01T18:00', date: '2026-12-01' },
    { id: 'd-mar', member_id: 'm-102', at: '2026-03-09T18:00', date: '2026-03-09' },
  ])
  assert.ok(!/17960|17730/.test(call.text), 'A Unix time reached Claude.')
})

test("step 36: the door's times in the committed week each read as a scan just before a class, in the studio's time", async () => {
  const w = week()
  const { seen } = await doorRun(w)
  const starts = new Set(w.bookingsWeek().classes.map((c) => `${c.date}T${c.time}`))
  assert.equal(seen.checkins.length, w.file.door.length - 1)
  for (const c of seen.checkins as { id: string; at: string }[]) {
    assert.match(c.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    // Members scan in up to 15 minutes before a class: the next start on the hour must be a class that day.
    const at = new Date(`${c.at}:00Z`)
    const next = new Date(at.getTime() + 15 * 60_000)
    const start = `${next.toISOString().slice(0, 13)}:00`
    assert.ok(starts.has(start), `${c.id} at ${c.at} is before no class: is the time in the studio's zone?`)
    assert.ok(Number(c.at.slice(14)) >= 45, `${c.id} at ${c.at} is after a class started, not before one.`)
  }
  // A check-in is cited by the studio's date, as Claude reads it.
  assert.equal(w.sources().get('checkin:d-001'), (seen.checkins as { id: string; date: string }[]).find((c) => c.id === 'd-001')!.date)
})

test('step 36: the hook runs inside the door analyst (agent_id set), and the door tool is its alone', async () => {
  const options = new ReportAgent(week()).options()
  assert.deepEqual(options.agents?.['door-analyst'].tools, [REPORT_TOOLS.door])
  assert.ok(options.allowedTools?.includes(REPORT_TOOLS.door))
  assert.equal(options.env?.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS, '3')
  assert.deepEqual(Object.keys(doorAgent(week())), ['door-analyst'])
  assert.ok(reportPrompt(week()).includes('door-analyst'))
  const [post] = reportHooks().PostToolUse!
  assert.equal(post.matcher, REPORT_TOOLS.door)
  // Run on the fake: the call comes from the subagent, so its hooks get agent_id, and the output is rewritten there.
  const { call } = await doorRun(weekWithDoor([{ id: 'd-dec', member_id: 'm-101', at: DEC_1_1800 }]))
  assert.deepEqual([call.agent, call.rewritten, call.denied], ['door-analyst', true, undefined])
  // The coordinator's own call is refused before the tool runs.
  const { sdk } = await writeReport([[{ name: 'checkins_week', input: WEEK }], [bookingsAnalyst(), deskAnalyst()]])
  assert.match(sdk.calls[0].results[0].text, /Not allowed: mcp__report__checkins_week is door-analyst's tool/)
})

test("step 36: the door's own records are unchanged: the hook changes only what Claude reads", async () => {
  const door: DoorCheckIn[] = [
    { id: 'd-dec', member_id: 'm-101', at: DEC_1_1800 },
    { id: 'd-mar', member_id: 'm-102', at: MAR_9_1800 },
  ]
  const before = structuredClone(door)
  const w = weekWithDoor(door)
  const { call } = await doorRun(w)
  // What the tool itself returned is the door's Unix times; the week's records are as they were.
  assert.deepEqual(JSON.parse(call.raw!).checkins, before)
  assert.deepEqual(w.file.door, before)
  assert.deepEqual(w.checkinsWeek().checkins, before)
  // The rewrite makes a new list: the records it is given are never changed.
  doorForClaude(door)
  assert.deepEqual(door, before)
})

test("step 36: a record whose time isn't a number is left out of what Claude sees and counted, not guessed", async () => {
  const { seen } = await doorRun(
    weekWithDoor([
      { id: 'd-dec', member_id: 'm-101', at: DEC_1_1800 },
      { id: 'd-bad', member_id: 'm-103', at: '18:0?' as never },
      { id: 'd-none', member_id: 'm-104', at: null as never },
      { id: 'd-far', member_id: 'm-105', at: 1e20 },
    ]),
  )
  assert.deepEqual(seen.checkins.map((c: { id: string }) => c.id), ['d-dec'])
  assert.equal(seen.skipped, 3)
  assert.deepEqual(seen.skipped_ids, ['d-bad', 'd-none', 'd-far'])
  // In the committed week, d-112 has no time: it is left out, counted, and no claim can cite it.
  const committed = await doorRun(week())
  assert.equal(committed.seen.skipped, 1)
  assert.deepEqual(committed.seen.skipped_ids, ['d-112'])
  assert.equal(week().sources().has('checkin:d-112'), false)
})

// Step 37: when sources disagree or don't answer. The week of 2026-12-07 is the same invented studio a week later, its
// bookings with the instructor's attendance marks (attended); its Tuesday 18:00 pilates, a mat class that week, has 14
// marked attended and 11 scanned in at the door. The door can be switched off, as lesson 5's studio could.
const WEEK_37_FILE = join(ROOT, 'evals', 'report', 'week-2026-12-07.json')
const week37 = (door: 'on' | 'off' = 'on') => {
  const w = ReportWeek.read(WEEK_37_FILE)
  w.door.available = door === 'on'
  return w
}
const WEEK_37 = { week: '2026-12-07' }
const PILATES = 'c-2026-12-08-1800'
const ATTENDED_14: Source = { kind: 'attended', id: PILATES, date: '2026-12-08', value: 14 }
const SCANS_11: Source = { kind: 'scans', id: PILATES, date: '2026-12-08', value: 11 }

const answer37 = (findings: object[], extra: object = {}) => JSON.stringify({ status: 'complete', tries: [], findings, ...extra })
const bookings37 = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'bookings-analyst',
  task: 'Find what the owner should know about the bookings, week of 2026-12-07.',
  rounds: [[{ name: 'bookings_week', input: WEEK_37 }]],
  text: answer37([{ claim: 'Tuesday 18:00 pilates: the instructor marked 14 of 15 as came.', sources: [ATTENDED_14] }]),
  ...over,
})
const desk37 = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'desk-analyst',
  task: 'Find what the owner should know about the front desk, week of 2026-12-07.',
  rounds: [[{ name: 'tickets_week', input: WEEK_37 }]],
  text: answer37([{ claim: 'A ticket came in on Monday.', sources: [{ kind: 'ticket', id: 't-2026-12-07-01', date: '2026-12-07' }] }]),
  ...over,
})
const door37 = (over: Partial<FakeSpawn> = {}): FakeSpawn => ({
  agent: 'door-analyst',
  task: 'Find who actually came in, week of 2026-12-07.',
  rounds: [[{ name: 'checkins_week', input: WEEK_37 }]],
  text: answer37([{ claim: 'Tuesday 18:00 pilates: 11 cards scanned at the door before it.', sources: [SCANS_11] }]),
  ...over,
})

/** The report of the week of 2026-12-07 as the coordinator returns it, with its attendance claim given. */
const report37 = (attendance: Claim, section: Partial<ReportSection> = {}): Report => ({
  summary: [{ claim: 'A ticket came in on Monday.', sources: [{ kind: 'ticket', id: 't-2026-12-07-01', date: '2026-12-07' }] }],
  sections: [{ title: 'Who came in', analysts: ['bookings-analyst', 'door-analyst'], claims: [attendance], ...section }],
})

async function write37(rounds: NonNullable<FakeReply['rounds']>, report: Report, door: 'on' | 'off' = 'on') {
  const sdk = new FakeAgentSdk([{ rounds, text: JSON.stringify(report) }])
  const run = await new ReportAgent(week37(door), sdk.query as never).write()
  sdk.done()
  return { sdk, run }
}

test('step 37: 14 marked attended against 11 scanned in: the report keeps both, each with its source and date, and says they disagree', async () => {
  // The week's own records: the marks say 14, the door's scans 11, and that is the week's one disagreement.
  assert.deepEqual(week37().disagreements(), [{ id: PILATES, date: '2026-12-08', attended: 14, scans: 11 }])
  const both: Claim = { claim: 'Tuesday 18:00 pilates: the marks say 14 came, the door 11. The owner decides which is right.', sources: [ATTENDED_14], disagrees_with: SCANS_11 }
  const { sdk, run } = await write37([[bookings37(), desk37(), door37()]], report37(both))
  // What each analyst's tool gave: the class's marks, and the door's scans before it, both counted in code.
  const results = sdk.calls[0].results
  const cls = JSON.parse(results.find((r) => r.name === 'bookings_week')!.text).classes.find((c: { id: string }) => c.id === PILATES)
  assert.equal(cls.attended, 14)
  const seen = JSON.parse(results.find((r) => r.name === 'checkins_week')!.text)
  assert.equal(seen.scans_before_class.find((c: { class_id: string }) => c.class_id === PILATES).scanned, 11)
  // The report: both counts, each with its record and date, and "they disagree".
  const line = run.markdown.split('\n').find((l) => l.startsWith('- Tuesday 18:00 pilates'))!
  assert.match(line, /\(sources: attended c-2026-12-08-1800, 2026-12-08, 14\)/)
  assert.match(line, /\*\*They disagree:\*\* scans c-2026-12-08-1800, 2026-12-08, 11\.$/)
  assert.equal(run.check!.unsourced, 0)
  assert.deepEqual(run.issues!.dropped, [])
  assert.deepEqual(run.disagreements, [{ id: PILATES, date: '2026-12-08', attended: 14, scans: 11, keptBoth: true }])

  // A report that picks the door's number: the check finds the bookings' side dropped, and both are added back.
  const picked: Claim = { claim: 'Tuesday 18:00 pilates: 11 came.', sources: [SCANS_11] }
  const { run: one } = await write37([[bookings37(), desk37(), door37()]], report37(picked))
  assert.deepEqual(
    one.issues!.dropped.map((d) => [d.id, d.values.map((v) => [v.kind, v.value, v.agent])]),
    [[PILATES, [['attended', 14, 'bookings-analyst'], ['scans', 11, 'door-analyst']]]],
  )
  assert.equal(one.disagreements![0].keptBoth, false)
  const added = one.markdown.split('\n').slice(one.markdown.split('\n').indexOf('## Records that disagree, left out of the report'))
  assert.match(added.join('\n'), /c-2026-12-08-1800: attended 14 \(bookings-analyst, 2026-12-08\); scans 11 \(door-analyst, 2026-12-08\)\. \*\*They disagree\.\*\*/)
})

test("step 37: with the door off, door-analyst tries twice, returns partial with its tries, and the report says attendance isn't covered and why", async () => {
  const tries = [
    { tool: 'checkins_week', failed: 'Temporary failure: The door system did not answer. Trying again in a moment may work.' },
    { tool: 'checkins_week', failed: 'Temporary failure: The door system did not answer. Trying again in a moment may work.' },
  ]
  const partialDoor = door37({
    rounds: [[{ name: 'checkins_week', input: WEEK_37 }], [{ name: 'checkins_week', input: WEEK_37 }]],
    text: JSON.stringify({ status: 'partial', tries, findings: [] }),
  })
  const marks: Claim = { claim: 'Tuesday 18:00 pilates: the instructor marked 14 of 15 as came.', sources: [ATTENDED_14] }
  const reason = "Not covered this week: the door system didn't answer this week (tried twice), so who scanned in isn't known."
  const { sdk, run } = await write37([[bookings37(), desk37(), partialDoor]], report37(marks, { not_covered: reason }), 'off')
  // Two tries, each a temporary failure that says trying again may work.
  const calls = sdk.calls[0].results.filter((r) => r.name === 'checkins_week')
  assert.equal(calls.length, 2)
  for (const c of calls) {
    assert.equal(c.isError, true)
    assert.equal(c.text, 'Temporary failure: The door system did not answer. Trying again in a moment may work.\nTry again: yes.')
  }
  assert.deepEqual(run.toolCalls!.filter((c) => c.agent === 'door-analyst'), [
    { agent: 'door-analyst', tool: REPORT_TOOLS.door, failed: true },
    { agent: 'door-analyst', tool: REPORT_TOOLS.door, failed: true },
  ])
  const door = run.analysts!.find((a) => a.agent === 'door-analyst')!
  assert.deepEqual([door.status, door.tries.length, door.findings], ['partial', 2, []])
  // The section says it isn't covered this week, with the coordinator's reason and the analyst's own tries.
  const lines = run.markdown.split('\n')
  const mark = lines[lines.indexOf('## Who came in') + 2]
  assert.match(mark, /^\*\*Not covered this week:\*\* the door system didn't answer this week/)
  assert.match(mark, /door-analyst returned partial: tried 2 times, Temporary failure: The door system did not answer/)
  assert.deepEqual(run.issues!.uncovered, [])

  // The coordinator forgot to mark it: the section still says so, from the analyst's status, and the check flags it.
  const { run: forgot } = await write37([[bookings37(), desk37(), partialDoor]], report37(marks), 'off')
  const forgotLines = forgot.markdown.split('\n')
  assert.match(forgotLines[forgotLines.indexOf('## Who came in') + 2], /^\*\*Not covered this week:\*\* door-analyst returned partial: tried 2 times/)
  assert.deepEqual(forgot.issues!.uncovered.map((u) => u.agent), ['door-analyst'])
  // With the door down, nothing of it can be cited.
  assert.equal(week37('off').sources().has(`scans:${PILATES}`), false)
})

test('step 37: an analyst gets two tries at its tool; a third call is refused', async () => {
  const three = door37({
    rounds: [[{ name: 'checkins_week', input: WEEK_37 }], [{ name: 'checkins_week', input: WEEK_37 }], [{ name: 'checkins_week', input: WEEK_37 }]],
    text: JSON.stringify({ status: 'partial', tries: [], findings: [] }),
  })
  const { sdk } = await write37([[bookings37(), desk37(), three]], report37({ claim: 'x', sources: [ATTENDED_14] }), 'off')
  const calls = sdk.calls[0].results.filter((r) => r.name === 'checkins_week')
  assert.deepEqual(calls.map((c) => Boolean(c.denied)), [false, false, true])
  assert.match(calls[2].text, /Not allowed: you have called mcp__report__checkins_week 2 times\. Reply now with status partial/)
  assert.ok(new ReportAgent(week37()).options().agents!['door-analyst'].prompt.includes(WHEN_YOUR_TOOL_FAILS))
})

test("step 37: an answer that isn't the JSON asked for is partial, never an empty complete one", async () => {
  const { run } = await write37([[bookings37(), desk37(), door37({ text: 'I could not finish.' })]], report37({ claim: 'x', sources: [ATTENDED_14] }))
  const door = run.analysts!.find((a) => a.agent === 'door-analyst')!
  assert.equal(door.status, 'partial')
  assert.match(door.tries[0].failed, /no findings came back: I could not finish\./)
})

test('step 37: a goal question no finding answers is sent back once, narrower, to the analyst whose tool answers it; never twice', async () => {
  const narrower = 'Only this: which tickets of the week of 2026-12-07 have been open more than two days? Return them as findings.'
  const again = desk37({ task: narrower, text: answer37([{ claim: 'Six tickets have been open more than two days.', sources: [{ kind: 'ticket', id: 't-2026-12-09-01', date: '2026-12-09' }] }]) })
  const third = desk37({ task: 'Once more: the open tickets.' })
  const { sdk, run } = await write37([[bookings37(), desk37(), door37()], [again], [third]], report37({ claim: 'x', sources: [ATTENDED_14], disagrees_with: SCANS_11 }))
  // Two spawns of desk-analyst ran; the third was refused before it started.
  assert.equal(sdk.calls[0].spawns.filter((s) => s.agent === 'desk-analyst').length, 2)
  assert.deepEqual(sdk.calls[0].refusedSpawns.map((s) => s.agent), ['desk-analyst'])
  assert.match(sdk.calls[0].refusedSpawns[0].reason, /desk-analyst was already sent back once/)
  assert.deepEqual(run.sentBack!.map((s) => [s.agent, s.task]), [['desk-analyst', narrower]])
  assert.deepEqual(run.refused, ['desk-analyst'])
  assert.deepEqual(run.analysts!.map((a) => a.agent), ['bookings-analyst', 'desk-analyst', 'door-analyst', 'desk-analyst'])
  // The coordinator is told the goal question by question, and to send back once with a narrower task.
  const prompt = reportPrompt(week37())
  for (const q of REPORT_QUESTIONS) assert.ok(prompt.includes(q), `The coordinator isn't asked: ${q}`)
  assert.match(prompt, /send the analyst whose tool can answer it back once, with a narrower task/)
  assert.equal(MAX_SENT_BACK, 1)
})

test('step 37: a claim citing two records with different counts and no disagrees_with fails checkReport', () => {
  const w = week37()
  const hides: Claim = { claim: 'Tuesday pilates: 14 came.', sources: [ATTENDED_14, SCANS_11] }
  const says: Claim = { claim: 'Tuesday pilates: 14 marked, 11 scanned.', sources: [ATTENDED_14, SCANS_11], disagrees_with: SCANS_11 }
  const wrong: Claim = { claim: 'Tuesday pilates: 12 marked.', sources: [{ ...ATTENDED_14, value: 12 }] }
  const report: Report = { summary: [hides, says, wrong], sections: [] }
  const { check, marks } = checkReport(w, report)
  assert.deepEqual([check.claims, check.sourced, check.unsourced], [3, 1, 2])
  assert.match(check.failures[0].problems[0], /attended c-2026-12-08-1800 gives 14, scans c-2026-12-08-1800 gives 11: the claim doesn't say they disagree/)
  assert.deepEqual(check.failures[1].problems, ['attended c-2026-12-08-1800 gives 14, not 12'])
  const md = renderReport(w, report, marks)
  assert.match(md, /- Tuesday pilates: 14 came\. \(\*\*hides a disagreement\*\*/)
})

test("step 37: the README's table is the committed runs of both cases, each re-checked in code", () => {
  const dir = join(ROOT, 'evals', 'report', 'step-37')
  const runs: ReportRun[] = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  assert.equal(runs.length, 6)
  assert.deepEqual(runs.map((r) => r.door), ['on', 'on', 'on', 'off', 'off', 'off'])
  for (const run of runs) {
    assert.ok(run.report, 'A committed run has no report.')
    const { check, issues } = checkReport(week37(run.door), run.report, run.analysts)
    assert.deepEqual(check, run.check, "A committed run's check is not what the code finds now.")
    assert.deepEqual(issues, run.issues, "A committed run's issues are not what the code finds now.")
  }
  const table = sourcesTable(runs)
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes(table), `the README should hold the runs' table:\n${table}`)
})

// Step 38: a report run that survives a crash. Each analyst's findings go to <dir>/<agent>.json the moment its answer
// arrives, and manifest.json says which are done; --resume starts only the rest and gives the coordinator the saved
// findings. The crash is scripted: the process dies right after one analyst's answer comes back.
const runDir = () => fs.mkdtempSync(join(tmpdir(), 'report-run-'))

/** The SDK's stream, cut off as a process that died would cut it: right after the named analyst's answer arrives. */
const crashAfter = (query: (params: any) => AsyncIterable<any>, agent: string) => (params: any) =>
  (async function* () {
    const spawned = new Map<string, string>()
    for await (const message of query(params)) {
      yield message
      if (message.type === 'assistant' && !message.parent_tool_use_id) {
        for (const b of message.message.content) if (b.type === 'tool_use' && b.name === 'Agent') spawned.set(b.id, b.input.subagent_type)
      }
      const content = message.type === 'user' && !message.parent_tool_use_id ? message.message.content : []
      if (content.some((b: any) => b.type === 'tool_result' && spawned.get(b.tool_use_id) === agent)) throw new Error('The process died.')
    }
  })()

/** The three analysts of the week of 2026-12-07, by name, as the scripted coordinator starts them. */
const ANALYSTS_37: Record<string, () => FakeSpawn> = { 'bookings-analyst': () => bookings37(), 'desk-analyst': () => desk37(), 'door-analyst': () => door37() }
const savedAnswer = (prompt: string, agent: string) => {
  const line = prompt.split('\n').find((l) => l.startsWith(`${agent} answered: `))
  return line && JSON.parse(line.slice(`${agent} answered: `.length))
}

/**
 * A coordinator that does what its first prompt and options say: it starts every analyst it is offered, all in one
 * response, and writes the report from the saved findings in its prompt and the new analysts' findings, each claim with
 * the sources it came with; the pilates marks kept beside the door's scans.
 */
function obedientCoordinator() {
  const sdks: FakeAgentSdk[] = []
  const query = (params: { prompt: string; options: Record<string, any> }) => {
    const offered = Object.keys(params.options.agents)
    const saved = Object.keys(ANALYSTS_37).flatMap((a) => savedAnswer(params.prompt, a)?.findings ?? [])
    const fresh = offered.flatMap((a) => JSON.parse(ANALYSTS_37[a]().text).findings)
    // The report's schema requires sources on every claim: a finding that came without any keeps none.
    const claims: Claim[] = [...saved, ...fresh].map((f: Claim) => ({ ...f, sources: f.sources ?? [] })).map((f) => (f.sources.some((s) => s.kind === 'attended') ? { ...f, disagrees_with: SCANS_11 } : f))
    const sdk = new FakeAgentSdk([{ rounds: [offered.map((a) => ANALYSTS_37[a]())], text: JSON.stringify({ summary: [], sections: [{ title: 'The week', analysts: Object.keys(ANALYSTS_37), claims }] }) }])
    sdks.push(sdk)
    return sdk.query(params)
  }
  return { sdks, query }
}

/** A run of the week of 2026-12-07 that dies right after bookings-analyst's answer, its files in dir. */
async function crashedRun(dir: string, files?: RunFiles) {
  const sdk = new FakeAgentSdk([{ rounds: [[bookings37(), desk37(), door37()]], text: JSON.stringify(report37({ claim: 'x', sources: [ATTENDED_14] })) }])
  await assert.rejects(new ReportAgent(week37(), crashAfter(sdk.query as never, 'bookings-analyst') as never, undefined, new RunStore(dir, files)).write(), /The process died\./)
  return sdk
}

test('step 38: after a crash following one analyst\'s answer, manifest.json lists exactly that analyst and its file holds its findings', async () => {
  const dir = runDir()
  await crashedRun(dir)
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.week, '2026-12-07')
  assert.deepEqual(manifest.done, ['bookings-analyst'])
  assert.deepEqual(manifest.findings, { 'bookings-analyst': 'bookings-analyst.json' })
  const saved = JSON.parse(readFileSync(join(dir, 'bookings-analyst.json'), 'utf8'))
  assert.deepEqual([saved.agent, saved.week, saved.status], ['bookings-analyst', '2026-12-07', 'complete'])
  assert.deepEqual(saved.findings, JSON.parse(bookings37().text).findings)
  // Nothing of the analysts whose answers never arrived.
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.json')).sort(), ['bookings-analyst.json', 'manifest.json'])
  fs.rmSync(dir, { recursive: true })
})

test('step 38: --resume starts only the analysts not done, and the report keeps the saved findings with their sources', async () => {
  const dir = runDir()
  await crashedRun(dir)
  const coordinator = obedientCoordinator()
  const run = await new ReportAgent(week37(), coordinator.query as never, undefined, new RunStore(dir)).write(true)
  const [sdk] = coordinator.sdks
  sdk.done()
  const call = sdk.calls[0]
  // Two spawns, not three: bookings-analyst isn't offered or started again.
  assert.deepEqual(Object.keys(call.options.agents).sort(), ['desk-analyst', 'door-analyst'])
  assert.deepEqual(call.spawns.map((s) => s.agent), ['desk-analyst', 'door-analyst'])
  assert.deepEqual(run.resumed, ['bookings-analyst'])
  assert.match(call.prompt, /Still to run: desk-analyst, door-analyst\./)
  // The coordinator's first prompt holds the saved answer as it came back, every source with its kind, id, date and count.
  assert.deepEqual(savedAnswer(call.prompt, 'bookings-analyst').findings, JSON.parse(bookings37().text).findings)
  // The report keeps the bookings claim with its source intact, beside the door's count, and every source checks.
  const line = run.markdown.split('\n').find((l) => l.startsWith('- Tuesday 18:00 pilates: the instructor marked 14'))!
  assert.match(line, /\(sources: attended c-2026-12-08-1800, 2026-12-08, 14\) \*\*They disagree:\*\* scans c-2026-12-08-1800, 2026-12-08, 11\.$/)
  assert.deepEqual([run.check!.unsourced, run.sourcesNotInFindings, run.issues!.dropped], [0, [], []])
  assert.deepEqual(run.analysts!.map((a) => a.agent), ['bookings-analyst', 'desk-analyst', 'door-analyst'])
  // The run is done now: the manifest lists all three.
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).done, ['bookings-analyst', 'desk-analyst', 'door-analyst'])
  fs.rmSync(dir, { recursive: true })
})

test('step 38: a manifest of another week, or a findings file missing from disk, is refused by name and nothing is spawned', async () => {
  const neverCalled = () => assert.fail('The coordinator was started.')
  // A manifest for the week of 2026-11-30, resumed for 2026-12-07.
  const other = runDir()
  new RunStore(other).start('2026-11-30', '2026-11-30T08:00:00.000Z')
  await assert.rejects(new ReportAgent(week37(), neverCalled as never, undefined, new RunStore(other)).write(true), (error: Error) => {
    assert.ok(error instanceof ResumeRefused)
    assert.equal(error.message, `Can't resume: ${join(other, 'manifest.json')} is for the week of 2026-11-30, not 2026-12-07. Nothing was started.`)
    return true
  })
  // The manifest names bookings-analyst.json, and the file is gone.
  const missing = runDir()
  await crashedRun(missing)
  fs.unlinkSync(join(missing, 'bookings-analyst.json'))
  await assert.rejects(new ReportAgent(week37(), neverCalled as never, undefined, new RunStore(missing)).write(true), (error: Error) => {
    assert.ok(error instanceof ResumeRefused)
    assert.match(error.message, new RegExp(`${join(missing, 'bookings-analyst.json').replace(/[.]/g, '\\.')}, bookings-analyst's findings, is missing`))
    return true
  })
  // No manifest at all.
  const none = runDir()
  await assert.rejects(new ReportAgent(week37(), neverCalled as never, undefined, new RunStore(none)).write(true), /there is no manifest at/)
  for (const dir of [other, missing, none]) fs.rmSync(dir, { recursive: true })
})

test('step 38: a crash during a write leaves the old manifest whole', async () => {
  const dir = runDir()
  // A disk that fills up: the third write of the manifest (start, bookings-analyst, then desk-analyst) gets half its
  // bytes onto the disk, then fails, as a process killed mid-write would leave it.
  let manifestWrites = 0
  const files: RunFiles = {
    ...fs,
    writeFileSync(path: string, data: string) {
      if (path.split('/').at(-1)!.startsWith('manifest.json') && ++manifestWrites === 3) {
        fs.writeFileSync(path, data.slice(0, Math.floor(data.length / 2)))
        throw new Error('No space left on the device.')
      }
      fs.writeFileSync(path, data)
    },
  }
  const sdk = new FakeAgentSdk([{ rounds: [[bookings37(), desk37(), door37()]], text: JSON.stringify(report37({ claim: 'x', sources: [ATTENDED_14] })) }])
  await assert.rejects(new ReportAgent(week37(), sdk.query as never, undefined, new RunStore(dir, files)).write(), /No space left/)
  assert.equal(manifestWrites, 3)
  // The manifest is the one before the failed write, whole: it parses and lists bookings-analyst alone.
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.done, ['bookings-analyst'])
  // And a resume from it goes ahead.
  const coordinator = obedientCoordinator()
  const run = await new ReportAgent(week37(), coordinator.query as never, undefined, new RunStore(dir)).write(true)
  assert.deepEqual(run.resumed, ['bookings-analyst'])
  fs.rmSync(dir, { recursive: true })
})

test('step 38: an analyst sent back with a narrower task adds to its saved findings; the first answer is kept', async () => {
  const dir = runDir()
  const more = { claim: 'Six tickets have been open more than two days.', sources: [{ kind: 'ticket', id: 't-2026-12-09-01', date: '2026-12-09' }] }
  const again = desk37({ task: 'Only this: which tickets have been open more than two days?', text: answer37([more]) })
  // The process dies right after desk-analyst's second, narrower answer arrives.
  const sdk2 = new FakeAgentSdk([{ rounds: [[bookings37(), desk37()], [again], [door37()]], text: JSON.stringify(report37({ claim: 'x', sources: [ATTENDED_14] })) }])
  let answers = 0
  const secondDesk = (params: any) =>
    (async function* () {
      for await (const m of sdk2.query(params) as AsyncIterable<any>) {
        yield m
        const content = m.type === 'user' && !m.parent_tool_use_id ? m.message.content : []
        if (content.some((b: any) => b.type === 'tool_result' && JSON.stringify(b.content).includes('ticket')) && ++answers === 2) throw new Error('The process died.')
      }
    })()
  await assert.rejects(new ReportAgent(week37(), secondDesk as never, undefined, new RunStore(dir)).write(), /The process died\./)
  const saved = JSON.parse(readFileSync(join(dir, 'desk-analyst.json'), 'utf8'))
  assert.deepEqual(saved.findings, [...JSON.parse(desk37().text).findings, more])
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).done, ['bookings-analyst', 'desk-analyst'])
  fs.rmSync(dir, { recursive: true })
})
