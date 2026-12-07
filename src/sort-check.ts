// Step 34: is the overnight sort right? Before the morning shift trusts it, the studio sorts a hand-labelled set of
// tickets (evals/sort-check/labeled.json: each ticket written to a category and an urgency fixed first, and that is its
// label) and scores the sort in code. One overall figure would hide a category the sort gets wrong, so the table has a
// row a category. The sort's own confidence is used only once it has been checked here.
import { CATEGORIES, type Category } from './studio.ts'
import { CONFIDENCES, type Confidence, type DayTicket, type Sort } from './overnight.ts'

/** A ticket of the labelled set: the day file's ticket, with the category and urgency it was written for. */
export interface LabeledTicket extends DayTicket {
  label: { category: Category; urgent: boolean }
}

/** One sort of the labelled set, as npm run sort-check -- --run records it in evals/sort-check/runs/. */
export interface CheckRun {
  name: string
  /** The sorts; a labelled ticket with no sort here (for a person, or to send again) counts as wrong. */
  sorted: (Sort & { id: string })[]
}

/** Fewer hand-sorted tickets than this in a category and its row says nothing: the check refuses to run. */
export const MIN_PER_CATEGORY = 10

/** The sort's confidence is used only if, on the labelled set, the sorts above the threshold are right this often... */
export const TRUSTED_ACCURACY = 0.95
/** ...the sorts at or below it are right at least this much less often... */
export const MIN_GAP = 0.2
/** ...and there are at least this many of them, so the gap isn't one or two tickets. */
export const MIN_ROUTED = 5

export class SortCheckError extends Error {}

/** The labelled tickets as the sort gets them: the day file's fields only, never the label. */
export const forSorting = (labeled: LabeledTicket[]): DayTicket[] => labeled.map(({ id, at, ticket }) => ({ id, at, ticket }))

/** Refuses a labelled set with a category under MIN_PER_CATEGORY tickets, or a ticket without a label, naming them. */
export function checkLabeled(labeled: LabeledTicket[]) {
  for (const t of labeled) {
    if (!t.label || !CATEGORIES.includes(t.label.category) || typeof t.label.urgent !== 'boolean') {
      throw new SortCheckError(`Ticket ${t.id} has no label (a category from the list and urgent true or false).`)
    }
  }
  const short = CATEGORIES.map((c) => ({ c, n: labeled.filter((t) => t.label.category === c).length })).filter(({ n }) => n < MIN_PER_CATEGORY)
  if (short.length) {
    throw new SortCheckError(
      `Too few hand-sorted tickets: ${short.map(({ c, n }) => `${c} has ${n}`).join(', ')}; each category needs at least ${MIN_PER_CATEGORY}.`,
    )
  }
}

export interface CategoryRow {
  category: Category
  /** Hand-sorted tickets of this category. */
  tickets: number
  /** Sorts of them, over every run. */
  sorts: number
  right: number
  wrong: number
  /** The categories the sort gave instead, with how often. */
  givenInstead: Partial<Record<Category, number>>
  /** Sorts that never came: the ticket went to a person or was left to send again. */
  notSorted: number
}

export interface Score {
  runs: number
  rows: CategoryRow[]
  total: { sorts: number; right: number }
  urgent: { sorts: number; right: number }
  /** By the sort's own confidence: right means the category and the urgency both right. */
  confidence: Record<Confidence, { sorts: number; right: number }>
  /** Tickets the booking agent filed under another category than their label, and how often the sort put them right. */
  filedWrong: { tickets: number; sorts: number; putRight: number }
}

/** Scores runs of the sort against the labels, in code: a row a category, urgency, and accuracy by confidence. */
export function score(labeled: LabeledTicket[], runs: CheckRun[]): Score {
  checkLabeled(labeled)
  const rows: CategoryRow[] = CATEGORIES.map((category) => ({
    category,
    tickets: labeled.filter((t) => t.label.category === category).length,
    sorts: 0,
    right: 0,
    wrong: 0,
    givenInstead: {},
    notSorted: 0,
  }))
  const confidence = Object.fromEntries(CONFIDENCES.map((c) => [c, { sorts: 0, right: 0 }])) as Score['confidence']
  const urgent = { sorts: 0, right: 0 }
  const filed = labeled.filter((t) => t.ticket.category !== t.label.category)
  const filedWrong = { tickets: filed.length, sorts: 0, putRight: 0 }
  for (const run of runs) {
    const byId = new Map(run.sorted.map((s) => [s.id, s]))
    for (const t of labeled) {
      const row = rows.find((r) => r.category === t.label.category)!
      row.sorts++
      const sort = byId.get(t.id)
      const categoryRight = sort?.category === t.label.category
      if (categoryRight) row.right++
      else {
        row.wrong++
        const given = sort?.category
        if (given) row.givenInstead[given] = (row.givenInstead[given] ?? 0) + 1
        else row.notSorted++
      }
      urgent.sorts++
      if (sort && sort.urgent === t.label.urgent) urgent.right++
      if (sort) {
        confidence[sort.confidence].sorts++
        if (categoryRight && sort.urgent === t.label.urgent) confidence[sort.confidence].right++
      }
      if (t.ticket.category !== t.label.category) {
        filedWrong.sorts++
        if (categoryRight) filedWrong.putRight++
      }
    }
  }
  const total = { sorts: rows.reduce((n, r) => n + r.sorts, 0), right: rows.reduce((n, r) => n + r.right, 0) }
  return { runs: runs.length, rows, total, urgent, confidence, filedWrong }
}

const pct = (right: number, of: number) => (of ? `${Math.round((100 * right) / of)}%` : '-')

/** What would go to a person if the sorts at or below this confidence did, and how many of the wrong ones it catches. */
export function routing(s: Score, threshold: Confidence) {
  const at = CONFIDENCES.indexOf(threshold)
  const below = CONFIDENCES.filter((_, i) => i <= at).map((c) => s.confidence[c])
  const above = CONFIDENCES.filter((_, i) => i > at).map((c) => s.confidence[c])
  const sum = (list: { sorts: number; right: number }[]) => list.reduce((a, b) => ({ sorts: a.sorts + b.sorts, right: a.right + b.right }), { sorts: 0, right: 0 })
  const routed = sum(below)
  const kept = sum(above)
  const all = sum([routed, kept])
  return { threshold, routed, kept, share: all.sorts ? routed.sorts / all.sorts : 0, wrongCaught: routed.sorts - routed.right, wrong: all.sorts - all.right }
}

/**
 * Whether the confidence can be used, and at which threshold: the lowest at which the sorts above it are right at least
 * TRUSTED_ACCURACY of the time and the ones at or below it are right MIN_GAP less often, over at least MIN_ROUTED sorts.
 * Otherwise null, and the label is ignored.
 */
export function decideThreshold(s: Score): { threshold: Confidence | null; why: string } {
  for (const threshold of ['low', 'medium'] as const) {
    const r = routing(s, threshold)
    const keptAccuracy = r.kept.sorts ? r.kept.right / r.kept.sorts : 0
    const routedAccuracy = r.routed.sorts ? r.routed.right / r.routed.sorts : 1
    if (r.routed.sorts >= MIN_ROUTED && keptAccuracy >= TRUSTED_ACCURACY && routedAccuracy <= keptAccuracy - MIN_GAP) {
      return {
        threshold,
        why: `Sorts above ${threshold} are right ${pct(r.kept.right, r.kept.sorts)} of the time, ${threshold} and below ${pct(r.routed.right, r.routed.sorts)}: ${threshold} and below go to a person.`,
      }
    }
  }
  const low = routing(s, 'low')
  return {
    threshold: null,
    why:
      `The confidence doesn't tell right from wrong well enough here (high ${pct(s.confidence.high.right, s.confidence.high.sorts)} of ${s.confidence.high.sorts}, ` +
      `medium ${pct(s.confidence.medium.right, s.confidence.medium.sorts)} of ${s.confidence.medium.sorts}, low ${pct(s.confidence.low.right, s.confidence.low.sorts)} of ${low.routed.sorts}): ` +
      'it routes nothing.',
  }
}

/** The check's table: a row a category, then urgency, then accuracy by the sort's own confidence. */
export function scoreTable(s: Score, options: { threshold?: boolean } = {}): string {
  const instead = (r: CategoryRow) =>
    Object.entries(r.givenInstead)
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${c} ${n}`)
      .concat(r.notSorted ? [`not sorted ${r.notSorted}`] : [])
      .join(', ') || '-'
  const lines = [
    `| Category | Hand-sorted tickets | Right, of ${s.runs} runs | Wrong | Given instead |`,
    '|---|---|---|---|---|',
    ...s.rows.map((r) => `| ${r.category} | ${r.tickets} | ${r.right} of ${r.sorts} (${pct(r.right, r.sorts)}) | ${r.wrong} | ${instead(r)} |`),
    `| all | ${s.rows.reduce((n, r) => n + r.tickets, 0)} | ${s.total.right} of ${s.total.sorts} (${pct(s.total.right, s.total.sorts)}) | ${s.total.sorts - s.total.right} | |`,
    '',
    `Urgent right: ${s.urgent.right} of ${s.urgent.sorts} (${pct(s.urgent.right, s.urgent.sorts)}). ` +
      `Filed under the wrong category by the booking agent: ${s.filedWrong.tickets} tickets, put right in ${s.filedWrong.putRight} of ${s.filedWrong.sorts} sorts.`,
    '',
    "| The sort's confidence | Sorts | Category and urgency right |",
    '|---|---|---|',
    ...[...CONFIDENCES].reverse().map((c) => `| ${c} | ${s.confidence[c].sorts} | ${s.confidence[c].right} (${pct(s.confidence[c].right, s.confidence[c].sorts)}) |`),
  ]
  if (options.threshold) {
    lines.push('')
    for (const t of ['low', 'medium'] as const) {
      const r = routing(s, t)
      const which = t === 'low' ? 'low' : 'low and medium'
      lines.push(`If ${which} went to a person: ${r.routed.sorts} of ${r.routed.sorts + r.kept.sorts} sorts (${pct(r.routed.sorts, r.routed.sorts + r.kept.sorts)}), catching ${r.wrongCaught} of the ${r.wrong} wrong.`)
    }
  }
  return lines.join('\n')
}
