// A stand-in for the Message Batches API (step 33), and for the Messages API calls --sample makes. A test scripts each
// batch's results (in the order the API returns them, which need not be the requests') and how many polls it takes to
// end; the fake records every batch created and every Messages call, and checks each request's custom_id.
import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import type { Sort } from '../src/overnight.ts'

type Result = Anthropic.Messages.MessageBatchResult
type Scripted = { custom_id: string; result: Result }

/** A message whose text is this sort as JSON, as structured outputs return it. */
export function sortMessage(sort: Sort, usage = { input_tokens: 1000, output_tokens: 200 }): Anthropic.Messages.Message {
  return {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: JSON.stringify(sort), citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage,
  } as unknown as Anthropic.Messages.Message
}

export const succeeded = (custom_id: string, sort: Sort): Scripted => ({ custom_id, result: { type: 'succeeded', message: sortMessage(sort) } })
export const serverError = (custom_id: string): Scripted => ({
  custom_id,
  result: { type: 'errored', error: { type: 'error', request_id: null, error: { type: 'api_error', message: 'Internal server error' } } },
})
export const invalidRequest = (custom_id: string, message = 'max_tokens: must be at least 1'): Scripted => ({
  custom_id,
  result: { type: 'errored', error: { type: 'error', request_id: null, error: { type: 'invalid_request_error', message } } },
})
export const expired = (custom_id: string): Scripted => ({ custom_id, result: { type: 'expired' } })

const CUSTOM_ID = /^[a-zA-Z0-9_-]{1,64}$/

export class FakeBatches {
  /** Every batch created: its requests, as sent. */
  readonly created: Anthropic.Messages.BatchCreateParams['requests'][] = []
  /** Every Messages API call. */
  readonly messageCalls: Anthropic.Messages.MessageCreateParamsNonStreaming[] = []
  retrieves = 0
  private polls = new Map<string, number>()

  /**
   * @param batches each batch's results, in order of creation: a list, or made from the requests sent
   * @param pollsToEnd how many retrieves a batch answers in_progress before ended
   */
  constructor(
    private batches: (Scripted[] | ((requests: Anthropic.Messages.BatchCreateParams['requests']) => Scripted[]))[] = [],
    private pollsToEnd = 2,
    private messages: Anthropic.Messages.Message[] = [],
  ) {}

  private batch(id: string, ended: boolean, count: number): Anthropic.Messages.MessageBatch {
    return {
      id,
      type: 'message_batch',
      processing_status: ended ? 'ended' : 'in_progress',
      request_counts: { processing: ended ? 0 : count, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
      archived_at: null,
      cancel_initiated_at: null,
      created_at: '2026-12-07T22:00:00Z',
      ended_at: ended ? '2026-12-07T22:40:00Z' : null,
      expires_at: '2026-12-08T22:00:00Z',
      results_url: ended ? `https://example.invalid/${id}/results` : null,
    }
  }

  readonly client = {
    messages: {
      create: async (params: Anthropic.Messages.MessageCreateParamsNonStreaming) => {
        this.messageCalls.push(params)
        const next = this.messages.shift()
        assert.ok(next, 'A Messages API call that no scripted message answers.')
        return next
      },
      batches: {
        create: async (params: Anthropic.Messages.BatchCreateParams) => {
          for (const r of params.requests) assert.match(r.custom_id, CUSTOM_ID, `custom_id ${r.custom_id} breaks the API's pattern`)
          assert.equal(new Set(params.requests.map((r) => r.custom_id)).size, params.requests.length, 'custom_ids must be unique')
          this.created.push(params.requests)
          const id = `msgbatch_${this.created.length}`
          this.polls.set(id, 0)
          return this.batch(id, false, params.requests.length)
        },
        retrieve: async (id: string) => {
          this.retrieves++
          const n = (this.polls.get(id) ?? 0) + 1
          this.polls.set(id, n)
          return this.batch(id, n >= this.pollsToEnd, this.created[Number(id.split('_')[1]) - 1].length)
        },
        results: async (id: string) => {
          const index = Number(id.split('_')[1]) - 1
          assert.ok((this.polls.get(id) ?? 0) >= this.pollsToEnd, 'Results read before the batch ended.')
          const script = this.batches[index]
          assert.ok(script, `No results scripted for batch ${index + 1}.`)
          const lines = typeof script === 'function' ? script(this.created[index]) : script
          return (async function* () {
            for (const line of lines) yield line
          })()
        },
      },
    },
  }
}
