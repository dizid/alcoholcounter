import { createRouter, createWebHistory } from 'vue-router'
import { onAuthStateChanged } from 'firebase/auth'
import { auth } from './firebase'
import { useUserStore } from './stores/user'
import { applyPageMeta } from './lib/pageMeta'
import { moveDeviceDataToAccount } from './services/deviceSync'

// Lazy load views for code splitting. Today is the landing page, so it ships with the
// app (T-1314): as a separate chunk it only started downloading after the main file ran.
import TodayView from './views/TodayView.vue'
// T-0588: Today / Log / Insights / Me replace the old tracker and dashboard pages.
const LogView = () => import('./views/LogView.vue')
const InsightsView = () => import('./views/InsightsView.vue')
const MeView = () => import('./views/MeView.vue')
const Feedback = () => import('./views/Feedback.vue')
const Login = () => import('./views/Login.vue')
const AboutTracker = () => import('./views/AboutTracker.vue')
const PrivacyView = () => import('./views/PrivacyView.vue')
const NotFoundView = () => import('./views/NotFoundView.vue')

// meta.title / meta.fullTitle / meta.description feed the tab title and search
// snippet (src/lib/pageMeta.js). e2e1220: the app screens (meta.app) are open to
// everyone; signed out, the data stays on the device (services/localDb.js) and a
// Google sign-in is only asked for sync across devices and the AI coach.
// "/" is the page visitors land on, so it carries the app's full title; it,
// /login and /privacy are the pages in public/sitemap.xml.
const routes = [
  {
    path: '/',
    component: TodayView,
    meta: {
      app: true,
      title: 'Today',
      fullTitle: 'DrinkTracker: free app to track your drinking and cut down',
    },
  },
  { path: '/log', component: LogView, meta: { app: true, title: 'Log' } },
  { path: '/insights', component: InsightsView, meta: { app: true, title: 'Insights' } },
  { path: '/me', component: MeView, meta: { app: true, title: 'Me' } },
  // Old address of the dashboard (bookmarks)
  { path: '/dashboard', redirect: '/insights' },
  { path: '/feedback', component: Feedback, meta: { app: true, title: 'Feedback' } },
  { path: '/about-tracker', component: AboutTracker, meta: { app: true, title: 'About' } },
  {
    path: '/login',
    component: Login,
    meta: {
      title: 'Sign in',
      description:
        'Sign in to DrinkTracker with Google to keep your drinks on all your devices and to use the optional AI coach. You can also use it without signing in.',
    },
  },
  // Privacy notice (T-0609): open to everyone, linked from sign-in, Me and the consent banner
  {
    path: '/privacy',
    component: PrivacyView,
    meta: {
      title: 'Privacy',
      description:
        'What DrinkTracker stores, where it is kept, and what the AI coach and Google Analytics receive (only after you say yes). No ads, nothing sold.',
    },
  },
  // Any other address (T-0636, Nov 21 2026): "Page not found" instead of a blank page.
  // Netlify serves these with HTTP 404 (public/_redirects only lists the routes above).
  // A NEW ROUTE needs a line in public/_redirects too, or a hard refresh on it gives a 404.
  {
    path: '/:pathMatch(.*)*',
    component: NotFoundView,
    meta: { title: 'Page not found', noindex: true },
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// Resolves the current Firebase auth state exactly once
function waitForAuth() {
  return new Promise(resolve => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe()
      resolve(user)
    })
  })
}

// App screens: wait until Firebase knows whether someone is signed in, so each
// screen reads the right place (the account, or this device when signed out).
// Nobody is sent to /login any more (e2e1220).
router.beforeEach(async (to, from, next) => {
  if (!to.meta.app) {
    next()
    return
  }

  const user = await waitForAuth()

  // Keep the Pinia store in sync
  const userStore = useUserStore()
  if (user && !userStore.user) userStore.setUser(user)

  // Signed in with data still on this device (the move at sign-in stopped early):
  // move it first, so the screen shows it. Instant when the device holds nothing.
  if (user) await moveDeviceDataToAccount()

  next()
})

// After every route change: this page's title, description and canonical link
router.afterEach(to => {
  applyPageMeta(to)
})

export default router
