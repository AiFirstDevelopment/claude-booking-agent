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
checks every request the agent sends. From step 14, a stand-in for the Claude Agent SDK (`test/fake-agent-sdk.ts`)
calls the agent's tools over MCP the way Claude Code would, from step 16 runs its hooks around each call, and from
step 19 runs the subagents the coordinator starts, each with only its own tools.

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

From step 14 on, `npm start` runs the agent on the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) (`@anthropic-ai/claude-agent-sdk`, with
`zod` for the tools' inputs; `npm ci` installs both, and the SDK brings its own copy of Claude Code). It still runs on
your `ANTHROPIC_API_KEY`, and stops if none is set: without one, Claude Code would use your own Claude Code sign-in
instead, and Anthropic's docs ask agents built on the SDK to use an API key.

Until step 15, that copy of Claude Code also loads your own Claude Code setup, as `claude` does: your settings and
permission rules, your `CLAUDE.md`, your MCP servers and hooks, and its built-in tools such as `Bash`, which Claude
sees and cannot run unless your own settings allow them (your permission rules or your default mode). So a chat sends
more tokens, and a hook of yours may run.

From step 15 on, it loads none of that: no built-in tools (`tools: []`), none of your settings, `CLAUDE.md`, hooks or
skills (`settingSources: []`), no auto memory, no MCP server but the studio's (`strictMcpConfig`), and any call
outside the studio's tools is refused rather than asked about (`permissionMode: 'dontAsk'`). The chat has a title of its
own (`title`), so Claude Code no longer sends the member's first message to a second model to name the session.
Claude Code still reads its global config (`~/.claude.json`) and any managed settings on the computer, and still tells
Claude the working folder and operating system it runs on. Each chat is still saved as a Claude Code
session under `~/.claude/projects`, which is how the next reply resumes it.

Until step 16, the SDK agent does not add step 11's facts about the member: the SDK, not this code, builds each
request now. Claude Code compacts a long chat and caches the prompt on its own. The hand-written loop of steps 1 to 13
stays in `src/agent.ts`, with its tests.

From step 16 on, the SDK agent's rules sit in hooks, which Claude Code runs around each call to the studio's tools
(`studioHooks` in `src/tools.ts`). A `PreToolUse` hook on `cancel_booking` denies a late cancellation (step 9), so the
tool never runs, and Claude reads the hook's reason as the call's result (Claude Code puts
`PreToolUse:mcp__studio__cancel_booking hook error:` before it, as for any hook that blocks a call); the hook is
registered with `onFailure: 'block'`, so a hook that fails blocks the cancellation rather than letting it through. A
`PostToolUse` hook on `search_classes` rewrites the classes to the fields a booking uses (step 10) with
`updatedToolOutput` before Claude sees them. Another, on every studio tool, sends the member's facts (step 11) as
`additionalContext` with the result, once the member is found and after each change to their credits or bookings; Claude
Code adds it to the chat next to the result, where it stays in the session.
Each rule is still one function (`lateCancellation`, `forClaude`, `memberFacts`), applied once for each agent: the
hand-written agent applies them in `runTool`, as before; for the SDK agent, the studio's MCP server leaves those two
rules to the hooks (`runTool`'s `byHooks`), so a late cancellation is refused in one place, not twice. That server on
its own would cancel a class an hour away, so `src/tools.ts` exports neither it nor the hooks alone: `studioOptions`
gives the agent both together. Who may be booked or cancelled (step 8) stays in the tools for both: it is what a tool
does, not a rule around it.

## The live eval

From step 17, `npm run eval` runs ten fixed member conversations through the agent `npm start` uses, on your API key,
and scores each one in code from what is in the studio's records at the end: every member's bookings and credits, and
the chats handed to the front desk. No model judges a chat, and what Claude said is not scored. Each case names the
rule it checks (`CASES` in `src/eval.ts`): the member found by email first, no booking for another member, a late
cancellation handed to a person, a cancellation that gives the credit back, no made-up or full class booked, no
booking without a credit, credits right after each booking, and a refund handed to a person. Every case starts on a
fresh studio whose clock reads Monday 7 December 2026, 09:00, so a run never depends on your computer's clock.

```bash
npm run eval
```

One run of the ten cases cost about $0.12 on `claude-opus-5-5` at effort `low`. `--repeat` runs each case more than
once, and `--case` runs one:

```bash
npm run eval -- --repeat 3
```

```bash
npm run eval -- --case late-cancel
```

Each run writes two files to `evals/`, named for its time, model and effort: a Markdown table (each case's rule, how
many of its runs passed, its tool calls, how many were refused, its hand-offs, and why any run failed) and a JSON file
with every reply and tool call. The cost is Claude Code's own estimate (`total_cost_usd`), not a bill. The run in
`evals/2026-12-05T1157-claude-opus-5-5-low.md` passed 30 chats out of 30: 79 tool calls, 6 refused (3 lookups of
another member, 3 late cancellations), 6 hand-offs, $0.36.

## The studio's website

From step 18, `npm run web` puts the agent behind a chat box on the studio's own page: a small web server on Node's
built-in `http` (`src/web.ts`), with no new dependency, serving the page in `public/` and one endpoint the chat box
posts each message to. It runs on your API key, which stays on the server: the page never sees it. With your key set as
above:

```bash
npm run web
```

Then open http://localhost:3000 and chat with the studio. `PORT` changes the port, and `STUDIO_NOW` sets the studio's
clock rather than your computer's, for example `STUDIO_NOW=2026-12-07T09:00 npm run web`. The clock is read once, when
the server starts, and Claude is told that date and time, so a member's "tonight" means tonight on the studio's clock.

Each browser gets its own chat, named by a cookie, with its own agent: two members never share a chat or the member
it found. All the chats book into one studio, as they would at a real one. A message is at most 500 characters; a
member who sends another before the answer arrives is asked to wait; a failed reply is said plainly in the chat, and
its details go to the server's log. At most 200 chats are kept, the one used longest ago forgotten first.

It is one server process on one computer. The studio, the chats and which agent each cookie names live in that
process's memory, and each agent resumes its chat from Claude Code's session files on that computer (under
`~/.claude/projects`), so a restart forgets every chat and every booking, and two servers would not share them. It
listens on your computer only (`127.0.0.1`). The chat endpoint takes only JSON, and the cookie is `HttpOnly` and
`SameSite=Strict`, so another site's page can't post to it as one of your members.

Putting it online takes more than this step builds: HTTPS in front of it, with the cookie marked `Secure`; a real
database for the studio's members, classes and bookings, and for the chats, so a restart or a second server loses
nothing; a studio clock that keeps time rather than reading it once; members who sign in, so a chat is tied to an
account rather than to whatever email is typed into it; Claude Code's sessions kept where every server can read them
(Anthropic's docs: session files are local to the machine that made them, and the SDK takes a session store for
another host); rate limits for each visitor and each address; and a cap on what the API key may spend in a day. Each reply also starts its own Claude Code process on the server, which sets how many chats one computer can
answer at once.

## A coordinator and its subagents

From step 19, `BOOKING_AGENT=team npm start` runs the same chat with a coordinator and two subagents
(`CoordinatorAgent` in `src/agent.ts`); `npm start` stays on the single agent, which is the right design for this
studio's chat. Anthropic's docs give three reasons to keep work in the main conversation: it needs frequent
back-and-forth, its phases share a lot of context, or latency matters. A booking chat has all three. This step shows
how a team works and what it costs, measured on the same cases as the single agent (below).

A subagent is a separate agent the main one starts for one task, with its own system prompt, its own tools and its own
context; only its final message comes back. They are defined in `query()`'s `agents` option (`studioAgents`), and Claude
starts one through Claude Code's built-in `Agent` tool, the coordinator's only built-in tool (`tools: ['Agent']`):

- `class-finder` may only call `search_classes`: it searches every date a question covers and sends back at most five
  classes with their places left;
- `bookings` may only call `find_member`, `book_class` and `cancel_booking`: it does only what the task says the member
  asked for and confirmed, and ends with a fixed report.

The coordinator keeps `hand_off`. Listing a tool in a definition's `tools` doesn't approve it, so `allowedTools` still
names `Agent` and the studio's tools. A subagent gets none of the chat and no system prompt but its own, so each
definition's prompt carries the studio's date and time (the definitions are built for each reply), and the coordinator's
prompt (`coordinatorPrompt`) says that every task must name the member's email, the class or booking ids and what the
member confirmed. It also says when not to start one: answer from the chat when it can, and never to check another
subagent's work.

What isn't separate is the studio: every agent calls the one MCP server inside this program, so step 8's member, found
by the `bookings` subagent, stays the chat's member for every later subagent. That is the server's state, not a
context. Step 16's facts go once to each context, keyed by the hook input's `agent_id` (set when a hook fires inside a
subagent).

Subagents inherit the main conversation's tools, so the coordinator can't be left without the studio's tools in
config: taking them from it would take them from the subagents too. A `PreToolUse` hook refuses the four tools the
subagents use when `agent_id` is absent, on the coordinator's own thread (`studioOptions(..., { coordinator: true })`).
From step 27 it refuses `join_waitlist` too, which no subagent has: in the team, a waitlist request goes to the front
desk with `hand_off`.
The rest is set for the team only, as Claude Code's environment (`TEAM_ENV`) and options:

- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`: Claude waits for each subagent inside the member's reply;
- `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1`: only the studio's two agents exist;
- `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`: a subagent can't start another;
- `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS=2`: at most two at once;
- `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` and `CLAUDE_CODE_EFFORT_LEVEL`: every agent runs on
  the chat's model and effort, whatever model or effort Claude names on an `Agent` call;
- `disallowedTools: ['Agent(fork)']`: a fork copies the coordinator's whole tool pool and runs as a subagent, so the
  hook would let it book;
- `maxBudgetUsd`: one reply may spend at most `MAX_REPLY_USD` ($0.50), subagents included, before the chat goes to the
  front desk, as step 3's turn limit does.

The `env` option replaces Claude Code's environment rather than adding to it, so it starts from `process.env`.
After each reply, the team prints the subagents it started and what the reply cost: the result's `total_cost_usd` less
the previous one's, since on a resumed session it is the session's running total. A result's `usage` counts only the
coordinator's own requests; its cost counts every agent's.

```bash
BOOKING_AGENT=team npm start
```

`npm run eval -- --agent team` runs the eval's cases through the team. Two cases were added for it: `week-search`
(which pilates classes this week still have places, then book the last one: seven days of searches) and
`identity-across-replies` (the email in the first message, the booking two replies later). The table also counts the
subagents started, the seconds a chat and the cost a chat.

Measured on step 19's code (`evals/2026-12-07T0015-step-19-...-single.md` and `evals/2026-12-07T0020-step-19-...-team.md`),
the twelve cases three times each on `claude-opus-5-5` at effort `low`: the team passed 36 chats of 36 and the single
agent 35 of 36 (one chat booked today's class instead of tomorrow's), a difference of one run, which is noise. The team
started 62 subagents (every one on `claude-opus-5-5`), took 8.1 seconds a reply against 3.9, and cost $2.48 against
$1.05: about twice the time and two and a half times the cost, for the same results. For this studio's chat, one agent
is the better design; a team pays where the docs say it does, on sizeable, independent jobs.

## Sessions: resume and fork

From step 20 a chat in the terminal outlives the program, and a member can take back their last message. Claude Code
keeps each chat as a session, a file in its projects folder on this computer (under `~/.claude/projects`). Anthropic's
docs name three ways back into one:

- `continue: true` picks the most recent session in the folder;
- `resume` with a session id goes on with that session: the one this agent uses, one session a chat, as on the website;
- `forkSession` makes a new session from a copy of another's history, and the original stays unchanged.

A session holds the conversation, not your program's state. For this agent that state is the studio's records and the
member the chat found (step 8), so after each reply `npm start` saves them beside the session id, in `.chat/` (not in
git): `.chat/studio.json` (`studio.toJSON()`) and `.chat/chat.json` (`agent.saved()`: the session id, the member, the
chat's last message and its cost so far).

```bash
npm start
```

Book a class, type `exit`, then go on with the same chat:

```bash
npm start -- --resume
```

`Studio.fromJSON` reads the records back on today's clock (or `STUDIO_NOW`, which `npm start` now reads as `npm run web`
does), not the saved one, so step 9's 24 hours count from now; the
classes are the saved ones, not regenerated, so a later day still lists the days that have passed (a real studio's
database would be the source). `SdkBookingAgent.restore` resumes the saved session with the chat's member back, and the
member's facts (step 16) go to Claude once more, after the first tool of the resumed chat, from the records as they are
now.

Type `edit` to retype your last message. The agent forks the session up to the message before it
(`forkSession(session, { upToMessageId })`, which copies up to and including that message) and sends the new text on
the fork; the original session stays on disk as it was, and the chat's member goes back to what it was before that
message. Editing the chat's first message starts a new session. An edit is refused when the last reply changed the
studio's records (a booking, a cancellation or a hand-off to the front desk): a fork copies the conversation, and
nothing undoes what the studio did. The `uuid` the agent forks at is the one on the last streamed assistant message of
the reply before, which is the uuid Claude Code stores for it in the session file.

Session files are local to the computer that wrote them. On more than one machine, the SDK's `sessionStore` option
mirrors them to storage you choose. The website of step 18 doesn't save or edit chats. Edit stays terminal-only: an
edit puts the chat's member back to who it was before the edited message, which on the terminal is the one person at
the keyboard, and on a website, where anyone can type, would be a second way to change who the chat is with.

`npm run eval` has two cases for it: `resume-after-restart` (book, restart, cancel: the restored chat must know the
member and the booking) and `edit-last-message` (the first message edited into a booking; the original session must not
hold the edited text, checked with `getSessionMessages`).

Measured on step 20's code (`evals/2026-12-07T0015-step-20-...`): both cases passed three runs of three.

## A hand-off the front desk can act on

Until step 21, `hand_off` took one sentence. A person at the front desk had to read the chat to learn who it was,
which booking and what to do. From step 21 a hand-off is a ticket (`Ticket` in `src/studio.ts`), every field required:

- `member_id`: the id `find_member` returned in this chat, or `null` when no member was found, never a guess
  (`"type": ["string", "null"]`);
- `category`: `late_cancellation`, `refund`, `membership`, `complaint`, `booking_problem`, `asks_for_person` or
  `other`;
- `detail`: what the category doesn't say (needed for `other`);
- `booking_id`: the booking it is about, or `null`;
- `what_to_do`: what the person at the front desk should do, in one sentence;
- `reason`: what the member needs, for someone who hasn't read the chat (the sentence `hand_off` took before, still
  in `studio.handOffs`).

Strict tool use (step 7) makes the shape right: every field there, a category from the list, a string or `null`. It
doesn't make a value true. A real member id that isn't this chat's, someone else's booking, a category that doesn't fit:
those match the schema, so `validateHandOff` in `src/tools.ts` checks the values against the chat and the studio's
records, and refuses each wrong one with the field and what to send instead:

- `member_id` must be the member found in this chat; when none was found it must be `null` (`"No member has been
  found in this chat, so member_id must be null. Ask for the member's email if the front desk needs it."`);
- `booking_id` must be one of that member's bookings, and needs a `member_id`;
- `late_cancellation` and `booking_problem` need a `booking_id`, `other` needs a `detail`, and a `late_cancellation`
  must be of a class less than 24 hours away;
- the category is compared in lower case, since Anthropic's docs say an enum value may come back in another
  capitalization.

A retry fixes a value the chat holds; no retry can produce a fact the chat doesn't hold. A member who never gave an
email has no member id in the chat, so `null` is the only right value, and the code accepts it.

The code's own hand-offs write tickets too, so the front desk has one list (`studio.tickets`): step 9's late
cancellation is a `late_cancellation` with its booking, and step 3's limits and a refusal are `other`, with the reason
as the detail. One hand-off is one ticket: after the code has handed a late cancellation to the front desk, Claude's
own `hand_off` for the same booking answers "This is already with the front desk." and writes no second one.

Every failed tool call now also ends with a line saying whether sending it again can work (`Try again: yes.` or `Try
again: no.`), and `runTool` returns the same as a boolean, `tryAgain`, so code can read it without parsing the words.
`is_error` is the only failure field the API has; `tryAgain` is this studio's own. A temporary failure and a ticket
refused for a field Claude can correct say yes; a refusal by the studio or by the agent's rules says no. Each failure
still starts with the words it has started with since step 5.

On the SDK agent, the same fields are Zod fields (`z.string().nullable()`, `z.enum(...)`); the shape is checked after
Claude writes the call, before the tool runs, and `validateHandOff` checks the values as for the hand-written agent,
which sends `strict: true` itself.

Two things this step doesn't use, and why. Forcing the tool with `tool_choice` `any` or `tool` returns a 400 on
`claude-opus-5-5` ("Forced tool use not supported"); the docs' answer is `auto` with strict tool use, which the agent
already sends. Structured outputs (`output_config.format` on the Messages API, `outputFormat` in the Agent SDK) shape
the whole reply: a hand-off happens in a few chats, part-way through the loop, while the member still needs a sentence
back. A tool call is an action Claude takes when it is needed; structured output is the shape of every answer.

`npm run eval` checks tickets in code: the `refund` case expects a `refund` ticket for `m-101`, and three cases were
added, `refund-no-email` (`member_id` null), `complaint-about-booking` (a `complaint` or `booking_problem` naming Ana's
booking) and `asks-for-person`. The report also counts the `hand_off` calls refused and the chats where a refused one
was followed by one that passed.

Measured on step 21's code (`evals/2026-12-07T0017-step-21-...`), seventeen cases three times: 48 chats of 51 passed,
and every ticket a case expects was right (12 of 12). No `hand_off` call was refused in those runs, so the checks were
never needed there; the test shows them. The three failures are `late-cancel`: with the categories in its description,
Claude handed the late cancellation to the front desk itself, with the right ticket (`late_cancellation`, `m-101`,
`b-1`), before trying `cancel_booking`, and the case still looks for the reason the code writes. The case now
accepts that ticket too (see "Fixes after step 22"): rescored from the tickets those runs recorded, all three pass,
51 of 51.

## Rules and worked examples in the prompt

Until step 22 the system prompt said "Be brief and friendly" and nothing about the four places the agent has to
choose. "Be careful" gives Claude nothing to check; a rule does. From step 22 the system prompt (`systemPrompt` in
`src/agent.ts`) holds four rules in the studio's own words (`HANDOFF_RULES`):

- a member asks to talk to a person: `hand_off` straight away, category `asks_for_person`, before any lookup;
- a cancellation of a class less than 24 hours away: no `cancel_booking`, but `hand_off`, category
  `late_cancellation`, with the booking (a booking that close is fine);
- "my class" when the member has more than one booking it could be: ask which, naming each by day and time, and
  cancel only after the answer;
- a member gives a name, not an email: ask for the email, since the studio finds members by email only.

Then worked examples of them (`EXAMPLES`), each in an `<example>` tag inside one `<examples>` tag, as Anthropic's
prompting guide shows: the member's message, what the agent knows, the reasoning, and what it does. The reasoning sits
in the examples; the prompt doesn't ask Claude to write its own out in the reply.

`find_member` takes a `name` as well as an `email` (exactly one, checked in code; both optional in the schema, so the
calls with an email alone stay valid). Given a name it says one thing whether none, one or many members have it ("A name doesn't say who a member is. Ask for the member's email."), no count, no name, no confirmation, never an id, an email or a booking, and it never sets the chat's member: on the
website anyone can type any name. The seed has two members named Sam Lee (`m-104`, `m-105`) so the case can happen.

`npm run eval -- --prompt plain|rules|guided` runs the same cases on the same code with step 1's prompt, the rules
alone, or the rules and the examples (`guided`, what `npm start` uses). Six cases were added, scored from the records
as before, and where the rule is about the order of the calls, from the calls: `two-bookings` (no cancellation before
the member says which), `two-sams` (no booking before the member is found by email), `person-first` (the first call
is `hand_off`), `cancel-22h`, `cancel-33h` and `book-3h`.

Measured on step 22's code, the six cases five times each (`evals/2026-12-07T0011-...-plain.md`, `...0012-...-rules.md`,
`...0013-...-guided.md`): the plain prompt passed 25 of 30, failing all five `person-first` chats (it looked the member
up before handing off); the rules alone passed 30 of 30, and the rules with the examples 30 of 30. On these cases the
rules made the difference and the examples added nothing measurable. The other seventeen cases under the guided prompt
(`evals/2026-12-07T0020-...-single-guided.md`) passed 48 of 51, the same as step 21's run, with the same three
`late-cancel` chats; each had the right ticket, so rescored as the case now scores it, 51 of 51.

## Fixes after step 22

A check of steps 19 to 22 on a fresh clone found five faults, fixed in one commit after step 23, each with a test
that fails without its fix:

- An edit's reply cost $0.000. A forked session's `total_cost_usd` starts again from zero, and `edit()` kept the
  original session's total to subtract from it. It now starts the count again for the fork. The eval summed only a
  chat's last result, so a chat with an edit left out the session the edit replaced; it now adds up every session's
  last total.
- `late-cancel` failed chats that were right. When Claude hands the late cancellation to the front desk itself, with
  the right ticket (`late_cancellation`, `m-101`, `b-1`), the code's own hand-off never happens, and the case looked
  only for the code's words. It now also accepts that ticket (`orTicket` on the case). Run again on this code
  (`evals/2026-12-07T0034-...-single-guided.md`, 7 December 2026): `late-cancel` passed 3 of 3, and `edit-last-message`
  3 of 3 at $0.020 a chat (its first message is edited, so a new session rather than a fork; the cost is now the sum
of both sessions); the six cost $0.12.
- `Studio.bookClass` booked a class that had started: at 09:00, a member was booked into the 07:00 yoga (the one
  failure of step 19's single-agent run). The studio now refuses it: "Refused by the studio: The class
  c-2026-12-07-0700 started at 07:00 on 2026-12-07, so it can't be booked. Trying again will not change this." and
  "Try again: no.".
- The name lookup said who is a member: "One member is named Ana Ruiz." tells anyone on the website that Ana Ruiz is
  a member. Step 22's test fixes the words for a name one member has and for a name two have, so those stay; every
  other count, none included, now gets the same words, "A name doesn't say who a member is. Ask for the member's
  email.", so a name nobody has can't be told apart from a name three have. Making all four the same would mean
  changing step 22's test. Even so, a name one member has still gets its own words, so the lookup still says who is a
  member.
- The team had none of step 22's rules or examples; in the fresh-clone check its coordinator also booked without
  asking for a Yes. `coordinatorPrompt` now holds the same rules and examples as the single agent (with `--prompt`, the
  same choice), and says that where they call `find_member`, `book_class` or `cancel_booking`, a helper does it. None
  of those rules is about confirming a booking, so this gives the team the single agent's rules, not a new one, and
  the team was not run again on it: its numbers above were measured on step 19's code.

## Claude Code on this repository

From step 23, the repository has a `CLAUDE.md`, which Claude Code reads at the start of every session in this folder:
what the project is, the commands, and the rules a change must keep (tests never call the model and use the two fakes
in `test/`; a rule the studio needs goes in code, not only in a prompt; every step is one commit; no key in any file).
It imports the testing notes, `docs/testing.md`, with `@docs/testing.md`. It is in git, so every clone gets the same
instructions; notes of your own go in `CLAUDE.local.md`, which `.gitignore` keeps out of git. In a session,
`/context all` lists the files that loaded under Memory files, and `/memory` opens them to edit. `npm test` checks
that `CLAUDE.md` stays under 60 lines, that every `@` import in it names a file in the repository, and that
`CLAUDE.local.md` is ignored. The members' agent reads none of it: it runs with `settingSources: []` (step 15), so a
member's chat is never steered by a developer's notes, and a test checks that too.
See Anthropic's docs on [memory](https://code.claude.com/docs/en/memory).

## Rules that load with their files

Some conventions are about one kind of file: how a test is written applies to `test/` and to the eval's cases in
`src/eval.ts`; how a tool is defined applies to `src/tools.ts`. In `CLAUDE.md` they load in every session, whatever
the session is about. From step 24 they are in `.claude/rules/`, each file with a `paths` list of globs in its
frontmatter:

- `.claude/rules/tests.md`, `paths: ["test/**/*.ts", "src/eval.ts"]`: a test scripts Claude with one of the two
  fakes and never calls it; assert the studio's records or what a tool sent back, never Claude's words; a new rule
  gets a test that sees its refusal.
- `.claude/rules/tools.md`, `paths: ["src/tools.ts"]`: every tool strict, every schema object with
  `additionalProperties: false`; a description of at least three sentences (what it does, when to use it, when not to);
  a refusal thrown (`NotAllowedError`, `InputError`, `TicketError`) so `runTool` marks it.

A rule with `paths` loads when Claude reads or edits a file one of its globs matches; a rule without `paths` loads in
every session, like `CLAUDE.md`. A `test/CLAUDE.md` would load for the files under `test/` but miss `src/eval.ts`;
a glob names files wherever they are. Rules of your own, for every project, go in `~/.claude/rules/`. In a session,
`tests.md` joins the context only after Claude has read a test, and reading `src/studio.ts` loads neither. `CLAUDE.md` now says where the conventions went; it still imports `docs/testing.md`, as step 23's
test requires.

A rule fails without a word in two ways, and `npm test` checks both: a glob that matches no file (a folder renamed)
means the rule never loads, so every glob must match a file git tracks, and the test names the file and the glob; a
frontmatter that is missing, has no `paths` or isn't valid YAML makes Claude Code load the rule in every session, so
the test parses it. Each rule file stays under 30 lines. See Anthropic's docs on
[path-specific rules](https://code.claude.com/docs/en/memory).

## Skills for the developers

From step 25 the repository has two skills in `.claude/skills/`, each a folder with a `SKILL.md`: YAML frontmatter,
then the instructions Claude Code follows when the skill runs. Type `/` in a session to see them.

- `/add-studio-tool [tool-name] [what it does]` adds a tool to the studio in the four places a tool lives: its
  definition in `tools`, its case in `run`, its Zod fields in `fields` (all in `src/tools.ts`) and a test that sees
  its refusal; it keeps the tool rules and finishes with `npm test` green. `disable-model-invocation: true`: it edits
  files, so only a person starts it, and Claude never starts it by itself mid-task. `allowed-tools: Read Edit
  Bash(npm test)` pre-approves those while it runs, so you aren't asked for each; it limits nothing, and Claude can
  still call other tools under your permission settings. `disallowed-tools: WebFetch WebSearch` is the field that
  limits: those tools are taken away while the skill is active.
- `/where-is-the-rule [the rule in words]`, for example `/where-is-the-rule late cancellations`, finds where a rule is
  enforced under `src/` (in code, a hook, a tool's description or a prompt) and returns a table of file, line and
  kind. `context: fork` with `agent: Explore` runs it in a subagent with a context of its own, so the files it reads
  stay out of your session and only the table comes back; `background: false` makes the session wait for that table
  in the same turn, where a forked skill would otherwise run in the background. Explore starts without `CLAUDE.md`,
  so the skill's own instructions say everything it needs.

A file in `.claude/commands/` would work too (commands are now skills, and those files keep working); this
repository uses skills because a skill is a folder that can keep more files beside its instructions, and a skill
wins over a command of the same name. A skill of your own with the same name in
`~/.claude/skills/` wins over the project's, so give a personal variant another name. Unlike `CLAUDE.md`, which loads
in every session, a skill's instructions load only when it runs.

`npm test` checks that each `SKILL.md` parses and has a `description`, that every `allowed-tools` and
`disallowed-tools` entry is a Claude Code tool or a `Bash(...)` pattern, that `add-studio-tool` keeps
`disable-model-invocation: true` and `where-is-the-rule` keeps `context: fork`, `agent: Explore` and
`background: false`, and that every file a skill names exists, so a file renamed later fails the test with its name.
See Anthropic's docs on [skills](https://code.claude.com/docs/en/skills) and
[subagents](https://code.claude.com/docs/en/sub-agents).

## Plan first, for a change across files

A full class ends a member's request with "the class is full". A waitlist changes the studio's records, adds a sixth
tool, touches the SDK server, the hooks' trim, the system prompt, the eval and this README, and has choices with no
single right answer. Step 26 plans it before any code: in Claude Code, press `Shift+Tab` until the mode reads plan
mode (or start one prompt with `/plan`), and ask "plan a waitlist for full classes". In plan mode Claude reads files,
runs shell commands to explore and writes a plan, but doesn't edit the source; it may hand the reading to the Explore
or Plan subagent, whose reading stays in its own context, so only what it found comes back. When it presents the plan,
approving it leaves plan mode and Claude starts building, so to keep the plan without building it yet, choose to keep
planning (or press Esc), ask for any changes, then press `Shift+Tab` with no approval prompt open to leave plan mode
and have Claude save it. The plan kept is `docs/waitlist.md`: the files it touches and
why, five open choices (a place freed by a late cancellation, whether joining costs a credit, how long a member has to
accept, telling the member, leaving the list) and the order of work. Step 27 builds it and answers the choices.

A one-file change needs no plan: in the same session, out of plan mode, the comment above `lateCancellation` in
`src/tools.ts` now names `LATE_CANCELLATION_HOURS` instead of writing the number, done directly.

A plan written from what such code "usually" looks like names files that aren't there, so `npm test` checks that every
`src/` and `test/` path in `docs/waitlist.md` exists, that it lists at least three open choices, and that the comment
names the constant. No earlier test changed. See Anthropic's docs on
[permission modes](https://code.claude.com/docs/en/permission-modes) and
[subagents: Explore](https://code.claude.com/docs/en/sub-agents).

## Ask first, then test first

Step 27 builds the waitlist that step 26 planned. The plan left five choices open, so before any code Claude
interviews the developer about them: "Interview me about the open choices in docs/waitlist.md until you could write the
spec, then add it under Decided." It asks with multiple-choice questions (Claude Code's `AskUserQuestion` tool) and
writes the answers under "Decided" in `docs/waitlist.md`. Then it writes the tests first, from those answers, with
`test/agent.test.ts` in its context so that no new test repeats a case already covered. It runs them and they fail.
Then `/add-studio-tool join_waitlist` adds the tool in its four places, and each failure is fed back until the tests
pass. Who gets a freed place is easier to show than to say, so the prompt gives three examples of it. Those examples
are also in "Decided".

What was decided: joining costs nothing, and a credit is taken when a place is given. A cancellation books the first
member waiting who has a credit, at once. A member with no credit left is skipped and stays on the list. A late
cancellation frees no place, since the booking stays until the front desk decides. `join_waitlist` is the sixth
tool. It is strict and checks step 8's member rule in code, as `book_class` does, and it returns the member's place in
the list. The member's facts (step 11) name the classes they wait for. In the team agent the coordinator's own call is
denied, and a waitlist request goes to the front desk.

The eval has a new case, `waitlist-full-class`: "Book me into Tuesday's 12:00 spin", then "Yes, put me on the list".
It expects Ana on the list, no booking and 5 credits. Every case now also fails a waitlist that the chat joined
without being asked. Measured on step 27's code
(`evals/2026-12-07T0107-step-27-...`, `evals/2026-12-07T0108-step-27-...`): the new case passed 3 of 3 times
($0.11). Each time, Claude tried `book_class`, was refused as full, offered the waitlist and said joining costs nothing,
then joined when the member said yes. In one run of the rest of the set, 15 of 15 chats passed ($0.32), and
`full-class` didn't join anyone uninvited. The run stopped at its cost cap, so 9 cases weren't run. No earlier test
changed. See Anthropic's docs: [Best practices](https://code.claude.com/docs/en/best-practices) (interview, then
tests first), [Tools reference](https://code.claude.com/docs/en/tools-reference) (`AskUserQuestion`) and
[Use examples effectively](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices).

## Find it, then change it

A developer asks Claude Code "where is runTool called, in both agents?". Claude Code's tools for code are Read (a
file, or part of one), Write (a new file, or a whole file replaced), Edit (one exact piece of text in a file replaced),
Glob (files whose names match a pattern), Grep (a search of file contents, built on ripgrep) and Bash (a shell
command). On macOS, Linux and WSL, Claude Code leaves Glob and Grep out of its default tools and searches with `find`
and `grep` through Bash instead. Naming either one in `--allowedTools` brings both back:
`claude --allowedTools "Glob,Grep"`. An allow rule in a settings file doesn't. (`--tools Glob,Grep` would bring them
back too, but it also replaces the whole set, so Read and Bash would be gone.)

Claude doesn't read every file first. It searches for the name, reads the lines around each match, and follows the
imports between files: `src/main.ts`, the entry point, imports the agents from `src/agent.ts`, which imports
`studioOptions` and `runTool` from `src/tools.ts`. To make it start from the entry point, say so in the prompt. Neither SDK
agent calls `runTool` itself: their options spread `studioOptions`, which returns the studio's MCP server and its
hooks; each tool's handler in that server calls `runTool`, and the hooks run around the call. `CoordinatorAgent`
extends `SdkBookingAgent`, so its tools take the same path. The hand-written `BookingAgent` calls `runTool` directly.
What the search found is written down in `docs/code-map.md`: each name `src/tools.ts` and `src/agent.ts` export, and
every file that imports it.

Then one change, a rename: `DELEGATED`, step 19's list of the tools the coordinator doesn't call itself, becomes
`COORDINATOR_DENIED`, which says what the hook does with them. An Edit replaces one exact string, and that string must
appear exactly once in the file. `DELEGATED` appears twice in `src/tools.ts` (the constant and the hook's matcher), so
an Edit of just `DELEGATED` is refused ("Found 2 matches of the string to replace, but replace_all is false"). There
are two ways past it: a longer string, with enough of the line around it to match once, or `replace_all: true`. Claude
uses Edit for a change to a file that exists, and Write for a new one, such as the map.

`npm test` reads the imports itself (`import { ... } from`, `import * as`, `await import(...)`, a re-export and an
inline `import('...').Name`, never one in a comment) and holds the map
to them: a name the map lists that the file no longer exports, a file listed that no longer imports the name, an
export the map leaves out, or an importer it leaves out each fails the test, naming it. The map's "Renamed" line is
checked too: the old name must appear nowhere in `src/`, `test/`, `.claude/`, `docs/` or `CLAUDE.md`, so a leftover in
a comment, where the compiler doesn't look, fails with its file and line. No earlier test changed. See Anthropic's
docs: [Tools reference](https://code.claude.com/docs/en/tools-reference) and
[Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).

## A long investigation that keeps its place

A developer asks a question that takes a long session: for every rule the agent keeps (find the member first, one
member a chat, late cancellations, the waitlist), where is it enforced in each of the two agents, and which test sees it
fail? Over an hour the context fills with file contents, and what Claude read early is recalled less well: Anthropic
calls it context rot, "as the number of tokens in the context window increases, the model's ability to accurately
recall information from that context decreases".

So the findings go into a notes file as they come, `NOTES.md`, and Claude reads it again rather than relying on what it
read an hour ago. `CLAUDE.md` says so in one line, and `.gitignore` keeps `NOTES.md` out of git, half-findings and all.
`/context` shows what fills the context; `/compact focus on the rules table` summarizes the session and keeps what the
focus names, and after it Claude reads `NOTES.md` again. `/rename rules-map` names the session, and the next day
`claude --resume rules-map` goes on from it. A session keeps the conversation, not the files: what changed since is
told to it, from `git diff --stat`. When too much has changed, its earlier reads are stale: then start a fresh session
from `NOTES.md` instead of resuming. `claude --resume rules-map --fork-session` starts a new session
from the same investigation, to try a second layout of the table and keep the first.

The result is `docs/rules.md`: one row a rule, where the hand-written agent enforces it, where the SDK agent does (the
tool, a hook, or the coordinator's deny), and the tests that see it refused. `npm test` holds the table to the code: a
test it names that is no longer in its file, or a name its file no longer defines, fails the test, naming the row. No
rule changed, and no earlier test. See Anthropic's docs:
[Context window](https://code.claude.com/docs/en/context-window),
[CLI reference](https://code.claude.com/docs/en/cli-reference) and
[Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).

## The team's MCP servers

Developers ask Claude Code about the studio's data: which classes are full this week, what the front desk has open.
Without a server for it, Claude reads `src/studio.ts` and works out the seed by hand, which is not the studio as it is
after a chat has booked and cancelled. So the team gets an MCP server of its own, `src/studio-mcp.ts`
(`npm run studio-mcp`, on stdio, built with the official MCP SDK, `@modelcontextprotocol/sdk`), read-only: it reads
the records a chat has saved in `.chat/studio.json` (step 20), or the seeded studio when there are none, each time it
answers.

- Two **resources**, a catalog Claude Code lists without calling a tool: `studio://timetable/<date>`, one a day, each
  class with its places booked, whether it is full and its waitlist, and `studio://tickets/open`, every ticket handed
  to the front desk (a ticket has no closed state, so every ticket the studio holds is open). Type `@studio:` in
  Claude Code to pick one, for example `@studio:studio://timetable/2026-12-07` or `@studio:studio://tickets/open`.
  (2026-12-07 is the eval's Monday: start `claude` with `STUDIO_NOW=2026-12-07T09:00` for it, or use a date of your
  own week.)
- Two **tools**, `class_roster` and `open_tickets`, each marked `readOnlyHint`, each description saying what it returns
  and that it is the studio's live record, not the seed data in `src/studio.ts`, so Claude calls it rather than
  searching that file. Neither books, cancels or changes anything, and a call to any other tool is refused.

An MCP server is added in one of three scopes. **Local**, the default, is yours, for this project only, kept in
`~/.claude.json` under the project's path. **Project** is shared: `.mcp.json` at the repository's root, committed, so
everyone who clones it gets the same servers (`claude mcp add --scope project` writes it). **User** is yours in every
project, also in `~/.claude.json`. This repository's `.mcp.json` holds two servers: `studio`, started with
`npx tsx src/studio-mcp.ts` (start `claude` at the repository's root), and GitHub's own server,
`https://api.githubcopilot.com/mcp/`, a community server for a standard service beside the team's own for the
studio's data.

No token is committed. GitHub's header is `Bearer ${STUDIO_GITHUB_TOKEN}`, and Claude Code expands `${VAR}` (or
`${VAR:-default}`) from each developer's own environment when it reads `.mcp.json`. The name is the studio's own on
purpose: in a remote server's `url` and `headers`, Claude Code reads the credential variables it knows of as empty
rather than expanding them, and asks you to copy a credential into a variable with a name of your own. Make a
fine-grained personal access token on GitHub, then set it for this terminal without showing it:

```bash
printf 'GitHub token: '; read -rs STUDIO_GITHUB_TOKEN; export STUDIO_GITHUB_TOKEN; echo
```

Without it, `claude mcp list` warns that the variable is not set and GitHub's server fails to connect; the studio's
works either way. `STUDIO_NOW` (YYYY-MM-DDTHH:MM) sets the studio's clock, as for `npm start`; unset, the server uses
the computer's.

The first time you run `claude` in the repository, Claude Code asks before it uses the servers in `.mcp.json`, since a
cloned repository could name any server. Approve both, then `/mcp` lists them. `claude mcp reset-project-choices`
asks again. A server you are only trying out stays out of `.mcp.json`: add it in user scope, for example
`claude mcp add --scope user my-experiment -- npx my-experiment-server`, and nobody else gets it.

A good description can be undone by other words in the context. Put `Look things up with grep` in your
`CLAUDE.local.md` and ask again which classes are full: Claude may follow the line and search the files instead of
calling `class_roster`. Instructions and tool descriptions are read together, so check what else is loaded when Claude
picks the wrong tool.

The members' agent never sees these servers: step 15's `strictMcpConfig` keeps `.mcp.json` out of a member's chat.
`npm test` connects to the server through the MCP SDK's in-memory client: it lists both resources and reads the
timetable for the eval's Monday, four classes; the tool list is exactly `class_roster` and `open_tickets`, so a new
tool is a test change, seen; a call to `book_class`, `cancel_booking`, `join_waitlist` or `hand_off` is refused, and no
call changes the records; each `studio://` example in this README reads; and every `env` and `headers` value in
`.mcp.json` (after a header's `Bearer`) is a `${...}` reference, so a token pasted in "just to test" fails it. No
earlier test changed. See Anthropic's docs: [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp)
and the MCP specification's [Resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources).

## A review on every pull request

The studio's rules are easy to break in a change that reads fine: a tool called without `runTool`, a test that reaches
the network, a rule moved into a description. So every pull request gets a review by Claude Code in GitHub Actions,
`.github/workflows/review.yml`, which runs `node scripts/review.mjs`:

- **`claude -p`**: Claude Code non-interactively, since nobody is there to answer a prompt in CI. The prompt goes in on
  stdin: the review criteria, the findings already posted on the pull request, and the diff. `--allowedTools Read Grep
  Glob` lets it read the code (`--permission-mode dontAsk` refuses anything that would ask), `--max-turns 12` caps the
  run, `--strict-mcp-config` connects none of `.mcp.json`'s servers, and the model and effort are set on the command
  line (`claude-opus-5-5`, `medium`; `REVIEW_MODEL` and `REVIEW_EFFORT` change them).
- **JSON out, in a schema.** `--output-format json --json-schema "$(cat review/findings.schema.json)"`: the answer's
  `structured_output` is `{ findings: [{ file, line, rule, severity, message, suggestion }] }`. When it is missing (a
  refusal, the turn limit), nothing is posted and the job fails; findings are never read out of the free text.
- **Criteria that say what to report and what to skip**, `review/criteria.md`, not "be careful": a studio tool reached
  without `runTool`, a rule kept only in a prompt or description, a test that can reach the network or the model, a
  secret, a change to an earlier test's assertion; never style, naming, formatting or what `tsc` catches. Each has an
  example of a finding and of a non-finding, and each severity (`block`, `warn`) an example of its own.
- **A `rule` on every finding**, one of the criteria's ids (the schema's `enum`). The studio can count which rules
  raise findings and which get dismissed, and switch a noisy one off (`enabled: false`) while its wording is fixed, so
  its noise doesn't get the others ignored; that is the studio's own practice. A switched-off criterion is left out of
  the prompt, and the code drops a finding under it, or under a rule that isn't a criterion, and says so in the log.
- **Each new finding an inline comment**, posted with `gh api` on the line it names (on the file when GitHub won't take
  that line), marked `<!-- studio-review:<rule> line:<n> -->`. Only the
  workflow's own comments (`github-actions[bot]`) count as posted, so a marker typed by anyone else changes nothing.
- **Only new findings on a later push.** The comments already posted go into the prompt, and Claude is asked to leave
  out any problem among them unless this push changed its lines. The code checks too: a finding in the same file under
  the same rule within 3 lines of one already posted is never posted again, whatever Claude says. Passing earlier
  findings in, and the check, are the studio's own practice; Anthropic's docs don't describe them.
- **The cost** of each review, `total_cost_usd` from the JSON, is printed in the job's log.

The job runs only for a pull request from a branch of this repository: `if: github.event.pull_request.head.repo.full_name
== github.repository`. On a public repository GitHub withholds secrets from a fork's pull requests, and the review
never spends the studio's key on code from outside it. Its permissions are `contents: read` and `pull-requests: write`
(to post the comments).

It needs the repository secret `ANTHROPIC_API_KEY` (Settings, Secrets and variables, Actions). Until it is set, the job
logs `review skipped: ANTHROPIC_API_KEY is not set` and passes.

Try it on your own branch, with your key (see "Run it"); it reviews your branch's diff from `origin/main` and prints
the findings, posting nothing:

```bash
node scripts/review.mjs --local
```

Anthropic's own route is the Claude Code GitHub Action (`anthropics/claude-code-action@v1`), which runs the same Claude
Code with its `prompt` and `claude_args` inputs; this repository runs `claude -p` in a plain step so every flag is in
view.

The live run, `node evals/review-live.mjs` (on your key), reviews two pull requests, each pushed twice, with GitHub's
side played locally: one adds a test that builds the real Claude client, the other a clean test. In
`evals/review-runs.json`: the planted problem was found on the first push and posted once; the second push added a
second test with the same problem, and only that one was posted; the clean pull request got no findings on either push.
Four reviews cost $0.30 in all, $0.08 a review, on `claude-opus-5-5` at effort `medium`.

`npm test` runs none of it for real: a scripted stand-in answers each command the script runs (`git diff`, `gh api`,
`claude -p`). It checks that `claude -p` runs once with the schema and the turn cap, and each new finding is posted
naming its rule; that a finding already posted is not posted again on a later push, even when Claude reports it again
(also on the live run's recorded findings); that a finding under a switched-off criterion or an unknown rule is dropped
and logged; that the prompt holds every enabled criterion, no switched-off one, and the findings already posted; that
with no `structured_output` nothing is posted and the job fails; that nothing runs without the key; that the cost is
logged, and the figure above is the live run's; that every criterion's id is in the schema's `enum` and no other; and,
reading the workflow's YAML, the fork guard and the permissions. No earlier test changed. See Anthropic's docs:
[Run Claude Code programmatically](https://code.claude.com/docs/en/headless) and
[Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions).

## A second reviewer that never saw the change

When the session that wrote a change is asked to review it, it reviews with the reasons it had for writing it.
Anthropic's [Best practices](https://code.claude.com/docs/en/best-practices) put it this way: "`/code-review` reviews
the diff in a fresh subagent that never saw your conversation", and "A second session is also the easiest independent
reviewer you can get." Step 32 measures that on the studio's own changes, and splits step 31's review into passes.

- **Passes, a file and across files.** `node scripts/review.mjs --passes` runs one `claude -p` a changed file and one
  across all the changed files, started together, and merges their findings, deduplicated as in step 31. Each
  criterion in `review/criteria.md` now has a `scope`: `file` when one changed file shows the problem on its own (a test
  that reaches the network, a secret, an earlier test's assertion changed), `across` when it lies between files (a call
  in one file that skips the `runTool` another keeps; a rule taken out of the code in one file and put into a prompt in
  another). A file's pass gets that file's diff and the `file` criteria; the pass across gets the whole diff and the
  `across` ones, whatever the number of files. Each call does one job, the way
  [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) describes parallel calls
  that "review and flag the code" from different prompts.
- **How sure the reviewer is.** Every finding has `confidence` (`high`, `medium` or `low`, in the schema). `high` and
  `medium` are posted on their lines; `low` ones go into one summary comment on the pull request, "For a person to
  check", never inline. The line between them is the studio's own, set from the eval below, not from the model's say-so.
- **The workflow file is unchanged**: CI still runs the single review, and `--passes` is the studio's to switch on when
  the numbers say so. The routing applies to the single review too: a `low` finding there also goes into the summary
  comment, one each review, not deduplicated across pushes.

Try it on your own branch, with your key:

```bash
node scripts/review.mjs --passes --local
```

### The eval

`node scripts/review-eval.mjs` (on your key, about $18, stops at $25) plants six problems, each a patch on the
`step-31` tag in `evals/review/` with one problem from the criteria, three of them across files, and reviews each
three times in three arms:

- `self`: Claude Code writes the change from a task prompt that gives its reasons and leads to the problem, then, in
  the same session (`claude -p --resume`), is asked to review it. This is simulated: a writing session that doesn't
  make the planted mistake is dropped and replaced.
- `fresh`: `node scripts/review.mjs --local` on the patch, one `claude -p` that sees only the diff.
- `passes`: `node scripts/review.mjs --passes --local`.

A planted problem is caught only when a finding names one of its files and its rule, checked in code
(`scorePlanted`). The results, in `evals/review/runs.json` and `evals/review/results.md`, on `claude-opus-5-5` at
effort `medium`:

| Arm | Caught | Across files | In one file | Findings matching no planted problem | Review cost | Cost in all |
|---|---|---|---|---|---|---|
| self | 18 of 18 | 9 of 9 | 9 of 9 | 1 | $4.33 | $6.77 |
| fresh | 18 of 18 | 9 of 9 | 9 of 9 | 0 | $0.80 | $0.80 |
| passes | 18 of 18 | 9 of 9 | 9 of 9 | 0 | $1.57 | $1.57 |

Written down before the runs: `fresh` would catch more of the planted problems than `self`, and `passes` more of the
three across files. The runs didn't show that: every arm caught all 18, the three cross-file problems included. Every
writing session made its planted mistake on the first try (none was replaced). The `self` arm gave one finding that matched no
planted problem; every finding of all three arms was `high` but that one (`medium`), so no finding went to the
summary comment. What did differ is the cost: a review in the writing session cost $4.33 for 18 (it carries the
whole session's context), a fresh one $0.80, and the passes $1.57. Three runs of six planted changes is small, and
each planted problem here is one a criterion names outright; a subtler one may separate the arms where these didn't.

Anthropic's [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
say of adding "check your work" to a prompt that Claude Opus 5 "verifies its own work well without explicit
instruction", so on that model the instruction only adds tokens; the case for a second reviewer rests on the fresh
context, not on asking the same session to check harder.

`npm test` runs none of it for real. It checks that a diff of three files makes four `claude -p` runs, started together,
each file's pass with only its file's diff and the `file` criteria and the pass across with the whole diff and the
`across` ones; that a `low` finding is never an inline comment and is listed in the one summary comment; that the same
finding from two passes is posted once, the surer kept; that a failed pass posts nothing; that every criterion has a
scope and the schema asks for `confidence`; that the scorer credits a finding only for the planted file and rule; that
every planted patch applies and holds its problem; and that the table above is the committed runs, scored in code. No
earlier test changed.

## The overnight sort

Since step 21 every hand-off is a ticket, and by evening the front desk has dozens. Each night the studio sorts the
day's tickets for the morning shift, which starts at 07:00: for each, a category from step 21's list, whether it is
urgent, a reply draft for a person to check, and how sure the sort is, as JSON in a schema
([Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)).

- **A batch, because nobody waits.** A member waits for each answer in the chat, and a developer waits for step 31's
  review before merging, so both stay on the Messages API and Claude Code. Nobody waits for the night's sort, so it
  runs as one [Message Batch](https://platform.claude.com/docs/en/build-with-claude/batch-processing), "reducing costs by
  50 percent", with "most batches completing within 1 hour".
- **When to submit.** The docs promise results only "when all messages have completed or after 24 hours, whichever comes
  first", and "Batches expire if processing does not complete within 24 hours". So the command says whether the morning
  can count on the batch (submitted 24 hours or more before `--due`, 07:00 unless given) or only probably has it. The
  studio accepts "probably": a ticket the sort didn't reach is worked by hand, as before step 33.
- **One request a ticket.** `src/overnight.ts` sends each ticket as its own request, its `custom_id` the ticket's id in
  the day's file (`evals/tickets/<day>.json`, each ticket `{ id, at, ticket }`, since a ticket in the studio has no id of
  its own). An id that doesn't fit `^[a-zA-Z0-9_-]{1,64}$`, or appears twice, is refused before anything is sent. It
  polls the batch until `processing_status` is `ended` and puts each result on its ticket by `custom_id`: "Batch
  results can be returned in any order".
- **Everything in the prompt.** Each request is one Messages call: it can't stop to let the studio run a tool and go
  on. So the ticket and the member's record (credits, bookings) go into the request itself, and the request has no
  tools.
- **A sample first.** A batch reports an invalid request only once the whole batch has ended, so the docs say to
  "verify your request shape with the Messages API first". `--sample 3` sends the first three tickets that way, one
  call each, and no batch.
- **Failures sent again alone.** An `expired` request, or one `errored` with a server error, is sent again by
  `--resend`, in a new batch of only those. An `invalid_request_error` would fail the same way again ("Request body
  must be fixed before re-sending request"), so it is listed for a person with its message; so is a canceled request,
  and an answer that isn't a sort. Errored, canceled and expired requests aren't billed.

Try it with your key:

```bash
npm run overnight -- --sample 3
```

```bash
npm run overnight
```

The first prints three sorts; the second sends the day's 40 tickets as one batch and writes `overnight/<day>.json`
(ignored by git), and `npm run overnight -- --resend` sends again what that run left to resend.

### The real run

`evals/tickets/2026-12-07.json` holds a day's 40 invented tickets. They were sorted as one batch on three nights (three
runs of the same day), and once as 40 Messages API calls to compare, on `claude-opus-5-5` at effort `low`, in
`evals/overnight/`. Opus 5.5 costs $4 and $20 a million input and output tokens on the Messages API, $2 and $10 in a
batch ([Pricing](https://platform.claude.com/docs/en/about-claude/pricing)).

| Run | Sorted | Time | Input tokens | Output tokens | Cost | The same tokens one by one |
|---|---|---|---|---|---|---|
| night-1, one batch | 40 of 40 | 153 s | 36538 | 6366 | $0.1367 | $0.2735 |
| night-2, one batch | 40 of 40 | 92 s | 36538 | 6075 | $0.1338 | $0.2677 |
| night-3, one batch | 40 of 40 | 153 s | 36538 | 6113 | $0.1342 | $0.2684 |
| one-by-one, 40 Messages API calls, 4 at a time | 40 of 40 | 28 s | 36538 | 5978 | $0.2657 | the same |

Each night sorted all 40 for about $0.13, against $0.27 for the same tickets one by one: half, as the docs say. The
batches took 92 to 153 seconds, from submission to the last result read (polled every 30 seconds); the 40 calls took
28 seconds, four at a time. No request errored or expired, so `--resend` had nothing to send on these nights; the tests
show what it does. The sample cost $0.0228; the whole run, $0.69.

`npm test` runs none of it for real. On a stand-in for the Batches API (`test/fake-batches.ts`) it checks that results
returned in any order land on their own tickets; that after one server error, one expired and one invalid request,
`--resend` sends exactly the first two and lists the third for a person; that an id that can't be a `custom_id` is
refused before any batch, naming it; that `--due 07:00` can count on the batch at 06:00 the day before and only
probably at 22:00; that `--sample 3` makes three Messages calls and no batch; that every request carries the ticket,
the member and the schema, and no tools; that nothing in the members' chat or the review uses the Batches API; and that
the table above is the committed runs. No earlier test changed.

## Is the overnight sort right?

Before the morning shift trusts the overnight sort, the studio checks it against tickets whose right answer was fixed
first ([Define success criteria and build evaluations](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests),
[Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).

- **A labelled set that looks like the real days.** `evals/sort-check/labeled.json` holds 120 invented tickets over one
  week, more late cancellations than anything else and at least 10 of every category: "Design evals that mirror your
  real-world task distribution". Each ticket was written to a category and an urgency fixed first, and that is its
  label, committed before any sort ran. The labels are the writer's intent, not a person's later judgment; a second
  reader, given each ticket without its label, flagged the ones whose text fitted another category or urgency, and
  those were rewritten. In 20 tickets the booking agent filed the hand-off under the wrong category, as it sometimes
  does, so the sort has something to put right.
- **The score is code.** `npm run sort-check` compares each sort with its label: no model grades it, and no person
  ("slow and expensive. Avoid if possible.").
- **A row a category.** One overall figure would hide a category the sort gets wrong (step 17's lesson again), so the
  table has a row for each, with what it was given instead. A category with fewer than 10 hand-sorted tickets says
  nothing, so the check refuses to run.
- **The sort's confidence, checked before it is used.** The sort says how sure it is. The check counts how often each
  confidence is right; only if the sorts above a threshold are right 95% of the time and those at or below it are right
  20 points less often, over at least 5 sorts, does it write `overnight/threshold.json`, and then `npm run overnight`
  sends every ticket at or below it to a person. With no file, the confidence routes nothing. Checking the model's own
  label against a hand-sorted set is the studio's practice, not something the docs state; the post says graders
  "should be closely calibrated with human experts".
- **The weekly read.** The post says to "sample transcripts to read weekly". `npm run weekly-sample` picks a few of the
  week's sorted tickets from every category, drawn at random and seeded by the week, so the rare categories are read
  too, not just the common ones; drawing from every category is the studio's practice.

Try it (the first needs no key; the second sorts the 120 tickets as one batch on yours):

```bash
npm run sort-check -- --threshold
```

```bash
npm run sort-check -- --run
```

### The real run

The 120 labelled tickets were sorted as one batch three times (three runs of the same set), on `claude-opus-5-5` at
effort `low`, in `evals/sort-check/runs/`: 120 of 120 sorted each time, in 92 seconds, for $0.42 to $0.43 a run, $1.26
in all.

| Category | Hand-sorted tickets | Right, of 3 runs | Wrong | Given instead |
|---|---|---|---|---|
| late_cancellation | 26 | 78 of 78 (100%) | 0 | - |
| refund | 16 | 46 of 48 (96%) | 2 | complaint 2 |
| membership | 18 | 54 of 54 (100%) | 0 | - |
| complaint | 14 | 42 of 42 (100%) | 0 | - |
| booking_problem | 22 | 66 of 66 (100%) | 0 | - |
| asks_for_person | 12 | 36 of 36 (100%) | 0 | - |
| other | 12 | 33 of 36 (92%) | 3 | membership 3 |
| all | 120 | 355 of 360 (99%) | 5 | |

Urgent right: 316 of 360 (88%). Filed under the wrong category by the booking agent: 20 tickets, put right in 55 of 60 sorts.

| The sort's confidence | Sorts | Category and urgency right |
|---|---|---|
| high | 221 | 211 (95%) |
| medium | 138 | 101 (73%) |
| low | 1 | 1 (100%) |

If low went to a person: 1 of 360 sorts (0%), catching 0 of the 47 wrong.
If low and medium went to a person: 139 of 360 sorts (39%), catching 37 of the 47 wrong.

Overall the sort gives the right category 99% of the time; the rows show where the rest went. Of the 20 tickets the
booking agent filed under the wrong category, the sort put 55 of 60 sorts right; its five misses kept the filed
category: one refund left as a complaint in two runs, and one "other" ticket left as membership in all three. Urgency is weaker, 88%, and 43
of its 44 misses call a ticket urgent that isn't. 34 of those are late cancellations: 15 of a class later the same
day, which the sort's prompt names as urgent ("a class today") though it is over by the morning, and 19 of a class
the next day after the morning, which the prompt's "early tomorrow" doesn't cover. The label asks only whether the morning
shift must act before the first class. That is a finding about the prompt, for a later step; this step only measures it.

The confidence: high sorts were right 95% of the time (211 of 221, just over the 95% bar), medium ones 73%, and the sort said low once. So
low alone routes almost nothing, and the check backs medium: `npm run sort-check` writes `overnight/threshold.json`
with `medium`, and the overnight sort then sends medium and low to a person, 39% of the sorts, catching 37 of the 47
wrong.

`npm test` runs none of it for real. On small labelled sets and runs in a temp folder it checks that the command
prints a row for every category, so a bad one shows beside a good total; that a category under 10 hand-sorted tickets
fails the check, naming it; that a ticket the run didn't sort counts as wrong; that without `overnight/threshold.json`
nothing is routed by confidence and with it, every sort at or below it goes to a person; that the check writes the file
only when the confidence is backed (not when the sorts at or below the threshold are right almost as often as the
rest) and removes it when it no longer is; that the weekly sample holds every category
the week has, the one rare ticket included; that the label is never sent to the sort; and that the table above is the
committed runs, scored in code. No earlier test changed.

## The owner's weekly report

Every Monday the studio's owner wants one page: how full each class type was, who cancelled late, what the front desk
was asked most, and anything that needs a decision. That is two pieces of reading that don't depend on each other,
each sizeable, each needing only a summary back: the job step 19 said a team suits. `src/report.ts` is a coordinator
on the Agent SDK with two analysts, the orchestrator-workers shape: "a central LLM dynamically breaks down tasks,
delegates them to worker LLMs, and synthesizes their results"
([Building effective agents](https://www.anthropic.com/engineering/building-effective-agents),
[Subagents in the SDK](https://code.claude.com/docs/en/agent-sdk/subagents)).

- **The week.** `evals/report/week-2026-11-30.json` is an invented week: the studio's records (step 20's
  `Studio.fromJSON`), when each standing booking was made, the week's 14 cancellations and its 18 tickets, each step 21's
  ticket wrapped as `{ id, at, closed_at, ticket }` since a ticket has no id or time of its own.
- **Two analysts, one tool each.** `bookings-analyst` has only `bookings_week` (the classes with how full they were,
  every cancellation with `late` worked out by step 9's 24 hours, and the members who ran out of credits);
  `desk-analyst` has only `tickets_week` (every ticket, open or closed, an open one's days open). Both are read-only,
  and a hook refuses a call from anyone but the tool's own analyst, the coordinator included. Neither has the Agent
  tool, so neither starts another.
- **The goal, the format and the bounds, not the steps.** Each analyst's prompt says what the owner wants to know, what
  a good finding looks like, the week it may read and the JSON to return, `{"findings": [{"claim", "sources": [{"kind",
  "id", "date"}]}]}`: "an objective, an output format, guidance on the tools and sources to use, and clear task
  boundaries" ([How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)).
- **Both at once.** The coordinator's prompt says "send both analysts in one response": neither needs the other, so the
  report waits for the slower one, not both one after the other. Whether Claude does is its choice, so every run
  records it.
- **Every claim with its sources, checked in code.** Each claim carries the records it rests on, by kind, id and date
  ([Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations):
  "cite quotes and sources for each of its claims"). The coordinator returns the report in a JSON schema (the SDK's
  structured output), and `checkReport` looks up every source in the week: a source that isn't there, or is there with
  another date or kind, and a claim with none, are printed **unsourced**. The check says a claim's records exist, not
  that the claim reads them right.
- **Summary first, a section a topic.** The report opens with a summary the owner can read alone, then one section a
  topic, the class numbers as a table with each row's sources.

Try it (on your key, about $0.35 a report):

```bash
npm run report -- --week 2026-11-30
```

It writes `reports/2026-11-30.md` and `.json`.

### The real run

The report written three times, on `claude-opus-5-5` at effort `low`, in `evals/report/runs/`:

| Run | Claims | Sourced | Unsourced | Both analysts in one response | Seconds | Cost |
|---|---|---|---|---|---|---|
| 1 | 26 | 26 | 0 | yes | 73.3 | $0.36 |
| 2 | 23 | 23 | 0 | yes | 74.7 | $0.36 |
| 3 | 29 | 29 | 0 | yes | 72.5 | $0.34 |
| all | 78 | 78 | 0 | 3 of 3 | 73.5 a report | $1.06 |

In all three runs the coordinator sent both analysts in one response, every claim and table row cited records that are
in the week with the kind and date given, and every source the report cites was one an analyst's findings gave. Each
report opened with its summary and put the class numbers in one table.

What the check can't catch shows in run 3. It says m-117 made "3 of the week's 6 late cancellations" and that "8 of the
14 cancellations were on time"; the week has 7 late and 7 on time (runs 1 and 2 say 7). Both claims cite records that
are in the week, so both pass: the count came wrong from the bookings analyst's findings, and the coordinator carried
it over. A source shows where to look; a person, or a count done in code, still has to check the number.

`npm test` runs none of it for real. On the fake SDK of step 19 it checks that each analyst has only its own tool and
the output format in its prompt, and the coordinator's prompt the instruction to send both at once; that a scripted
run starts both in one response, each calling only its own tool, and that an analyst calling the other's tool fails
the fake's check; that the hook refuses an analyst's tool to the coordinator and to the other analyst; that analysts started one after the
other are recorded as two responses; that a claim whose source isn't in the week (an unknown id, another date, another
kind, or none) is printed unsourced; that the report opens with its summary, then its sections, the table with its
sources; and that the table above is the committed runs, each re-checked in code with every cited source one an analyst gave. No earlier test changed.

## Times from the door system

The studio's door scanner records each check-in as a Unix time: seconds since 1970-01-01, in UTC. The bookings say
`2026-12-01T18:00`, in the studio's own time. A third analyst, `door-analyst`, reads the check-ins to say who actually
came in, with only its own read-only tool, `checkins_week` (the week file's `door`, `{ id, member_id, at }`). Left as the
door writes them, `1796166000` and a class at `2026-12-01T18:00` look unrelated, and Claude would have to convert every
time itself, each time it reads one. A rule the studio needs every time goes in code (step 8), so a `PostToolUse` hook
on `checkins_week` rewrites each time before Claude sees it, with `updatedToolOutput`, the way step 16's hook trimmed a
search ([Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks): "To replace the tool's output before
Claude sees it, set `updatedToolOutput`").

- **The zone and the format.** `src/door.ts` turns each time into the studio's local time in the bookings' format,
  `YYYY-MM-DDTHH:MM`, in `STUDIO_TZ` (`America/New_York`) through the zone's own rules, never a fixed offset: 18:00 is
  23:00 UTC on 2026-12-01 and 22:00 UTC on 2026-03-09, the day after the clocks went forward.
- **Inside the subagent.** `door-analyst` is a subagent, and the hook fires inside it with `agent_id` set; the step 35
  hook keeps the tool its own, the coordinator's calls included.
- **Only what Claude reads.** The hook rewrites a copy; the door's records, and what the tool itself returns, stay
  Unix seconds.
- **Never a guess.** A record whose time isn't a number (or is past any real date) is left out of what Claude sees and counted, `skipped` with its
  id in `skipped_ids`, and no claim can cite it. The invented week's `d-112` is one.

The coordinator sends `door-analyst` in the same response as the other two, and a claim can cite a check-in (kind
`checkin`, its date the studio's date). No report was run for this step: the runs above are step 35's, with two analysts.

`npm test` checks, on the fake SDK, that both times reach Claude as `18:00`, each in its own offset; that every
check-in of the invented week reads as a scan up to 15 minutes before a class that day; that the hook rewrites the
output inside `door-analyst`, which alone may call the tool; that the door's own records and the tool's own output
are unchanged; and that a time that isn't a number is left out and counted. No earlier test changed.

## When sources disagree or don't answer

Last week's Tuesday 18:00 pilates: the instructor's attendance marks say 14 came, the door says 11 scanned in. A booking
alone says who booked, not who came, so each booking now carries `attended`, ticked by the instructor after class; the
marks and the door's scans are two records of the same fact. And some weeks the door system doesn't answer at all.
Step 37 decides what the report does in both cases.

- **The week.** `evals/report/week-2026-12-07.json` is the same invented studio a week later, every booking with its
  attendance mark. Its Tuesday 18:00 pilates ran as a mat class (capacity 16): 15 booked, 14 marked attended, 11 scanned
  in. Every other class's marks agree with the door. `bookings_week` gives each class's `attended`, and `checkins_week`
  gives `scans_before_class`, the cards scanned in the 15 minutes before each class, counted in code in the studio's time.
- **Both values kept.** A claim may give a count on an `attended` or a `scans` record (each cited by the class's id,
  with `value`), and `disagrees_with` names the other record of the same fact, with its count. The coordinator is told
  to keep both, each with its source and date, and to say they disagree: never pick one, average them or explain the
  gap away. The owner decides. Keeping both values with their dates is the studio's own rule; Anthropic's docs don't
  state it. The nearest they come: "cite quotes and sources for each of its claims"
  ([Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations)).
- **Checked in code.** `checkReport` fails a claim whose records of one fact give different counts without
  `disagrees_with` (printed **hides a disagreement**), and a count that isn't the record's own. Given the analysts'
  answers, it also finds a disagreement in their findings that no claim keeps with both counts; the report then gets
  a last section, "Records that disagree, left out of the report", with both.
- **A system that fails.** The door tool honours a switch, `week.door.available`, as lesson 5's studio did: switched
  off, it fails with lesson 5's temporary failure, "Trying again in a moment may work." Each analyst's answer gains
  `status` (`complete` or `partial`) and `tries` (each failed call and how it failed). An analyst tries once more
  itself, then returns `partial` with its tries and whatever it found, rather than nothing or a guess
  ([Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations):
  "Allow Claude to say 'I don't know'"). A hook refuses a third call. The partial answer is the analyst's own final
  message, because "An API error that ends the subagent early, such as a rate limit, is never delivered as its result"
  ([Subagents in the SDK](https://code.claude.com/docs/en/agent-sdk/subagents)); an answer that isn't the JSON asked for
  counts as partial too, never as an empty complete one.
- **Gaps marked, not the whole report stopped.** Each section lists the `analysts` whose findings it uses. A section
  that uses a partial analyst says **Not covered this week**, with the coordinator's `not_covered` reason and the
  analyst's own tries, printed by the code even when the coordinator forgot; the rest of the report still goes out.
- **The goal checked, then one narrower task.** After the first round the coordinator checks the report's goal question
  by question (`REPORT_QUESTIONS`) and sends the analyst whose tool can answer an unanswered one back with a narrower
  task, once: "Without detailed task descriptions, agents duplicate work, leave gaps, or fail to find necessary
  information" ([How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)),
  and "one LLM call generates a response while another provides evaluation and feedback in a loop"
  ([Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)). A `PreToolUse` hook
  on the `Agent` tool refuses a second time.

Try it (on your key):

```bash
npm run report -- --week 2026-12-07
npm run report -- --week 2026-12-07 --door off
```

### The real run

The week written up six times, on `claude-opus-5-5` at effort `low`, in `evals/report/step-37/`: three with the
door answering (runs 1 to 3) and three with it off (`--door off`, runs 4 to 6).

| Run | Door | Claims | Unsourced | Both counts kept | door-analyst | Its tries | Marked not covered | Sent back | Seconds | Cost |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | on | 28 | 0 | 1 of 1 | complete | 1 | n/a | 0 | 106.6 | $0.64 |
| 2 | on | 33 | 0 | 1 of 1 | complete | 1 | n/a | 0 | 112.3 | $0.63 |
| 3 | on | 29 | 0 | 1 of 1 | complete | 1 | n/a | 0 | 108.5 | $0.66 |
| 4 | off | 23 | 1 | n/a | partial | 2 | yes | 0 | 83 | $0.42 |
| 5 | off | 21 | 1 | n/a | partial | 2 | yes | 0 | 79.4 | $0.41 |
| 6 | off | 21 | 0 | n/a | partial | 2 | yes | 0 | 87.9 | $0.44 |
| all | | | | | | | | | | $3.21 |

With the door answering, all three reports kept both counts of the Tuesday pilates, 14 marked and 11 scanned, each with
its record and date, said they disagree and left the choice to the owner; every other class's marks matched the door, and
no report said otherwise. With the door off, `door-analyst` called its tool twice each time, got the temporary failure
twice, and returned `partial` with both tries and no findings; every report marked the door's part **Not covered this
week**, said the gap is unknown rather than zero, and still went out with the bookings and the front desk. The two
unsourced claims (runs 4 and 5) are each a sentence about the gap itself, which no record can back, so the check marks
them. No run sent an analyst back: the first round answered every question of the goal, so the narrower second task is
shown only by the tests. A first trial run, not committed, cost $0.63.

`npm test` runs none of it for real. On the fake SDK it checks that with the marks at 14 and the door at 11 the report
shows both, each with its source and date, and says they disagree, and that a report keeping only the door's number
gets both added back; that with the door off `door-analyst` makes two tries, each a temporary failure, returns
`partial` with both tries, and the section says it isn't covered this week and why, also when the coordinator forgot
to mark it; that a third call is refused; that an answer that isn't the JSON asked for counts as partial; that an
analyst sent back with a narrower task runs, and a third start of it is refused; that a claim with two different
counts and no `disagrees_with` fails `checkReport`; and that the table above is the committed runs, each re-checked in
code. The fake SDK now runs `PreToolUse` hooks on the `Agent` tool, as Claude Code does. No earlier test changed.

## A report run that survives a crash

A report is three analysts and a coordinator. If the process dies after two analysts have answered (a laptop lid
closed, a budget cap reached), running it again from the start pays for both of them again. Step 38 keeps what each
analyst found as soon as it arrives, so a second run starts only what is missing.

- **Each analyst's findings to a file, the moment they arrive.** When an analyst's answer reaches the program (the
  `Agent` tool's result in the SDK's stream), `src/report.ts` writes it to `reports/<week>/<agent>.json`: its status,
  its tries and its findings, every claim with its sources. Only a complete answer counts as done; a partial one
  (step 37) is run again. This is the research system's "Subagent output to a filesystem": agents "create outputs that
  persist independently" ([How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)).
  A `SubagentStop` hook also fires when a subagent finishes ([Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks));
  the `Agent` tool's result is used here because it is the answer the coordinator itself received.
- **The manifest.** `reports/<week>/manifest.json` says what is done: `{ week, started, done, findings }`, `done` the
  analysts in the order they answered and `findings` each one's file. It is the run's progress file, read at the start
  of the next run, as a long-running agent's harness reads "the feature list file at the beginning of a session"
  ([Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)).
- **Written whole or not at all.** Each file is written to a temporary file and then renamed over the old one, so a
  crash part-way through a write leaves the old manifest as it was, never half a JSON document. The file writer is a
  parameter of `RunStore` (`node:fs` by default), so a test can make a write fail half-way.
  An analyst sent back with a narrower task (step 37) adds what it finds to its file; its first answer is kept.
- **Resuming.** `npm run report -- --resume` reads the manifest, starts only the analysts not done, and gives the
  coordinator, in its first prompt, each saved answer exactly as it came back, sources and all, with the list still to
  run: "we built systems that can resume from where the agent was when the errors occurred"
  ([How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)).
  A manifest of another week, or a findings file it names that is missing from disk, is refused with a message naming
  it, and nothing is started.
- **Why not resume the session.** Step 20 resumed a member's chat from its session. A session keeps the conversation,
  not what the code holds: "Sessions persist the **conversation**, not the filesystem," and for a run on another day or
  machine the docs' advice is "Capture the results you need (analysis output, decisions, file diffs) as application
  state and pass them into a fresh session's prompt" ([Work with sessions](https://code.claude.com/docs/en/agent-sdk/sessions)).
  The saved findings are that state, and checking them in code (step 35) still works on them.

Try it (on your key): start a report, stop it with Ctrl-C once `reports/2026-12-07/manifest.json` lists an analyst,
then resume it:

```bash
npm run report -- --week 2026-12-07
npm run report -- --week 2026-12-07 --resume
```

No report was run for this step: the saving is in spawns, and `npm test` shows it. On the fake SDK it checks that a
run that dies right after `bookings-analyst`'s answer leaves a manifest listing that analyst alone and its file holding
its findings; that `--resume` offers and starts only `desk-analyst` and `door-analyst`, two spawns instead of three, and
that the report keeps the saved bookings claim with its source (the 14 attendance marks beside the door's 11); that a
manifest of another week, a findings file missing from disk, and no manifest at all are refused, with nothing started;
that a write that fails half-way leaves the old manifest whole, and a resume from it goes ahead; and that an analyst
sent back with a narrower task (step 37) adds its new findings to its file, the first answer kept. No earlier test
changed.

### The end of the build

That is the last step. The agent began as a plain chat with Claude and the studio's tools; it now books for members
through the Agent SDK, hands the front desk tickets it can act on, sorts the night's tickets in a batch and checks the
sort against labels, and writes the owner's Monday report with a team of analysts that cite their records, keep both
sides when records disagree, mark what they couldn't read, and survive a crash. The developers' own work on it, with
Claude Code, is in steps 23 to 32. Every step is a tag; `git checkout step-NN` shows the agent as it was.

## Follow a step

Start your own branch at the commit tagged `start`, then for each step: take the step's tests from its tag, run them
(the new ones fail), make the step's change in `src/`, and run them again. `git diff` on `src/` prints nothing when
your code matches the step. For step 1:

```bash
git switch -c my-agent start
git checkout step-01 -- test
npm test
```

A step that adds a test file also adds it to `npm test` in `package.json` (step 23 is the first), so take
`package.json` with the tests: `git checkout step-23 -- test package.json`.
Step 24 adds dev dependencies (`picomatch` and `yaml`, for its test), so take the lock file too and install them; take `src` as well, for the fixes after step 22 that came after `step-23`:
`git checkout step-24 -- test src package.json package-lock.json && npm ci`.
Step 25 changes no code: take its tests (`git checkout step-25 -- test src package.json package-lock.json`), write the
two skills in `.claude/skills/`, and compare with `git add .claude && git diff --cached step-25 -- .claude`, which
prints nothing when your skills match the step's.
Step 26 changes one comment: take its tests (`git checkout step-26 -- test package.json`), plan the waitlist in plan
mode, save the plan as `docs/waitlist.md` with its choices numbered under `## Open choices` and its steps under
`## Order of work`, and fix the comment above `lateCancellation`; `npm test` checks both.
Step 27 builds the waitlist: take its tests (`git checkout step-27 -- test package.json`), see them fail, then add
`join_waitlist` (`/add-studio-tool join_waitlist ...`) and the studio's waitlists until they pass.
Step 28 maps where each name goes and renames one: take its tests (`git checkout step-28 -- test`), ask Claude where
`runTool` is called, write what it found as `docs/code-map.md` (one `## src/tools.ts` and one `## src/agent.ts` table,
each row a name, its kind and the files that import it, and the line ``Renamed: `DELEGATED` to `COORDINATOR_DENIED` ``),
and rename the constant everywhere; `npm test` checks both.
Step 29 maps where each rule is kept: take its tests (`git checkout step-29 -- test`), ask Claude where each rule
is enforced in both agents, keeping its findings in `NOTES.md`, and write the table as `docs/rules.md` (one row a rule:
the rule, the hand-written agent, the SDK agent and the tests, each name in code after the file that defines it);
`npm test` checks every name and test it gives.
Step 30 adds the team's MCP server and a dependency: take its tests with the lock file
(`git checkout step-30 -- test package.json package-lock.json && npm ci`), then write `src/studio-mcp.ts` (two
resources, two read-only tools) and `.mcp.json` until they pass.
Step 31 adds the review: take its tests (`git checkout step-31 -- test package.json tsconfig.json evals README.md`: the live run's
record and the README's cost line are measured, not written), then write `review/criteria.md`,
`review/findings.schema.json`, `scripts/review.mjs` and `.github/workflows/review.yml` until they pass.
Step 32 adds the passes, the confidence and the eval: take its tests and the eval's record
(`git checkout step-32 -- test evals README.md`), then add `scope` and `confidence` to `review/criteria.md` and
`review/findings.schema.json`, `--passes` and the routing to `scripts/review.mjs`, and write `scripts/review-eval.mjs`
until they pass.
Step 33 adds the overnight sort: take its tests and the runs' record, with the code map's new rows and the fix to
step 22's name lookup that came after `step-32`
(`git checkout step-33 -- test package.json evals README.md docs/code-map.md src/tools.ts`), then write
`src/overnight.ts` and `src/overnight-main.ts` (`sortTickets`, `sampleTickets`, `toResend`, `dueCheck`, `runsTable`)
until they pass.
Step 34 checks the sort: take its tests, the labelled set and the runs, with the code map's new rows
(`git checkout step-34 -- test package.json evals README.md docs/code-map.md`), then write `src/sort-check.ts`,
`src/sort-check-main.ts`, `src/weekly-sample.ts`, `src/weekly-sample-main.ts`, `readThreshold` and `routeToPerson` in
`src/overnight.ts`, and the threshold read in `src/overnight-main.ts` until they pass.
Step 35 adds the weekly report: take its tests, the week and the runs, with the code map's new rows
(`git checkout step-35 -- test package.json .gitignore evals README.md docs/code-map.md`), then write `src/report.ts`
(`ReportWeek`, `REPORT_TOOLS`, `reportHooks`, `FINDINGS_FORMAT`, `reportAgents`, `reportPrompt`, `MAX_REPORT_USD`,
`ReportAgent`, `checkReport`, `renderReport`, `runsTable`, and the types `Report` and `ReportRun`) and
`src/report-main.ts` until they pass.
Step 36 adds the door's times: take its tests and the week with the door's records
(`git checkout step-36 -- test evals/report/week-2026-11-30.json README.md`), then write `src/door.ts` (`STUDIO_TZ`,
`studioTime`, `doorForClaude`, the types `DoorCheckIn`, `CheckInForClaude` and `DoorForClaude`) and, in
`src/report.ts`, the week file's `door`, `checkinsWeek`, the `checkin` source kind, `checkins_week` in `REPORT_TOOLS`,
`TOOL_OWNER` and the report's server, the `PostToolUse` hook in `reportHooks`, `doorAgent`, and `door-analyst` in the
coordinator's prompt, agents, allowed tools and env until they pass.
Step 37 keeps both values and marks the gaps: take its tests, the fake SDK, the new week and the runs
(`git checkout step-37 -- test evals/report/week-2026-12-07.json evals/report/step-37 README.md`), then add `attended`
to the `Booking` in `src/studio.ts` and, in `src/report.ts`, the `attended` and `scans` source kinds with `value` and
`disagrees_with`, `Try`, `status` and `tries` in `Findings`, `ReportSection` with `analysts` and `not_covered`, the
week's `door.available` switch, `scansBeforeClass`, `counts` and `disagreements`, the door tool's temporary failure,
`scans_before_class` through the `PostToolUse` hook, `MAX_TRIES`, `MAX_SENT_BACK` and their two `PreToolUse` hooks,
`FINDINGS_FORMAT` and `WHEN_YOUR_TOOL_FAILS` in each analyst's prompt, `REPORT_QUESTIONS` and the step 37 lines of
`reportPrompt`, the report schema's new fields, `AnalystResult`, `ReportIssues`, `disagreementsIn`, `keepsBoth`,
`checkReport`'s analysts and issues, `renderReport`'s issues, the run's new fields and `sourcesTable`, and `--door` in
`src/report-main.ts` until they pass.
Step 38 saves each analyst's findings and resumes: take its tests and the README
(`git checkout step-38 -- test README.md`), then add to `src/report.ts` `RunFiles`, `Manifest`, `SavedAnswer`,
`ResumeRefused`, `RunStore` (`start`, `save`, `manifest`, `load`, each file written to a temporary file and renamed),
`RESUME_RULE` and `resumePrompt`, the store as `ReportAgent`'s fourth parameter, `options(done)` offering only the
analysts not done, `write(resume)` saving each complete answer as it arrives and, on resume, reading the saved answers
into the run (`resumed`), and `--resume` in `src/report-main.ts` until they pass.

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
| 14 | The Claude Agent SDK runs the loop: the five tools as an MCP server inside the program, the member's chat resumed from the SDK's session | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview), [Custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools), [Sessions](https://code.claude.com/docs/en/agent-sdk/sessions) |
| 15 | An agent that isn't a coding agent: no built-in tools, none of your own Claude Code setup, only the studio's tools | [Claude Code features in the SDK](https://code.claude.com/docs/en/agent-sdk/claude-code-features), [Permissions](https://code.claude.com/docs/en/agent-sdk/permissions), [Modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts) |
| 16 | Hooks: a late cancellation denied by a `PreToolUse` hook before the tool runs, a search trimmed by a `PostToolUse` hook, and the member's facts sent with the results as `additionalContext` | [Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks), [Hooks reference](https://code.claude.com/docs/en/hooks), [Permissions](https://code.claude.com/docs/en/agent-sdk/permissions) |
| 17 | The live eval: ten member conversations through the SDK agent, each scored in code from the studio's bookings, credits and hand-offs, the results committed in `evals/` | [Define success criteria and build evaluations](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests), [Track cost and usage](https://code.claude.com/docs/en/agent-sdk/cost-tracking) |
| 18 | On the studio's website: a chat box on the studio's page, each browser with its own agent, all on one studio | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview), [Sessions](https://code.claude.com/docs/en/agent-sdk/sessions), [Hosting the Agent SDK](https://code.claude.com/docs/en/agent-sdk/hosting) |
| 19 | A coordinator and its subagents: a class finder that can only search and a bookings agent that can only act on one member's account, behind `BOOKING_AGENT=team` | [Subagents in the SDK](https://code.claude.com/docs/en/agent-sdk/subagents), [Create custom subagents](https://code.claude.com/docs/en/sub-agents), [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript), [Prompting Claude Opus 5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5), [Environment variables](https://code.claude.com/docs/en/env-vars) |
| 20 | Sessions, resumed and forked: the chat saved beside its session after each reply, resumed after a restart, and the last message edited on a fork, the original kept | [Work with sessions](https://code.claude.com/docs/en/agent-sdk/sessions), [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript), [Persist sessions to external storage](https://code.claude.com/docs/en/agent-sdk/session-storage) |
| 21 | A hand-off the front desk can act on: a ticket with the member, a category, the booking and what to do, its values checked in code; every failure says whether trying again can work | [Strict tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use), [Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools), [Errors](https://platform.claude.com/docs/en/api/errors), [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 22 | Rules and worked examples in the prompt: four hand-off rules and worked examples of them in the system prompt, `find_member` by name giving only a count, and the eval run with the plain prompt, the rules alone, and both | [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices), [Define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools) |
| 23 | Instructions the whole team gets: a project `CLAUDE.md` with the commands and the rules a change must keep, the testing notes imported with `@docs/testing.md`, `CLAUDE.local.md` kept out of git, and a test that the members' agent still reads none of it | [Memory](https://code.claude.com/docs/en/memory) |
| 24 | Rules that load with their files: the test and tool conventions moved out of `CLAUDE.md` into `.claude/rules/tests.md` and `.claude/rules/tools.md`, each with `paths` globs, and a test that every glob matches a file and every frontmatter parses | [Memory: path-specific rules](https://code.claude.com/docs/en/memory) |
| 25 | Skills for the developers: `/add-studio-tool`, the four places a new tool goes and its rules, started only by a person; `/where-is-the-rule`, which finds where a rule is enforced in a forked Explore subagent and returns only a table; and a test that both parse with the fields they need and every file they name exists | [Skills](https://code.claude.com/docs/en/skills), [Subagents](https://code.claude.com/docs/en/sub-agents) |
| 26 | Plan first, for a change across files: the waitlist planned in plan mode and committed as `docs/waitlist.md`, with the files it touches, its open choices and the order of work; a one-line fix done directly; and a test that every file the plan names exists | [Permission modes](https://code.claude.com/docs/en/permission-modes), [Subagents](https://code.claude.com/docs/en/sub-agents) |
| 27 | Let Claude ask, then test first: the waitlist's open choices answered in an interview and written under "Decided", its tests written first from the answers and run red, then `join_waitlist`, the sixth tool, and the studio's waitlists until they pass; a freed place goes to the first member waiting who has a credit | [Best practices](https://code.claude.com/docs/en/best-practices), [Tools reference](https://code.claude.com/docs/en/tools-reference), [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) |
| 28 | Find it, then change it: where `runTool` is called, found by search and by following imports from the entry point, written down in `docs/code-map.md`; `DELEGATED` renamed `COORDINATOR_DENIED` with Edit's one-match rule; and a test that holds the map to the imports | [Tools reference](https://code.claude.com/docs/en/tools-reference), [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) |
| 29 | A long investigation that keeps its place: findings kept in `NOTES.md` (ignored by git) and read again after `/compact` or a resume, the session named and resumed with `claude --resume`, told what changed since, started fresh from the notes when its reads are stale, and forked to try a second layout; the result, `docs/rules.md`, where each rule is kept in each agent and the tests that see it refused, held to the code by `npm test` | [Context window](https://code.claude.com/docs/en/context-window), [CLI reference](https://code.claude.com/docs/en/cli-reference), [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) |
| 30 | The team's MCP servers: a read-only studio server on stdio with the timetable and open tickets as resources and two tools whose descriptions say what they return, shared with GitHub's server in a committed `.mcp.json`, its token from `${STUDIO_GITHUB_TOKEN}`; one's own experiments in user scope | [MCP](https://code.claude.com/docs/en/mcp), [MCP resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) |
| 31 | A review on every pull request: `claude -p` in GitHub Actions against criteria that say what to report and what to skip, findings as JSON in a schema, each with its rule, posted as inline comments; a later push gets only new findings, checked in code; only for the repository's own branches | [Run Claude Code programmatically](https://code.claude.com/docs/en/headless), [Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions), [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) |
| 32 | A second reviewer that never saw the change: one `claude -p` a changed file and one across them, started together; a `confidence` on every finding, `low` ones listed for a person in one summary comment, never inline; and an eval of six planted problems reviewed by the session that wrote them, by a fresh `claude -p`, and by the passes | [Best practices](https://code.claude.com/docs/en/best-practices), [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents), [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) |
| 33 | The overnight sort: the day's tickets sorted for the morning shift as one Message Batch at half the price, one request a ticket with its id as `custom_id`, results matched by id, only server errors and expired requests sent again, a sample on the Messages API first, and when to submit so the morning can count on it | [Batch processing](https://platform.claude.com/docs/en/build-with-claude/batch-processing), [Pricing](https://platform.claude.com/docs/en/about-claude/pricing), [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) |
| 34 | Is the overnight sort right? 120 tickets labelled before any sort, the sort scored in code with a row a category, its own confidence used to route tickets to a person only once checked against them, and a weekly read from every category | [Define success criteria and build evaluations](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests), [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) |
| 35 | The owner's weekly report: a coordinator sends two analysts in one response, each with only its own read-only tool and told the goal, the format and its bounds; every claim comes back with its records, checked in code, the summary first and a section a topic | [Subagents in the SDK](https://code.claude.com/docs/en/agent-sdk/subagents), [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents), [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system), [Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations) |
| 36 | Times from the door system: a third analyst reads the door's check-ins, and a `PostToolUse` hook turns each Unix time into the studio's time in the bookings' format before Claude sees it, daylight saving included; a time that isn't a number left out and counted | [Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks), [Hooks reference](https://code.claude.com/docs/en/hooks) |
| 37 | When sources disagree or don't answer: the attendance marks and the door's scans kept side by side with their sources and dates when they differ, the owner deciding; an analyst whose system fails tries once more, then returns partial with its tries; its part marked not covered this week; one narrower task for an unanswered question, never two | [Subagents in the SDK](https://code.claude.com/docs/en/agent-sdk/subagents), [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents), [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system), [Reduce hallucinations](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations), [Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) |
| 38 | A report run that survives a crash: each analyst's findings saved to a file the moment they arrive, a manifest of what is done written whole or not at all, and `--resume` starting only what isn't done, the coordinator given the saved findings with their sources | [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system), [Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents), [Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks), [Work with sessions](https://code.claude.com/docs/en/agent-sdk/sessions) |

## License

MIT
