// The studio's website: one page with a chat box, and the endpoint the chat box talks to. Each browser's chat gets its
// own agent, so two members never share a chat or a member match; the studio, and so its bookings, is the same for all.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { SdkBookingAgent } from './agent.ts'
import { Studio } from './studio.ts'

/** The longest message a member can send, in characters. */
export const MAX_MESSAGE_CHARS = 500
/** The most chats kept at once: past it, the chat used longest ago is forgotten. */
export const MAX_CHATS = 200
const MAX_BODY_BYTES = 4096

/** The page and its two files, the only files the server sends. */
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/site.css': ['site.css', 'text/css; charset=utf-8'],
  '/chat.js': ['chat.js', 'text/javascript; charset=utf-8'],
}

/** One browser's chat: its agent, what was said, and whether a reply is on its way. */
interface WebChat {
  agent: SdkBookingAgent
  transcript: { from: 'member' | 'studio'; text: string }[]
  busy: boolean
}

/** The chat's id from the browser's cookie, if it sent one. */
const cookieChat = (req: IncomingMessage) => /(?:^|;\s*)chat=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]

const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  })
  res.end(JSON.stringify(body))
}

/** The request's body, or undefined when it is larger than MAX_BODY_BYTES. */
async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The website for one studio. Chats live in this process's memory, and each agent resumes its Claude Code session from
 * this computer's session files: one server process on one machine. `run` is the SDK's query(), or the tests' stand-in.
 */
export function createWebsite(studio: Studio, run = query) {
  const chats = new Map<string, WebChat>()
  const files = Object.fromEntries(
    Object.entries(FILES).map(([path, [file, type]]) => [path, [readFileSync(new URL(`../public/${file}`, import.meta.url)), type] as const]),
  )

  /** The browser's chat, or a new one with a new id when it has none the server knows. */
  const chatFor = (req: IncomingMessage) => {
    const id = cookieChat(req)
    const chat = id ? chats.get(id) : undefined
    if (id && chat) {
      chats.delete(id) // Kept in order of last use, so the first is the one used longest ago.
      chats.set(id, chat)
      return { id, chat, isNew: false }
    }
    if (chats.size >= MAX_CHATS) {
      // The chat used longest ago that is not waiting for a reply, so no member loses a chat mid-answer.
      const idle = [...chats].find(([, c]) => !c.busy)?.[0] ?? chats.keys().next().value!
      chats.delete(idle)
    }
    const created = { agent: new SdkBookingAgent(studio, run), transcript: [], busy: false }
    const newId = randomUUID()
    chats.set(newId, created)
    return { id: newId, chat: created, isNew: true }
  }

  return createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    const file = files[path]
    if (req.method === 'GET' && file) {
      res.writeHead(200, {
        'content-type': file[1],
        // The page runs only its own script and style, and talks only to this server.
        'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      })
      res.end(file[0])
      return
    }
    if (path !== '/api/chat') return send(res, 404, { error: 'Not found.' })

    // What was said so far in this browser's chat, so a reloaded page shows it again.
    if (req.method === 'GET') {
      const id = cookieChat(req)
      return send(res, 200, { transcript: (id && chats.get(id)?.transcript) || [] })
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST.' })
    // Only JSON: another site's page can't send JSON here without the browser asking this server first, which it
    // never allows, and the cookie is SameSite=Strict, so it is never sent from another site's page either.
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'Send JSON with a message.' })

    const body = await readBody(req)
    if (body === undefined) return send(res, 413, { error: `A message can be at most ${MAX_MESSAGE_CHARS} characters.` })
    let message: unknown
    try {
      message = JSON.parse(body).message
    } catch {
      return send(res, 400, { error: 'Send JSON with a message.' })
    }
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text) return send(res, 400, { error: 'Type a message first.' })
    if (text.length > MAX_MESSAGE_CHARS) return send(res, 413, { error: `A message can be at most ${MAX_MESSAGE_CHARS} characters.` })

    const { id, chat, isNew } = chatFor(req)
    // The cookie names the chat; the page's script never reads it.
    const cookie = isNew ? { 'set-cookie': `chat=${id}; HttpOnly; SameSite=Strict; Path=/` } : undefined
    if (chat.busy) return send(res, 409, { error: 'Wait for the answer to your last message.' }, cookie)
    chat.busy = true
    try {
      const reply = await chat.agent.reply(text)
      chat.transcript.push({ from: 'member', text }, { from: 'studio', text: reply })
      send(res, 200, { reply }, cookie)
    } catch (error) {
      // The details stay in the server's log; the member is told plainly.
      console.error(`Chat ${id}: ${(error as Error).message}`)
      send(res, 502, { error: 'Sorry, the assistant could not answer just now. Please try again in a moment.' }, cookie)
    } finally {
      chat.busy = false
    }
  })
}
