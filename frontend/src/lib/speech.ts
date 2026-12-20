// Web Speech API helpers: speech-to-text (mic) and text-to-speech (agent voice).
import { useCallback, useEffect, useRef, useState } from 'react'

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean
  onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null
  start: () => void; stop: () => void
}

export function useSpeechInput(onFinal: (text: string) => void) {
  const Ctor = typeof window !== 'undefined' ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [error, setError] = useState<string | null>(null)
  const rec = useRef<Recognition | null>(null)
  const finalText = useRef('')

  const start = useCallback(() => {
    if (!Ctor) return
    window.speechSynthesis?.cancel()
    const r: Recognition = new Ctor()
    r.lang = 'en-IN'; r.interimResults = true; r.continuous = false
    finalText.current = ''; setInterim(''); setError(null)
    r.onresult = (e: any) => {
      let fin = '', mid = ''
      for (let i = 0; i < e.results.length; i++) (e.results[i].isFinal ? (fin += e.results[i][0].transcript) : (mid += e.results[i][0].transcript))
      finalText.current = fin; setInterim(fin + mid)
    }
    r.onerror = (e: any) => setError(e.error === 'not-allowed' ? 'Microphone permission was blocked.' : `Voice input stopped (${e.error}).`)
    r.onend = () => { setListening(false); const t = finalText.current.trim(); setInterim(''); if (t) onFinal(t) }
    rec.current = r; setListening(true); r.start()
  }, [Ctor, onFinal])

  const stop = useCallback(() => rec.current?.stop(), [])
  return { supported: !!Ctor, listening, interim, error, start, stop }
}

export function useSpeechOutput() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [enabled, setEnabled] = useState(() => { try { return localStorage.getItem('sitra-voice') === 'on' } catch { return false } })
  const [speaking, setSpeaking] = useState(false)
  useEffect(() => { try { localStorage.setItem('sitra-voice', enabled ? 'on' : 'off') } catch { /* ignore */ } }, [enabled])
  const speak = useCallback((text: string) => {
    if (!supported || !enabled) return
    const synth = window.speechSynthesis
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text.replace(/[“”]/g, ''))
    const voices = synth.getVoices()
    u.voice = voices.find(v => v.lang === 'en-IN') ?? voices.find(v => v.lang.startsWith('en-GB')) ?? voices.find(v => v.lang.startsWith('en')) ?? null
    u.rate = 1.02
    u.onstart = () => setSpeaking(true); u.onend = () => setSpeaking(false); u.onerror = () => setSpeaking(false)
    synth.speak(u)
  }, [supported, enabled])
  return { supported, enabled, setEnabled, speak, speaking }
}
