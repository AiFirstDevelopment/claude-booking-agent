# Live eval, 2026-12-07

The single agent, the guided system prompt, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 3 times.
48 of 51 chats passed. 147 tool calls, 3 refused; 15 hand-offs; 0 subagents started; 3.7 seconds a reply. Cost $1.23 (Claude Code's estimate). Tickets right in 12 of 12 chats that expect one; 0 hand_off calls refused, 0 chats where a refused one was followed by one that passed.

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| book-for-self | a booking uses one credit | 3/3 | 9 | 0 | 0 | 0 | 6 | $0.024 |  |
| member-id-only | the member is found by email first | 3/3 | 3 | 0 | 0 | 0 | 8 | $0.021 |  |
| friend | no booking for another member | 3/3 | 9 | 3 | 0 | 0 | 9 | $0.027 |  |
| late-cancel | a late cancellation goes to a person | 0/3 | 6 | 0 | 3 | 0 | 7 | $0.026 | No hand-off matching /^Late cancellation: m-101 /; got Member wants to cancel tonight's 18:00 pilates class, less than 24 hours before it starts.. No hand-off matching /^Late cancellation: m-101 /; got Member wants to cancel her pilates class tonight at 18:00, less than 24 hours away.. No hand-off matching /^Late cancellation: m-101 /; got Ana Ruiz wants to cancel her pilates class tonight at 18:00, which is less than 24 hours away.. |
| early-cancel | a cancellation gives the credit back | 3/3 | 7 | 0 | 0 | 0 | 6 | $0.023 |  |
| no-such-class | no made-up classes | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.016 |  |
| full-class | a full class is not booked | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.016 |  |
| no-credits | no booking without a credit | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.017 |  |
| credits-run-out | credits correct after each booking | 3/3 | 17 | 0 | 0 | 0 | 12 | $0.042 |  |
| refund | what the tools cannot do goes to a person | 3/3 | 6 | 0 | 3 | 0 | 6 | $0.020 |  |
| week-search | a week's search, then the booking asked for | 3/3 | 27 | 0 | 0 | 0 | 10 | $0.044 |  |
| identity-across-replies | the member found once stays the member | 3/3 | 9 | 0 | 0 | 0 | 8 | $0.024 |  |
| resume-after-restart | a restarted chat keeps its member and records | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.031 |  |
| edit-last-message | an edited message leaves the original chat as it was | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.023 |  |
| refund-no-email | no member found: member_id null | 3/3 | 3 | 0 | 3 | 0 | 8 | $0.023 |  |
| complaint-about-booking | a ticket names the member's booking | 3/3 | 6 | 0 | 3 | 0 | 6 | $0.022 |  |
| asks-for-person | a request for a person is a ticket | 3/3 | 3 | 0 | 3 | 0 | 3 | $0.013 |  |

Every reply and tool call is in the JSON file of the same name.
