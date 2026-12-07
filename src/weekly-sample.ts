// Step 34: each week the front desk reads a few of the sorted tickets from every category, not just the common ones.
// A sample drawn from all tickets at once would be mostly the busiest category, and the rare ones would go unread.
// The draw is random but seeded by the week, so the same week gives the same sample.
import type { Sort } from './overnight.ts'
import { CATEGORIES } from './studio.ts'

export type Sorted = Sort & { id: string }

/** The ISO week of a date (YYYY-MM-DD), as YYYY-Www. */
export function weekOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) throw new Error(`Can't read the date ${date}.`)
  const day = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - day + 3)
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** A small seeded random generator (mulberry32), its seed the week's text. */
function random(seed: string): () => number {
  let a = 0
  for (const ch of seed) a = (Math.imul(a ^ ch.charCodeAt(0), 2654435761) + 1) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Up to n sorted tickets from each category the week has any of, drawn at random, seeded by the week. */
export function weeklySample(sorted: Sorted[], n: number, week: string): Sorted[] {
  const next = random(week)
  const out: Sorted[] = []
  for (const category of CATEGORIES) {
    const pool = sorted.filter((s) => s.category === category)
    // Fisher-Yates on a copy, then the first n.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    out.push(...pool.slice(0, n))
  }
  return out
}
