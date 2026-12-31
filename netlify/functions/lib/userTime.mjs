// The user's time-zone history (T-0588), kept in user_goals.settings.tzHistory.
// The app sends the phone's time zone (?tz= or body.tz); a change is recorded
// once, so drinks keep the local day of the place they were logged in.
import { normalizeSettings, saveSettings } from './settings.mjs'
import { cleanTimeZone, isValidTimeZone, withTimeZone, localDate, addDays, drinkDay } from './localDay.mjs'

// Reads the history and records `clientTz` when it is new.
// Returns { history, tz } where tz is the zone to use for "today".
export async function getUserTime(sql, userId, clientTz) {
  const rows = await sql`SELECT settings FROM user_goals WHERE user_id = ${userId}`
  const history = normalizeSettings(rows[0]?.settings).tzHistory ?? []

  const latest = history.length ? history[history.length - 1].tz : undefined
  if (!isValidTimeZone(clientTz)) return { history, tz: cleanTimeZone(latest) }
  if (latest === clientTz) return { history, tz: clientTz }

  // A new zone (first visit or travel): record it from now on.
  const updated = withTimeZone(history, clientTz)
  await saveSettings(sql, userId, { tzHistory: updated })
  return { history: updated, tz: clientTz }
}

// The UTC window that surely contains every drink of local days from..to
// (any zone is within ±14 h of UTC, so a day of margin on each side is enough).
export function fetchWindow(from, to) {
  return [`${addDays(from, -1)}T00:00:00Z`, `${addDays(to, 2)}T00:00:00Z`]
}

// Today's local date for the user.
export function todayFor(tz, now = new Date()) {
  return localDate(now, tz)
}

// Adds `day` (the user's local date) to each row and keeps only from..to.
export function withDays(rows, history, tz, from, to) {
  return rows
    .map(row => ({ ...row, day: drinkDay(row.created_at, history, tz) }))
    .filter(row => row.day >= from && row.day <= to)
}
