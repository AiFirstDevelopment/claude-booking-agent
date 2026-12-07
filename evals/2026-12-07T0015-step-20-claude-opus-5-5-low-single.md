# Live eval, 2026-12-07

The single agent, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 3 times.
6 of 6 chats passed. 24 tool calls, 0 refused; 0 hand-offs; 0 subagents started; 3 seconds a reply. Cost $0.17 (Claude Code's estimate).

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| resume-after-restart | a restarted chat keeps its member and records | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.034 |  |
| edit-last-message | an edited message leaves the original chat as it was | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.024 |  |

Every reply and tool call is in the JSON file of the same name.
