// Runtime configuration: /config.json is written by the AWS deploy script (API URL + Cognito ids).
export interface AppConfig { apiUrl: string | null; region: string; cognito: { poolId: string; clientId: string; region: string } | null }

let cfg: Promise<AppConfig> | null = null
export function loadConfig(): Promise<AppConfig> {
  cfg ??= (async () => {
    const out: AppConfig = { apiUrl: (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || null, region: 'ap-south-1', cognito: null }
    try {
      const r = await fetch('/config.json', { cache: 'no-store' })
      if (r.ok) {
        const c = await r.json()
        if (c.apiUrl) out.apiUrl = String(c.apiUrl).replace(/\/$/, '')
        if (c.region) out.region = c.region
        if (c.cognito?.poolId && c.cognito?.clientId) out.cognito = { region: c.region ?? 'ap-south-1', ...c.cognito }
      }
    } catch { /* browser-only mode */ }
    return out
  })()
  return cfg
}
