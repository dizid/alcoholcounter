// The add-drink sheet's live standard-drinks line (T-0636: it said "1 standard drinks")
// and its keyboard focus handling (T-0636 round 8)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import AddDrinkSheet from '../AddDrinkSheet.vue'

// Opens the sheet the way the app does (open goes false -> true, which resets the form)
async function openSheet(initialType) {
  const wrapper = mount(AddDrinkSheet, {
    props: { open: false, initialType },
    global: { stubs: { teleport: true, transition: false } },
  })
  await wrapper.setProps({ open: true })
  await nextTick()
  return wrapper
}

const stdLine = wrapper => wrapper.find('.std').text().replace(/\s+/g, ' ')

describe('AddDrinkSheet standard drinks line', () => {
  it('uses the singular for exactly one standard drink', async () => {
    const wrapper = await openSheet('beer') // beer, regular = 1
    expect(stdLine(wrapper)).toBe('= 1 standard drink')
  })

  it('uses the plural for anything else', async () => {
    const wrapper = await openSheet('wine') // wine, regular = 1.2
    expect(stdLine(wrapper)).toBe('= 1.2 standard drinks')
    await wrapper.find('button[aria-label="One more"]').trigger('click')
    expect(stdLine(wrapper)).toBe('= 2.4 standard drinks')
  })
})

// T-0636 round 8: the sheet is a real dialog for keyboard users (focus inside, page behind
// inert, Escape closes, focus back on the button that opened it)
describe('AddDrinkSheet keyboard focus', () => {
  let app, opener, outside, wrapper

  // Like the app: the screens live in #app, the sheet is teleported next to it
  beforeEach(() => {
    app = document.createElement('div')
    app.id = 'app'
    opener = document.createElement('button')
    opener.textContent = 'Other'
    app.appendChild(opener)
    outside = document.createElement('div')
    document.body.append(app, outside)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    app.remove()
    outside.remove()
  })

  async function mountClosed() {
    wrapper = mount(AddDrinkSheet, {
      props: { open: false },
      attachTo: outside,
      global: { stubs: { teleport: true, transition: false } },
    })
  }

  async function openFromButton() {
    opener.focus()
    await wrapper.setProps({ open: true })
    await nextTick()
    await nextTick()
  }

  it('moves focus into the sheet and makes the page behind inert', async () => {
    await mountClosed()
    expect(app.hasAttribute('inert')).toBe(false)
    await openFromButton()
    expect(app.hasAttribute('inert')).toBe(true)
    expect(document.activeElement).toBe(wrapper.find('[role="dialog"]').element)
  })

  it('asks to close on Escape', async () => {
    await mountClosed()
    await openFromButton()
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('gives focus back to the opener and frees the page when it closes', async () => {
    await mountClosed()
    await openFromButton()
    wrapper.find('.tile').element.focus()
    await wrapper.setProps({ open: false })
    expect(app.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('leaves focus alone when the opener is gone (a deleted drink)', async () => {
    await mountClosed()
    await openFromButton()
    opener.remove()
    await wrapper.setProps({ open: false })
    expect(app.hasAttribute('inert')).toBe(false)
    expect(document.activeElement).not.toBe(opener)
  })

  it('frees the page when the screen is left with the sheet open (Back button)', async () => {
    await mountClosed()
    await openFromButton()
    wrapper.unmount()
    wrapper = null
    expect(app.hasAttribute('inert')).toBe(false)
  })
})
