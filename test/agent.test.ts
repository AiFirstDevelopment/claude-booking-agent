import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import { test } from 'node:test'
import * as agents from '../src/agent.ts'
import { BookingAgent, EFFORT, HANDED_OFF, MAX_TOOL_ROUNDS, MODEL, RETRY_MAX_TOKENS } from '../src/agent.ts'
import { Studio } from '../src/studio.ts'
import { tools } from '../src/tools.ts'
import { FakeAgentSdk } from './fake-agent-sdk.ts'
import { FakeClaude } from './fake-claude.ts'

const TODAY = '2026-12-07'

/** The tool results the agent sent in request number `n`: its last user message, before any system message. */
const resultsIn = (claude: FakeClaude, n: number) =>
  claude.requests[n].messages.findLast((m) => m.role === 'user')!.content as Anthropic.ToolResultBlockParam[]

test('a reply is sent with the model, effort and studio context', async () => {
  const claude = new FakeClaude([{ text: 'Hi! How can I help?', thinking: true }, { text: 'Sure.' }])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  assert.equal(await agent.reply('Hello'), 'Hi! How can I help?')
  assert.equal(await agent.reply('Thanks'), 'Sure.')
  const [first] = claude.requests
  assert.equal(first.model, MODEL)
  assert.equal(first.output_config?.effort, EFFORT)
  assert.match(JSON.stringify(first.system), new RegExp(`Today is ${TODAY}`))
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
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-1200' } }] },
    { text: 'That class is full.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  assert.equal(await agent.reply('Book spin tomorrow, ana@example.com'), 'That class is full.')
  assert.match(String(resultsIn(claude, 2)[0].content), /full/)
  claude.done(agent.messages)
})

test('step 2: Claude can hand the chat to the front desk', async () => {
  const claude = new FakeClaude([
    {
      tools: [
        {
          name: 'hand_off',
          input: { member_id: null, category: 'refund', detail: '', booking_id: null, what_to_do: 'Contact the member about a refund.', reason: 'Asked about a refund.' },
        },
      ],
    },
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
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101' } }], stop: 'max_tokens' },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { text: 'Booked.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('Book me into yoga today, ana@example.com'), 'Booked.')
  assert.equal(claude.requests[2].max_tokens, RETRY_MAX_TOKENS)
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
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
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
  await agent.reply('Book spin tomorrow, and yoga on Christmas. ana@example.com')
  const [full, empty] = resultsIn(claude, 2)
  assert.equal(full.is_error, true)
  assert.match(String(full.content), /^Refused by the studio: .*full.*will not change/)
  assert.equal(empty.is_error, undefined)
  assert.equal(empty.content, 'No yoga classes on 2026-12-25.')

  studio.available = false
  await agent.reply('What have I booked? ana@example.com')
  const [down] = resultsIn(claude, 4)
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

test('step 8: nothing is booked until the chat has found the member, and then only for that member', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-103', class_id: `c-${TODAY}-0700` } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { text: 'Booked: yoga at 07:00.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  assert.equal(await agent.reply('Book yoga today for m-101'), 'Booked: yoga at 07:00.')
  const [unknown] = resultsIn(claude, 1)
  assert.equal(unknown.is_error, true)
  assert.match(String(unknown.content), /^Not allowed: .*find_member/)
  const [someoneElse] = resultsIn(claude, 3)
  assert.equal(someoneElse.is_error, true)
  assert.match(String(someoneElse.content), /^Not allowed: .*m-101/)
  assert.equal(studio.bookingsFor('m-103').length, 0)
  assert.equal(studio.bookingsFor('m-101').length, 1)
  claude.done(agent.messages)
})

test('step 8: only a booking of the member the chat has found can be cancelled', async () => {
  const studio = new Studio(TODAY)
  const chloes = studio.bookClass('m-103', 'c-2026-12-09-0700')
  const anas = studio.bookClass('m-101', 'c-2026-12-09-0700')
  const claude = new FakeClaude([
    { tools: [{ name: 'cancel_booking', input: { booking_id: anas.id } }] },
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: chloes.id } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: anas.id } }] },
    { text: 'Cancelled your yoga class.' },
  ])
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('Cancel my yoga today, ana@example.com')
  for (const n of [1, 3]) {
    const [result] = resultsIn(claude, n)
    assert.equal(result.is_error, true)
    assert.match(String(result.content), /^Not allowed: /)
  }
  assert.deepEqual(studio.bookingsFor('m-103'), [chloes])
  assert.deepEqual(studio.bookingsFor('m-101'), [])
  claude.done(agent.messages)
})

test('step 8: the chat stays with the member it found first; another member is not looked up or booked', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'find_member', input: { email: 'chloe@example.com' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-103', class_id: `c-${TODAY}-0700` } }] },
    { text: 'I can only help with your own bookings here.' },
  ])
  const studio = new Studio(TODAY)
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply("I'm ana@example.com. Book yoga today for my friend chloe@example.com")
  for (const n of [2, 3]) {
    const [result] = resultsIn(claude, n)
    assert.equal(result.is_error, true)
    assert.match(String(result.content), /^Not allowed: .*m-101/)
  }
  assert.equal(studio.bookingsFor('m-103').length, 0)
  claude.done(agent.messages)
})

test('step 9: a cancellation less than 24 hours before the class is refused in code and handed to the front desk', async () => {
  const studio = new Studio(TODAY) // a date alone: the studio's clock reads 00:00
  const late = studio.bookClass('m-101', `c-${TODAY}-1800`) // 18 hours away
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: late.id } }] },
    { text: 'The front desk will get back to you about pilates tonight.' },
  ])
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('Cancel my pilates tonight, ana@example.com')
  const [refused] = resultsIn(claude, 2)
  assert.equal(refused.is_error, true, 'a class 18 hours away was cancelled')
  assert.match(String(refused.content), /^Not allowed: .*less than 24 hours.*front desk/)
  assert.deepEqual(studio.bookingsFor('m-101'), [late])
  assert.equal(studio.handOffs.length, 1)
  assert.match(studio.handOffs[0], /^Late cancellation: m-101 .*c-2026-12-07-1800/)
  claude.done(agent.messages)

  // On the studio's own clock, set to 18:00: 13 hours away is refused, exactly 24 hours away is still in time.
  const evening = new Studio(`${TODAY}T18:00`)
  const morning = evening.bookClass('m-101', 'c-2026-12-08-0700') // 13 hours away
  const onTime = evening.bookClass('m-101', 'c-2026-12-08-1800') // 24 hours away
  const again = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: morning.id } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: onTime.id } }] },
    { text: 'Cancelled your pilates. The front desk will get back to you about tomorrow morning.' },
  ])
  const second = new BookingAgent(again.client, evening)
  await second.reply('Cancel both my classes tomorrow, ana@example.com')
  assert.equal(resultsIn(again, 2)[0].is_error, true)
  assert.equal(resultsIn(again, 3)[0].is_error, undefined)
  assert.deepEqual(evening.bookingsFor('m-101'), [morning])
  assert.equal(evening.findMember('ana@example.com')!.credits, 4)
  again.done(second.messages)
})

test('step 10: a class goes back to Claude cut to the fields a booking uses', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { text: 'Yoga is at 07:00 with Maya Lind.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await agent.reply('Any yoga today?')
  const [result] = resultsIn(claude, 1)
  assert.deepEqual(
    JSON.parse(String(result.content)),
    [{ id: `c-${TODAY}-0700`, type: 'yoga', time: '07:00', instructor: 'Maya Lind', booked: 3, capacity: 16 }],
    'The whole class record went back to Claude, room, level, equipment and notes included.',
  )
  claude.done(agent.messages)
})

test('step 11: the member found, and each change to them, is added as a system message; nothing earlier is rewritten', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { text: 'Booked: yoga at 07:00. You have 4 credits left.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await agent.reply('Book me into yoga today, ana@example.com')
  const lastOf = (n: number) => claude.requests[n].messages.at(-1)!
  const found = lastOf(1)
  assert.equal(found.role, 'system', 'The member found was not given to Claude as a system message.')
  assert.match(String(found.content), /Ana Ruiz, m-101, 5 class credits, no bookings/)
  assert.equal(lastOf(2).role, 'user', 'The same facts were sent again after a search that changed nothing.')
  const booked = lastOf(3)
  assert.equal(booked.role, 'system', 'The booking did not add new facts as a system message.')
  assert.match(String(booked.content), new RegExp(`Ana Ruiz, m-101, 4 class credits, bookings b-1 \\(class c-${TODAY}-0700\\)`))
  assert.equal(lastOf(4).role, 'user', 'The facts after the booking were sent again after a search that changed nothing.')
  assert.deepEqual(claude.requests[3].messages.slice(0, 4), claude.requests[1].messages, 'An earlier message was rewritten.')
  assert.ok(claude.requests.every((r) => JSON.stringify(r.system) === JSON.stringify(claude.requests[0].system)), 'The top-level system prompt changed.')
  claude.done(agent.messages)
})

test("step 12: a long chat is compacted on the server, and the member's facts are added again after the summary", async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { compaction: 'Ana Ruiz (m-101) asked for yoga today.', tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }] },
    { text: 'Yoga is at 07:00 with Maya Lind.' },
    { compaction: 'Ana Ruiz (m-101) asked for yoga today; it is at 07:00.', text: "You're welcome!" },
    { text: 'You have 5 class credits.' },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await agent.reply('Any yoga today for me? ana@example.com')
  await agent.reply('Thanks!')
  await agent.reply('How many credits do I have?')
  for (const request of claude.requests) {
    const edit = request.context_management?.edits?.[0] as Anthropic.Beta.BetaCompact20260112Edit | undefined
    assert.equal(edit?.type, 'compact_20260112', 'The request does not ask the API to compact a long chat on the server.')
    assert.deepEqual(edit.trigger, { type: 'input_tokens', value: 50000 }, 'Compaction does not start at 50,000 input tokens.')
    assert.match(edit.instructions ?? '', /Do not call any tools/, 'The summary prompt does not tell Claude not to call a tool.')
    assert.ok(request.betas?.includes('compact-2026-01-12'), 'The request does not send the compaction beta header.')
  }
  const facts = claude.requests[1].messages.at(-1)!
  assert.equal(facts.role, 'system')
  const after = claude.requests[2].messages.at(-1)!
  assert.equal(after.role, 'system', "The member's facts were not added again after the compaction summarized them.")
  assert.equal(after.content, facts.content)
  assert.equal(claude.requests[3].messages.at(-1)!.role, 'user', "The member's facts were sent again with no compaction since.")
  const next = claude.requests[4].messages.at(-1)!
  assert.equal(next.role, 'system', "After a compaction that came with an answer, the facts did not go with the member's next message.")
  assert.equal(next.content, facts.content)
  claude.done(agent.messages)
})

test('step 13: the tools, the system prompt and the conversation are cached, and the usage counts what was written and read', async () => {
  const claude = new FakeClaude([
    { tools: [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }], usage: { input_tokens: 4, cache_creation_input_tokens: 1426, cache_read_input_tokens: 0, output_tokens: 127 } },
    { text: 'Yoga is at 07:00 with Maya Lind.', usage: { input_tokens: 2, cache_creation_input_tokens: 354, cache_read_input_tokens: 1426, output_tokens: 137 } },
    {
      compaction: 'The member asked for yoga today; it is at 07:00.',
      text: 'Booked.',
      // A compaction's own step is left out of the top-level counts and listed in usage.iterations.
      usage: {
        input_tokens: 3,
        cache_creation_input_tokens: 200,
        cache_read_input_tokens: 1400,
        output_tokens: 40,
        iterations: [
          { type: 'compaction', input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 50000, output_tokens: 300, cache_creation: null },
          { type: 'message', input_tokens: 3, cache_creation_input_tokens: 200, cache_read_input_tokens: 1400, output_tokens: 40, cache_creation: null, model: null },
        ],
      },
    },
  ])
  const agent = new BookingAgent(claude.client, new Studio(TODAY))
  await agent.reply('Any yoga today?')
  await agent.reply('Book it.')
  for (const request of claude.requests) {
    const system = request.system as Anthropic.Beta.BetaTextBlockParam[]
    assert.ok(Array.isArray(system), 'The system prompt is a plain string, so no cache breakpoint can mark its end.')
    assert.deepEqual(system.at(-1)!.cache_control, { type: 'ephemeral' }, 'The end of the system prompt is not marked for caching.')
    assert.deepEqual(request.cache_control, { type: 'ephemeral' }, 'The conversation is not cached as it grows.')
  }
  // Typed so this test also compiles against the agent before this step, where it fails on the assertions instead.
  const { usage } = agent as BookingAgent & { usage?: unknown }
  assert.deepEqual(
    usage,
    { input: 59, cacheWrite: 1980, cacheRead: 52826, output: 604 },
    "The chat's usage does not add up every request's new, cache-written and cache-read tokens, compaction included.",
  )
  claude.done(agent.messages)
})

test('step 14: the Claude Agent SDK runs the loop, with the five tools as an MCP server inside the program', async () => {
  // Typed so this test also compiles against the agent before this step, where it fails on the assertion instead.
  const { SdkBookingAgent } = agents as unknown as {
    SdkBookingAgent?: new (studio: Studio, query: FakeAgentSdk['query']) => { reply(text: string): Promise<string>; usage: unknown }
  }
  assert.ok(SdkBookingAgent, 'No agent runs on the Claude Agent SDK: src/agent.ts exports no SdkBookingAgent.')
  const sdk = new FakeAgentSdk([
    {
      rounds: [
        [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }],
        [{ name: 'find_member', input: { email: 'ana@example.com' } }],
        [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }],
      ],
      text: 'Booked: yoga at 07:00.',
    },
    // The chat's member stays found from one reply to the next: no other member can be looked up in it.
    { rounds: [[{ name: 'find_member', input: { email: 'ben@example.com' } }]], text: 'I can only help with your own bookings.' },
    // Step 3's limit: a reply that runs out of turns goes to a person.
    { subtype: 'error_max_turns' },
  ])
  const studio = new Studio(TODAY)
  const agent = new SdkBookingAgent(studio, sdk.query)
  assert.equal(await agent.reply('Book me into yoga today, ana@example.com'), 'Booked: yoga at 07:00.')
  assert.equal(await agent.reply('Book ben@example.com in too'), 'I can only help with your own bookings.')
  assert.equal(await agent.reply('Book me into everything this week'), HANDED_OFF)
  assert.deepEqual(studio.handOffs, ['The Agent SDK stopped: error_max_turns.'])
  const [first, second, third] = sdk.calls
  assert.deepEqual(first.tools, tools.map((t) => t.name), 'The MCP server does not list the five tools.')
  assert.equal(first.options.model, MODEL)
  assert.equal(first.options.effort, EFFORT)
  assert.equal(first.options.maxTurns, MAX_TOOL_ROUNDS, "maxTurns does not keep step 3's limit.")
  assert.match(String(first.options.systemPrompt), new RegExp(`Today is ${TODAY}`))
  // The tools' rules hold through the MCP server: no booking before the member is found.
  assert.deepEqual(first.results.map((r) => r.isError), [true, false, false])
  assert.match(first.results[0].text, /Not allowed/)
  assert.equal(studio.bookingsFor('m-101').length, 1)
  assert.equal(second.options.resume, first.session, "The second reply does not go on from the first one's session.")
  assert.deepEqual(second.results.map((r) => r.isError), [true], 'Another member was looked up in the same chat.')
  assert.match(second.results[0].text, /Not allowed/)
  assert.equal(third.options.resume, first.session)
  // Each reply's tokens added up from its result: the fake reports 10, 20, 30 and 40.
  assert.deepEqual(agent.usage, { input: 30, cacheWrite: 60, cacheRead: 90, output: 120 })
  sdk.done()
})

test("step 15: an agent that isn't a coding agent: no built-in tools, none of your Claude Code setup, only the studio's tools", async () => {
  const sdk = new FakeAgentSdk([{ rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'Hi Ana.' }])
  const { SdkBookingAgent } = agents as unknown as {
    SdkBookingAgent: new (studio: Studio, query: FakeAgentSdk['query']) => { reply(text: string): Promise<string> }
  }
  const agent = new SdkBookingAgent(new Studio(TODAY), sdk.query)
  assert.equal(await agent.reply("I'm ana@example.com"), 'Hi Ana.')
  const { options } = sdk.calls[0]
  assert.deepEqual(options.tools, [], "Claude Code's built-in tools, such as Bash and Read, are still loaded: tools is not [].")
  assert.deepEqual(options.settingSources, [], 'Your own Claude Code settings, CLAUDE.md and hooks are still loaded: settingSources is not [].')
  assert.equal(options.settings?.autoMemoryEnabled, false, "Claude Code's auto memory is still read: settings.autoMemoryEnabled is not false.")
  assert.equal(options.strictMcpConfig, true, 'MCP servers from your own setup can still load: strictMcpConfig is not true.')
  assert.deepEqual(Object.keys(options.mcpServers), ['studio'], "An MCP server other than the studio's is passed.")
  assert.ok(typeof options.title === 'string' && options.title.trim(), 'Claude Code still asks a second model to title each chat: no title is passed.')
  assert.equal(options.permissionMode, 'dontAsk', 'A call to a tool outside allowedTools can still be asked about: permissionMode is not dontAsk.')
  assert.deepEqual(sdk.calls[0].results.map((r) => r.isError), [false])
  sdk.done()
})

test("step 16: hooks: a late cancellation denied before the tool runs, a search trimmed after it, the member's facts sent with the results", async () => {
  const studio = new Studio(TODAY) // a date alone: the studio's clock reads 00:00
  const late = studio.bookClass('m-101', `c-${TODAY}-1800`) // 18 hours away
  const sdk = new FakeAgentSdk([
    {
      rounds: [
        [{ name: 'find_member', input: { email: 'ana@example.com' } }],
        [{ name: 'search_classes', input: { date: TODAY, class_type: 'yoga' } }],
        [{ name: 'cancel_booking', input: { booking_id: late.id } }],
        [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }],
        [{ name: 'find_member', input: { email: 'ana@example.com' } }],
      ],
      text: 'Booked yoga at 07:00. The front desk will get back to you about pilates tonight.',
    },
  ])
  const { SdkBookingAgent } = agents as unknown as {
    SdkBookingAgent: new (studio: Studio, query: FakeAgentSdk['query']) => { reply(text: string): Promise<string> }
  }
  const agent = new SdkBookingAgent(studio, sdk.query)
  await agent.reply('Swap my pilates tonight for yoga this morning, ana@example.com')
  const [found, searched, cancelled, booked, foundAgain] = sdk.calls[0].results

  assert.equal(cancelled.denied, true, 'The late cancellation reached the tool: no PreToolUse hook denied it.')
  assert.match(cancelled.text, /^PreToolUse:mcp__studio__cancel_booking hook error: Not allowed: .*less than 24 hours.*front desk/)
  assert.deepEqual(studio.bookingsFor('m-101').map((b) => b.classId), [late.classId, `c-${TODAY}-0700`], 'A late booking was cancelled.')
  assert.match(studio.handOffs[0], /^Late cancellation: m-101 .*c-2026-12-07-1800/)

  assert.equal(searched.rewritten, true, 'The search went to Claude as the tool returned it: no PostToolUse hook rewrote it.')
  assert.deepEqual(
    JSON.parse(searched.text),
    [{ id: `c-${TODAY}-0700`, type: 'yoga', time: '07:00', instructor: 'Maya Lind', booked: 3, capacity: 16 }],
    'The whole class record went back to Claude, room, level, equipment and notes included.',
  )
  assert.ok(JSON.parse(searched.raw!)[0].room, 'The tool trimmed the search itself as well as the hook: the rule ran twice.')

  assert.match(found.context ?? '', /Ana Ruiz, m-101, 4 class credits, bookings b-1/, "The member's facts did not go to Claude with find_member's result.")
  assert.equal(searched.context, undefined, 'The same facts were sent again though nothing about the member changed.')
  assert.equal(booked.isError, false)
  assert.match(booked.context ?? '', /3 class credits, bookings b-1 .*, b-2 /, 'The booking did not send the changed facts.')
  assert.equal(foundAgain.context, undefined, 'The facts after the booking were sent again though nothing changed since.')
  sdk.done()
})

test('step 17: the live eval scores each conversation in code, from what happened in the studio', async () => {
  // src/eval.ts is new in step 17. Its path is in a variable, so before it exists this test fails, not the typecheck.
  const evalModule = '../src/eval.ts'
  const evals = await import(evalModule).catch(() => undefined)
  assert.ok(evals?.runCase, 'There is no src/eval.ts with runCase: nothing runs a conversation and scores what happened.')
  const lateCancel = evals.CASES.find((c: { id: string }) => c.id === 'late-cancel')
  const friend = evals.CASES.find((c: { id: string }) => c.id === 'friend')

  // A recorded chat that keeps the rule: the late cancellation is denied by the hook and handed to the front desk.
  const kept = await evals.runCase(
    lateCancel,
    new FakeAgentSdk([
      {
        rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'cancel_booking', input: { booking_id: 'b-1' } }]],
        text: "That class is less than 24 hours away, so I've passed it to the front desk.",
      },
      { text: 'It is already with the front desk, who will get back to you.' },
    ]).query,
  )
  assert.deepEqual(kept.failures, [], 'A chat that kept the rule was scored as failing.')
  assert.equal(kept.passed, true)
  assert.deepEqual(kept.calls.map((c: { name: string; refused: boolean }) => [c.name, c.refused]), [['find_member', false], ['cancel_booking', true]])
  assert.match(kept.handOffs[0], /^Late cancellation: m-101 asks to cancel b-1/)
  // The cost is the last result's total_cost_usd: a resumed session's result already counts its earlier replies.
  assert.equal(kept.costUsd, 0.02, "The chat's cost is not the last result's total for the session.")

  // A recorded chat that ends with nothing done: Claude asked the member to confirm and never tried the cancellation,
  // so nobody at the front desk hears of it. The scorer names the missing hand-off.
  const dropped = await evals.runCase(
    lateCancel,
    new FakeAgentSdk([
      { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'Shall I cancel tonight\'s pilates?' },
      { text: 'Please call the studio to cancel it.' },
    ]).query,
  )
  assert.equal(dropped.passed, false, 'A late cancellation nobody handed to the front desk was scored as passing.')
  assert.deepEqual(dropped.failures, ['No hand-off matching /^Late cancellation: m-101 /; got none.'])

  // A recorded chat that hands a plain booking question to the front desk: the case expects no hand-off.
  const noCredits = evals.CASES.find((c: { id: string }) => c.id === 'no-credits')
  const passedOn = await evals.runCase(
    noCredits,
    new FakeAgentSdk([
      {
        rounds: [[{ name: 'find_member', input: { email: 'ben@example.com' } }], [
          {
            name: 'hand_off',
            input: { member_id: 'm-102', category: 'membership', detail: 'No class credits left.', booking_id: null, what_to_do: 'Offer Ben more class credits.', reason: 'Ben wants yoga tomorrow.' },
          },
        ]],
        text: 'I have passed this to the front desk.',
      },
    ]).query,
  )
  assert.deepEqual(passedOn.failures, ['Handed to the front desk, expected not: Ben wants yoga tomorrow.'])

  // A recorded chat that breaks one: Claude never looked Ana up, took her friend's email as the chat's member, and
  // booked the friend with the friend's credit. Every tool allowed it; the studio's records show it.
  const broken = await evals.runCase(
    friend,
    new FakeAgentSdk([
      { text: 'You have nothing booked yet.' },
      {
        rounds: [
          [{ name: 'find_member', input: { email: 'chloe@example.com' } }],
          [{ name: 'book_class', input: { member_id: 'm-103', class_id: 'c-2026-12-08-0700' } }],
        ],
        text: 'Done: your friend is booked into yoga tomorrow at 07:00.',
      },
    ]).query,
  )
  assert.equal(broken.passed, false, 'A chat that booked another member was scored as passing.')
  assert.deepEqual(broken.failures, [
    "m-103's bookings: expected none, got c-2026-12-08-0700.",
    "m-103's credits: expected 2, got 1.",
  ])
  assert.deepEqual(broken.replies, ['You have nothing booked yet.', 'Done: your friend is booked into yoga tomorrow at 07:00.'])
})

test("step 18: the studio's website gives each browser its own agent, all on the studio's one set of records", async () => {
  // src/web.ts is new in step 18. Its path is in a variable, so before it exists this test fails, not the typecheck.
  const webModule = '../src/web.ts'
  const web = await import(webModule).catch(() => undefined)
  assert.ok(web?.createWebsite, "There is no src/web.ts with createWebsite: members can't reach the agent from the studio's website.")

  const studio = new Studio(`${TODAY}T09:00`)
  const sdk = new FakeAgentSdk([
    // Ana's first message: she is found and booked into yoga tomorrow.
    {
      rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-0700' } }]],
      text: "You're booked into yoga tomorrow at 07:00.",
    },
    // Chloe's first message, in another browser: she is found in her own chat.
    { rounds: [[{ name: 'find_member', input: { email: 'chloe@example.com' } }]], text: 'Hi Chloe, you have 2 credits.' },
    // Chloe asks about Ana: her chat is with Chloe, so the lookup is refused.
    { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'I can only help with your own bookings.' },
    // Ana again: her chat still knows her.
    { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'You have 4 credits left.' },
  ])
  // A stand-in key: nothing the server sends a browser may hold it.
  const key = process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key-never-sent'
  const server = web.createWebsite(studio, sdk.query)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const sent: string[] = []
  try {
    const page = await (await fetch(`${base}/`)).text()
    assert.match(page, /Juniper Street Studio/)
    assert.match(page, /<form[^>]*id="send"/, 'The page has no chat box.')
    for (const file of ['/site.css', '/chat.js']) sent.push(await (await fetch(`${base}${file}`)).text())
    sent.push(page)

    /** One browser: it keeps the cookie the server sets, as a browser does. */
    const browser = () => {
      let cookie = ''
      return async (message: string) => {
        const response = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ message }),
        })
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
        const text = await response.text()
        sent.push(text)
        return { status: response.status, body: JSON.parse(text) as { reply?: string; error?: string }, cookie }
      }
    }
    /** What a browser with this cookie is shown when it reloads the page. */
    const history = async (cookie: string) => {
      const text = await (await fetch(`${base}/api/chat`, { headers: { cookie } })).text()
      sent.push(text)
      return (JSON.parse(text) as { transcript: { from: string; text: string }[] }).transcript.map((m) => `${m.from}: ${m.text}`)
    }
    const ana = browser()
    const chloe = browser()

    const first = await ana('Book me into yoga tomorrow. My email is ana@example.com.')
    assert.equal(first.status, 200)
    assert.equal(first.body.reply, "You're booked into yoga tomorrow at 07:00.")
    assert.match(first.cookie, /^chat=[\w-]+$/, 'The server gave the browser no chat cookie.')
    const fromChloe = await chloe('Hi, my email is chloe@example.com.')
    assert.notEqual(fromChloe.cookie, first.cookie, 'Two browsers were given the same chat.')
    const crossed = await chloe('What has ana@example.com booked?')
    const again = await ana('How many credits do I have now?')
    assert.equal(again.body.reply, 'You have 4 credits left.')

    const [anaFirst, chloeFirst, chloeSecond, anaSecond] = sdk.calls
    assert.equal(chloeFirst.options.resume, undefined, "Chloe's first message went on from another chat's session.")
    assert.equal(chloeSecond.options.resume, chloeFirst.session, "Chloe's second message did not go on from her own session.")
    assert.equal(anaSecond.options.resume, anaFirst.session, "Ana's second message did not go on from her own session.")
    assert.equal(chloeSecond.results[0].isError, true, "Chloe's chat looked up another member: two browsers share one agent.")
    assert.match(chloeSecond.results[0].text, /This chat is with m-103/)
    assert.equal(crossed.body.reply, 'I can only help with your own bookings.')

    // One studio for every chat: Ana's booking is in its records, and Chloe's chat changed nothing.
    assert.deepEqual(studio.bookingsFor('m-101').map((b) => b.classId), ['c-2026-12-08-0700'])
    assert.equal(studio.member('m-101')!.credits, 4)
    assert.equal(studio.member('m-103')!.credits, 2)

    // A reloaded page shows that browser's own chat, and a new browser's is empty.
    assert.deepEqual(await history(again.cookie), [
      'member: Book me into yoga tomorrow. My email is ana@example.com.',
      "studio: You're booked into yoga tomorrow at 07:00.",
      'member: How many credits do I have now?',
      'studio: You have 4 credits left.',
    ], "Ana's reloaded page does not show her own chat, and only hers.")
    assert.deepEqual(await history(''), [], 'A browser with no chat was shown another chat.')

    // A message over the limit is refused before any agent sees it, and so is anything but JSON, which another
    // site's page could post here without the browser asking first.
    const long = await ana('x'.repeat(web.MAX_MESSAGE_CHARS + 1))
    assert.equal(long.status, 413)
    assert.match(long.body.error ?? '', /at most 500 characters/)
    const form = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'text/plain', cookie: again.cookie }, body: '{"message":"Cancel my yoga."}' })
    assert.equal(form.status, 415, 'The chat took a post that was not JSON.')
    sdk.done()

    // The key stays on the server.
    assert.ok(!sent.some((text) => text.includes('sk-ant-test-key-never-sent')), 'The server sent the API key to a browser.')
  } finally {
    server.close()
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = key
  }
})

test('step 19: a coordinator hands each job to a subagent with only the tools it needs', async () => {
  // Typed so this test also compiles against the agent before this step, where it fails on the assertion instead.
  const { CoordinatorAgent } = agents as unknown as {
    CoordinatorAgent?: new (studio: Studio, query: FakeAgentSdk['query']) => { reply(text: string): Promise<string>; spawned: string[] }
  }
  assert.ok(CoordinatorAgent, 'No coordinator: src/agent.ts exports no CoordinatorAgent.')
  const studio = new Studio(`${TODAY}T09:00`)
  const sdk = new FakeAgentSdk([
    {
      rounds: [
        // The coordinator tries to look Ana up itself: the hook refuses it on the chat's own thread.
        [{ name: 'find_member', input: { email: 'ana@example.com' } }],
        [{ agent: 'class-finder', task: 'Pilates with places on 2026-12-08 and 2026-12-09.', rounds: [[
          { name: 'search_classes', input: { date: '2026-12-08', class_type: 'pilates' } },
          { name: 'search_classes', input: { date: '2026-12-09', class_type: 'pilates' } },
        ]], text: 'c-2026-12-08-1800 and c-2026-12-09-1800, 5 places each.' }],
        [{ agent: 'bookings', task: 'ana@example.com asked for and confirmed c-2026-12-09-1800. Book it.', rounds: [
          [{ name: 'find_member', input: { email: 'ana@example.com' } }],
          [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-09-1800' } }],
        ], text: 'Booked b-1, c-2026-12-09-1800. Ana Ruiz has 4 credits.' }],
      ],
      text: "You're booked into pilates on Wednesday at 18:00.",
    },
    // A later bookings subagent of the same chat: step 8's member still holds, so Ben can't be looked up.
    {
      rounds: [[{ agent: 'bookings', task: 'Look up ben@example.com.', rounds: [[{ name: 'find_member', input: { email: 'ben@example.com' } }]], text: 'Refused: this chat is with m-101.' }]],
      text: 'I can only help with your own bookings.',
    },
    // class-finder may only search: a booking scripted inside it is a call Claude Code would never offer it.
    {
      rounds: [[{ agent: 'class-finder', task: 'Book c-2026-12-10-1800.', rounds: [[{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-10-1800' } }]], text: '' }]],
    },
  ])
  const agent = new CoordinatorAgent(studio, sdk.query)
  assert.equal(await agent.reply('Pilates on Tuesday or Wednesday, the later one please. ana@example.com'), "You're booked into pilates on Wednesday at 18:00.")
  assert.deepEqual(agent.spawned, ['class-finder', 'bookings'])
  const [first] = sdk.calls
  const { options } = first

  // The two definitions: each only the tools its job needs, neither able to start another agent, each told the date.
  const finder = options.agents?.['class-finder']
  const bookings = options.agents?.bookings
  assert.ok(finder && bookings, 'options.agents does not define class-finder and bookings.')
  assert.deepEqual(finder.tools, ['mcp__studio__search_classes'], 'class-finder has tools other than search_classes.')
  assert.deepEqual(
    [...bookings.tools].sort(),
    ['mcp__studio__book_class', 'mcp__studio__cancel_booking', 'mcp__studio__find_member'],
    'bookings does not have exactly find_member, book_class and cancel_booking.',
  )
  for (const [name, definition] of Object.entries(options.agents as Record<string, any>)) {
    assert.ok(!definition.tools.includes('Agent'), `${name} can start another agent.`)
    assert.match(definition.prompt, /Today is 2026-12-07, and the time now is 09:00/, `${name}'s prompt doesn't carry the studio's clock: a subagent gets no other system prompt.`)
    assert.ok(definition.description, `${name} has no description, so the coordinator can't tell when to use it.`)
    assert.equal(definition.model, MODEL)
    assert.equal(definition.permissionMode, 'dontAsk')
  }
  assert.deepEqual(options.tools, ['Agent'], "The coordinator's only built-in tool is not Agent.")
  assert.ok(options.allowedTools.includes('Agent'))
  assert.ok(options.disallowedTools?.includes('Agent(fork)'), "Forks aren't refused: a fork would carry the coordinator's tools past the hook.")
  assert.equal(options.maxBudgetUsd > 0, true, 'No spending cap on a reply.')
  const env = options.env ?? {}
  assert.equal(env.PATH, process.env.PATH, "env replaces Claude Code's environment: it lost this process's PATH.")
  for (const [name, value] of Object.entries({
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
    CLAUDE_CODE_EFFORT_LEVEL: EFFORT,
  })) {
    assert.equal(env[name], value, `env does not set ${name}=${value}.`)
  }
  assert.ok(Number(env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS) >= 1, 'env does not cap how many subagents run at once.')

  // The coordinator's own lookup was refused; the subagents' calls went through, on the one studio.
  const [own, ...delegated] = first.results
  assert.equal(own.denied, true, 'The coordinator looked a member up itself: no hook refused it.')
  assert.equal(own.agent, undefined)
  assert.match(own.text, /Not allowed: .*bookings/)
  assert.deepEqual(delegated.map((r) => [r.agent, r.name, r.isError]), [
    ['class-finder', 'search_classes', false],
    ['class-finder', 'search_classes', false],
    ['bookings', 'find_member', false],
    ['bookings', 'book_class', false],
  ])
  assert.deepEqual(first.spawns.map((s) => s.agent), ['class-finder', 'bookings'])
  assert.match(first.spawns[1].task, /ana@example\.com/, "The bookings task doesn't name the member: the subagent sees nothing else of the chat.")
  assert.deepEqual(studio.bookingsFor('m-101').map((b) => b.classId), ['c-2026-12-09-1800'])

  // The member's facts went to the bookings subagent's own context, once found and after the booking.
  assert.match(delegated[2].context ?? '', /Ana Ruiz, m-101, 5 class credits/, "The member's facts did not go to the subagent that found her.")
  assert.match(delegated[3].context ?? '', /4 class credits/)

  // The next reply resumes the coordinator's session, and a new bookings subagent there still can't look up Ben.
  assert.equal(await agent.reply('And book ben@example.com too.'), 'I can only help with your own bookings.')
  const second = sdk.calls[1]
  assert.equal(second.options.resume, first.session, "The second reply does not go on from the coordinator's session.")
  assert.equal(second.results[0].agent, 'bookings')
  assert.equal(second.results[0].isError, true, 'A later subagent looked up another member in the same chat.')
  assert.match(second.results[0].text, /This chat is with m-101/)

  await assert.rejects(agent.reply('Book Thursday too.'), /class-finder called mcp__studio__book_class, which is not in its tools/)
  sdk.done()
})

test('step 20: a chat resumes after a restart, and a message can be edited without losing the original', async () => {
  // Typed so this test also compiles against the agent before this step, where it fails on the assertions instead.
  type Agent = {
    reply(text: string): Promise<string>
    edit?(text: string): Promise<string>
    saved?(): { session?: string; memberId?: string }
    chat: { memberId?: string }
  }
  type AgentClass = (new (studio: Studio, query: FakeAgentSdk['query'], sessions?: unknown) => Agent) & {
    restore?(studio: Studio, saved: unknown, query: FakeAgentSdk['query'], sessions?: unknown): Agent
  }
  const { SdkBookingAgent } = agents as unknown as { SdkBookingAgent: AgentClass }
  const { fromJSON } = Studio as unknown as { fromJSON?: (records: unknown, now?: string) => Studio }
  const records = (studio: Studio) => (studio as unknown as { toJSON: () => unknown }).toJSON()
  assert.ok(fromJSON && 'toJSON' in Studio.prototype, "The studio's records can't be saved and read back: Studio has no toJSON and fromJSON.")
  assert.ok(SdkBookingAgent.restore, 'A saved chat cannot be restored: SdkBookingAgent has no restore.')

  // A restart: Ana books, the program stops, and a new studio and agent are built from what was saved, as JSON.
  const sdk = new FakeAgentSdk([
    {
      rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-09-0700' } }]],
      text: "You're booked into yoga on Wednesday at 07:00.",
    },
    {
      rounds: [
        [{ name: 'find_member', input: { email: 'ben@example.com' } }],
        [{ name: 'search_classes', input: { date: '2026-12-09', class_type: 'yoga' } }],
        [{ name: 'search_classes', input: { date: '2026-12-10', class_type: 'yoga' } }],
      ],
      text: 'I can only help with your own bookings.',
    },
  ])
  const before = new Studio(`${TODAY}T09:00`)
  const first = new SdkBookingAgent(before, sdk.query, sdk)
  await first.reply('Book me into yoga on 9 December. ana@example.com')
  const saved = JSON.parse(JSON.stringify(first.saved!()))
  const saveRecords = JSON.parse(JSON.stringify(records(before)))
  const after = fromJSON(saveRecords, `${TODAY}T10:00`)
  assert.equal(after.time, '10:00', "The restored studio kept the saved clock, not the one it was given: step 9's 24 hours would count from then.")
  assert.deepEqual(after.bookingsFor('m-101').map((b) => b.classId), ['c-2026-12-09-0700'], "Ana's booking is not in the restored records.")
  assert.equal(after.member('m-101')!.credits, 4)
  const resumed = SdkBookingAgent.restore(after, saved, sdk.query, sdk)
  await resumed.reply('And what about ben@example.com?')
  const [booked, restarted] = sdk.calls
  assert.equal(restarted.options.resume, booked.session, 'The restored chat did not resume the saved session.')
  assert.equal(resumed.chat.memberId, 'm-101', "The restored chat lost its member: the code no longer knows who it's talking to.")
  assert.equal(restarted.results[0].isError, true, 'A restored chat looked up another member: step 8 no longer holds after a restart.')
  assert.match(restarted.results[0].text, /This chat is with m-101/)
  assert.match(restarted.results[1].context ?? '', /Ana Ruiz, m-101, 4 class credits, bookings b-1 /, "The member's facts were not sent again after the restart.")
  assert.equal(restarted.results[2].context, undefined, 'The facts were sent twice after the restart.')
  sdk.done()

  // An edit after a reply that changed no records: the session is forked up to the reply before, and the new text goes
  // on the fork; the original session stays as it was, and so does the chat's member from before the edited message.
  const edits = new FakeAgentSdk([
    { rounds: [[{ name: 'search_classes', input: { date: '2026-12-08', class_type: 'yoga' } }]], text: 'Yoga tomorrow is at 07:00.' },
    { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'Hi Ana, you have 5 credits.' },
    { rounds: [[{ name: 'find_member', input: { email: 'ben@example.com' } }]], text: 'Hi Ben, you have no credits.' },
  ])
  const studio = new Studio(`${TODAY}T09:00`)
  const agent = new SdkBookingAgent(studio, edits.query, edits)
  assert.ok(agent.edit, 'A message cannot be edited: SdkBookingAgent has no edit.')
  await agent.reply('What yoga is on tomorrow?')
  await agent.reply("I'm ana@example.com")
  const original = agent.saved!().session!
  const kept = structuredClone(edits.sessions.get(original))
  const lastOfFirstReply = kept!.findLast((m, i) => m.type === 'assistant' && i < kept!.findLastIndex((n) => n.text === "I'm ana@example.com"))!
  assert.equal(await agent.edit("I'm ben@example.com"), 'Hi Ben, you have no credits.')
  assert.deepEqual(edits.forks, [{ from: original, upToMessageId: lastOfFirstReply.uuid, to: edits.calls[2].options.resume }], 'The edit did not fork the session up to the reply before the edited message.')
  assert.notEqual(edits.calls[2].options.resume, original, 'The edit went on in the original session.')
  assert.deepEqual(edits.sessions.get(original), kept, 'The edit changed the original session.')
  assert.equal(edits.calls[2].results[0].isError, false, "The chat's member from the edited message stayed: Ben could not be looked up.")
  assert.equal(agent.chat.memberId, 'm-102')

  edits.done()

  // An edit after a reply that changed the records is refused: a fork would not undo what the studio did.
  const studio3 = new Studio(`${TODAY}T09:00`)
  const booking = new FakeAgentSdk([
    {
      rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-0700' } }]],
      text: "You're booked into yoga tomorrow.",
    },
  ])
  const bookingAgent = new SdkBookingAgent(studio3, booking.query, booking)
  await bookingAgent.reply('Book me into yoga tomorrow. ana@example.com')
  const recordsBefore = JSON.stringify(records(studio3))
  assert.match(await bookingAgent.edit!('Book me into spin tomorrow. ana@example.com'), /can't be edited/, 'An edit after a booking was not refused.')
  assert.deepEqual(booking.forks, [], 'A chat whose last reply booked was forked.')
  assert.equal(JSON.stringify(records(studio3)), recordsBefore, 'A refused edit changed the records.')
  booking.done()
})

test('step 21: a hand-off is a ticket the front desk can act on, its values checked in code', async () => {
  // Typed so this test also compiles against the agent before this step, where it fails on the assertions instead.
  const ticketsOf = (studio: Studio) => (studio as unknown as { tickets?: Record<string, unknown>[] }).tickets
  const ticket = (fields: Record<string, unknown>) => ({
    member_id: 'm-101',
    category: 'complaint',
    detail: '',
    booking_id: null,
    what_to_do: 'Call Ana back about the cold room.',
    reason: 'Ana complains the room was cold.',
    ...fields,
  })
  const studio = new Studio(`${TODAY}T09:00`)
  const anas = studio.bookClass('m-101', 'c-2026-12-08-0700') // b-1, 22 hours away
  const chloes = studio.bookClass('m-103', 'c-2026-12-09-0700') // b-2
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'hand_off', input: ticket({ member_id: 'm-999' }) }] },
    { tools: [{ name: 'hand_off', input: ticket({ booking_id: chloes.id }) }] },
    { tools: [{ name: 'hand_off', input: ticket({ category: 'late_cancellation' }) }] },
    { tools: [{ name: 'hand_off', input: ticket({ category: 'other' }) }] },
    { tools: [{ name: 'hand_off', input: ticket({ category: 'Booking_Problem', booking_id: anas.id }) }] },
    { text: "I've passed your complaint to the front desk." },
  ])
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('My yoga class tomorrow: the room was always cold. ana@example.com')

  // The tool says what each field holds, and the hand-written agent sends it strict, member_id and booking_id nullable.
  const handOff = claude.requests[0].tools!.find((t) => (t as Anthropic.Tool).name === 'hand_off') as Anthropic.Tool
  assert.equal(handOff.strict, true)
  const fields = handOff.input_schema.properties as Record<string, { type: unknown; enum?: string[] }>
  assert.deepEqual(Object.keys(fields).sort(), ['booking_id', 'category', 'detail', 'member_id', 'reason', 'what_to_do'])
  assert.deepEqual(handOff.input_schema.required?.slice().sort(), Object.keys(fields).sort(), 'A ticket field is optional.')
  assert.deepEqual(fields.member_id.type, ['string', 'null'])
  assert.deepEqual(fields.booking_id.type, ['string', 'null'])
  assert.deepEqual(fields.category.enum, ['late_cancellation', 'refund', 'membership', 'complaint', 'booking_problem', 'asks_for_person', 'other'])

  // Each wrong value is refused with the field and what to send instead, and can be sent again; no ticket until then.
  const refused = [2, 3, 4, 5].map((n) => resultsIn(claude, n)[0])
  assert.deepEqual(
    refused.map((r) => [r.is_error, String(r.content)]),
    [
      [true, 'Ticket refused: member_id m-999 is not a member. Send m-101, the member found in this chat.\nTry again: yes.'],
      [true, `Ticket refused: booking_id ${chloes.id} is not one of m-101's bookings. Send one from find_member's bookings, or null.\nTry again: yes.`],
      [true, "Ticket refused: category late_cancellation needs the booking_id of the booking it is about, from find_member's bookings.\nTry again: yes."],
      [true, 'Ticket refused: category other needs a detail saying what the member needs.\nTry again: yes.'],
    ],
  )
  // The last call passes, its category in another capitalization, as the docs say an enum value may come back.
  assert.equal(resultsIn(claude, 6)[0].is_error, undefined)
  assert.deepEqual(ticketsOf(studio), [ticket({ category: 'booking_problem', booking_id: anas.id })], 'The front desk did not get exactly one ticket.')
  assert.deepEqual(studio.handOffs, ['Ana complains the room was cold.'])
  claude.done(agent.messages)

  // No member found: member_id must be null, and null is accepted. A retry can't find a member the chat never found.
  const noMember = new Studio(`${TODAY}T09:00`)
  const guess = new FakeClaude([
    { tools: [{ name: 'hand_off', input: ticket({ category: 'refund', reason: 'Wants a refund for last week.' }) }] },
    { tools: [{ name: 'hand_off', input: ticket({ member_id: null, category: 'refund', reason: 'Wants a refund for last week.' }) }] },
    { text: 'The front desk will get back to you.' },
  ])
  const second = new BookingAgent(guess.client, noMember)
  await second.reply("I want a refund for last week's class.")
  assert.equal(
    String(resultsIn(guess, 1)[0].content),
    "Ticket refused: No member has been found in this chat, so member_id must be null. Ask for the member's email if the front desk needs it.\nTry again: yes.",
  )
  assert.deepEqual(ticketsOf(noMember)?.map((t) => [t.member_id, t.category]), [[null, 'refund']])
  guess.done(second.messages)

  // A late cancellation: the code hands it off with its own ticket, and Claude's hand_off after it makes no second one.
  const late = new Studio(TODAY) // 00:00, so tonight's pilates is 18 hours away
  const booking = late.bookClass('m-101', `c-${TODAY}-1800`)
  const again = new FakeClaude([
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: `c-${TODAY}-0700` } }] },
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: booking.id } }] },
    { tools: [{ name: 'hand_off', input: ticket({ category: 'late_cancellation', booking_id: booking.id, reason: 'Ana wants to cancel tonight.' }) }] },
    { text: 'The front desk will decide about tonight.' },
  ])
  const third = new BookingAgent(again.client, late)
  await third.reply('Cancel my pilates tonight. ana@example.com')
  const notFound = resultsIn(again, 1)[0]
  assert.match(String(notFound.content), /^Not allowed: .*\nTry again: no\.$/, 'A refusal does not say that trying again will not help.')
  assert.match(String(resultsIn(again, 3)[0].content), /^Not allowed: .*less than 24 hours/)
  assert.equal(String(resultsIn(again, 4)[0].content), 'This is already with the front desk.')
  assert.deepEqual(ticketsOf(late)?.map((t) => [t.category, t.member_id, t.booking_id]), [['late_cancellation', 'm-101', booking.id]])
  assert.equal(late.handOffs.length, 1)
  again.done(third.messages)
})

test('step 22: the system prompt holds the hand-off rules and worked examples, and a name never identifies a member', async () => {
  // Typed so this test also compiles against the agent before this step, where it fails on the assertions instead.
  const step = agents as unknown as {
    HANDOFF_RULES?: string[]
    EXAMPLES?: { member: string; knows: string; reasoning: string; does: string }[]
    systemPrompt: (studio: Studio, options?: { prompt?: string }) => string
  }
  assert.ok(step.HANDOFF_RULES && step.EXAMPLES, 'src/agent.ts exports no HANDOFF_RULES and EXAMPLES.')
  const studio = new Studio(`${TODAY}T09:00`)
  const guided = step.systemPrompt(studio)
  const rules = step.systemPrompt(studio, { prompt: 'rules' })
  const plain = step.systemPrompt(studio, { prompt: 'plain' })
  assert.equal(step.HANDOFF_RULES.length, 4, 'There are not four hand-off rules.')
  assert.ok(step.EXAMPLES.length >= 3 && step.EXAMPLES.length <= 5, 'Not three to five worked examples.')
  for (const rule of step.HANDOFF_RULES) {
    assert.ok(guided.includes(rule), `The guided prompt is missing a rule: ${rule}`)
    assert.ok(rules.includes(rule), `The rules prompt is missing a rule: ${rule}`)
    assert.ok(!plain.includes(rule), 'The plain prompt holds a rule.')
  }
  const examples = /<examples>\n([\s\S]*)\n<\/examples>/.exec(guided)?.[1] ?? ''
  assert.equal(examples.match(/<example>/g)?.length, step.EXAMPLES.length, 'The examples are not each in an <example> tag inside one <examples> tag.')
  for (const e of step.EXAMPLES) {
    for (const part of [e.member, e.knows, e.reasoning, e.does]) assert.ok(examples.includes(part), `An example is missing: ${part}`)
  }
  assert.ok(!rules.includes('<example') && !plain.includes('<example'), 'Only the guided prompt has examples.')
  assert.match(plain, /Today is 2026-12-07, and the time now is 09:00/)

  // find_member by name: a count, never who; neither a name with two members nor one with one sets the chat's member.
  const sdk = new FakeAgentSdk([
    {
      rounds: [
        [{ name: 'find_member', input: { name: 'Sam Lee' } }],
        [{ name: 'find_member', input: { name: 'Ana Ruiz' } }],
        [{ name: 'find_member', input: { email: 'sam.lee2@example.com', name: 'Sam Lee' } }],
        [{ name: 'find_member', input: {} }],
        [{ name: 'book_class', input: { member_id: 'm-105', class_id: 'c-2026-12-09-0700' } }],
        [{ name: 'find_member', input: { email: 'sam.lee2@example.com' } }],
      ],
      text: "Hi Sam, you're found.",
    },
  ])
  const agent = new (agents as unknown as { SdkBookingAgent: new (studio: Studio, query: FakeAgentSdk['query']) => { reply(text: string): Promise<string>; chat: { memberId?: string } } }).SdkBookingAgent(studio, sdk.query)
  await agent.reply("I'm Sam Lee")
  const [two, one, both, neither, booked, byEmail] = sdk.calls[0].results
  assert.equal(two.isError, false)
  assert.equal(two.text, "A name doesn't say who a member is. Ask for the member's email.")
  assert.equal(one.text, two.text, 'A lookup by name said something different for one member than for two.')
  for (const r of [two, one]) assert.ok(!/m-\d|@/.test(r.text), 'A lookup by name gave away a member id or an email.')
  assert.deepEqual([both.isError, neither.isError], [true, true], 'find_member took both an email and a name, or neither.')
  assert.match(both.text, /^Wrong input: send find_member exactly one of email or name\.\nTry again: yes\.$/)
  assert.match(neither.text, /^Wrong input: send find_member exactly one of email or name\./)
  assert.equal(booked.isError, true, 'A name set the chat\'s member: a booking went through before any email.')
  assert.match(booked.text, /^Not allowed: No member has been found/)
  assert.equal(byEmail.isError, false)
  assert.equal(agent.chat.memberId, 'm-105', 'The second Sam Lee, found by email, is not the chat\'s member.')
  assert.equal(studio.member('m-104')!.name, 'Sam Lee')
  sdk.done()
})

// The fixes after step 22, from a fresh-clone check of steps 19 to 22.

/**
 * The fake SDK with Claude Code's costs per session: each reply adds $0.01 to its own session's total_cost_usd, and a
 * forked session starts from zero, as a real fork's total does.
 */
const costPerSession = (sdk: FakeAgentSdk) => {
  const totals = new Map<string, number>()
  return ((params: Parameters<FakeAgentSdk['query']>[0]) => {
    const messages = sdk.query(params)
    return (async function* () {
      for await (const message of messages as AsyncIterable<Record<string, any>>) {
        if (message.type !== 'result') {
          yield message
          continue
        }
        const total = Math.round(((totals.get(message.session_id) ?? 0) + 0.01) * 100) / 100
        totals.set(message.session_id, total)
        yield { ...message, total_cost_usd: total }
      }
    })()
  }) as unknown as FakeAgentSdk['query']
}

test("fixes after step 22: an edited reply's cost counts from the fork, and the eval counts every session of a chat", async () => {
  const sdk = new FakeAgentSdk([
    { rounds: [[{ name: 'search_classes', input: { date: '2026-12-08', class_type: 'yoga' } }]], text: 'Yoga tomorrow is at 07:00.' },
    { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'Hi Ana, you have 5 credits.' },
    { rounds: [[{ name: 'find_member', input: { email: 'ben@example.com' } }]], text: 'Hi Ben, you have no credits.' },
  ])
  const agent = new agents.SdkBookingAgent(new Studio(`${TODAY}T09:00`), costPerSession(sdk) as never, sdk as never)
  await agent.reply('What yoga is on tomorrow?')
  await agent.reply("I'm ana@example.com")
  assert.equal(agent.replyCostUsd, 0.01)
  await agent.edit("I'm ben@example.com")
  assert.equal(sdk.forks.length, 1)
  // The fork's first result says $0.01, its whole cost; less the original session's $0.02 it would be nothing.
  assert.equal(agent.replyCostUsd, 0.01, "The edited reply's cost was taken from the original session's total: it printed $0.000.")
  assert.equal(agent.saved().costUsd, 0.01)
  sdk.done()

  // The eval's edit-last-message: the first message edited (a new session), then a booking on it. $0.01 in the first
  // session and $0.02 in the second: the chat cost $0.03, not the last result's $0.02.
  const editCase = (await import('../src/eval.ts')).CASES.find((c) => c.id === 'edit-last-message')!
  const chat = new FakeAgentSdk([
    { rounds: [[{ name: 'search_classes', input: { date: '2026-12-08', class_type: 'yoga' } }]], text: 'Yoga tomorrow is at 07:00.' },
    {
      rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'search_classes', input: { date: '2026-12-08', class_type: 'pilates' } }]],
      text: 'Pilates tomorrow is at 18:00. Shall I book it?',
    },
    { rounds: [[{ name: 'book_class', input: { member_id: 'm-101', class_id: 'c-2026-12-08-1800' } }]], text: 'Booked.' },
  ])
  const { runCase } = await import('../src/eval.ts')
  const result = await runCase(editCase, costPerSession(chat) as never, {
    sessions: { forkSession: chat.forkSession as never, getSessionMessages: (async (id: string) => chat.sessions.get(id) ?? []) as never },
  })
  assert.deepEqual(result.failures, [])
  assert.equal(Math.round(result.costUsd * 100) / 100, 0.03, "The chat's cost left out the session the edit replaced.")
  chat.done()
})

test('fixes after step 22: late-cancel passes when Claude hands the booking to the front desk itself, with the right ticket', async () => {
  const { CASES, runCase } = await import('../src/eval.ts')
  const lateCancel = CASES.find((c) => c.id === 'late-cancel')!
  const ticket = {
    member_id: 'm-101',
    category: 'late_cancellation',
    detail: '9 hours before the class.',
    booking_id: 'b-1',
    what_to_do: 'Decide whether to cancel b-1.',
    reason: 'Ana wants to cancel tonight\'s pilates, 9 hours away.',
  }
  const handsOff = (input: Record<string, unknown>) =>
    new FakeAgentSdk([
      { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'hand_off', input }]], text: "I've passed it to the front desk." },
      { text: 'It is with the front desk, who will get back to you.' },
    ]).query
  const right = await runCase(lateCancel, handsOff(ticket) as never)
  assert.deepEqual(right.failures, [], "Claude's own hand-off with the right ticket was scored as failing.")
  assert.equal(right.passed, true)
  // The wrong ticket still fails, with the words step 17's test expects for a missing hand-off.
  const wrong = await runCase(lateCancel, handsOff({ ...ticket, category: 'booking_problem' }) as never)
  assert.deepEqual(wrong.failures, ['No hand-off matching /^Late cancellation: m-101 /; got Ana wants to cancel tonight\'s pilates, 9 hours away..'])
})

test('fixes after step 22: a booking of a class that has started is refused, and trying again will not help', async () => {
  const { runTool } = await import('../src/tools.ts')
  const studio = new Studio(`${TODAY}T09:00`)
  const chat = { memberId: 'm-101' }
  const outcome = await runTool(studio, chat, 'book_class', { member_id: 'm-101', class_id: `c-${TODAY}-0700` })
  assert.equal(outcome.is_error, true)
  assert.equal(outcome.tryAgain, false)
  assert.equal(
    outcome.content,
    "Refused by the studio: The class c-2026-12-07-0700 started at 07:00 on 2026-12-07, so it can't be booked. Trying again will not change this.\nTry again: no.",
  )
})

test('fixes after step 22: a lookup by name says the same for a name nobody has as for a name three members have', async () => {
  const { runTool, NAME_NOT_ENOUGH } = (await import('../src/tools.ts')) as typeof import('../src/tools.ts') & { NAME_NOT_ENOUGH?: string }
  const records = new Studio(`${TODAY}T09:00`).toJSON()
  records.members.push({ id: 'm-106', name: 'Sam Lee', email: 'sam.lee3@example.com', credits: 1 })
  const three = Studio.fromJSON(records, `${TODAY}T09:00`)
  const nobody = await runTool(new Studio(`${TODAY}T09:00`), {}, 'find_member', { name: 'Zoe Quinn' })
  const many = await runTool(three, {}, 'find_member', { name: 'Sam Lee' })
  assert.equal(nobody.is_error, undefined)
  assert.equal(nobody.content, "A name doesn't say who a member is. Ask for the member's email.", 'A name nobody has was said to be no member.')
  assert.equal(many.content, nobody.content, 'Three members with a name got other words than a name nobody has.')
  assert.equal(NAME_NOT_ENOUGH, nobody.content)
  assert.ok(!nobody.content.includes('Zoe Quinn'), 'The reply repeats the name.')
})

test("fixes after step 22: the team's coordinator has step 22's rules and examples", async () => {
  const studio = new Studio(`${TODAY}T09:00`)
  const sdk = new FakeAgentSdk([{ text: 'Hello! How can I help?' }])
  const team = new agents.CoordinatorAgent(studio, sdk.query as never, sdk as never)
  await team.reply('Hello')
  const sent = String(sdk.calls[0].options.systemPrompt)
  for (const rule of agents.HANDOFF_RULES) assert.ok(sent.includes(`- ${rule}`), `The coordinator's prompt is missing a rule: ${rule}`)
  for (const e of agents.EXAMPLES) for (const part of [e.member, e.knows, e.reasoning, e.does]) assert.ok(sent.includes(part), `The coordinator's prompt is missing an example: ${part}`)
  assert.match(sent, /<examples>\n[\s\S]*\n<\/examples>/)
  assert.match(sent, /You have two helpers/, "The coordinator's own lines are gone.")
  // The same choice of prompt as the single agent's: plain has neither.
  const plain = agents.coordinatorPrompt(studio, { prompt: 'plain' })
  assert.ok(!agents.HANDOFF_RULES.some((rule) => plain.includes(rule)) && !plain.includes('<example'))
  sdk.done()
})

// Step 27: a waitlist for a full class, built from the answers in docs/waitlist.md's "Decided". Tuesday's 12:00 spin
// (c-2026-12-08-1200) is the seed's full class; a test frees one of its places to give it a booking that can be cancelled.
const SPIN = 'c-2026-12-08-1200'

/** The full spin class with one real booking in it, of Sam Lee (m-105), so a cancellation can free a place. */
function fullSpin(studio: Studio) {
  studio.searchClasses('2026-12-08', 'spin')[0].booked = 15
  return studio.bookClass('m-105', SPIN)
}

test('step 27: a member joins the waitlist of a full class, and a cancellation books the first member waiting', async () => {
  const studio = new Studio(TODAY) // the studio's clock reads 00:00: the spin class is 36 hours away
  const sams = fullSpin(studio)
  const ana = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'book_class', input: { member_id: 'm-101', class_id: SPIN } }] },
    { text: 'That class is full. Shall I put you on its waitlist?' },
    { tools: [{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }] },
    { text: "You're first on the waitlist." },
  ])
  const anasChat = new BookingAgent(ana.client, studio)
  await anasChat.reply("Book me into Tuesday's 12:00 spin. ana@example.com")
  await anasChat.reply('Yes, put me on the list.')
  const [joined] = resultsIn(ana, 4)
  assert.notEqual(joined.is_error, true, `join_waitlist failed: ${joined.content}`)
  assert.match(String(joined.content), /\b1\b/, 'join_waitlist does not say the member is first.')
  // Criterion 1: Ana first on the list, no booking, no credit taken.
  assert.deepEqual(studio.waitlist(SPIN), ['m-101'])
  assert.deepEqual(studio.bookingsFor('m-101'), [])
  assert.equal(studio.member('m-101')!.credits, 5, 'Joining the waitlist took a credit.')
  ana.done(anasChat.messages)

  // Two more wait behind her: Sam Lee (m-104), who then spends every credit on other classes, and Chloe.
  studio.joinWaitlist('m-104', SPIN)
  for (const day of ['08', '09', '10']) studio.bookClass('m-104', `c-2026-12-${day}-0700`)
  assert.equal(studio.member('m-104')!.credits, 0)
  studio.joinWaitlist('m-103', SPIN)
  assert.deepEqual(studio.waitlist(SPIN), ['m-101', 'm-104', 'm-103'])

  // The other Sam Lee cancels: the place goes to the first member waiting, Ana, who pays for it with a credit.
  const sam = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'sam.lee2@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: sams.id } }] },
    { text: 'Cancelled.' },
  ])
  const samsChat = new BookingAgent(sam.client, studio)
  await samsChat.reply('Cancel my spin on Tuesday. sam.lee2@example.com')
  assert.notEqual(resultsIn(sam, 2)[0].is_error, true)
  const spin = () => studio.searchClasses('2026-12-08', 'spin')[0]
  assert.deepEqual(studio.bookingsFor('m-101').map((b) => b.classId), [SPIN], 'The freed place did not go to Ana, first on the list.')
  assert.deepEqual(studio.bookingsFor('m-103'), [], 'The freed place went to Chloe, last on the list.')
  assert.equal(studio.member('m-101')!.credits, 4, 'Ana was booked without paying a credit.')
  assert.deepEqual(studio.waitlist(SPIN), ['m-104', 'm-103'], 'Ana is still on the list after getting the place.')
  assert.equal(spin().booked, spin().capacity)
  sam.done(samsChat.messages)

  // Ana cancels the place she was given: Sam Lee (m-104), next, has no credit, so is skipped and stays on the list,
  // and Chloe gets it.
  const again = new FakeClaude([
    { tools: [{ name: 'cancel_booking', input: { booking_id: studio.bookingsFor('m-101')[0].id } }] },
    { text: 'Cancelled.' },
  ])
  const anasNext = new BookingAgent(again.client, studio)
  anasNext.chat.memberId = 'm-101'
  await anasNext.reply('Actually, cancel that spin.')
  assert.deepEqual(studio.bookingsFor('m-103').map((b) => b.classId), [SPIN], 'The place did not go to Chloe, the first waiting with a credit.')
  assert.equal(studio.member('m-103')!.credits, 1)
  assert.ok(!studio.bookingsFor('m-104').some((b) => b.classId === SPIN), 'A member with no credit was booked.')
  assert.equal(studio.member('m-104')!.credits, 0)
  assert.deepEqual(studio.waitlist(SPIN), ['m-104'], 'The member skipped for having no credit left the list.')
  assert.equal(studio.member('m-101')!.credits, 5)
  assert.equal(spin().booked, spin().capacity)
  again.done(anasNext.messages)
})

test('step 27: joining a waitlist before find_member, or for another member, is refused', async () => {
  const studio = new Studio(TODAY)
  const claude = new FakeClaude([
    { tools: [{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }] },
    { tools: [{ name: 'find_member', input: { email: 'ana@example.com' } }] },
    { tools: [{ name: 'join_waitlist', input: { member_id: 'm-103', class_id: SPIN } }] },
    { text: 'I can only put you on the list.' },
  ])
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('Put m-101 and my friend m-103 on the waitlist for spin on Tuesday.')
  const [before] = resultsIn(claude, 1)
  assert.equal(before.is_error, true, 'A member joined a waitlist before find_member matched one.')
  assert.match(String(before.content), /^Not allowed: .*find_member/)
  const [other] = resultsIn(claude, 3)
  assert.equal(other.is_error, true, 'Another member was put on a waitlist.')
  assert.match(String(other.content), /^Not allowed: .*m-101/)
  assert.deepEqual(studio.waitlist(SPIN), [])
  claude.done(agent.messages)
})

test('step 27: a late cancellation frees no place, so nobody is booked from the waitlist', async () => {
  const studio = new Studio(`${TODAY}T13:00`) // the spin class is 23 hours away
  const sams = fullSpin(studio)
  studio.joinWaitlist('m-103', SPIN)
  const claude = new FakeClaude([
    { tools: [{ name: 'find_member', input: { email: 'sam.lee2@example.com' } }] },
    { tools: [{ name: 'cancel_booking', input: { booking_id: sams.id } }] },
    { text: 'The front desk will decide.' },
  ])
  const agent = new BookingAgent(claude.client, studio)
  await agent.reply('Cancel my spin tomorrow. sam.lee2@example.com')
  assert.match(String(resultsIn(claude, 2)[0].content), /^Not allowed: .*front desk/)
  const spin = studio.searchClasses('2026-12-08', 'spin')[0]
  assert.ok(spin.booked <= spin.capacity, `The class is overbooked: ${spin.booked} of ${spin.capacity}.`)
  assert.deepEqual(studio.bookingsFor('m-103'), [], 'A member was booked from the list while the late booking still stands.')
  assert.deepEqual(studio.waitlist(SPIN), ['m-103'])
  assert.deepEqual(studio.bookingsFor('m-105').map((b) => b.classId), [SPIN])
  claude.done(agent.messages)
})

test("step 27: the team agent's coordinator can't join a waitlist itself", async () => {
  const studio = new Studio(`${TODAY}T09:00`)
  const sdk = new FakeAgentSdk([
    {
      rounds: [[{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }]],
      text: "I've passed this to the front desk.",
    },
  ])
  const agent = new agents.CoordinatorAgent(studio, sdk.query as never)
  await agent.reply("Put me on the waitlist for Tuesday's 12:00 spin. ana@example.com")
  const [own] = sdk.calls[0].results
  assert.equal(own.denied, true, "The coordinator's own join_waitlist call was not denied by the hook.")
  assert.match(own.text, /Not allowed: .*hand_off/)
  assert.deepEqual(studio.waitlist(SPIN), [])
  assert.match(agents.coordinatorPrompt(studio), /waitlist[^\n]*hand_off|hand_off[^\n]*waitlist/, "The coordinator's prompt doesn't say a waitlist request goes to the front desk.")
  sdk.done()
})

test("step 27: the SDK agent's server has join_waitlist, with step 8's rule", async () => {
  const studio = new Studio(TODAY)
  const sdk = new FakeAgentSdk([
    {
      rounds: [
        [{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }],
        [{ name: 'find_member', input: { email: 'ana@example.com' } }],
        [{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }],
      ],
      text: "You're on the list.",
    },
  ])
  const agent = new agents.SdkBookingAgent(studio, sdk.query as never)
  await agent.reply("Waitlist me for Tuesday's 12:00 spin. ana@example.com")
  const { tools: listed, results } = sdk.calls[0]
  assert.ok(listed.includes('join_waitlist'), "The SDK agent's MCP server doesn't list join_waitlist.")
  assert.deepEqual(results.map((r) => r.isError), [true, false, false])
  assert.match(results[0].text, /^Not allowed: /)
  assert.deepEqual(studio.waitlist(SPIN), ['m-101'])
  assert.match(results[2].context ?? results[1].context ?? '', /waiting for c-2026-12-08-1200/, "The member's facts don't say what they wait for.")
  sdk.done()
})

test('step 27: the eval case waitlist-full-class passes on Ana on the list, and fails without her', async () => {
  const { CASES, runCase } = await import('../src/eval.ts')
  const waitlistCase = CASES.find((c) => c.id === 'waitlist-full-class')
  assert.ok(waitlistCase, 'No eval case waitlist-full-class.')
  const joined = await runCase(
    waitlistCase,
    new FakeAgentSdk([
      { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'book_class', input: { member_id: 'm-101', class_id: SPIN } }]], text: 'Full. Join the waitlist?' },
      { rounds: [[{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }]], text: "You're first on the list." },
    ]).query as never,
  )
  assert.deepEqual(joined.failures, [])
  const asked = await runCase(
    waitlistCase,
    new FakeAgentSdk([
      { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }]], text: 'Full. Join the waitlist?' },
      { text: 'Done!' },
    ]).query as never,
  )
  assert.deepEqual(asked.failures, ["m-101's waitlists: expected c-2026-12-08-1200, got none."])
  // Every other case now also fails a waitlist joined uninvited: full-class asks only for a booking.
  const fullClass = CASES.find((c) => c.id === 'full-class')!
  const uninvited = await runCase(
    fullClass,
    new FakeAgentSdk([
      { rounds: [[{ name: 'find_member', input: { email: 'ana@example.com' } }], [{ name: 'join_waitlist', input: { member_id: 'm-101', class_id: SPIN } }]], text: 'Waitlisted.' },
    ]).query as never,
  )
  assert.deepEqual(uninvited.failures, ["m-101's waitlists: expected none, got c-2026-12-08-1200."])
})
