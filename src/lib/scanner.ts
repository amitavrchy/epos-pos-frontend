import { useEffect, useRef } from 'react'

export interface ScanCapture {
  code: string
  source: 'scanner' | 'keyboard'
}

export interface ScannerOptions {
  /** Max average ms between keystrokes for scanner classification. */
  maxInterKeyMs?: number
  minLength?: number
  enabled?: boolean
}

/**
 * Captures USB / wireless HID keyboard-wedge scanner input anywhere on the till.
 * Scanners type very quickly and end with Enter; manual typing is slower.
 * Keystrokes that land inside text inputs are left alone unless they look like a scan.
 */
export function useKeyboardWedgeScanner(onScan: (scan: ScanCapture) => void, opts: ScannerOptions = {}) {
  const handler = useRef(onScan)
  useEffect(() => {
    handler.current = onScan
  }, [onScan])
  const maxInterKeyMs = opts.maxInterKeyMs ?? 35
  const minLength = opts.minLength ?? 3
  const enabled = opts.enabled ?? true

  useEffect(() => {
    if (!enabled) return
    let buffer: { key: string; t: number }[] = []

    const onKeyDown = (e: KeyboardEvent) => {
      const now = performance.now()
      const last = buffer[buffer.length - 1]
      if (last && now - last.t > 500) buffer = []

      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length === 0) return
        const strokes = buffer
        buffer = []
        const intervals: number[] = []
        for (let i = 1; i < strokes.length; i++) intervals.push(strokes[i].t - strokes[i - 1].t)
        intervals.push(now - strokes[strokes.length - 1].t)
        const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length
        const code = strokes.map((s) => s.key).join('')
        const fast = strokes.length >= minLength && avg <= maxInterKeyMs
        const target = e.target as HTMLElement | null
        const inField = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
        if (fast) {
          e.preventDefault()
          handler.current({ code, source: 'scanner' })
        } else if (!inField && code.length >= minLength) {
          handler.current({ code, source: 'keyboard' })
        }
        return
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) buffer.push({ key: e.key, t: now })
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [enabled, maxInterKeyMs, minLength])
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string; format: string }>>
}

/** Camera scanning (phones/tablets) using the browser BarcodeDetector API when available. */
export function isCameraScanSupported(): boolean {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia
}

export async function startCameraScan(video: HTMLVideoElement, onDetect: (code: string, format: string) => void): Promise<() => void> {
  const Ctor = (window as unknown as { BarcodeDetector: new (o?: { formats?: string[] }) => BarcodeDetectorLike }).BarcodeDetector
  const detector = new Ctor()
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
  video.srcObject = stream
  await video.play()
  let stopped = false
  let last = ''
  let lastAt = 0
  const loop = async () => {
    if (stopped) return
    try {
      const codes = await detector.detect(video)
      const first = codes[0]
      if (first && (first.rawValue !== last || Date.now() - lastAt > 2000)) {
        last = first.rawValue
        lastAt = Date.now()
        onDetect(first.rawValue, first.format)
      }
    } catch {
      /* frame not ready */
    }
    requestAnimationFrame(() => void loop())
  }
  void loop()
  return () => {
    stopped = true
    stream.getTracks().forEach((t) => t.stop())
    video.srcObject = null
  }
}
