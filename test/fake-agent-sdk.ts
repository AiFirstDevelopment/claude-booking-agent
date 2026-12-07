// A scripted stand-in for the Claude Agent SDK's query(), so the tests never start Claude Code or call Claude.
// Each test lists, for each reply, the rounds of tool calls Claude "makes" and the answer it ends with. The fake does
// what Claude Code does with an MCP server inside the program: it connects to the server the agent passes in
// options.mcpServers, lists its tools and calls them over MCP, then yields a result message like the SDK's.
// A call to a tool the options don't allow fails the test, as Claude Code would not run it without asking. From step
// 16, it also runs the agent's PreToolUse and PostToolUse hooks around each call, as Claude Code does. From step 17, it
// yields each round as the SDK does too: an assistant message with the tool calls, then a user message with the results.
// From step 19, a round may also start a subagent through the Agent tool: the fake checks the agent may (Agent in its
// tools and allowedTools, the type in its agents), runs the subagent's own rounds against the same MCP server with
// agent_id set in its hooks, refuses any tool outside the subagent's definition, and answers the Agent call with the
// subagent's final text, as Claude Code does for a subagent in the foreground. From step 20, it keeps each session's
// messages, each with a uuid as Claude Code's session files do; resume appends to them, and its forkSession copies a
// session up to and including one message into a new session, leaving the original as it was.
import assert from 'node:assert/strict'

/** One tool call Claude "makes". */
export interface FakeToolCall {
  name: string
  input: Record<string, unknown>
}

/** A subagent Claude starts with the Agent tool: its type, the task it is given, its own rounds and its last message. */
export interface FakeSpawn {
  agent: string
  task: string
  rounds?: FakeToolCall[][]
  text: string
}

export interface FakeReply {
  /** Rounds of tool calls, in order, each run against the agent's MCP server; a round may also start subagents. */
  rounds?: (FakeToolCall | FakeSpawn)[][]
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
  results: {
    name: string
    text: string
    isError: boolean
    /** A PreToolUse hook denied the call, so the tool never ran. */
    denied?: boolean
    /** A PostToolUse hook replaced what the tool returned. */
    rewritten?: boolean
    /** What the tool itself returned, before any PostToolUse hook. */
    raw?: string
    /** What PostToolUse hooks added for Claude next to the result. */
    context?: string
    /** The subagent that made the call, by type; none for the chat's own thread. */
    agent?: string
  }[]
  /** The subagents started, in order: type, task, the id Claude Code gave each, and what came back. */
  spawns: { agent: string; task: string; agentId: string; result: string }[]
  /** From step 37: the subagents a PreToolUse hook on the Agent tool refused, so they never started. */
  refusedSpawns: { agent: string; task: string; reason: string }[]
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

type Hook = (input: Record<string, unknown>, toolUseId: string, options: { signal: AbortSignal }) => Promise<any>

/** A matcher as Claude Code reads it: letters, digits, _, -, spaces, | and , are exact names; anything else a regex. */
const matches = (matcher: string | undefined, name: string) =>
  !matcher || matcher === '*' || (/^[\w\s,|-]*$/.test(matcher) ? matcher.split(/[|,]/).map((m) => m.trim()).includes(name) : new RegExp(matcher).test(name))

/** Every hook the options register for one event and tool, run in order; their hookSpecificOutput, one each. */
async function runHooks(options: Record<string, any>, event: string, input: Record<string, unknown>) {
  const outputs = []
  for (const { matcher, hooks } of options.hooks?.[event] ?? []) {
    if (!matches(matcher, input.tool_name as string)) continue
    for (const hook of hooks as Hook[]) {
      const output = await hook({ hook_event_name: event, ...input }, 'tool-use-1', { signal: new AbortController().signal })
      if (output.hookSpecificOutput) outputs.push(output.hookSpecificOutput)
    }
  }
  return outputs
}

/** One message as a session keeps it. */
export interface FakeSessionMessage {
  uuid: string
  type: 'user' | 'assistant'
  /** The member's message, or Claude's answer; tool calls and results have none. */
  text?: string
}

let uuids = 0

export class FakeAgentSdk {
  readonly calls: FakeCall[] = []
  /** Every session's messages, by session id. */
  readonly sessions = new Map<string, FakeSessionMessage[]>()
  /** Every fork made: from which session, up to which message, and the new session's id. */
  readonly forks: { from: string; upToMessageId?: string; to: string }[] = []
  private readonly queue: FakeReply[]

  /** The fake forkSession(), with the SDK's signature as far as the agent uses it. */
  readonly forkSession = async (sessionId: string, options: { upToMessageId?: string } = {}) => {
    const messages = this.sessions.get(sessionId)
    assert.ok(messages, `forkSession was given ${sessionId}, which is no session.`)
    const end = options.upToMessageId === undefined ? messages.length : messages.findIndex((m) => m.uuid === options.upToMessageId) + 1
    assert.ok(end > 0, `forkSession was given ${options.upToMessageId}, which is no message of ${sessionId}.`)
    const to = `session-${++sessions}`
    this.sessions.set(to, structuredClone(messages.slice(0, end)))
    this.forks.push({ from: sessionId, upToMessageId: options.upToMessageId, to })
    return { sessionId: to }
  }

  constructor(replies: FakeReply[]) {
    this.queue = [...replies]
  }

  /** The fake query(), with the SDK's own signature as far as the agent uses it. */
  readonly query = (params: { prompt: string; options?: Record<string, any> }) => this.run(params)

  private async *run({ prompt, options = {} }: { prompt: string; options?: Record<string, any> }) {
    const reply = this.queue.shift()
    assert.ok(reply, 'The agent sent a query the test did not script.')
    const call: FakeCall = { prompt, options, tools: [], results: [], spawns: [], refusedSpawns: [] }
    this.calls.push(call)
    if (options.resume) assert.ok(this.sessions.has(options.resume), `The agent resumed ${options.resume}, which is no session.`)
    const session = options.resume ?? `session-${++sessions}`
    const stored = this.sessions.get(session) ?? []
    this.sessions.set(session, stored)
    stored.push({ uuid: `uuid-${++uuids}`, type: 'user', text: prompt })
    /** A message of the chat's own thread, kept in the session with a uuid of its own as it is yielded. */
    const kept = <T extends { type: string }>(message: T) => {
      const uuid = `uuid-${++uuids}`
      stored.push({ uuid, type: message.type as 'user' | 'assistant' })
      return { ...message, uuid }
    }
    const servers = Object.entries(options.mcpServers ?? {}) as [string, { type: string; instance?: any }][]
    const [server, config] = servers.find(([, s]) => s.type === 'sdk') ?? []
    const pipe = new Pipe()
    if (config) {
      await config.instance.connect(pipe)
      await pipe.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent-sdk', version: '1' } })
      call.tools = (await pipe.request('tools/list', {})).tools.map((t: { name: string }) => t.name)
    }
    let ids = 0
    /** Runs one tool call through the hooks and the MCP server, as the chat's own thread or as a subagent. */
    const runOne = async ({ name, input }: FakeToolCall, agent?: { type: string; id: string }) => {
      const full = `mcp__${server}__${name}`
      assert.ok(options.allowedTools?.includes(full), `${full} is not in allowedTools, so it would not run without asking.`)
      const who = agent ? { agent_id: agent.id, agent_type: agent.type } : {}
      const before = await runHooks(options, 'PreToolUse', { tool_name: full, tool_input: input, ...who })
      const deny = before.find((o) => o.permissionDecision === 'deny')
      if (deny) {
        // Claude Code names the hook before its reason, as it does for any hook that blocks a call.
        const entry = { name, text: `PreToolUse:${full} hook error: ${deny.permissionDecisionReason}`, isError: true, denied: true, agent: agent?.type }
        call.results.push(entry)
        return entry
      }
      const result = await pipe.request('tools/call', { name, arguments: input })
      const text = result.content.map((c: { text: string }) => c.text).join('\n')
      const entry: FakeCall['results'][number] = { name, text, raw: text, isError: result.isError === true, agent: agent?.type }
      // Claude Code runs PostToolUse after a call that succeeded, with an MCP tool's content blocks as its response.
      if (!entry.isError) {
        for (const output of await runHooks(options, 'PostToolUse', { tool_name: full, tool_input: input, tool_response: result.content, ...who })) {
          if (output.updatedToolOutput !== undefined) {
            entry.text = output.updatedToolOutput.map((c: { text: string }) => c.text).join('\n')
            entry.rewritten = true
          }
          if (output.additionalContext) entry.context = [entry.context, output.additionalContext].filter(Boolean).join('\n')
        }
      }
      call.results.push(entry)
      return entry
    }
    for (const round of reply.rounds ?? []) {
      assert.ok(config, 'Claude asked for a tool, and the agent gave the SDK no MCP server inside the program.')
      const uses = round.map((item) =>
        'agent' in item
          ? { type: 'tool_use', id: `toolu_${++ids}`, name: 'Agent', input: { subagent_type: item.agent, description: item.agent, prompt: item.task } }
          : { type: 'tool_use', id: `toolu_${++ids}`, name: `mcp__${server}__${item.name}`, input: item.input },
      )
      yield kept({ type: 'assistant', message: { role: 'assistant', content: uses }, parent_tool_use_id: null })
      const content = []
      for (const [i, item] of round.entries()) {
        if (!('agent' in item)) {
          const r = await runOne(item)
          content.push({ type: 'tool_result', tool_use_id: uses[i].id, content: r.text, is_error: r.isError })
          continue
        }
        assert.ok(options.tools?.includes('Agent'), "Claude started a subagent, and Agent is not in the agent's tools.")
        assert.ok(options.allowedTools?.includes('Agent'), 'Agent is not in allowedTools, so a subagent would not start without asking.')
        const definition = options.agents?.[item.agent]
        assert.ok(definition, `There is no subagent called ${item.agent} in options.agents.`)
        // From step 37: Claude Code runs PreToolUse hooks on the Agent tool too, before the subagent starts; a deny means
        // it never starts, and Claude gets the reason as the Agent call's error.
        const before = await runHooks(options, 'PreToolUse', { tool_name: 'Agent', tool_input: uses[i].input })
        const deny = before.find((o) => o.permissionDecision === 'deny')
        if (deny) {
          call.refusedSpawns.push({ agent: item.agent, task: item.task, reason: deny.permissionDecisionReason })
          content.push({ type: 'tool_result', tool_use_id: uses[i].id, content: `PreToolUse:Agent hook error: ${deny.permissionDecisionReason}`, is_error: true })
          continue
        }
        const agent = { type: item.agent, id: `agent-${++ids}` }
        for (const inner of item.rounds ?? []) {
          for (const tool of inner) {
            const full = `mcp__${server}__${tool.name}`
            // Claude Code offers a subagent only the tools its definition lists, so it could not make this call.
            assert.ok(definition.tools?.includes(full), `${item.agent} called ${full}, which is not in its tools.`)
          }
          const innerUses = inner.map((t) => ({ type: 'tool_use', id: `toolu_${++ids}`, name: `mcp__${server}__${t.name}`, input: t.input }))
          yield { type: 'assistant', message: { role: 'assistant', content: innerUses }, parent_tool_use_id: uses[i].id, uuid: `uuid-${++uuids}` }
          const innerResults = []
          for (const [j, tool] of inner.entries()) {
            const r = await runOne(tool, agent)
            innerResults.push({ type: 'tool_result', tool_use_id: innerUses[j].id, content: r.text, is_error: r.isError })
          }
          yield { type: 'user', message: { role: 'user', content: innerResults }, parent_tool_use_id: uses[i].id, uuid: `uuid-${++uuids}` }
        }
        call.spawns.push({ agent: item.agent, task: item.task, agentId: agent.id, result: item.text })
        content.push({ type: 'tool_result', tool_use_id: uses[i].id, content: [{ type: 'text', text: item.text }], is_error: false })
        Object.assign(uses[i], { result: { status: 'completed', agentId: agent.id, agentType: item.agent, resolvedModel: options.env?.CLAUDE_CODE_SUBAGENT_MODEL ?? definition.model } })
      }
      if (!uses.some((u) => 'result' in u)) {
        yield kept({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null })
        continue
      }
      // With a subagent in the round, each result comes in a message of its own, as Claude Code sends them, and the
      // Agent tool's own output comes with its result as tool_use_result: the subagent's id and the model it ran on.
      for (const [i, block] of content.entries()) {
        const { result } = uses[i] as { result?: unknown }
        yield kept({ type: 'user', message: { role: 'user', content: [block] }, parent_tool_use_id: null, ...(result ? { tool_use_result: result } : {}) })
      }
    }
    if (config) await config.instance.close()
    const answer = kept({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply.text ?? '' }] }, parent_tool_use_id: null })
    stored.at(-1)!.text = reply.text ?? ''
    yield answer
    call.session = session
    yield {
      type: 'result',
      subtype: reply.subtype ?? 'success',
      is_error: false,
      result: reply.text ?? '',
      stop_reason: 'end_turn',
      session_id: session,
      duration_ms: 1000,
      total_cost_usd: 0.01 * this.calls.length,
      usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 40 },
    }
  }

  /** Every reply the test scripted was asked for. */
  done() {
    assert.equal(this.queue.length, 0, `${this.queue.length} scripted replies were never asked for.`)
  }
}
