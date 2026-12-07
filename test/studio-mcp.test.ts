// Step 30: the team's MCP server over the studio's records, through the MCP SDK's own client, and the project's
// .mcp.json. Nothing here calls Claude or GitHub, and no token is used.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { currentStudio, studioMcpServer } from '../src/studio-mcp.ts'
import { EVAL_NOW } from '../src/eval.ts'
import { Studio } from '../src/studio.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MONDAY = EVAL_NOW.slice(0, 10)

/** A studio with something in every record: a booking, a waitlist and a ticket. */
function busyStudio(): Studio {
  const studio = new Studio(EVAL_NOW)
  studio.bookClass('m-101', `c-${MONDAY}-1800`)
  studio.joinWaitlist('m-103', 'c-2026-12-08-1200')
  studio.handOff('Wants a refund for a class missed through illness.', {
    member_id: 'm-101',
    category: 'refund',
    detail: 'Missed the class through illness.',
    booking_id: null,
    what_to_do: 'Decide whether to return the credit.',
    reason: 'The member asks for a credit back for a missed class.',
  })
  return studio
}

/** A client connected to the server in memory, on the studio given. */
async function connect(studio: Studio) {
  const server = studioMcpServer(() => studio)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

const text = (result: unknown) => ((result as { content: { text: string }[] }).content).map((c) => c.text).join('')

/** A resource's text. */
const body = (read: { contents: unknown[] }) => (read.contents[0] as { text: string }).text

test("step 30: the server lists the timetable and the open tickets, and the eval's Monday has its four classes", async () => {
  const client = await connect(new Studio(EVAL_NOW))
  const uris = (await client.listResources()).resources.map((r) => r.uri)
  assert.ok(uris.includes(`studio://timetable/${MONDAY}`), `No timetable resource for ${MONDAY}: ${uris.join(', ')}`)
  assert.ok(uris.includes('studio://tickets/open'), `No open tickets resource: ${uris.join(', ')}`)
  const templates = (await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate)
  assert.deepEqual(templates, ['studio://timetable/{date}'])

  const read = await client.readResource({ uri: `studio://timetable/${MONDAY}` })
  const classes = JSON.parse(body(read)) as { id: string }[]
  assert.deepEqual(classes.map((c) => c.id), [`c-${MONDAY}-0700`, `c-${MONDAY}-1200`, `c-${MONDAY}-1800`, `c-${MONDAY}-1900`])

  // Every studio:// address the README gives as an example is one the server reads.
  const examples = [...new Set(readFileSync(join(ROOT, 'README.md'), 'utf8').match(/studio:\/\/[a-z]+\/[A-Za-z0-9-]+/g) ?? [])]
  assert.ok(examples.length >= 2, 'The README gives no studio:// example.')
  for (const uri of examples) {
    const contents = await client.readResource({ uri }).catch((error: Error) => assert.fail(`The README's ${uri} does not read: ${error.message}`))
    assert.ok(contents.contents.length, `The README's ${uri} reads nothing.`)
  }
  await client.close()
})

test('step 30: the server has exactly two tools, class_roster and open_tickets, each read-only and saying what it returns', async () => {
  const client = await connect(new Studio(EVAL_NOW))
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['class_roster', 'open_tickets'])
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} is not marked read-only.`)
    assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} is not marked as changing nothing.`)
    assert.match(tool.description ?? '', /^Returns /, `${tool.name}'s description does not start with what it returns.`)
    assert.match(tool.description ?? '', /live record/, `${tool.name}'s description does not say it is the studio's live record.`)
    assert.match(tool.description ?? '', /not the seed data in src\/studio\.ts/, `${tool.name}'s description does not say it is not the seed file.`)
  }
  await client.close()
})

test('step 30: a call that would book, cancel or change anything is refused, and no call changes the records', async () => {
  const studio = busyStudio()
  const before = JSON.stringify(studio.toJSON())
  const client = await connect(studio)
  const reads = [
    () => client.callTool({ name: 'class_roster', arguments: {} }),
    () => client.callTool({ name: 'class_roster', arguments: { from: MONDAY, days: 2 } }),
    () => client.callTool({ name: 'open_tickets', arguments: {} }),
    () => client.readResource({ uri: `studio://timetable/${MONDAY}` }),
    () => client.readResource({ uri: 'studio://tickets/open' }),
  ]
  for (const read of reads) {
    await read()
    assert.equal(JSON.stringify(studio.toJSON()), before, 'A read changed the studio\'s records.')
  }
  const writes = [
    { name: 'book_class', arguments: { member_id: 'm-103', class_id: `c-${MONDAY}-1900` } },
    { name: 'cancel_booking', arguments: { booking_id: 'b-1' } },
    { name: 'join_waitlist', arguments: { member_id: 'm-104', class_id: 'c-2026-12-08-1200' } },
    { name: 'hand_off', arguments: { reason: 'test' } },
  ]
  for (const write of writes) {
    const result = await client.callTool(write).catch((error: Error) => ({ isError: true, content: [{ type: 'text', text: error.message }] }))
    assert.equal((result as { isError?: boolean }).isError, true, `${write.name} was not refused: ${text(result)}`)
    assert.equal(JSON.stringify(studio.toJSON()), before, `${write.name} changed the studio's records.`)
  }
  await client.close()
})

test("step 30: class_roster says which classes are full this week, and open_tickets gives the front desk's tickets", async () => {
  const studio = busyStudio()
  const client = await connect(studio)
  const roster = JSON.parse(text(await client.callTool({ name: 'class_roster', arguments: {} }))) as { id: string; full: boolean; waitlist: number }[]
  assert.equal(roster.length, 28)
  assert.deepEqual(roster.filter((c) => c.full).map((c) => c.id), ['c-2026-12-08-1200'])
  assert.equal(roster.find((c) => c.id === 'c-2026-12-08-1200')?.waitlist, 1)
  const day = JSON.parse(text(await client.callTool({ name: 'class_roster', arguments: { from: MONDAY, days: 1 } }))) as unknown[]
  assert.equal(day.length, 4)
  assert.deepEqual(JSON.parse(text(await client.callTool({ name: 'open_tickets', arguments: {} }))), studio.tickets)
  const tickets = await client.readResource({ uri: 'studio://tickets/open' })
  assert.deepEqual(JSON.parse(body(tickets)), studio.tickets)
  await client.close()
})

test('step 30: the server reads the saved records when a chat has saved some, on the clock STUDIO_NOW gives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-mcp-'))
  try {
    const saved = join(dir, 'studio.json')
    assert.equal(currentStudio(EVAL_NOW, saved).tickets.length, 0, 'With nothing saved, the seeded studio has no tickets.')
    writeFileSync(saved, JSON.stringify(busyStudio().toJSON()))
    const studio = currentStudio(EVAL_NOW, saved)
    assert.equal(studio.tickets.length, 1)
    assert.equal(studio.today, MONDAY)
    // .mcp.json passes an empty STUDIO_NOW when the variable isn't set: the computer's clock, as new Studio() has.
    assert.equal(currentStudio('', join(dir, 'none.json')).today, new Studio().today)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

interface McpConfig {
  mcpServers: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; type?: string; url?: string; headers?: Record<string, string> }>
}

/** A ${NAME} or ${NAME:-default} reference to a variable, and nothing else. */
const REFERENCE = /^\$\{[A-Z_][A-Z0-9_]*(:-[^}]*)?\}$/

/** A ${NAME} reference with no default: a header's default would be a literal sent to the server. */
const BARE_REFERENCE = /^\$\{[A-Z_][A-Z0-9_]*\}$/

/** Every env or headers value that isn't a reference (after a header's scheme word, such as Bearer): each a literal. */
function literalSecrets(config: McpConfig): string[] {
  const found: string[] = []
  for (const [name, server] of Object.entries(config.mcpServers)) {
    for (const [key, value] of Object.entries(server.env ?? {})) {
      if (!REFERENCE.test(value)) found.push(`${name}.env.${key}`)
    }
    for (const [key, value] of Object.entries(server.headers ?? {})) {
      if (!BARE_REFERENCE.test(value.replace(/^(Bearer|Basic|token)\s+/i, ''))) found.push(`${name}.headers.${key}`)
    }
  }
  return found
}

const mcpConfig = () => JSON.parse(readFileSync(join(ROOT, '.mcp.json'), 'utf8')) as McpConfig

test('step 30: .mcp.json shares the studio server and GitHub\'s, and holds no literal secret', () => {
  const config = mcpConfig()
  assert.deepEqual(Object.keys(config.mcpServers).sort(), ['github', 'studio'])
  assert.deepEqual(literalSecrets(config), [], 'A value in .mcp.json is a literal, not a ${...} reference.')
  const { studio, github } = config.mcpServers
  assert.equal(studio.command, 'npx')
  assert.deepEqual(studio.args, ['tsx', 'src/studio-mcp.ts'])
  assert.equal(github.type, 'http')
  assert.equal(github.url, 'https://api.githubcopilot.com/mcp/')
  assert.equal(github.headers?.Authorization, 'Bearer ${STUDIO_GITHUB_TOKEN}')
})

test('step 30: the secret check catches a pasted token, a literal env value, a header with no reference and a token as a default', () => {
  const config = mcpConfig()
  const pasted = structuredClone(config)
  pasted.mcpServers.github.headers!.Authorization = 'Bearer ghp_pasted_just_to_test'
  assert.deepEqual(literalSecrets(pasted), ['github.headers.Authorization'])
  const env = structuredClone(config)
  env.mcpServers.studio.env!.STUDIO_TOKEN = 'abc123'
  assert.deepEqual(literalSecrets(env), ['studio.env.STUDIO_TOKEN'])
  const mixed = structuredClone(config)
  mixed.mcpServers.github.headers!['X-Key'] = 'key-${STUDIO_GITHUB_TOKEN}'
  assert.deepEqual(literalSecrets(mixed), ['github.headers.X-Key'])
  const fallback = structuredClone(config)
  fallback.mcpServers.github.headers!.Authorization = 'Bearer ${STUDIO_GITHUB_TOKEN:-ghp_pasted_as_a_default}'
  assert.deepEqual(literalSecrets(fallback), ['github.headers.Authorization'])
})

test('step 30: the command .mcp.json gives starts the server on stdio', async () => {
  const { studio } = mcpConfig().mcpServers
  const transport = new StdioClientTransport({
    command: studio.command!,
    args: studio.args,
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', STUDIO_NOW: EVAL_NOW },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(transport)
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ['class_roster', 'open_tickets'])
    // A checkout with a saved chat serves its records, so only the tickets resource is certain to be listed.
    assert.ok((await client.listResources()).resources.some((r) => r.uri === 'studio://tickets/open'))
  } finally {
    await client.close()
  }
})
