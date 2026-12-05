// A chat with the booking agent in the terminal.
import { createInterface } from 'node:readline'
import { stdin as input, stdout as output } from 'node:process'
import { MODEL, SdkBookingAgent } from './agent.ts'
import { Studio } from './studio.ts'

// The SDK's Claude Code would use your own Claude Code sign-in when no key is set: this agent runs on your API key only.
if (!process.env.ANTHROPIC_API_KEY) {
  console.log('No Anthropic API key. Set it with the command in the README, then run npm start again.')
  process.exit(1)
}
const agent = new SdkBookingAgent(new Studio())
const terminal = createInterface({ input, output, prompt: '\nYou: ' })
console.log(`Juniper Street Studio booking assistant (${MODEL}). Type exit to leave.`)
terminal.prompt()
for await (const line of terminal) {
  const text = line.trim()
  if (text === 'exit') break
  if (text) {
    try {
      console.log(`\nAssistant: ${await agent.reply(text)}`)
      const { input, cacheWrite, cacheRead, output } = agent.usage
      console.log(`\n(Tokens so far: ${input} input, ${cacheWrite} written to the cache, ${cacheRead} read from it, ${output} output.)`)
    } catch (error) {
      if (/invalid api key|not logged in/i.test(String(error))) {
        console.log('\nNo valid Anthropic API key. Set it with the command in the README, then run npm start again.')
        break
      }
      console.log(`\nThe request failed: ${(error as Error).message}`)
    }
  }
  terminal.prompt()
}
terminal.close()
