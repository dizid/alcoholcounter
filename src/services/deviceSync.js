// Moves what a signed-out visitor logged on this device into their account,
// right after they sign in with Google (e2e1220, Dec 20 2026).
// Rules:
// - Each item is removed from the device as soon as the server has it, so a
//   dropped connection never sends the same drink twice; the rest is tried
//   again on the next sign-in or app start.
// - An item the server refuses for good (HTTP 400, e.g. an alcohol-free mark more
//   than 14 days back; 409, a mark on a day that has drinks) is dropped, so it
//   can't block the rest.
// - Goals and settings: the account wins; the device only fills what the
//   account doesn't have yet (someone signing in on a second phone keeps theirs).
import { isSignedIn } from '../firebase'
import { addDrink, markAlcoholFree, addUserTrigger, addUserReflection, getGoals, saveGoals } from './db'
import { readData, writeData, hasDeviceData, clearDeviceData } from './localDb'

const LIMIT_KEYS = ['weekly_limit', 'daily_limit', 'af_days_goal']

let running = null

// Statuses that mean "the server will never take this item"
const REFUSED = [400, 409]

// Sends one item. Resolves when the server has it or refused it for good;
// throws on anything else (offline, signed out, server error) to stop the run.
async function send(action) {
  try {
    await action()
  } catch (error) {
    if (!REFUSED.includes(error?.status)) throw error
  }
}

// Removes one item from the stored device data
function forget(list, matches) {
  const data = readData()
  data[list] = data[list].filter(item => !matches(item))
  writeData(data)
}

async function moveAll() {
  const data = readData()

  // Drinks, oldest first, with their own time
  const drinks = data.drinks.slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
  for (const drink of drinks) {
    const { drink_type, std_drinks, size, trigger, mood, note, location, company, created_at } = drink
    await send(() => addDrink({ drink_type, std_drinks, size, trigger, mood, note, location, company, created_at }))
    forget('drinks', item => item.id === drink.id)
  }

  for (const day of data.afDays) {
    await send(() => markAlcoholFree(day))
    forget('afDays', item => item === day)
  }

  for (const trigger of data.triggers) {
    await send(() => addUserTrigger(trigger.trigger_text, trigger.coping_strategy))
    forget('triggers', item => item.id === trigger.id)
  }

  for (const reflection of data.reflections) {
    await send(() => addUserReflection(reflection.reflection_text, reflection.exercise_type))
    forget('reflections', item => item.id === reflection.id)
  }

  // Goals and settings: only fill the gaps in the account
  const account = await getGoals()
  const fields = {}
  for (const key of LIMIT_KEYS) {
    if (account[key] == null && data.goals[key] != null) fields[key] = data.goals[key]
  }
  const settings = {}
  const accountSettings = account.settings || {}
  if (!accountSettings.quickDrinks && data.settings.quickDrinks) settings.quickDrinks = data.settings.quickDrinks
  if (accountSettings.coachOn === undefined && typeof data.settings.coachOn === 'boolean') settings.coachOn = data.settings.coachOn
  if (Object.keys(settings).length) fields.settings = settings
  if (Object.keys(fields).length) await send(() => saveGoals(fields))

  clearDeviceData()
}

// Moves the device data to the signed-in account. Safe to call more than once:
// a second call while one runs waits for the same run. Resolves to true when
// everything was moved, false when there was nothing to move or the run stopped
// early (what's left stays on the device for the next try). Never throws.
export function moveDeviceDataToAccount() {
  if (running) return running
  if (!isSignedIn() || !hasDeviceData()) return Promise.resolve(false)
  running = moveAll()
    .then(() => true)
    .catch(() => false)
    .finally(() => { running = null })
  return running
}
