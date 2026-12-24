// e2e1220: signed-out visitors keep their data on the device (services/localDb.js),
// and services/db.js must never call the server for them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mockAuth, mockUser } from '../../test/mocks/firebase.js'
import * as db from '../db.js'
import { STORAGE_KEY, readData, hasDeviceData, clearDeviceData } from '../localDb.js'

const todayLocal = () => new Date().toLocaleDateString('en-CA')

describe('signed out: data stays on the device', () => {
  beforeEach(() => {
    localStorage.clear()
    global.fetch.mockReset()
    mockAuth.currentUser = null
  })
  afterEach(() => {
    mockAuth.currentUser = mockUser
    localStorage.clear()
  })

  it('logs, edits and deletes a drink without any server call', async () => {
    const row = await db.addDrink({ drink_type: 'wine', std_drinks: 1.5, size: 'large', trigger: 'Social', note: '  dinner  ' })
    expect(row.id).toMatch(/^local-/)
    expect(row).toMatchObject({ drink_type: 'wine', std_drinks: 1.5, size: 'large', trigger: 'Social', note: 'dinner' })

    await db.updateDrink(row.id, { mood: 'Happy' })
    const today = todayLocal()
    const drinks = await db.getDrinksBetween(today, today)
    expect(drinks).toHaveLength(1)
    expect(drinks[0]).toMatchObject({ id: row.id, mood: 'Happy', day: today })

    await db.deleteDrinkLog(row.id)
    expect(await db.getDrinksBetween(today, today)).toEqual([])
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('counts days like the server: standard drinks per day, alcohol-free only when marked and empty', async () => {
    const today = todayLocal()
    await db.addDrink({ drink_type: 'beer', std_drinks: 1 })
    await db.addDrink({ drink_type: 'spirit', std_drinks: 1.4 })
    const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('en-CA')
    await db.markAlcoholFree(yesterday)
    await db.markAlcoholFree(today) // ignored: today has drinks

    const { today: reportedToday, days } = await db.getDays(yesterday, today)
    expect(reportedToday).toBe(today)
    expect(days).toEqual([
      { day: yesterday, std: 0, count: 0, af: true },
      { day: today, std: 2.4, count: 2, af: false },
    ])

    await db.unmarkAlcoholFree(yesterday)
    const after = await db.getDays(yesterday, today)
    expect(after.days[0].af).toBe(false)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('gives the Insights summary from device data', async () => {
    await db.addDrink({ drink_type: 'wine', std_drinks: 2, trigger: 'Stress', mood: 'Tired' })
    const summary = await db.getInsights('week')
    expect(summary).toMatchObject({ range: 'week', to: todayLocal(), total: 2, perWeek: 2, dayCount: 7 })
    expect(summary.topTrigger).toEqual({ name: 'Stress', count: 1, pct: 100 })
    expect(summary.days).toHaveLength(7)
  })

  it('keeps goals and settings, and ignores an AI consent (the coach needs a sign-in)', async () => {
    expect(await db.getGoals()).toEqual({ weekly_limit: null, daily_limit: null, af_days_goal: null, settings: {} })
    await db.saveGoals({ daily_limit: 2, af_days_goal: 3 })
    await db.saveGoals({ settings: { coachOn: false, aiConsent: true, quickDrinks: [{ type: 'beer', std: 1 }, { type: 'wine', std: 1.5 }, { type: 'spirit', std: 1 }] } })
    const goals = await db.getGoals()
    expect(goals).toMatchObject({ daily_limit: 2, weekly_limit: null, af_days_goal: 3 })
    expect(goals.settings).toEqual({ coachOn: false, quickDrinks: [{ type: 'beer', std: 1 }, { type: 'wine', std: 1.5 }, { type: 'spirit', std: 1 }] })
    await expect(db.saveGoals({ daily_limit: 99 })).rejects.toThrow()
  })

  it('keeps exercise triggers and reflections, newest first, capped like the server', async () => {
    await db.addUserTrigger('After work', 'a walk')
    await db.addUserTrigger('x'.repeat(300))
    const triggers = await db.getUserTriggers()
    expect(triggers).toHaveLength(2)
    expect(triggers.map(t => t.trigger_text.length)).toContain(200)
    expect(triggers.find(t => t.trigger_text === 'After work').coping_strategy).toBe('a walk')

    await db.addUserReflection('Felt the urge pass', 'awareness')
    expect((await db.getUserReflections())[0]).toMatchObject({ reflection_text: 'Felt the urge pass', exercise_type: 'awareness' })
  })

  it('exports newest first in pages', async () => {
    await db.addDrink({ drink_type: 'beer', created_at: new Date(Date.now() - 3600000).toISOString() })
    await db.addDrink({ drink_type: 'wine' })
    const page = await db.getRecentDrinkLogs(1, 0)
    expect(page.map(d => d.drink_type)).toEqual(['wine'])
    expect((await db.getRecentDrinkLogs(100, 1)).map(d => d.drink_type)).toEqual(['beer'])
  })

  it('refuses a drink in the future or with an impossible amount', async () => {
    await expect(db.addDrink({ std_drinks: 0 })).rejects.toThrow()
    await expect(db.addDrink({ created_at: new Date(Date.now() + 86400000).toISOString() })).rejects.toThrow()
    expect(readData().drinks).toEqual([])
  })

  it('reads damaged storage as empty instead of breaking', () => {
    localStorage.setItem(STORAGE_KEY, '{not json')
    expect(readData().drinks).toEqual([])
    expect(hasDeviceData()).toBe(false)
  })

  it('knows when the device holds data, and forgets it on clear', async () => {
    expect(hasDeviceData()).toBe(false)
    await db.saveGoals({ daily_limit: 2 })
    expect(hasDeviceData()).toBe(true)
    clearDeviceData()
    expect(hasDeviceData()).toBe(false)
  })
})

describe('signed in: the server, never the device', () => {
  beforeEach(() => {
    localStorage.clear()
    global.fetch.mockReset()
    mockAuth.currentUser = mockUser
  })

  it('sends a drink to the API and leaves the device store alone', async () => {
    global.fetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 7, std_drinks: 1 }) })
    const row = await db.addDrink({ drink_type: 'beer', std_drinks: 1 })
    expect(row.id).toBe(7)
    expect(global.fetch).toHaveBeenCalledWith('/.netlify/functions/api-drinks', expect.objectContaining({ method: 'POST' }))
    expect(hasDeviceData()).toBe(false)
  })
})
