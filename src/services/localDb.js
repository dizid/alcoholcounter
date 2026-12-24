// On-device data for visitors who are not signed in (e2e1220, Dec 20 2026).
// Same functions and the same answers as the server API in services/db.js, but
// everything stays in this browser's localStorage: nothing is sent anywhere.
// When the visitor signs in, services/deviceSync.js moves it to their account
// and empties this store. The day and insight math is the server's own
// (netlify/functions/lib), so both modes count days and totals the same way.
import { localDate } from '../../netlify/functions/lib/localDay.mjs'
import { dailySeries, insightsSummary, RANGES } from '../../netlify/functions/lib/insights.mjs'
import { addDays, deviceTimeZone } from '../lib/day'

export const STORAGE_KEY = 'drinktracker-device-data'

// Same caps as the server (api-drinks.mjs, api-goals.mjs)
const MAX_STD_DRINKS = 20
const TEXT_LIMITS = { drink_type: 40, mood: 40, trigger: 40, location: 80, company: 80, note: 500 }
const SIZES = ['small', 'regular', 'large']
const LIMIT_FIELDS = { weekly_limit: 200, daily_limit: 50, af_days_goal: 7 }
const DRINK_TYPES = ['beer', 'wine', 'spirit', 'other']
const MAX_TRIGGER_TEXT = 200      // api-triggers.mjs
const MAX_REFLECTION_TEXT = 1000  // api-reflections.mjs
const EXERCISE_TYPES = ['awareness', 'intervention', 'breathing', 'meditation'] // api-reflections.mjs

function emptyData() {
  return {
    drinks: [],        // [{ id, created_at, tz, drink_type, std_drinks, size, trigger, mood, note, location, company }]
    afDays: [],        // ["YYYY-MM-DD"] marked alcohol-free
    goals: { weekly_limit: null, daily_limit: null, af_days_goal: null },
    settings: {},      // { coachOn, quickDrinks }
    triggers: [],      // [{ id, created_at, trigger_text, coping_strategy }]
    reflections: [],   // [{ id, created_at, reflection_text, exercise_type }]
  }
}

// ---- Storage ----

// The stored data, with every part present (a damaged entry reads as empty)
export function readData() {
  const data = emptyData()
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (stored && typeof stored === 'object') {
      for (const key of ['drinks', 'afDays', 'triggers', 'reflections']) {
        if (Array.isArray(stored[key])) data[key] = stored[key]
      }
      if (stored.goals && typeof stored.goals === 'object') data.goals = { ...data.goals, ...stored.goals }
      if (stored.settings && typeof stored.settings === 'object') data.settings = stored.settings
    }
  } catch {
    // Unreadable JSON: start fresh rather than break the app
  }
  return data
}

export function writeData(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Storage full or blocked (private mode): say so instead of losing the drink silently
    throw new Error("Couldn't save on this device. Is the browser's storage full or blocked?")
  }
}

// Runs `change` on the stored data and saves it; returns what `change` returned
function update(change) {
  const data = readData()
  const result = change(data)
  writeData(data)
  return result
}

// True when this browser holds anything the visitor logged or set
export function hasDeviceData(data = readData()) {
  return data.drinks.length > 0 || data.afDays.length > 0 || data.triggers.length > 0 ||
    data.reflections.length > 0 || Object.values(data.goals).some(v => v !== null) ||
    Object.keys(data.settings).length > 0
}

// Removes everything this store keeps (after it was moved to an account)
export function clearDeviceData() {
  localStorage.removeItem(STORAGE_KEY)
}

// ---- Helpers ----

function newId() {
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

const today = () => localDate(new Date(), deviceTimeZone())

// The local day a drink belongs to: the zone the phone was in when it was logged
const withDay = drink => ({ ...drink, day: localDate(drink.created_at, drink.tz || deviceTimeZone()) })

const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at)

// Cleans the drink fields present in `input` (same rules as the server)
function readDrinkFields(input) {
  const values = {}
  for (const [key, max] of Object.entries(TEXT_LIMITS)) {
    if (!(key in input)) continue
    const value = input[key]
    values[key] = typeof value === 'string' ? value.trim().slice(0, max) || null : null
  }
  if ('std_drinks' in input) {
    const n = Number(input.std_drinks)
    if (!Number.isFinite(n) || n <= 0 || n > MAX_STD_DRINKS) throw new Error(`Standard drinks must be between 0 and ${MAX_STD_DRINKS}`)
    values.std_drinks = Math.round(n * 100) / 100
  }
  if ('size' in input) values.size = SIZES.includes(input.size) ? input.size : null
  if ('created_at' in input && input.created_at) {
    const when = new Date(input.created_at)
    if (Number.isNaN(when.getTime())) throw new Error('That time is not a date')
    if (when.getTime() > Date.now() + 5 * 60000) throw new Error('That time is in the future')
    values.created_at = when.toISOString()
  }
  return values
}

// ---- Drinks ----

// Logs a drink; returns the saved row (like POST api-drinks)
export async function addDrink(drink) {
  const values = readDrinkFields(drink || {})
  const row = {
    id: newId(),
    created_at: values.created_at ?? new Date().toISOString(),
    tz: deviceTimeZone(),
    location: values.location ?? null,
    company: values.company ?? null,
    drink_type: values.drink_type ?? null,
    mood: values.mood ?? null,
    std_drinks: values.std_drinks ?? 1,
    size: values.size ?? null,
    trigger: values.trigger ?? null,
    note: values.note ?? null,
  }
  update(data => data.drinks.push(row))
  return { ...row }
}

// Changes only the fields given
export async function updateDrink(id, fields) {
  const values = readDrinkFields(fields || {})
  update(data => {
    const drink = data.drinks.find(d => d.id === id)
    if (drink) Object.assign(drink, values)
  })
  return { ok: true }
}

export async function deleteDrinkLog(id) {
  update(data => { data.drinks = data.drinks.filter(d => d.id !== id) })
  return { ok: true }
}

// Drinks of local days from..to, newest first, each with `day`
export async function getDrinksBetween(from, to) {
  return readData().drinks
    .map(withDay)
    .filter(d => d.day >= from && d.day <= to)
    .sort(newestFirst)
}

// Newest first, paged (the CSV export)
export async function getRecentDrinkLogs(limit = 20, offset = 0) {
  return readData().drinks.slice().sort(newestFirst).slice(offset, offset + limit)
}

// ---- Days and insights ----

// { today, days: [{ day, std, count, af }] } for local days from..to (default: last 7)
export async function getDays(from, to) {
  const now = today()
  const end = to ?? now
  const start = from ?? addDays(end, -6)
  const data = readData()
  const rows = data.drinks.map(withDay).filter(d => d.day >= start && d.day <= end)
  return { today: now, days: dailySeries(rows, data.afDays, start, end) }
}

// The Insights summary for range week|month|year (like GET api-stats?type=insights)
export async function getInsights(range) {
  if (!RANGES[range]) throw new Error('range must be week, month or year')
  const now = today()
  const from = addDays(now, -(2 * RANGES[range] - 1))
  const data = readData()
  const rows = data.drinks.map(withDay).filter(d => d.day >= from && d.day <= now)
  const afDays = data.afDays.filter(day => day >= from && day <= now)
  return { today: now, ...insightsSummary(rows, afDays, now, range) }
}

export async function markAlcoholFree(day) {
  update(data => { if (!data.afDays.includes(day)) data.afDays.push(day) })
  return { ok: true }
}

export async function unmarkAlcoholFree(day) {
  update(data => { data.afDays = data.afDays.filter(d => d !== day) })
  return { ok: true }
}

// ---- Goals and settings ----

// { weekly_limit, daily_limit, af_days_goal, settings }
export async function getGoals() {
  const data = readData()
  return { ...data.goals, settings: { ...data.settings } }
}

// Saves only the fields given. There is no AI consent on the device: the coach
// needs a sign-in, so `aiConsent` is ignored here.
export async function saveGoals(fields = {}) {
  update(data => {
    for (const [key, max] of Object.entries(LIMIT_FIELDS)) {
      if (!(key in fields)) continue
      const value = fields[key]
      if (value !== null && (!Number.isInteger(value) || value < 0 || value > max)) throw new Error(`${key} must be a whole number from 0 to ${max}`)
      data.goals[key] = value
    }
    const settings = fields.settings || {}
    if (typeof settings.coachOn === 'boolean') data.settings.coachOn = settings.coachOn
    if (Array.isArray(settings.quickDrinks) && settings.quickDrinks.length === 3 &&
        settings.quickDrinks.every(q => DRINK_TYPES.includes(q?.type) && Number(q?.std) > 0 && Number(q?.std) <= 10)) {
      data.settings.quickDrinks = settings.quickDrinks.map(q => ({ type: q.type, std: Math.round(Number(q.std) * 100) / 100 }))
    }
  })
  return { ok: true }
}

// ---- Exercises ----

export async function addUserTrigger(triggerText, copingStrategy = null) {
  const text = String(triggerText || '').trim().slice(0, MAX_TRIGGER_TEXT)
  if (!text) throw new Error('Write a trigger first')
  const coping = typeof copingStrategy === 'string' ? copingStrategy.trim().slice(0, MAX_TRIGGER_TEXT) || null : null
  update(data => data.triggers.push({ id: newId(), created_at: new Date().toISOString(), trigger_text: text, coping_strategy: coping }))
  return { ok: true }
}

export async function getUserTriggers() {
  return readData().triggers.slice().sort(newestFirst)
}

export async function addUserReflection(reflectionText, exerciseType) {
  const text = String(reflectionText || '').trim().slice(0, MAX_REFLECTION_TEXT)
  if (!text) throw new Error('Write a reflection first')
  update(data => data.reflections.push({ id: newId(), created_at: new Date().toISOString(), reflection_text: text, exercise_type: EXERCISE_TYPES.includes(exerciseType) ? exerciseType : null }))
  return { ok: true }
}

export async function getUserReflections() {
  return readData().reflections.slice().sort(newestFirst)
}
