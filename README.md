# claude-booking-agent

A booking agent for Juniper Street Studio, a fictional fitness studio, built with Claude one step at a time. Members
chat with it to find, book and cancel classes.

Every step follows Anthropic's public Claude documentation, linked at each step. This repository is unofficial and
not affiliated with Anthropic.

## Run it

Node.js 20.6 or later and Git (`node -v` and `git --version` show what you have).

```bash
git clone https://github.com/AiFirstDevelopment/claude-booking-agent.git
cd claude-booking-agent
npm ci
npm test
```

`npm test` never calls Claude: a scripted stand-in for the Messages API (`test/fake-claude.ts`) answers instead, and
checks every request the agent sends.

To chat with the agent, it needs your Anthropic API key, created in the
[Claude Console](https://console.anthropic.com/settings/keys) under API keys. This asks for it without showing it, and
keeps it for this terminal only:

```bash
printf 'Anthropic API key: '; read -rs ANTHROPIC_API_KEY; export ANTHROPIC_API_KEY; echo
```

```bash
npm start
```

Ask it something, such as *any yoga today?* Type `exit` to leave.

It uses `claude-opus-5-5` at effort `low`. `CLAUDE_MODEL` and `CLAUDE_EFFORT` change them, for example
`CLAUDE_MODEL=claude-haiku-5-5 npm start` for the cheapest runs.
From step 11 on, the agent adds system messages part-way through the chat, which Anthropic's docs say
`claude-sonnet-5` does not support: use another model.

## Follow a step

Start your own branch at the commit tagged `start`, then for each step: take the step's tests from its tag, run them
(the new ones fail), make the step's change in `src/`, and run them again. `git diff` on `src/` prints nothing when
your code matches the step. For step 1:

```bash
git switch -c my-agent start
git checkout step-01 -- test
npm test
```

After your change:

```bash
npm test
git diff step-01 -- src
```

The changes, step by step, with a video for each: https://joelstevick.com/learn/booking-agent

## The steps

Each step is one commit, tagged `step-01` and so on. `git checkout step-03` shows the agent as it was after step 3.
At `step-01` the agent answers only one round of tool calls; step 2 adds the loop that answers as many as Claude asks for.
Git says the checkout is a "detached HEAD": that only means you're looking at an earlier commit. `git checkout main`
returns to the finished agent.

| Step | What it adds | Anthropic's docs |
|---|---|---|
| start | The studio and its tools, a plain chat with Claude, the tests | [Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages) |
| 1 | Tools: Claude asks for one, the code runs it and sends back what it found | [Tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview) |
| 2 | The loop: keep going while Claude asks for tools | [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 3 | The other stop reasons: a cut-off retried with more room; a refusal, a second cut-off or the round limit handed to a person | [Stop reasons](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons), [Refusals](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback) |
| 4 | Several tool calls in one response: every one answered in one message, results first | [Parallel tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use) |
| 5 | A tool that fails, said so the agent can act on it; an empty result said in words, not as an error | [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 6 | Descriptions that choose the right tool: what each returns and when to use another | [Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools) |
| 7 | Tool inputs that always fit their schema | [Strict tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use) |
| 8 | Find the member first: the code refuses to book or cancel until it has found the member, and then only for that member | [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 9 | Late cancellations go to a person: a class less than 24 hours away is refused in code and handed to the front desk | [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 10 | Send Claude only what it needs: a class goes back from a search cut to the fields a booking uses | [Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools), [Context windows](https://platform.claude.com/docs/en/build-with-claude/context-windows) |
| 11 | Facts that must not drift: the member found, their credits and bookings added as a system message part-way through, never a rewrite of the system prompt | [Mid-conversation system messages](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages) |
| 12 | Very long chats: past 50,000 input tokens the API summarizes the chat on the server and goes on from the summary; the member's facts added again after it | [Compaction at a token threshold](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold), [Compaction on demand](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand) |
| 13 | Pay less for the same prompt: the tools and system prompt cached with a breakpoint at the system prompt's end, the conversation cached as it grows, and each request's cache writes and reads added up from `usage` | [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |

## License

MIT
