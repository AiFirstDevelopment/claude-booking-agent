import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import { test } from 'node:test'
import { BookingAgent, EFFORT, MODEL } from '../src/agent.ts'
import { Studio } from '../src/studio.ts'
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
