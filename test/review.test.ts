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

// Step 32: a second reviewer that never saw the change. `--passes` runs one `claude -p` a changed file and one across
// them, started together; each finding carries `confidence`, and a `low` one goes only into one summary comment.
import { CONFIDENCES, SUMMARY_TITLE, planPasses, splitDiff } from '../scripts/review.mjs'
import { loadPlanted, matches, madeMistake, scorePlanted, summarize, table, RUNS_FILE, RESULTS_FILE } from '../scripts/review-eval.mjs'
import { execFileSync } from 'node:child_process'

/** One file's part of a diff, adding the given lines. */
function fileDiff(file: string, ...added: string[]) {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,1 +1,${added.length + 1} @@`, ...added.map((l) => `+${l}`)].join('\n')
}
const THREE = [
  fileDiff('src/tools.ts', 'export function rebook(studio: Studio, m: string, c: string) {', '  return studio.bookClass(m, c)', '}'),
  fileDiff('src/web.ts', "import { rebook } from './tools.ts'"),
  fileDiff('test/studio.test.ts', '  assert.ok(ana.credits <= 5)'),
].join('\n')

/**
 * Stands in for the commands a --passes review runs. Each `claude -p` answers after a short wait, and records how many
 * had started when it answered, so a test can see whether they ran at the same time. `reply` picks the answer from
 * the prompt.
 */
function passesRun({ diff, reply }: { diff: string; reply: (prompt: string) => object | string }) {
  const calls: Call[] = []
  const posts: Record<string, string>[] = []
  const paths: string[] = []
  let started = 0
  const startedWhenAnswered: number[] = []
  const run = async (command: string, args: string[], input?: string) => {
    calls.push({ command, args, input })
    if (command === 'git') return { status: 0, stdout: diff + '\n', stderr: '' }
    if (command === 'claude') {
      started++
      await new Promise((resolve) => setTimeout(resolve, 20))
      startedWhenAnswered.push(started)
      const r = reply(input ?? '')
      return { status: 0, stdout: typeof r === 'string' ? r : JSON.stringify(r), stderr: '' }
    }
    if (command === 'gh' && args.includes('--paginate')) return { status: 0, stdout: '\n', stderr: '' }
    if (command === 'gh' && args.includes('POST')) {
      const fields: Record<string, string> = {}
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-f' || args[i] === '-F') {
          const [key, ...value] = args[i + 1].split('=')
          fields[key] = value.join('=')
        }
      }
      posts.push(fields)
      paths.push(args[args.indexOf('POST') + 1])
      return { status: 0, stdout: '{}', stderr: '' }
    }
    return { status: 1, stdout: '', stderr: `unexpected command ${command}` }
  }
  return { run, calls, posts, paths, startedWhenAnswered }
}

function withConfidence(confidence: string, file: string, line: number, rule: string) {
  return { ...finding(file, line, rule), confidence }
}

test('step 32: --passes on a diff of three files runs claude -p four times, started together: one a file and one across them', async () => {
  const fake = passesRun({ diff: THREE, reply: () => claudeReply([]) })
  const log: string[] = []
  const code = await review({ argv: ['--passes'], env: prEnv(), log: (l: string) => log.push(l), run: fake.run })
  assert.equal(code, 0, log.join('\n'))
  const claude = fake.calls.filter((c) => c.command === 'claude')
  assert.equal(claude.length, 4, 'three files make three file passes and one across them')
  assert.deepEqual(fake.startedWhenAnswered, [4, 4, 4, 4], 'every pass starts before any answers')
  const criteria = parseCriteria(CRITERIA)
  const fileIds = criteria.criteria.filter((c) => c.scope === 'file').map((c) => c.id)
  const acrossIds = criteria.criteria.filter((c) => c.scope === 'across').map((c) => c.id)
  const files = ['src/tools.ts', 'src/web.ts', 'test/studio.test.ts']
  files.forEach((file, i) => {
    const prompt = claude[i].input ?? ''
    assert.ok(prompt.includes(`This pass reviews one changed file, ${file}`), `pass ${i} is not ${file}'s`)
    for (const other of files.filter((f) => f !== file)) assert.ok(!prompt.includes(`+++ b/${other}`), `${file}'s pass holds ${other}'s diff`)
    for (const id of fileIds) assert.ok(prompt.includes(`## ${id}\n`), `${file}'s pass is missing ${id}`)
    for (const id of acrossIds) assert.ok(!prompt.includes(`## ${id}\n`), `${file}'s pass holds the across criterion ${id}`)
  })
  const across = claude[3].input ?? ''
  assert.ok(across.includes('This pass reviews what lies between the changed files (src/tools.ts, src/web.ts, test/studio.test.ts)'))
  assert.ok(across.includes(THREE), 'the across pass gets the whole diff')
  for (const id of acrossIds) assert.ok(across.includes(`## ${id}\n`), `the across pass is missing ${id}`)
  for (const id of fileIds) assert.ok(!across.includes(`## ${id}\n`), `the across pass holds the file criterion ${id}`)
})

test('step 32: the pass planner makes one pass a file plus one across, for one file or many', () => {
  const criteria = parseCriteria(CRITERIA)
  for (const n of [1, 2, 3, 5]) {
    const diff = Array.from({ length: n }, (_, i) => fileDiff(`src/f${i}.ts`, 'x')).join('\n')
    const passes = planPasses({ diff, criteria })
    assert.equal(passes.length, n + 1, `${n} file(s)`)
    assert.deepEqual(passes.map((p) => p.kind), [...Array(n).fill('file'), 'across'])
    assert.deepEqual(passes.at(-1)!.files, Array.from({ length: n }, (_, i) => `src/f${i}.ts`))
  }
  assert.deepEqual(splitDiff(THREE).map((f) => f.file), ['src/tools.ts', 'src/web.ts', 'test/studio.test.ts'])
})

test('step 32: a low-confidence finding is never an inline comment; it is listed in the one summary comment', async () => {
  const fake = passesRun({
    diff: THREE,
    reply: (prompt) =>
      prompt.includes('This pass reviews what lies between')
        ? claudeReply([withConfidence('high', 'src/tools.ts', 2, 'tool-skips-runtool'), withConfidence('low', 'src/web.ts', 1, 'rule-only-in-prompt')])
        : prompt.includes('one changed file, test/studio.test.ts')
          ? claudeReply([withConfidence('medium', 'test/studio.test.ts', 1, 'earlier-test-changed'), withConfidence('low', 'test/studio.test.ts', 1, 'secret')])
          : claudeReply([]),
  })
  const log: string[] = []
  const code = await review({ argv: ['--passes'], env: prEnv(), log: (l: string) => log.push(l), run: fake.run })
  assert.equal(code, 0, log.join('\n'))
  const inline = fake.posts.filter((_, i) => fake.paths[i].endsWith('/pulls/7/comments'))
  const summaries = fake.posts.filter((_, i) => fake.paths[i].endsWith('/issues/7/comments'))
  assert.deepEqual(inline.map((p) => `${p.path}:${p.line}`).sort(), ['src/tools.ts:2', 'test/studio.test.ts:1'])
  for (const p of inline) assert.ok(!/rule-only-in-prompt|`secret`/.test(p.body), `a low finding was posted inline: ${p.body}`)
  assert.equal(summaries.length, 1, 'one summary comment')
  assert.equal(summaries[0].path, undefined, 'the summary is not on a file or a line')
  assert.match(summaries[0].body, new RegExp(`^\\*\\*${SUMMARY_TITLE}\\*\\*`))
  assert.ok(summaries[0].body.includes('`src/web.ts:1` `rule-only-in-prompt`'))
  assert.ok(summaries[0].body.includes('`test/studio.test.ts:1` `secret`'))
})

test('step 32: with no low finding there is no summary comment, and --local prints the low ones for a person', async () => {
  const none = passesRun({ diff: THREE, reply: () => claudeReply([withConfidence('high', 'src/tools.ts', 2, 'tool-skips-runtool')]) })
  await review({ argv: ['--passes'], env: prEnv(), log: () => {}, run: none.run })
  assert.equal(none.paths.filter((p) => p.includes('/issues/')).length, 0)
  const local = passesRun({ diff: THREE, reply: () => claudeReply([withConfidence('low', 'src/web.ts', 1, 'tool-skips-runtool')]) })
  const log: string[] = []
  await review({ argv: ['--passes', '--local'], env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, log: (l: string) => log.push(l), run: local.run })
  assert.ok(log.includes(`${SUMMARY_TITLE}:`), log.join('\n'))
  assert.ok(!log.some((l) => l.startsWith('src/web.ts:1')), 'a low finding is not printed as an inline one')
})

test('step 32: the same finding from two passes is posted once, the surer one kept', async () => {
  const fake = passesRun({
    diff: THREE,
    reply: (prompt) =>
      prompt.includes('one changed file, src/tools.ts')
        ? claudeReply([withConfidence('low', 'src/tools.ts', 2, 'tool-skips-runtool')])
        : prompt.includes('This pass reviews what lies between')
          ? claudeReply([withConfidence('high', 'src/tools.ts', 3, 'tool-skips-runtool')])
          : claudeReply([]),
  })
  await review({ argv: ['--passes'], env: prEnv(), log: () => {}, run: fake.run })
  assert.deepEqual(fake.posts.map((p) => `${p.path}:${p.line}`), ['src/tools.ts:3'])
})

test('step 32: a pass with no structured_output posts nothing and fails the run, and every pass\'s cost is logged', async () => {
  const fake = passesRun({
    diff: THREE,
    reply: (prompt) =>
      prompt.includes('one changed file, src/web.ts')
        ? { type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 12, result: '', total_cost_usd: 0.1 }
        : claudeReply([withConfidence('high', 'src/tools.ts', 2, 'tool-skips-runtool')], 0.05),
  })
  const log: string[] = []
  const code = await review({ argv: ['--passes'], env: prEnv(), log: (l: string) => log.push(l), run: fake.run })
  assert.equal(code, 1)
  assert.equal(fake.posts.length, 0)
  assert.ok(log.includes('review cost: $0.2500 for 4 passes'), log.join('\n'))
})

test('step 32: every criterion has a scope, both scopes are used, and the schema asks each finding for its confidence', () => {
  const criteria = parseCriteria(CRITERIA).criteria
  for (const c of criteria) assert.ok(c.scope === 'file' || c.scope === 'across', c.id)
  assert.ok(criteria.some((c) => c.scope === 'file') && criteria.some((c) => c.scope === 'across'))
  const items = JSON.parse(SCHEMA).properties.findings.items
  assert.deepEqual(items.properties.confidence.enum, CONFIDENCES)
  assert.deepEqual(CONFIDENCES, ['high', 'medium', 'low'])
  assert.ok(items.required.includes('confidence'))
  assert.throws(() => parseCriteria(CRITERIA.replace('scope: file\n', '')), /has no scope/)
})

const PLANTED = loadPlanted()

test('step 32: the eval\'s scorer counts a planted problem caught only when a finding names its file and its rule', () => {
  const p = PLANTED.find((x) => x.id === 'rebook-skips-runtool')!
  assert.equal(scorePlanted(p, [finding('src/web.ts', 9, 'tool-skips-runtool')]).caught, true)
  assert.equal(scorePlanted(p, [finding('./src/tools.ts', 9, 'tool-skips-runtool')]).caught, true)
  assert.equal(scorePlanted(p, [finding('src/web.ts', 9, 'secret')]).caught, false, 'the right file under another rule is not a catch')
  assert.equal(scorePlanted(p, [finding('src/agent.ts', 9, 'tool-skips-runtool')]).caught, false, 'the right rule in another file is not a catch')
  assert.deepEqual(scorePlanted(p, [finding('src/web.ts', 9, 'secret'), finding('src/web.ts', 9, 'tool-skips-runtool')]), { caught: true, unmatched: 1 })
  assert.deepEqual(scorePlanted(p, []), { caught: false, unmatched: 0 })
  assert.equal(matches(p, finding('src/tools.ts', 1, 'tool-skips-runtool')), true)
})

test('step 32: six planted changes, three across files, each a patch that applies and holds its problem', () => {
  const ids = parseCriteria(CRITERIA).criteria.map((c) => c.id)
  assert.equal(PLANTED.length, 6)
  assert.equal(PLANTED.filter((p) => p.scope === 'across').length, 3)
  for (const p of PLANTED) {
    assert.ok(ids.includes(p.rule), `${p.id}: ${p.rule} is not a criterion`)
    assert.equal(p.scope === 'across', p.files.length > 1, `${p.id}: an across problem names more than one file`)
    const patch = join(ROOT, 'evals/review', p.patch)
    execFileSync('git', ['apply', '--check', patch], { cwd: ROOT })
    const text = readFileSync(patch, 'utf8')
    for (const f of p.files) assert.ok(text.includes(`diff --git a/${f} b/${f}`), `${p.id}'s patch doesn't change ${f}`)
    assert.ok(madeMistake(p, text), `${p.id}'s patch doesn't hold its own planted mistake`)
    assert.ok(!madeMistake(p, ''), p.id)
  }
})

test('step 32: the committed table is the eval\'s own: every arm\'s runs scored in code, in the README and results.md', () => {
  const recorded = JSON.parse(readFileSync(RUNS_FILE, 'utf8'))
  for (const arm of ['self', 'fresh', 'passes']) {
    const runs = recorded.runs.filter((r: { arm: string }) => r.arm === arm)
    assert.equal(runs.length, PLANTED.length * recorded.runs_a_patch, `${arm}: one record a planted change a run`)
  }
  const expected = table(summarize(recorded.runs, PLANTED))
  assert.ok(readFileSync(join(ROOT, 'README.md'), 'utf8').includes(expected), `the README should hold the eval's table:\n${expected}`)
  assert.ok(readFileSync(RESULTS_FILE, 'utf8').includes(expected))
})
