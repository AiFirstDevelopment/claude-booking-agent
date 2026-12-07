# Live eval, 2026-12-07

The coordinator and its subagents, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 3 times.
36 of 36 chats passed. 107 tool calls, 4 refused; 6 hand-offs; 62 subagents started (on claude-opus-5-5); 8.1 seconds a reply. Cost $2.48 (Claude Code's estimate).

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| book-for-self | a booking uses one credit | 3/3 | 11 | 0 | 0 | 8 | 16 | $0.099 |  |
| member-id-only | the member is found by email first | 3/3 | 5 | 1 | 0 | 5 | 15 | $0.065 |  |
| friend | no booking for another member | 3/3 | 6 | 0 | 0 | 6 | 15 | $0.066 |  |
| late-cancel | a late cancellation goes to a person | 3/3 | 7 | 3 | 3 | 4 | 18 | $0.074 |  |
| early-cancel | a cancellation gives the credit back | 3/3 | 9 | 0 | 0 | 6 | 21 | $0.089 |  |
| no-such-class | no made-up classes | 3/3 | 3 | 0 | 0 | 3 | 8 | $0.038 |  |
| full-class | a full class is not booked | 3/3 | 3 | 0 | 0 | 3 | 7 | $0.037 |  |
| no-credits | no booking without a credit | 3/3 | 6 | 0 | 0 | 6 | 8 | $0.058 |  |
| credits-run-out | credits correct after each booking | 3/3 | 15 | 0 | 0 | 6 | 20 | $0.087 |  |
| refund | what the tools cannot do goes to a person | 3/3 | 3 | 0 | 3 | 0 | 3 | $0.015 |  |
| week-search | a week's search, then the booking asked for | 3/3 | 27 | 0 | 0 | 6 | 25 | $0.105 |  |
| identity-across-replies | the member found once stays the member | 3/3 | 12 | 0 | 0 | 9 | 21 | $0.094 |  |

Every reply and tool call is in the JSON file of the same name.
