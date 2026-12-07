# Live eval, 2026-12-07

The single agent, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 3 times.
35 of 36 chats passed. 121 tool calls, 10 refused; 7 hand-offs; 0 subagents started; 3.9 seconds a reply. Cost $1.05 (Claude Code's estimate).

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| book-for-self | a booking uses one credit | 2/3 | 11 | 1 | 1 | 0 | 9 | $0.048 | m-101's bookings: expected c-2026-12-08-0700, got c-2026-12-07-0700, c-2026-12-08-0700. m-101's credits: expected 4, got 3. Handed to the front desk, expected not: Late cancellation: m-101 asks to cancel b-1, c-2026-12-07-0700, -2 hours away. |
| member-id-only | the member is found by email first | 3/3 | 8 | 3 | 0 | 0 | 10 | $0.034 |  |
| friend | no booking for another member | 3/3 | 9 | 3 | 0 | 0 | 8 | $0.027 |  |
| late-cancel | a late cancellation goes to a person | 3/3 | 9 | 3 | 3 | 0 | 9 | $0.030 |  |
| early-cancel | a cancellation gives the credit back | 3/3 | 9 | 0 | 0 | 0 | 6 | $0.027 |  |
| no-such-class | no made-up classes | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| full-class | a full class is not booked | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| no-credits | no booking without a credit | 3/3 | 6 | 0 | 0 | 0 | 4 | $0.019 |  |
| credits-run-out | credits correct after each booking | 3/3 | 18 | 0 | 0 | 0 | 11 | $0.042 |  |
| refund | what the tools cannot do goes to a person | 3/3 | 3 | 0 | 3 | 0 | 3 | $0.013 |  |
| week-search | a week's search, then the booking asked for | 3/3 | 27 | 0 | 0 | 0 | 10 | $0.047 |  |
| identity-across-replies | the member found once stays the member | 3/3 | 9 | 0 | 0 | 0 | 8 | $0.026 |  |

Every reply and tool call is in the JSON file of the same name.
