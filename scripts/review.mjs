// @ts-check
// Step 31: a review on every pull request. Claude Code runs once, non-interactively (`claude -p`), against the
// studio's review criteria (review/criteria.md), and answers in a JSON schema (review/findings.schema.json). The code
// then checks every finding: its rule must be a criterion that is switched on, and a finding already posted on the
// pull request (same file and rule, a line within 3) is never posted again, whatever Claude says. Each one left is
// posted as an inline review comment with `gh api`, and the run's cost is printed.
//
// Step 32: `--passes` splits the review. One `claude -p` a changed file, with the criteria whose problem shows in one
// file (`scope: file`), and one across all the changed files, with the criteria about what lies between files
// (`scope: across`), all started together; their findings are merged and deduplicated as above. Every finding says how
// sure the reviewer is (`confidence`): `high` and `medium` are posted on their lines, `low` only in one summary
// comment, "For a person to check".
//
//   node scripts/review.mjs                    in GitHub Actions, on a pull request (.github/workflows/review.yml)
//   node scripts/review.mjs --local            on your own branch: reviews its diff from origin/main and prints the findings
//   node scripts/review.mjs --passes --local   the same, one pass a changed file and one across them
//
// Without ANTHROPIC_API_KEY it does nothing and exits 0.
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const CRITERIA_FILE = fileURLToPath(new URL('../review/criteria.md', import.meta.url))
export const SCHEMA_FILE = fileURLToPath(new URL('../review/findings.schema.json', import.meta.url))
/** A finding this close to one already posted, in the same file under the same rule, is the same finding. */
export const NEAR = 3
export const MAX_TURNS = 12
export const MODEL = 'claude-opus-5-5'
export const EFFORT = 'medium'
const SEVERITIES = ['block', 'warn']
export const CONFIDENCES = ['high', 'medium', 'low']
/** The heading of the one comment that lists the `low` findings. */
export const SUMMARY_TITLE = 'For a person to check'
/** The account a workflow's GITHUB_TOKEN posts as. */
export const REVIEWER = 'github-actions[bot]'
const MARKER = /<!-- studio-review:([a-z0-9-]+)(?: line:(\d+))? -->/

/**
 * @typedef {{ id: string, enabled: boolean, scope: 'file' | 'across', text: string }} Criterion
 * @typedef {{ intro: string, criteria: Criterion[] }} Criteria
 * @typedef {{ file: string, line: number, rule: string, severity: string, confidence: string, message: string, suggestion: string }} Finding
 * @typedef {{ file: string, line: number, rule: string, message: string }} Posted
 * @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult
 * @typedef {(command: string, args: string[], input?: string) => RunResult | Promise<RunResult>} Run
 * @typedef {{ kind: 'file', files: string[], diff: string, criteria: Criteria }
 *   | { kind: 'across', files: string[], diff: string, criteria: Criteria }} Pass
 */

/**
 * The criteria file: everything before the first criterion (what to skip, the severities) and one `## <id>` section
 * a criterion, each with an `enabled: true|false` line under its heading and, from step 32, a `scope: file|across` line.
 * @param {string} text
 * @returns {Criteria}
 */
export function parseCriteria(text) {
  const sections = text.split(/^(?=## )/m)
  /** @type {string[]} */
  const intro = []
  /** @type {Criterion[]} */
  const criteria = []
  for (const section of sections) {
    const m = section.match(/^## ([a-z0-9-]+)\n+enabled: (true|false)\n/)
    if (m) {
      const scope = section.match(/^scope: (file|across)$/m)?.[1]
      if (scope !== 'file' && scope !== 'across') throw new Error(`review/criteria.md: ${m[1]} has no scope: file or scope: across line`)
      criteria.push({ id: m[1], enabled: m[2] === 'true', scope, text: section.trim() })
    }
    else if (criteria.length === 0) intro.push(section)
    else throw new Error(`review/criteria.md: a section after the criteria isn't a criterion: ${section.split('\n')[0]}`)
  }
  return { intro: intro.join('').trim(), criteria }
}

/**
 * What Claude is asked: the enabled criteria only, the findings already posted, and the diff. With a pass (step 32),
 * what that pass looks at: one file's changes, or what lies between all the changed files.
 * @param {{ criteria: Criteria, diff: string, posted: Posted[], pass?: Pass }} input
 */
export function buildPrompt({ criteria, diff, posted, pass }) {
  const enabled = criteria.criteria.filter((c) => c.enabled)
  const focus = !pass
    ? []
    : pass.kind === 'file'
      ? [
          `This pass reviews one changed file, ${pass.files[0]}: the diff below is that file's. Report only problems in`,
          'that file. Read other files only to understand it.',
          '',
        ]
      : [
          `This pass reviews what lies between the changed files (${pass.files.join(', ')}): a problem no one file shows on`,
          'its own. The diff below is the whole change. Report each finding on the changed line where it shows.',
          '',
        ]
  const already = posted.length
    ? posted.map((p) => `- ${p.file}:${p.line} [${p.rule}] ${p.message}`).join('\n')
    : '(none yet)'
  return [
    'Review this pull request on the studio\'s booking agent. Report only the problems the criteria below describe,',
    'each as one finding in the JSON schema you were given, with `rule` set to its criterion\'s id. Skip everything',
    'the criteria say to skip. If there is nothing to report, return an empty `findings` list.',
    '',
    ...focus,
    '<criteria>',
    criteria.intro,
    '',
    ...enabled.map((c) => c.text + '\n'),
    '</criteria>',
    '',
    '<already_posted>',
    'These findings are already posted as comments on this pull request:',
    already,
    'Leave out any problem already among these comments unless this push changed its lines.',
    '</already_posted>',
    '',
    'The working folder is the pull request\'s new code: read any file you need with Read, Grep and Glob. Each',
    'finding\'s `line` is a line number in the file\'s new version, on a line this diff adds or changes.',
    '',
    '<diff>',
    diff.trimEnd(),
    '</diff>',
  ].join('\n')
}

/**
 * A unified diff cut into one diff a changed file, in the order git printed them. A file's path is its new path
 * (`b/...`), or its old one when the change deletes it.
 * @param {string} diff
 * @returns {{ file: string, diff: string }[]}
 */
export function splitDiff(diff) {
  return diff
    .split(/^(?=diff --git )/m)
    .filter((part) => part.startsWith('diff --git '))
    .map((part) => {
      const head = part.match(/^diff --git a\/(.+?) b\/(.+)$/m)
      const plus = part.match(/^\+\+\+ b\/(.+)$/m)?.[1]
      const minus = part.match(/^--- a\/(.+)$/m)?.[1]
      return { file: plus ?? minus ?? head?.[2] ?? '', diff: part }
    })
}

/**
 * Step 32's passes: one a changed file, with the enabled `file` criteria, and one across all the changed files, with
 * the enabled `across` ones; every one of them is run, whatever the number of files, one file included.
 * @param {{ diff: string, criteria: Criteria }} input
 * @returns {Pass[]}
 */
export function planPasses({ diff, criteria }) {
  const files = splitDiff(diff)
  /** @param {'file' | 'across'} scope */
  const only = (scope) => ({ intro: criteria.intro, criteria: criteria.criteria.filter((c) => c.scope === scope) })
  /** @type {Pass[]} */
  const passes = files.map((f) => ({ kind: 'file', files: [f.file], diff: f.diff, criteria: only('file') }))
  passes.push({ kind: 'across', files: files.map((f) => f.file), diff, criteria: only('across') })
  return passes
}

/**
 * Several passes' findings as one list for selectFindings, which drops the repeats: the surer finding of two that are
 * the same comes first, so it is the one kept.
 * @param {unknown[][]} lists
 */
export function mergeFindings(lists) {
  const rank = (/** @type {any} */ f) => {
    const at = CONFIDENCES.indexOf(f?.confidence)
    return at < 0 ? 1 : at
  }
  return lists.flat().map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map(({ f }) => f)
}

/**
 * Where each finding goes: `high` and `medium` on their lines, `low` only in the one summary comment for a person.
 * @param {Finding[]} findings
 */
export function route(findings) {
  return {
    inline: findings.filter((f) => f.confidence !== 'low'),
    summary: findings.filter((f) => f.confidence === 'low'),
  }
}

/** @param {Finding[]} low */
export function summaryBody(low) {
  return [
    `**${SUMMARY_TITLE}**`,
    '',
    'The review is unsure of these, so they are listed here for a person rather than posted on their lines:',
    '',
    ...low.map((f) => `- \`${f.file}:${f.line}\` \`${f.rule}\` (${f.severity}): ${f.message}${f.suggestion ? ` Suggestion: ${f.suggestion}` : ''}`),
    '',
    `<!-- studio-review:summary ${low.map((f) => `${f.rule}@${f.file}:${f.line}`).join(' ')} -->`,
  ].join('\n')
}

/**
 * The `claude -p` command line. The prompt goes on stdin.
 * @param {string} schema the JSON schema's text
 * @param {{ model?: string, effort?: string }} [options]
 */
export function claudeArgs(schema, { model = MODEL, effort = EFFORT } = {}) {
  return [
    '-p',
    '--output-format', 'json',
    '--json-schema', schema,
    '--max-turns', String(MAX_TURNS),
    '--allowedTools', 'Read', 'Grep', 'Glob',
    '--permission-mode', 'dontAsk',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--model', model,
    '--effort', effort,
  ]
}

/**
 * Reads `claude -p --output-format json`. Only `structured_output` counts: when it is missing (a refusal, the turn
 * limit, an error) there are no findings, never ones read out of the free-text `result`.
 * @param {string} stdout
 * @returns {{ findings: unknown[] | null, cost: number | null, turns: number | null, error: string | null }}
 */
export function readOutput(stdout) {
  /** @type {any} */
  let out
  try {
    out = JSON.parse(stdout)
  } catch {
    return { findings: null, cost: null, turns: null, error: 'claude -p printed no JSON' }
  }
  const cost = typeof out.total_cost_usd === 'number' ? out.total_cost_usd : null
  const turns = typeof out.num_turns === 'number' ? out.num_turns : null
  const findings = out.structured_output?.findings
  if (!Array.isArray(findings)) {
    const why = out.subtype && out.subtype !== 'success' ? ` (${out.subtype})` : ''
    return { findings: null, cost, turns, error: `claude -p returned no structured_output${why}` }
  }
  return { findings, cost, turns, error: null }
}

/**
 * The comments the review posted earlier on this pull request, from GitHub's review comments. A comment's current
 * `line` is used when GitHub still places it; otherwise the line it was posted on.
 * @param {any[]} comments
 * @param {string} [bot] the account the review posts as
 * @returns {Posted[]}
 */
export function postedFrom(comments, bot = REVIEWER) {
  /** @type {Posted[]} */
  const posted = []
  for (const c of comments) {
    if (c.user?.login !== bot) continue // only the review's own comments: anyone else's marker counts for nothing
    const m = typeof c.body === 'string' ? c.body.match(MARKER) : null
    if (!m) continue
    const line = c.line ?? (m[2] ? Number(m[2]) : null) ?? c.original_line
    if (typeof line !== 'number') continue
    const message = c.body.replace(MARKER, '').trim().split('\n')[0]
    posted.push({ file: c.path, line, rule: m[1], message })
  }
  return posted
}

/**
 * The findings to post: each one's rule a criterion that is switched on, its fields as the schema says, and none the
 * same as one already posted (or one earlier in this list): same file, same rule, a line within NEAR.
 * @param {{ findings: unknown[], criteria: Criteria, posted: Posted[], log: (line: string) => void }} input
 * @returns {Finding[]}
 */
export function selectFindings({ findings, criteria, posted, log }) {
  const ids = new Map(criteria.criteria.map((c) => [c.id, c.enabled]))
  /** @type {Finding[]} */
  const keep = []
  /** @type {Posted[]} */
  const seen = [...posted]
  for (const raw of findings) {
    /** @type {any} */
    const f = raw
    const where = `${f?.file}:${f?.line}`
    if (!f || typeof f.file !== 'string' || !Number.isInteger(f.line) || f.line < 1 || typeof f.message !== 'string') {
      log(`dropped a finding at ${where}: not in the schema's shape`)
      continue
    }
    if (!ids.has(f.rule)) {
      log(`dropped ${where}: unknown rule ${JSON.stringify(f.rule)}`)
      continue
    }
    if (!ids.get(f.rule)) {
      log(`dropped ${where}: rule ${f.rule} is switched off`)
      continue
    }
    if (!SEVERITIES.includes(f.severity)) {
      log(`dropped ${where}: unknown severity ${JSON.stringify(f.severity)}`)
      continue
    }
    // From step 32 the schema asks for it; a finding recorded before then has none and counts as medium.
    const confidence = f.confidence === undefined ? 'medium' : f.confidence
    if (!CONFIDENCES.includes(confidence)) {
      log(`dropped ${where}: unknown confidence ${JSON.stringify(f.confidence)}`)
      continue
    }
    const same = seen.find((p) => p.file === f.file && p.rule === f.rule && Math.abs(p.line - f.line) <= NEAR)
    if (same) {
      log(`skipped ${where} [${f.rule}]: already posted at ${same.file}:${same.line}`)
      continue
    }
    keep.push({
      file: f.file,
      line: f.line,
      rule: f.rule,
      severity: f.severity,
      confidence,
      message: f.message,
      suggestion: typeof f.suggestion === 'string' ? f.suggestion : '',
    })
    seen.push({ file: f.file, line: f.line, rule: f.rule, message: f.message })
  }
  return keep
}

/** @param {Omit<Finding, 'confidence'>} f */
export function commentBody(f) {
  const suggestion = f.suggestion ? ['', `Suggestion: ${f.suggestion}`] : []
  return [`**${f.severity}** · \`${f.rule}\`: ${f.message}`, ...suggestion, '', `<!-- studio-review:${f.rule} line:${f.line} -->`].join('\n')
}

/**
 * Runs a command without blocking, so step 32's passes run at the same time.
 * @type {Run}
 */
export function runCommand(command, args, input) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    child.on('error', (error) => resolve({ status: null, stdout, stderr: String(error.message) }))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.on('error', () => {}) // a command that exits without reading its input
    child.stdin.end(input ?? '')
  })
}

/**
 * @param {{ argv?: string[], env?: Record<string, string | undefined>, log?: (line: string) => void,
 *   run?: Run, criteriaText?: string, schemaText?: string, report?: (findings: Finding[]) => void }} [options]
 * @returns {Promise<number>} the exit code
 */
export async function review({
  argv = [],
  env = process.env,
  log = (line) => console.log(line),
  run = runCommand,
  criteriaText,
  schemaText,
  report,
} = {}) {
  if (!env.ANTHROPIC_API_KEY) {
    log('review skipped: ANTHROPIC_API_KEY is not set (a repository secret, or your own key with --local)')
    return 0
  }
  const local = argv.includes('--local')
  const passes = argv.includes('--passes')
  const criteria = parseCriteria(criteriaText ?? readFileSync(CRITERIA_FILE, 'utf8'))
  const schema = schemaText ?? readFileSync(SCHEMA_FILE, 'utf8')

  /** @param {string} command @param {string[]} args @param {string} [input] */
  const must = async (command, args, input) => {
    const r = await run(command, args, input)
    if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim()}`)
    return r.stdout
  }

  let diff
  /** @type {Posted[]} */
  let posted = []
  let pr = null
  if (local) {
    const base = env.REVIEW_BASE || 'origin/main'
    diff = await must('git', ['diff', `${base}...HEAD`])
  } else {
    if (!env.GITHUB_EVENT_PATH || !env.GITHUB_REPOSITORY) {
      log('review: no pull request here (GITHUB_EVENT_PATH and GITHUB_REPOSITORY unset); use --local on your branch')
      return 1
    }
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    const p = event.pull_request
    pr = { repo: env.GITHUB_REPOSITORY, number: p.number, head: p.head.sha }
    diff = await must('git', ['diff', `${p.base.sha}...${p.head.sha}`])
    const lines = await must('gh', ['api', '--paginate', `repos/${pr.repo}/pulls/${pr.number}/comments`, '--jq', '.[]'])
    posted = postedFrom(lines.split('\n').filter(Boolean).map((l) => JSON.parse(l)), env.REVIEW_BOT || REVIEWER)
    log(`review: pull request #${pr.number}, ${posted.length} finding(s) already posted`)
  }
  if (!diff.trim()) {
    log('review: the diff is empty, nothing to review')
    return 0
  }

  const args = claudeArgs(schema, { model: env.REVIEW_MODEL || MODEL, effort: env.REVIEW_EFFORT || EFFORT })
  /** @type {unknown[]} */
  let raw
  if (passes) {
    const plan = planPasses({ diff, criteria })
    log(`review: ${plan.length} passes, ${plan.length - 1} a file and 1 across them, started together`)
    // Every pass starts before any is awaited: they run at the same time.
    const started = plan.map((pass) => run('claude', args, buildPrompt({ criteria: pass.criteria, diff: pass.diff, posted, pass })))
    const results = await Promise.all(started)
    const outs = results.map((r) => readOutput(r.stdout))
    let cost = 0
    let failedPass = false
    outs.forEach((out, i) => {
      const name = plan[i].kind === 'file' ? plan[i].files[0] : 'across the files'
      if (out.cost !== null) cost += out.cost
      log(`pass ${name}: ${out.cost === null ? 'cost unknown' : '$' + out.cost.toFixed(4)}, ${out.findings?.length ?? 0} finding(s)`)
      if (out.findings === null) {
        failedPass = true
        log(`review error in pass ${name}: ${out.error}${results[i].stderr.trim() ? `\n${results[i].stderr.trim()}` : ''}`)
      }
    })
    log(`review cost: $${cost.toFixed(4)} for ${plan.length} passes`)
    if (failedPass) {
      log('review error: a pass returned no findings; nothing posted')
      return 1
    }
    raw = mergeFindings(outs.map((o) => /** @type {unknown[]} */ (o.findings)))
  } else {
    const claude = await run('claude', args, buildPrompt({ criteria, diff, posted }))
    const out = readOutput(claude.stdout)
    log(`review cost: ${out.cost === null ? 'unknown' : '$' + out.cost.toFixed(4)}${out.turns === null ? '' : `, ${out.turns} turn(s)`}`)
    if (out.findings === null) {
      log(`review error: ${out.error}; nothing posted${claude.stderr.trim() ? `\n${claude.stderr.trim()}` : ''}`)
      return 1
    }
    raw = mergeFindings([out.findings]) // the surer of two repeats first, as with passes
  }

  const findings = selectFindings({ findings: raw, criteria, posted, log })
  log(`review: ${raw.length} finding(s) from Claude, ${findings.length} new`)
  report?.(findings) // the eval (scripts/review-eval.mjs) scores these
  const { inline, summary } = route(findings)
  if (local || !pr) {
    for (const f of inline) log(`${f.file}:${f.line} ${f.severity} [${f.rule}] ${f.message}\n  ${f.suggestion}`)
    if (summary.length) {
      log(`${SUMMARY_TITLE}:`)
      for (const f of summary) log(`  ${f.file}:${f.line} ${f.severity} [${f.rule}] ${f.message}\n    ${f.suggestion}`)
    }
    return 0
  }

  let failed = 0
  for (const f of inline) {
    const body = commentBody(f)
    const base = ['api', '-X', 'POST', `repos/${pr.repo}/pulls/${pr.number}/comments`, '-f', `body=${body}`,
      '-f', `commit_id=${pr.head}`, '-f', `path=${f.file}`]
    let r = await run('gh', [...base, '-F', `line=${f.line}`, '-f', 'side=RIGHT'])
    if (r.status !== 0) {
      log(`inline comment refused at ${f.file}:${f.line}, posting on the file: ${r.stderr.trim()}`)
      // GitHub takes an inline comment only on a line in the diff; otherwise the comment goes on the file.
      r = await run('gh', [...base, '-f', 'subject_type=file'])
    }
    if (r.status === 0) log(`posted ${f.file}:${f.line} [${f.rule}]`)
    else {
      failed++
      log(`could not post ${f.file}:${f.line} [${f.rule}]: ${r.stderr.trim()}`)
    }
  }
  if (summary.length) {
    // One comment on the pull request itself, never on a line: the unsure findings, for a person to look at.
    const r = await run('gh', ['api', '-X', 'POST', `repos/${pr.repo}/issues/${pr.number}/comments`, '-f', `body=${summaryBody(summary)}`])
    if (r.status === 0) log(`posted ${summary.length} low-confidence finding(s) in one summary comment`)
    else {
      failed++
      log(`could not post the summary comment: ${r.stderr.trim()}`)
    }
  }
  return failed ? 1 : 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  review({ argv: process.argv.slice(2) }).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`review error: ${error.message}`)
      process.exitCode = 1
    },
  )
}
