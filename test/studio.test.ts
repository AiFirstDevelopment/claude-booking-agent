import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Studio, StudioError, StudioUnavailableError } from '../src/studio.ts'

const TODAY = '2026-12-07'

test('a week of classes, four a day', () => {
  const studio = new Studio(TODAY)
  assert.equal(studio.searchClasses(TODAY, 'any').length, 4)
  assert.equal(studio.searchClasses('2026-12-13', 'yoga').length, 1)
  assert.equal(studio.searchClasses('2026-12-14', 'any').length, 0)
})

test('a booking uses a credit and a cancellation gives it back', () => {
  const studio = new Studio(TODAY)
  const ana = studio.findMember('ANA@example.com ')!
  const booking = studio.bookClass(ana.id, `c-${TODAY}-0700`)
  assert.equal(ana.credits, 4)
  assert.deepEqual(studio.bookingsFor(ana.id), [booking])
  studio.cancelBooking(booking.id)
  assert.equal(ana.credits, 5)
})

test('the studio refuses what it cannot do', () => {
  const studio = new Studio(TODAY)
  assert.throws(() => studio.bookClass('m-102', `c-${TODAY}-0700`), StudioError) // no credits
  assert.throws(() => studio.bookClass('m-101', 'c-2026-12-08-1200'), StudioError) // full
  assert.throws(() => studio.bookClass('m-999', `c-${TODAY}-0700`), StudioError)
  studio.available = false
  assert.throws(() => studio.findMember('ana@example.com'), StudioUnavailableError)
})
