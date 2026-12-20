// Backend discovery: /config.json (written by the AWS deploy script) or VITE_API_URL.
// With no backend the app runs fully in the browser.
export interface Health { status: string; solver: string; storage: string; rules: string; runtime: string }

let basePromise: Promise<string | null> | null = null

/** Resolved once and shared, so concurrent first calls all wait for the same lookup. */
export function apiBase(): Promise<string | null> {
  basePromise ??= (async () => {
    let base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || null
    try {
      const r = await fetch('/config.json', { cache: 'no-store' })
      if (r.ok) { const c = await r.json(); if (c.apiUrl) base = String(c.apiUrl).replace(/\/$/, '') }
    } catch { /* no config: browser mode */ }
    return base
  })()
  return basePromise
}

export async function api<T>(path: string, body?: unknown, timeoutMs = 30000): Promise<T | null> {
  const b = await apiBase()
  if (!b) return null
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(b + path, body === undefined ? { signal: ctl.signal } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal,
    })
    return r.ok ? ((await r.json()) as T) : null
  } catch { return null } finally { clearTimeout(timer) }
}
