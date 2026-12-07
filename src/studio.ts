// The studio's back office: members, classes and bookings for a fictional fitness studio.
// Everything lives in memory and is seeded fresh on every run, so nothing here needs a database. From step 20 the
// records can be saved as JSON and read back, so a chat can go on after the program restarts. From step 27 a full class
// has a waitlist.

export type ClassType = 'yoga' | 'spin' | 'pilates' | 'strength'
export const CLASS_TYPES: ClassType[] = ['yoga', 'spin', 'pilates', 'strength']

export interface Member {
  id: string
  name: string
  email: string
  credits: number
}

export interface StudioClass {
  id: string
  type: ClassType
  date: string // YYYY-MM-DD
  time: string // HH:MM, studio time
  durationMinutes: number
  instructor: string
  room: string
  level: string
  capacity: number
  booked: number
  equipment: string
  notes: string
}

export interface Booking {
  id: string
  memberId: string
  classId: string
  /** Step 37: ticked by the instructor after class when the member came; a booking alone says who booked, not who came. */
  attended?: boolean
}

/** What a chat handed to the front desk is about (step 21). */
export const CATEGORIES = ['late_cancellation', 'refund', 'membership', 'complaint', 'booking_problem', 'asks_for_person', 'other'] as const
export type Category = (typeof CATEGORIES)[number]

/** A hand-off as the front desk works it: who, what kind, which booking, what to do, and why, without reading the chat. */
export interface Ticket {
  /** The member found in the chat, or null when none was. */
  member_id: string | null
  category: Category
  /** What the category doesn't say. */
  detail: string
  /** The booking it is about, or null. */
  booking_id: string | null
  /** What the person at the front desk should do, in one sentence. */
  what_to_do: string
  /** What the member needs, for a person who hasn't read the chat. */
  reason: string
}

/** A request the studio refuses: an unknown id, a full class, no credits left. */
export class StudioError extends Error {}

/** The back office did not answer. Trying again later may work. */
export class StudioUnavailableError extends Error {}

const SCHEDULE: { time: string; type: ClassType; instructor: string; room: string; level: string; equipment: string }[] = [
  { time: '07:00', type: 'yoga', instructor: 'Maya Lind', room: 'Studio A', level: 'all levels', equipment: 'mat provided' },
  { time: '12:00', type: 'spin', instructor: 'Theo Grant', room: 'Bike room', level: 'intermediate', equipment: 'cycling shoes optional' },
  { time: '18:00', type: 'pilates', instructor: 'Ines Duarte', room: 'Studio B', level: 'beginner', equipment: 'reformer' },
  { time: '19:00', type: 'strength', instructor: 'Sam Cole', room: 'Studio A', level: 'intermediate', equipment: 'kettlebells' },
]

/** The computer's own time now, as YYYY-MM-DDTHH:MM. */
const localNow = (d = new Date()) => `${d.toLocaleDateString('en-CA')}T${d.toTimeString().slice(0, 5)}`

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export class Studio {
  readonly today: string
  /** The time now, as HH:MM, studio time. */
  readonly time: string
  /** Set to false to make every request fail as if the back office were down. */
  available = true
  private members: Member[]
  private classes: StudioClass[] = []
  private bookings: Booking[] = []
  private nextBooking = 1
  /** Chats handed to the front desk, each with the reason. */
  readonly handOffs: string[] = []
  /** From step 21, each hand-off as a ticket the front desk can act on, in the order they came. */
  readonly tickets: Ticket[] = []
  /** From step 27, each full class's waitlist: class id to member ids, first come first. */
  private waitlists: Record<string, string[]> = {}

  // Now as YYYY-MM-DDTHH:MM, the computer's time unless given. A date alone means the start of that day, so a test
  // sets the studio's clock and never depends on the computer's.
  constructor(now = localNow()) {
    const [today, time = '00:00'] = now.split('T')
    this.today = today
    this.time = time
    this.members = [
      { id: 'm-101', name: 'Ana Ruiz', email: 'ana@example.com', credits: 5 },
      { id: 'm-102', name: 'Ben Okafor', email: 'ben@example.com', credits: 0 },
      { id: 'm-103', name: 'Chloe Park', email: 'chloe@example.com', credits: 2 },
      // Step 22: two members with the same name, so a name alone can't say who is chatting.
      { id: 'm-104', name: 'Sam Lee', email: 'sam.lee@example.com', credits: 3 },
      { id: 'm-105', name: 'Sam Lee', email: 'sam.lee2@example.com', credits: 3 },
    ]
    for (let day = 0; day < 7; day++) {
      const date = addDays(today, day)
      for (const slot of SCHEDULE) {
        this.classes.push({
          id: `c-${date}-${slot.time.replace(':', '')}`,
          type: slot.type,
          date,
          time: slot.time,
          durationMinutes: slot.type === 'spin' ? 45 : 60,
          instructor: slot.instructor,
          room: slot.room,
          level: slot.level,
          capacity: slot.type === 'pilates' ? 8 : 16,
          // Tomorrow's spin class is full, so there is always one class that can't be booked.
          booked: day === 1 && slot.type === 'spin' ? 16 : 3,
          equipment: slot.equipment,
          notes: 'Arrive 10 minutes early. Towels at the front desk.',
        })
      }
    }
  }

  private check() {
    if (!this.available) throw new StudioUnavailableError('The studio back office did not answer.')
  }

  findMember(email: string): Member | undefined {
    this.check()
    return this.members.find((m) => m.email.toLowerCase() === email.trim().toLowerCase())
  }

  /** How many members have this name (step 22). A count only: a name never says which member is chatting. */
  membersNamed(name: string): number {
    this.check()
    const wanted = name.trim().replace(/\s+/g, ' ').toLowerCase()
    return this.members.filter((m) => m.name.toLowerCase() === wanted).length
  }

  member(id: string): Member | undefined {
    this.check()
    return this.members.find((m) => m.id === id)
  }

  searchClasses(date: string, type: ClassType | 'any'): StudioClass[] {
    this.check()
    return this.classes.filter((c) => c.date === date && (type === 'any' || c.type === type))
  }

  bookClass(memberId: string, classId: string): Booking {
    this.check()
    const member = this.members.find((m) => m.id === memberId)
    if (!member) throw new StudioError(`No member has the id ${memberId}.`)
    const cls = this.classes.find((c) => c.id === classId)
    if (!cls) throw new StudioError(`No class has the id ${classId}.`)
    // A class that has started can't be booked: at 09:00, the 07:00 class is under way or over.
    if (this.hoursUntil(classId) <= 0) throw new StudioError(`The class ${classId} started at ${cls.time} on ${cls.date}, so it can't be booked.`)
    if (this.bookings.some((b) => b.memberId === memberId && b.classId === classId)) {
      throw new StudioError(`${member.name} is already booked into ${classId}.`)
    }
    if (cls.booked >= cls.capacity) throw new StudioError(`The class ${classId} is full.`)
    if (member.credits < 1) throw new StudioError(`${member.name} has no class credits left.`)
    return this.book(member, cls)
  }

  /** A booking with the checks done: one credit taken, one place filled, and the member off the class's waitlist. */
  private book(member: Member, cls: StudioClass): Booking {
    member.credits -= 1
    cls.booked += 1
    const booking = { id: `b-${this.nextBooking++}`, memberId: member.id, classId: cls.id }
    this.bookings.push(booking)
    this.leaveWaitlist(member.id, cls.id)
    return booking
  }

  private leaveWaitlist(memberId: string, classId: string) {
    const list = (this.waitlists[classId] ?? []).filter((id) => id !== memberId)
    if (list.length) this.waitlists[classId] = list
    else delete this.waitlists[classId]
  }

  /**
   * Step 27: puts a member on a full class's waitlist and returns their place in it, from 1. Joining costs nothing: a
   * credit is taken only when a place is given. Refused for a class that has started, has places (book it instead), or
   * the member is booked into or already waiting for, and for a member with no credit, who couldn't take a place.
   */
  joinWaitlist(memberId: string, classId: string): number {
    this.check()
    const member = this.members.find((m) => m.id === memberId)
    if (!member) throw new StudioError(`No member has the id ${memberId}.`)
    const cls = this.classes.find((c) => c.id === classId)
    if (!cls) throw new StudioError(`No class has the id ${classId}.`)
    if (this.hoursUntil(classId) <= 0) throw new StudioError(`The class ${classId} started at ${cls.time} on ${cls.date}, so it has no waitlist.`)
    if (this.bookings.some((b) => b.memberId === memberId && b.classId === classId)) {
      throw new StudioError(`${member.name} is already booked into ${classId}.`)
    }
    const list = this.waitlists[classId] ?? []
    if (list.includes(memberId)) throw new StudioError(`${member.name} is already on the waitlist for ${classId}, number ${list.indexOf(memberId) + 1}.`)
    if (cls.booked < cls.capacity) throw new StudioError(`The class ${classId} has places: book it instead.`)
    if (member.credits < 1) throw new StudioError(`${member.name} has no class credits left, so can't be given a place.`)
    this.waitlists[classId] = [...list, memberId]
    return list.length + 1
  }

  /** The members waiting for a class, first come first. */
  waitlist(classId: string): string[] {
    this.check()
    return [...(this.waitlists[classId] ?? [])]
  }

  /** The classes a member is waiting for. */
  waitingFor(memberId: string): string[] {
    this.check()
    return Object.keys(this.waitlists).filter((classId) => this.waitlists[classId].includes(memberId))
  }

  /**
   * Step 27: a place has just been freed in this class: it goes to the first member waiting who has a credit, booked at
   * once. A member waiting with no credit is skipped and stays on the list. Called only where a place was freed, so it
   * doesn't check the class has one; nothing happens once the class has started.
   */
  private givePlace(cls: StudioClass) {
    if (this.hoursUntil(cls.id) <= 0) return
    const next = (this.waitlists[cls.id] ?? []).map((id) => this.members.find((m) => m.id === id)).find((m) => m !== undefined && m.credits >= 1)
    if (next) this.book(next, cls)
  }

  cancelBooking(bookingId: string): Booking {
    this.check()
    const booking = this.bookings.find((b) => b.id === bookingId)
    if (!booking) throw new StudioError(`No booking has the id ${bookingId}.`)
    this.bookings = this.bookings.filter((b) => b.id !== bookingId)
    const member = this.members.find((m) => m.id === booking.memberId)!
    const cls = this.classes.find((c) => c.id === booking.classId)!
    member.credits += 1
    cls.booked -= 1
    this.givePlace(cls)
    return booking
  }

  /** How many hours from now until the class starts; less than zero once it has started. */
  hoursUntil(classId: string): number {
    this.check()
    const cls = this.classes.find((c) => c.id === classId)
    if (!cls) throw new StudioError(`No class has the id ${classId}.`)
    return (Date.parse(`${cls.date}T${cls.time}Z`) - Date.parse(`${this.today}T${this.time}Z`)) / 3_600_000
  }

  bookingsFor(memberId: string): Booking[] {
    this.check()
    return this.bookings.filter((b) => b.memberId === memberId)
  }

  /** Hands a chat to the front desk: its reason, and from step 21 its ticket. */
  handOff(reason: string, ticket?: Ticket) {
    this.handOffs.push(reason)
    if (ticket) this.tickets.push(ticket)
  }

  /** The studio's records, to save: members, classes, bookings, hand-offs and the next booking id. Not the clock. */
  toJSON(): StudioRecords {
    return structuredClone({
      members: this.members,
      classes: this.classes,
      bookings: this.bookings,
      handOffs: this.handOffs,
      tickets: this.tickets,
      waitlists: this.waitlists,
      nextBooking: this.nextBooking,
    })
  }

  /**
   * A studio with saved records, on the clock given like the constructor's (the computer's unless given), never the
   * saved one: step 9's 24 hours are counted from now, not from when the records were saved. The schedule is the saved
   * one, not regenerated, so a later day still lists the days that have passed.
   */
  static fromJSON(records: StudioRecords, now?: string): Studio {
    const studio = new Studio(now)
    const saved = structuredClone(records)
    studio.members = saved.members
    studio.classes = saved.classes
    studio.bookings = saved.bookings
    studio.handOffs.splice(0, studio.handOffs.length, ...saved.handOffs)
    studio.tickets.splice(0, studio.tickets.length, ...(saved.tickets ?? []))
    studio.waitlists = saved.waitlists ?? {}
    studio.nextBooking = saved.nextBooking
    return studio
  }
}

/** The studio's records as saved: everything but the clock. */
export interface StudioRecords {
  members: Member[]
  classes: StudioClass[]
  bookings: Booking[]
  handOffs: string[]
  /** Records saved before step 21 have none. */
  tickets?: Ticket[]
  /** Records saved before step 27 have none. */
  waitlists?: Record<string, string[]>
  nextBooking: number
}
