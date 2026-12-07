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

test('fixes after step 22: a class that has started is not booked', () => {
  const studio = new Studio(`${TODAY}T09:00`)
  // Today's 07:00 yoga started two hours ago: refused, and no credit spent.
  assert.throws(() => studio.bookClass('m-101', `c-${TODAY}-0700`), (error: Error) => error instanceof StudioError && /started at 07:00 on 2026-12-07, so it can't be booked/.test(error.message))
  // A class starting this minute has started too.
  assert.throws(() => new Studio(`${TODAY}T07:00`).bookClass('m-101', `c-${TODAY}-0700`), StudioError)
  assert.equal(studio.member('m-101')!.credits, 5)
  assert.deepEqual(studio.bookingsFor('m-101'), [])
  // Today's 12:00 spin, three hours away, is booked as before.
  assert.equal(studio.bookClass('m-101', `c-${TODAY}-1200`).classId, `c-${TODAY}-1200`)
})

test('step 27: joining a waitlist, and what the studio refuses', () => {
  const studio = new Studio(`${TODAY}T09:00`)
  const spin = 'c-2026-12-08-1200' // full
  assert.equal(studio.joinWaitlist('m-101', spin), 1)
  assert.equal(studio.joinWaitlist('m-103', spin), 2)
  assert.deepEqual(studio.waitlist(spin), ['m-101', 'm-103'])
  assert.deepEqual(studio.waitingFor('m-103'), [spin])
  const refused = (memberId: string, classId: string, words: RegExp) =>
    assert.throws(() => studio.joinWaitlist(memberId, classId), (e: Error) => e instanceof StudioError && words.test(e.message))
  refused('m-101', spin, /already on the waitlist/)
  refused('m-999', spin, /No member/)
  refused('m-101', 'c-2026-12-99-1200', /No class/)
  refused('m-101', `c-${TODAY}-1800`, /has places: book it instead/)
  refused('m-102', spin, /no class credits/)
  refused('m-101', `c-${TODAY}-0700`, /started/)
  // A member booked into the class is not also waiting for it.
  studio.searchClasses('2026-12-09', 'yoga')[0].booked = 15
  studio.bookClass('m-104', 'c-2026-12-09-0700')
  refused('m-104', 'c-2026-12-09-0700', /already booked/)
  studio.available = false
  assert.throws(() => studio.joinWaitlist('m-104', spin), StudioUnavailableError)
})

test('step 27: the waitlists are saved with the records, and a save without them still loads', () => {
  const studio = new Studio(TODAY)
  studio.joinWaitlist('m-101', 'c-2026-12-08-1200')
  const records = JSON.parse(JSON.stringify(studio.toJSON()))
  assert.deepEqual(Studio.fromJSON(records, TODAY).waitlist('c-2026-12-08-1200'), ['m-101'])
  delete records.waitlists
  assert.deepEqual(Studio.fromJSON(records, TODAY).waitlist('c-2026-12-08-1200'), [])
})

test('step 27: once a class has started, a cancellation books nobody from its waitlist', () => {
  const studio = new Studio(TODAY)
  const spin = 'c-2026-12-08-1200'
  studio.searchClasses('2026-12-08', 'spin')[0].booked = 15
  const booking = studio.bookClass('m-105', spin)
  studio.joinWaitlist('m-101', spin)
  // The front desk cancels the booking ten minutes into the class.
  const later = Studio.fromJSON(JSON.parse(JSON.stringify(studio.toJSON())), '2026-12-08T12:10')
  later.cancelBooking(booking.id)
  assert.deepEqual(later.bookingsFor('m-101'), [], 'A member was booked from the list into a class that has started.')
  assert.equal(later.member('m-101')!.credits, 5)
  assert.deepEqual(later.waitlist(spin), ['m-101'])
})
