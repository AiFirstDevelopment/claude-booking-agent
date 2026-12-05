// npm run web: the studio's website on this computer, at http://localhost:3000 (PORT changes the port).
import { MODEL } from './agent.ts'
import { Studio } from './studio.ts'
import { createWebsite } from './web.ts'

// The key stays on the server: the page never sees it. Without one, Claude Code would use your own sign-in instead.
if (!process.env.ANTHROPIC_API_KEY) {
  console.log('No Anthropic API key. Set it with the command in the README, then run npm run web again.')
  process.exit(1)
}
const port = Number(process.env.PORT ?? 3000)
// STUDIO_NOW (YYYY-MM-DDTHH:MM) sets the studio's clock; otherwise it is the computer's.
const website = createWebsite(new Studio(process.env.STUDIO_NOW))
// Only this computer can reach it: see the README before putting it online.
website.listen(port, '127.0.0.1', () => {
  console.log(`Juniper Street Studio's website (${MODEL}): http://localhost:${port}  Press Ctrl+C to stop.`)
})
