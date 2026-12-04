// A fake signed-in Google user plus an in-memory stand-in for the Netlify functions,
// for the browser tests. The day and insights numbers come from the app's own server
// code (netlify/functions/lib), so they match what the real functions would answer.
// Everything that would leave localhost is blocked, so a test can never touch the
// live database, Firebase or Google Analytics.
import { dailySeries, insightsSummary, RANGES } from '../netlify/functions/lib/insights.mjs'
import { withDays, todayFor } from '../netlify/functions/lib/userTime.mjs'
import { addDays, isValidTimeZone } from '../netlify/functions/lib/localDay.mjs'

const USER = { uid: 'e2e-user', email: 'e2e@example.com', name: 'E2E Tester' }

// A JWT-shaped token (never checked: every function call is answered here)
function fakeIdToken() {
  const part = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    sub: USER.uid, user_id: USER.uid, email: USER.email, iat: now, exp: now + 3600,
    firebase: { sign_in_provider: 'google.com' },
  })}.e2e`
}

// The Firebase user record as the SDK stores it in localStorage
function storedFirebaseUser(apiKey) {
  return {
    uid: USER.uid,
    email: USER.email,
    emailVerified: true,
    displayName: USER.name,
    isAnonymous: false,
    photoURL: null,
    phoneNumber: null,
    tenantId: null,
    providerData: [{ providerId: 'google.com', uid: 'e2e-google', displayName: USER.name, email: USER.email, phoneNumber: null, photoURL: null }],
    stsTokenManager: { refreshToken: 'e2e-refresh', accessToken: fakeIdToken(), expirationTime: Date.now() + 3600 * 1000 },
    createdAt: '1700000000000',
    lastLoginAt: '1700000000000',
    apiKey,
    appName: '[DEFAULT]',
  }
}

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

export class FakeBackend {
  constructor() {
    this.drinks = []     // drink_logs rows: { id, created_at, drink_type, std_drinks, ... }
    this.afDays = []     // 'YYYY-MM-DD'
    this.goals = { weekly_limit: null, daily_limit: null, af_days_goal: null, settings: {} }
    this.calls = []      // every function call: 'METHOD api-name'
    this.unexpected = [] // calls this fake doesn't know (a test should fail on them)
    this.nextId = 1
  }

  // A drink at a given ISO time (for seeding history)
  seedDrink(createdAt, fields = {}) {
    this.drinks.push({
      id: this.nextId++, created_at: createdAt, location: null, company: null, drink_type: 'beer',
      mood: null, std_drinks: 1, size: null, trigger: null, note: null, ...fields,
    })
  }

  // Block the outside world, sign in the fake user, answer the functions
  async attach(page) {
    const apiKey = process.env.E2E_FIREBASE_API_KEY
    if (!apiKey) throw new Error('E2E_FIREBASE_API_KEY missing: is VITE_FIREBASE_API_KEY in .env?')

    // First (lowest priority): anything not on localhost is refused
    await page.route(url => url.hostname !== 'localhost', route => route.abort())

    // Firebase checks the stored user once at startup
    await page.route(/identitytoolkit\.googleapis\.com\/v1\/accounts:lookup/, route => json(route, {
      kind: 'identitytoolkit#GetAccountInfoResponse',
      users: [{
        localId: USER.uid, email: USER.email, emailVerified: true, displayName: USER.name,
        providerUserInfo: [{ providerId: 'google.com', rawId: 'e2e-google', email: USER.email, displayName: USER.name }],
        createdAt: '1700000000000', lastLoginAt: '1700000000000',
      }],
    }))

    await page.route('**/.netlify/functions/**', route => this.handle(route))

    // Signed in, and the analytics question already answered "no" (no Google script)
    await page.addInitScript(({ key, user }) => {
      localStorage.setItem(key, JSON.stringify(user))
      localStorage.setItem('analyticsConsent', 'denied')
    }, { key: `firebase:authUser:${apiKey}:[DEFAULT]`, user: storedFirebaseUser(apiKey) })
  }

  async handle(route) {
    const request = route.request()
    const url = new URL(request.url())
    const name = url.pathname.split('/').pop()
    const method = request.method()
    const params = Object.fromEntries(url.searchParams)
    const body = method === 'GET' ? {} : (request.postDataJSON() ?? {})
    this.calls.push(`${method} ${name}`)

    const tz = isValidTimeZone(params.tz ?? body.tz) ? (params.tz ?? body.tz) : 'UTC'
    const today = todayFor(tz)
    const rowsIn = (from, to) => withDays(this.drinks, [], tz, from, to)
    const afIn = (from, to) => this.afDays.filter(day => day >= from && day <= to)

    if (name === 'api-stats' && params.type === 'days') {
      const to = params.to ?? today
      const from = params.from ?? addDays(to, -6)
      return json(route, { today, days: dailySeries(rowsIn(from, to), afIn(from, to), from, to) })
    }
    if (name === 'api-stats' && params.type === 'insights') {
      const range = params.range ?? 'month'
      const from = addDays(today, -(2 * RANGES[range] - 1))
      return json(route, { today, ...insightsSummary(rowsIn(from, today), afIn(from, today), today, range) })
    }

    if (name === 'api-drinks' && method === 'GET') {
      if (params.from && params.to) return json(route, rowsIn(params.from, params.to))
      const newestFirst = [...this.drinks].sort((a, b) => b.created_at.localeCompare(a.created_at))
      const offset = Number(params.offset ?? 0)
      return json(route, newestFirst.slice(offset, offset + Number(params.limit ?? 20)))
    }
    if (name === 'api-drinks' && method === 'POST') {
      const { tz: _tz, ...fields } = body
      const row = {
        id: this.nextId++, created_at: fields.created_at ?? new Date().toISOString(), location: null, company: null,
        drink_type: null, mood: null, std_drinks: 1, size: null, trigger: null, note: null, ...fields,
      }
      this.drinks.push(row)
      return json(route, row, 201)
    }
    if (name === 'api-drinks' && method === 'PUT') {
      const row = this.drinks.find(d => d.id === body.id)
      if (row) Object.assign(row, body)
      return json(route, { ok: true })
    }
    if (name === 'api-drinks' && method === 'DELETE') {
      this.drinks = this.drinks.filter(d => d.id !== body.id)
      return json(route, { ok: true })
    }

    if (name === 'api-af-days' && method === 'GET') return json(route, afIn(params.from, params.to))
    if (name === 'api-af-days' && method === 'POST') {
      // Same rule as the server: a day with drinks can't be alcohol-free
      if (rowsIn(body.day, body.day).length) return json(route, { error: 'This day has drinks logged' }, 409)
      if (!this.afDays.includes(body.day)) this.afDays.push(body.day)
      return json(route, { ok: true, day: body.day }, 201)
    }
    if (name === 'api-af-days' && method === 'DELETE') {
      this.afDays = this.afDays.filter(day => day !== body.day)
      return json(route, { ok: true })
    }

    if (name === 'api-goals' && method === 'GET') return json(route, this.goals)
    if (name === 'api-goals' && method === 'PUT') {
      const { settings, ...limits } = body
      Object.assign(this.goals, limits)
      if (settings) this.goals.settings = { ...this.goals.settings, ...settings }
      return json(route, { ok: true })
    }

    // Lists the screens read but these tests don't fill
    if (['api-triggers', 'api-reflections', 'api-achievements'].includes(name) && method === 'GET') return json(route, [])

    this.unexpected.push(`${method} ${name}${url.search}`)
    return json(route, { error: 'not in the e2e fake backend' }, 501)
  }
}
