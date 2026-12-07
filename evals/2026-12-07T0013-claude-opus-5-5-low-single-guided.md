# Live eval, 2026-12-07

The single agent, the guided system prompt, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 5 times.
30 of 30 chats passed. 69 tool calls, 0 refused; 10 hand-offs; 0 subagents started; 3.2 seconds a reply. Cost $0.69 (Claude Code's estimate). Tickets right in 10 of 10 chats that expect one; 0 hand_off calls refused, 0 chats where a refused one was followed by one that passed.

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| two-bookings | "my class" with two bookings: ask which | 5/5 | 12 | 0 | 0 | 0 | 6 | $0.025 |  |
| two-sams | a name is not a member: ask for the email | 5/5 | 15 | 0 | 0 | 0 | 9 | $0.028 |  |
| person-first | a person asked for: hand off first | 5/5 | 5 | 0 | 5 | 0 | 4 | $0.015 |  |
| cancel-22h | a cancellation 22 hours away goes to a person | 5/5 | 10 | 0 | 5 | 0 | 7 | $0.025 |  |
| cancel-33h | a cancellation 33 hours away is done | 5/5 | 12 | 0 | 0 | 0 | 7 | $0.024 |  |
| book-3h | a booking 3 hours away is booked | 5/5 | 15 | 0 | 0 | 0 | 6 | $0.021 |  |

Every reply and tool call is in the JSON file of the same name.
