# Code map

Where each name that `src/tools.ts` and `src/agent.ts` export is defined, and every file that takes it. Found by a
search for each name across `src/` and `test/` (`grep -rn runTool src test`, or the Grep tool where it is on), then by
following each import from `src/main.ts`, the entry point, to the file it names, rather than reading every file first. `npm test` reads the imports itself and fails on any row here that no longer matches them.

## Where runTool is called, in both agents

`npm start` runs `src/main.ts`, which imports `SdkBookingAgent` and `CoordinatorAgent` from `src/agent.ts` and makes
one of them (`CoordinatorAgent` when `BOOKING_AGENT=team`). Neither agent calls `runTool` itself:

1. `SdkBookingAgent`'s options spread `studioOptions(studio, chat, { coordinator })`, imported from `src/tools.ts`.
2. `studioOptions` returns the studio's MCP server (`studioServer`) and its hooks (`studioHooks`) together.
3. Each of the six tools in `studioServer` is a handler that calls `runTool(studio, chat, name, input, true)`. The
   `true` leaves step 9's late cancellations and step 10's trim to the hooks, which run around the call: a
   `PreToolUse` hook denies a late `cancel_booking` before `runTool` runs, and `PostToolUse` hooks trim a search and
   add the member's facts after it.
4. `CoordinatorAgent` extends `SdkBookingAgent`, so its tools reach `runTool` the same way; with `coordinator: true` a
   further `PreToolUse` hook denies its own calls to the tools in `COORDINATOR_DENIED`, and its subagents' calls go
   through.

The hand-written agent of steps 1 to 13, `BookingAgent`, calls `runTool` directly in its loop, once for each tool call
Claude asks for. `test/agent.test.ts` calls it directly too.

Renamed: `DELEGATED` to `COORDINATOR_DENIED` (step 28). The old name said where the tools go; the new one says what
the hook does with the coordinator's own calls.

## src/tools.ts

| Name | Kind | Used by |
|---|---|---|
| `LATE_CANCELLATION_HOURS` | constant | `src/overnight.ts`, `src/report.ts` |
| `tools` | constant | `src/agent.ts`, `test/agent.test.ts` |
| `Chat` | interface | `src/agent.ts` |
| `memberFacts` | function | `src/agent.ts` |
| `NotAllowedError` | class | none outside this file |
| `TicketError` | class | none outside this file |
| `InputError` | class | none outside this file |
| `ToolOutcome` | interface | none outside this file |
| `runTool` | function | `src/agent.ts`, `test/agent.test.ts` |
| `lateCancellation` | function | none outside this file |
| `validateHandOff` | function | none outside this file |
| `handOff` | function | `src/agent.ts` |
| `NAME_NOT_ENOUGH` | constant | `test/agent.test.ts` |
| `studioOptions` | function | `src/agent.ts` |
| `COORDINATOR_DENIED` | constant | none outside this file |

## src/agent.ts

| Name | Kind | Used by |
|---|---|---|
| `MODEL` | constant | `src/main.ts`, `src/eval-main.ts`, `src/web-main.ts`, `src/overnight.ts`, `src/overnight-main.ts`, `src/sort-check-main.ts`, `src/report.ts`, `test/agent.test.ts` |
| `EFFORT` | constant | `src/eval-main.ts`, `src/overnight.ts`, `src/overnight-main.ts`, `src/sort-check-main.ts`, `src/report.ts`, `test/agent.test.ts` |
| `MAX_TOKENS` | constant | none outside this file |
| `RETRY_MAX_TOKENS` | constant | `test/agent.test.ts` |
| `MAX_TOOL_ROUNDS` | constant | `test/agent.test.ts` |
| `COMPACT_AT_TOKENS` | constant | none outside this file |
| `COMPACT_INSTRUCTIONS` | constant | none outside this file |
| `HANDED_OFF` | constant | `test/agent.test.ts` |
| `textOf` | function | none outside this file |
| `Usage` | interface | none outside this file |
| `HANDOFF_RULES` | constant | `test/agent.test.ts` |
| `EXAMPLES` | constant | `test/agent.test.ts` |
| `PROMPTS` | constant | `src/eval-main.ts` |
| `PromptKind` | type | `src/eval.ts`, `src/eval-main.ts` |
| `systemPrompt` | function | none outside this file |
| `BookingAgent` | class | `test/agent.test.ts` |
| `SdkBookingAgent` | class | `src/main.ts`, `src/eval.ts`, `src/web.ts`, `test/agent.test.ts`, `test/repo.test.ts` |
| `Sessions` | interface | `src/eval.ts` |
| `SavedChat` | interface | `src/main.ts` |
| `NOTHING_TO_EDIT` | constant | none outside this file |
| `CANT_EDIT` | constant | none outside this file |
| `MAX_REPLY_USD` | constant | none outside this file |
| `TEAM_ENV` | constant | `src/report.ts` |
| `coordinatorPrompt` | function | `test/agent.test.ts` |
| `studioAgents` | function | none outside this file |
| `CoordinatorAgent` | class | `src/main.ts`, `src/eval.ts`, `test/agent.test.ts` |
