// A chat with the booking agent in the terminal. BOOKING_AGENT=team npm start runs step 19's coordinator and its
// subagents instead of the single agent. From step 20 the chat is saved after each reply: npm start -- --resume goes
// on with it after a restart, and typing edit retypes your last message.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { argv, stdin as input, stdout as output } from 'node:process'
import { CoordinatorAgent, MODEL, type SavedChat, SdkBookingAgent } from './agent.ts'
import { Studio, type StudioRecords } from './studio.ts'

// The SDK's Claude Code would use your own Claude Code sign-in when no key is set: this agent runs on your API key only.
if (!process.env.ANTHROPIC_API_KEY) {
  console.log('No Anthropic API key. Set it with the command in the README, then run npm start again.')
  process.exit(1)
}

/** Where the chat is saved: the studio's records, and the session id with the chat's member. Not in git. */
const SAVED = '.chat'
const team = process.env.BOOKING_AGENT === 'team'
const Agent = team ? CoordinatorAgent : SdkBookingAgent
let agent: SdkBookingAgent
let studio: Studio
if (argv.includes('--resume')) {
  let records: StudioRecords
  let saved: SavedChat
  try {
    records = JSON.parse(readFileSync(`${SAVED}/studio.json`, 'utf8'))
    saved = JSON.parse(readFileSync(`${SAVED}/chat.json`, 'utf8'))
  } catch {
    console.log('No saved chat to resume. Run npm start, and the chat is saved after each reply.')
    process.exit(1)
  }
  // The records come back on today's clock, not the one they were saved on.
  studio = Studio.fromJSON(records, process.env.STUDIO_NOW)
  agent = Agent.restore(studio, saved)
} else {
  studio = new Studio(process.env.STUDIO_NOW)
  agent = new Agent(studio)
}

/** Saves what a session doesn't hold: the studio's records and the chat's member, beside the session's id. */
function save() {
  mkdirSync(SAVED, { recursive: true })
  writeFileSync(`${SAVED}/studio.json`, `${JSON.stringify(studio.toJSON(), null, 2)}\n`)
  writeFileSync(`${SAVED}/chat.json`, `${JSON.stringify(agent.saved(), null, 2)}\n`)
}

const terminal = createInterface({ input, output, prompt: '\nYou: ' })
console.log(`Juniper Street Studio booking assistant (${MODEL}${team ? ', a coordinator and two subagents' : ''}). Type exit to leave, edit to retype your last message.`)
const resumed = agent.saved().session
if (resumed) console.log(`Resuming session ${resumed}, kept by Claude Code in its projects folder on this computer.`)
let editing = false
let shown = resumed
terminal.prompt()
for await (const line of terminal) {
  const text = line.trim()
  if (text === 'exit') break
  if (text === 'edit' && !editing) {
    editing = true
    terminal.setPrompt('\nYour last message, retyped: ')
    terminal.prompt()
    continue
  }
  if (text) {
    try {
      const answer = editing ? await agent.edit(text) : await agent.reply(text)
      console.log(`\nAssistant: ${answer}`)
      save()
      const session = agent.saved().session
      if (session && session !== shown) {
        console.log(`\n(Session ${session}, kept by Claude Code in its projects folder on this computer.)`)
        shown = session
      }
      if (agent instanceof CoordinatorAgent) {
        // A result's usage counts only the coordinator's own requests; its cost counts every agent's.
        const ran = agent.spawned.length ? agent.spawned.join(', ') : 'none'
        console.log(`\n(Subagents this reply: ${ran}. This reply cost $${agent.replyCostUsd.toFixed(3)}, every agent included, Claude Code's estimate.)`)
      } else {
        const { input, cacheWrite, cacheRead, output } = agent.usage
        console.log(`\n(Tokens so far: ${input} input, ${cacheWrite} written to the cache, ${cacheRead} read from it, ${output} output.)`)
      }
    } catch (error) {
      if (/invalid api key|not logged in/i.test(String(error))) {
        console.log('\nNo valid Anthropic API key. Set it with the command in the README, then run npm start again.')
        break
      }
      console.log(`\nThe request failed: ${(error as Error).message}`)
    }
  }
  editing = false
  terminal.setPrompt('\nYou: ')
  terminal.prompt()
}
terminal.close()
