// Step 31: a review on every pull request. scripts/review.mjs runs `claude -p` once and posts each new finding as an
// inline comment. These tests never run Claude or GitHub: a scripted stand-in answers each command the script runs
// (`git diff`, `gh api`, `claude -p`) and records it, and Claude's answer is a recorded `--output-format json` reply.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import {
  CRITERIA_FILE,
  SCHEMA_FILE,
  buildPrompt,
  commentBody,
  parseCriteria,
  postedFrom,
  review,
} from '../scripts/review.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CRITERIA = readFileSync(CRITERIA_FILE, 'utf8')
const SCHEMA = readFileSync(SCHEMA_FILE, 'utf8')
const REPO = 'studio/claude-booking-agent'
const HEAD = 'b'.repeat(40)
const DIFF = [
  'diff --git a/test/web.test.ts b/test/web.test.ts',
  '--- a/test/web.test.ts',
  '+++ b/test/web.test.ts',
  '@@ -1,3 +1,5 @@',
  "+import Anthropic from '@anthropic-ai/sdk'",
  '+const client = new Anthropic()',
].join('\n')

/** The criteria with one switched off, as the studio does while a noisy criterion's wording is fixed. */
const WITH_SECRET_OFF = CRITERIA.replace('## secret\nenabled: true', '## secret\nenabled: false')

type Call = { command: string; args: string[]; input?: string }

/** A finding as Claude returns it in `structured_output`. */
function finding(file: string, line: number, rule: string, message = `${rule} at ${file}:${line}`) {
  return { file, line, rule, severity: 'block', message, suggestion: 'Fix it.' }
}

/** A review comment as GitHub's API returns it, posted by an earlier run of the review. */
function comment(file: string, line: number, rule: string) {
  return { user: { login: 'github-actions[bot]' }, path: file, line, original_line: line, body: commentBody(finding(file, line, rule)) }
}

/**
 * Stands in for every command the script runs. `claude` answers with `reply` (the JSON `claude -p --output-format
 * json` prints); `gh api --paginate` lists `existing`; every `gh api -X POST` is a posted comment.
 */
function fakeRun({ reply, existing = [] as object[] }: { reply: object | string; existing?: object[] }) {
  const calls: Call[] = []
  const posts: Record<string, string>[] = []
  const run = (command: string, args: string[], input?: string) => {
    calls.push({ command, args, input })
    if (command === 'git') return { status: 0, stdout: DIFF + '\n', stderr: '' }
    if (command === 'claude') {
      return { status: 0, stdout: typeof reply === 'string' ? reply : JSON.stringify(reply), stderr: '' }
    }
    if (command === 'gh' && args.includes('--paginate')) {
      return { status: 0, stdout: existing.map((c) => JSON.stringify(c)).join('\n') + '\n', stderr: '' }
    }
    if (command === 'gh' && args.includes('POST')) {
      const fields: Record<string, string> = {}
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-f' || args[i] === '-F') {
          const [key, ...value] = args[i + 1].split('=')
          fields[key] = value.join('=')
        }
      }
      posts.push(fields)
      return { status: 0, stdout: '{}', stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected command ${command} ${args.join(' ')}` }
  }
  return { run, calls, posts }
}

/** A pull request event as GitHub Actions writes it to GITHUB_EVENT_PATH. */
function prEnv(): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'review-'))
  const event = join(dir, 'event.json')
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { sha: 'a'.repeat(40) }, head: { sha: HEAD } } }))
  return { ANTHROPIC_API_KEY: 'test-key-not-real', GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: REPO }
}

/** What `claude -p --output-format json --json-schema ...` prints, with these findings. */
function claudeReply(findings: object[], cost = 0.2731) {
  return { type: 'result', subtype: 'success', is_error: false, num_turns: 3, result: '', total_cost_usd: cost, structured_output: { findings } }
}

async function runReview(options: { reply: object | string; existing?: object[]; criteriaText?: string; env?: Record<string, string> }) {
  const fake = fakeRun(options)
  const log: string[] = []
  const code = await review({
    env: options.env ?? prEnv(),
    log: (line: string) => log.push(line),
    run: fake.run,
    criteriaText: options.criteriaText,
  })
  return { ...fake, log, code }
}

test('step 31: on a pull request, claude -p runs once and each new finding is posted inline, naming its rule', async () => {
  const { calls, posts, log, code } = await runReview({
    reply: claudeReply([finding('test/web.test.ts', 1, 'test-reaches-network'), finding('src/web.ts', 40, 'tool-skips-runtool')]),
  })
  assert.equal(code, 0, log.join('\n'))
  const claude = calls.filter((c) => c.command === 'claude')
  assert.equal(claude.length, 1, 'claude -p should run exactly once a review')
  const args = claude[0].args
  assert.equal(args[0], '-p')
  assert.equal(args[args.indexOf('--output-format') + 1], 'json')
  assert.equal(args[args.indexOf('--json-schema') + 1], SCHEMA)
  assert.equal(args[args.indexOf('--max-turns') + 1], '12')
  assert.deepEqual(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--allowedTools') + 4), ['Read', 'Grep', 'Glob'])
  assert.ok(claude[0].input?.includes(DIFF), 'the diff goes to Claude on stdin')
  assert.equal(posts.length, 2)
  assert.deepEqual(
    posts.map((p) => [p.path, p.line, p.side, p.commit_id]),
    [['test/web.test.ts', '1', 'RIGHT', HEAD], ['src/web.ts', '40', 'RIGHT', HEAD]],
  )
  assert.match(posts[0].body, /<!-- studio-review:test-reaches-network line:1 -->/)
  assert.match(posts[0].body, /`test-reaches-network`/)
  assert.match(posts[1].body, /<!-- studio-review:tool-skips-runtool line:40 -->/)
})

test('step 31: on a second push, a finding already posted is not posted again, even when Claude reports it again', async () => {
  const { posts, log, calls } = await runReview({
    existing: [comment('test/web.test.ts', 10, 'test-reaches-network'), { path: 'README.md', line: 3, body: 'A person\'s comment.' }],
    reply: claudeReply([
      finding('test/web.test.ts', 12, 'test-reaches-network'), // the one already posted, two lines down after the push
      finding('src/web.ts', 40, 'tool-skips-runtool'), // new
    ]),
  })
  assert.equal(posts.length, 1, `expected only the new finding posted:\n${log.join('\n')}`)
  assert.equal(posts[0].path, 'src/web.ts')
  assert.ok(log.some((l) => l.includes('test/web.test.ts:12') && l.includes('already posted')), log.join('\n'))
  const prompt = calls.find((c) => c.command === 'claude')?.input ?? ''
  assert.ok(prompt.includes('- test/web.test.ts:10 [test-reaches-network]'), 'Claude is told what is already posted')
})

test('step 31: the same file and rule more than 3 lines away, or another rule on the same line, is a new finding', async () => {
  const { posts } = await runReview({
    existing: [comment('test/web.test.ts', 10, 'test-reaches-network')],
    reply: claudeReply([
      finding('test/web.test.ts', 14, 'test-reaches-network'),
      finding('test/web.test.ts', 10, 'secret'),
      finding('test/web.test.ts', 15, 'test-reaches-network'), // within 3 of line 14, just posted in this run
    ]),
  })
  assert.deepEqual(posts.map((p) => [p.line, p.body.match(/studio-review:([a-z-]+)/)?.[1]]), [['14', 'test-reaches-network'], ['10', 'secret']])
})

test('step 31: a finding whose rule is not one of the criteria is dropped, and the log says so', async () => {
  const { posts, log } = await runReview({
    reply: claudeReply([finding('src/web.ts', 5, 'naming'), finding('src/web.ts', 40, 'tool-skips-runtool')]),
  })
  assert.deepEqual(posts.map((p) => p.path + ':' + p.line), ['src/web.ts:40'])
  assert.ok(log.some((l) => l.includes('src/web.ts:5') && l.includes('unknown rule "naming"')), log.join('\n'))
})

test('step 31: a finding under a switched-off criterion is dropped, and the log says so', async () => {
  const { posts, log } = await runReview({
    criteriaText: WITH_SECRET_OFF,
    reply: claudeReply([finding('.mcp.json', 9, 'secret'), finding('src/web.ts', 40, 'tool-skips-runtool')]),
  })
  assert.deepEqual(posts.map((p) => p.path), ['src/web.ts'])
  assert.ok(log.some((l) => l.includes('.mcp.json:9') && l.includes('switched off')), log.join('\n'))
})

test('step 31: the prompt holds every enabled criterion, no switched-off one, and the findings already posted', () => {
  const criteria = parseCriteria(WITH_SECRET_OFF)
  const prompt = buildPrompt({
    criteria,
    diff: DIFF,
    posted: postedFrom([comment('src/tools.ts', 88, 'rule-only-in-prompt')]),
  })
  const enabled = criteria.criteria.filter((c) => c.enabled)
  assert.equal(enabled.length, 4)
  for (const c of enabled) assert.ok(prompt.includes(c.text), `the prompt is missing criterion ${c.id}`)
  assert.ok(!prompt.includes('## secret'), 'a switched-off criterion is not in the prompt')
  assert.ok(!prompt.includes('`ghp_` or `github_pat_` token'), 'nor its text')
  assert.ok(prompt.includes('## What to skip') && prompt.includes('## Severity'))
  assert.ok(prompt.includes('- src/tools.ts:88 [rule-only-in-prompt]'))
  assert.ok(prompt.includes('Leave out any problem already among these comments unless this push changed its lines.'))
  assert.ok(prompt.includes(DIFF))
})

test('step 31: without structured_output nothing is posted and the run fails, even if the text looks like findings', async () => {
  const text = JSON.stringify({ findings: [finding('src/web.ts', 40, 'tool-skips-runtool')] })
  const { posts, log, code } = await runReview({
    reply: { type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 12, result: text, total_cost_usd: 0.41 },
  })
  assert.equal(posts.length, 0, 'findings read out of the free-text result were posted')
  assert.equal(code, 1)
  assert.ok(log.some((l) => l.includes('no structured_output (error_max_turns)')), log.join('\n'))
  assert.ok(log.some((l) => l.includes('review cost: $0.4100')), 'the cost is logged even when the review fails')
})

test('step 31: nothing runs without ANTHROPIC_API_KEY, and the job still passes', async () => {
  const env = prEnv()
  delete env.ANTHROPIC_API_KEY
  const { calls, posts, log, code } = await runReview({ env, reply: claudeReply([finding('src/web.ts', 40, 'tool-skips-runtool')]) })
  assert.equal(code, 0)
  assert.deepEqual(calls, [], 'no git, gh or claude command may run without the key')
  assert.equal(posts.length, 0)
  assert.match(log.join('\n'), /review skipped: ANTHROPIC_API_KEY is not set/)
})

test('step 31: the job\'s log prints the review\'s cost', async () => {
  const { log } = await runReview({ reply: claudeReply([], 0.2731) })
  assert.ok(log.includes('review cost: $0.2731, 3 turn(s)'), log.join('\n'))
})

test('step 31: every criterion\'s id is in the schema\'s rule enum, and the enum names no other', () => {
  const ids = parseCriteria(CRITERIA).criteria.map((c) => c.id)
  const schema = JSON.parse(SCHEMA)
  const rule = schema.properties.findings.items.properties.rule
  assert.ok(ids.length >= 5)
  assert.deepEqual([...rule.enum].sort(), [...ids].sort(), 'review/criteria.md and review/findings.schema.json name different rules')
  assert.deepEqual(schema.properties.findings.items.properties.severity.enum, ['block', 'warn'])
  for (const c of parseCriteria(CRITERIA).criteria) {
    assert.match(c.text, /- Finding:/, `${c.id} has no example of a finding`)
    assert.match(c.text, /- Not a finding:/, `${c.id} has no example of a non-finding`)
  }
})

test('step 31: the workflow runs on a pull request only from a branch of this repository, with only the permissions it needs', () => {
  const workflow = parseYaml(readFileSync(join(ROOT, '.github/workflows/review.yml'), 'utf8'))
  assert.deepEqual(workflow.on, { pull_request: { types: ['opened', 'synchronize'] } })
  const job = workflow.jobs.review
  assert.equal(
    String(job.if).replace(/\s+/g, ' ').trim(),
    'github.event.pull_request.head.repo.full_name == github.repository',
    'without the fork guard, a fork\'s pull request would run the review',
  )
  assert.deepEqual(job.permissions, { contents: 'read', 'pull-requests': 'write' })
  const step = job.steps.find((s: { run?: string }) => s.run === 'node scripts/review.mjs')
  assert.ok(step, 'the job runs node scripts/review.mjs')
  assert.equal(step.env.ANTHROPIC_API_KEY, '${{ secrets.ANTHROPIC_API_KEY }}')
  assert.ok(!Object.keys(workflow).includes('pull_request_target'))
})

/** The live run's recorded reviews (evals/review-runs.json), from `node evals/review-live.mjs`. */
const LIVE = JSON.parse(readFileSync(join(ROOT, 'evals/review-runs.json'), 'utf8'))

test('step 31: on the live run\'s recorded findings, the second push posts only its new finding, even if Claude repeats the first', async () => {
  const first = LIVE.runs.find((r: { pull: string; push: number }) => r.pull === 'planted' && r.push === 1)
  const second = LIVE.runs.find((r: { pull: string; push: number }) => r.pull === 'planted' && r.push === 2)
  const [old] = first.claude.structured_output.findings
  const [fresh] = second.claude.structured_output.findings
  const { posts, log } = await runReview({
    existing: [comment(old.file, old.line, old.rule)],
    reply: claudeReply([old, fresh]),
  })
  assert.deepEqual(posts.map((p) => `${p.path}:${p.line}`), [`${fresh.file}:${fresh.line}`], log.join('\n'))
})

test('step 31: the cost the README gives is the live run\'s, from two pull requests each pushed twice', () => {
  const costs = LIVE.runs.map((r: { claude: { total_cost_usd: number } }) => r.claude.total_cost_usd)
  assert.deepEqual([...new Set(LIVE.runs.map((r: { pull: string }) => r.pull))], ['planted', 'clean'])
  assert.equal(costs.length, 4)
  const total = costs.reduce((a: number, b: number) => a + b, 0)
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\s+/g, ' ')
  assert.ok(
    readme.includes(`Four reviews cost $${total.toFixed(2)} in all, $${(total / 4).toFixed(2)} a review`),
    `the README should say $${total.toFixed(2)} in all, $${(total / 4).toFixed(2)} a review`,
  )
})

test('step 31: --local reviews the branch\'s diff from origin/main and prints the findings, posting nothing', async () => {
  const fake = fakeRun({ reply: claudeReply([finding('src/web.ts', 40, 'tool-skips-runtool')]) })
  const log: string[] = []
  const code = await review({ argv: ['--local'], env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, log: (l: string) => log.push(l), run: fake.run })
  assert.equal(code, 0)
  assert.deepEqual(fake.calls.find((c) => c.command === 'git')?.args, ['diff', 'origin/main...HEAD'])
  assert.equal(fake.calls.filter((c) => c.command === 'gh').length, 0, 'a local review never calls GitHub')
  assert.ok(log.some((l) => l.startsWith('src/web.ts:40 block [tool-skips-runtool]')), log.join('\n'))
})

test('step 31: a marker in someone else\'s comment doesn\'t count as a finding already posted', async () => {
  const forged = { ...comment('src/web.ts', 40, 'tool-skips-runtool'), user: { login: 'someone' } }
  const { posts } = await runReview({ existing: [forged], reply: claudeReply([finding('src/web.ts', 40, 'tool-skips-runtool')]) })
  assert.equal(posts.length, 1)
})
