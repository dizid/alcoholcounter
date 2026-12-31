// The app after login, with a fake Google user and a fake backend (see fakeBackend.js):
// nothing here reaches the live functions or the shared Neon database.
import { test, expect } from '@playwright/test'
import { FakeBackend } from './fakeBackend.js'
import { insightsSummary } from '../netlify/functions/lib/insights.mjs'
import { withDays, todayFor } from '../netlify/functions/lib/userTime.mjs'
import { addDays } from '../netlify/functions/lib/localDay.mjs'

const TZ = 'Europe/Amsterdam' // same as timezoneId in playwright.config.js
const today = () => todayFor(TZ)

// T-1314: change two quick drinks in Me, Save, reload, and check the Today tiles
async function saveQuickDrinksAndReload(page) {
  await page.goto('/me')
  await page.getByRole('button', { name: 'My quick drinks' }).click()
  await page.getByLabel('Tile 1 type').selectOption('wine')
  await page.getByLabel('Tile 1 size').selectOption('large')
  await page.getByLabel('Tile 3 type').selectOption('other')
  await page.getByRole('button', { name: 'Save quick drinks' }).click()
  await expect(page.getByRole('button', { name: 'Save quick drinks' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'My quick drinks' })).toContainText('Wine, Wine, Other')
  await page.getByRole('link', { name: 'Today' }).click()
  await expect(page.getByRole('button', { name: 'Log a wine, 1.8 drinks' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log a other, 1 drink' })).toBeVisible()
}

// e2e1220: no sign-in wall. Signed out, the app works on the device's own storage
// and never calls the functions (so the paid AI coach can't be reached either).
test.describe('signed out', () => {
  let functionCalls
  let consoleErrors

  test.beforeEach(async ({ page }) => {
    functionCalls = []
    consoleErrors = []
    await page.route(url => url.hostname !== 'localhost', route => route.abort())
    page.on('request', request => {
      if (request.url().includes('/.netlify/functions/')) functionCalls.push(request.url())
    })
    // The route above aborts every outside request (e.g. Google's sign-in helper that
    // /login loads), which Chromium reports as "Failed to load resource"; that is
    // the test's own doing, any other error is the app's
    page.on('console', message => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource: net::ERR_FAILED')) consoleErrors.push(message.text())
    })
    page.on('pageerror', error => consoleErrors.push(error.message))
  })

  test.afterEach(() => {
    expect(functionCalls).toEqual([])
    expect(consoleErrors).toEqual([])
  })

  test('a visitor lands on the app itself, not on a sign-in page', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Track your drinking and cut down' })).toBeVisible()
    await expect(page.getByText('no account needed: what you log stays on this device')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Today' })).toBeVisible() // bottom nav
    // A first visit doesn't ask about a "yesterday" the visitor never had
    await expect(page.getByText('Yesterday has nothing logged')).toHaveCount(0)
    await expect(page).toHaveTitle('DrinkTracker: free app to track your drinking and cut down')
  })

  test('one tap logs a beer on this device; it stays after a reload and shows in Log and Insights', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Log a beer, 1 drink' }).click()
    await expect(page.getByText('1 drink today')).toBeVisible()
    await expect(page.getByText('Beer logged')).toBeVisible()

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('drinktracker-device-data')))
    expect(stored.drinks).toMatchObject([{ drink_type: 'beer', std_drinks: 1 }])

    await page.reload()
    await expect(page.getByText('1 drink today')).toBeVisible()
    // Not a first visit any more: no intro card
    await expect(page.getByRole('heading', { name: 'Track your drinking and cut down' })).toHaveCount(0)

    await page.getByRole('link', { name: 'Log' }).click()
    await expect(page.getByText('Today · 1 drink')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Edit Beer at/ })).toBeVisible()

    await page.getByRole('link', { name: 'Insights' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Insights' })).toBeVisible()
    await expect(page.getByText('Per week')).toBeVisible()
  })

  test('saved quick drinks stay after a reload and show on Today', async ({ page }) => {
    await saveQuickDrinksAndReload(page)
  })

  test('the AI coach asks for a sign-in instead of calling the server', async ({ page }) => {
    await page.goto('/')
    const signIn = page.getByRole('link', { name: 'Sign in to ask the coach' })
    await expect(signIn).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ask the coach' })).toHaveCount(0)
    await signIn.click()
    await expect(page).toHaveURL(/\/login\?redirect=\/$/)
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
    await page.getByRole('link', { name: 'Use it without signing in' }).click()
    await expect(page).toHaveURL(/\/$/)
  })

  test('Me says the data stays on this device and offers a sign-in, no sign-out', async ({ page }) => {
    await page.goto('/me')
    await expect(page.getByText('Not signed in · your data stays on this device')).toBeVisible()
    await expect(page.getByRole('link', { name: /Sign in with Google/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0)
    // A goal set while signed out is kept on the device
    await page.getByRole('button', { name: 'Raise daily limit' }).click()
    await expect(page.getByText('1 drinks', { exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('drinktracker-device-data') || '{}').goals?.daily_limit)).toBe(1)
  })

  test('the privacy page opens without signing in', async ({ page }) => {
    await page.goto('/privacy')
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible()
    await expect(page).toHaveURL(/\/privacy$/)
    await expect(page.getByText('kept only in this browser on your device')).toBeVisible()
  })
})

test.describe('signed in', () => {
  let backend

  test.beforeEach(async ({ page }) => {
    backend = new FakeBackend()
    await backend.attach(page)
  })

  // A call the fake doesn't know means the app asks for something new: update the fake
  test.afterEach(() => {
    expect(backend.unexpected).toEqual([])
  })

  // e2e1220: drinks and goals logged before signing in end up in the account
  test('what was logged on this device before signing in moves to the account', async ({ page }) => {
    const drinkAt = new Date(Date.now() - 10 * 60000).toISOString()
    await page.addInitScript(({ drinkAt }) => {
      if (sessionStorage.getItem('seeded')) return // once, not again after the move
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('drinktracker-device-data', JSON.stringify({
        drinks: [{ id: 'local-a', created_at: drinkAt, tz: 'Europe/Amsterdam', drink_type: 'wine', std_drinks: 1.5, size: 'large', trigger: 'Social', mood: null, note: 'dinner', location: null, company: null }],
        afDays: [], goals: { weekly_limit: null, daily_limit: 2, af_days_goal: null }, settings: {}, triggers: [], reflections: [],
      }))
    }, { drinkAt })
    await page.goto('/')
    // Today already shows it: the move runs before the screen loads
    await expect(page.getByText('0.5 left before your limit')).toBeVisible()
    expect(backend.drinks).toMatchObject([{ drink_type: 'wine', std_drinks: 1.5, size: 'large', trigger: 'Social', note: 'dinner' }])
    expect(backend.goals.daily_limit).toBe(2)
    expect(await page.evaluate(() => localStorage.getItem('drinktracker-device-data'))).toBeNull()
  })

  test('a new user sees an empty day and the three quick drinks', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
    await expect(page.getByText('Alcohol-free so far')).toBeVisible()
    await expect(page.getByText('Set a daily limit in Me')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a beer, 1 drink' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a wine, 1.2 drinks' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a spirit, 1 drink' })).toBeVisible()
  })

  test('saved quick drinks stay after a reload and show on Today (account)', async ({ page }) => {
    await saveQuickDrinksAndReload(page)
    expect(backend.goals.settings.quickDrinks).toEqual([{ type: 'wine', std: 1.8 }, { type: 'wine', std: 1.2 }, { type: 'other', std: 1 }])
  })

  test('one tap logs a beer, and Undo takes it back', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Log a beer, 1 drink' }).click()

    await expect(page.getByText('1 drink today')).toBeVisible()
    await expect(page.getByText('Beer logged')).toBeVisible()
    expect(backend.drinks).toMatchObject([{ drink_type: 'beer', std_drinks: 1 }])

    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByText('Alcohol-free so far')).toBeVisible()
    expect(backend.drinks).toEqual([])
  })

  test('"Nothing today" counts today as alcohol-free', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Nothing today' }).click()

    await expect(page.getByText('Alcohol-free today')).toBeVisible()
    await expect(page.getByText('1 alcohol-free day this week')).toBeVisible()
    expect(backend.afDays).toEqual([today()])
  })

  test('a daily limit set in Me shows on Today', async ({ page }) => {
    await page.goto('/me')
    const raise = page.getByRole('button', { name: 'Raise daily limit' })
    await raise.click()
    await raise.click()
    await expect(page.getByText('2 drinks', { exact: true })).toBeVisible()
    // The stepper saves 600 ms after the last tap
    await expect.poll(() => backend.goals.daily_limit).toBe(2)

    await page.goto('/')
    await page.getByRole('button', { name: 'Log a beer, 1 drink' }).click()
    await expect(page.getByText('1 left before your limit')).toBeVisible()
    await expect(page.getByText('Resets at midnight')).toBeVisible()
  })

  test('Log shows what was logged today, with its context', async ({ page }) => {
    backend.seedDrink(new Date(Date.now() - 60_000).toISOString(), {
      drink_type: 'wine', std_drinks: 1.2, trigger: 'Social', mood: 'Happy', note: 'Birthday dinner',
    })
    await page.goto('/log')

    const entry = page.getByRole('button', { name: /^Edit Wine at / })
    await expect(entry).toBeVisible()
    await expect(entry).toContainText('Social · Happy')
    await expect(entry).toContainText('Birthday dinner')
    await expect(entry).toContainText('1.2')
  })

  test('Insights adds up the month from the logged days', async ({ page }) => {
    // Three drinking days (two with the trigger Stress) and one alcohol-free day, last week
    for (const [daysAgo, trigger] of [[1, 'Stress'], [2, 'Stress'], [3, 'Social']]) {
      backend.seedDrink(`${addDays(today(), -daysAgo)}T11:00:00Z`, { trigger })
    }
    backend.afDays.push(addDays(today(), -4))

    // What the real server would answer for "month"
    const from = addDays(today(), -59)
    const expected = insightsSummary(withDays(backend.drinks, [], TZ, from, today()), backend.afDays, today(), 'month')

    await page.goto('/insights')
    await expect(page.getByRole('tab', { name: 'Month' })).toHaveAttribute('aria-selected', 'true')
    const numbers = page.getByRole('region', { name: 'Numbers' })
    await expect(numbers).toContainText(`${expected.afDays} of ${expected.dayCount}`)
    await expect(numbers).toContainText('Stress')
    expect(expected.topTrigger?.name).toBe('Stress')
  })

  // T-0636 round 8: keyboard users
  test('Tab to "Sign out" on Me scrolls it above the bottom nav', async ({ page }) => {
    await page.goto('/me')
    const signOut = page.getByRole('button', { name: 'Sign out' })
    await expect(signOut).toBeVisible()
    // Tab from the Feedback link (the stop before it), like a keyboard user
    await page.getByRole('link', { name: 'Feedback' }).focus()
    await page.keyboard.press('Tab')
    await expect(signOut).toBeFocused()
    const signOutBottom = await signOut.evaluate(el => el.getBoundingClientRect().bottom)
    const navTop = await page.getByRole('navigation', { name: 'Main' }).evaluate(el => el.getBoundingClientRect().top)
    expect(signOutBottom).toBeLessThanOrEqual(navTop)
  })

  test('the add-drink sheet keeps keyboard focus inside and Escape closes it', async ({ page }) => {
    await page.goto('/')
    const other = page.getByRole('button', { name: 'Log another drink, with size and time' })
    await other.focus()
    await page.keyboard.press('Enter')
    const sheet = page.getByRole('dialog', { name: 'Add a drink' })
    await expect(sheet).toBeFocused()

    // Shift+Tab from the first control wraps around inside the sheet, never to the dimmed page
    await page.keyboard.press('Tab')
    await expect(page.getByRole('radio', { name: 'Beer' })).toBeFocused()
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Shift+Tab')
      expect(await page.evaluate(() => !document.activeElement?.closest('#app'))).toBe(true)
    }

    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(other).toBeFocused()
    expect(backend.drinks).toEqual([])
  })
})
