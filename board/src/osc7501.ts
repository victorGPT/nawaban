export type Osc7501State = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'clear'
export type Osc7501Kind = 'permission' | 'question' | 'auth'

export interface Osc7501Report {
  state: Osc7501State
  id?: string
  kind?: Osc7501Kind
  progress?: number
  app?: string
  title?: string
  msg?: string
}

const VALID_SEGMENT = /^[A-Za-z0-9_.+-]{1,32}$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g

function sanitizeSingleLine(text: string): string {
  return text.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
}

function encodeBase64(text: string): string {
  return Buffer.from(sanitizeSingleLine(text), 'utf8').toString('base64')
}

function isValidId(id: string): boolean {
  return id.split('/').every((seg) => VALID_SEGMENT.test(seg))
}

export function formatOsc7501(report: Osc7501Report): string {
  const pairs: string[] = [`state=${report.state}`]
  if (report.id && isValidId(report.id)) pairs.push(`id=${report.id}`)
  if (report.state === 'blocked' && report.kind) pairs.push(`kind=${report.kind}`)
  if ((report.state === 'working' || report.state === 'blocked') && report.progress !== undefined && Number.isFinite(report.progress)) {
    const pct = Math.max(0, Math.min(100, Math.round(report.progress)))
    pairs.push(`progress=${pct}`)
  }
  if (report.app && VALID_SEGMENT.test(report.app)) pairs.push(`app=${report.app}`)
  if (report.title) {
    const clean = sanitizeSingleLine(report.title)
    if (clean) pairs.push(`title=${encodeBase64(clean)}`)
  }
  if (report.msg) {
    const clean = sanitizeSingleLine(report.msg)
    if (clean) pairs.push(`msg=${encodeBase64(clean)}`)
  }
  return `\x1b]7501;${pairs.join(':')}\x1b\\`
}
