import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import { test } from 'node:test'
import { BookingAgent, EFFORT, HANDED_OFF, MAX_TOOL_ROUNDS, MODEL, RETRY_MAX_TOKENS } from '../src/agent.ts'
import { Studio } from '../src/studio.ts'
import { tools } from '../src/tools.ts'
import { FakeClaude } from './fake-claude.ts'

const TODAY = '2026-12-07'

/** The tool results the agent sent in request number `n`. */
const resultsIn = (claude: FakeClaude, n: number) =>
  claude.requests[n].messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]

test('a reply is sent with the model, effort and studio context', async () => {
  const claude = new FakeClaude([{ text: 'Hi! How can I help?', thinking: true }, { text: 'Sure.' }])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  assert.equal(await agent.reply('Hello'), 'Hi! How can I help?')
  assert.equal(await agent.reply('Thanks'), 'Sure.')
  const [first] = claude.requests
  assert.equal(first.model, MODEL)
  assert.equal(first.output_config?.effort, EFFORT)
  assert.match(String(first.system), new RegExp(`Today is ${TODAY}`))
  claude.done(agent.messages)
})

test('a request that fails leaves the chat able to go on', async () => {
  const claude = new FakeClaude([{ error: 'Overloaded' }, { text: 'Hello!' }])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await assert.rejects(agent.reply('Hello'), /Overloaded/)
  assert.equal(await agent.reply('Hello again'), 'Hello!')
  claude.done(agent.messages)
})

test('step 1: Claude asks to search classes, the agent runs the search and sends back what it found', async () => {
  const claude = new FakeClaude([
    { thinking: true, tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { text: 'Yoga is at 07:00 with Maya Lind.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  assert.equal(await agent.reply('Any yoga today?'), 'Yoga is at 07:00 with Maya Lind.')
  assert.ok(claude.requests[0].tools?.some((t) => (t as Anthropic.Tool).name === 'search_classes'))
  const [result] = resultsIn(claude, 1)
  assert.match(String(result.content), new RegExp(`c-${TODAY}-0700`))
  claude.done(agent.messages)
})

test('step 2: the loop keeps going while Claude asks for tools: find the member, search, book', async () => {
  const claude = new FakeClaude([
    { thinking: true, tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { thinking: true, tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { text: 'Booked: yoga at 07:00.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('Book me into yoga today, ana@example.com'), 'Booked: yoga at 07:00.')
  assert.equal(studio.bookingsFor('m-101').length, 1)
  claude.done(agent.messages)
})

test('step 2: a booking the studio refuses comes back to Claude, not a crash', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-1200' } }] },
    { text: 'That class is full.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  assert.equal(await agent.reply('Book spin tomorrow'), 'That class is full.')
  assert.match(String(resultsIn(claude, 1)[0].content), /full/)
  claude.done(agent.messages)
})

test('step 2: Claude can hand the chat to the front desk', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'hand_off', input: { reason: 'Asked about a refund.' } }] },
    { text: 'Someone from the front desk will contact you.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('I want a refund')
  assert.deepEqual(studio.handOffs, ['Asked about a refund.'])
  claude.done(agent.messages)
})

test('step 3: a response cut off by max_tokens is asked for again with more room, never used half-finished', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'book_class', input: { member_id: 'm-101' } }], stop: 'max_tokens' },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { text: 'Booked.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('Book me into yoga today'), 'Booked.')
  assert.equal(claude.requests[1].max_tokens, RETRY_MAX_TOKENS)
  assert.equal(studio.bookingsFor('m-101').length, 1)
  claude.done(agent.messages)
})

test('step 3: a refusal is dropped from the conversation and the chat goes to the front desk', async () => {
  const claude = new FakeClaude([{ text: 'Partial', stop: 'refusal' }, { text: 'Hello!' }])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('...'), HANDED_OFF)
  assert.deepEqual(studio.handOffs, ['Claude declined to answer.'])
  assert.equal(await agent.reply('Hello'), 'Hello!')
  claude.done(agent.messages)
})

test('step 3: a response cut off twice goes to the front desk', async () => {
  const claude = new FakeClaude([{ text: 'A very long', stop: 'max_tokens' }, { text: 'A very very long', stop: 'max_tokens' }])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('Tell me everything'), HANDED_OFF)
  assert.deepEqual(agent.messages, [])
  claude.done(agent.messages)
})

test('step 3: a reply that keeps calling tools stops at the limit, and the chat can go on', async () => {
  const search = { name: 'search_classes', input: { date: TODAY, class_type: 'any' } }
  const claude = new FakeClaude([...Array.from({ length: MAX_TOOL_ROUNDS }, () => ({ tools: [search] })), { text: 'Hello again.' }])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('What is on today?'), HANDED_OFF)
  assert.match(studio.handOffs[0], /rounds of tool calls/)
  assert.equal(await agent.reply('Hello?'), 'Hello again.')
  claude.done(agent.messages)
})

test('step 4: two tool calls in one response are both answered, in one message', async () => {
  const claude = new FakeClaude([
    {
      tools: [
        { name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } },
        { name: 'search_classes', input: { date: '2026-12-08', class_type: 'yoga' } },
      ],
    },
    { text: 'Yoga is at 07:00 both days.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await agent.reply('Yoga today or tomorrow?')
  const results = resultsIn(claude, 1)
  assert.equal(results.length, 2)
  assert.match(String(results[0].content), new RegExp(`c-${TODAY}-0700`))
  assert.match(String(results[1].content), /c-2026-12-08-0700/)
  claude.done(agent.messages)
})

test('step 5: a refusal, an empty result and a timeout each say what they are', async () => {
  const claude = new FakeClaude([
    {
      tools: [
        { name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-1200' } },
        { name: 'search_classes', input: { date: '2026-12-25', class_type: 'yoga' } },
      ],
    },
    { text: 'Spin is full and there is no yoga on Christmas.' },
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { text: 'Our system is slow; please try again.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('Book spin tomorrow, and yoga on Christmas')
  const [full, empty] = resultsIn(claude, 1)
  assert.equal(full.is_error, true)
  assert.match(String(full.content), /^Refused by the studio: .*full.*will not change/)
  assert.equal(empty.is_error, undefined)
  assert.equal(empty.content, 'No yoga classes on 2026-12-25.')

  studio.available = false
  await agent.reply('What have I booked? ana@example.com')
  const [down] = resultsIn(claude, 3)
  assert.equal(down.is_error, true)
  assert.match(String(down.content), /^Temporary failure: .*may work/)
  claude.done(agent.messages)
})

test('step 6: every tool says what it does, when to use it and when to use another, in three sentences or more', () => {
  for (const tool of tools) {
    const sentences = (tool.description ?? '').split(/[.!?](?:\s|$)/).filter((s) => s.trim()).length
    assert.ok(sentences >= 3, `${tool.name} has ${sentences} sentences`)
    for (const [name, property] of Object.entries(tool.input_schema.properties ?? {})) {
      assert.ok((property as { description?: string }).description, `${tool.name}.${name} has no description`)
    }
  }
  const [search, find] = ['search_classes', 'find_member'].map((n) => tools.find((t) => t.name === n)!.description!)
  assert.match(search, /find_member/, 'search_classes says when to use find_member instead')
  assert.match(find, /bookings/, 'find_member says it returns bookings')
})

test('step 7: every tool is strict, so the inputs Claude sends always match its schema', () => {
  for (const tool of tools) {
    assert.equal(tool.strict, true, `${tool.name} is not strict`)
    assert.equal((tool.input_schema as { additionalProperties?: boolean }).additionalProperties, false, `${tool.name} allows extra inputs`)
  }
})
