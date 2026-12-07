// @ts-check
// Step 31: a review on every pull request. Claude Code runs once, non-interactively (`claude -p`), against the
// studio's review criteria (review/criteria.md), and answers in a JSON schema (review/findings.schema.json). The code
// then checks every finding: its rule must be a criterion that is switched on, and a finding already posted on the
// pull request (same file and rule, a line within 3) is never posted again, whatever Claude says. Each one left is
// posted as an inline review comment with `gh api`, and the run's cost is printed.
//
//   node scripts/review.mjs           in GitHub Actions, on a pull request (.github/workflows/review.yml)
//   node scripts/review.mjs --local   on your own branch: reviews its diff from origin/main and prints the findings
//
// Without ANTHROPIC_API_KEY it does nothing and exits 0.
import { spawnSync } from 'node:child_process'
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
/** The account a workflow's GITHUB_TOKEN posts as. */
export const REVIEWER = 'github-actions[bot]'
const MARKER = /<!-- studio-review:([a-z0-9-]+)(?: line:(\d+))? -->/

/**
 * @typedef {{ id: string, enabled: boolean, text: string }} Criterion
 * @typedef {{ intro: string, criteria: Criterion[] }} Criteria
 * @typedef {{ file: string, line: number, rule: string, severity: string, message: string, suggestion: string }} Finding
 * @typedef {{ file: string, line: number, rule: string, message: string }} Posted
 * @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult
 * @typedef {(command: string, args: string[], input?: string) => RunResult} Run
 */

/**
 * The criteria file: everything before the first criterion (what to skip, the severities) and one `## <id>` section
 * a criterion, each with an `enabled: true|false` line under its heading.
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
    if (m) criteria.push({ id: m[1], enabled: m[2] === 'true', text: section.trim() })
    else if (criteria.length === 0) intro.push(section)
    else throw new Error(`review/criteria.md: a section after the criteria isn't a criterion: ${section.split('\n')[0]}`)
  }
  return { intro: intro.join('').trim(), criteria }
}

/**
 * What Claude is asked: the enabled criteria only, the findings already posted, and the diff.
 * @param {{ criteria: Criteria, diff: string, posted: Posted[] }} input
 */
export function buildPrompt({ criteria, diff, posted }) {
  const enabled = criteria.criteria.filter((c) => c.enabled)
  const already = posted.length
    ? posted.map((p) => `- ${p.file}:${p.line} [${p.rule}] ${p.message}`).join('\n')
    : '(none yet)'
  return [
    'Review this pull request on the studio\'s booking agent. Report only the problems the criteria below describe,',
    'each as one finding in the JSON schema you were given, with `rule` set to its criterion\'s id. Skip everything',
    'the criteria say to skip. If there is nothing to report, return an empty `findings` list.',
    '',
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
      message: f.message,
      suggestion: typeof f.suggestion === 'string' ? f.suggestion : '',
    })
    seen.push({ file: f.file, line: f.line, rule: f.rule, message: f.message })
  }
  return keep
}

/** @param {Finding} f */
export function commentBody(f) {
  const suggestion = f.suggestion ? ['', `Suggestion: ${f.suggestion}`] : []
  return [`**${f.severity}** · \`${f.rule}\`: ${f.message}`, ...suggestion, '', `<!-- studio-review:${f.rule} line:${f.line} -->`].join('\n')
}

/** @type {Run} */
function runCommand(command, args, input) {
  const r = spawnSync(command, args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) return { status: null, stdout: '', stderr: String(r.error.message) }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/**
 * @param {{ argv?: string[], env?: Record<string, string | undefined>, log?: (line: string) => void,
 *   run?: Run, criteriaText?: string, schemaText?: string }} [options]
 * @returns {Promise<number>} the exit code
 */
export async function review({
  argv = [],
  env = process.env,
  log = (line) => console.log(line),
  run = runCommand,
  criteriaText,
  schemaText,
} = {}) {
  if (!env.ANTHROPIC_API_KEY) {
    log('review skipped: ANTHROPIC_API_KEY is not set (a repository secret, or your own key with --local)')
    return 0
  }
  const local = argv.includes('--local')
  const criteria = parseCriteria(criteriaText ?? readFileSync(CRITERIA_FILE, 'utf8'))
  const schema = schemaText ?? readFileSync(SCHEMA_FILE, 'utf8')

  /** @param {string} command @param {string[]} args @param {string} [input] */
  const must = (command, args, input) => {
    const r = run(command, args, input)
    if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim()}`)
    return r.stdout
  }

  let diff
  /** @type {Posted[]} */
  let posted = []
  let pr = null
  if (local) {
    const base = env.REVIEW_BASE || 'origin/main'
    diff = must('git', ['diff', `${base}...HEAD`])
  } else {
    if (!env.GITHUB_EVENT_PATH || !env.GITHUB_REPOSITORY) {
      log('review: no pull request here (GITHUB_EVENT_PATH and GITHUB_REPOSITORY unset); use --local on your branch')
      return 1
    }
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    const p = event.pull_request
    pr = { repo: env.GITHUB_REPOSITORY, number: p.number, head: p.head.sha }
    diff = must('git', ['diff', `${p.base.sha}...${p.head.sha}`])
    const lines = must('gh', ['api', '--paginate', `repos/${pr.repo}/pulls/${pr.number}/comments`, '--jq', '.[]'])
    posted = postedFrom(lines.split('\n').filter(Boolean).map((l) => JSON.parse(l)), env.REVIEW_BOT || REVIEWER)
    log(`review: pull request #${pr.number}, ${posted.length} finding(s) already posted`)
  }
  if (!diff.trim()) {
    log('review: the diff is empty, nothing to review')
    return 0
  }

  const prompt = buildPrompt({ criteria, diff, posted })
  const claude = run('claude', claudeArgs(schema, { model: env.REVIEW_MODEL || MODEL, effort: env.REVIEW_EFFORT || EFFORT }), prompt)
  const out = readOutput(claude.stdout)
  log(`review cost: ${out.cost === null ? 'unknown' : '$' + out.cost.toFixed(4)}${out.turns === null ? '' : `, ${out.turns} turn(s)`}`)
  if (out.findings === null) {
    log(`review error: ${out.error}; nothing posted${claude.stderr.trim() ? `\n${claude.stderr.trim()}` : ''}`)
    return 1
  }

  const findings = selectFindings({ findings: out.findings, criteria, posted, log })
  log(`review: ${out.findings.length} finding(s) from Claude, ${findings.length} new`)
  if (local || !pr) {
    for (const f of findings) log(`${f.file}:${f.line} ${f.severity} [${f.rule}] ${f.message}\n  ${f.suggestion}`)
    return 0
  }

  let failed = 0
  for (const f of findings) {
    const body = commentBody(f)
    const base = ['api', '-X', 'POST', `repos/${pr.repo}/pulls/${pr.number}/comments`, '-f', `body=${body}`,
      '-f', `commit_id=${pr.head}`, '-f', `path=${f.file}`]
    let r = run('gh', [...base, '-F', `line=${f.line}`, '-f', 'side=RIGHT'])
    if (r.status !== 0) {
      log(`inline comment refused at ${f.file}:${f.line}, posting on the file: ${r.stderr.trim()}`)
      // GitHub takes an inline comment only on a line in the diff; otherwise the comment goes on the file.
      r = run('gh', [...base, '-f', 'subject_type=file'])
    }
    if (r.status === 0) log(`posted ${f.file}:${f.line} [${f.rule}]`)
    else {
      failed++
      log(`could not post ${f.file}:${f.line} [${f.rule}]: ${r.stderr.trim()}`)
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
