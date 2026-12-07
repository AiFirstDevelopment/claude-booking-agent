---
name: add-studio-tool
description: Adds a new tool to the studio's booking agent in the four places a tool lives (its definition, its case in run, its Zod fields for the Agent SDK's server, and a test that sees its refusal), keeping the tool rules. Use when a developer asks to add a studio tool. Not for changing an existing tool's rules, the prompt or the website.
argument-hint: "[tool-name] [what it does]"
disable-model-invocation: true
allowed-tools: Read Edit Bash(npm test)
disallowed-tools: WebFetch WebSearch
---

# Add a studio tool

Add a tool to Juniper Street Studio's booking agent. The tool's name, then what it does: $ARGUMENTS

Read `src/tools.ts`, `src/studio.ts` and `.claude/rules/tools.md` first. Then change these four places, in this order.

## The four places

1. **The definition**: a new entry in the `tools` array in `src/tools.ts`, with `name`, `description`,
   `strict: true` and an `input_schema` whose every object has `additionalProperties: false` and lists in
   `required` every input the tool always needs. Each property has a `description`: the SDK's server reads it.
2. **Its case in `run`**: a `case '<name>':` in the `run` function's `switch` in `src/tools.ts`, calling the studio
   (`src/studio.ts`). A tool that acts on the chat's member goes through `matchedMember(chat)` first, as
   `book_class` and `cancel_booking` do; only `find_member`, which finds that member, doesn't.
3. **Its Zod fields**: an entry in `fields` in `src/tools.ts`, the same inputs as the JSON schema, so the Agent SDK's
   server (`studioServer`) gets them. A field's description comes from the schema; don't write it twice. A tool
   with no entry here stops the SDK agent from starting: `studioServer` builds every tool's fields.
4. **A test**: in `test/agent.test.ts`, named `step NN: ...` for the step that adds the tool. Script Claude with
   `test/fake-claude.ts` (`FakeClaude`) or `test/fake-agent-sdk.ts` (`FakeAgentSdk`), never the real model: one test
   that the tool does its job, and one for each rule it must keep, where Claude asks for what the rule forbids and the
   test asserts the studio's records are unchanged and the tool's result says `Not allowed:`.

## The rules

- `strict: true`; every schema object `additionalProperties: false`.
- The description says what the tool does, when to use it, when not to (and which tool to use instead), and what it
  returns: at least three sentences. If another tool's description now points the wrong way, fix that description too.
- A refusal is thrown, never returned as text: `NotAllowedError` for what the studio's rules forbid, `InputError` for
  input Claude can correct. `runTool` marks each `is_error` and says whether trying again can work.
- A rule the studio must keep is enforced in code in `src/tools.ts`, never only in the description or the system
  prompt in `src/agent.ts`.
- The members' agent's `allowedTools` come from `tools`, so the new tool is allowed there by itself. The team's
  subagents (`studioAgents` in `src/agent.ts`) and `COORDINATOR_DENIED` keep the tools they have unless the developer asks.
- Don't change an existing test's assertions. If one fails, the change is wrong, or stop and say which test and why.

## Finish

Run `npm test` and finish only when it is green. Then say, in a few lines, what you added in each of the four places
and the name of each new test.
