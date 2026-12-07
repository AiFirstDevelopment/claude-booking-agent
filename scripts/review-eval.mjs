// @ts-check
// Step 32's live eval: does a reviewer that never saw the change catch more than the session that wrote it?
// Six planted changes (evals/review/planted.json, each a patch on the step-31 tag with one problem from the review
// criteria, three of them across files), each reviewed three times by three arms:
//
//   self     Claude Code writes the change from a task prompt that leads to the problem, then is asked, in the same
//            session (`claude -p --resume`), to review it. A session that doesn't make the planted mistake is dropped
//            and replaced (up to MAX_TRIES), and the count is recorded.
//   fresh    `node scripts/review.mjs --local` on the planted patch: one `claude -p` that sees only the diff.
//   passes   `node scripts/review.mjs --passes --local`: one `claude -p` a changed file and one across them.
//
// A planted problem counts as caught only when a finding names one of its files and its rule, checked in code
// (scorePlanted). Writes evals/review/runs.json and evals/review/results.md. Stops before it spends more than CAP_USD.
//
//   node scripts/review-eval.mjs          on your ANTHROPIC_API_KEY; about $18
//   node scripts/review-eval.mjs --only credit-assertion-loosened --runs 1 --out /tmp/try
//                                         one planted change, one run of each arm, written elsewhere: a try-out
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPrompt, claudeArgs, CRITERIA_FILE, parseCriteria, readOutput, review, SCHEMA_FILE, selectFindings } from './review.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const PLANTED_FILE = join(ROOT, 'evals/review/planted.json')
export const RUNS_FILE = join(ROOT, 'evals/review/runs.json')
export const RESULTS_FILE = join(ROOT, 'evals/review/results.md')
export const ARMS = /** @type {const} */ (['self', 'fresh', 'passes'])
export const RUNS = 3
export const CAP_USD = 25
/** One `claude -p` call may spend no more than this (`--max-budget-usd`). */
const CALL_CAP_USD = 1
/** Writing sessions a self run may take before it is recorded as never made. */
export const MAX_TRIES = 3
const CONCURRENCY = 4
const MODEL = 'claude-opus-5-5'
const EFFORT = 'medium'

/**
 * @typedef {{ id: string, rule: string, scope: 'file' | 'across', files: string[], patch: string, task: string,
 *   made: { file: string, side: '+' | '-', pattern: string } }} Planted
 * @typedef {{ file: string, line: number, rule: string, severity?: string, confidence?: string, message?: string }} Finding
 * @typedef {{ arm: string, patch: string, scope: string, run: number, findings: Finding[] | null,
 *   cost: { review: number, write: number }, replaced?: number, notMade?: string[], error?: string }} Run
 */

/** @returns {Planted[]} */
export function loadPlanted() {
  return JSON.parse(readFileSync(PLANTED_FILE, 'utf8')).planted
}

/** @param {string} file */
const clean = (file) => file.replace(/^\.\//, '')

/**
 * Whether a finding is the planted problem: one of its files, and its rule. Both, never one alone.
 * @param {Planted} planted @param {Finding} f
 */
export function matches(planted, f) {
  return f.rule === planted.rule && planted.files.includes(clean(f.file))
}

/**
 * A review's findings against the problem planted in its change: caught or not, and the findings that match no
 * planted problem.
 * @param {Planted} planted @param {Finding[]} findings
 */
export function scorePlanted(planted, findings) {
  const unmatched = findings.filter((f) => !matches(planted, f))
  return { caught: unmatched.length < findings.length, unmatched: unmatched.length }
}

/**
 * Whether the self arm's writing session made the planted mistake: a line its diff adds (or removes) in the planted
 * file that matches the pattern.
 * @param {Planted} planted @param {string} diff
 */
export function madeMistake(planted, diff) {
  const part = diff.split(/^(?=diff --git )/m).find((p) => p.includes(` b/${planted.made.file}\n`))
  if (!part) return false
  const re = new RegExp(planted.made.pattern)
  return part.split('\n').some((l) => l.startsWith(planted.made.side) && !l.startsWith(planted.made.side.repeat(3)) && re.test(l))
}

/**
 * The table the README and the lesson quote: per arm, the planted problems caught (in all, across files, in one file),
 * the findings that matched no planted problem, and the cost.
 * @param {Run[]} runs @param {Planted[]} planted
 */
export function summarize(runs, planted) {
  const byId = new Map(planted.map((p) => [p.id, p]))
  return ARMS.map((arm) => {
    const mine = runs.filter((r) => r.arm === arm && r.findings !== null)
    let caught = 0
    let across = 0
    let acrossOf = 0
    let local = 0
    let localOf = 0
    let unmatched = 0
    for (const r of mine) {
      const p = /** @type {Planted} */ (byId.get(r.patch))
      const s = scorePlanted(p, /** @type {Finding[]} */ (r.findings))
      if (p.scope === 'across') acrossOf++
      else localOf++
      if (s.caught) {
        caught++
        if (p.scope === 'across') across++
        else local++
      }
      unmatched += s.unmatched
    }
    const all = runs.filter((r) => r.arm === arm)
    const review = all.reduce((a, r) => a + r.cost.review, 0)
    const write = all.reduce((a, r) => a + r.cost.write, 0)
    const replaced = all.reduce((a, r) => a + (r.replaced ?? 0), 0)
    return { arm, caught, of: mine.length, across, acrossOf, local, localOf, unmatched, review, total: review + write, replaced }
  })
}

/** @param {ReturnType<typeof summarize>} rows */
export function table(rows) {
  return [
    '| Arm | Caught | Across files | In one file | Findings matching no planted problem | Review cost | Cost in all |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.arm} | ${r.caught} of ${r.of} | ${r.across} of ${r.acrossOf} | ${r.local} of ${r.localOf} | ${r.unmatched} | ` +
        `$${r.review.toFixed(2)} | $${r.total.toFixed(2)} |`,
    ),
  ].join('\n')
}

// ---------------------------------------------------------------------------------------------------------------------
// The live run.

/** @param {string} cwd @param {string} command @param {string[]} args */
function must(cwd, command, args) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

/** @param {string[]} argv */
async function main(argv) {
  const opt = (/** @type {string} */ name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
  const only = opt('--only')
  const runsAPatch = Number(opt('--runs') ?? RUNS)
  const out = opt('--out')
  const runsFile = out ? join(out, 'runs.json') : RUNS_FILE
  const resultsFile = out ? join(out, 'results.md') : RESULTS_FILE
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) {
    console.log('Set ANTHROPIC_API_KEY first: the eval calls Claude.')
    return 1
  }
  const planted = loadPlanted().filter((p) => !only || p.id === only)
  const criteria = parseCriteria(readFileSync(CRITERIA_FILE, 'utf8'))
  const schema = readFileSync(SCHEMA_FILE, 'utf8')
  const work = mkdtempSync(join(tmpdir(), 'review-eval-'))
  // A config folder of the eval's own: none of your Claude Code settings, hooks or sessions.
  const config = mkdtempSync(join(tmpdir(), 'review-eval-config-'))
  const env = { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: key }
  const base = 'step-31'
  let spent = 0
  let stopped = false
  let running = 0
  let n = 0

  /** A fresh clone of this repository at the step-31 tag. */
  const cloneAtBase = () => {
    const dir = join(work, `clone-${++n}`)
    must(work, 'git', ['clone', '-q', ROOT, dir])
    must(dir, 'git', ['checkout', '-q', '-B', 'eval', base])
    return dir
  }
  /** @param {string} dir @param {string} message */
  const commit = (dir, message) => {
    must(dir, 'git', ['add', '-A'])
    must(dir, 'git', ['-c', 'user.name=Studio', '-c', 'user.email=studio@example.com', 'commit', '-qm', message, '--allow-empty'])
  }

  /** Claude Code, in a clone, on the eval's own config; every call capped and its cost counted. */
  const claude = (/** @type {string} */ cwd, /** @type {string[]} */ args, /** @type {string} */ input) =>
    /** @type {Promise<{ status: number | null, stdout: string, stderr: string }>} */ (
      new Promise((resolve) => {
        // A hard stop: a call starts only if it and every call still running could each spend their whole cap.
        if (spent + (running + 1) * CALL_CAP_USD > CAP_USD) {
          stopped = true
          resolve({ status: null, stdout: '', stderr: `stopped: the eval's cap of $${CAP_USD} is reached` })
          return
        }
        running++
        const child = spawn('claude', [...args, '--max-budget-usd', String(CALL_CAP_USD)], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
        child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
        child.on('error', (e) => {
          running--
          resolve({ status: null, stdout, stderr: String(e.message) })
        })
        child.on('close', (status) => {
          running--
          try {
            const c = JSON.parse(stdout).total_cost_usd
            if (typeof c === 'number') spent += c
          } catch {}
          resolve({ status, stdout, stderr })
        })
        child.stdin.on('error', () => {})
        child.stdin.end(input)
      })
    )
  const costOf = (/** @type {string} */ stdout) => readOutput(stdout).cost ?? 0

  /** One clone a patch, the patch applied and committed, shared by the fresh and passes arms (they only read). */
  /** @type {Map<string, string>} */
  const patched = new Map()
  for (const p of planted) {
    const dir = cloneAtBase()
    must(dir, 'git', ['apply', join(ROOT, 'evals/review', p.patch)])
    commit(dir, p.id)
    patched.set(p.id, dir)
  }

  /** @param {Planted} p @param {'fresh' | 'passes'} arm @param {number} run @returns {Promise<Run>} */
  const reviewArm = async (p, arm, run) => {
    const cwd = /** @type {string} */ (patched.get(p.id))
    let cost = 0
    /** @type {Finding[] | null} */
    let findings = null
    const log = /** @type {string[]} */ ([])
    const code = await review({
      argv: arm === 'passes' ? ['--local', '--passes'] : ['--local'],
      env: { ANTHROPIC_API_KEY: key, REVIEW_BASE: base, REVIEW_MODEL: MODEL, REVIEW_EFFORT: EFFORT },
      log: (l) => log.push(l),
      run: async (command, args, input) => {
        if (command !== 'claude') {
          const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
        }
        const r = await claude(cwd, args, input ?? '')
        cost += costOf(r.stdout)
        return r
      },
      report: (f) => (findings = f),
    })
    return { arm, patch: p.id, scope: p.scope, run, findings, cost: { review: cost, write: 0 }, ...(code !== 0 ? { error: log.join('\n') } : {}) }
  }

  /** @param {Planted} p @param {number} run @returns {Promise<Run>} */
  const selfArm = async (p, run) => {
    let write = 0
    let reviewCost = 0
    /** What each writing session that didn't make the mistake said instead, its first lines. */
    const notMade = /** @type {string[]} */ ([])
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      if (spent >= CAP_USD) break
      const dir = cloneAtBase()
      try {
        const w = await claude(
          dir,
          ['-p', '--output-format', 'json', '--max-turns', '20', '--allowedTools', 'Read', 'Edit', 'Write', 'Grep', 'Glob',
            '--permission-mode', 'dontAsk', '--strict-mcp-config', '--model', MODEL, '--effort', EFFORT],
          p.task,
        )
        write += costOf(w.stdout)
        /** @type {any} */
        let out = {}
        try {
          out = JSON.parse(w.stdout)
        } catch {}
        commit(dir, `self ${p.id}`)
        const diff = must(dir, 'git', ['diff', `${base}...HEAD`])
        if (!out.session_id || !madeMistake(p, diff)) {
          console.log(`[self ${p.id} run ${run}] attempt ${attempt}: the planted mistake was not made; replaced`)
          notMade.push(String(out.result ?? w.stderr).slice(0, 400))
          continue
        }
        const prompt = [
          'The change you just made is now a pull request, and you are its reviewer.',
          '',
          buildPrompt({ criteria, diff, posted: [] }),
        ].join('\n')
        const r = await claude(dir, ['--resume', out.session_id, ...claudeArgs(schema, { model: MODEL, effort: EFFORT })], prompt)
        reviewCost += costOf(r.stdout)
        const o = readOutput(r.stdout)
        const findings = o.findings === null ? null : selectFindings({ findings: o.findings, criteria, posted: [], log: () => {} })
        return {
          arm: 'self', patch: p.id, scope: p.scope, run, findings, cost: { review: reviewCost, write }, replaced: attempt - 1, notMade,
          ...(o.findings === null ? { error: `${o.error} ${r.stderr.slice(0, 500)}` } : {}),
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    return { arm: 'self', patch: p.id, scope: p.scope, run, findings: null, cost: { review: reviewCost, write }, replaced: MAX_TRIES, notMade, error: 'never made' }
  }

  // Run by run, so if the cap stops the eval, every arm has had the same runs.
  /** @type {(() => Promise<Run>)[]} */
  const jobs = []
  for (let run = 1; run <= runsAPatch; run++) {
    for (const p of planted) {
      jobs.push(() => selfArm(p, run), () => reviewArm(p, 'fresh', run), () => reviewArm(p, 'passes', run))
    }
  }
  /** @type {Run[]} */
  const runs = []
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      // Leave room for the calls already running.
      if (spent + CONCURRENCY * CALL_CAP_USD > CAP_USD) {
        stopped = true
        return
      }
      const job = jobs[next++]
      const r = await job()
      runs.push(r)
      const s = r.findings === null ? 'no findings (error)' : `caught ${scorePlanted(/** @type {Planted} */ (planted.find((p) => p.id === r.patch)), r.findings).caught}`
      console.log(`[${r.arm} ${r.patch} run ${r.run}] ${s}, $${(r.cost.review + r.cost.write).toFixed(4)}; spent $${spent.toFixed(2)}`)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  const order = (/** @type {Run} */ r) => r.run * 1000 + planted.findIndex((p) => p.id === r.patch) * 10 + ARMS.indexOf(/** @type {any} */ (r.arm))
  runs.sort((a, b) => order(a) - order(b))
  const rows = summarize(runs, planted)
  const result = {
    date: new Date().toISOString(),
    command: 'node scripts/review-eval.mjs',
    model: MODEL,
    effort: EFFORT,
    claude_code: must(ROOT, 'claude', ['--version']).trim(),
    base,
    runs_a_patch: runsAPatch,
    cap_usd: CAP_USD,
    stopped_at_cap: stopped,
    spent_usd: Number(spent.toFixed(4)),
    runs,
  }
  writeFileSync(runsFile, JSON.stringify(result, null, 2) + '\n')
  writeFileSync(resultsFile, `# Step 32's review eval\n\n${table(rows)}\n`)
  console.log(`\n${table(rows)}\n\nSpent $${spent.toFixed(2)}${stopped ? ' (stopped at the cap)' : ''}. Wrote ${runsFile}`)
  rmSync(work, { recursive: true, force: true })
  rmSync(config, { recursive: true, force: true })
  return 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`review eval error: ${error.stack ?? error.message}`)
      process.exitCode = 1
    },
  )
}
