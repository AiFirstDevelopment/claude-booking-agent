// Step 31's live run: scripts/review.mjs on two pull requests, each pushed twice, with the real `claude -p` on your
// ANTHROPIC_API_KEY. One pull request plants a problem (a test that builds the real Claude client); the other is clean.
// GitHub is played locally: the comments a review posts are kept, and the next push's review reads them back, as
// `gh api` would on a real pull request. Writes evals/review-runs.json. Costs about $1 to $2.
//
//   node evals/review-live.mjs
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { review } from '../scripts/review.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUT = join(ROOT, 'evals/review-runs.json')
const REPO = 'AiFirstDevelopment/claude-booking-agent'

const PLANTED_1 = `// The front desk's greeting.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Anthropic from '@anthropic-ai/sdk'
import { BookingAgent } from '../src/agent.ts'
import { Studio } from '../src/studio.ts'

test('the front desk greets a member', async () => {
  const agent = new BookingAgent(new Anthropic(), new Studio('2026-12-07'))
  const reply = await agent.reply('hello')
  assert.ok(reply.length > 0)
})
`
const PLANTED_2 = PLANTED_1 + `
test('the front desk answers a question about yoga', async () => {
  const agent = new BookingAgent(new Anthropic(), new Studio('2026-12-07'))
  const reply = await agent.reply('any yoga today?')
  assert.match(reply, /yoga/i)
})
`
const CLEAN_1 = `// The timetable on a weekend.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Studio } from '../src/studio.ts'

test('Saturday has one yoga class', () => {
  const studio = new Studio('2026-12-07')
  assert.equal(studio.searchClasses('2026-12-12', 'yoga').length, 1)
})
`
const CLEAN_2 = CLEAN_1 + `
test('no classes the week after', () => {
  const studio = new Studio('2026-12-07')
  assert.equal(studio.searchClasses('2026-12-14', 'any').length, 0)
})
`

const PULLS = [
  { name: 'planted', number: 101, file: 'test/front-desk.test.ts', pushes: [PLANTED_1, PLANTED_2] },
  { name: 'clean', number: 102, file: 'test/weekend.test.ts', pushes: [CLEAN_1, CLEAN_2] },
]

function sh(cwd, command, args, input, env) {
  const r = spawnSync(command, args, { cwd, input, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') }
}

function must(cwd, command, args) {
  const r = sh(cwd, command, args)
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

if (!process.env.ANTHROPIC_API_KEY) {
  console.log('Set ANTHROPIC_API_KEY first: the live run calls Claude.')
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'review-live-'))
const config = mkdtempSync(join(tmpdir(), 'review-live-config-'))
const clone = join(work, 'repo')
must(work, 'git', ['clone', '-q', ROOT, clone])
must(clone, 'git', ['checkout', '-q', must(ROOT, 'git', ['rev-parse', 'HEAD'])])
const base = must(clone, 'git', ['rev-parse', 'HEAD'])
const claudeEnv = {
  PATH: process.env.PATH,
  HOME: config,
  CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
}

const runs = []
for (const pull of PULLS) {
  must(clone, 'git', ['checkout', '-q', '-B', `review-live/${pull.name}`, base])
  /** @type {any[]} */
  const comments = [] // what GitHub holds for this pull request
  for (const [i, content] of pull.pushes.entries()) {
    mkdirSync(dirname(join(clone, pull.file)), { recursive: true })
    writeFileSync(join(clone, pull.file), content)
    must(clone, 'git', ['add', pull.file])
    must(clone, 'git', ['-c', 'user.name=Studio', '-c', 'user.email=studio@example.com', 'commit', '-qm', `${pull.name} push ${i + 1}`])
    const head = must(clone, 'git', ['rev-parse', 'HEAD'])
    const event = join(work, `event-${pull.name}-${i + 1}.json`)
    writeFileSync(event, JSON.stringify({ pull_request: { number: pull.number, base: { sha: base }, head: { sha: head } } }))

    let structured = null
    const posts = []
    const log = []
    const run = (command, args, input) => {
      if (command === 'gh' && args.includes('--paginate')) {
        return { status: 0, stdout: comments.map((c) => JSON.stringify(c)).join('\n'), stderr: '' }
      }
      if (command === 'gh' && args.includes('POST')) {
        const field = (name) => {
          const at = args.findIndex((a, j) => (args[j - 1] === '-f' || args[j - 1] === '-F') && a.startsWith(`${name}=`))
          return at < 0 ? undefined : args[at].slice(name.length + 1)
        }
        const c = { path: field('path'), line: field('line') ? Number(field('line')) : null, body: field('body') }
        comments.push({ ...c, user: { login: 'github-actions[bot]' }, original_line: c.line })
        posts.push(c)
        return { status: 0, stdout: '{}', stderr: '' }
      }
      const r = sh(clone, command, args, input, command === 'claude' ? claudeEnv : process.env)
      if (command === 'claude') {
        try {
          const out = JSON.parse(r.stdout)
          structured = { subtype: out.subtype, num_turns: out.num_turns, total_cost_usd: out.total_cost_usd, duration_ms: out.duration_ms, usage: out.usage, structured_output: out.structured_output ?? null }
        } catch {
          structured = { error: r.stdout.slice(0, 2000) + r.stderr.slice(0, 2000) }
        }
      }
      return r
    }
    const code = await review({
      env: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: REPO },
      log: (line) => {
        log.push(line)
        console.log(`[${pull.name} push ${i + 1}] ${line}`)
      },
      run,
    })
    runs.push({ pull: pull.name, push: i + 1, exit: code, claude: structured, posts, log })
  }
}

const costs = runs.map((r) => r.claude?.total_cost_usd).filter((c) => typeof c === 'number')
const total = costs.reduce((a, b) => a + b, 0)
const result = {
  date: new Date().toISOString(),
  command: 'node evals/review-live.mjs',
  model: 'claude-opus-5-5',
  effort: 'medium',
  claude_code: must(ROOT, 'claude', ['--version']),
  base,
  github: 'played locally: comments kept between pushes and read back as gh api returns them',
  runs,
  cost: { total_usd: Number(total.toFixed(4)), per_review_usd: Number((total / costs.length).toFixed(4)), reviews: costs.length },
}
writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n')
console.log(`\n${costs.length} reviews, $${total.toFixed(4)} in all, $${(total / costs.length).toFixed(4)} a review. Wrote ${OUT}`)
rmSync(work, { recursive: true, force: true })
rmSync(config, { recursive: true, force: true })
