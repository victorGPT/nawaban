export const UPSTREAM_VERBS = ['whoami', 'grants', 'channels', 'schemas', 'actors', 'read', 'post', 'reply', 'schedule', 'schedules', 'edit', 'delete', 'react', 'label', 'typing', 'sync', 'sources', 'download', 'conformance', 'tasks', 'hooks', 'tail', 'wait']

const SHELL_SAFE_WORD = /^[\w@%+=:,./-]+$/

export const shellWord = (word: string) => (SHELL_SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

export const commandLine = (words: string[]) => `nawaban ${words.map(shellWord).join(' ')}`

export const pointAt = (words: string[]) => process.stderr.write(`已照做，下次写：${commandLine(words)}\n`)
