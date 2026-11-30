import { createEffect, createSignal, Show } from 'solid-js'
import { troubleOf, type Failure } from '../trouble'
import { Button } from './Button'
import { EmptyLine } from './EmptyLine'
import { Lamp } from './Lamp'

const SLOW_AFTER_MS = 4000

export function Reading(props: { failure?: Failure | null; onRetry: () => void }) {
  const [slow, setSlow] = createSignal(false)
  const [tries, setTries] = createSignal(0)
  const [retriedAfter, setRetriedAfter] = createSignal<Failure | null>(null)
  createEffect(
    () => tries(),
    () => {
      const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS)
      return () => clearTimeout(timer)
    },
  )
  const failure = () => (props.failure && props.failure !== retriedAfter() ? props.failure : null)
  const trouble = () => troubleOf(failure(), slow())
  const retry = () => {
    setRetriedAfter(props.failure ?? null)
    setSlow(false)
    setTries((n) => n + 1)
    props.onRetry()
  }
  return (
    <Show when={trouble() || !failure()} fallback={<EmptyLine error>{failure()?.message}</EmptyLine>}>
      <div data-reading>
        <Show when={trouble()} fallback={<EmptyLine>读取中…</EmptyLine>}>
          {(t) => (
            <section data-trouble role="alert">
              <h2><Lamp tone={t().kind === 'slow' ? 'working' : 'stopped'} /> {t().title}</h2>
              <p>{t().says}</p>
              <Button tone="primary" onClick={retry}>重试</Button>
            </section>
          )}
        </Show>
      </div>
    </Show>
  )
}
