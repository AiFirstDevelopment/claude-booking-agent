// Step 33: the overnight sort, on a stand-in for the Message Batches API (test/fake-batches.ts). Nothing here calls
// Claude: each batch's results are scripted, in the order the API chooses, not the requests'.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  costUsd,
  CUSTOM_ID,
  type DayTicket,
  dueCheck,
  dueFor,
  mergeResend,
  OvernightError,
  type RunRecord,
  runsTable,
  sampleTickets,
  SORT_SCHEMA,
  type Sort,
  sortTickets,
  toResend,
} from '../src/overnight.ts'
import { CATEGORIES, Studio } from '../src/studio.ts'
import { expired, FakeBatches, invalidRequest, serverError, sortMessage, succeeded } from './fake-batches.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const NIGHT = '2026-12-07T22:00'
const fast = { pollMs: 0, sleep: async () => {} }

const day = (n: number): DayTicket[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `t-2026-12-07-${String(i + 1).padStart(2, '0')}`,
    at: `2026-12-07T${String(8 + i).padStart(2, '0')}:00`,
    ticket: {
      member_id: i % 2 ? 'm-101' : null,
      category: 'refund',
      detail: `Ticket ${i + 1}.`,
      booking_id: null,
      what_to_do: 'Decide.',
      reason: 'A member asks for a credit back.',
    },
  }))

/** The sort for a ticket, its reply naming the ticket, so a sort on the wrong ticket shows. */
const sortFor = (id: string): Sort => ({ category: 'refund', urgent: false, draft_reply: `Reply for ${id}.`, confidence: 'high' })

test('step 33: results returned in any order land on their own tickets, matched by custom_id', async () => {
  const tickets = day(5)
  // The API returns the last request's result first, and so on: not the order sent.
  const fake = new FakeBatches([(requests) => [...requests].reverse().map((r) => succeeded(r.custom_id, sortFor(r.custom_id)))])
  const run = await sortTickets(new Studio(NIGHT), tickets, fake.client, fast)
  assert.equal(fake.created.length, 1)
  assert.deepEqual(fake.created[0].map((r) => r.custom_id), tickets.map((t) => t.id))
  assert.equal(run.sorted.length, 5)
  for (const sort of run.sorted) assert.equal(sort.draft_reply, `Reply for ${sort.id}.`, `${sort.id} got another ticket's sort`)
  assert.deepEqual(run.sorted.map((s) => s.id), tickets.map((t) => t.id))
  assert.deepEqual(run.resend, [])
})

test('step 33: --resend sends exactly the server-errored and the expired request; an invalid one is for a person', async () => {
  const tickets = day(5)
  const [a, b, c, d, e] = tickets.map((t) => t.id)
  const fake = new FakeBatches([
    [succeeded(b, sortFor(b)), invalidRequest(e, 'messages.0.content: empty'), expired(d), succeeded(a, sortFor(a)), serverError(c)],
    (requests) => requests.map((r) => succeeded(r.custom_id, sortFor(r.custom_id))),
  ])
  const studio = new Studio(NIGHT)
  const night = await sortTickets(studio, tickets, fake.client, fast)
  assert.deepEqual(night.resend, [c, d])
  assert.deepEqual(night.forPerson, [{ id: e, why: 'Invalid request: messages.0.content: empty' }])

  const again = await sortTickets(studio, toResend(night, tickets), fake.client, fast)
  assert.equal(fake.created.length, 2)
  assert.deepEqual(fake.created[1].map((r) => r.custom_id), [c, d], 'the resend batch should hold exactly the two')
  const merged = mergeResend(night, again, tickets)
  assert.deepEqual(merged.sorted.map((s) => s.id), [a, b, c, d])
  assert.deepEqual(merged.resend, [])
  assert.deepEqual(merged.forPerson.map((p) => p.id), [e])
})

test("step 33: a ticket id that can't be a custom_id is refused before any batch is created, naming it", async () => {
  for (const bad of ['t 2026/12/07 01', 'x'.repeat(65), '']) {
    const tickets = day(3)
    tickets[1] = { ...tickets[1], id: bad }
    const fake = new FakeBatches([])
    await assert.rejects(sortTickets(new Studio(NIGHT), tickets, fake.client, fast), (error: Error) => {
      assert.ok(error instanceof OvernightError)
      assert.ok(error.message.includes(`"${bad}"`), `the message should name ${bad}: ${error.message}`)
      return true
    })
    assert.equal(fake.created.length, 0, 'no batch may be created')
  }
  const twice = day(2)
  twice[1] = { ...twice[1], id: twice[0].id }
  const fake = new FakeBatches([])
  await assert.rejects(sortTickets(new Studio(NIGHT), twice, fake.client, fast), /appears twice/)
  assert.equal(fake.created.length, 0)
})

test('step 33: --due 07:00 says the morning can count on the batch only 24 hours or more ahead', () => {
  const due = dueFor('2026-12-07', '07:00')
  assert.equal(due, '2026-12-08T07:00')
  const early = dueCheck('2026-12-07T06:00', due)
  assert.ok(early.canCount)
  assert.match(early.message, /can count on it/)
  const late = dueCheck('2026-12-07T22:00', due)
  assert.equal(late.canCount, false)
  assert.match(late.message, /only probably/)
  assert.equal(dueCheck('2026-12-07T07:00', due).canCount, true, 'exactly 24 hours is enough')
  assert.equal(dueCheck('2026-12-07T07:01', due).canCount, false)
  assert.equal(dueCheck('2026-12-08T07:30', due).canCount, false)
})

test('step 33: --sample 3 makes three Messages API calls and no batch, and gives their parsed sorts', async () => {
  const tickets = day(5)
  const fake = new FakeBatches([], 2, tickets.slice(0, 3).map((t) => sortMessage(sortFor(t.id))))
  const results = await sampleTickets(new Studio(NIGHT), tickets, 3, fake.client)
  assert.equal(fake.messageCalls.length, 3)
  assert.equal(fake.created.length, 0)
  assert.deepEqual(results.map((r) => r.sort), tickets.slice(0, 3).map((t) => sortFor(t.id)))
})

test("step 33: each request carries everything its sort needs: the ticket, the member's record and the schema", async () => {
  const studio = new Studio(NIGHT)
  studio.bookClass('m-101', 'c-2026-12-08-0700')
  const tickets = day(2)
  const fake = new FakeBatches([(requests) => requests.map((r) => succeeded(r.custom_id, sortFor(r.custom_id)))])
  await sortTickets(studio, tickets, fake.client, fast)
  const [none, member] = fake.created[0].map((r) => r.params)
  for (const params of [none, member]) {
    assert.deepEqual(params.output_config?.format, { type: 'json_schema', schema: SORT_SCHEMA })
    assert.equal(params.tools, undefined, "a batched request can't wait for the studio to run a tool")
  }
  const sent = JSON.parse(member.messages[0].content as string)
  assert.equal(sent.ticket_id, tickets[1].id)
  assert.deepEqual(sent.ticket, tickets[1].ticket)
  assert.deepEqual(sent.member, { id: 'm-101', name: 'Ana Ruiz', credits: 4, bookings: [{ id: 'b-1', class_id: 'c-2026-12-08-0700' }] })
  assert.equal(JSON.parse(none.messages[0].content as string).member, null)
  assert.deepEqual(SORT_SCHEMA.properties.category.enum, [...CATEGORIES])
})

test("step 33: an answer that isn't a sort goes to a person and is not sent again", async () => {
  const tickets = day(2)
  const [a, b] = tickets.map((t) => t.id)
  const cut = sortMessage(sortFor(a))
  cut.stop_reason = 'max_tokens'
  const fake = new FakeBatches([[{ custom_id: a, result: { type: 'succeeded', message: cut } }, succeeded(b, { ...sortFor(b), category: 'parking' as never })]])
  const run = await sortTickets(new Studio(NIGHT), tickets, fake.client, fast)
  assert.deepEqual(run.sorted, [])
  assert.deepEqual(run.resend, [])
  assert.deepEqual(run.forPerson.map((p) => p.id), [a, b])
})

test("step 33: nothing in the members' chat or the pull-request review uses the batch client", () => {
  const files = ['src/agent.ts', 'src/tools.ts', 'src/studio.ts', 'src/main.ts', 'src/web.ts', 'src/web-main.ts', 'src/studio-mcp.ts', 'scripts/review.mjs']
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    assert.ok(!/\bbatches\b/.test(text), `${file} uses the Batches API`)
    assert.ok(!/overnight/.test(text), `${file} reaches the overnight sort`)
  }
})

test("step 33: the day's file holds 40 tickets in step 21's form, each id a custom_id", () => {
  const dir = join(ROOT, 'evals', 'tickets')
  for (const name of readdirSync(dir)) {
    const tickets = JSON.parse(readFileSync(join(dir, name), 'utf8')) as DayTicket[]
    assert.equal(tickets.length, 40, name)
    const studio = new Studio(NIGHT)
    for (const t of tickets) {
      assert.match(t.id, CUSTOM_ID)
      assert.match(t.at, new RegExp(`^${name.slice(0, 10)}T\\d{2}:\\d{2}$`))
      assert.ok(CATEGORIES.includes(t.ticket.category), `${t.id}: ${t.ticket.category}`)
      assert.ok(t.ticket.member_id === null || studio.member(t.ticket.member_id), `${t.id}: no member ${t.ticket.member_id}`)
      assert.deepEqual(Object.keys(t.ticket).sort(), ['booking_id', 'category', 'detail', 'member_id', 'reason', 'what_to_do'])
    }
  }
  assert.ok(existsSync(join(dir, '2026-12-07.json')))
})

test("step 33: the README gives the committed runs: each night's batch, its time and cost, and the same tickets one by one", () => {
  const dir = join(ROOT, 'evals', 'overnight')
  const read = (name: string) => JSON.parse(readFileSync(join(dir, `2026-12-07-${name}.json`), 'utf8')) as RunRecord
  const runs = ['night-1', 'night-2', 'night-3', 'one-by-one'].map((name) => ({ name, record: read(name) }))
  for (const { name, record } of runs) {
    assert.equal(record.mode, name === 'one-by-one' ? 'one-by-one' : 'batch', name)
    assert.equal(record.tickets, 40, name)
    const cents = (usd: number) => Math.round(usd * 10000) / 10000
    assert.equal(record.costUsd, cents(costUsd(record.usage, record.model, record.mode === 'batch')), `${name}: the cost of its tokens`)
    assert.equal(record.oneByOneCostUsd, cents(costUsd(record.usage, record.model, false)), name)
  }
  assert.equal(read('sample').mode, 'sample')
  const table = runsTable(runs)
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes(table), `the README should hold the runs' table:\n${table}`)
})
