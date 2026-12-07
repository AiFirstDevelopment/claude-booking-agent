---
name: where-is-the-rule
description: Finds where one of the studio's rules is enforced in this repository (in code, in a tool's description, in a prompt, or in a hook) and returns only a table of file, line and kind. Use when someone asks where a rule such as late cancellations, the member check or the hand-off is enforced.
argument-hint: "[the rule in words]"
context: fork
agent: Explore
background: false
---

# Where is the rule?

The rule: $ARGUMENTS

This repository is a booking agent for Juniper Street Studio, a fictional fitness studio, in TypeScript. Find every
place under `src/` where this rule is enforced or stated. Search with Grep for the rule's words, the names they
suggest and their synonyms (for late cancellations: `late`, `LATE_CANCELLATION_HOURS`, `hoursUntil`,
`late_cancellation`), then read each hit to decide its kind:

- **code**: a check that refuses or changes a call, such as a `throw new NotAllowedError(...)` or a guard in
  `runTool` or `run` in `src/tools.ts`, or a check in `src/studio.ts`;
- **hook**: a `PreToolUse` or `PostToolUse` hook in `studioHooks` in `src/tools.ts`;
- **description**: a tool's `description` or a field's `description` in the `tools` array in `src/tools.ts`;
- **prompt**: the system prompt, its rules or its worked examples in `src/agent.ts`, or a subagent's prompt there.

A constant that a check uses counts as code, at the line it is defined. A comment alone doesn't count. Don't search
`test/`, `evals/` or `node_modules/`, and change nothing.

Return only this table, one row a place, code first, then hook, description and prompt, and nothing before or after
it:

| File | Line | Kind | What it does |
|---|---|---|---|

If the rule is enforced nowhere under `src/`, return the table with one row: `-`, `-`, `none`, and the words searched.
