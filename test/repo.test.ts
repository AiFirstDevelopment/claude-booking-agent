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
