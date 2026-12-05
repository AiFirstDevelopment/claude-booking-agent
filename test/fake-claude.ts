// A scripted stand-in for the Messages API, so the tests never call Claude and cost nothing.
// Each test lists the responses Claude "sends", in order. Every request the agent makes is also checked against the
// rules of the Messages API, and a request that breaks one fails the test:
//   - no message is empty, and the last one is from the user or a system message after it;
//   - a system message in the conversation comes right after a user message, and ends the request or comes right
//     before Claude's answer;
//   - the tools are the same on every request;
//   - the conversation is only appended to: each request starts with the previous request's messages, then the
//     previous response's content, unchanged (thinking blocks included);
//   - every tool call in a response is answered in the next message, by id, with the tool results before any text;
//   - no forced tool_choice (claude-opus-5-5 answers "any" and "tool" with a 400).
// Two exceptions follow Anthropic's docs: after a response cut off by max_tokens, the same messages may be sent again
// with a higher max_tokens; and after a response the agent can't use (a refusal, a cut-off, or a reply stopped at its
// limit of tool rounds), the unfinished exchange may be dropped, back to the member's message that started it.
import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming
type MessageParam = Anthropic.Beta.BetaMessageParam
type Message = Anthropic.Beta.BetaMessage

export interface FakeTurn {
  /** Text Claude writes. */
  text?: string
  /** Tool calls Claude makes, in order. */
  tools?: { name: string; input: Record<string, unknown> }[]
  /** Why the response stopped; worked out from the content when left out. */
  stop?: Anthropic.StopReason
  /** Starts the response with a compaction block holding this summary, as the API sends when it compacted the chat. */
  compaction?: string
  /** Starts the response with a thinking block, which must come back unchanged. */
  thinking?: boolean
  /** The response's usage, in place of the default 10 input and 10 output tokens. */
  usage?: Partial<Anthropic.Beta.BetaUsage>
  /** The request fails with this error instead, as when the API is down or the key is wrong. */
  error?: string
}

let ids = 0

export function message(turn: FakeTurn): Message {
  const content: unknown[] = []
  if (turn.compaction) content.push({ type: 'compaction', content: turn.compaction, encrypted_content: null })
  if (turn.thinking) content.push({ type: 'thinking', thinking: '', signature: `sig-${++ids}` })
  if (turn.text !== undefined) content.push({ type: 'text', text: turn.text, citations: null })
  for (const tool of turn.tools ?? []) content.push({ type: 'tool_use', id: `toolu_${++ids}`, name: tool.name, input: tool.input })
  return {
    id: `msg_${++ids}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: turn.stop ?? (turn.tools?.length ? 'tool_use' : 'end_turn'),
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 10, ...turn.usage },
  } as unknown as Message
}

const isEmpty = (m: MessageParam) => (typeof m.content === 'string' ? m.content === '' : !m.content?.length)
const calls = (content: MessageParam['content']): Anthropic.Beta.BetaToolUseBlockParam[] =>
  typeof content === 'string' || !content ? [] : content.flatMap((b) => (b.type === 'tool_use' ? [b] : []))

/** The tool calls in `asked` are each answered once, by id, in `answer`, results before any text. */
function checkAnswered(asked: Anthropic.Beta.BetaToolUseBlockParam[], answer: MessageParam | undefined) {
  assert.ok(answer && answer.role === 'user' && Array.isArray(answer.content), 'Tool calls were not answered.')
  const blocks = answer.content as Anthropic.Beta.BetaContentBlockParam[]
  const results = blocks.filter((b): b is Anthropic.Beta.BetaToolResultBlockParam => b.type === 'tool_result')
  assert.deepEqual(
    results.map((r) => r.tool_use_id).sort(),
    asked.map((c) => c.id).sort(),
    'Every tool call must be answered, once, in the next message.',
  )
  assert.ok(blocks.slice(0, results.length).every((b) => b.type === 'tool_result'), 'Tool results must come before any text.')
}

/** A conversation as the agent keeps it between replies: nothing empty, every tool call answered. */
export function checkHistory(messages: MessageParam[]) {
  messages.forEach((m, i) => {
    assert.ok(!isEmpty(m), `Message ${i} is empty.`)
    const asked = calls(m.content)
    if (m.role === 'assistant' && asked.length) checkAnswered(asked, messages[i + 1])
  })
  if (messages.length) assert.equal(messages.at(-1)!.role, 'assistant', 'The conversation ends without an answer.')
}

/** Where the exchange that `messages` ends with began: the member's last message. */
const exchangeStart = (messages: MessageParam[]) =>
  messages.findLastIndex((m) => m.role === 'user' && typeof m.content === 'string')

export class FakeClaude {
  readonly requests: Params[] = []
  private readonly queue: (Message | Error)[]
  private last?: Message

  constructor(turns: FakeTurn[]) {
    this.queue = turns.map((turn) => (turn.error ? new Error(turn.error) : message(turn)))
  }

  readonly messages = {
    create: async (params: Params): Promise<Message> => {
      const request = structuredClone(params)
      this.check(request)
      const next = this.queue.shift()
      assert.ok(next, 'The agent sent a request the test did not script.')
      if (next instanceof Error) throw next
      this.requests.push(request)
      this.last = next
      return structuredClone(next)
    },
  }

  /** The beta client (client.beta.messages), for beta features such as server-side compaction: the same fake. */
  readonly beta = { messages: this.messages }

  /** The fake, typed as the client the agent takes. */
  get client() {
    return this as unknown as Anthropic
  }

  /** Every response the test scripted was used, and the conversation the agent kept is valid. */
  done(history: MessageParam[]) {
    assert.equal(this.queue.length, 0, `${this.queue.length} scripted responses were never requested.`)
    checkHistory(history)
  }

  private check(request: Params) {
    const choice = request.tool_choice?.type
    assert.ok(choice !== 'any' && choice !== 'tool', `tool_choice ${choice} is a 400 on claude-opus-5-5.`)
    request.messages.forEach((m, i) => {
      assert.ok(!isEmpty(m), `Message ${i} is empty.`)
      if (m.role !== 'system') return
      assert.equal(request.messages[i - 1]?.role, 'user', `System message ${i} does not follow a user message.`)
      assert.ok([undefined, 'assistant'].includes(request.messages[i + 1]?.role), `System message ${i} is followed by a ${request.messages[i + 1]?.role} message.`)
    })
    const last = request.messages.findLast((m) => m.role !== 'system')
    assert.equal(last?.role, 'user', 'A request must end with a user message, or a system message after one.')

    const previous = this.requests.at(-1)
    if (!previous || !this.last) return
    assert.deepEqual(request.tools, previous.tools, 'The tools changed between requests.')
    const stop = this.last.stop_reason
    const n = previous.messages.length

    // The same messages again: only to retry a response cut off by max_tokens, with more room.
    if (JSON.stringify(request.messages) === JSON.stringify(previous.messages)) {
      assert.equal(stop, 'max_tokens', 'The same messages were sent again without a cut-off response.')
      assert.ok(request.max_tokens > previous.max_tokens, 'A retry after max_tokens needs a higher max_tokens.')
      return
    }
    // The unfinished exchange dropped, and a new message from the member, perhaps with the member's facts after it.
    const start = exchangeStart(previous.messages)
    const rest = request.messages.slice(start + 1).map((m) => m.role).join(',')
    if ((rest === '' || rest === 'system') && typeof request.messages[start]?.content === 'string') {
      const droppable = ['refusal', 'max_tokens', 'model_context_window_exceeded', 'tool_use'].includes(stop ?? '')
      assert.ok(droppable, `An exchange was dropped after a ${stop} response.`)
      assert.deepEqual(request.messages.slice(0, start), previous.messages.slice(0, start), 'An earlier message was changed.')
      return
    }

    assert.deepEqual(request.messages.slice(0, n), previous.messages, 'An earlier message was changed or removed.')
    assert.deepEqual(
      request.messages[n],
      { role: 'assistant', content: this.last.content },
      "Claude's last response was not sent back unchanged.",
    )
    const asked = calls(this.last.content as Anthropic.Beta.BetaContentBlockParam[])
    if (asked.length) checkAnswered(asked, request.messages[n + 1])
    else {
      // The member's next message, and after it perhaps the member's facts, added again after a compaction.
      const after = request.messages.slice(n + 1).map((m) => m.role).join(',')
      assert.ok(after === 'user' || after === 'user,system', "Only the member's next message may follow an answer.")
    }
  }
}
