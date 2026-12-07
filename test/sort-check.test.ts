// Step 34: is the overnight sort right? The check scores recorded sorts of the hand-labelled tickets in code; nothing
// here calls Claude. The command is run as a learner runs it, on small labelled sets and runs written to a temp folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CUSTOM_ID, readThreshold, routeToPerson, type Sort, type SortRun, sortTickets } from '../src/overnight.ts'
import { type CheckRun, decideThreshold, forSorting, type LabeledTicket, MIN_PER_CATEGORY, score, scoreTable } from '../src/sort-check.ts'
import { CATEGORIES, type Category, Studio } from '../src/studio.ts'
import { type Sorted, weeklySample } from '../src/weekly-sample.ts'
import { FakeBatches, succeeded } from './fake-batches.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** n labelled tickets a category, each filed under its own category. */
function labeledSet(perCategory: Partial<Record<Category, number>> = {}): LabeledTicket[] {
  return CATEGORIES.flatMap((category) =>
    Array.from({ length: perCategory[category] ?? MIN_PER_CATEGORY }, (_, i) => ({
      id: `${category.replace(/_/g, '-')}-${i + 1}`,
      at: '2026-12-01T09:00',
      label: { category, urgent: i === 0 },
      ticket: { member_id: null, category, detail: `${category} ${i + 1}.`, booking_id: null, what_to_do: 'Decide.', reason: 'A member asks.' },
    })),
  )
}

const sortOf = (t: LabeledTicket, over: Partial<Sort> = {}): Sorted => ({
  id: t.id,
  category: t.label.category,
  urgent: t.label.urgent,
  draft_reply: 'Thanks, we will look at it.',
  confidence: 'high',
  ...over,
})

/** Runs npm run sort-check's program on files in a temp folder; returns its exit code, output and the folder. */
function sortCheck(labeled: LabeledTicket[], runs: Record<string, Sorted[]>, args: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'sort-check-'))
  writeFileSync(join(dir, 'labeled.json'), JSON.stringify(labeled))
  mkdirSync(join(dir, 'runs'))
  for (const [name, sorted] of Object.entries(runs)) writeFileSync(join(dir, 'runs', `${name}.json`), JSON.stringify({ name, sorted }))
  const thresholdFile = join(dir, 'overnight', 'threshold.json')
  const out = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/sort-check-main.ts', '--labeled', join(dir, 'labeled.json'), '--runs', join(dir, 'runs'), '--threshold-file', thresholdFile, ...args],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: '' } },
  )
  return { status: out.status, text: out.stdout + out.stderr, dir, thresholdFile }
}

test('step 34: npm run sort-check prints a row for every category, so a bad category shows beside a good total', () => {
  const labeled = labeledSet({ late_cancellation: 40 })
  // Every ticket right but membership: the total looks fine (90 of 100), the membership row doesn't.
  const sorted = labeled.map((t) => (t.label.category === 'membership' ? sortOf(t, { category: 'refund' }) : sortOf(t)))
  const { status, text } = sortCheck(labeled, { 'night-1': sorted })
  assert.equal(status, 0, text)
  for (const category of CATEGORIES) assert.match(text, new RegExp(`^\\| ${category} \\| `, 'm'), `no row for ${category}:\n${text}`)
  assert.match(text, /^\| membership \| 10 \| 0 of 10 \(0%\) \| 10 \| refund 10 \|$/m, `the membership row:\n${text}`)
  assert.match(text, /^\| all \| 100 \| 90 of 100 \(90%\) \|/m)
})

test('step 34: the check refuses a labelled set with a category under 10 hand-sorted tickets, naming it', () => {
  for (const n of [0, MIN_PER_CATEGORY - 1]) {
    const labeled = labeledSet({ membership: n })
    const { status, text } = sortCheck(labeled, { 'night-1': labeled.map((t) => sortOf(t)) })
    assert.equal(status, 1, `${n} membership tickets should fail:\n${text}`)
    assert.match(text, new RegExp(`membership has ${n}`))
    assert.doesNotMatch(text, /^\| /m, 'no table is printed')
  }
})

test('step 34: a labelled ticket the run did not sort counts as wrong, never as right', () => {
  const labeled = labeledSet()
  const sorted = labeled.filter((t) => t.id !== 'other-1').map((t) => sortOf(t))
  const s = score(labeled, [{ name: 'night-1', sorted }])
  const other = s.rows.find((r) => r.category === 'other')!
  assert.deepEqual([other.right, other.wrong, other.notSorted], [9, 1, 1])
})

const run = (sorted: (Sort & { id: string })[]): SortRun => ({ batchId: 'msgbatch_1', sorted, resend: [], forPerson: [], usage: { input: 0, output: 0 }, seconds: 1 })
const three: (Sort & { id: string })[] = (['high', 'medium', 'low'] as const).map((confidence, i) => ({
  id: `t-${i + 1}`,
  category: 'refund',
  urgent: false,
  draft_reply: 'Reply.',
  confidence,
}))

test("step 34: without overnight/threshold.json the sort's confidence routes nothing; with it, at or below goes to a person", () => {
  const dir = mkdtempSync(join(tmpdir(), 'threshold-'))
  const file = join(dir, 'threshold.json')
  const unchecked = routeToPerson(run(three), readThreshold(file))
  assert.equal(readThreshold(file), undefined)
  assert.deepEqual(unchecked.sorted.map((s) => s.id), ['t-1', 't-2', 't-3'], 'an unchecked low sort stays sorted')
  assert.deepEqual(unchecked.forPerson, [])

  writeFileSync(file, JSON.stringify({ threshold: 'low' }))
  const low = routeToPerson(run(three), readThreshold(file))
  assert.deepEqual(low.sorted.map((s) => s.id), ['t-1', 't-2'])
  assert.deepEqual(low.forPerson.map((p) => p.id), ['t-3'])
  assert.match(low.forPerson[0].why, /for a person/)
  assert.equal(low.forPerson[0].sort?.confidence, 'low', 'the sort goes with it, for the person')

  writeFileSync(file, JSON.stringify({ threshold: 'medium' }))
  assert.deepEqual(routeToPerson(run(three), readThreshold(file)).forPerson.map((p) => p.id), ['t-2', 't-3'])
})

test('step 34: sort-check writes the threshold only when the check backs it, and removes it when it no longer does', () => {
  const labeled = labeledSet()
  // Twelve sorts marked low, all wrong; every high one right: low can be trusted to mean "check this".
  const lowWrong = labeled.map((t, i) => (i % 6 === 0 ? sortOf(t, { confidence: 'low', urgent: !t.label.urgent }) : sortOf(t)))
  const backed = sortCheck(labeled, { 'night-1': lowWrong }, ['--threshold'])
  assert.equal(backed.status, 0, backed.text)
  assert.equal(JSON.parse(readFileSync(backed.thresholdFile, 'utf8')).threshold, 'low')
  assert.match(backed.text, /If low went to a person: 12 of 70 sorts \(17%\), catching 12 of the 12 wrong\./)

  // The same mistakes marked high: the label tells nothing, so no threshold, and an old file goes.
  const highWrong = lowWrong.map((s) => ({ ...s, confidence: 'high' as const }))
  const dir = backed.dir
  writeFileSync(join(dir, 'runs', 'night-1.json'), JSON.stringify({ sorted: highWrong }))
  const out = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/sort-check-main.ts', '--labeled', join(dir, 'labeled.json'), '--runs', join(dir, 'runs'), '--threshold-file', backed.thresholdFile],
    { cwd: ROOT, encoding: 'utf8' },
  )
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.equal(existsSync(backed.thresholdFile), false, 'an unbacked threshold file must be removed')
  assert.match(out.stdout, /routes nothing/)
})

test('step 34: a confidence label right almost as often below the threshold as above it backs no threshold', () => {
  const labeled = labeledSet()
  // Ten sorts marked low, nine of them right: 90% against 100% above, under the 20-point gap.
  const lowMostlyRight = labeled.map((t, i) => (i % 7 === 0 ? sortOf(t, { confidence: 'low', urgent: i === 0 ? !t.label.urgent : t.label.urgent }) : sortOf(t)))
  assert.equal(lowMostlyRight.filter((s) => s.confidence === 'low').length, 10)
  assert.equal(decideThreshold(score(labeled, [{ name: 'night-1', sorted: lowMostlyRight }])).threshold, null)
})

test('step 34: the weekly sample holds tickets from every category the week has, the rarest included', () => {
  // A busy week: 60 late cancellations, a few of most others, and one lone "other".
  const counts: Record<Category, number> = { late_cancellation: 60, booking_problem: 8, membership: 5, refund: 4, complaint: 3, asks_for_person: 2, other: 1 }
  const week: Sorted[] = CATEGORIES.flatMap((category) =>
    Array.from({ length: counts[category] }, (_, i) => ({ id: `${category}-${i}`, category, urgent: false, draft_reply: 'Reply.', confidence: 'high' as const })),
  )
  const sample = weeklySample(week, 2, '2026-W49')
  for (const category of CATEGORIES) {
    assert.equal(sample.filter((s) => s.category === category).length, Math.min(2, counts[category]), `${category} in the sample`)
  }
  assert.ok(sample.some((s) => s.id === 'other-0'), 'the one rare ticket is read')
  assert.deepEqual(weeklySample(week, 2, '2026-W49'), sample, 'the same week gives the same sample')
  // A week without a category has no rows for it, and nothing is invented.
  const noOther = week.filter((s) => s.category !== 'other')
  assert.equal(weeklySample(noOther, 2, '2026-W49').filter((s) => s.category === 'other').length, 0)
})

test("step 34: the labelled set: at least 10 hand-sorted tickets a category, each id a custom_id, the label never sent", async () => {
  const labeled = JSON.parse(readFileSync(join(ROOT, 'evals', 'sort-check', 'labeled.json'), 'utf8')) as LabeledTicket[]
  assert.equal(labeled.length, 120)
  assert.equal(new Set(labeled.map((t) => t.id)).size, 120)
  const studio = new Studio('2026-12-06T22:00')
  for (const category of CATEGORIES) assert.ok(labeled.filter((t) => t.label.category === category).length >= MIN_PER_CATEGORY, category)
  for (const t of labeled) {
    assert.match(t.id, CUSTOM_ID)
    assert.ok(t.ticket.member_id === null || studio.member(t.ticket.member_id), `${t.id}: no member ${t.ticket.member_id}`)
    assert.deepEqual(Object.keys(t.ticket).sort(), ['booking_id', 'category', 'detail', 'member_id', 'reason', 'what_to_do'])
  }
  const fake = new FakeBatches([(requests) => requests.map((r) => succeeded(r.custom_id, { category: 'other', urgent: false, draft_reply: '', confidence: 'high' }))])
  await sortTickets(studio, forSorting(labeled), fake.client, { pollMs: 0, sleep: async () => {} })
  for (const request of fake.created[0]) {
    const sent = JSON.parse(request.params.messages[0].content as string)
    assert.equal(sent.label, undefined, `${request.custom_id}: the label was sent`)
    assert.ok(!('label' in sent.ticket), `${request.custom_id}: the label was sent`)
  }
})

test("step 34: the README's table is the committed runs, scored in code", () => {
  const labeled = JSON.parse(readFileSync(join(ROOT, 'evals', 'sort-check', 'labeled.json'), 'utf8')) as LabeledTicket[]
  const dir = join(ROOT, 'evals', 'sort-check', 'runs')
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  assert.equal(files.length, 3, 'three runs of the labelled set')
  const runs: CheckRun[] = files.map((f) => ({ name: f.replace(/\.json$/, ''), sorted: JSON.parse(readFileSync(join(dir, f), 'utf8')).sorted }))
  const table = scoreTable(score(labeled, runs), { threshold: true })
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes(table), `the README should hold the check's table:\n${table}`)
})
