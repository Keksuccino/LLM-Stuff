import type { Elements, RenderElement } from 'claude-code'

import type { BandState, Tab } from '../../types'
import { BOTTOM_SLACK_ROWS, PARK_ROW, PINNED_KEY } from '../controller'
import { compareVersions } from '../detect'
import type { Loader } from '../model'
import { isLive } from '../runner'
import { formatBytes } from '../system'
import { changesTab } from './changes'
import { historyTab } from './history'
import { type Ctx, hint, plural, runState, TONE_COLOR } from './kit'
import { overviewTab } from './overview'
import { runTab } from './run'

const TABS: { id: Tab; label: string; hotkey: string }[] = [
  { id: 'overview', label: 'Overview', hotkey: '1' },
  { id: 'run', label: 'Run', hotkey: '2' },
  { id: 'changes', label: 'Changes', hotkey: '3' },
  { id: 'history', label: 'History', hotkey: '4' },
]

const LOADER_LABEL: Record<Loader, string> = { fabric: 'Fabric', quilt: 'Quilt', neoforge: 'NeoForge', forge: 'Forge' }

/** Whether the Run tab is pinned to the pane's height: it shows a run, whose console scrolls by itself. */
export function isPinned(ctx: Pick<Ctx, 'control' | 'view'>): boolean {
  return ctx.view.tab === 'run' && ctx.control.session(ctx.view.activeRun) !== undefined
}

export function renderPane(ctx: Ctx): RenderElement {
  const { ui, control, view } = ctx
  const { Box } = ui
  if (control.project === null) {
    return hint(ui, control.isDetecting ? 'Reading the project' : 'No Java project in this session.')
  }

  // While the Run tab shows a run, the pane is exactly as tall as its room: header, tabs and controls stay in view and
  // only the console between them scrolls (by the wheel, through the mod's ui.scroll hook).
  //
  // Hack: the desktop app only hands the wheel to a pane's hooks while the pane can scroll that way. An empty row above
  // the room and two below keep it scrollable both ways from the parked row (PARK_ROW), so every wheel tick arrives; the
  // ui.scroll hook turns it into a console scroll and parks the pane again. The room is a row shorter than the pane, so
  // it shows whole at the top as well as parked: the desktop app doesn't always take the parking request.
  if (isPinned(ctx)) {
    return (
      <Box flexDirection="column">
        <Box height={PARK_ROW} />
        <Box key={PINNED_KEY} flexDirection="column" gap={1} height={Math.max(1, ctx.rows - PARK_ROW)}>
          <Box flexDirection="column" gap={1} flexShrink={0}>
            {header(ctx)}
            {tabBar(ctx)}
          </Box>
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={0} overflow="hidden">
            {runTab(ctx)}
          </Box>
        </Box>
        <Box height={BOTTOM_SLACK_ROWS} />
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      {header(ctx)}
      {tabBar(ctx)}
      {view.tab === 'overview' ? overviewTab(ctx) : view.tab === 'run' ? runTab(ctx) : view.tab === 'changes' ? changesTab(ctx) : historyTab(ctx)}
    </Box>
  )
}

/** The project's name and what it is, in one dim line. */
function header(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Text } = ui
  const project = control.project!
  const workspaces = project.workspaces
  const versions = workspaces.map(workspace => workspace.mcVersion).filter((version): version is string => version !== undefined).sort(compareVersions)
  const loaders = [...new Set(workspaces.flatMap(workspace => workspace.loaders))].map(loader => LOADER_LABEL[loader])
  const javas = [...new Set(workspaces.map(workspace => workspace.javaVersion).filter((java): java is number => java !== undefined))].sort((a, b) => a - b)
  const facts = [
    project.kind === 'agent-root' ? plural(workspaces.length, 'workspace') : null,
    versions.length === 0 ? null : `Minecraft ${versions.length === 1 ? versions[0] : `${versions[0]} to ${versions[versions.length - 1]}`}`,
    loaders.length === 0 ? null : loaders.join(', '),
    javas.length === 0 ? null : `Java ${javas.join(', ')}`,
  ].filter((fact): fact is string => fact !== null)

  return (
    <Box flexDirection="column">
      <Text weight="semibold" size="heading">
        {project.name}
      </Text>
      <Text dimColor size="footnote">
        {facts.join(' · ')}
      </Text>
    </Box>
  )
}

function tabBar(ctx: Ctx): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Text } = ui
  const live = control.runner.sessions.filter(isLive)
  const changed = [...control.repos.values()].filter(repo => repo.files.length > 0).length
  const choose = async (tab: Tab): Promise<void> => {
    await set(state => ({ ...state, tab }))
    if (tab === 'history') {
      await control.loadHistory(false)
    } else if (tab === 'changes') {
      await control.refreshRepos(false)
    } else if (tab === 'run') {
      const workspace = control.workspace(view.runWorkspace)
      if (workspace !== undefined && workspace.targets.some(target => target.source === 'custom')) {
        await control.loadMainClasses(workspace)
      }
    }
  }

  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1}>
      {TABS.map(tab => (
        <Button key={`tab:${tab.id}`} hotkey={tab.hotkey} variant={tab.id === view.tab ? 'primary' : 'secondary'} onPress={() => void choose(tab.id)}>
          {tab.label}
          {tab.id === 'run' && live.length > 0 && <Text color={live.some(session => session.status === 'running') ? 'success' : 'warning'}>{` ●${live.length > 1 ? ` ${live.length}` : ''}`}</Text>}
          {tab.id === 'changes' && changed > 0 && <Text color="warning">{` ${changed}`}</Text>}
        </Button>
      ))}
    </Box>
  )
}

/** The pane minimized to a widget: what runs and what waits to be committed, at a glance. */
export function renderWidget(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Text } = ui
  const project = control.project
  if (project === null) {
    return <Text dimColor>No Java project</Text>
  }
  const live = control.runner.sessions.filter(isLive)
  const changed = [...control.repos.values()].filter(repo => repo.files.length > 0)

  return (
    <Box flexDirection="column">
      <Text weight="semibold">{project.name}</Text>
      {live.length === 0 && <Text dimColor>Nothing running</Text>}
      {live.map(session => {
        const state = runState(session)

        return (
          <Text key={`widget:${session.id}`}>
            <Text color={TONE_COLOR[state.tone]}>{`${state.glyph} `}</Text>
            {`${session.title} · ${state.text}`}
            {session.memoryBytes !== undefined && <Text dimColor>{` · ${formatBytes(session.memoryBytes)}`}</Text>}
          </Text>
        )
      })}
      {changed.length > 0 && <Text color="warning">{`${plural(changed.length, 'repository', 'repositories')} with changes`}</Text>}
    </Box>
  )
}

/** The elements the band's button draws with. */
export type BandUi = Pick<Elements['desktop'], 'Box' | 'Button' | 'Text'>

/** The button that opens the sidebar, with a dot while something runs or builds. */
export function bandButton(ui: BandUi, state: BandState, onOpen: () => void): RenderElement {
  const { Button, Text } = ui

  return (
    <Button key="open-workbench" onPress={onOpen}>
      Workbench
      {state === 'running' || state === 'building' ? <Text color={state === 'running' ? 'success' : 'warning'}>{' ●'}</Text> : null}
    </Button>
  )
}

/** The band's row while it is the only one: the button at the right end. */
export function bandRow(ui: BandUi, state: BandState, onOpen: () => void): RenderElement {
  const { Box } = ui

  return (
    <Box width="100%" justifyContent="flex-end">
      {bandButton(ui, state, onOpen)}
    </Box>
  )
}

/**
 * Other mods' rows and the button in one line, the button pushed to the right end. Claude Tweaker draws its own
 * button the same way: whichever of the two wraps the other, both buttons end up side by side at the right.
 * `flex-start` keeps the button one line tall and level with the first row while another mod's row is taller.
 */
export function bandLine(ui: BandUi, others: RenderElement, state: BandState, onOpen: () => void): RenderElement {
  const { Box } = ui

  return (
    <Box flexGrow={1} justifyContent="space-between" alignItems="flex-start" columnGap={1}>
      {others}
      {bandButton(ui, state, onOpen)}
    </Box>
  )
}
