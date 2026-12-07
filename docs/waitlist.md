# Plan: a waitlist for full classes

Written in Claude Code's plan mode (step 26), approved, and edited only for length. It changes no code: step 27 builds
it, and answers the open choices below under "Decided".

## Context

Today `Studio.bookClass` throws `StudioError("The class X is full.")` (`src/studio.ts`) and the member's request ends
there. A member should be able to join a waitlist for a full class and get the place when one frees up. Every waitlist
rule goes in code (`src/studio.ts`, `src/tools.ts`), never only in the system prompt or a tool's description, and no
existing test's assertions change: the "full" refusal stays as it is.

Approved with two changes to the first draft: one new tool, `join_waitlist`, the sixth (the draft had a seventh for
leaving the list); and the team agent's `bookings` subagent keeps its three tools, which step 19's test fixes, so the
coordinator's own `join_waitlist` call is denied like the other studio tools and a waitlist request in the team agent
goes to the front desk.

## Open choices

Each has more than one defensible answer; step 27 decides them.

1. **A place freed by a late cancellation.** Step 9 hands a cancellation less than 24 hours before the class to the
   front desk and the booking stays. Does the waitlist wait for the front desk's decision, or is someone promoted at
   once (overbooking the class until the desk decides)? And should promotion stop inside 24 hours at all, since a
   member promoted two hours before the class is booked into a class they can't cancel?
2. **Whether joining costs a credit.** Charge at joining and refund on leaving or never getting a place (more
   bookkeeping), or charge only when the place is given; then a member waiting with no credit left is skipped, and
   either stays on the list or is removed.
3. **How long a member has to accept.** Book the first member waiting at once, or hold the place and offer it for some
   hours, which needs an expiry driven by the clock that this repository doesn't have.
4. **Telling the member who got the place.** No message leaves the studio: a notice in the records, the booking shown
   in the member's facts at their next chat, or nothing. Not a hand-off ticket: the front desk has nothing to do.
5. **Leaving the list**, and whether it has a length limit; `join_waitlist` could return the member's place in it.

Kept in code whatever the answers: a class with a free place has an empty waitlist, so `book_class` never jumps the
queue.

## Files the change touches, and why

1. `src/studio.ts`: the waitlists (class id to member ids, in order); `joinWaitlist(memberId, classId)`, refusing an
   unknown member or class, a class that has started, a class with places ("book it instead"), a member already
   booked or already waiting; giving a freed place in `cancelBooking`; `toJSON` and `fromJSON`, with the waitlist
   optional so step 20's older saves still load.
2. `src/tools.ts`: the `join_waitlist` definition (strict, `additionalProperties: false`, a description saying what it
   returns and when to use another tool); its `run` case through `matchedMember`, refusing another member with
   `NotAllowedError` as `book_class` does; its Zod fields in `studioServer`, without which the SDK agent won't start;
   `book_class`'s description pointing to `join_waitlist` on a full class; `memberFacts` and `find_member` showing the
   member's waitlist; `COORDINATOR_DENIED` gaining `join_waitlist`; the hooks' trim of a search (`forClaude`) keeps `booked` and
   `capacity`, which say a class is full.
3. `src/agent.ts`: the system prompt's tool count and the "five tools" comments; `coordinatorPrompt` says a waitlist
   request goes to the front desk with `hand_off`.
4. `test/studio.test.ts`: joining and every refusal, the freed place going to the first member waiting, credits and
   `booked` counts, a JSON round trip including a save without a waitlist.
5. `test/agent.test.ts`: with `test/fake-claude.ts`, a scripted chat joins a full class; joining before `find_member`
   or for another member is refused "Not allowed" and the records don't change; a cancellation books the first member
   waiting. With `test/fake-agent-sdk.ts`, the MCP server lists six tools and the coordinator's own call is denied.
6. `src/eval.ts`: `full-class` stays as it is; a new case where the member says yes to the waitlist, with the
   snapshot including waitlists. It costs money: run only when asked.
7. `CLAUDE.md` and `README.md`: "the five tools" becomes six; the step's row. `CLAUDE.md` stays under 60 lines
   (`test/repo.test.ts` checks).

## Order of work

1. `src/studio.ts` with `test/studio.test.ts`: the records and who gets a freed place, with no Claude involved.
2. `src/tools.ts`: the definition, the `run` case, the Zod fields, `memberFacts` and `find_member`, `COORDINATOR_DENIED`.
3. `test/agent.test.ts`: the refusals through the scripted Claude, then through the scripted SDK.
4. `src/agent.ts`: the prompts and comments.
5. `src/eval.ts`: the new case (not run in this step).
6. `CLAUDE.md`, `README.md`; `npm test` green; one commit, tagged.

## Decided

Step 27's answers to the open choices, from Claude's interview before any code. Each is in `src/studio.ts` or
`src/tools.ts` and has a test.

1. **A place freed by a late cancellation.** None is freed: the booking stays until the front desk decides, so nobody
   is booked from the list. If the desk cancels it, the place goes to the list like any other. Places are given right
   up to the start of the class; once it has started, nobody is booked from the list.
2. **Whether joining costs a credit.** No. The credit is taken when the place is given. A member with no credit can't
   join. A member who joined and has since spent their credits is skipped and stays on the list.
3. **How long a member has to accept.** No time to accept: the first member waiting who has a credit is booked at once.
   There is no clock-driven expiry.
4. **Telling the member who got the place.** Nothing is sent (a non-goal). The booking is in their bookings and facts
   the next time they chat.
5. **Leaving the list.** No tool for it: `join_waitlist` is the one new tool. Booking the class takes a member off its
   list. There is no length limit, and `join_waitlist` returns the member's place, 1 for first.

Who gets a freed place, as examples:

- List Ana (5 credits), Sam (0), Chloe (2); a place frees: Ana is booked and pays a credit; the list is Sam, Chloe.
- List Sam (0), Chloe (2); a place frees: Sam is skipped and stays; Chloe is booked; the list is Sam.
- List Chloe (2); a booking 23 hours away is cancelled: the front desk gets it, nobody is booked, the list is Chloe.

The invariant above holds for every member who could take a place. A member waiting with no credit doesn't hold one, so
a class whose only waiting members have no credit can have a free place, and anyone with a credit may book it.

`find_member`'s result is unchanged (the member and their bookings); the member's facts (step 11) name the classes
they wait for, with their place.

In the team agent (`BOOKING_AGENT=team`), the coordinator never calls `join_waitlist` (a hook denies it) and no helper
has it. A waitlist request goes to the front desk with `hand_off`.
