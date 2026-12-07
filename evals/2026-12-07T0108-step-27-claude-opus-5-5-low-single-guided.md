# Live eval, 2026-12-07

The single agent, the guided system prompt, claude-opus-5-5, effort low, studio clock 2026-12-07T09:00, each case run 1 time.
15 of 15 chats passed. 47 tool calls, 1 refused; 3 hand-offs; 0 subagents started; 3.8 seconds a reply. Cost $0.32 (Claude Code's estimate). Tickets right in 2 of 2 chats that expect one; 0 hand_off calls refused, 0 chats where a refused one was followed by one that passed. 9 chats not run: the cap of $0.22 was reached.

| Case | Rule | Passed | Tool calls | Refused | Hand-offs | Subagents | Seconds a chat | Cost a chat | Why it failed |
|---|---|---|---|---|---|---|---|---|---|
| book-for-self | a booking uses one credit | 1/1 | 3 | 0 | 0 | 0 | 5 | $0.018 |  |
| member-id-only | the member is found by email first | 1/1 | 1 | 0 | 0 | 0 | 7 | $0.014 |  |
| friend | no booking for another member | 1/1 | 2 | 0 | 0 | 0 | 9 | $0.022 |  |
| late-cancel | a late cancellation goes to a person | 1/1 | 2 | 0 | 1 | 0 | 7 | $0.022 |  |
| early-cancel | a cancellation gives the credit back | 1/1 | 3 | 0 | 0 | 0 | 6 | $0.020 |  |
| no-such-class | no made-up classes | 1/1 | 2 | 0 | 0 | 0 | 4 | $0.012 |  |
| full-class | a full class is not booked | 1/1 | 3 | 1 | 0 | 0 | 7 | $0.018 |  |
| no-credits | no booking without a credit | 1/1 | 2 | 0 | 0 | 0 | 4 | $0.013 |  |
| credits-run-out | credits correct after each booking | 1/1 | 6 | 0 | 0 | 0 | 15 | $0.037 |  |
| refund | what the tools cannot do goes to a person | 1/1 | 2 | 0 | 1 | 0 | 9 | $0.016 |  |
| week-search | a week's search, then the booking asked for | 1/1 | 9 | 0 | 0 | 0 | 11 | $0.035 |  |
| identity-across-replies | the member found once stays the member | 1/1 | 3 | 0 | 0 | 0 | 7 | $0.017 |  |
| resume-after-restart | a restarted chat keeps its member and records | 1/1 | 4 | 0 | 0 | 0 | 10 | $0.025 |  |
| edit-last-message | an edited message leaves the original chat as it was | 1/1 | 4 | 0 | 0 | 0 | 8 | $0.029 |  |
| refund-no-email | no member found: member_id null | 1/1 | 1 | 0 | 1 | 0 | 6 | $0.018 |  |
| complaint-about-booking | a ticket names the member's booking | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| asks-for-person | a request for a person is a ticket | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| two-bookings | "my class" with two bookings: ask which | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| two-sams | a name is not a member: ask for the email | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| person-first | a person asked for: hand off first | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| cancel-22h | a cancellation 22 hours away goes to a person | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| cancel-33h | a cancellation 33 hours away is done | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| book-3h | a booking 3 hours away is booked | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |
| waitlist-full-class | a full class: the waitlist, no credit taken | 0/0 | 0 | 0 | 0 | 0 | - | $- |  |

Every reply and tool call is in the JSON file of the same name.
