// Step 23: the instructions Claude Code reads on this repository. CLAUDE.md is shared through git, so these tests
// check what every clone gets: the file is short, every @ import in it names a file that exists, a personal
// CLAUDE.local.md stays out of git, and the members' agent still reads none of it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SdkBookingAgent } from '../src/agent.ts'
import { Studio } from '../src/studio.ts'
import { FakeAgentSdk } from './fake-agent-sdk.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLAUDE_MD = join(ROOT, 'CLAUDE.md')
const MAX_LINES = 60

/** The @ imports in a file, as Claude Code reads them: never inside a fenced code block or a code span. */
function imports(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/(`+)[\s\S]*?\1/g, '')
  return [...prose.matchAll(/(?<![\w@])@((?:~\/|\.{0,2}\/)?[\w.\-/]+)/g)].map((m) => m[1].replace(/[.,;:]+$/, ''))
}

/** Every import reached from a file, up to Claude Code's four hops, with the file that imports it. */
function importsFrom(file: string, hops = 4): { from: string; path: string; target: string }[] {
  if (hops === 0 || !existsSync(file) || !statSync(file).isFile()) return []
  return imports(readFileSync(file, 'utf8')).flatMap((path) => {
    const target = resolve(dirname(file), path)
    const found = { from: relative(ROOT, file), path, target }
    return [found, ...importsFrom(target, hops - 1)]
  })
}

test('step 23: CLAUDE.md is in the repository and under 60 lines', () => {
  assert.ok(existsSync(CLAUDE_MD), 'CLAUDE.md is missing: a new clone gets no project instructions.')
  const lines = readFileSync(CLAUDE_MD, 'utf8').trimEnd().split('\n').length
  assert.ok(lines <= MAX_LINES, `CLAUDE.md is ${lines} lines, over ${MAX_LINES}: Claude Code reads all of it in every session.`)
})

test('step 23: every @ import in CLAUDE.md names a file in the repository', () => {
  const found = importsFrom(CLAUDE_MD)
  assert.ok(found.some((i) => i.path === 'docs/testing.md'), 'CLAUDE.md does not import docs/testing.md.')
  for (const { from, path, target } of found) {
    assert.ok(!relative(ROOT, target).startsWith('..'), `${from} imports @${path}, which is outside the repository.`)
    assert.ok(existsSync(target) && statSync(target).isFile(), `${from} imports @${path}, but there is no such file: Claude Code skips it without a word.`)
  }
})

test('step 23: an import inside a code span or a fenced block is not an import', () => {
  const text = 'Run `@not/this` and\n```\n@nor/this\n```\nbut @docs/testing.md, and mail me@example.com.'
  assert.deepEqual(imports(text), ['docs/testing.md'])
})

test('step 23: CLAUDE.md names npm test', () => {
  assert.match(readFileSync(CLAUDE_MD, 'utf8'), /npm test/, 'CLAUDE.md does not say how to run the tests.')
})

test('step 23: CLAUDE.local.md is ignored by git', () => {
  const lines = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim())
  assert.ok(
    lines.some((l) => l === 'CLAUDE.local.md' || l === '/CLAUDE.local.md'),
    'CLAUDE.local.md is not in .gitignore: a personal file could be committed for the whole team.',
  )
  const git = (...args: string[]) => {
    try {
      return { ok: true, out: execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }) }
    } catch {
      return { ok: false, out: '' }
    }
  }
  // Outside a git checkout (a downloaded ZIP), .gitignore is all there is to check.
  if (git('rev-parse', '--is-inside-work-tree').out.trim() !== 'true') return
  assert.ok(git('check-ignore', '-q', 'CLAUDE.local.md').ok, 'git does not ignore CLAUDE.local.md.')
  assert.equal(git('ls-files', 'CLAUDE.local.md').out, '', 'CLAUDE.local.md is committed.')
})

test("step 23: the members' agent reads none of the project's instructions", async () => {
  const sdk = new FakeAgentSdk([{ text: 'Hello.' }])
  const agent = new SdkBookingAgent(new Studio('2026-12-07'), sdk.query as never)
  assert.equal(await agent.reply('Hello'), 'Hello.')
  const { options } = sdk.calls[0]
  assert.deepEqual(options.settingSources, [], "The members' agent loads CLAUDE.md: settingSources is not [].")
  const claudeMd = readFileSync(CLAUDE_MD, 'utf8').split('\n')[0]
  assert.ok(!JSON.stringify(options.systemPrompt).includes(claudeMd), "CLAUDE.md is in the members' agent's system prompt.")
  sdk.done()
})
