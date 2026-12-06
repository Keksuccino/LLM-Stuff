import type { RenderElement } from 'claude-code'

import type { LevelFilter, ViewState } from '../../types'
import { filterEntries, isOwnFrame, type LogEntry, traceKey, windowEnding } from '../console'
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

/** The console keeps at least this many rows, however much the controls above it take. */
const MIN_CONSOLE_ROWS = 6

/** The Auto-Scroll Console row's height, held while it is empty: a button's height, in rows. */
const FOLLOW_ROW_ROWS = 2

/** The console scrollbar's `Client` key: its clicks and drags arrive as `ui.message` under it. */
export const SCROLLBAR_KEY = 'console-scrollbar'

export function runTab(ctx: Ctx): RenderElement {
  const { ui, control, view } = ctx
  const { Box } = ui
  const workspace = control.workspace(view.runWorkspace)!
  const target = pickTarget(workspace, view.runTarget)
  const session = control.session(view.activeRun)

  return (
    // minHeight 0 down the whole chain: the desktop app (as CSS does) never shrinks a box below its content otherwise,
    // and the console would push the controls under it out of view
    <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1} minHeight={0}>
      <Box flexDirection="column" gap={1} flexShrink={0}>
        {launcher(ctx, workspace, target)}
        {control.runner.sessions.length > 0 && runChips(ctx, session)}
      </Box>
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
          // While the target runs, Run is dimmed and does nothing: Stop, Kill and Restart are below the console
          <Button key="run" variant={liveOfTarget === undefined ? 'primary' : 'secondary'} label="Run" dimColor={liveOfTarget !== undefined} onPress={() => (liveOfTarget === undefined ? void control.run(workspace, target) : undefined)} />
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
            <Button key={`chip:${session.id}`} variant={session === active ? 'primary' : 'secondary'} onPress={() => void set(view => ({ ...view, activeRun: session.id, consoleAnchor: null }))}>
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
 * The active run: the console's toolbar, its output filling the room left, then the run's state, its controls and its
 * input, which stay in view below the output.
 */
function sessionView(ctx: Ctx, session: RunSession): RenderElement {
  const { ui } = ctx
  const { Box } = ui

  return (
    <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1} minHeight={0}>
      {consoleToolbar(ctx, session)}
      {consoleView(ctx, session)}
      {statusBar(ctx, session)}
      {isLive(session) && consoleInput(ctx, session)}
    </Box>
  )
}

function statusBar(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control, view } = ctx
  const { Box, Button, Progress, Text } = ui
  const state = runState(session)
  const live = isLive(session)
  const facts = [
    session.workspace.label,
    live ? `since ${clock(session.startedAt)}` : session.endedAt === undefined ? null : formatDuration(session.endedAt - session.startedAt),
    session.readyAfterMs === undefined ? null : `started in ${formatDuration(session.readyAfterMs)}`,
    session.memoryBytes === undefined ? null : formatBytes(session.memoryBytes),
  ].filter((fact): fact is string => fact !== null)
  const newer = newerRows(ctx, session)

  return (
    <Box flexDirection="column" gap={1} flexShrink={0}>
      {/* Always there, empty while the console follows its output, so the controls under it never move */}
      <Box flexDirection="row" alignItems="center" columnGap={2} height={FOLLOW_ROW_ROWS}>
        {newer > 0 && <Button key="console-follow" label="Auto-Scroll Console" onPress={() => void control.followOutput()} />}
        {newer > 0 && <Text color="suggestion">{`${plural(newer, 'newer line')} below`}</Text>}
      </Box>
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

/** How many rows lie below the console's window while it is scrolled up; 0 while it follows the newest. */
function newerRows(ctx: Ctx, session: RunSession): number {
  const { control, view } = ctx
  if (view.consoleAnchor === null) {
    return 0
  }
  const entries = filterEntries(session.buffer.entries, view.level, view.search)

  return entries.length - 1 - control.consoleEnd(entries, view, control.consoleLayout(view, session))
}

function consoleToolbar(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Input, Select, Text } = ui
  const logFile = session.target.runDir === undefined ? undefined : `${session.target.runDir}/logs/latest.log`
  // A new filter changes which rows there are: the console goes back to following the newest
  const filter = (change: Partial<ViewState>): void => void set(state => ({ ...state, ...change, consoleAnchor: null }))

  return (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center" flexShrink={0}>
      <Box flexGrow={1} minWidth={16}>
        <Input key="console-search" placeholder="Filter the output" value={view.search} onInput={value => filter({ search: value })} onSubmit={value => filter({ search: value })} />
      </Box>
      <Select key="console-level" options={LEVEL_OPTIONS} value={view.level} onSelect={value => filter({ level: value as LevelFilter })} />
      <Button key="console-wrap" onPress={() => void control.toggleWrapLines()}>
        <Text color={view.wrapLines ? 'claude' : undefined}>{view.wrapLines ? '☑ ' : '☐ '}</Text>
        Wrap Lines
      </Button>
      <Button key="console-copy" label="Copy" onPress={press => void control.copy(session.buffer.toText(filterEntries(session.buffer.entries, view.level, view.search)), press.surface, view.search === '' && view.level === 'all' ? 'the output' : 'the shown output')} />
      <Button key="console-clear" label="Clear" onPress={() => void (session.buffer.clear(), filter({}), control.redraw())} />
      {logFile !== undefined && <Button key="console-log" label="Open Log" onPress={() => void control.reveal(logFile)} />}
    </Box>
  )
}

/**
 * The rows that end at the console's anchor (the newest while following), in a box that takes the room the controls
 * leave and shows its bottom: rows that don't fit are cut off at the top. Only about a screenful is drawn, so a redraw
 * stays quick however long the output gets. Unwrapped, the rows scroll sideways together.
 */
function consoleView(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, view, control } = ctx
  const { Box, Client, Text } = ui
  const entries = filterEntries(session.buffer.entries, view.level, view.search)
  const layout = control.consoleLayout(view, session)
  const end = control.consoleEnd(entries, view, layout)
  const window = windowEnding(entries, end, layout)
  const shown = entries.slice(window.start, end + 1)

  return (
    <Box flexDirection="row" flexGrow={1} flexShrink={1} minHeight={MIN_CONSOLE_ROWS} overflow="hidden" borderStyle="round" borderDimColor paddingLeft={1}>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} overflow="hidden" justifyContent={window.fills ? 'flex-end' : 'flex-start'}>
        {entries.length === 0 ? (
          <Text dimColor>{session.buffer.entries.length === 0 ? 'No output yet.' : 'No output matches the filter.'}</Text>
        ) : (
          <Box flexDirection="column" flexShrink={0} overflowX={view.wrapLines ? 'visible' : 'scroll'}>
            {shown.map(entry => entryView(ctx, session, entry))}
          </Box>
        )}
      </Box>
      <Client key={SCROLLBAR_KEY} module="./scrollbar.tsx" width={1} height="100%" props={{ first: window.start, last: end, total: entries.length }} />
    </Box>
  )
}

function traceId(session: RunSession, entry: LogEntry): string {
  return traceKey(session.id, entry.id)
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

/**
 * The run's console input, for any program: a line goes to its standard input, as typed into a terminal. One row tall
 * given explicitly: the desktop app lays a text field with rows out across the whole width.
 */
function consoleInput(ctx: Ctx, session: RunSession): RenderElement {
  const { ui, control } = ctx
  const { Box, Input } = ui
  // A new key per line sent: the field starts empty again after each one
  const sent = session.buffer.entries.filter(entry => entry.kind === 'system' && entry.text.startsWith('> ')).length

  return (
    <Box flexDirection="column" flexShrink={0}>
      <Input
        key={`console-input:${session.id}:${sent}`}
        rows={1}
        placeholder={session.target.isGame && session.target.readsInput ? 'Send a server command, like "list" or "op Dev"' : "Send a line to the program's console input"}
        submitLabel="Send"
        onSubmit={value => void (value.trim() === '' ? undefined : control.runner.send(session, value))}
      />
    </Box>
  )
}

function clock(time: number): string {
  const date = new Date(time)

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
