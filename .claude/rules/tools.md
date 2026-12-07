---
paths:
  - "src/tools.ts"
---

# Tools

- Every tool in `tools` is `strict: true`, and every object in its `input_schema` has `additionalProperties: false`.
- A tool's description is at least three sentences: what it does, when to use it, and when not to (and what to
  use instead).
- A refusal is thrown, never returned as text: `NotAllowedError` for a call the agent's own rules forbid (another
  member, a late cancellation), `InputError` or `TicketError` for one Claude can correct. `runTool` marks each
  `is_error` with its kind and whether trying again can work.
