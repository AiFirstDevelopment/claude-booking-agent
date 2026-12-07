---
paths:
  - "test/**/*.ts"
  - "src/eval.ts"
---

# Tests and eval cases

- A test scripts Claude and never calls it: `test/fake-claude.ts` for the Messages API, `test/fake-agent-sdk.ts` for
  the Agent SDK (how each works: `docs/testing.md`). A test that needs a key is wrong.
- Assert the studio's records (bookings, credits, tickets) or what a tool sent back, never Claude's words: Claude
  chooses its wording. An eval case in `src/eval.ts` is scored the same way, in code, never by a model.
- A new rule gets a test that sees its refusal: script the tool call that would break it and assert the code refused.
- The studio's clock is the argument: `new Studio('2026-12-07')` in a test, `EVAL_NOW` in an eval case.
