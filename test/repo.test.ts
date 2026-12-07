// Step 23: the instructions Claude Code reads on this repository. CLAUDE.md is shared through git, so these tests
// check what every clone gets: the file is short, every @ import in it names a file that exists, a personal
// CLAUDE.local.md stays out of git, and the members' agent still reads none of it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import picomatch from 'picomatch'
import { parse as parseYaml } from 'yaml'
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

// Step 24: rules that load with their files. A file in .claude/rules/ with paths in its frontmatter enters Claude
// Code's context only when Claude reads or edits a file one of its globs matches. These tests check what makes a rule
// fail without a word: a glob that matches nothing never loads, and a frontmatter that is missing or doesn't parse
// loads the rule in every session, as if it had no paths.
const RULES_DIR = join(ROOT, '.claude', 'rules')
const MAX_RULE_LINES = 30

/** The rule files, as paths from the repository's root. */
function ruleFiles(): string[] {
  if (!existsSync(RULES_DIR)) return []
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.md') ? [relative(ROOT, join(dir, e.name))] : [],
    )
  return walk(RULES_DIR).sort()
}

/** The files a clone has: git's list, or outside a git checkout (a downloaded ZIP) every file but node_modules. */
function trackedFiles(): string[] {
  try {
    return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }).split('\n').filter(Boolean)
  } catch {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.name === 'node_modules' || e.name === '.git'
          ? []
          : e.isDirectory()
            ? walk(join(dir, e.name))
            : [relative(ROOT, join(dir, e.name))],
      )
    return walk(ROOT)
  }
}

/** A rule file's paths, read as Claude Code reads them: YAML between --- markers at the very top. */
function rulePaths(text: string): { paths?: string[]; error?: string } {
  const match = text.match(/^---\r?\n((?:.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/)
  if (!match) return { error: 'has no frontmatter' }
  let data: unknown
  try {
    data = parseYaml(match[1])
  } catch (error) {
    return { error: `has frontmatter that is not valid YAML (${(error as Error).message.split('\n')[0]})` }
  }
  // The docs accept a YAML list or one comma-separated string.
  const raw = (data as { paths?: unknown } | null)?.paths
  const paths = typeof raw === 'string' ? raw.split(',').map((p) => p.trim()) : raw
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === 'string' && p.trim())) {
    return { error: 'has no paths list in its frontmatter' }
  }
  return { paths }
}

/**
 * Whether a glob matches a file, as the docs describe: like .gitignore, a glob with no slash (`*.md`) matches at any
 * depth, and a leading slash (`/*.md`) anchors it at the repository's root.
 */
const globMatches = (glob: string, file: string) =>
  glob.startsWith('/') ? picomatch(glob.slice(1))(file) : picomatch(glob, { basename: !glob.includes('/') })(file)

/** Whether a rule with these globs loads for a file. */
const loadsFor = (paths: string[], file: string) => paths.some((glob) => globMatches(glob, file))

test('step 24: the rules are in .claude/rules/, one for tests and one for tools', () => {
  assert.deepEqual(ruleFiles(), ['.claude/rules/tests.md', '.claude/rules/tools.md'])
})

test('step 24: every rule file has frontmatter that parses, with a paths list', () => {
  for (const file of ruleFiles()) {
    const { error } = rulePaths(readFileSync(join(ROOT, file), 'utf8'))
    assert.equal(error, undefined, `${file} ${error}: Claude Code loads it in every session, as if it had no paths.`)
  }
})

test('step 24: every glob in a rule file matches at least one file in the repository', () => {
  const files = trackedFiles()
  for (const file of ruleFiles()) {
    const { paths = [] } = rulePaths(readFileSync(join(ROOT, file), 'utf8'))
    for (const glob of paths) {
      assert.ok(
        files.some((f) => globMatches(glob, f)),
        `${file}: the glob "${glob}" matches no file in the repository, so the rule never loads.`,
      )
    }
  }
})

test('step 24: no rule file is longer than 30 lines', () => {
  for (const file of ruleFiles()) {
    const lines = readFileSync(join(ROOT, file), 'utf8').trimEnd().split('\n').length
    assert.ok(lines <= MAX_RULE_LINES, `${file} is ${lines} lines, over ${MAX_RULE_LINES}.`)
  }
})

test('step 24: the tests rule loads for the tests and the eval, the tools rule for the tools, neither for the studio', () => {
  const paths = (name: string) => rulePaths(readFileSync(join(RULES_DIR, name), 'utf8')).paths ?? []
  const tests = paths('tests.md')
  const tools = paths('tools.md')
  for (const file of ['test/agent.test.ts', 'test/fake-claude.ts', 'src/eval.ts']) {
    assert.ok(loadsFor(tests, file), `tests.md does not load for ${file}.`)
  }
  assert.ok(loadsFor(tools, 'src/tools.ts'), 'tools.md does not load for src/tools.ts.')
  for (const file of ['src/studio.ts', 'src/agent.ts', 'README.md']) {
    assert.ok(!loadsFor(tests, file) && !loadsFor(tools, file), `A rule loads for ${file}.`)
  }
})

test('step 24: a broken frontmatter is caught, not loaded everywhere', () => {
  assert.equal(rulePaths('# No frontmatter\n').error, 'has no frontmatter')
  assert.match(rulePaths('---\npaths:\n  - "a/**"\n - "b"\n---\n').error ?? '', /not valid YAML/)
  assert.equal(rulePaths('---\ndescription: x\n---\n').error, 'has no paths list in its frontmatter')
  assert.equal(rulePaths('---\n---\n# Tools\n').error, 'has no paths list in its frontmatter')
  assert.deepEqual(rulePaths('---\npaths:\n  - "src/tools.ts"\n---\n# Tools\n').paths, ['src/tools.ts'])
  assert.deepEqual(rulePaths('---\npaths: "src/a.ts, test/**/*.ts"\n---\n').paths, ['src/a.ts', 'test/**/*.ts'])
  assert.ok(globMatches('*.md', 'docs/testing.md') && globMatches('/*.md', 'README.md') && !globMatches('/*.md', 'docs/testing.md'))
})

test('step 24: CLAUDE.md no longer holds the test or tool conventions, and names .claude/rules/', () => {
  const text = readFileSync(CLAUDE_MD, 'utf8')
  for (const convention of [/fake-claude\.ts/, /fake-agent-sdk\.ts/, /needs a key/, /strict/, /additionalProperties/, /NotAllowedError/]) {
    assert.doesNotMatch(text, convention, `CLAUDE.md still holds a convention for one kind of file: ${convention}.`)
  }
  assert.match(text, /\.claude\/rules\//, 'CLAUDE.md does not say where the conventions went.')
})
