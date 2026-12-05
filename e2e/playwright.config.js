// Browser tests for the signed-in app with a fake Google user (T-0651): one Chromium at
// phone size, one worker, against the production build. Every call to the live
// functions, Firebase and Google is answered or blocked by the test (e2e/fakeBackend.js),
// so nothing reaches the shared Neon database. Run: npm run test:e2e
import { defineConfig, devices } from '@playwright/test'
import { loadEnv } from 'vite'
import { fileURLToPath } from 'node:url'

const PORT = 4176
const root = fileURLToPath(new URL('..', import.meta.url))

// The Firebase web key the build uses (public, it ships in the bundle). The fake
// signed-in user is stored under a localStorage key that contains it.
process.env.E2E_FIREBASE_API_KEY ??= loadEnv('production', root, 'VITE_').VITE_FIREBASE_API_KEY ?? ''

export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    // Fixed zone so "today" in the app and in the fake backend agree
    timezoneId: 'Europe/Amsterdam',
  },
  projects: [
    // Most use is on a phone
    { name: 'phone', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    // npm scripts run from the project root (the command itself runs in e2e/)
    command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
})
