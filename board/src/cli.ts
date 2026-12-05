#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pointAt, UPSTREAM_VERBS } from './hint.ts'
import { DIR, PORT, urlFor } from './host.ts'

type Group = '看' | '派' | '换原生' | '少用' | '本机服务' | '上游'
type Run = (rest: string[]) => Promise<number>
type Command = { group: Group; usage: string; args?: string; about: string; flags?: [flag: string, about: string][]; helpIsUpstreams?: true; run: Run }

const MISUSE = 2
const GAP_BEFORE_ABOUT = 2
const MAIN_SCREEN: Group[] = ['看', '派', '换原生']
const MORE_SCREEN: Group[] = ['少用', '本机服务', '上游']
const HELP_FLAGS = new Set(['--help', '-h'])
const DOUBLE_WIDTH = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u
const BACKGROUND_HOOK_GIVES_UP_AFTER_MS = 10_000
const BOARD_RESTART_BACKOFF_MS = [500, 1000, 2000, 4000, 8000]

function tokenOfServedBoardElseLetItsOwn401Answer(): string | undefined {
  try {
    return readFileSync(join(DIR, 'token'), 'utf8').trim()
  } catch {
    return undefined
  }
}

const refusedBeforeAnythingWasSent = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED'

function retryWhileTheBoardRestarts() {
  const fetchOnce = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    for (const backoff of BOARD_RESTART_BACKOFF_MS) {
      try {
        return await fetchOnce(input instanceof Request ? input.clone() : input, init)
      } catch (error) {
        if (!refusedBeforeAnythingWasSent(error)) throw error
      }
      await new Promise((wake) => setTimeout(wake, backoff))
    }
    return fetchOnce(input, init)
  }) as typeof fetch
}

function pointAtThisMachinesBoard() {
  process.env.BOARD_URL ??= urlFor(PORT)
  if (process.env.BOARD_TOKEN) return
  const token = tokenOfServedBoardElseLetItsOwn401Answer()
  if (token !== undefined) process.env.BOARD_TOKEN = token
}

function countedNative(verb: string, run: Promise<number>): Promise<number> {
  const count = (exit: number | 'crash') => {
    try {
      appendFileSync(join(DIR, 'counts.jsonl'), JSON.stringify({ at: new Date().toISOString(), native: verb, exit }) + '\n')
    } catch {}
  }
  return run.then(
    (exit) => (count(exit), exit),
    (error) => {
      count('crash')
      throw error
    },
  )
}

const team = async () => (await import('@vercel/board')).board()
const taskVerb = (verb: string): Run => async (rest) => (await (await import('./tasks.ts')).run([verb, ...rest]))!

const misused = (usage: string) => {
  process.stderr.write(`用法：nawaban ${usage}\n`)
  return MISUSE
}

const endingWhenTheBoardStalls = (run: Run): Run => (rest) => {
  setTimeout(() => process.exit(1), BACKGROUND_HOOK_GIVES_UP_AFTER_MS).unref()
  return run(rest)
}

const HOOKS: Record<string, Run> = {
  renew: endingWhenTheBoardStalls(taskVerb('renew')),
  progress: endingWhenTheBoardStalls(async () => {
    const [{ progress, githubIssuesHeldBy }, { heldBy }] = await Promise.all([import('./progress.ts'), import('./tasks.ts')])
    return progress(async (session) => [...(await heldBy(session)), ...githubIssuesHeldBy(DIR, session)], DIR)
  }),
  guard: async () => (await import('./guard.ts')).guard(),
  'gh-account': async () => (await import('./guard.ts')).ghAccountGuard(DIR),
  'ask-guard': async () => (await import('./ask-guard.ts')).askGuard({ run: (await import('./said.ts')).upstreamQuietly, team: await team() }),
}

const COMMANDS: Record<string, Command> = {
  status: {
    group: '换原生',
    usage: 'status',
    about: '现在要管的：待决、停滞、进行中、可开工',
    flags: [
      ['--project <项目>', '只看这个项目，末尾接上网页已答和收件箱；缺省是当前仓库的，不在仓库里看全部'],
      ['--line', '只打印待决提示行，从标准输入读 Stop 钩子输入，Stop 钩子用'],
      ['--unseen <会话>', '只打印这个会话没见过的网页已答和收件箱，提示词钩子用'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (await import('./orchestrator.ts')).status(rest, await team(), DIR),
  },
  show: { group: '换原生', usage: 'show <票>', about: '一张票和它的全部事件', flags: [['--json', '输出 JSON']], run: taskVerb('show') },
  list: {
    group: '换原生',
    usage: 'list',
    about: '票，一行一张',
    flags: [
      ['--project <项目>', '只列这个项目；不带就列全部'],
      ['--parent <票>', '只列这张票下的'],
      ['--frontier', '只列可开工的'],
      ['--json', '输出 JSON'],
    ],
    run: taskVerb('list'),
  },
  okr: {
    group: '看',
    usage: 'okr',
    about: '各 O 的 KR 读数对目标',
    flags: [
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (await import('./okr.ts')).okr(rest, await team(), DIR),
  },
  create: {
    group: '换原生',
    usage: 'create <票>',
    args: '--title <标题> --priority P0|P1|P2 [正文]',
    about: '建票',
    flags: [
      ['--title <标题>', '必填'],
      ['--priority P0|P1|P2', '必填：P0 线上正在坏且影响大、合规安全、发版卡住；P1 线上可见的小 bug、推没达标/量不了/未测的 KR；P2 其余'],
      ['--kr <KR>', 'P1 可写：推哪条 KR，或「线上可见 bug」；离目标远的排前'],
      ['-', '正文从标准输入读'],
      ['--body-file <文件>', '正文从文件读'],
      ['--parent <票>', '挂在这张票下，项目随它'],
      ['--project <项目>', '缺省随 --parent，再缺省是当前仓库在 repos.json 里的项目'],
      ['--blocked-by <票>', '被这张票挡，可重复'],
      ['--lane <泳道>', '开工前要读同一批东西的一组票；写进 worker 的标题'],
      ['--inbox <条目>', '把这条收件箱条目转成这张票并标成已处理；不给正文就用条目原话，项目随条目'],
      ['--json', '输出 JSON'],
    ],
    run: taskVerb('create'),
  },
  claim: {
    group: '换原生',
    usage: 'claim <票>',
    args: '| --ready',
    about: '认领；--release 交还；--ready 领指派的',
    flags: [
      ['--release', '交还'],
      ['--ready', '不带票：领 dispatch --to 指派给你的票，打印接着干的 brief'],
      ['--project <项目>', '和 --ready 一起：缺省是当前仓库在 repos.json 里的项目'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (await import('./events.ts')).claimOrReady(rest, taskVerb('claim')),
  },
  event: {
    group: '换原生',
    usage: 'event <票> <类>',
    args: '[正文] [参数]',
    about: '记事件：note decision link ask wait resolve',
    flags: [
      ['note <正文>', '进展同步：已完成：… / 下一步：… / 卡点：…'],
      ['decision <正文>', '决策记录：决定：… 背景：… 否决方案：…'],
      ['', '--by user 是决策者定的；--kr <O / KR> 是代定且挂 KR'],
      ['link <前缀:地址>', '前缀是 pr、commit、artifact、adr'],
      ['ask <决策事项>', '上升一件待决：--kr、--context、--option（至少两次）、--rec'],
      ['', '--option 写 方案｜代价｜单向门 或 双向门'],
      ['wait <一行问题>', '等你：要决策者答一句或动手，票挂起；持票人挂会交出认领'],
      ['resolve <正文>', '已决，解除 ask 或 wait 的挂起；wait 的票指回挂起它的那个身份'],
      ['--as <身份>', '用这个身份记'],
      ['-', '正文写 - 从标准输入读'],
      ['--body-file <文件>', '正文从文件读'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => {
      const [{ event }, { said, shown, quietly }, { NativeRefused }] = await Promise.all([import('./events.ts'), import('./native.ts'), import('./said.ts')])
      const step = rest.includes('--json') ? quietly(said) : shown(false)
      const run = (argv: string[]) => step(argv).then(() => 0, (error) => (error instanceof NativeRefused ? error.code : Promise.reject(error)))
      return event(rest, run, await team(), said)
    },
  },
  close: {
    group: '换原生',
    usage: 'close <票>',
    about: '关票：--done、--cancelled 或 --reopen',
    flags: [
      ['--done', '做完了'],
      ['--cancelled', '作废，等它的票不再等'],
      ['--reopen', '在 GitHub 上重开这个 issue（只对推到 GitHub 的 issue 票），拉回来后开一张新票'],
      ['--json', '输出 JSON'],
    ],
    run: taskVerb('close'),
  },
  dispatch: {
    group: '派',
    usage: 'dispatch [<票>]',
    about: '把票派给新开的 worker',
    flags: [
      ['--brief <文本>', '票正文之外的话；不带票时是目标和范围，必填'],
      ['--accept <文本>', '怎样算做完；只给不带票的，必填，带票的写在票正文'],
      ['--check <命令>', '只放 CI 覆盖不到的东西（端到端探针、对真环境的只读核查），代码票不放 vitest；可多次；记到票上，merge 前用看板的 tasks run 跑，全过才合'],
      ['--name <名>', 'worker 名；不带票时必填，什么都不记'],
      ['--agent claude|codex|agy', '默认 claude'],
      ['--model <模型>', 'claude 默认 opus'],
      ['--no-poteto', '显式关闭 pstack poteto-mode 注入'],
      ['--to <终端>', '续用这个终端里在跑的 worker，只在它有搬不动的未提交改动或在跑的进程时用：它空着就叫它现在领，否则做完手上那张自己领'],
      ['--native', '新派法，先只派 nawaban 的票：worker 带 BOARD_PROFILE 直接用 vb 领票；只收 --brief、--check、--model'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (rest.includes('--native') ? countedNative('dispatch', (await import('./native-dispatch.ts')).dispatchNatively(rest.filter((word) => word !== '--native'))) : (await import('./dispatch.ts')).dispatch(rest)),
  },
  merge: {
    group: '派',
    usage: 'merge <PR>',
    about: '合并 PR，关票；worker 由巡检收',
    flags: [
      ['--native', '新合并，先和旧的并行：五道闸照旧，合后 vb tasks complete 关票'],
      ['--dry-run', '只和 --native 用：判闸、说会走哪条路，不合、不写票'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (rest.includes('--native') ? countedNative(rest.includes('--dry-run') ? 'merge --dry-run' : 'merge', (await import('./native-merge.ts')).mergeNatively(rest.filter((word) => word !== '--native'))) : (await import('./merge.ts')).merge(rest)),
  },
  retire: {
    group: '少用',
    usage: 'retire [终端]...',
    about: '收做完的 worker：关窗，窗口确认关上后删 worktree；默认只列将收哪些和不收的原因',
    flags: [
      ['--yes', '真收：一个一个来，任何一步失败就停；收不掉的原因记到票上'],
      ['--due', '只收票已关、PR 已合的；serve 每 5 分钟跑一次。停：touch ~/.nawaban/board/retire-off，不用重启 serve；再开：删掉它'],
      ['--worktree <路径>', '点名一个没窗口的 worktree：先把被忽略、不是依赖或缓存的文件拷到 ~/.nawaban/retire-before/<票>/，逐个核对一致才删'],
      ['--unticketed', '只列不删：认不出票的 worktree，每个写分支、HEAD、对上的已合 PR、在不在 origin/main 里、改动、忽略文件、里面的进程；对不上的单列并写原因'],
      ['--discard-draft', '点名的终端输入框里有字也收，字就没了'],
      ['--wait <时长>', '会变的原因（在跑、没报状态、读不到）隔一会儿重试，全部窗口合计最多这么久，例如 3m，默认不重试'],
      ['--native', '新收窗，先和旧的并行，一轮跑完、可反复跑：repos.json 里每个仓库，PR 已合的 worktree 补关票，过草稿、忽略文件、进程、别人的 worktree 几道检查后关窗删 worktree，收不掉的原因记到票上；retire-off 照样停它'],
      ['--json', '输出 JSON'],
    ],
    run: async (rest) => (rest.includes('--native') ? countedNative('retire', (await import('./native-retire.ts')).retireNatively(rest.filter((word) => word !== '--native'))) : (await import('./retire.ts')).retire(rest)),
  },
  tell: { group: '少用', usage: 'tell <票> <一句>', about: 'worker 把「回报：<票> <一句>」发给当前编排者；没找到就记在票上', run: async (rest) => (await import('./dispatch.ts')).tell(rest) },
  block: { group: '换原生', usage: 'block <票> <挡它的票>', about: '建票之后补一条被挡', flags: [['--json', '输出 JSON']], run: taskVerb('block') },
  share: { group: '少用', usage: 'share <票>', about: '把本地建的票开成 GitHub issue，只限本机 github-sync.json 的 push 里的仓库', run: async (rest) => (await import('./github-push.ts')).share(rest, await team(), DIR) },
  web: {
    group: '少用',
    usage: 'web',
    about: '打印网页版的地址；--tailnet 打印外网地址',
    flags: [['--tailnet', '打印外网地址']],
    run: async (rest) => {
      const { web, webOverTailnet } = await import('./server.ts')
      return rest[0] === '--tailnet' ? webOverTailnet() : web()
    },
  },
  serve: {
    group: '本机服务',
    usage: 'serve',
    about: '起看板服务，launchd 调',
    run: async () => {
      await (await import('./server.ts')).serve()
      return 0
    },
  },
  hook: {
    group: '本机服务',
    usage: 'hook <名>',
    about: '钩子入口 renew、progress、guard、gh-account、ask-guard，不手敲',
    flags: [
      ['renew [--session <会话>]', '续租这个会话拿着的票'],
      ['progress', '从标准输入读钩子输入，记进展'],
      ['guard', '从标准输入读 PreToolUse 输入，拦下时退出 2'],
      ['gh-account', '从标准输入读 PreToolUse 输入，gh 写操作的 token 不是仓库声明的账号时拦下，退出 2'],
      ['ask-guard', '从标准输入读 Stop 输入，按回复里的 ask 块记待决或打回'],
    ],
    run: ([name, ...rest]) => (name !== undefined && Object.hasOwn(HOOKS, name) ? HOOKS[name]!(rest) : Promise.resolve(misused('hook renew|progress|guard|gh-account|ask-guard'))),
  },
  backup: { group: '本机服务', usage: 'backup', about: '把板文件 local.db 拷一份到 backups/，改 schema 或迁数据前跑', run: async () => (await import('./backup.ts')).backup(DIR) },
  json: {
    group: '本机服务',
    usage: 'json <什么>',
    about: '面板读的 JSON，不手敲',
    flags: [
      ['projects', '各项目'],
      ['db', '板文件路径'],
      ['board [--project <项目>]', '看板各列'],
      ['task <票>', '一张票的详情'],
      ['okr [--repo <路径>]', 'KR 读数，不跑量法'],
    ],
    run: async (rest) => (rest[0] === 'okr' ? (await import('./okr.ts')).jsonOkr(rest.slice(1), await team(), DIR) : (await import('./views.ts')).json(rest, await team(), DIR)),
  },
  board: {
    group: '上游',
    usage: 'board <动词…>',
    about: '@vercel/board 的原生动词：nawaban board --help',
    helpIsUpstreams: true,
    run: async (rest) => (await import('@vercel/board/cli')).createApp({ appName: 'nawaban board' }).run(rest.length ? rest : ['--help']),
  },
}

const SESSION_FLAG = /^--session(?==|$)/
const prefixed = (words: string[]) => (rest: string[]) => [...words, ...rest]

const RENAMED: Record<string, (rest: string[]) => string[]> = {
  index: prefixed(['status']),
  inbox: prefixed(['status', '--line']),
  page: (rest) => ['status', ...rest.map((word) => word.replace(SESSION_FLAG, '--unseen'))],
  renew: prefixed(['hook', 'renew']),
  progress: prefixed(['hook', 'progress']),
  guard: prefixed(['hook', 'guard']),
  ...Object.fromEntries(UPSTREAM_VERBS.map((verb) => [verb, prefixed(['board', verb])])),
}

const columns = (text: string) => [...text].reduce((n, c) => n + (DOUBLE_WIDTH.test(c) ? 2 : 1), 0)
const paddedTo = (text: string, width: number) => text + ' '.repeat(width - columns(text))

function aligned(rows: [left: string, right: string][]): string[] {
  const width = Math.max(0, ...rows.map(([left]) => columns(left))) + GAP_BEFORE_ABOUT
  return rows.map(([left, right]) => `  ${paddedTo(left, width)}${right}`)
}

function screen(groups: Group[]): string[] {
  const shown = Object.values(COMMANDS).filter((c) => groups.includes(c.group))
  const lines = aligned(shown.map((c) => [c.usage, c.about]))
  return groups.flatMap((group) => [group, ...lines.filter((_, i) => shown[i]!.group === group)])
}

const MAIN_HELP = [
  'nawaban：记票、事件、待决和读数的看板',
  '',
  '用法：nawaban <动词> [参数]',
  '',
  ...screen(MAIN_SCREEN),
  '',
  '<票> 是 KEY 或板上的编号。',
  '每个动词加 --help 看参数，加 --json 给机器读。',
  '换原生的先打印等价的 vb 命令再照做，过渡用，改敲 vb。',
  '少用的和本机服务：nawaban help more',
]
const MORE_HELP = screen(MORE_SCREEN)

const helpOf = (c: Command) => [`用法：nawaban ${[c.usage, c.args].filter(Boolean).join(' ')}`, c.about, ...aligned(c.flags ?? [])]

const asksForHelp = (rest: string[]) => HELP_FLAGS.has(rest[0] ?? '') || (HELP_FLAGS.has(rest.at(-1) ?? '') && !(rest.at(-2) ?? '').startsWith('-'))

const printed = (lines: string[]) => {
  process.stdout.write(lines.join('\n') + '\n')
  return 0
}

function noSuchVerb(word: string) {
  process.stderr.write([`✗ 没有动词 ${word}`, ...screen(MAIN_SCREEN)].join('\n') + '\n')
  return MISUSE
}

async function runCommand(argv: string[]): Promise<number> {
  const [word, ...rest] = argv
  if (word === undefined || word === 'help' || HELP_FLAGS.has(word)) return printed(rest[0] === 'more' ? MORE_HELP : MAIN_HELP)
  if (Object.hasOwn(RENAMED, word)) {
    const renamed = RENAMED[word]!(rest)
    pointAt(renamed)
    return runCommand(renamed)
  }
  if (!Object.hasOwn(COMMANDS, word)) return noSuchVerb(word)
  const command = COMMANDS[word]!
  if (!command.helpIsUpstreams && asksForHelp(rest)) return printed(helpOf(command))
  const code = await command.run(rest)
  if (code === MISUSE && command.group !== '本机服务' && !command.helpIsUpstreams && !rest.includes('--json')) process.stderr.write(helpOf(command).join('\n') + '\n')
  return code
}

const argv = process.argv.slice(2)
const serveKeepsTheEnvironmentLaunchdGaveIt = argv[0] === 'serve'
if (!serveKeepsTheEnvironmentLaunchdGaveIt) {
  pointAtThisMachinesBoard()
  retryWhileTheBoardRestarts()
}
process.exitCode = await runCommand(argv)
