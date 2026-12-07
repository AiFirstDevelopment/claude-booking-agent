// Step 35: the owner's weekly report. A coordinator (the Agent SDK, as step 19) sends two analysts out in the same
// response, each with only its own read-only tool: bookings-analyst reads the week's classes, cancellations and members
// who ran out of credits; desk-analyst reads the week's tickets. Each is told the goal, what a good finding looks like
// and the format to return, not the steps. Each returns findings as JSON, every claim with the records it rests on; the
// coordinator writes the report from them, and checkReport, in code, checks every source against the week's records.
// Step 36: a third analyst, door-analyst, reads the door system's check-ins, who actually came in. The door keeps each
// time as Unix seconds (UTC); a PostToolUse hook rewrites each into the studio's time, in the bookings' format, before
// Claude sees it (doorForClaude in src/door.ts), as step 16's hook trimmed a search.
// Step 37: when sources disagree or don't answer. The instructor's attendance marks and the door's scans are two records
// of the same fact; when they differ the report keeps both, each with its source and date, and says they disagree: the
// owner decides, never Claude. An analyst whose system fails tries once more, then returns status partial with what it
// tried and what it had; its part of the report is marked not covered this week. After the first round the coordinator
// checks the goal question by question and may send an analyst back once with a narrower task; a hook refuses a second.
// Step 38: a report run that survives a crash. Each analyst's findings are saved to <dir>/<agent>.json the moment its
// answer arrives, and manifest.json says which are done, each written whole or not at all (a temporary file, then a
// rename). write(true), npm run report -- --resume, reads the manifest, starts only the analysts not done, and gives the
// coordinator the saved findings, with their sources, in its first prompt. The code keeps them, not a session: a
// session keeps the conversation, not what the code holds.
import * as fs from 'node:fs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type AgentDefinition, createSdkMcpServer, type HookCallbackMatcher, type HookEvent, type Options, query, type SDKMessage, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { EFFORT, MODEL, TEAM_ENV } from './agent.ts'
import { type DoorCheckIn, doorForClaude } from './door.ts'
import type { DayTicket } from './overnight.ts'
import { Studio, type StudioRecords, StudioUnavailableError } from './studio.ts'
import { LATE_CANCELLATION_HOURS } from './tools.ts'

/** A cancelled booking: which, whose, which class and when it was cancelled (YYYY-MM-DDTHH:MM, studio time). */
export interface Cancellation {
  id: string
  booking_id: string
  member_id: string
  class_id: string
  at: string
}

/** A ticket of the week as the front desk keeps it: step 21's ticket with its id, when it came and when it was closed. */
export interface WeekTicket extends DayTicket {
  /** When the front desk closed it, or null while it is open. */
  closed_at: string | null
}

/** A week of the studio as saved: the records (step 20), when each standing booking was made, and beside them what the
 * records don't keep: the cancellations and the tickets with their ids and times. */
export interface WeekFile {
  /** The Monday the week starts, YYYY-MM-DD. */
  week: string
  /** When the report is written, YYYY-MM-DDTHH:MM: the studio's clock for ticket ages. */
  now: string
  records: StudioRecords
  /** Booking id to when it was made. */
  booked: Record<string, string>
  cancellations: Cancellation[]
  tickets: WeekTicket[]
  /** Step 36: the door system's check-ins for the week, as it records them: each time in Unix seconds, UTC. */
  door: DoorCheckIn[]
}

/** The kinds of record a claim can rest on, each with the date it carries in the analysts' tools. */
export const SOURCE_KINDS = ['class', 'cancellation', 'member', 'ticket', 'checkin', 'attended', 'scans'] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

export interface Source {
  kind: SourceKind
  id: string
  /** The record's own date, YYYY-MM-DD, as its tool gives it. */
  date: string
  /** Step 37: the count an attended or scans record gives (both have the class's id), so two records of one fact compare. */
  value?: number
}

export interface Claim {
  claim: string
  sources: Source[]
  /** Step 37: the other record of the same fact, with its own count, when the two disagree. Both are kept. */
  disagrees_with?: Source
}

/** One call of an analyst's tool that failed, and how, in the tool's words. */
export interface Try {
  tool: string
  failed: string
}

/** What each analyst returns, and nothing else. */
export interface Findings {
  /** Step 37: complete when its tool answered; partial when it didn't, after one more try. */
  status?: 'complete' | 'partial'
  /** Step 37: every call of its tool that failed, and how. */
  tries?: Try[]
  findings: Claim[]
}

export interface ReportTable {
  columns: string[]
  rows: { cells: string[]; sources: Source[] }[]
}

/** A section of the report: its topic, the analysts whose findings it uses (step 37), and why it isn't covered, if not. */
export interface ReportSection {
  title: string
  analysts?: string[]
  not_covered?: string
  table?: ReportTable
  claims: Claim[]
}

/** The report as the coordinator returns it: the summary first, then a section a topic. */
export interface Report {
  summary: Claim[]
  sections: ReportSection[]
}

/** A week loaded: its studio from the saved records, and the records the analysts' tools read, each with its date. */
export class ReportWeek {
  readonly studio: Studio
  readonly start: string
  readonly end: string
  readonly dates: string[]
  /** Step 37: the door system, with lesson 5's switch: set available to false and its tool fails as if the door were down. */
  readonly door = { available: true }

  constructor(readonly file: WeekFile) {
    this.studio = Studio.fromJSON(file.records, file.now)
    this.start = file.week
    this.dates = Array.from({ length: 7 }, (_, i) => addDays(file.week, i))
    this.end = this.dates[6]
  }

  static read(path: string) {
    return new ReportWeek(JSON.parse(readFileSync(path, 'utf8')) as WeekFile)
  }

  /** What bookings_week returns: every class with how full it was, every cancellation, every member who ran out. */
  bookingsWeek() {
    const classes = this.dates.flatMap((date) => this.studio.searchClasses(date, 'any'))
    const cancellations = this.file.cancellations.map((c) => {
      const cls = classes.find((k) => k.id === c.class_id)!
      const hours = (Date.parse(`${cls.date}T${cls.time}Z`) - Date.parse(`${c.at}Z`)) / 3_600_000
      return {
        id: c.id,
        date: c.at.slice(0, 10),
        cancelled_at: c.at,
        member_id: c.member_id,
        class_id: cls.id,
        class: `${cls.type} ${cls.date} ${cls.time}`,
        hours_before_class: Math.round(hours * 10) / 10,
        // Late as the studio's rule says (step 9): under 24 hours before the class.
        late: hours < LATE_CANCELLATION_HOURS,
      }
    })
    const bookings = this.file.records.bookings
    // Step 37: the instructor's attendance marks, where the week has them: how many each class's bookings say attended.
    const marked = bookings.some((b) => b.attended !== undefined)
    const members = this.file.records.members
      .filter((m) => m.credits === 0)
      .flatMap((m) => {
        // The day the last credit went: when the member's latest booking of the week was made.
        const last = bookings.filter((b) => b.memberId === m.id && this.file.booked[b.id]).sort((a, b) => this.file.booked[a.id].localeCompare(this.file.booked[b.id])).at(-1)
        const at = last && this.file.booked[last.id]
        return at && this.inWeek(at) ? [{ id: m.id, date: at.slice(0, 10), name: m.name, credits: 0, last_booking: last.id, last_booking_class: last.classId }] : []
      })
    return {
      week: { start: this.start, end: this.end },
      classes: classes.map((c) => ({
        id: c.id,
        date: c.date,
        time: c.time,
        type: c.type,
        capacity: c.capacity,
        booked: c.booked,
        cancellations: cancellations.filter((x) => x.class_id === c.id).length,
        ...(marked ? { attended: bookings.filter((b) => b.classId === c.id && b.attended === true).length } : {}),
      })),
      cancellations,
      members_out_of_credits: members,
    }
  }

  /** What tickets_week returns: every ticket that came in the week, open or closed, an open one's age in days. */
  ticketsWeek() {
    const now = Date.parse(`${this.file.now}Z`)
    return {
      week: { start: this.start, end: this.end },
      now: this.file.now,
      tickets: this.file.tickets
        .filter((t) => this.inWeek(t.at))
        .map((t) => ({
          id: t.id,
          date: t.at.slice(0, 10),
          at: t.at,
          open: t.closed_at === null,
          closed_at: t.closed_at,
          ...(t.closed_at === null ? { days_open: Math.floor(((now - Date.parse(`${t.at}Z`)) / 86_400_000) * 10) / 10 } : {}),
          ...t.ticket,
        })),
    }
  }

  /** What checkins_week returns: the door system's records as it keeps them, each time in Unix seconds (UTC). The
   * PostToolUse hook rewrites the times before Claude reads them; this is what the door system itself says. The week
   * file's door holds that week's export, so nothing is filtered here. */
  checkinsWeek() {
    // Step 37: the door system may not answer; its tool then fails as a temporary failure (lesson 5).
    if (!this.door.available) throw new StudioUnavailableError('The door system did not answer.')
    return { week: { start: this.start, end: this.end }, checkins: this.file.door ?? [], scans_before_class: this.scansBeforeClass() }
  }

  /** Step 37: for each class, how many cards the door scanned in the 15 minutes before it started, in the studio's time. */
  scansBeforeClass() {
    const times = doorForClaude(this.file.door ?? []).checkins.map((c) => c.at)
    return this.bookingsWeek().classes.map((c) => {
      const start = Date.parse(`${c.date}T${c.time}Z`)
      const scanned = times.filter((at) => {
        const t = Date.parse(`${at}Z`)
        return t >= start - 15 * 60_000 && t < start
      }).length
      return { class_id: c.id, date: c.date, time: c.time, type: c.type, scanned }
    })
  }

  /** Step 37: every count a claim may give as a value, kind:id to the count: attended marks and the door's scans. */
  counts(): Map<string, number> {
    const counts = new Map<string, number>()
    for (const c of this.bookingsWeek().classes) if ('attended' in c) counts.set(`attended:${c.id}`, c.attended as number)
    if (this.door.available) for (const c of this.scansBeforeClass()) counts.set(`scans:${c.class_id}`, c.scanned)
    return counts
  }

  /** Step 37: the classes whose attendance marks and door scans differ: the week's own disagreements, found in code. */
  disagreements() {
    const counts = this.counts()
    return this.bookingsWeek().classes.flatMap((c) => {
      const attended = counts.get(`attended:${c.id}`)
      const scans = counts.get(`scans:${c.id}`)
      return attended !== undefined && scans !== undefined && attended !== scans ? [{ id: c.id, date: c.date, attended, scans }] : []
    })
  }

  private inWeek(at: string) {
    return at.slice(0, 10) >= this.start && at.slice(0, 10) <= this.end
  }

  /** Every record a claim may cite: kind:id to the date its tool gives it. */
  sources(): Map<string, string> {
    const index = new Map<string, string>()
    const { classes, cancellations, members_out_of_credits } = this.bookingsWeek()
    for (const c of classes) index.set(`class:${c.id}`, c.date)
    for (const c of cancellations) index.set(`cancellation:${c.id}`, c.date)
    for (const m of members_out_of_credits) index.set(`member:${m.id}`, m.date)
    for (const t of this.ticketsWeek().tickets) index.set(`ticket:${t.id}`, t.date)
    // Step 37: a class's attendance marks, and the door's scans before it, each cited by the class's id and date.
    for (const c of classes) if ('attended' in c) index.set(`attended:${c.id}`, c.date)
    // With the door down no analyst could read it, so nothing of it can be cited.
    if (!this.door.available) return index
    for (const c of this.scansBeforeClass()) index.set(`scans:${c.class_id}`, c.date)
    // A check-in's date is the studio's date, as Claude reads it after the hook; one without a time can't be cited.
    for (const c of doorForClaude(this.checkinsWeek().checkins).checkins) index.set(`checkin:${c.id}`, c.date)
    return index
  }
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The two analysts' tools, each read-only, on one MCP server inside the program. */
export const REPORT_TOOLS = { bookings: 'mcp__report__bookings_week', desk: 'mcp__report__tickets_week', door: 'mcp__report__checkins_week' } as const

/** Which analyst may call which tool: the hook refuses any other call, the coordinator's own included. */
export const TOOL_OWNER: Record<string, string> = {
  [REPORT_TOOLS.bookings]: 'bookings-analyst',
  [REPORT_TOOLS.desk]: 'desk-analyst',
  [REPORT_TOOLS.door]: 'door-analyst',
}

function reportServer(week: ReportWeek) {
  const weekInput = { week: z.string().describe('The Monday the week starts, YYYY-MM-DD.') }
  const answer = (input: { week: string }, read: () => unknown) => {
    if (input.week !== week.start) return { content: [{ type: 'text' as const, text: `Only the week of ${week.start} is loaded.` }], isError: true }
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(read()) }] }
    } catch (error) {
      if (!(error instanceof StudioUnavailableError)) throw error
      // Step 37: a system that didn't answer says so as lesson 5's temporary failure, and that trying again may work.
      return { content: [{ type: 'text' as const, text: `Temporary failure: ${error.message} Trying again in a moment may work.\nTry again: yes.` }], isError: true }
    }
  }
  return createSdkMcpServer({
    name: 'report',
    version: '1.0.0',
    tools: [
      tool(
        'bookings_week',
        "Read-only. The week's classes (id, date, time, type, capacity, booked, cancellations, and attended: how many the instructor marked as came, where the week has marks), every cancellation (id, date, member, class, hours before the class, late: under 24 hours) and the members whose credits ran out in the week (id, date the last credit went, last booking).",
        weekInput,
        async (input) => answer(input, () => week.bookingsWeek()),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'tickets_week',
        "Read-only. The week's front-desk tickets: id, date, when it came, open or closed, days open for an open one, category, detail, what to do, reason, member and booking.",
        weekInput,
        async (input) => answer(input, () => week.ticketsWeek()),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'checkins_week',
        "Read-only. The door system's check-ins for the week: id, member and when the member's card was scanned at the door, each time in the studio's time, YYYY-MM-DDTHH:MM, as the bookings write it (the door keeps Unix seconds; a hook rewrites them before you read them); skipped counts the scans whose time the door system didn't record as a time; scans_before_class counts, for each class, the cards scanned in the 15 minutes before it started.",
        weekInput,
        async (input) => answer(input, () => week.checkinsWeek()),
        { annotations: { readOnlyHint: true } },
      ),
    ],
  })
}

/** Step 37: how many times an analyst may call its tool in one task: once, and once more after a failure. */
export const MAX_TRIES = 2
/** Step 37: how many times the coordinator may send one analyst back with a narrower task. */
export const MAX_SENT_BACK = 1
const SENT_BACK_ONCE = 'was already sent back once'

/**
 * Each tool for its own analyst only: the coordinator's own call, or another analyst's, is refused. From step 37, each
 * call returns new hooks with their own counts, one report's: an analyst's tries and how often each analyst was sent.
 */
export function reportHooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const calls = new Map<string, number>()
  const spawns = new Map<string, number>()
  return {
    PreToolUse: [
      {
        matcher: 'mcp__report__.*',
        hooks: [
          async (input) => {
            // agent_id is set only inside a subagent; agent_type says which one.
            const { tool_name, agent_id, agent_type } = input as { tool_name: string; agent_id?: string; agent_type?: string }
            if (agent_id && agent_type === TOOL_OWNER[tool_name]) return {}
            const reason = `Not allowed: ${tool_name} is ${TOOL_OWNER[tool_name] ?? 'no analyst'}'s tool.`
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } }
          },
        ],
      },
      {
        // Step 37: an analyst calls its tool once, and once more if that failed; a third call is refused, so a system
        // that is down ends in a partial result, not a loop.
        matcher: 'mcp__report__.*',
        hooks: [
          async (input) => {
            const { tool_name, agent_id } = input as { tool_name: string; agent_id?: string }
            if (!agent_id) return {}
            const key = `${agent_id} ${tool_name}`
            const made = (calls.get(key) ?? 0) + 1
            calls.set(key, made)
            if (made <= MAX_TRIES) return {}
            const reason = `Not allowed: you have called ${tool_name} ${MAX_TRIES} times. Reply now with status partial, your tries and the findings you have.`
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } }
          },
        ],
      },
      {
        // Step 37: the coordinator may send an analyst back once with a narrower task, never a second time.
        matcher: 'Agent',
        hooks: [
          async (input) => {
            const { tool_input, agent_id } = input as { tool_input?: { subagent_type?: string }; agent_id?: string }
            if (agent_id) return {}
            const agent = String(tool_input?.subagent_type)
            const sent = (spawns.get(agent) ?? 0) + 1
            spawns.set(agent, sent)
            if (sent <= 1 + MAX_SENT_BACK) return {}
            const reason = `Not allowed: ${agent} ${SENT_BACK_ONCE}. Write the report from what you have, and say what is still unanswered.`
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: reason } }
          },
        ],
      },
    ],
    PostToolUse: [
      {
        // Step 36: the door's Unix times become the studio's time before Claude reads them, in every context the tool
        // runs in: door-analyst is a subagent, so this hook fires inside it, with agent_id set.
        matcher: REPORT_TOOLS.door,
        hooks: [
          async (input) => {
            // An MCP tool's result arrives as its content blocks: one text block, the door's records as JSON, or words
            // (another week), which hold no time and stay as they are.
            const response = (input as { tool_response?: unknown }).tool_response
            const block = Array.isArray(response) ? (response[0] as { text?: unknown } | undefined) : undefined
            let answer: { week?: unknown; checkins?: unknown; scans_before_class?: unknown } | undefined
            if (typeof block?.text === 'string') {
              try {
                answer = JSON.parse(block.text)
              } catch {
                return {}
              }
            }
            // Never the door's own times: anything that isn't its list of records is replaced, not passed on.
            const text = Array.isArray(answer?.checkins)
              ? JSON.stringify({
                  week: answer.week,
                  ...doorForClaude(answer.checkins as DoorCheckIn[]),
                  // Step 37: the counts a class's scans give, worked out in code in the studio's time: no Unix time in them.
                  ...(Array.isArray(answer.scans_before_class) ? { scans_before_class: answer.scans_before_class } : {}),
                })
              : "The door system's answer couldn't be read: no check-ins this time."
            return { hookSpecificOutput: { hookEventName: 'PostToolUse' as const, updatedToolOutput: [{ type: 'text', text }] } }
          },
        ],
      },
    ],
  }
}

/** The format each analyst returns, in its prompt word for word. */
export const FINDINGS_FORMAT = [
  'Reply with JSON only, no other text:',
  `{"status": "complete|partial", "tries": [{"tool": "...", "failed": "..."}], "findings": [{"claim": "...", "sources": [{"kind": "${SOURCE_KINDS.join('|')}", "id": "...", "date": "YYYY-MM-DD", "value": 0}], "disagrees_with": {"kind": "...", "id": "...", "date": "YYYY-MM-DD", "value": 0}}]}`,
  "Every claim lists every record it rests on, each by its kind, its id and its own date field as the tool gives it.",
  "value goes only on an attended or scans record (each has the class's id): the count it gives. disagrees_with goes",
  'only on a claim whose two records of the same fact give different counts: the other record, with its count.',
  'A claim with no record behind it is not a finding: leave it out.',
  'status is complete when your tool answered, partial when it did not; tries lists every call of your tool that',
  "failed, with how it failed in the tool's words (none when it answered).",
].join('\n')

/** Step 37: what an analyst does when its system fails, in its prompt word for word. */
export const WHEN_YOUR_TOOL_FAILS = [
  'If your tool fails with a temporary failure, call it once more. If it fails again, stop: reply with status partial,',
  'your tries and any findings you had. Never guess what the tool would have said, and never give a count of zero for',
  "what you couldn't read.",
].join('\n')

/** The two analysts, each with only its own tool and the goal, the format and its bounds; never the steps. */
export function reportAgents(week: ReportWeek): Record<string, AgentDefinition> {
  const common = { model: MODEL, effort: EFFORT, permissionMode: 'dontAsk' as const, maxTurns: 4 }
  const bounds = `The week is ${week.start} to ${week.end}. Read only that week, with your one tool. Don't write the report: the coordinator does.`
  return {
    'bookings-analyst': {
      description: "Reads the week's classes, cancellations and members' credits. Use it for how full classes were, late cancellations and members who ran out of credits.",
      prompt: [
        "You find what the studio's owner should know about the week's bookings at Juniper Street Studio.",
        bounds,
        'The goal: how full each class type and time was over the week, which cancellations were late and who made them,',
        'and which members ran out of credits. A good finding is specific and counted (for example, which class ran full',
        'every day, or which member cancelled late more than once) and says why the owner might care.',
        "Where the week has attendance marks, say how many each class's marks say came (kind attended, the class's id).",
        FINDINGS_FORMAT,
        WHEN_YOUR_TOOL_FAILS,
      ].join('\n'),
      tools: [REPORT_TOOLS.bookings],
      ...common,
    },
    'desk-analyst': {
      description: "Reads the week's front-desk tickets. Use it for what members asked for most and which tickets are still open.",
      prompt: [
        "You find what the studio's owner should know about the week at Juniper Street Studio's front desk.",
        bounds,
        'The goal: what members asked for most (by category and by what they actually wanted), anything that came up more',
        'than once, and the open tickets older than two days. A good finding is specific and counted and names the',
        'decision it needs, if any.',
        FINDINGS_FORMAT,
        WHEN_YOUR_TOOL_FAILS,
      ].join('\n'),
      tools: [REPORT_TOOLS.desk],
      ...common,
    },
  }
}

/** Step 36: the third analyst, kept apart from the two of step 35: who actually came in, from the door's check-ins. */
export function doorAgent(week: ReportWeek): Record<string, AgentDefinition> {
  return {
    'door-analyst': {
      description: "Reads the door system's check-ins: who actually came in, and when. Use it for who came to the studio and when.",
      prompt: [
        "You find what the studio's owner should know about who actually came in to Juniper Street Studio.",
        `The week is ${week.start} to ${week.end}. Read only that week, with your one tool. Don't write the report: the coordinator does.`,
        "The goal: how many check-ins the door recorded each day and before which class times (classes start on the hour;",
        'members scan in up to 15 minutes before), who came most and least often, and any scans the door left out. The',
        "times are already in the studio's time, as the bookings write them: use them as given. A good finding is specific",
        'and counted. For each class, say how many scanned in before it (scans_before_class: kind scans, the class\'s id).',
        FINDINGS_FORMAT,
        WHEN_YOUR_TOOL_FAILS,
      ].join('\n'),
      tools: [REPORT_TOOLS.door],
      model: MODEL,
      effort: EFFORT,
      permissionMode: 'dontAsk',
      maxTurns: 4,
    },
  }
}

/** The coordinator's prompt: the report's goal and its quality bar, not a list of steps. */
export const reportPrompt = (week: ReportWeek) =>
  [
    "You write the weekly report for the owner of Juniper Street Studio, a fitness studio. The owner reads it on Monday",
    'morning and wants one page: how full each class type was, who cancelled late, what the front desk was asked most,',
    'and anything that needs a decision.',
    `The week is ${week.start} to ${week.end}.`,
    'You have analysts, started with the Agent tool: bookings-analyst reads the bookings, desk-analyst the tickets.',
    "Neither needs the other, so send both analysts in one response, with door-analyst in the same response: it",
    "reads the door system's check-ins, who actually came in. Each sees only the task you write: give it the week.",
    'Each returns findings as JSON, every claim with the records it rests on.',
    'The report is good when: every claim keeps the sources its finding gave, unchanged; it says nothing the analysts',
    "didn't find; the summary comes first, a few claims a busy owner reads alone; then one section a topic; the class",
    'numbers are a table (one row a class type and time, its sources the classes it counts); and anything that needs a',
    "decision says so. Return it in the output format.",
    // Step 37: when sources disagree or don't answer.
    "Each analyst also returns a status: complete, or partial when its system didn't answer, with its tries.",
    "Each section lists in analysts the analysts whose findings it uses.",
    "Two records of the same fact can disagree: a class's attendance marks (attended) and the door's scans before it",
    '(scans). When they give different counts, keep both: one claim with both records, each with its count and date,',
    'the other one in disagrees_with, saying they disagree. Never pick one, average them or explain the gap away: the',
    'owner decides.',
    "A partial analyst's part is not covered this week: set not_covered on each section that uses it, with the reason",
    "from its tries, and never read what it couldn't get as none or zero. Don't send it back: its system is down.",
    'After the first round, check the goal question by question:',
    ...REPORT_QUESTIONS.map((q, i) => `${i + 1}. ${q}`),
    'For a question no finding answers, send the analyst whose tool can answer it back once, with a narrower task that',
    'asks only that question. Never send an analyst back a second time; say in the report what is still unanswered.',
  ].join('\n')

/** Step 37: the report's goal, question by question, as the coordinator checks it after the first round. */
export const REPORT_QUESTIONS = [
  'How full was each class type and time? (bookings-analyst)',
  'Which cancellations were late, and who made them? (bookings-analyst)',
  'Which members ran out of credits? (bookings-analyst)',
  'What did members ask the front desk for most? (desk-analyst)',
  'Which tickets have been open more than two days? (desk-analyst)',
  'Who actually came in, and do the door and the attendance marks agree? (door-analyst and bookings-analyst)',
]

const SOURCE_SCHEMA = {
  type: 'object',
  properties: { kind: { type: 'string', enum: [...SOURCE_KINDS] }, id: { type: 'string' }, date: { type: 'string' }, value: { type: 'number' } },
  required: ['kind', 'id', 'date'],
  additionalProperties: false,
}
const CLAIM_SCHEMA = {
  type: 'object',
  properties: { claim: { type: 'string' }, sources: { type: 'array', items: SOURCE_SCHEMA }, disagrees_with: SOURCE_SCHEMA },
  required: ['claim', 'sources'],
  additionalProperties: false,
}
/** The report's shape, for the SDK's structured output. */
export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'array', items: CLAIM_SCHEMA },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          analysts: { type: 'array', items: { type: 'string' } },
          not_covered: { type: 'string' },
          table: {
            type: 'object',
            properties: {
              columns: { type: 'array', items: { type: 'string' } },
              rows: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { cells: { type: 'array', items: { type: 'string' } }, sources: { type: 'array', items: SOURCE_SCHEMA } },
                  required: ['cells', 'sources'],
                  additionalProperties: false,
                },
              },
            },
            required: ['columns', 'rows'],
            additionalProperties: false,
          },
          claims: { type: 'array', items: CLAIM_SCHEMA },
        },
        required: ['title', 'analysts', 'claims'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'sections'],
  additionalProperties: false,
}

/** The most one report may spend, both analysts included, in US dollars. */
export const MAX_REPORT_USD = 1

/** One claim, or one table row, after the check: sourced only when it has sources and every one is in the week. */
export interface Checked {
  sourced: boolean
  /** Why not: no source, or each source that isn't in the week as given. */
  problems: string[]
  /** Step 37: two of its records give different counts and it doesn't say they disagree. */
  hides?: boolean
}

export interface ReportCheck {
  claims: number
  sourced: number
  unsourced: number
  /** Each unsourced claim or row, with why. */
  failures: { text: string; problems: string[] }[]
}

/** Step 37: one analyst's answer as the coordinator got it: its status, its tries and its findings. */
export interface AnalystResult {
  agent: string
  status: 'complete' | 'partial'
  tries: Try[]
  findings: Claim[]
}

/** Step 37: two records of one fact, the same class's id, giving different counts in the analysts' findings. */
export interface Disagreement {
  id: string
  values: { kind: SourceKind; date: string; value: number; agent: string }[]
}

/** Step 37: what the report must show that the analysts' answers say: both sides of each disagreement, and every gap. */
export interface ReportIssues {
  /** Disagreements in the analysts' findings that no claim of the report keeps with both counts. */
  dropped: Disagreement[]
  /** Every analyst whose last answer was partial, with the reason from its tries. */
  partial: { agent: string; reason: string }[]
  /** Those of them whose part no section marks as not covered this week. */
  uncovered: { agent: string; reason: string }[]
}

/** Checks one claim's sources against the week: each id must be a record of that kind, with that date (and count). */
function checkSources(index: Map<string, string>, counts: Map<string, number>, sources: Source[]): Checked {
  if (!sources.length) return { sourced: false, problems: ['no source'] }
  const problems = sources.flatMap((s) => {
    const date = index.get(`${s.kind}:${s.id}`)
    if (date === undefined) return [`${s.kind} ${s.id} is not in the week`]
    if (date !== s.date) return [`${s.kind} ${s.id} is dated ${date}, not ${s.date}`]
    // Step 37: a count given for a record that has one must be its count.
    const count = counts.get(`${s.kind}:${s.id}`)
    if (s.value !== undefined && count !== undefined && s.value !== count) return [`${s.kind} ${s.id} gives ${count}, not ${s.value}`]
    return []
  })
  return { sourced: problems.length === 0, problems }
}

/** Step 37: a claim whose records of one fact give different counts must say so, with the other in disagrees_with. */
function hiddenDisagreement(claim: Claim): string | undefined {
  if (claim.disagrees_with) return undefined
  const byId = new Map<string, Source[]>()
  for (const s of claim.sources ?? []) if (typeof s.value === 'number') byId.set(s.id, [...(byId.get(s.id) ?? []), s])
  for (const [, sources] of byId) {
    if (new Set(sources.map((s) => s.value)).size > 1) {
      return `${sources.map((s) => `${s.kind} ${s.id} gives ${s.value}`).join(', ')}: the claim doesn't say they disagree`
    }
  }
  return undefined
}

/** Step 37: the analysts' last answer each: a later one (sent back with a narrower task) replaces the first. */
const lastAnswers = (analysts: AnalystResult[]) => [...new Map(analysts.map((a) => [a.agent, a])).values()]

/** Step 37: the disagreements in the analysts' findings: one class's id with two different counts, each kept. */
export function disagreementsIn(analysts: AnalystResult[]): Disagreement[] {
  const byFact = new Map<string, Disagreement['values']>()
  for (const a of analysts) {
    for (const f of a.findings) {
      for (const s of [...(f.sources ?? []), ...(f.disagrees_with ? [f.disagrees_with] : [])]) {
        if (typeof s.value !== 'number') continue
        const values = byFact.get(s.id) ?? []
        if (!values.some((v) => v.kind === s.kind && v.value === s.value)) values.push({ kind: s.kind, date: s.date, value: s.value, agent: a.agent })
        byFact.set(s.id, values)
      }
    }
  }
  return [...byFact].flatMap(([id, values]) => (new Set(values.map((v) => v.value)).size > 1 ? [{ id, values }] : []))
}

/** Every claim of the report: the summary's and each section's. */
const allClaims = (report: Report) => [...report.summary, ...report.sections.flatMap((s) => s.claims)]

/** Step 37: whether one claim of the report keeps every count of a disagreement, each with its record. */
export function keepsBoth(report: Report, id: string, values: { kind: string; value: number }[]) {
  return allClaims(report).some((c) => {
    const cited = [...(c.sources ?? []), ...(c.disagrees_with ? [c.disagrees_with] : [])]
    return values.every((v) => cited.some((s) => s.id === id && s.kind === v.kind && s.value === v.value))
  })
}

/** Step 37: why a partial analyst's part isn't covered, from its own tries. */
const partialReason = (a: AnalystResult) =>
  `${a.agent} returned partial: ${a.tries.length ? `tried ${a.tries.length} time${a.tries.length === 1 ? '' : 's'}, ${a.tries.map((t) => t.failed.split('\n')[0]).join(' / ')}` : 'no tries given'}`

/**
 * Every claim and table row of the report, checked against the week's records. From step 37, given the analysts'
 * answers, it also finds the disagreements their findings hold that the report dropped a side of, and the partial
 * analysts whose part no section marks as not covered.
 */
export function checkReport(week: ReportWeek, report: Report, analysts?: AnalystResult[]): { check: ReportCheck; marks: Map<object, Checked>; issues: ReportIssues } {
  const index = week.sources()
  const counts = week.counts()
  const marks = new Map<object, Checked>()
  const items: { item: object; text: string; sources: Source[]; claim?: Claim }[] = [
    ...report.summary.map((c) => ({ item: c, text: c.claim, sources: c.sources, claim: c })),
    ...report.sections.flatMap((s) => [
      ...(s.table?.rows ?? []).map((r) => ({ item: r, text: r.cells.join(' | '), sources: r.sources })),
      ...s.claims.map((c) => ({ item: c, text: c.claim, sources: c.sources, claim: c })),
    ]),
  ]
  const failures: ReportCheck['failures'] = []
  for (const { item, text, sources, claim } of items) {
    const other = claim?.disagrees_with ? [claim.disagrees_with] : []
    const checked = checkSources(index, counts, [...(sources ?? []), ...other])
    if (!(sources ?? []).length) Object.assign(checked, { sourced: false, problems: ['no source'] })
    const hidden = claim && hiddenDisagreement(claim)
    if (hidden) Object.assign(checked, { sourced: false, problems: [...checked.problems, hidden], hides: true })
    marks.set(item, checked)
    if (!checked.sourced) failures.push({ text, problems: checked.problems })
  }
  const sourced = items.length - failures.length
  const answers = lastAnswers(analysts ?? [])
  const partial = answers.filter((a) => a.status === 'partial').map((a) => ({ agent: a.agent, reason: partialReason(a) }))
  const uncovered = partial.filter(({ agent }) => {
    const using = report.sections.filter((s) => s.analysts?.includes(agent))
    return !using.length || using.some((s) => !s.not_covered?.trim())
  })
  const dropped = disagreementsIn(analysts ?? []).filter((d) => !keepsBoth(report, d.id, d.values))
  return { check: { claims: items.length, sourced, unsourced: failures.length, failures }, marks, issues: { dropped, partial, uncovered } }
}

const key = (s: Source) => `${s.kind} ${s.id}`

/** Every source the report cites, in its claims and its tables' rows. */
const allSources = (report: Report) => [
  ...report.summary.flatMap((c) => c.sources),
  ...report.sections.flatMap((s) => [...(s.table?.rows ?? []).flatMap((r) => r.sources), ...s.claims.flatMap((c) => c.sources)]),
]

const cite = (sources: Source[]) => sources.map((s) => `${s.kind} ${s.id}, ${s.date}${s.value === undefined ? '' : `, ${s.value}`}`).join('; ')
const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')

/**
 * The report as the owner reads it: the summary first, then each section; every claim with its sources, or marked.
 * From step 37, a claim's other record is printed beside it with "they disagree"; a section whose analyst returned
 * partial says it isn't covered this week, and why, whatever the coordinator wrote; and given the check's issues, a
 * disagreement the report dropped a side of, or a partial analyst no section names, is added at the end.
 */
export function renderReport(week: ReportWeek, report: Report, marks?: Map<object, Checked>, issues?: ReportIssues): string {
  const mark = (item: object, sources: Source[]) => {
    const checked = marks?.get(item)
    if (checked && !checked.sourced) return `**${checked.hides && checked.problems.length === 1 ? 'hides a disagreement' : 'unsourced'}** (${checked.problems.join('; ')})`
    return `sources: ${cite(sources)}`
  }
  const claim = (c: Claim) => `- ${c.claim} (${mark(c, c.sources)})${c.disagrees_with ? ` **They disagree:** ${cite([c.disagrees_with])}.` : ''}`
  const partial = new Map((issues?.partial ?? []).map((p) => [p.agent, p.reason]))
  const lines = [`# Weekly report: ${week.start} to ${week.end}`, '', '## Summary', '', ...report.summary.map(claim)]
  for (const section of report.sections) {
    lines.push('', `## ${section.title}`, '')
    const gaps = (section.analysts ?? []).filter((a) => partial.has(a)).map((a) => partial.get(a)!)
    // The coordinator's reason without a "Not covered this week" of its own, since the mark already says it.
    const own = section.not_covered?.trim().replace(/^not covered this week[.:]?\s*/i, '')
    const why = [own, ...gaps].filter(Boolean)
    if (why.length) lines.push(`**Not covered this week:** ${why.join(' ')}`, '')
    if (section.table) {
      lines.push(`| ${[...section.table.columns, 'Sources'].map(cell).join(' | ')} |`, `|${'---|'.repeat(section.table.columns.length + 1)}`)
      for (const row of section.table.rows) lines.push(`| ${[...row.cells, mark(row, row.sources)].map(cell).join(' | ')} |`)
      if (section.claims.length) lines.push('')
    }
    lines.push(...section.claims.map(claim))
  }
  const unnamed = (issues?.uncovered ?? []).filter(({ agent }) => !report.sections.some((s) => s.analysts?.includes(agent)))
  if (unnamed.length) lines.push('', '## Not covered this week', '', ...unnamed.map((u) => `- ${u.reason}`))
  if (issues?.dropped.length) {
    lines.push('', '## Records that disagree, left out of the report', '')
    for (const d of issues.dropped) lines.push(`- ${d.id}: ${d.values.map((v) => `${v.kind} ${v.value} (${v.agent}, ${v.date})`).join('; ')}. **They disagree.**`)
  }
  return lines.join('\n') + '\n'
}

/** One report's run: the report, the check, and what the team did to write it. */
export interface ReportRun {
  week: string
  model: string
  effort: string
  report: Report | null
  markdown: string
  check: ReportCheck | null
  /** The analysts started, in order, and the coordinator response each came in (1 for the first). */
  spawns: { agent: string; response: number }[]
  /** Whether both analysts were started in the same coordinator response. */
  bothInOneResponse: boolean
  /** Each analyst's findings as it returned them, or its text when that wasn't the JSON asked for. */
  findings: { agent: string; findings: number | null; text: string }[]
  /** Sources the report cites that no analyst's findings gave: the report should carry its findings' sources over. */
  sourcesNotInFindings: string[]
  /** Step 37: whether the door system answered in this run. */
  door?: 'on' | 'off'
  /** Step 37: each analyst's answer, in order: its status, tries and findings; a spawn refused by the hook has none. */
  analysts?: AnalystResult[]
  /** Step 37: every call an analyst made to its tool, and whether it failed. */
  toolCalls?: { agent: string; tool: string; failed: boolean }[]
  /** Step 37: the analysts sent back after the first round, each with the narrower task it was given. */
  sentBack?: { agent: string; task: string }[]
  /** Step 37: the spawns the hook refused: an analyst sent back a second time. */
  refused?: string[]
  /** Step 37: what the check found the report must show and didn't. */
  issues?: ReportIssues
  /** Step 38: the analysts whose findings a resumed run read from their files, not started again. */
  resumed?: string[]
  /** Step 37: the week's own disagreements, found in code, and whether a claim of the report kept both counts. */
  disagreements?: { id: string; attended: number; scans: number; keptBoth: boolean }[]
  costUsd: number
  seconds: number
  subtype: string
}

/** The first JSON object in a text: an analyst may wrap it in a code fence. */
function jsonIn(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}

/**
 * Step 37: an analyst's answer as the report reads it. An answer that isn't the JSON asked for, or an Agent call that
 * failed (an API error that ends a subagent early is never delivered as its result), is partial with that as its try:
 * never an empty complete answer that would read as "nothing happened".
 */
function analystResult(agent: string, text: string, parsed: Findings | undefined, failed: boolean): AnalystResult {
  if (failed || !parsed || !Array.isArray(parsed.findings)) {
    return { agent, status: 'partial', tries: [{ tool: 'Agent', failed: `no findings came back: ${text.slice(0, 200)}` }], findings: Array.isArray(parsed?.findings) ? parsed.findings : [] }
  }
  return { agent, status: parsed.status === 'partial' ? 'partial' : 'complete', tries: Array.isArray(parsed.tries) ? parsed.tries : [], findings: parsed.findings }
}

const textOfResult = (content: unknown) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('\n') : ''

/**
 * Step 35: the owner's weekly report from a coordinator and two analysts. The coordinator's only built-in tool starts
 * them; each analyst has only its own read-only tool; the report comes back in the output format and every source is
 * checked in code before it is printed.
 */
export class ReportAgent {
  constructor(
    private readonly week: ReportWeek,
    private readonly run = query,
    private readonly clock = () => Date.now(),
    /** Step 38: where each analyst's findings and the manifest are saved; none, nothing is saved. */
    private readonly store?: RunStore,
  ) {}

  /** From step 38, done names the analysts a resumed run already has the findings of: they are not offered again. */
  options(done: string[] = []): Options {
    const agents = Object.fromEntries(Object.entries({ ...reportAgents(this.week), ...doorAgent(this.week) }).filter(([name]) => !done.includes(name)))
    return {
      model: MODEL,
      effort: EFFORT,
      systemPrompt: done.length ? `${reportPrompt(this.week)}\n${RESUME_RULE}` : reportPrompt(this.week),
      // The coordinator's only built-in tool starts the analysts; none of your own Claude Code settings or files.
      tools: ['Agent'],
      agents,
      mcpServers: { report: reportServer(this.week) },
      hooks: reportHooks(),
      allowedTools: ['Agent', REPORT_TOOLS.bookings, REPORT_TOOLS.desk, REPORT_TOOLS.door],
      // A fork would copy the coordinator's tools and context into a subagent: no forks.
      disallowedTools: ['Agent(fork)'],
      settingSources: [],
      settings: { autoMemoryEnabled: false },
      strictMcpConfig: true,
      permissionMode: 'dontAsk',
      title: 'Weekly report',
      // Step 19's team settings: no background subagents, none built in, no nesting, every agent on MODEL.
      // Step 36: three analysts in one response, so three may run at once (step 19's team settings allow two).
      env: { ...process.env, ...TEAM_ENV, CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' },
      maxBudgetUsd: MAX_REPORT_USD,
      maxTurns: 6,
      outputFormat: { type: 'json_schema', schema: REPORT_SCHEMA },
    }
  }

  /** Writes the report; from step 38, resume takes up a run that stopped, from the store's manifest. */
  async write(resume = false): Promise<ReportRun> {
    const started = this.clock()
    // Step 38: before anything starts, the manifest is read (resume) or begun. A manifest of another week, or a findings
    // file it names that isn't there, is refused here, so nothing is spawned.
    if (resume && !this.store) throw new ResumeRefused('Nothing to resume: this run saves no findings.')
    const saved = resume ? this.store!.load(this.week) : []
    let manifest = resume ? this.store!.manifest(this.week) : this.store?.start(this.week.start, new Date(started).toISOString())
    const run: ReportRun = {
      week: this.week.start,
      model: MODEL,
      effort: EFFORT,
      report: null,
      markdown: '',
      check: null,
      spawns: [],
      bothInOneResponse: false,
      findings: [],
      sourcesNotInFindings: [],
      costUsd: 0,
      seconds: 0,
      subtype: '',
    }
    // Claude Code streams each block of one response as a message of its own, with the response's id: spawns are
    // counted by response, so two blocks of one response count as one.
    const responses: string[] = []
    const spawnIds = new Map<string, string>()
    run.door = this.week.door.available ? 'on' : 'off'
    run.analysts = []
    run.toolCalls = []
    run.sentBack = []
    run.refused = []
    // Step 37: the tool calls made inside each subagent, by the id of the Agent call that started it.
    const innerCalls = new Map<string, { agent: string; tool: string; failed: boolean }>()
    const tasks = new Map<string, string>()
    // Step 38: the saved answers are the run's own, as if they had just come back; the coordinator is given them.
    for (const { agent, status, tries, findings } of saved) {
      const a: AnalystResult = { agent, status, tries, findings }
      run.analysts.push(a)
      run.findings.push({ agent: a.agent, findings: a.findings.length, text: JSON.stringify({ status: a.status, tries: a.tries, findings: a.findings }) })
    }
    if (resume) run.resumed = saved.map((a) => a.agent)
    const done = saved.map((a) => a.agent)
    const prompt = resume ? resumePrompt(this.week, saved, this.options(done).agents ?? {}) : `Write the weekly report for the week of ${this.week.start}.`
    for await (const message of this.run({ prompt, options: this.options(done) }) as AsyncIterable<SDKMessage>) {
      if (message.type === 'assistant' && !message.parent_tool_use_id) {
        const key = (message.message as { id?: string }).id ?? message.uuid
        for (const block of message.message.content) {
          if (block.type !== 'tool_use' || (block.name !== 'Agent' && block.name !== 'Task')) continue
          if (!responses.includes(key)) responses.push(key)
          const agent = String((block.input as { subagent_type?: string }).subagent_type)
          run.spawns.push({ agent, response: responses.indexOf(key) + 1 })
          spawnIds.set(block.id, agent)
          tasks.set(block.id, String((block.input as { prompt?: string }).prompt ?? ''))
        }
      }
      // Step 37: inside a subagent, each call of its tool and whether it failed.
      if (message.type === 'assistant' && message.parent_tool_use_id) {
        const agent = spawnIds.get(message.parent_tool_use_id) ?? 'unknown'
        for (const block of message.message.content) {
          if (block.type === 'tool_use') innerCalls.set(block.id, { agent, tool: block.name, failed: false })
        }
      }
      if (message.type === 'user' && message.parent_tool_use_id && Array.isArray(message.message.content)) {
        for (const block of message.message.content as { type: string; tool_use_id?: string; is_error?: boolean }[]) {
          const call = block.type === 'tool_result' && innerCalls.get(block.tool_use_id!)
          if (call) run.toolCalls!.push({ ...call, failed: block.is_error === true })
        }
      }
      if (message.type === 'user' && !message.parent_tool_use_id && Array.isArray(message.message.content)) {
        for (const block of message.message.content as { type: string; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
          const agent = block.type === 'tool_result' && spawnIds.get(block.tool_use_id!)
          if (!agent) continue
          const text = textOfResult(block.content)
          // Step 37: a spawn the hook refused never ran: it is no answer of the analyst's.
          if (block.is_error && text.includes(SENT_BACK_ONCE)) {
            run.refused!.push(agent)
            continue
          }
          // An analyst that already answered and ran again was sent back with a narrower task.
          if (run.analysts!.some((a) => a.agent === agent)) run.sentBack!.push({ agent, task: tasks.get(block.tool_use_id!) ?? '' })
          const parsed = jsonIn(text) as Findings | undefined
          run.findings.push({ agent, findings: Array.isArray(parsed?.findings) ? parsed.findings.length : null, text })
          const result = analystResult(agent, text, parsed, block.is_error === true)
          run.analysts!.push(result)
          // Step 38: saved the moment it arrives. Only a complete answer is done; a partial one runs again on resume.
          if (this.store && manifest && result.status === 'complete') manifest = this.store.save(manifest, result, new Date(this.clock()).toISOString())
        }
      }
      if (message.type !== 'result') continue
      run.costUsd = message.total_cost_usd
      run.seconds = Math.round((this.clock() - started) / 100) / 10
      run.subtype = message.subtype
      if (message.subtype === 'success' && !message.is_error) {
        run.report = ((message as { structured_output?: unknown }).structured_output ?? jsonIn(message.result) ?? null) as Report | null
      }
    }
    const analysts = new Set(run.spawns.filter((s) => s.agent in reportAgents(this.week)).map((s) => s.agent))
    run.bothInOneResponse = analysts.size === 2 && run.spawns.some((a) => run.spawns.some((b) => a.agent !== b.agent && a.response === b.response))
    if (!run.report) {
      run.markdown = `# Weekly report: ${this.week.start} to ${this.week.end}\n\nNo report: the run ended with ${run.subtype || 'no result'}.\n`
      return run
    }
    const { check, marks, issues } = checkReport(this.week, run.report, run.analysts)
    run.check = check
    run.issues = issues
    run.disagreements = this.week.disagreements().map((d) => ({ ...d, keptBoth: keepsBoth(run.report!, d.id, [{ kind: 'attended', value: d.attended }, { kind: 'scans', value: d.scans }]) }))
    const found = new Set(run.findings.flatMap((f) => ((jsonIn(f.text) as Findings | undefined)?.findings ?? []).flatMap((c) => (c.sources ?? []).map(key))))
    run.sourcesNotInFindings = [...new Set(allSources(run.report).map(key))].filter((k) => !found.has(k))
    run.markdown = renderReport(this.week, run.report, marks, issues)
    return run
  }
}

/** The committed runs' table: one row a run, and the totals. */
export function runsTable(runs: ReportRun[]): string {
  const lines = ['| Run | Claims | Sourced | Unsourced | Both analysts in one response | Seconds | Cost |', '|---|---|---|---|---|---|---|']
  runs.forEach((r, i) => {
    const c = r.check ?? { claims: 0, sourced: 0, unsourced: 0 }
    lines.push(`| ${i + 1} | ${c.claims} | ${c.sourced} | ${c.unsourced} | ${r.bothInOneResponse ? 'yes' : 'no'} | ${r.seconds} | $${r.costUsd.toFixed(2)} |`)
  })
  const sum = (f: (r: ReportRun) => number) => runs.reduce((n, r) => n + f(r), 0)
  lines.push(
    `| all | ${sum((r) => r.check?.claims ?? 0)} | ${sum((r) => r.check?.sourced ?? 0)} | ${sum((r) => r.check?.unsourced ?? 0)} | ${runs.filter((r) => r.bothInOneResponse).length} of ${runs.length} | ${(sum((r) => r.seconds) / runs.length).toFixed(1)} a report | $${sum((r) => r.costUsd).toFixed(2)} |`,
  )
  return lines.join('\n')
}

/** Step 37: the committed runs of both cases: the week with a disagreement, and the same week with the door down. */
export function sourcesTable(runs: ReportRun[]): string {
  const lines = [
    '| Run | Door | Claims | Unsourced | Both counts kept | door-analyst | Its tries | Marked not covered | Sent back | Seconds | Cost |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  runs.forEach((r, i) => {
    const door = r.analysts?.filter((a) => a.agent === 'door-analyst').at(-1)
    const tries = (r.toolCalls ?? []).filter((c) => c.agent === 'door-analyst' && c.tool === REPORT_TOOLS.door).length
    const kept = r.door === 'off' ? 'n/a' : `${(r.disagreements ?? []).filter((d) => d.keptBoth).length} of ${(r.disagreements ?? []).length}`
    const marked = door?.status === 'partial' ? (r.issues?.uncovered.some((u) => u.agent === 'door-analyst') ? 'no' : 'yes') : 'n/a'
    lines.push(
      `| ${i + 1} | ${r.door} | ${r.check?.claims ?? 0} | ${r.check?.unsourced ?? 0} | ${kept} | ${door?.status ?? 'none'} | ${tries} | ${marked} | ${(r.sentBack ?? []).length} | ${r.seconds} | $${r.costUsd.toFixed(2)} |`,
    )
  })
  lines.push(`| all | | | | | | | | | | $${runs.reduce((n, r) => n + r.costUsd, 0).toFixed(2)} |`)
  return lines.join('\n')
}

/** Step 38: how the store reads and writes its files: node:fs by default; a test passes its own to make a write fail. */
export interface RunFiles {
  existsSync(path: string): boolean
  mkdirSync(path: string, options: { recursive: true }): unknown
  readFileSync(path: string, encoding: 'utf8'): string
  writeFileSync(path: string, data: string): void
  renameSync(from: string, to: string): void
}

/** Step 38: what is done in one report run, as manifest.json keeps it. */
export interface Manifest {
  week: string
  /** When the run began, as an ISO time. */
  started: string
  /** The analysts whose complete answers are saved, in the order they arrived. */
  done: string[]
  /** Each done analyst's findings file, in the manifest's folder. */
  findings: Record<string, string>
}

/** Step 38: one analyst's answer as saved: what it returned, for which week, and when it arrived. */
export interface SavedAnswer extends AnalystResult {
  week: string
  saved: string
}

/** Step 38: a resume that can't go ahead, with the file and the reason; nothing is spawned. */
export class ResumeRefused extends Error {}

/**
 * Step 38: the files of one report run: <dir>/<agent>.json for each analyst's answer and <dir>/manifest.json. Each file
 * is written to a temporary file first and then renamed over the old one, so a crash part-way leaves the old file whole.
 */
export class RunStore {
  constructor(
    readonly dir: string,
    private readonly files: RunFiles = fs,
  ) {}

  get manifestPath() {
    return join(this.dir, 'manifest.json')
  }

  /** Written whole or not at all: a rename replaces the old file in one step. */
  private writeWhole(path: string, data: string) {
    const temporary = `${path}.tmp`
    this.files.writeFileSync(temporary, data)
    this.files.renameSync(temporary, path)
  }

  /** A new run: an empty manifest for the week. */
  start(week: string, started: string): Manifest {
    this.files.mkdirSync(this.dir, { recursive: true })
    const manifest: Manifest = { week, started, done: [], findings: {} }
    this.writeWhole(this.manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    return manifest
  }

  /** One analyst's answer: its file first, then the manifest that names it. */
  save(manifest: Manifest, answer: AnalystResult, at: string): Manifest {
    const file = `${answer.agent}.json`
    // An analyst sent back with a narrower task (step 37) adds to what it found before; the first answer isn't lost.
    const before = manifest.done.includes(answer.agent) ? (JSON.parse(this.files.readFileSync(join(this.dir, file), 'utf8')) as SavedAnswer).findings : []
    const seen = new Set(before.map((f) => JSON.stringify(f)))
    const findings = [...before, ...answer.findings.filter((f) => !seen.has(JSON.stringify(f)))]
    const saved: SavedAnswer = { week: manifest.week, saved: at, ...answer, findings }
    this.writeWhole(join(this.dir, file), JSON.stringify(saved, null, 2) + '\n')
    const next: Manifest = {
      ...manifest,
      done: manifest.done.includes(answer.agent) ? manifest.done : [...manifest.done, answer.agent],
      findings: { ...manifest.findings, [answer.agent]: file },
    }
    this.writeWhole(this.manifestPath, JSON.stringify(next, null, 2) + '\n')
    return next
  }

  /** The manifest, if it is this week's; refused with the reason otherwise. */
  manifest(week: ReportWeek): Manifest {
    const path = this.manifestPath
    if (!this.files.existsSync(path)) throw new ResumeRefused(`Can't resume: there is no manifest at ${path}. Nothing was started.`)
    let manifest: Manifest
    try {
      manifest = JSON.parse(this.files.readFileSync(path, 'utf8'))
    } catch {
      throw new ResumeRefused(`Can't resume: ${path} isn't a manifest that reads. Nothing was started.`)
    }
    if (!Array.isArray(manifest.done) || typeof manifest.findings !== 'object' || manifest.findings === null) {
      throw new ResumeRefused(`Can't resume: ${path} isn't a manifest that reads. Nothing was started.`)
    }
    if (manifest.week !== week.start) {
      throw new ResumeRefused(`Can't resume: ${path} is for the week of ${manifest.week}, not ${week.start}. Nothing was started.`)
    }
    return manifest
  }

  /** Every done analyst's saved answer, each from its file; a file missing or for another week refuses the resume. */
  load(week: ReportWeek): SavedAnswer[] {
    const manifest = this.manifest(week)
    return manifest.done.map((agent) => {
      const path = join(this.dir, manifest.findings[agent] ?? `${agent}.json`)
      if (!this.files.existsSync(path)) throw new ResumeRefused(`Can't resume: ${path}, ${agent}'s findings, is missing. Nothing was started.`)
      let saved: SavedAnswer
      try {
        saved = JSON.parse(this.files.readFileSync(path, 'utf8'))
      } catch {
        throw new ResumeRefused(`Can't resume: ${path}, ${agent}'s findings, doesn't read. Nothing was started.`)
      }
      if (saved.agent !== agent || saved.week !== week.start || !Array.isArray(saved.findings)) {
        throw new ResumeRefused(`Can't resume: ${path} isn't ${agent}'s findings for the week of ${week.start}. Nothing was started.`)
      }
      return saved
    })
  }
}

/** Step 38: in a resumed run's system prompt, beside the report's own. */
export const RESUME_RULE =
  "When the prompt says this run resumes one that stopped, start only the analysts it names as still to run, and use the saved findings it gives as if those analysts had just returned them."

/** Step 38: the coordinator's first prompt in a resumed run: each saved answer as it was returned, sources and all. */
export function resumePrompt(week: ReportWeek, saved: AnalystResult[], remaining: Record<string, unknown>): string {
  const still = Object.keys(remaining)
  return [
    `Write the weekly report for the week of ${week.start}.`,
    'This run resumes one that stopped part-way. These analysts already answered; each answer is below exactly as it',
    'came back, every claim with its sources. Use them as given, sources unchanged, and do not start these analysts again.',
    ...saved.map((a) => `${a.agent} answered: ${JSON.stringify({ status: a.status, tries: a.tries, findings: a.findings })}`),
    still.length ? `Still to run: ${still.join(', ')}. Start only those, in one response.` : 'Every analyst has answered: write the report from these findings.',
  ].join('\n')
}
