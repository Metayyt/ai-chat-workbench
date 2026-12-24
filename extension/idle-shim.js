(() => {
  let embedded = false
  try { embedded = window.top !== window } catch { embedded = true }
  if (!embedded || typeof window.requestIdleCallback !== 'function') return
  const guard = Symbol.for('acw.idleTimeoutShim')
  if (window[guard]) return
  const nativeIdle = window.requestIdleCallback.bind(window)
  window.requestIdleCallback = (cb, opts) => {
    const hasTimeout = opts && typeof opts === 'object' && Number.isFinite(opts.timeout) && opts.timeout > 0
    return nativeIdle(cb, hasTimeout ? opts : {...(opts && typeof opts === 'object' ? opts : {}), timeout: 250})
  }
  Object.defineProperty(window, guard, {value: true})
})()
