# claude-booking-agent

A booking agent for Juniper Street Studio, a fictional fitness studio: members chat with it to find, book and cancel
classes. TypeScript on Node, the Claude API (`@anthropic-ai/sdk`) and the Claude Agent SDK
(`@anthropic-ai/claude-agent-sdk`). The studio and its records are `src/studio.ts`; the six tools and their rules
`src/tools.ts`; the agents `src/agent.ts`; the live eval `src/eval.ts`; the website `src/web.ts`.

## Commands

- `npm test`: the type check, then every test, with scripted fakes. Never calls Claude, costs nothing. Run it before
  every commit.
- `npm start`: a chat with the agent in the terminal. Needs `ANTHROPIC_API_KEY`.
- `npm run eval`: the live eval, on the API key; it costs money, so run it only when asked.
- `npm run web`: the studio's website at http://localhost:3000. Needs `ANTHROPIC_API_KEY`.
- `npm run -s studio-mcp`: the team's read-only MCP server over the studio's records, on stdio (`-s`, or npm's
  own lines go into the protocol); `.mcp.json` starts it.
- `npm run overnight -- --sample 3`: the overnight sort (step 33) on three tickets, on the Messages API; without
  `--sample`, the day's tickets as one Message Batch. Needs `ANTHROPIC_API_KEY`; costs money.
- `node scripts/review.mjs --local`: the pull request review (step 31) on your branch's diff, printed. Needs
  `ANTHROPIC_API_KEY`; costs money.

`npm test` names its test files one by one in `package.json`: a new test file is added there.
For a long investigation, keep findings in `NOTES.md` (ignored by git) and read it first after `/compact` or a resume.

## Rules a change must keep

The conventions for one kind of file are in `.claude/rules/`: `tests.md` for `test/` and the eval's cases, `tools.md`
for `src/tools.ts`. Each loads only when Claude reads or edits a file its `paths` match.

- A rule the studio must keep goes in code: `runTool`, a tool, or a hook in `src/tools.ts`. Never only in the system
  prompt or a tool's description, which Claude may not follow every time.
- An existing test's assertions don't change to make a change pass.
- Every step is one commit, `Step NN: ...`, tagged `step-NN`.
- No API key, token or `.env` file in any commit.
- The members' agent never reads this file: it runs with `settingSources: []` (step 15), so a member's chat is not
  steered by a developer's notes. Keep it that way.

## Testing

@docs/testing.md
