// @vitest-environment node
// T-1314: saving settings against a real Postgres (PGlite) through the real `postgres`
// driver. A mocked sql can't catch how the driver encodes jsonb parameters.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import postgres from 'postgres'

const PORT = 54329
const db = await PGlite.create()
const server = new PGLiteSocketServer({ db, port: PORT, host: '127.0.0.1' })
const sql = postgres(`postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`, { ssl: false, max: 1 })

vi.mock('../lib/db.mjs', () => ({ getDb: () => sql }))
vi.mock('../lib/auth.mjs', async importOriginal => ({
  ...(await importOriginal()),
  verifyFirebaseToken: async () => 'user-1',
}))

const { handler } = await import('../api-goals.mjs')
const { getUserTime } = await import('../lib/userTime.mjs')
const { hasAiConsent } = await import('../grok-proxy.mjs')

const QUICK = [{ type: 'wine', std: 1.8 }, { type: 'beer', std: 1.6 }, { type: 'other', std: 1 }]
const save = body => handler({ httpMethod: 'PUT', body: JSON.stringify(body) })
const load = async () => JSON.parse((await handler({ httpMethod: 'GET' })).body)
const stored = async () => (await sql`SELECT jsonb_typeof(settings) AS type, settings FROM user_goals WHERE user_id = 'user-1'`)[0]

beforeAll(async () => {
  await server.start()
  await db.exec(`CREATE TABLE user_goals (user_id TEXT PRIMARY KEY, weekly_limit INT, daily_limit INT,
    af_days_goal INT, settings JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ)`)
})
afterAll(async () => {
  await sql.end()
  await server.stop()
  await db.close()
})
beforeEach(async () => { await sql`DELETE FROM user_goals` })

describe('saved settings survive a reload', () => {
  it('keeps quick drinks after Save', async () => {
    expect((await save({ settings: { quickDrinks: QUICK } })).statusCode).toBe(200)
    expect((await load()).settings.quickDrinks).toEqual(QUICK)
    expect((await stored()).type).toBe('object')
  })

  it('keeps them when the time zone is recorded before and after, and records a zone once', async () => {
    await getUserTime(sql, 'user-1', 'Asia/Bangkok')
    await save({ settings: { quickDrinks: QUICK } })
    await save({ settings: { coachOn: false } })
    const first = await getUserTime(sql, 'user-1', 'Asia/Bangkok')
    expect(first.history).toHaveLength(1)
    expect((await load()).settings).toEqual({ quickDrinks: QUICK, coachOn: false })
    expect((await stored()).settings.tzHistory).toEqual(first.history)
  })

  it('reads and repairs a row the old code turned into a list, without losing anything', async () => {
    const zone = (tz, since) => ({ tzHistory: JSON.stringify([{ tz, since }]) })
    const broken = [
      zone('Europe/Amsterdam', '2026-11-16T10:00:00.000Z'),
      JSON.stringify({ quickDrinks: QUICK }),
      zone('Asia/Bangkok', '2026-11-20T10:00:00.000Z'),
      JSON.stringify({ aiConsentAt: '2026-11-21T10:00:00.000Z', coachOn: true }),
      zone('Asia/Bangkok', '2026-11-22T10:00:00.000Z'),
    ]
    await sql`INSERT INTO user_goals (user_id, daily_limit, settings) VALUES ('user-1', 3, ${sql.json(broken)})`
    const history = [
      { tz: 'Europe/Amsterdam', since: '2026-11-16T10:00:00.000Z' },
      { tz: 'Asia/Bangkok', since: '2026-11-20T10:00:00.000Z' },
    ]

    expect((await load()).settings).toEqual({ quickDrinks: QUICK, aiConsentAt: '2026-11-21T10:00:00.000Z', coachOn: true })
    expect(await hasAiConsent('user-1')).toBe(true)
    expect((await getUserTime(sql, 'user-1', 'Asia/Bangkok')).history).toEqual(history)

    await save({ settings: { coachOn: false } })
    const row = await stored()
    expect(row.type).toBe('object')
    expect(row.settings).toEqual({ quickDrinks: QUICK, aiConsentAt: '2026-11-21T10:00:00.000Z', coachOn: false, tzHistory: history })
    expect((await load()).daily_limit).toBe(3)
  })
})
