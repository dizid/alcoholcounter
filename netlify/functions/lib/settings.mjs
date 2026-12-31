// user_goals.settings helpers (T-1314).
//
// Pass JSON to the `postgres` driver as `${text}::text::jsonb`. With a bare
// `::jsonb` the driver encodes the already-encoded text a second time, so
// Postgres got a jsonb *string*; `object || string` then turned the column into a
// list, and saved settings (quick drinks, coach, consent) were never read back.
// normalizeSettings reads such rows, and the next save writes them back clean.

import { MAX_TZ_HISTORY } from './localDay.mjs'

const parse = value => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

// Zone changes only, oldest first
function cleanHistory(entries) {
  const sorted = entries.filter(e => e?.tz && e.since).sort((a, b) => new Date(a.since) - new Date(b.since))
  return sorted.filter((e, i) => i === 0 || e.tz !== sorted[i - 1].tz).slice(-MAX_TZ_HISTORY)
}

// The stored value as one object. A list is merged in order (later wins);
// the time-zone histories in it are combined.
export function normalizeSettings(raw) {
  const parts = [raw].flat().map(parse).filter(p => p && typeof p === 'object' && !Array.isArray(p))
  const settings = Object.assign({}, ...parts)
  const history = cleanHistory(parts.flatMap(p => [parse(p.tzHistory) ?? []].flat()))
  if (history.length) settings.tzHistory = history
  else delete settings.tzHistory
  return settings
}

// Merges `patch` into the user's row (the row is created when missing).
// A healthy row is merged in the database, so parallel saves don't overwrite
// each other; a damaged one is replaced by its normalized content plus the patch.
export async function saveSettings(sql, userId, patch) {
  const rows = await sql`SELECT settings FROM user_goals WHERE user_id = ${userId}`
  const patchJson = JSON.stringify(patch)
  const fullJson = JSON.stringify({ ...normalizeSettings(rows[0]?.settings), ...patch })
  await sql`
    INSERT INTO user_goals (user_id, settings, updated_at)
    VALUES (${userId}, ${patchJson}::text::jsonb, now())
    ON CONFLICT (user_id) DO UPDATE
      SET settings = CASE WHEN jsonb_typeof(user_goals.settings) = 'object'
            THEN user_goals.settings || ${patchJson}::text::jsonb
            ELSE ${fullJson}::text::jsonb END,
          updated_at = now()
  `
}
