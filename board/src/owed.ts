import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Owed = { at: string; name: string | null; reason: string; since: number; tries: number }
type Looked = { looked: number | null; items: Owed[] }

const TRIES_FOR_ONE_REASON_BEFORE_A_PERSON_MUST_LOOK = 100
const OWED_FILE = 'retire-owed.json'
export const RETIRE_OFF_FILE = 'retire-off'

export const retiringByItselfIsOff = (dir: string) => existsSync(join(dir, RETIRE_OFF_FILE))

export const gaveUpOn = (o: Owed | undefined) => !!o && o.tries >= TRIES_FOR_ONE_REASON_BEFORE_A_PERSON_MUST_LOOK

const everyRepository = (dir: string): Promise<Record<string, Looked>> =>
  readFile(join(dir, OWED_FILE), 'utf8').then((s) => JSON.parse(s) as Record<string, Looked>).catch(() => ({}))

export const owedIn = async (dir: string, root: string): Promise<Looked> => (await everyRepository(dir))[root] ?? { looked: null, items: [] }

export async function rememberOwed(dir: string, root: string, items: Owed[]) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, OWED_FILE)
  await writeFile(`${path}.${process.pid}`, JSON.stringify({ ...(await everyRepository(dir)), [root]: { looked: Date.now(), items } }))
  await rename(`${path}.${process.pid}`, path)
}
