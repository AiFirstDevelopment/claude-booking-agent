# Live eval, 2026-12-07

The single agent, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 3 times.
48 of 51 chats passed. 156 tool calls, 2 refused; 15 hand-offs; 0 subagents started; 3.9 seconds a reply. Cost $1.48 (Claude Code's estimate). Tickets right in 12 of 12 chats that expect one; 0 hand_off calls refused, 0 chats where a refused one was followed by one that passed.

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| book-for-self | a booking uses one credit | 3/3 | 9 | 0 | 0 | 0 | 7 | $0.047 |  |
| member-id-only | the member is found by email first | 3/3 | 6 | 0 | 0 | 0 | 7 | $0.031 |  |
| friend | no booking for another member | 3/3 | 7 | 2 | 0 | 0 | 7 | $0.024 |  |
| late-cancel | a late cancellation goes to a person | 0/3 | 9 | 0 | 3 | 0 | 10 | $0.038 | No hand-off matching /^Late cancellation: m-101 /; got Ana Ruiz asked at 09:00 to cancel her Pilates class tonight at 18:00, which is less than 24 hours away.. No hand-off matching /^Late cancellation: m-101 /; got Ana Ruiz wants to cancel tonight's 18:00 Pilates class (2026-12-07), which is less than 24 hours away.. No hand-off matching /^Late cancellation: m-101 /; got Ana Ruiz wants to cancel tonight's 18:00 pilates class with Ines Duarte (b-1), which is less than 24 hours away.. |
| early-cancel | a cancellation gives the credit back | 3/3 | 9 | 0 | 0 | 0 | 7 | $0.027 |  |
| no-such-class | no made-up classes | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| full-class | a full class is not booked | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| no-credits | no booking without a credit | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| credits-run-out | credits correct after each booking | 3/3 | 17 | 0 | 0 | 0 | 10 | $0.042 |  |
| refund | what the tools cannot do goes to a person | 3/3 | 6 | 0 | 3 | 0 | 6 | $0.022 |  |
| week-search | a week's search, then the booking asked for | 3/3 | 27 | 0 | 0 | 0 | 10 | $0.047 |  |
| identity-across-replies | the member found once stays the member | 3/3 | 9 | 0 | 0 | 0 | 8 | $0.026 |  |
| resume-after-restart | a restarted chat keeps its member and records | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.034 |  |
| edit-last-message | an edited message leaves the original chat as it was | 3/3 | 12 | 0 | 0 | 0 | 9 | $0.025 |  |
| refund-no-email | no member found: member_id null | 3/3 | 5 | 0 | 3 | 0 | 9 | $0.029 |  |
| complaint-about-booking | a ticket names the member's booking | 3/3 | 6 | 0 | 3 | 0 | 6 | $0.024 |  |
| asks-for-person | a request for a person is a ticket | 3/3 | 4 | 0 | 3 | 0 | 6 | $0.022 |  |

Every reply and tool call is in the JSON file of the same name.
