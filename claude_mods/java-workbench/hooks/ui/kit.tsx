import type { Elements, RenderElement, RenderSurface } from 'claude-code'

import type { ViewState } from '../../types'
import type { Controller, ViewAccess } from '../controller'
import type { RunSession } from '../runner'

/** The elements the sidebar draws with: the same on the terminal and the desktop app. */
export type Ui = Pick<Elements['desktop'], 'Box' | 'Text' | 'Button' | 'Input' | 'Select' | 'Link' | 'Progress' | 'Client'>

/** What every part of the sidebar draws from. */
export type Ctx = {
  ui: Ui
  control: Controller
  view: ViewState
  set: ViewAccess['set']
  surface: RenderSurface
  /** Rows the pane's body shows at once: the Run tab pins its layout to them. */
  rows: number
  now: number
}

/** A theme color by meaning, so the sidebar follows the person's theme. */
export type Tone = 'success' | 'warning' | 'error' | 'subtle' | 'accent' | 'info'

export const TONE_COLOR: Record<Tone, string> = { success: 'success', warning: 'warning', error: 'error', subtle: 'subtle', accent: 'claude', info: 'suggestion' }

/** A small uppercase heading over a group of rows, with optional controls right after it, close to what they act on. */
export function sectionHeader(ui: Ui, title: string, controls?: RenderElement | null): RenderElement {
  const { Box, Text } = ui

  return (
    <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2}>
      <Text dimColor size="caption" weight="semibold">
        {title.toUpperCase()}
      </Text>
      {controls ?? null}
    </Box>
  )
}

/** One line of a muted hint under a control or a list. */
export function hint(ui: Ui, text: string): RenderElement {
  const { Text } = ui

  return (
    <Text dimColor size="footnote">
      {text}
    </Text>
  )
}

/** A notice line in a tone: a failure, a warning or a success, with an optional action beside it. */
export function notice(ui: Ui, tone: Tone, text: string, action?: RenderElement | null): RenderElement {
  const { Box, Text } = ui
  const glyph = tone === 'error' ? '✗' : tone === 'warning' ? '⚠' : tone === 'success' ? '✓' : '•'

  return (
    <Box flexDirection="row" columnGap={1} alignItems="flex-start">
      <Text color={TONE_COLOR[tone]}>{glyph}</Text>
      <Box flexGrow={1} flexShrink={1}>
        <Text color={tone === 'subtle' ? 'subtle' : undefined}>{text}</Text>
      </Box>
      {action ?? null}
    </Box>
  )
}

/** How a run's state reads at a glance: its glyph, tone and words. */
export function runState(session: RunSession): { glyph: string; tone: Tone; text: string } {
  switch (session.status) {
    case 'starting':
    case 'building':
      return { glyph: '●', tone: 'warning', text: session.stage }
    case 'running':
      return { glyph: '●', tone: 'success', text: session.stage }
    case 'stopping':
      return { glyph: '●', tone: 'subtle', text: session.stage }
    case 'exited':
      return { glyph: '✓', tone: 'success', text: session.stage }
    case 'failed':
      return { glyph: '✗', tone: 'error', text: session.stage }
    case 'stopped':
      return { glyph: '■', tone: 'subtle', text: session.stage }
  }
}

/** A time as how long ago: `just now`, `5 min ago`, `3 h ago`, `2 days ago`, then the date. */
export function relativeTime(time: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - time) / 1000))
  if (seconds < 60) {
    return 'just now'
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ago`
  }
  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)} h ago`
  }
  if (seconds < 30 * 86_400) {
    const days = Math.floor(seconds / 86_400)

    return days === 1 ? 'yesterday' : `${days} days ago`
  }
  const date = new Date(time)

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** Whether a row the person can open is open. */
export function isExpanded(view: ViewState, id: string): boolean {
  return view.expanded.includes(id)
}

/** Opens or closes a row. */
export function toggleExpanded(set: ViewAccess['set'], id: string): Promise<void> {
  return set(view => ({ ...view, expanded: view.expanded.includes(id) ? view.expanded.filter(one => one !== id) : [...view.expanded, id].slice(-200) }))
}
