// iPhone opens the keyboard only on focus() called directly in a touch handler. The new chat still has to
// draw it, so in the touch we focus an invisible field (the keyboard opens), and when the real field
// appears, we move the focus to it — the keyboard stays open. On a computer this changes nothing.

/** Keep the keyboard while the new input field renders; returns a function that removes the placeholder. */
export function holdKeyboard(): () => void {
  const el = document.createElement('input')
  el.setAttribute('aria-hidden', 'true')
  el.tabIndex = -1
  // 16px — so Safari does not zoom the page on focus.
  Object.assign(el.style, { position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0', fontSize: '16px', pointerEvents: 'none' })
  document.body.appendChild(el)
  el.focus({ preventScroll: true })
  return () => el.remove()
}
