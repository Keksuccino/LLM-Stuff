import type { RenderElement } from 'claude-code'

import type { LevelFilter, ViewState } from '../../types'
import { isOwnFrame, LEVEL_RANK, type LogEntry } from '../console'
import type { RunTarget, Workspace } from '../model'
import { formatDuration, isLive, type RunSession } from '../runner'
import { formatBytes } from '../system'
import { type Ctx, hint, isExpanded, plural, runState, sectionHeader, TONE_COLOR, toggleExpanded, type Ui } from './kit'

const LEVEL_OPTIONS: { value: LevelFilter; label: string }[] = [
  { value: 'all', label: 'All Levels' },
  { value: 'info', label: 'Info and Up' },
  { value: 'warn', label: 'Warnings and Errors' },
  { value: 'error', label: 'Errors Only' },
]

const MIN_LEVEL: Record<LevelFilter, number> = { all: 0, info: LEVEL_RANK.info, warn: LEVEL_RANK.warn, error: LEVEL_RANK.error }

/**
 * The console draws the newest rows up to this much text: the pane's whole drawing has a text budget of its own, and a
 * smaller tree keeps every redraw quick while output streams in. Copy and Open Log have everything.
 */
const CONSOLE_CHAR_BUDGET = 60_000

/** The most console rows drawn at once, however short they are. */
const MAX_SHOWN_ROWS = 500

/** What a row costs besides its text: time, level and logger. */
const ROW_OVERHEAD_CHARS = 24

export function runTab(ctx: Ctx): RenderElement {
  const { ui, control, view } = ctx
  const { Box } = ui
  const workspace = control.workspace(view.runWorkspace)!
  const target = pickTarget(workspace, view.runTarget)
  const session = control.session(view.activeRun)

  return (
    <Box flexDirection="column" gap={1}>
      {launcher(ctx, workspace, target)}
      {control.runner.sessions.length > 0 && runChips(ctx, session)}
      {session !== undefined ? sessionView(ctx, session) : hint(ui, 'Pick what to run and press Run. Its output shows here, with warnings and errors colored and stack traces folded.')}
    </Box>
  )
}

/** The target the view picked in a workspace, or its first one. */
export function pickTarget(workspace: Workspace, id: string | null): RunTarget | undefined {
  return workspace.targets.find(target => target.id === id) ?? workspace.targets[0]
}

/** The workspace and target pickers and the Run button. */
function launcher(ctx: Ctx, workspace: Workspace, target: RunTarget | undefined): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Select } = ui
  const project = control.project!
  const liveOfTarget = target === undefined ? undefined : control.runner.sessions.find(session => isLive(session) && session.kind === 'run' && session.workspace.path === workspace.path && session.target.id === target.id)
  const choose = async (change: Partial<ViewState>): Promise<void> => {
    await set(current => ({ ...current, ...change }))
    const next = control.workspace(change.runWorkspace ?? view.runWorkspace)
    if (next !== undefined && pickTarget(next, change.runTarget ?? view.runTarget)?.source === 'custom') {
      void control.loadMainClasses(next)
    }
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center">
        {project.workspaces.length > 1 && (
          <Select key="run-workspace" options={project.workspaces.map(one => ({ value: one.path, label: one.label }))} value={workspace.path} onSelect={value => void choose({ runWorkspace: value, runTarget: null })} />
        )}
        {workspace.targets.length > 0 ? (
          <Select key="run-target" options={workspace.targets.map(one => ({ value: one.id, label: one.source === 'gradle' || one.source === 'custom' ? one.label : `${one.label} (${one.source === 'intellij' ? 'IntelliJ' : 'script'})` }))} value={target?.id ?? ''} onSelect={value => void choose({ runTarget: value })} />
        ) : null}
        {target !== undefined && (
          <Button key="run" variant="primary" label={liveOfTarget === undefined ? 'Run' : 'Restart'} onPress={() => void (liveOfTarget === undefined ? control.run(workspace, target) : control.restart(liveOfTarget))} />
        )}
      </Box>
      {target?.source === 'custom' && mainClassPicker(ctx, workspace)}
      {workspace.targets.length === 0 && hint(ui, 'Nothing to run was found in this workspace.')}
    </Box>
  )
}

/** The main class a custom target starts: picked from the classes with a `main` method, or typed. */
function mainClassPicker(ctx: Ctx, workspace: Workspace): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Input, Select } = ui
  const found = control.mainClasses.get(workspace.path)
  const current = view.mainClasses[workspace.path] ?? ''
  const save = (value: string): void => void set(state => ({ ...state, mainClasses: { ...state.mainClasses, [workspace.path]: value } }))
  if (found === undefined || found === 'loading') {
    return hint(ui, 'Looking for main classes')
  }
  if (found.length === 0) {
    return (
      <Box flexDirection="column">
        <Input key="main-class" label="Main Class" placeholder="com.example.Main" value={current.replace(/^.*\|/, '')} onSubmit={value => save(value.trim())} onInput={value => save(value.trim())} />
        {hint(ui, 'No class with a main method was found, so type the one to start.')}
      </Box>
    )
  }

  return (
    <Select
      key="main-class"
      label="Main Class"
      options={[{ value: '', label: 'Pick a Class' }, ...found.map(entry => ({ value: entry, label: entry.replace(/^:?[^|]*\|/, '') + (entry.startsWith(':|') ? '' : `  (${entry.slice(0, entry.indexOf('|'))})`) }))]}
      value={found.includes(current) ? current : ''}
      onSelect={value => save(value)}
    />
  )
}

/** One chip per run worth seeing: runs, and builds that run, failed or are open. */
function runChips(ctx: Ctx, active: RunSession | undefined): RenderElement {
  const { ui, control, set } = ctx
  const { Box, Button, Text } = ui
  const shown = control.runner.sessions.filter(session => session.kind === 'run' || isLive(session) || session.status === 'failed' || session === active)
  const hasFinished = control.runner.sessions.some(session => session.kind === 'run' && !isLive(session))

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Runs', hasFinished ? <Button key="clear-finished" label="Clear Finished" onPress={() => void control.clearFinishedRuns()} /> : null)}
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1}>
        {shown.map(session => {
          const state = runState(session)

          return (
            <Button key={`chip:${session.id}`} variant={session === active ? 'primary' : 'secondary'} onPress={() => void set(view => ({ ...view, activeRun: session.id })).then(() => control.followOutput())}>
              <Text color={TONE_COLOR[state.tone]}>{`${state.glyph} `}</Text>
              {session.title}
              {ctx.control.project!.workspaces.length > 1 && session.kind === 'run' && <Text dimColor>{` · ${session.workspace.label}`}</Text>}
            </Button>
          )
        })}
      </Box>
    </Box>
  )
}

/**
 * The active run: the console's toolbar, its output, then the run's state, its controls and its input below the
 * output, where the pane sits while it follows the newest lines.
 */
function sessionView(ctx: Ctx, session: RunSession): RenderElement {
  const { ui } = ctx
  const { Box } = ui

  return (
    <Box flexDirection="column" gap={1}>
      {consoleToolbar(ctx, session)}
      {consoleView(ctx, session)}
      {statusBar(ctx, session)}
      {isLive(session) && session.target.readsInput && consoleInput(ctx, session)}
    </Box>
  )
}

function statusBar(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control } = ctx
  const { Box, Button, Progress, Text } = ui
  const state = runState(session)
  const live = isLive(session)
  const facts = [
    session.workspace.label,
    live ? `since ${clock(session.startedAt)}` : session.endedAt === undefined ? null : formatDuration(session.endedAt - session.startedAt),
    session.readyAfterMs === undefined ? null : `started in ${formatDuration(session.readyAfterMs)}`,
    session.memoryBytes === undefined ? null : formatBytes(session.memoryBytes),
  ].filter((fact): fact is string => fact !== null)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2} rowGap={1}>
        <Text>
          <Text color={TONE_COLOR[state.tone]}>{`${state.glyph} `}</Text>
          <Text weight="semibold">{state.text}</Text>
          <Text dimColor>{`  ${facts.join(' · ')}`}</Text>
        </Text>
        {live ? (
          <Box flexDirection="row" columnGap={1}>
            <Button key="stop" label="Stop" dimColor={session.status === 'stopping'} onPress={() => void control.runner.stop(session)} />
            <Button key="kill" label="Kill" onPress={() => void control.runner.kill(session)} />
            {session.kind === 'run' ? <Button key="restart" label="Restart" onPress={() => void control.restart(session)} /> : null}
          </Box>
        ) : (
          <Box flexDirection="row" columnGap={1}>
            {session.kind === 'run' ? <Button key="again" label="Run Again" variant="primary" onPress={() => void control.restart(session)} /> : null}
            <Button key="remove" label="Close" onPress={() => void control.removeRun(session)} />
          </Box>
        )}
        {!control.isFollowing && <Button key="console-follow" label="Follow Output" onPress={() => void control.followOutput()} />}
      </Box>
      {session.status === 'building' &&
        (session.tasksExpected !== undefined && session.tasksExpected > 0 ? (
          <Progress label="Building" value={Math.min(session.tasksDone, session.tasksExpected)} max={session.tasksExpected} valueText={`${session.tasksDone} of ~${session.tasksExpected} tasks`} />
        ) : (
          <Progress label="Building" valueText={plural(session.tasksDone, 'task')} />
        ))}
    </Box>
  )
}

function consoleToolbar(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Input, Select, Text } = ui
  const visible = filteredEntries(session, view)
  const logFile = session.target.runDir === undefined ? undefined : `${session.target.runDir}/logs/latest.log`

  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center">
      <Box flexGrow={1} minWidth={16}>
        <Input key="console-search" placeholder="Filter the output" value={view.search} onInput={value => void set(state => ({ ...state, search: value }))} onSubmit={value => void set(state => ({ ...state, search: value }))} />
      </Box>
      <Select key="console-level" options={LEVEL_OPTIONS} value={view.level} onSelect={value => void set(state => ({ ...state, level: value as LevelFilter }))} />
      <Button key="console-wrap" onPress={() => void set(state => ({ ...state, wrapLines: !state.wrapLines }))}>
        <Text color={view.wrapLines ? 'claude' : undefined}>{view.wrapLines ? '☑ ' : '☐ '}</Text>
        Wrap Lines
      </Button>
      <Button key="console-copy" label="Copy" onPress={press => void control.copy(session.buffer.toText(visible), press.surface, view.search === '' && view.level === 'all' ? 'the output' : 'the shown output')} />
      <Button key="console-clear" label="Clear" onPress={() => void (session.buffer.clear(), control.redraw())} />
      {logFile !== undefined && <Button key="console-log" label="Open Log" onPress={() => void control.reveal(logFile)} />}
    </Box>
  )
}

/** The console rows that pass the level and text filters. */
export function filteredEntries(session: RunSession, view: ViewState): LogEntry[] {
  const min = MIN_LEVEL[view.level]
  const query = view.search.trim().toLowerCase()
  if (min === 0 && query === '') {
    return session.buffer.entries
  }

  return session.buffer.entries.filter(entry => (entry.kind === 'system' || LEVEL_RANK[entry.level] >= min) && (query === '' || entry.text.toLowerCase().includes(query) || (entry.trace?.some(line => line.toLowerCase().includes(query)) ?? false)))
}

/**
 * The newest rows, as many as the drawing's text budget takes. The pane scrolls them itself, so the wheel and the
 * scrollbar work as anywhere else; while following, the pane keeps its end in view as rows come in. Unwrapped, the
 * rows scroll sideways together.
 */
function consoleView(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, view } = ctx
  const { Box, Text } = ui
  const entries = filteredEntries(session, view)
  let first = entries.length
  let chars = 0
  while (first > 0 && entries.length - first < MAX_SHOWN_ROWS) {
    const entry = entries[first - 1]!
    const size = entry.text.length + ROW_OVERHEAD_CHARS + (entry.trace === undefined ? 0 : isExpanded(view, traceId(session, entry)) ? entry.trace.reduce((sum, line) => sum + line.length, 0) : (entry.trace[0]?.length ?? 0))
    if (chars + size > CONSOLE_CHAR_BUDGET && first < entries.length) {
      break
    }
    chars += size
    first--
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1} overflowX={view.wrapLines ? 'visible' : 'scroll'}>
      {first > 0 && (
        <Text dimColor size="footnote">
          {`${plural(first, 'earlier line')} not shown here. Copy and Open Log have everything.`}
        </Text>
      )}
      {entries.length === 0 && <Text dimColor>{session.buffer.entries.length === 0 ? 'No output yet.' : 'No output matches the filter.'}</Text>}
      {entries.slice(first).map(entry => entryView(ctx, session, entry))}
    </Box>
  )
}

function traceId(session: RunSession, entry: LogEntry): string {
  return `trace:${session.id}:${entry.id}`
}

function entryView(ctx: Ctx, session: RunSession, entry: LogEntry): RenderElement {
  const { ui } = ctx
  const { Box } = ui
  const head = entryHead(ui, entry)
  if (entry.trace === undefined || entry.trace.length === 0) {
    return head
  }

  return (
    <Box key={`entry:${entry.id}`} flexDirection="column">
      {head}
      {traceView(ctx, session, entry)}
    </Box>
  )
}

function entryHead(ui: Ui, entry: LogEntry): RenderElement {
  const { Text } = ui
  const tone = entry.isSuccess ? 'success' : entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warning' : undefined
  const isQuiet = entry.level === 'debug' || entry.level === 'trace' || (entry.kind === 'system' && tone === undefined)
  if (entry.kind !== 'log') {
    return (
      <Text mono color={tone} dimColor={isQuiet} italic={entry.kind === 'system'}>
        {entry.spans.map(span => spanView(ui, span, tone))}
      </Text>
    )
  }

  return (
    <Text mono dimColor={isQuiet}>
      <Text dimColor>{`${entry.time} `}</Text>
      {entry.level === 'warn' || entry.level === 'error' ? <Text color={tone} weight="semibold">{entry.level === 'warn' ? 'WARN ' : 'ERROR '}</Text> : null}
      {entry.logger !== undefined && <Text color={entry.isOwn ? 'claude' : undefined} dimColor={!entry.isOwn}>{`${entry.logger} `}</Text>}
      {entry.spans.map(span => spanView(ui, span, tone))}
    </Text>
  )
}

function spanView(ui: Ui, span: LogEntry['spans'][number], tone: string | undefined): RenderElement {
  const { Text } = ui

  return (
    <Text color={span.color ?? tone} weight={span.bold ? 'bold' : undefined} italic={span.italic} underline={span.underline} strikethrough={span.strike}>
      {span.text}
    </Text>
  )
}

/** A folded stack trace: its first line and a toggle, or every line with the project's own frames marked. */
function traceView(ctx: Ctx, session: RunSession, entry: LogEntry): RenderElement {
  const { ui, control, set, view } = ctx
  const { Box, Button, Text } = ui
  const trace = entry.trace!
  const id = traceId(session, entry)
  const isOpen = isExpanded(view, id)
  const packages = session.workspace.ownPackages
  const ownFrames = trace.filter(line => isOwnFrame(line, packages)).length
  // The exception's own line ("java.lang.NullPointerException: ...") stays in view while the frames are folded
  const headLine = /^\s+at\s/.test(trace[0]!) ? null : trace[0]!
  const folded = trace.length - (headLine === null ? 0 : 1)

  return (
    <Box flexDirection="column" paddingLeft={2}>
      {!isOpen && headLine !== null && (
        <Text mono color="error">
          {headLine.trim()}
        </Text>
      )}
      <Box flexDirection="row" columnGap={1} flexWrap="wrap">
        {(folded > 0 || isOpen) && (
          <Button key={id} plain dimColor onPress={() => void toggleExpanded(set, id)}>
            {isOpen ? '▾ Hide Stack Trace' : `▸ ${plural(folded, 'more line')}`}
            {ownFrames > 0 && <Text color="claude">{` · ${ownFrames} in your code`}</Text>}
          </Button>
        )}
        <Button key={`ask:${id}`} label="Ask Claude" onPress={() => void control.askClaude(session, entry)} />
        <Button key={`copy:${id}`} label="Copy" onPress={press => void control.copy(session.buffer.toText([entry]), press.surface, 'the error')} />
      </Box>
      {isOpen &&
        trace.map(line => {
          const isOwn = isOwnFrame(line, packages)
          const isCause = /^\s*(Caused by|Suppressed):/.test(line) || !/^\s/.test(line)

          return (
            <Text mono color={isOwn ? 'claude' : isCause ? 'error' : undefined} dimColor={!isOwn && !isCause} weight={isOwn ? 'semibold' : undefined}>
              {line}
            </Text>
          )
        })}
    </Box>
  )
}

/** Console input for programs that read it: a server's commands, a plain app's input. */
function consoleInput(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control } = ctx
  const { Input } = ui
  const sent = session.buffer.entries.filter(entry => entry.kind === 'system' && entry.text.startsWith('> ')).length

  return (
    <Input
      key={`console-input:${session.id}:${sent}`}
      label="›"
      placeholder={session.target.isGame ? 'Send a server command, like "list" or "op Dev"' : 'Type a line for the program'}
      submitLabel="send"
      onSubmit={value => void (value.trim() === '' ? undefined : control.runner.send(session, value))}
    />
  )
}

function clock(time: number): string {
  const date = new Date(time)

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
