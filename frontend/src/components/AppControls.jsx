import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { useIsMutating } from '@tanstack/react-query'
import toast from 'react-hot-toast'

export default function AppControls() {
  const controls = useRef(null)
  const [distance, setDistance] = useState(0)
  const busy = useIsMutating() > 0
  const inApp = navigator.userAgent.includes('ShareDataHubAndroid/')
  const refresh = useCallback(() => {
    if (busy) return
    if (!navigator.onLine) return toast.error('Reconnect to refresh the dashboard.')
    window.location.reload()
  }, [busy])

  useEffect(() => {
    const panel = controls.current.closest('[data-page-scroll]')
    if (!panel || busy) return
    let origin
    let pull = 0
    function cancel() {
      origin = null
      pull = 0
      setDistance(0)
    }
    function start(event) {
      cancel()
      if (panel.scrollTop <= 0 && event.touches.length === 1 &&
          !event.target.closest('button,a,input,select,textarea,[role="dialog"]')) {
        origin = event.touches[0]
      }
    }
    function move(event) {
      if (!origin) return
      const point = event.touches[0]
      const dy = point.clientY - origin.clientY
      if (panel.scrollTop > 0 || event.touches.length !== 1 || dy < 0 ||
          Math.abs(point.clientX - origin.clientX) > 45) return cancel()
      if (event.cancelable) event.preventDefault()
      pull = Math.min(100, dy)
      setDistance(pull)
    }
    function end() {
      const ready = pull >= 90
      cancel()
      if (ready) refresh()
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', cancel)
    return () => {
      panel.removeEventListener('touchstart', start)
      panel.removeEventListener('touchmove', move)
      panel.removeEventListener('touchend', end)
      panel.removeEventListener('touchcancel', cancel)
    }
  }, [busy, refresh])

  return (
    <div ref={controls} className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={busy} onClick={refresh}
        className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-800 disabled:opacity-50">
        <RefreshCw size={16} style={{ transform: 'rotate(' + distance * 3.6 + 'deg)' }} />
        {distance >= 90 ? 'Release to refresh' : distance ? 'Pull to refresh' : 'Refresh'}
      </button>
      {!inApp && (
        <a href="/downloads/ShareDataHub.apk" download="ShareDataHub.apk"
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-white">
          <Download size={16} /> Download Android APK
        </a>
      )}
    </div>
  )
}
