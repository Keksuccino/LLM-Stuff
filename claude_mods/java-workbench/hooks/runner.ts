import type { Child } from 'claude-code'

import { LogBuffer, ownMarkersOf } from './console'
import type { Host } from './host'
import type { RunTarget, Workspace } from './model'
import { descendantsOf, findProgram, type ProcessInfo, signalPids, snapshotProcesses } from './system'
import { INIT_SCRIPT, MAIN_TOKEN, PROJECT_TOKEN } from './targets'

/** Where a run stands. `stopping` waits for the program to end after Stop. */
export type RunStatus = 'starting' | 'building' | 'running' | 'stopping' | 'exited' | 'failed' | 'stopped'

/** A started run or build, with its console. */
export type RunSession = {
  id: string
  kind: 'run' | 'build'
  /** The target's label and the workspace, as the run chips show it. */
  title: string
  workspace: Workspace
  target: RunTarget
  status: RunStatus
  /** The current stage in words: `Building`, `Loading Mods`. */
  stage: string
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  /** How long the game took to start, once it did. */
  readyAfterMs?: number
  tasksDone: number
  /** The tasks the last finished run of this target needed, for the build progress; unknown on a first run. */
  tasksExpected?: number
  buffer: LogBuffer
  /** The program the run started (the game's JVM), found by its command line. */
  programPid?: number
  memoryBytes?: number
  /** Set by Stop and Kill, so the end reads as stopped rather than failed. */
  stopRequested?: 'stop' | 'kill'
  token?: Child
  childPid?: number
}

/** After Stop, how long the program gets to end by itself before it is terminated. */
const STOP_GRACE_MS = 10_000

/** Finished runs kept with their consoles; past this the oldest go, so a long session's memory stays bounded. */
const MAX_FINISHED = 12

/** Gradle's task line, for the build progress. */
const TASK_LINE = /^> Task (\S+)/

/** Milestones of a Minecraft start, in order: the line that marks each, and the stage it begins. */
const GAME_STAGES: readonly [RegExp, string][] = [
  [/Loading Minecraft .* with Fabric Loader|ModLauncher running|Loading Minecraft .* with Quilt Loader/, 'Loading Mods'],
  [/Setting user: |Backend library: LWJGL/, 'Starting Game'],
  [/Reloading ResourceManager/, 'Loading Resources'],
]

/** The line that says the game is up: the client's sound engine (late in its start), a server's Done. */
const GAME_READY = /Sound engine started|Done \(\d+[.,]\d+s\)! For help/

/** Starts runs and builds as held children, reads their output into their consoles and ends them. */
export class Runner {

  readonly sessions: RunSession[] = []
  private nextId = 1

  constructor(private readonly host: Host, private readonly onChange: (session: RunSession) => void, private readonly onEnd: (session: RunSession) => void) {}

  /**
   * Starts a target. `mainClass` fills a custom target's main class (`project|class` for Gradle). The read loop runs on
   * after this returns, for the run's life.
   */
  async start(workspace: Workspace, target: RunTarget, kind: 'run' | 'build', options: { mainClass?: string; tasksExpected?: number } = {}): Promise<RunSession> {
    const engine = this.host.engine
    const now = await engine.now()
    const session: RunSession = {
      id: `run-${this.nextId++}`,
      kind,
      title: kind === 'build' ? `Build ${workspace.label}` : target.label,
      workspace,
      target,
      status: 'starting',
      stage: 'Starting',
      startedAt: now,
      tasksDone: 0,
      buffer: new LogBuffer(ownMarkersOf(workspace.ownPackages, workspace.mod.id, workspace.mod.name)),
    }
    if (options.tasksExpected !== undefined) {
      session.tasksExpected = options.tasksExpected
    }
    const finished = this.sessions.filter(one => !isLive(one))
    for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED + 1))) {
      this.sessions.splice(this.sessions.indexOf(old), 1)
    }
    this.sessions.push(session)
    const argv = this.resolveArgv(target.argv, options.mainClass)
    const env: Record<string, string> = { ...target.env }
    if (workspace.javaVersion !== undefined) {
      const javaHome = await this.host.javaHome(workspace.javaVersion)
      if (javaHome !== undefined) {
        env.JAVA_HOME = javaHome
      } else {
        session.buffer.note(`No Java ${workspace.javaVersion} JDK found, so the default JDK is used. Install one to match the project.`, 'warn')
      }
    }
    session.buffer.note(`$ ${argv.map(word => (/\s/.test(word) ? JSON.stringify(word) : word)).join(' ')}`)
    try {
      const opened = await engine.open(argv, workspace.path, env)
      session.token = opened.token
      if (opened.pid !== undefined) {
        session.childPid = opened.pid
      }
      session.status = argv.some(word => word.includes('gradlew') || word === 'gradle') ? 'building' : 'running'
      session.stage = session.status === 'building' ? 'Building' : 'Running'
    } catch (error) {
      session.status = 'failed'
      session.endedAt = await engine.now()
      session.buffer.note(`Couldn't start: ${error instanceof Error ? error.message : String(error)}`, 'error')
      this.onChange(session)
      this.onEnd(session)

      return session
    }
    this.onChange(session)
    void this.readLoop(session)

    return session
  }

  /** Sends a line to the program's console input. */
  async send(session: RunSession, line: string): Promise<boolean> {
    if (session.token === undefined || !isLive(session)) {
      return false
    }
    try {
      await this.host.engine.send(session.token, `${line}\n`)
      session.buffer.note(`> ${line}`)
      this.onChange(session)

      return true
    } catch {
      return false
    }
  }

  /**
   * Asks the run to end: an interrupt, which Gradle passes on as a cancel (ending the game it started) and a plain
   * program takes as Ctrl+C. Whatever still runs after the grace period is terminated.
   */
  async stop(session: RunSession): Promise<void> {
    if (!isLive(session) || session.token === undefined) {
      return
    }
    session.stopRequested = 'stop'
    session.status = 'stopping'
    session.stage = 'Stopping'
    this.onChange(session)
    await this.signal(session, 'SIGINT')
    this.host.engine.after(STOP_GRACE_MS, () => {
      if (isLive(session)) {
        void this.terminateTree(session, 'TERM')
      }
    })
  }

  /** Ends the run at once: the started program and every process under the run, with no chance to save. */
  async kill(session: RunSession): Promise<void> {
    if (!isLive(session)) {
      return
    }
    session.stopRequested = 'kill'
    session.status = 'stopping'
    session.stage = 'Killing'
    this.onChange(session)
    await this.terminateTree(session, 'KILL')
    if (session.token !== undefined) {
      try {
        await this.host.engine.close(session.token)
      } catch {
        // Already ended: the read loop reports the exit
      }
    }
  }

  /** Takes a finished run off the list. */
  remove(session: RunSession): void {
    const index = this.sessions.indexOf(session)
    if (index >= 0 && !isLive(session)) {
      this.sessions.splice(index, 1)
    }
  }

  /** Reads which program each live run started and how much memory it holds, from one process snapshot. */
  updatePrograms(processes: readonly ProcessInfo[]): boolean {
    let isChanged = false
    const claimed = new Set(this.sessions.map(session => session.programPid).filter((pid): pid is number => pid !== undefined))
    for (const session of this.sessions) {
      if (!isLive(session) || (!session.target.isGame && session.target.source !== 'custom')) {
        continue
      }
      let program = session.programPid === undefined ? undefined : processes.find(process => process.pid === session.programPid)
      if (program === undefined) {
        // A Gradle run's program runs under the daemon and names the workspace; any other runs in the run's own process tree
        program = findProgram(processes, session.workspace.path, sideHint(session), claimed) ?? ownJava(processes, session.childPid, claimed)
        if (program !== undefined) {
          claimed.add(program.pid)
          session.programPid = program.pid
        }
      }
      const memory = program?.rssBytes
      if (memory !== session.memoryBytes) {
        if (memory === undefined) {
          delete session.memoryBytes
        } else {
          session.memoryBytes = memory
        }
        isChanged = true
      }
    }

    return isChanged
  }

  private resolveArgv(argv: readonly string[], mainClass: string | undefined): string[] {
    const [project, className] = mainClass?.includes('|') ? mainClass.split('|') : [':', mainClass ?? '']

    return argv.map(word => (word === INIT_SCRIPT ? `${this.host.engine.pluginRoot}/${INIT_SCRIPT}` : word.replaceAll(MAIN_TOKEN, className ?? '').replaceAll(PROJECT_TOKEN, project === ':' ? '' : project ?? '')))
  }

  private async readLoop(session: RunSession): Promise<void> {
    const engine = this.host.engine
    const token = session.token!
    let code: number | null = null
    let signal: string | null = null
    try {
      for (;;) {
        const piece = await engine.read(token)
        if ('exit' in piece) {
          code = piece.exit.code
          signal = piece.exit.signal
          break
        }
        if ('text' in piece) {
          const lines = session.buffer.push(piece.stream, piece.text)
          await this.track(session, lines)
          this.onChange(session)
        }
      }
    } catch (error) {
      session.buffer.note(`The run's output ended unexpectedly: ${error instanceof Error ? error.message : String(error)}`, 'warn')
    }
    session.buffer.flush()
    session.endedAt = await engine.now()
    session.exitCode = code
    const duration = formatDuration(session.endedAt - session.startedAt)
    if (session.stopRequested !== undefined) {
      session.status = 'stopped'
      session.stage = session.stopRequested === 'kill' ? 'Killed' : 'Stopped'
      session.buffer.note(`${session.stopRequested === 'kill' ? 'Killed' : 'Stopped'} after ${duration}.`, 'warn')
    } else if (code === 0) {
      session.status = 'exited'
      session.stage = session.kind === 'build' ? 'Built' : 'Finished'
      session.buffer.note(`Finished after ${duration}.`, 'info', true)
    } else {
      session.status = 'failed'
      session.stage = session.kind === 'build' ? 'Build Failed' : 'Failed'
      session.buffer.note(signal !== null ? `Ended by ${signal} after ${duration}.` : `Exited with code ${code ?? '?'} after ${duration}.`, 'error')
    }
    // A Stop that only reached the Gradle client can leave the game running: end what is left of the run
    if (session.programPid !== undefined) {
      await signalPids(this.host, [session.programPid], 'TERM')
    }
    delete session.memoryBytes
    this.onChange(session)
    this.onEnd(session)
  }

  /** Follows the build's tasks and the game's start through the lines it wrote. */
  private async track(session: RunSession, lines: readonly string[]): Promise<void> {
    for (const line of lines) {
      if (session.status === 'stopping') {
        return
      }
      if (TASK_LINE.test(line)) {
        session.tasksDone++
        const task = TASK_LINE.exec(line)![1]!
        if (session.kind === 'run' && session.target.argv.some(word => word.endsWith(task) || task.endsWith(`:${word}`) || task === `:${word}`)) {
          session.status = 'running'
          session.stage = 'Launching'
        }
        continue
      }
      if (session.kind !== 'run' || !session.target.isGame) {
        continue
      }
      for (const [pattern, stage] of GAME_STAGES) {
        if (pattern.test(line)) {
          session.status = 'running'
          session.stage = stage
        }
      }
      if (session.readyAfterMs === undefined && GAME_READY.test(line)) {
        session.readyAfterMs = (await this.host.engine.now()) - session.startedAt
        session.stage = 'Running'
        session.buffer.note(`Game started in ${formatDuration(session.readyAfterMs)}.`, 'info', true)
      }
    }
  }

  private async signal(session: RunSession, signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL'): Promise<void> {
    if (session.token === undefined) {
      return
    }
    try {
      await this.host.engine.signal(session.token, signal)
    } catch {
      // Already ended
    }
  }

  /**
   * Ends the run's whole tree: the held child's group, every process under it, and the program it started, which a
   * Gradle daemon runs outside the child's group.
   */
  private async terminateTree(session: RunSession, signal: 'TERM' | 'KILL'): Promise<void> {
    const processes = await snapshotProcesses(this.host)
    const pids = new Set<number>()
    if (session.programPid !== undefined) {
      pids.add(session.programPid)
    } else {
      const program = findProgram(processes, session.workspace.path, sideHint(session), new Set())
      if (program !== undefined) {
        pids.add(program.pid)
      }
    }
    if (session.childPid !== undefined) {
      for (const pid of descendantsOf(processes, session.childPid)) {
        pids.add(pid)
      }
    }
    await signalPids(this.host, [...pids], signal)
    await this.signal(session, signal === 'KILL' ? 'SIGKILL' : 'SIGTERM')
  }
}

/** The first Java process in a run's own tree, the run's child itself included (`exec java` keeps its pid). */
function ownJava(processes: readonly ProcessInfo[], childPid: number | undefined, claimed: ReadonlySet<number>): ProcessInfo | undefined {
  if (childPid === undefined) {
    return undefined
  }
  const tree = new Set([childPid, ...descendantsOf(processes, childPid)])

  return processes.find(process => tree.has(process.pid) && !claimed.has(process.pid) && /(^|\/)java$/.test(process.command.split(' ')[0] ?? ''))
}

export function isLive(session: RunSession): boolean {
  return session.status === 'starting' || session.status === 'building' || session.status === 'running' || session.status === 'stopping'
}

/** What tells a run's program apart from another of the same workspace: its side, or its main class. */
function sideHint(session: RunSession): RegExp | null {
  const label = session.target.label.toLowerCase()
  if (session.target.source === 'custom') {
    return null
  }
  if (label.includes('server')) {
    return /server/i
  }

  return label.includes('client') ? /client/i : null
}

/** A duration as people say it: `42 s`, `3 min 12 s`, `1 h 4 min`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) {
    return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${seconds} s`
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
  }

  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}
