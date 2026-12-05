// A scripted stand-in for the Claude Agent SDK's query(), so the tests never start Claude Code or call Claude.
// Each test lists, for each reply, the rounds of tool calls Claude "makes" and the answer it ends with. The fake does
// what Claude Code does with an MCP server inside the program: it connects to the server the agent passes in
// options.mcpServers, lists its tools and calls them over MCP, then yields a result message like the SDK's.
// A call to a tool the options don't allow fails the test, as Claude Code would not run it without asking.
import assert from 'node:assert/strict'

export interface FakeReply {
  /** Rounds of tool calls, in order, each run against the agent's MCP server. */
  rounds?: { name: string; input: Record<string, unknown> }[][]
  /** The answer Claude ends with. */
  text?: string
  /** The result's subtype, in place of success: error_max_turns, for one. */
  subtype?: string
}

/** One query() call: what the agent sent, the tools its server listed, and what each tool call sent back. */
export interface FakeCall {
  prompt: string
  options: Record<string, any>
  tools: string[]
  results: { name: string; text: string; isError: boolean }[]
  /** The session the result named. */
  session?: string
}

interface Message {
  jsonrpc: '2.0'
  id?: number
  method?: string
  params?: unknown
  result?: any
  error?: { message: string }
}

/** Claude Code's end of an MCP connection, in memory: it sends requests to the server and waits for each answer. */
class Pipe {
  onmessage?: (message: Message) => void
  onclose?: () => void
  onerror?: (error: Error) => void
  private ids = 0
  private readonly waiting = new Map<number, (message: Message) => void>()

  async start() {}
  async send(message: Message) {
    if (message.id !== undefined) this.waiting.get(message.id)?.(message)
  }
  async close() {
    this.onclose?.()
  }

  async request(method: string, params: unknown) {
    const id = ++this.ids
    const answer = new Promise<Message>((resolve) => this.waiting.set(id, resolve))
    this.onmessage!({ jsonrpc: '2.0', id, method, params })
    const { result, error } = await answer
    assert.ok(!error, `The MCP server answered ${method} with an error: ${error?.message}`)
    return result
  }
}

let sessions = 0

export class FakeAgentSdk {
  readonly calls: FakeCall[] = []
  private readonly queue: FakeReply[]

  constructor(replies: FakeReply[]) {
    this.queue = [...replies]
  }

  /** The fake query(), with the SDK's own signature as far as the agent uses it. */
  readonly query = (params: { prompt: string; options?: Record<string, any> }) => this.run(params)

  private async *run({ prompt, options = {} }: { prompt: string; options?: Record<string, any> }) {
    const reply = this.queue.shift()
    assert.ok(reply, 'The agent sent a query the test did not script.')
    const call: FakeCall = { prompt, options, tools: [], results: [] }
    this.calls.push(call)
    const servers = Object.entries(options.mcpServers ?? {}) as [string, { type: string; instance?: any }][]
    const [server, config] = servers.find(([, s]) => s.type === 'sdk') ?? []
    const pipe = new Pipe()
    if (config) {
      await config.instance.connect(pipe)
      await pipe.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent-sdk', version: '1' } })
      call.tools = (await pipe.request('tools/list', {})).tools.map((t: { name: string }) => t.name)
    }
    for (const round of reply.rounds ?? []) {
      assert.ok(config, 'Claude asked for a tool, and the agent gave the SDK no MCP server inside the program.')
      for (const { name, input } of round) {
        const full = `mcp__${server}__${name}`
        assert.ok(options.allowedTools?.includes(full), `${full} is not in allowedTools, so it would not run without asking.`)
        const result = await pipe.request('tools/call', { name, arguments: input })
        call.results.push({ name, text: result.content.map((c: { text: string }) => c.text).join('\n'), isError: result.isError === true })
      }
    }
    if (config) await config.instance.close()
    const session = options.resume ?? `session-${++sessions}`
    call.session = session
    yield {
      type: 'result',
      subtype: reply.subtype ?? 'success',
      is_error: false,
      result: reply.text ?? '',
      stop_reason: 'end_turn',
      session_id: session,
      usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 40 },
    }
  }

  /** Every reply the test scripted was asked for. */
  done() {
    assert.equal(this.queue.length, 0, `${this.queue.length} scripted replies were never asked for.`)
  }
}
