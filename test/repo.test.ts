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

// Step 25: skills for the developers. A folder in .claude/skills/ with a SKILL.md is a skill Claude Code offers as
// /<name>. These tests check what makes a skill go wrong without a word: a frontmatter that doesn't parse or has no
// description, an editing skill Claude may start by itself, a forked skill that answers after the developer has moved
// on, a tool name Claude Code doesn't know, and a file the skill points at that has moved.
const SKILLS_DIR = join(ROOT, '.claude', 'skills')

/** Claude Code's built-in tools, by the names its tools reference gives them (read 2026-12-06). */
const CLAUDE_CODE_TOOLS = [
  'Agent', 'AskUserQuestion', 'Bash', 'Edit', 'EnterPlanMode', 'ExitPlanMode', 'Glob', 'Grep', 'LSP', 'Monitor',
  'NotebookEdit', 'PowerShell', 'Read', 'Skill', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop',
  'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write',
]

/** The skills, as folder names, each with a SKILL.md. */
function skillNames(): string[] {
  if (!existsSync(SKILLS_DIR)) return []
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(SKILLS_DIR, e.name, 'SKILL.md')))
    .map((e) => e.name)
    .sort()
}

interface Skill {
  data?: Record<string, unknown>
  body: string
  error?: string
}

/** A SKILL.md, read as Claude Code reads it: YAML between --- markers at the very top, then the instructions. */
function parseSkill(text: string): Skill {
  const match = text.match(/^---\r?\n((?:.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/)
  if (!match) return { body: text, error: 'has no frontmatter' }
  const body = text.slice(match[0].length)
  let data: unknown
  try {
    data = parseYaml(match[1])
  } catch (error) {
    return { body, error: `has frontmatter that is not valid YAML (${(error as Error).message.split('\n')[0]})` }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { body, error: 'has empty frontmatter' }
  const { description } = data as { description?: unknown }
  if (typeof description !== 'string' || !description.trim()) {
    return { body, data: data as Record<string, unknown>, error: 'has no description, so Claude Code can only guess what it is for' }
  }
  return { body, data: data as Record<string, unknown> }
}

const readSkill = (name: string) => parseSkill(readFileSync(join(SKILLS_DIR, name, 'SKILL.md'), 'utf8'))

/** A tools field's entries: a YAML list, or one string separated by spaces or commas outside parentheses. */
function toolEntries(value: unknown): string[] {
  if (value === undefined) return []
  if (Array.isArray(value)) return value.map(String)
  return (String(value).match(/[^\s,(]+(?:\([^)]*\))?/g) ?? []).map((e) => e.trim()).filter(Boolean)
}

/** Whether an entry names a Claude Code tool, or a Bash(...) command pattern. */
const isToolEntry = (entry: string) =>
  CLAUDE_CODE_TOOLS.includes(entry) || /^Bash\([^()]+\)$/.test(entry)

/** The files a skill's instructions name in code spans: anything with a folder and a file extension. */
const namedFiles = (body: string) =>
  [...new Set([...body.matchAll(/`([\w.\-]+(?:\/[\w.\-]+)+\.[a-z]+)`/g)].map((m) => m[1]))]

test('step 25: the skills are in .claude/skills/, add-studio-tool and where-is-the-rule', () => {
  assert.deepEqual(skillNames(), ['add-studio-tool', 'where-is-the-rule'])
})

test('step 25: every SKILL.md has frontmatter that parses, with a description and its folder as its name', () => {
  for (const name of skillNames()) {
    const { data, error } = readSkill(name)
    assert.equal(error, undefined, `.claude/skills/${name}/SKILL.md ${error}.`)
    assert.ok(data!.name === undefined || data!.name === name, `.claude/skills/${name}/SKILL.md is named ${data!.name}, not ${name}.`)
  }
})

test('step 25: every allowed-tools and disallowed-tools entry is a Claude Code tool or a Bash(...) pattern', () => {
  for (const name of skillNames()) {
    const { data = {} } = readSkill(name)
    for (const field of ['allowed-tools', 'disallowed-tools']) {
      for (const entry of toolEntries(data[field])) {
        assert.ok(isToolEntry(entry), `.claude/skills/${name}/SKILL.md: ${field} names "${entry}", which is not a Claude Code tool.`)
      }
    }
  }
})

test('step 25: add-studio-tool starts only when a developer types it: disable-model-invocation is true', () => {
  const { data = {} } = readSkill('add-studio-tool')
  assert.equal(
    data['disable-model-invocation'],
    true,
    'add-studio-tool has no disable-model-invocation: true, so Claude may start it by itself and edit files mid-task.',
  )
})

test('step 25: add-studio-tool pre-approves Read, Edit and npm test, takes web tools away, and hints its arguments', () => {
  const { data = {}, body } = readSkill('add-studio-tool')
  assert.deepEqual(toolEntries(data['allowed-tools']), ['Read', 'Edit', 'Bash(npm test)'])
  assert.deepEqual(toolEntries(data['disallowed-tools']), ['WebFetch', 'WebSearch'])
  assert.equal(data['argument-hint'], '[tool-name] [what it does]')
  assert.match(body, /\$ARGUMENTS/, "add-studio-tool's instructions don't use the developer's arguments.")
  assert.match(body, /npm test/, 'add-studio-tool does not say to finish with npm test.')
  for (const place of ['tools', 'run', 'fields', 'NotAllowedError', 'strict: true', 'additionalProperties: false']) {
    assert.ok(body.includes(`\`${place}\``), `add-studio-tool does not name ${place}.`)
  }
})

test('step 25: where-is-the-rule runs in a forked Explore subagent and waits for it: background is false', () => {
  const { data = {}, body } = readSkill('where-is-the-rule')
  assert.equal(data.context, 'fork', 'where-is-the-rule is not context: fork, so its reading fills the session.')
  assert.equal(data.agent, 'Explore', 'where-is-the-rule does not run in the Explore agent.')
  assert.equal(
    data.background,
    false,
    'where-is-the-rule has no background: false, so its table arrives later, after the developer has moved on.',
  )
  assert.equal(data['argument-hint'], '[the rule in words]')
  assert.match(body, /\$ARGUMENTS/, "where-is-the-rule's instructions don't use the rule asked about.")
  assert.match(body, /\| File \| Line \| Kind \|/, 'where-is-the-rule does not say what table to return.')
})

test('step 25: every file a skill names exists in the repository', () => {
  for (const name of skillNames()) {
    const files = namedFiles(readSkill(name).body)
    assert.ok(files.length > 0, `.claude/skills/${name}/SKILL.md names no file.`)
    for (const file of files) {
      const target = resolve(ROOT, file)
      assert.ok(
        !relative(ROOT, target).startsWith('..') && existsSync(target) && statSync(target).isFile(),
        `.claude/skills/${name}/SKILL.md names ${file}, but there is no such file: the skill sends Claude to code that has moved.`,
      )
    }
  }
  assert.ok(namedFiles(readSkill('add-studio-tool').body).includes('test/fake-agent-sdk.ts'))
})

test('step 25: the checks catch a broken skill', () => {
  assert.equal(parseSkill('# No frontmatter\n').error, 'has no frontmatter')
  assert.match(parseSkill('---\ndescription: a: b: c\n---\n').error ?? '', /not valid YAML/)
  assert.match(parseSkill('---\nname: x\n---\nBody\n').error ?? '', /has no description/)
  assert.equal(parseSkill('---\n---\n').error, 'has empty frontmatter')
  const ok = parseSkill('---\ndescription: Does a thing.\nbackground: false\ndisable-model-invocation: true\n---\nBody\n')
  assert.equal(ok.error, undefined)
  assert.equal(ok.data!.background, false)
  assert.equal(ok.data!['disable-model-invocation'], true)
  assert.equal(parseSkill('---\ndescription: x\nbackground: "false"\n---\n').data!.background, 'false', 'A quoted "false" is a string.')
  assert.deepEqual(toolEntries('Read Edit Bash(npm test)'), ['Read', 'Edit', 'Bash(npm test)'])
  assert.deepEqual(toolEntries('Read, Bash(git add *)'), ['Read', 'Bash(git add *)'])
  assert.deepEqual(toolEntries(['Read', 'Grep']), ['Read', 'Grep'])
  assert.ok(isToolEntry('Bash(npm test)') && isToolEntry('Read'))
  assert.ok(!isToolEntry('read') && !isToolEntry('Bahs(npm test)') && !isToolEntry('Bash(npm test') && isToolEntry('Bash'))
  assert.deepEqual(namedFiles('See `src/tools.ts`, `run`, `Bash(npm test)` and `test/fake-claude.ts`.'), ['src/tools.ts', 'test/fake-claude.ts'])
})

// Step 26: a plan written in plan mode, committed as docs/waitlist.md before any of it is built. A plan written from
// what such code "usually" looks like names files that aren't there; these tests hold it to the repository.
const WAITLIST_PLAN = join(ROOT, 'docs', 'waitlist.md')

/** Every src/ or test/ path a document names, in a code span or in prose. */
function sourcePaths(text: string): string[] {
  // A plan written in plan mode may write ./src/x.ts or an absolute path ending in /src/x.ts: both are checked here.
  const found = text.matchAll(/(?:^|[^\w.-])(?:\.\/|\/(?:[\w.-]+\/)*)?((?:src|test)\/[\w./-]*\w\.\w+)/gm)
  return [...new Set([...found].map((m) => m[1]))]
}

/** The numbered entries under a document's "## <heading>", up to the next heading of that level. */
function numberedUnder(text: string, heading: string): string[] {
  const start = text.indexOf(`\n## ${heading}\n`)
  if (start < 0) return []
  const rest = text.slice(start + heading.length + 5)
  const section = rest.slice(0, rest.search(/\n## |$/))
  return section.split('\n').filter((l) => /^\d+\. /.test(l))
}

test('step 26: every src/ and test/ path the waitlist plan names exists', () => {
  assert.ok(existsSync(WAITLIST_PLAN), 'docs/waitlist.md is missing: the plan was not committed.')
  const paths = sourcePaths(readFileSync(WAITLIST_PLAN, 'utf8'))
  assert.ok(paths.includes('src/studio.ts') && paths.includes('src/tools.ts'), 'The plan does not name the studio and its tools.')
  for (const path of paths) {
    const target = resolve(ROOT, path)
    assert.ok(
      existsSync(target) && statSync(target).isFile(),
      `docs/waitlist.md names ${path}, but there is no such file: the plan was written from what such code usually looks like.`,
    )
  }
})

test('step 26: the waitlist plan lists at least three open choices and an order of work', () => {
  const text = readFileSync(WAITLIST_PLAN, 'utf8')
  const choices = numberedUnder(text, 'Open choices')
  assert.ok(choices.length >= 3, `docs/waitlist.md lists ${choices.length} open choices under "## Open choices", fewer than three.`)
  assert.ok(numberedUnder(text, 'Order of work').length > 0, 'docs/waitlist.md has no numbered "## Order of work".')
})

test('step 26: the comment above lateCancellation names LATE_CANCELLATION_HOURS, not the number', () => {
  const source = readFileSync(join(ROOT, 'src', 'tools.ts'), 'utf8')
  const at = source.indexOf('export function lateCancellation(')
  assert.ok(at > 0, 'src/tools.ts has no lateCancellation.')
  const comment = source.slice(source.lastIndexOf('/**', at), at)
  assert.match(comment, /LATE_CANCELLATION_HOURS/, "lateCancellation's comment does not name LATE_CANCELLATION_HOURS.")
  assert.doesNotMatch(comment, /\b24\b/, "lateCancellation's comment writes the number, which drifts when the constant changes.")
})

test('step 26: the path check finds paths in prose and code spans, and only src/ and test/ ones', () => {
  assert.deepEqual(
    sourcePaths('Edit `src/tools.ts`, then src/studio.ts, and see test/fake-claude.ts. Not docs/x.md or mysrc/y.ts.'),
    ['src/tools.ts', 'src/studio.ts', 'test/fake-claude.ts'],
  )
  assert.deepEqual(sourcePaths('./src/a.ts and /Users/x/claude-booking-agent/src/b.ts:42, foo.src/c.ts'), ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(numberedUnder('# T\n\n## Open choices\n\n1. a\n2. b\n\n## Next\n\n3. c\n', 'Open choices'), ['1. a', '2. b'])
})

// Step 28: docs/code-map.md, the map a search of the code produced: each name src/tools.ts and src/agent.ts export,
// and every file that takes it. A map nobody checks goes stale the first time a caller moves; these tests read the
// imports themselves and hold the map to them, and hold its "Renamed" line to every file a rename should have reached.
const CODE_MAP = join(ROOT, 'docs', 'code-map.md')
const MAPPED = ['src/tools.ts', 'src/agent.ts']

/** The names a file exports at its top level: functions, classes, constants, interfaces and types. */
function exportedNames(text: string): string[] {
  return [...text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class|interface|type|enum)\s+(\w+)/gm)].map((m) => m[1])
}

/** `a, type B, c as d` as the names it takes from the module: a, B and c. */
const namesIn = (list: string) =>
  list
    .split(',')
    .map((part) => part.trim().replace(/^type\s+/, '').split(/\s+as\s+|\s*:\s*/)[0].trim())
    .filter((name) => /^\w+$/.test(name))

/**
 * What a file takes from each module it imports, by the module's path from the repository's root: the names in
 * `import { ... } from`, the names read from an `import * as ns` (ns.name, or `const { ... } = ns`), and the names
 * taken from `await import(...)`, a re-export (`export { ... } from`) and an inline type (`import('./x.ts').Name`).
 * Only relative imports, the repository's own files, are kept.
 */
function usesIn(file: string, source: string): Map<string, Set<string>> {
  // A commented-out import imports nothing: comments are dropped first (a line comment only where // starts it or
  // follows a space, so a URL in a string stays).
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  const uses = new Map<string, Set<string>>()
  const add = (specifier: string, names: string[]) => {
    if (!specifier.startsWith('.')) return
    const module = relative(ROOT, resolve(dirname(join(ROOT, file)), specifier))
    const set = uses.get(module) ?? new Set<string>()
    names.forEach((name) => set.add(name))
    uses.set(module, set)
  }
  for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^{}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) add(m[2], namesIn(m[1]))
  for (const m of text.matchAll(/(?<!typeof\s)import\(\s*['"]([^'"]+)['"]\s*\)\.(\w+)/g)) add(m[1], [m[2]])
  for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^{}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) add(m[2], namesIn(m[1]))
  for (const m of text.matchAll(/import\s+\*\s+as\s+(\w+)\s+from\s*['"]([^'"]+)['"]/g)) {
    const ns = m[1]
    const read = [...text.matchAll(new RegExp(`(?<![\\w.])${ns}\\.(\\w+)`, 'g'))].map((r) => r[1])
    const destructured = [...text.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${ns}\\b`, 'g'))].flatMap((r) => namesIn(r[1]))
    add(m[2], [...read, ...destructured])
  }
  for (const m of text.matchAll(/\{([^{}]*)\}\s*=\s*\(?\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[2], namesIn(m[1]))
  for (const m of text.matchAll(/\(\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)\s*\)\.(\w+)/g)) add(m[1], [m[2]])
  return uses
}

/** The TypeScript files under src/ and test/, as paths from the repository's root. */
function codeFiles(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
    )
  return [...walk('src'), ...walk('test')].sort()
}

/** Which files take each name from a module: name -> files, the module itself left out. */
function takenFrom(module: string): Map<string, Set<string>> {
  const taken = new Map<string, Set<string>>()
  for (const file of codeFiles()) {
    if (file === module) continue
    for (const name of usesIn(file, readFileSync(join(ROOT, file), 'utf8')).get(module) ?? []) {
      taken.set(name, (taken.get(name) ?? new Set()).add(file))
    }
  }
  return taken
}

interface MapEntry {
  module: string
  name: string
  usedBy: string[]
}

/** The map's entries: under each "## src/x.ts" heading, a table row "| `name` | kind | `file`, `file` |". */
function mapEntries(text: string): MapEntry[] {
  const entries: MapEntry[] = []
  let module = ''
  for (const line of text.split('\n')) {
    const heading = line.match(/^## `?((?:src|test)\/[\w./-]+\.ts)`?\s*$/)
    if (heading) module = heading[1]
    else if (/^## /.test(line)) module = ''
    const row = line.match(/^\|\s*`(\w+)`\s*\|[^|]*\|([^|]*)\|\s*$/)
    if (module && row) {
      const usedBy = [...row[2].matchAll(/`([^`]+)`/g)].map((m) => m[1])
      entries.push({ module, name: row[1], usedBy })
    }
  }
  return entries
}

/** The map's "Renamed: `OLD` to `NEW`" lines. */
const renames = (text: string) => [...text.matchAll(/^Renamed: `(\w+)` to `(\w+)`/gm)].map((m) => ({ from: m[1], to: m[2] }))

/** The files a rename has to reach: the code, the tests, Claude Code's own files, the docs and CLAUDE.md, not the map. */
function renameScope(): string[] {
  const walk = (dir: string): string[] =>
    !existsSync(join(ROOT, dir))
      ? []
      : readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
        )
  return [...walk('src'), ...walk('test'), ...walk('.claude'), ...walk('docs'), 'CLAUDE.md'].filter(
    (file) => file !== join('docs', 'code-map.md') && existsSync(join(ROOT, file)),
  )
}

test('step 28: every name in the code map is exported where the map says', () => {
  assert.ok(existsSync(CODE_MAP), 'docs/code-map.md is missing: the map was not committed.')
  const entries = mapEntries(readFileSync(CODE_MAP, 'utf8'))
  for (const module of MAPPED) {
    assert.ok(entries.some((e) => e.module === module), `docs/code-map.md has no "## ${module}" table.`)
  }
  for (const { module, name } of entries) {
    const source = join(ROOT, module)
    assert.ok(existsSync(source), `docs/code-map.md has a table for ${module}, but there is no such file.`)
    assert.ok(
      exportedNames(readFileSync(source, 'utf8')).includes(name),
      `docs/code-map.md lists ${name} in ${module}, but ${module} doesn't export it: the map is stale.`,
    )
  }
})

test('step 28: every file the code map lists takes that name from that file', () => {
  for (const { module, name, usedBy } of mapEntries(readFileSync(CODE_MAP, 'utf8'))) {
    for (const file of usedBy) {
      const path = join(ROOT, file)
      assert.ok(existsSync(path), `docs/code-map.md lists ${file} as using ${name}, but there is no such file.`)
      const taken = usesIn(file, readFileSync(path, 'utf8')).get(module)
      assert.ok(taken?.has(name), `docs/code-map.md lists ${file} as using ${name}, but ${file} doesn't import it from ${module}: the map is stale.`)
    }
  }
})

test('step 28: the code map lists every exported name and every file that imports it', () => {
  const entries = mapEntries(readFileSync(CODE_MAP, 'utf8'))
  for (const module of MAPPED) {
    const listed = new Map(entries.filter((e) => e.module === module).map((e) => [e.name, e.usedBy]))
    for (const name of exportedNames(readFileSync(join(ROOT, module), 'utf8'))) {
      assert.ok(listed.has(name), `${module} exports ${name}, and docs/code-map.md doesn't list it.`)
    }
    for (const [name, files] of takenFrom(module)) {
      for (const file of files) {
        assert.ok(listed.get(name)?.includes(file), `${file} imports ${name} from ${module}, and docs/code-map.md doesn't list it there.`)
      }
    }
  }
})

test('step 28: the map\'s rename is complete: the old name is nowhere a rename should reach', () => {
  // The old name is put together, so this file itself doesn't hold it: test/ is in the rename's reach.
  const old = ['DELEG', 'ATED'].join('')
  const found = renames(readFileSync(CODE_MAP, 'utf8'))
  assert.ok(
    found.some((r) => r.from === old && r.to === 'COORDINATOR_DENIED'),
    `docs/code-map.md has no line "Renamed: \`${old}\` to \`COORDINATOR_DENIED\`".`,
  )
  for (const { from, to } of found) {
    assert.ok(exportedNames(readFileSync(join(ROOT, 'src', 'tools.ts'), 'utf8')).includes(to), `src/tools.ts doesn't export ${to}, the new name.`)
    for (const file of renameScope()) {
      const lines = readFileSync(join(ROOT, file), 'utf8').split('\n')
      const at = lines.findIndex((line) => new RegExp(`\\b${from}\\b`).test(line))
      assert.equal(at, -1, `${file}:${at + 1} still says ${from}, renamed to ${to}: the rename is half done.`)
    }
  }
})

test('step 28: the import reader sees named, namespace and dynamic imports, and only the repository\'s own', () => {
  // The paths are put together here, so this file's own text holds no import of src/ for the map's check to find.
  const [tools, agent, evals] = ['tools', 'agent', 'eval'].map((name) => `../src/${name}.ts`)
  const text = [
    `import { a, type B, c as d } from '${tools}'`,
    `import type { E } from './other.ts'`,
    `import * as agents from '${agent}'`,
    `import { z } from 'zod'`,
    'const { F } = agents as unknown as { F: 1 }',
    'agents.G(); other.agents.H',
    `const { runTool, J } = (await import('${tools}')) as typeof import('${tools}')`,
    `const k = (await import('${evals}')).CASES`,
  ].join('\n')
  const uses = usesIn('test/x.test.ts', text)
  assert.deepEqual([...uses.keys()].sort(), ['src/agent.ts', 'src/eval.ts', 'src/tools.ts', 'test/other.ts'])
  assert.deepEqual([...uses.get('src/tools.ts')!].sort(), ['J', 'a', 'B', 'c', 'runTool'].sort())
  assert.deepEqual([...uses.get('src/agent.ts')!].sort(), ['F', 'G'])
  assert.deepEqual([...uses.get('src/eval.ts')!], ['CASES'])
  assert.deepEqual(exportedNames('export const A = 1\nexport async function b() {}\nexport type C = 1\n  export const no = 2'), ['A', 'b', 'C'])
  assert.deepEqual(
    mapEntries('## src/tools.ts\n\n| Name | Kind | Used by |\n|---|---|---|\n| `x` | function | `src/a.ts`, `test/b.ts` |\n| `y` | constant | none outside this file |\n\n## Notes\n\n| `z` | a | `c` |'),
    [
      { module: 'src/tools.ts', name: 'x', usedBy: ['src/a.ts', 'test/b.ts'] },
      { module: 'src/tools.ts', name: 'y', usedBy: [] },
    ],
  )
})

test('step 28: the import reader sees re-exports and inline types, and skips commented-out imports', () => {
  const tools = ['..', 'src', 'tools.ts'].join('/')
  const text = [
    `export { runTool } from '${tools}'`,
    `type T = import('${tools}').Chat`,
    `// import { handOff } from '${tools}'`,
    `/* import { memberFacts } from '${tools}' */`,
    `const url = 'https://example.com' // import { tools } from '${tools}'`,
  ].join('\n')
  assert.deepEqual([...(usesIn('test/x.test.ts', text).get('src/tools.ts') ?? [])].sort(), ['Chat', 'runTool'])
})

// Step 29: a long investigation that keeps its place. Its result is docs/rules.md, a table of where each rule is kept
// in each agent and the test that sees it refused. These tests hold the table to the code, so a test or function
// renamed later fails here, naming the row; and they keep the investigation's notes file, NOTES.md, out of git.
const RULES = join(ROOT, 'docs', 'rules.md')

/** The tests a file defines, by name: each top-level test('...') or test("..."). */
function testNames(text: string): string[] {
  return [...text.matchAll(/^test\((['"])((?:\\.|(?!\1)[^\\])*)\1/gm)].map((m) => m[2].replace(/\\(.)/g, '$1'))
}

/**
 * Whether a file defines a name: a function, constant, class, interface or type, or a method of a class. A method is
 * its name, its parameters and then its body's brace on the same line, so a call such as `  handOff(a, {` is not one.
 */
function defines(text: string, name: string): boolean {
  const escaped = name.replace(/[$]/g, '\\$')
  return (
    new RegExp(`\\b(?:function\\*?|const|let|class|interface|type|enum)\\s+${escaped}\\b`).test(text) ||
    new RegExp(`^\\s+(?:(?:private|public|protected|static|async)\\s+)*${escaped}\\s*\\([^()]*\\)\\s*(?::[^{=;]+)?\\{\\s*$`, 'm').test(text)
  )
}

/** A cell's code spans as references: each name with the file named before it in the cell. */
function references(cell: string): { file?: string; name: string }[] {
  let file: string | undefined
  const found: { file?: string; name: string }[] = []
  for (const [, span] of cell.matchAll(/`([^`]+)`/g)) {
    if (/^(?:src|test)\/[\w./-]+\.ts$/.test(span)) file = span
    else found.push({ file, name: span })
  }
  return found
}

interface RuleRow {
  rule: string
  handWritten: { file?: string; name: string }[]
  sdk: { file?: string; name: string }[]
  tests: { file?: string; name: string }[]
}

/** The table's rows, each with the names in its two agents' cells and the tests in its last cell. */
function ruleRows(text: string): RuleRow[] {
  return text
    .split('\n')
    .filter((line) => /^\|/.test(line) && !/^\|\s*-/.test(line) && !/^\|\s*Rule\s*\|/.test(line))
    .map((line) => {
      const cells = line.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim())
      return { rule: cells[0], handWritten: references(cells[1] ?? ''), sdk: references(cells[2] ?? ''), tests: references(cells[3] ?? '') }
    })
}

/** What is wrong with the table, each problem naming its row: an empty cell, a name not defined, a test not there. */
function rulesProblems(text: string, read: (file: string) => string | undefined): string[] {
  const problems: string[] = []
  for (const row of ruleRows(text)) {
    const label = row.rule.split(':')[0]
    for (const [cell, refs] of [['hand-written agent', row.handWritten], ['SDK agent', row.sdk]] as const) {
      if (!refs.length) problems.push(`"${label}" names nothing in its ${cell} cell.`)
      for (const { file, name } of refs) {
        const source = file && read(file)
        if (!file) problems.push(`"${label}" names ${name} in its ${cell} cell with no file before it.`)
        else if (source === undefined) problems.push(`"${label}" names ${file}, and there is no such file.`)
        else if (!defines(source, name)) problems.push(`"${label}" names ${name} in ${file}, and ${file} doesn't define it.`)
      }
    }
    if (!row.tests.length) problems.push(`"${label}" names no test that sees it refused.`)
    for (const { file, name } of row.tests) {
      const source = file && read(file)
      if (!file || source === undefined) problems.push(`"${label}" names the test "${name}" with no test file before it.`)
      else if (!testNames(source).includes(name)) problems.push(`"${label}" names the test "${name}", and ${file} has no test of that name.`)
    }
  }
  return problems
}

const readRepoFile = (file: string) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : undefined)

test('step 29: every rule names where each agent keeps it and a test that sees it refused', () => {
  assert.ok(existsSync(RULES), 'docs/rules.md is missing: the investigation\'s table was not committed.')
  const text = readFileSync(RULES, 'utf8')
  const rows = ruleRows(text)
  for (const rule of ['Find the member first', 'One member a chat', 'Late cancellations', 'The waitlist']) {
    assert.ok(rows.some((r) => r.rule.startsWith(rule)), `docs/rules.md has no row for "${rule}".`)
  }
  const problems = rulesProblems(text, readRepoFile)
  assert.deepEqual(problems, [], `docs/rules.md is stale:\n${problems.join('\n')}`)
})

test('step 29: the rules check names a renamed test, a missing function and an empty cell', () => {
  const files: Record<string, string> = {
    'src/a.ts': 'export function kept() {}\nclass Shop {\n  private method(x: number): Promise<void> {\n  }\n}\nexport const LIMIT = 1\nfunction f() {\n  called(1, {\n  })\n}',
    'test/a.test.ts': "test('step 1: kept', () => {})\ntest(\"step 2: it's kept\", () => {})\ntest('step 3: it\\'s kept too', () => {})",
  }
  const table = (cells: string) => `| Rule | Hand | SDK | Test |\n|---|---|---|---|\n| One rule: said | ${cells} |`
  const check = (cells: string) => rulesProblems(table(cells), (file) => files[file])
  assert.deepEqual(
    check("`src/a.ts`: `kept` and `method` | `src/a.ts`: `LIMIT` | `test/a.test.ts`: `step 1: kept`, `step 2: it's kept`, `step 3: it's kept too`"),
    [],
  )
  assert.deepEqual(check('`src/a.ts`: `kept` | `src/a.ts`: `kept` | `test/a.test.ts`: `step 1: renamed`'), [
    '"One rule" names the test "step 1: renamed", and test/a.test.ts has no test of that name.',
  ])
  assert.deepEqual(check('`src/a.ts`: `gone` and `called` | `src/b.ts`: `kept` | `test/a.test.ts`: `step 1: kept`'), [
    '"One rule" names gone in src/a.ts, and src/a.ts doesn\'t define it.',
    '"One rule" names called in src/a.ts, and src/a.ts doesn\'t define it.',
    '"One rule" names src/b.ts, and there is no such file.',
  ])
  assert.deepEqual(check('nothing in code | `kept` | '), [
    '"One rule" names nothing in its hand-written agent cell.',
    '"One rule" names kept in its SDK agent cell with no file before it.',
    '"One rule" names no test that sees it refused.',
  ])
})

test('step 29: NOTES.md is ignored by git, and CLAUDE.md says to read it first after /compact or a resume', () => {
  const lines = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim())
  assert.ok(
    lines.some((l) => l === 'NOTES.md' || l === '/NOTES.md'),
    'NOTES.md is not in .gitignore: half-finished findings could be committed for the whole team.',
  )
  assert.match(
    readFileSync(CLAUDE_MD, 'utf8'),
    /NOTES\.md[^\n]*\/compact[^\n]*resume/,
    'CLAUDE.md does not say to keep findings in NOTES.md and read it first after /compact or a resume.',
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
  assert.ok(git('check-ignore', '-q', 'NOTES.md').ok, 'git does not ignore NOTES.md.')
  assert.equal(git('ls-files', 'NOTES.md').out, '', 'NOTES.md is committed.')
})
