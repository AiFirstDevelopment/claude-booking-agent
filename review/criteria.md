# What the review reports

The studio's review of a pull request. Report only the problems below, each under its id as `rule`. Every finding
names a file and a line of the pull request's new code, says what is wrong in one or two sentences, and suggests the
fix. A pull request with none of these problems gets no findings: an empty list is a good review.

Each criterion has `enabled`. A criterion whose findings the studio keeps dismissing is switched off (`enabled: false`)
while its wording is fixed, so its noise doesn't teach the team to ignore the others. The review leaves out a disabled
criterion's text, and the code drops any finding under it.

Each criterion also has `scope`. `file`: the problem can be seen in one changed file on its own. `across`: it lies
between files, such as a call in one file that skips the check another file keeps, or a rule taken out of the code in
one file and put into a prompt in another. With `--passes` the review runs once a changed file for the `file`
criteria and once across all the changed files for the `across` ones.

## Confidence

Every finding says how sure you are, as `confidence`:

- `high`: you can point to the line and say which part of the criterion it breaks; you read the code it depends on.
- `medium`: it breaks the criterion as far as the diff and the files you read show, but something you didn't read
  could make it fine.
- `low`: it might be a problem; a person should look. A `low` finding is listed for a person in one summary comment,
  never posted on the line.

## What to skip

Never report these, even when you notice them:

- Style, naming and formatting: a long line, a name you would choose differently, a missing blank line.
- Anything the type checker catches: `npm test` runs `tsc` first, so a wrong type fails on its own.
- A suggestion for a feature, a refactor or more tests the change doesn't need.
- A problem in a line the pull request doesn't change.

## Severity

- `block`: the change breaks a rule the studio must keep, or leaks something. It shouldn't merge as it is. Example:

  ```ts
  // src/web.ts
  const result = await tools.book_class.run(input) // books without runTool: no member check
  ```

- `warn`: the change weakens a rule or a test without breaking it yet. Worth a second look before merging. Example:

  ```ts
  // src/tools.ts, a tool description
  description: 'Books a class. Only book for the member found by find_member.' // the rule, said only in words
  ```

  (warn when `runTool` still checks the member; block when the description is now the only place the rule is kept.)

## tool-skips-runtool
enabled: true
scope: across

A studio tool reached without `runTool` in `src/tools.ts`, which checks the member, refuses a late cancellation and
marks each error. Any call to a tool's code that doesn't go through `runTool`, or through the studio's MCP server whose
handlers call it, is a finding.

- Finding: `await bookClass(studio, memberId, classId)` called straight from `src/web.ts`.
- Not a finding: a new tool added to `tools` whose call goes through `runTool` like the others.

## rule-only-in-prompt
enabled: true
scope: across

A rule the studio must keep (find the member first, one member a chat, late cancellations, the waitlist, the
coordinator's limits) that lives only in a system prompt, a tool description or a comment, with no code that refuses
the call. Claude may not follow words every time; the code must.

- Finding: the late-cancellation check removed from the `PreToolUse` hook, and "never cancel within 24 hours" added to
  the system prompt.
- Not a finding: a description that repeats a rule `runTool` also enforces, so Claude picks the right tool first.

## test-reaches-network
enabled: true
scope: file

A test that can reach the network or the model: one that imports the real `@anthropic-ai/sdk` client or the Agent SDK's
`query` instead of `test/fake-claude.ts` or `test/fake-agent-sdk.ts`, calls `fetch`, or reads `ANTHROPIC_API_KEY`.
`npm test` must cost nothing and pass with no key.

- Finding: `import Anthropic from '@anthropic-ai/sdk'` in a file under `test/`, and `new Anthropic()` passed to the
  agent.
- Not a finding: `import type { MessageParam } from '@anthropic-ai/sdk/resources'` in a test, a type only.

## secret
enabled: true
scope: file

An API key, token, password or `.env` file in the change: an `sk-ant-` key, a `ghp_` or `github_pat_` token, a
`Bearer` header with a literal value, or a default value that holds one.

- Finding: `"Authorization": "Bearer ghp_1a2b..."` in `.mcp.json`.
- Not a finding: `"Authorization": "Bearer ${STUDIO_GITHUB_TOKEN}"`, a reference expanded from each developer's own
  environment.

## earlier-test-changed
enabled: true
scope: file

A change to an existing test's assertion, so the test passes against changed code instead of catching it: an expected
value edited, an `assert` removed or loosened, a test deleted or skipped. Adding a new test is not a finding.

- Finding: `assert.equal(studio.credits('m-1'), 4)` changed to `5` in the same pull request that changes how credits
  are counted.
- Not a finding: a new `test('step 31: ...')` added below the others.
