# How the tests work

`npm test` runs `tsc`, then `node --test` on the files `package.json` lists. No test calls Claude: one of two scripted
fakes answers instead, and checks what the agent sends.

## The two fakes

- `test/fake-claude.ts`, `FakeClaude`: stands in for the Messages API, for the hand-written agent (`BookingAgent`,
  steps 1 to 13). A test lists the responses Claude "sends", in order (`text`, `tools`, `stop`, `thinking`,
  `compaction`, `usage`, or an `error`), and passes `claude.client` to the agent. On every request it checks: no empty
  message; the tools the same each time; the conversation only appended to, Claude's content (thinking blocks
  included) sent back unchanged; every tool call answered in the next message, results before any text; a system
  message only right after a user message; no forced `tool_choice`. Two exceptions, as Anthropic's docs allow: after
  a `max_tokens` cut-off the same messages may be sent again with more room, and an exchange the agent can't use (a
  refusal, a cut-off, the round limit) may be dropped back to the member's message.
  `claude.done(agent.messages)` fails if a scripted
  response was never used or the history is invalid.
- `test/fake-agent-sdk.ts`, `FakeAgentSdk`: stands in for the Agent SDK's `query()`, for `SdkBookingAgent` and
  `CoordinatorAgent` (step 14 on). A test lists each reply's rounds of tool calls and its final text, and passes
  `sdk.query` to the agent. The fake connects to the studio's MCP server from the options, calls the tools over MCP,
  runs the `PreToolUse` and `PostToolUse` hooks around each call, runs subagents with only their own tools, and keeps
  sessions for resume and fork. A call to a tool the options don't allow fails the test. `sdk.calls[n]` holds the
  options sent and each result; `sdk.done()` fails if a scripted reply was never asked for.

## Fixed clocks

- Tests build `new Studio(TODAY)` with `TODAY = '2026-12-07'` (or a time, `'2026-12-07T09:00'`): the studio's clock
  is the argument, never the computer's.
- `STUDIO_NOW` (`YYYY-MM-DDTHH:MM`) sets the clock for `npm start` and `npm run web`.
- `EVAL_NOW` in `src/eval.ts` (Monday 7 December 2026, 09:00) is every eval case's clock.

## A test worth adding

One for each rule's refusal: what the studio's records hold, or what the tool sent back, after Claude asks for
something the rule forbids. Not one for a reply's wording, which Claude chooses. Script the tool calls that would
break the rule and assert the code refused them.
