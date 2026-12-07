// Step 36: times from the door system. The studio's door scanner keeps each check-in as a Unix time, seconds since
// 1970-01-01 UTC; the bookings say 2026-12-01T18:00 in the studio's own time. doorForClaude rewrites each check-in time
// into the bookings' format in the studio's time zone, in code, so Claude never converts a time itself; a time that
// isn't a number is left out and counted, never guessed. The PostToolUse hook in src/report.ts applies it to what the
// door tool returns, before Claude sees it.

/** The studio's time zone: the bookings' times are its local times, daylight saving included. */
export const STUDIO_TZ = 'America/New_York'

/** One check-in as the door system records it: which scan, whose card, and when, in Unix seconds (UTC). */
export interface DoorCheckIn {
  id: string
  member_id: string
  at: number
}

/** One check-in as Claude reads it: the time in the bookings' format, the studio's time, and its date. */
export interface CheckInForClaude {
  id: string
  member_id: string
  /** YYYY-MM-DDTHH:MM in STUDIO_TZ. */
  at: string
  /** YYYY-MM-DD in STUDIO_TZ: the date a claim cites. */
  date: string
}

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: STUDIO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** A Unix time in seconds as the studio's local time, YYYY-MM-DDTHH:MM; null when it isn't a time. */
export function studioTime(unixSeconds: unknown): string | null {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds)) return null
  const date = new Date(unixSeconds * 1000)
  // A number past the dates a computer can hold is no time either.
  if (Number.isNaN(date.getTime())) return null
  const p = Object.fromEntries(parts.formatToParts(date).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** What Claude reads of the door's records: each time in the studio's time; a record without one left out, counted. */
export interface DoorForClaude {
  time_zone: string
  checkins: CheckInForClaude[]
  /** How many records were left out because their time isn't a number, and their ids. */
  skipped: number
  skipped_ids: string[]
}

/** The door's records rewritten for Claude. A new list: the records themselves are never changed. */
export function doorForClaude(records: readonly DoorCheckIn[]): DoorForClaude {
  const checkins: CheckInForClaude[] = []
  const skipped_ids: string[] = []
  for (const record of records) {
    const at = studioTime(record.at)
    if (at === null) {
      skipped_ids.push(String(record.id))
      continue
    }
    checkins.push({ id: record.id, member_id: record.member_id, at, date: at.slice(0, 10) })
  }
  return { time_zone: STUDIO_TZ, checkins, skipped: skipped_ids.length, skipped_ids }
}
