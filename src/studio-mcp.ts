// Step 30: the team's MCP server over the studio's records, for developers asking Claude Code about the studio's data
// (which classes are full, what tickets the front desk has). Read-only: it books, cancels and changes nothing. It runs
// on stdio (npm run studio-mcp), and the project's .mcp.json starts it for everyone who clones the repository.
//
// Not the members' agent's server: that one is studioServer in src/tools.ts, inside the program, and step 15's
// strictMcpConfig keeps the project's .mcp.json out of a member's chat.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { Studio, type StudioClass, type StudioRecords } from './studio.ts'

/** The records a chat saves (step 20), when there are any. */
export const SAVED_RECORDS = fileURLToPath(new URL('../.chat/studio.json', import.meta.url))

/** The two tools, and nothing else: every one only reads. */
export const STUDIO_MCP_TOOLS = ['class_roster', 'open_tickets'] as const

/**
 * The studio as it is now: the records a chat saved in .chat/studio.json when there are some, otherwise the seeded
 * studio, on the clock STUDIO_NOW gives (YYYY-MM-DDTHH:MM). An empty STUDIO_NOW, which .mcp.json passes when the
 * variable isn't set, means the computer's clock, as `new Studio()` with no value.
 */
export function currentStudio(now = process.env.STUDIO_NOW, saved = SAVED_RECORDS): Studio {
  const clock = now || undefined
  if (existsSync(saved)) return Studio.fromJSON(JSON.parse(readFileSync(saved, 'utf8')) as StudioRecords, clock)
  return new Studio(clock)
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** A class as the roster gives it: what a developer asks about, places first. */
function rosterRow(studio: Studio, c: StudioClass) {
  const waiting = studio.waitlist(c.id).length
  return {
    id: c.id,
    date: c.date,
    time: c.time,
    type: c.type,
    instructor: c.instructor,
    room: c.room,
    booked: c.booked,
    capacity: c.capacity,
    places_left: Math.max(0, c.capacity - c.booked),
    full: c.booked >= c.capacity,
    waitlist: waiting,
  }
}

/** Every date the studio has classes on, in order. */
function dates(studio: Studio): string[] {
  return [...new Set(studio.toJSON().classes.map((c) => c.date))].sort()
}

const json = (value: unknown) => JSON.stringify(value, null, 2)

/**
 * The server. `studio` is called once for each request, so each answer reads the records as they are then: a chat
 * saved a minute ago shows. Tests pass their own studio.
 */
export function studioMcpServer(studio: () => Studio = () => currentStudio()): McpServer {
  const server = new McpServer({ name: 'studio', version: '1.0.0' })

  server.registerResource(
    'timetable',
    new ResourceTemplate('studio://timetable/{date}', {
      list: () => ({
        resources: dates(studio()).map((date) => ({
          uri: `studio://timetable/${date}`,
          name: `timetable ${date}`,
          mimeType: 'application/json',
        })),
      }),
    }),
    {
      title: "A day's timetable",
      description:
        "One day's classes at the studio, from its live records: each class's id, time, type, instructor, room, places booked out of its capacity, whether it is full and how many members wait for it. One resource a date (YYYY-MM-DD).",
      mimeType: 'application/json',
    },
    (uri, { date }) => {
      const day = String(date)
      if (!DATE.test(day)) throw new Error(`${day} is not a date: give it as YYYY-MM-DD.`)
      const s = studio()
      const classes = s.searchClasses(day, 'any')
      if (!classes.length) throw new Error(`The studio has no classes on ${day}. It has classes on ${dates(s).join(', ')}.`)
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: json(classes.map((c) => rosterRow(s, c))) }] }
    },
  )

  server.registerResource(
    'open-tickets',
    'studio://tickets/open',
    {
      title: 'Open front-desk tickets',
      description:
        "Every ticket the agent has handed to the front desk, from the studio's live records: the member, the category, the booking, what to do and why. The studio has no closed state for a ticket, so every ticket it holds is open.",
      mimeType: 'application/json',
    },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: json(studio().tickets) }] }),
  )

  server.registerTool(
    'class_roster',
    {
      title: 'Class roster',
      description:
        "Returns the studio's classes from a date over a number of days, as JSON: for each class its id, date, time, type, instructor, room, places booked out of its capacity, places left, whether it is full (full: true) and how many members are on its waitlist. This is the studio's live record (the records a chat has saved in .chat/studio.json, otherwise the seeded studio on today's clock), not the seed data in src/studio.ts: use it, rather than reading or searching that file, for any question about which classes are full, booked or waited for. Read-only: it books, cancels and changes nothing.",
      inputSchema: {
        from: z.string().regex(DATE).optional().describe('The first date, YYYY-MM-DD. Today when left out.'),
        days: z.number().int().min(1).max(7).optional().describe('How many days from the first date, 1 to 7. 7 when left out: a week.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ from, days }) => {
      const s = studio()
      const first = from ?? s.today
      const wanted = new Set(Array.from({ length: days ?? 7 }, (_, i) => {
        const d = new Date(`${first}T00:00:00Z`)
        d.setUTCDate(d.getUTCDate() + i)
        return d.toISOString().slice(0, 10)
      }))
      const rows = [...wanted].flatMap((date) => s.searchClasses(date, 'any')).map((c) => rosterRow(s, c))
      if (!rows.length) return { content: [{ type: 'text', text: `The studio has no classes in those days. It has classes on ${dates(s).join(', ')}.` }] }
      return { content: [{ type: 'text', text: json(rows) }] }
    },
  )

  server.registerTool(
    'open_tickets',
    {
      title: 'Open front-desk tickets',
      description:
        "Returns every ticket the agent has handed to the front desk, as JSON: for each, the member id, the category, the detail, the booking id, what the front desk should do and the reason. Every ticket the studio holds is open, since a ticket has no closed state. This is the studio's live record (the records a chat has saved in .chat/studio.json, otherwise the seeded studio, which has none), not the seed data in src/studio.ts: use it rather than reading that file. Read-only: it closes, changes and creates nothing.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    () => {
      const tickets = studio().tickets
      if (!tickets.length) return { content: [{ type: 'text', text: 'The front desk has no open tickets.' }] }
      return { content: [{ type: 'text', text: json(tickets) }] }
    },
  )

  return server
}

// Run as a program (npm run studio-mcp, or Claude Code through .mcp.json): serve on stdio. Never print to stdout,
// which carries the protocol.
if (argv[1] && existsSync(argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(argv[1])) {
  await studioMcpServer().connect(new StdioServerTransport())
}
