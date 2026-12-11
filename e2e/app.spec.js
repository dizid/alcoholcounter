// The app after login, with a fake Google user and a fake backend (see fakeBackend.js):
// nothing here reaches the live functions or the shared Neon database.
import { test, expect } from '@playwright/test'
import { FakeBackend } from './fakeBackend.js'
import { insightsSummary } from '../netlify/functions/lib/insights.mjs'
import { withDays, todayFor } from '../netlify/functions/lib/userTime.mjs'
import { addDays } from '../netlify/functions/lib/localDay.mjs'

const TZ = 'Europe/Amsterdam' // same as timezoneId in playwright.config.js
const today = () => todayFor(TZ)

test.describe('signed out', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(url => url.hostname !== 'localhost', route => route.abort())
  })

  test('the app sends a visitor to the sign-in page', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  })

  test('the privacy page opens without signing in', async ({ page }) => {
    await page.goto('/privacy')
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible()
    await expect(page).toHaveURL(/\/privacy$/)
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

  test('a new user sees an empty day and the three quick drinks', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
    await expect(page.getByText('Alcohol-free so far')).toBeVisible()
    await expect(page.getByText('Set a daily limit in Me')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a beer, 1 drink' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a wine, 1.2 drinks' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log a spirit, 1 drink' })).toBeVisible()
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
