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
