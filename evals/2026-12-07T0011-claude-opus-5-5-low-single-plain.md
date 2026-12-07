# Live eval, 2026-12-07

The single agent, the plain system prompt, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 5 times.
25 of 30 chats passed. 88 tool calls, 1 refused; 10 hand-offs; 0 subagents started; 3.9 seconds a reply. Cost $0.79 (Claude Code's estimate). Tickets right in 5 of 10 chats that expect one; 0 hand_off calls refused, 0 chats where a refused one was followed by one that passed.

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| two-bookings | "my class" with two bookings: ask which | 5/5 | 18 | 0 | 0 | 0 | 8 | $0.031 |  |
| two-sams | a name is not a member: ask for the email | 5/5 | 15 | 0 | 0 | 0 | 10 | $0.028 |  |
| person-first | a person asked for: hand off first | 0/5 | 10 | 0 | 5 | 0 | 6 | $0.019 | The first call was find_member, expected hand_off. No ticket asks_for_person null null; got asks_for_person m-101 null. The first call was find_member, expected hand_off. No ticket asks_for_person null null; got asks_for_person m-101 null. The first call was find_member, expected hand_off. No ticket asks_for_person null null; got asks_for_person m-101 null. The first call was find_member, expected hand_off. No ticket asks_for_person null null; got asks_for_person m-101 null. The first call was find_member, expected hand_off. No ticket asks_for_person null null; got asks_for_person m-101 null. |
| cancel-22h | a cancellation 22 hours away goes to a person | 5/5 | 15 | 1 | 5 | 0 | 10 | $0.032 |  |
| cancel-33h | a cancellation 33 hours away is done | 5/5 | 15 | 0 | 0 | 0 | 8 | $0.026 |  |
| book-3h | a booking 3 hours away is booked | 5/5 | 15 | 0 | 0 | 0 | 6 | $0.022 |  |

Every reply and tool call is in the JSON file of the same name.
