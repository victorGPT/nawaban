import { createEffect, createSignal, For, Show } from 'solid-js'
import { inProject, read, write } from '../api'
import { localMonthDayTime, taskHref } from '../logic'
import { Device } from '../components/Device'
import { EmptyLine } from '../components/EmptyLine'
import { NoteComposer } from '../components/NoteComposer'
import { NoteItem } from '../components/NoteItem'
import { NoteList } from '../components/NoteList'
import { PageHead } from '../components/PageHead'
import { Reading } from '../components/Reading'
import type { Failure } from '../trouble'
import { ProjectPicker } from '../components/ProjectPicker'

type Note = { id: string; words: string; at: string; done: boolean; task: string | null }

export function NotesPage(props: { project: string; projects: string[]; onPick: (name: string) => void; changes: number; onRetry: () => void }) {
  const [notes, setNotes] = createSignal<{ of: string; items: Note[] } | null>(null)
  const [failure, setFailure] = createSignal<Failure | null>(null)
  let reads = 0
  const load = (p: string) => {
    const mine = ++reads
    return read<{ items: Note[] }>('inbox' + inProject(p)).then(
      (b) => void (mine === reads && (setNotes({ of: p, items: b.items }), setFailure(null))),
      (e: Failure) => void (mine === reads && setFailure(e)),
    )
  }
  createEffect(
    () => ({ p: props.project, n: props.changes }),
    ({ p }) => void load(p),
  )
  const shown = () => (notes()?.of === props.project ? notes()!.items : null)
  const [unheard, setUnheard] = createSignal(false)
  const keep = async (words: string) => {
    setUnheard(!(await write<{ heard: boolean }>('inbox' + inProject(props.project), { words })).heard)
    await load(props.project)
  }
  return (
    <Device label="随手记" layout="narrow">
      <PageHead title="随手记">
        <ProjectPicker value={props.project} choices={props.projects} onPick={props.onPick} />
      </PageHead>
      <NoteComposer onKeep={keep} />
      <Show when={unheard()}>
        <EmptyLine>记下了，编排者不在线，等它下次看</EmptyLine>
      </Show>
      <Show when={shown()} fallback={<Reading of={props.project} failure={failure()} onRetry={props.onRetry} />}>
        <Show when={shown()!.length} fallback={<EmptyLine>还没有记下的想法</EmptyLine>}>
          <NoteList>
            <For each={shown()!}>{(x) => <NoteItem words={x.words} when={localMonthDayTime(Date.parse(x.at))} done={x.done} task={x.task} taskHref={taskHref} />}</For>
          </NoteList>
        </Show>
      </Show>
    </Device>
  )
}
