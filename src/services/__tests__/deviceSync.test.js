// e2e1220: after a Google sign-in, what was logged on the device moves to the
// account (services/deviceSync.js): each item once, refused items dropped,
// the rest kept for the next try, and the account's goals win.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mockAuth, mockUser } from '../../test/mocks/firebase.js'
import * as db from '../db.js'
import { readData, hasDeviceData } from '../localDb.js'
import { moveDeviceDataToAccount } from '../deviceSync.js'

const reply = (status, body = { ok: true }) => ({ ok: status < 400, status, json: () => Promise.resolve(body) })

// Fills the device store while signed out
async function logOnDevice() {
  mockAuth.currentUser = null
  await db.addDrink({ drink_type: 'beer', std_drinks: 1, created_at: new Date(Date.now() - 7200000).toISOString() })
  await db.addDrink({ drink_type: 'wine', std_drinks: 1.5, note: 'dinner' })
  await db.markAlcoholFree('2020-01-01') // far too old: the server refuses it (400)
  await db.addUserTrigger('After work', 'a walk')
  await db.saveGoals({ daily_limit: 2, weekly_limit: 10 })
  mockAuth.currentUser = mockUser
}

// The requests the sync made: [method, path, body]
const calls = () => global.fetch.mock.calls.map(([path, options]) => [options.method || 'GET', path, options.body ? JSON.parse(options.body) : null])

describe('moveDeviceDataToAccount', () => {
  beforeEach(() => {
    localStorage.clear()
    global.fetch.mockReset()
  })
  afterEach(() => {
    mockAuth.currentUser = mockUser
    localStorage.clear()
  })

  it('sends every item once, oldest drink first, fills only empty goals, then empties the device', async () => {
    await logOnDevice()
    global.fetch
      .mockResolvedValueOnce(reply(201, { id: 1 }))                // beer
      .mockResolvedValueOnce(reply(201, { id: 2 }))                // wine
      .mockResolvedValueOnce(reply(400, { error: 'day is too long ago' })) // old alcohol-free mark: dropped
      .mockResolvedValueOnce(reply(201))                           // trigger
      .mockResolvedValueOnce(reply(200, { weekly_limit: 14, daily_limit: null, af_days_goal: null, settings: {} })) // account goals
      .mockResolvedValueOnce(reply(200))                           // save goals

    expect(await moveDeviceDataToAccount()).toBe(true)

    const made = calls()
    expect(made.map(([method, path]) => `${method} ${path}`)).toEqual([
      'POST /.netlify/functions/api-drinks',
      'POST /.netlify/functions/api-drinks',
      'POST /.netlify/functions/api-af-days',
      'POST /.netlify/functions/api-triggers',
      'GET /.netlify/functions/api-goals',
      'PUT /.netlify/functions/api-goals',
    ])
    expect(made[0][2]).toMatchObject({ drink_type: 'beer', std_drinks: 1 })
    expect(made[1][2]).toMatchObject({ drink_type: 'wine', std_drinks: 1.5, note: 'dinner' })
    expect(made[1][2].id).toBeUndefined() // the device id never goes to the server
    // The account's weekly limit (14) stays; only the empty daily limit is filled
    expect(made[5][2]).toEqual({ daily_limit: 2 })
    expect(hasDeviceData()).toBe(false)
  })

  it('stops on a network or server error and keeps what was not sent', async () => {
    await logOnDevice()
    global.fetch
      .mockResolvedValueOnce(reply(201, { id: 1 }))  // beer saved
      .mockResolvedValueOnce(reply(500))             // wine: server error

    expect(await moveDeviceDataToAccount()).toBe(false)
    const left = readData()
    expect(left.drinks.map(d => d.drink_type)).toEqual(['wine'])
    expect(left.triggers).toHaveLength(1)
    expect(left.goals.daily_limit).toBe(2)
  })

  it('does nothing when signed out or when the device is empty', async () => {
    expect(await moveDeviceDataToAccount()).toBe(false) // empty
    await logOnDevice()
    mockAuth.currentUser = null
    expect(await moveDeviceDataToAccount()).toBe(false) // signed out
    expect(global.fetch).not.toHaveBeenCalled()
    expect(readData().drinks).toHaveLength(2)
  })

  it('runs once when called twice at the same time', async () => {
    mockAuth.currentUser = null
    await db.addDrink({ drink_type: 'beer' })
    mockAuth.currentUser = mockUser
    global.fetch
      .mockResolvedValueOnce(reply(201, { id: 1 }))
      .mockResolvedValueOnce(reply(200, { weekly_limit: null, daily_limit: null, af_days_goal: null, settings: {} }))
    const [first, second] = await Promise.all([moveDeviceDataToAccount(), moveDeviceDataToAccount()])
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(calls().filter(([method, path]) => method === 'POST' && path.endsWith('api-drinks'))).toHaveLength(1)
  })
})
