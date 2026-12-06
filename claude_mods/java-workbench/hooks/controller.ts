import type { RenderSurface, Timer } from 'claude-code'

import type { BandState, Tab, ViewState } from '../types'
import { writeCommitMessages } from './commit-message'
import { type ConsoleLayout, filterEntries, indexAtOrBefore, type LogEntry, lowestEnd, traceKey } from './console'
import { detectProject } from './detect'
import { commitAll, fetch, planRemote, pull, push, readBranches, readCommitDetails, readLog, readPendingChanges, readRepoState, readSubjects } from './git'
import { type Host, mapLimited } from './host'
import type { Commit, Project, RepoState, RunTarget, Workspace } from './model'
import { isLive, type RunSession, Runner } from './runner'
import { type DaemonInfo, findDaemons, snapshotProcesses, stopDaemons } from './system'
import { findMainClasses, gradleCommand } from './targets'

/** How the controller reaches the sidebar's view state, which lives in `$.state` atoms of the hooks module. */
export type ViewAccess = {
  get: () => Promise<ViewState>
  set: (change: (view: ViewState) => ViewState) => Promise<void>
  /** Raises `rev`, so every drawing of the project data redraws. */
  bump: () => Promise<void>
  /** Sets what the band's button shows; the band redraws only when it changed. */
  band: (state: BandState) => Promise<void>
}

/** A repository the Changes tab offers: the agent root itself or a workspace. */
export type RepoEntry = { path: string; label: string; isAgentRoot: boolean }

/** A message for several repositories at once: Haiku gives ports of one change the same message. */
export type MessageGroup = { id: string; paths: string[]; message: string }

/** Where one repository's commit and push stand. */
export type CommitStep = { state: 'waiting' | 'committing' | 'pushing' | 'pulling' | 'done' | 'failed'; text?: string }

/** The Changes tab's flow: messages being written or edited, then the steps per repository. */
export type CommitFlow = { phase: 'idle' | 'writing' | 'editing' | 'working'; groups: MessageGroup[]; error?: string; steps: Record<string, CommitStep> }

/** A build of every workspace, one after another. */
export type BuildAll = { order: string[]; current: number; runs: Record<string, string>; isCancelled: boolean; startedAt: number; endedAt?: number }

/** The loaded history of one repository and branch. */
export type HistoryPage = { key: string; commits: Commit[]; isComplete: boolean; branches: string[]; isLoading: boolean }

/** How often git status is read again while the sidebar is open. */
const STATUS_INTERVAL_MS = 20_000

/** How often the remotes are fetched while the sidebar is open, for ahead and behind. */
const FETCH_INTERVAL_MS = 5 * 60_000

/** How often the process snapshot runs while a run is live or the sidebar is open. */
const PROCESS_INTERVAL_MS = 3_000

/** The fastest the drawings follow a run's output; output in between is drawn together. */
const REDRAW_INTERVAL_MS = 150

const HISTORY_PAGE = 100

/** Console rows one row of the wheel moves: a fifth of the console, at least this many. */
const MIN_CONSOLE_ROWS_PER_TICK = 5
const CONSOLE_SHARE_PER_TICK = 5

/** The store key of the Wrap Lines setting: one for every project and session. */
const WRAP_LINES_KEY = 'wrap-lines'

/** Until the scrollbar measured the console: the pane's rows less what the Run tab draws around the console. */
const PANE_ROWS_BESIDE_CONSOLE = 18
const MIN_GUESSED_CONSOLE_ROWS = 6

/** Subjects read per workspace for the port check. */
const PORT_SUBJECTS = 600

/**
 * The sidebar's model and actions: the project, its repositories, runs, builds, the commit flow and the history. The
 * drawings read it; buttons call it; changes reach the drawings through `rev`.
 */
export class Controller {

  project: Project | null = null
  isDetecting = false
  /** Whether the project has been read once: until then, no project means it isn't known yet. */
  hasDetected = false
  repos = new Map<string, RepoState>()
  daemons: DaemonInfo[] = []
  flow: CommitFlow = { phase: 'idle', groups: [], steps: {} }
  build: BuildAll | null = null
  history: HistoryPage | null = null
  details = new Map<string, { body: string; files: string[] } | 'loading'>()
  /** Commit subjects per workspace path, for telling which workspaces have a change. */
  portSubjects = new Map<string, Set<string>>()
  mainClasses = new Map<string, string[] | 'loading'>()
  isPaneOpen = false
  /** The tab the pane drew last: the wheel scrolls the console only while the Run tab shows one. */
  visibleTab: Tab | null = null
  /** The console's rows, as its scrollbar measured them; null until it has. */
  consoleRows: number | null = null
  /** The console's columns, from the pane's width less its frame and scrollbar. */
  consoleColumns = 80
  /** The pane's body rows, for a guess at the console's height until the scrollbar measured it. */
  paneRows = 40
  private isParking = false
  isStoppingDaemons = false
  readonly runner: Runner
  private cwd = ''
  private sessionId = ''
  /** Counts the project reads, so a read that a newer one overtook is dropped. */
  private detectRun = 0
  private lastStatusAt = 0
  private lastFetchAt = 0
  private isRedrawQueued = false
  private lastBand: BandState | null = null
  private isStatusRunning = false
  private processTimer: Timer | undefined

  constructor(readonly host: Host, private readonly view: ViewAccess) {
    this.runner = new Runner(host, () => this.redraw(), session => void this.onRunEnd(session))
  }

  /** Reads the stored settings, then the project of the session's folder. */
  async init(): Promise<void> {
    const wrap: unknown = await this.host.engine.storeGet(WRAP_LINES_KEY)
    if (typeof wrap === 'boolean') {
      await this.view.set(view => ({ ...view, wrapLines: wrap }))
    }
    await this.followRoot()
  }

  /**
   * Reads the project of the session's project root when it isn't the folder read last. The desktop app starts spare
   * engines in a neutral folder and moves one into a new session's folder when the session takes it, after
   * `session.start`: the first read there finds no project, and this reads the project again once the session moved.
   */
  async followRoot(): Promise<void> {
    const root = await this.host.engine.root().catch(() => this.cwd)
    if (root === this.cwd) {
      return
    }
    this.cwd = root
    this.sessionId = await this.host.engine.sessionId().catch(() => '')
    await this.detect()
    if (this.project === null || this.cwd !== root) {
      return
    }
    // The last run of this project, from an earlier session, is what the Run tab offers first
    const last: unknown = await this.host.engine.storeGet(`last-run:${this.project.root}`)
    if (typeof last === 'object' && last !== null && typeof (last as { workspace?: unknown }).workspace === 'string') {
      const { workspace, target } = last as { workspace: string; target?: unknown }
      await this.view.set(view => (view.runWorkspace !== null ? view : { ...view, runWorkspace: workspace, runTarget: typeof target === 'string' ? target : null }))
    }
  }

  async detect(): Promise<void> {
    const run = ++this.detectRun
    this.isDetecting = true
    this.redraw()
    let project: Project | null
    try {
      project = await detectProject(this.host, this.cwd, this.sessionId)
    } finally {
      if (run === this.detectRun) {
        this.isDetecting = false
        this.hasDetected = true
      }
    }
    // A read of a folder the session has since left: the newer read decides
    if (run !== this.detectRun) {
      return
    }
    this.project = project
    this.repos.clear()
    this.history = null
    this.portSubjects.clear()
    this.redraw()
    if (this.project !== null && this.isPaneOpen) {
      this.ensureProcessTimer()
      await this.refreshRepos(true)
      void this.fetchRemotes(false)
    }
  }

  /**
   * Opens the sidebar and brings its data up to date. Opened while the project is still being read, it says so and
   * fills in once the read is done; outside Java projects, it says it is for Java projects only.
   */
  async openPane(focus: boolean): Promise<void> {
    await this.host.engine.openPane(focus)
    this.isPaneOpen = true
    if (this.project === null) {
      return
    }
    this.ensureProcessTimer()
    void this.refreshRepos(false)
    void this.fetchRemotes(false)
  }

  onPaneClosed(): void {
    this.isPaneOpen = false
  }

  /**
   * Called every few seconds: reads the project again if the session moved to another folder, and git when the sidebar
   * is open and the data is old.
   */
  async tick(): Promise<void> {
    await this.followRoot()
    if (this.isPaneOpen && (await this.host.engine.now()) - this.lastStatusAt > STATUS_INTERVAL_MS) {
      await this.refreshRepos(false)
    }
  }

  // ----- Repositories -----

  /** The repositories of the project: the agent root's own first, then the workspaces. */
  repoEntries(): RepoEntry[] {
    if (this.project === null) {
      return []
    }
    const entries: RepoEntry[] = this.project.workspaces.map(workspace => ({ path: workspace.path, label: workspace.label, isAgentRoot: false }))
    if (this.project.kind === 'agent-root') {
      entries.unshift({ path: this.project.root, label: 'Agent Root', isAgentRoot: true })
    }

    return entries
  }

  async refreshRepos(force: boolean): Promise<void> {
    if (this.project === null || (this.isStatusRunning && !force)) {
      return
    }
    this.isStatusRunning = true
    try {
      const entries = this.repoEntries()
      const states = await mapLimited(entries, entry => readRepoState(this.host, entry.path, entry.label))
      for (const [index, state] of states.entries()) {
        // An agent root that is no repository of its own has nothing to show
        if (state.error !== undefined && entries[index]!.isAgentRoot) {
          this.repos.delete(state.path)
        } else {
          this.repos.set(state.path, state)
        }
      }
      this.lastStatusAt = await this.host.engine.now()
    } finally {
      this.isStatusRunning = false
    }
    this.redraw()
  }

  /** Fetches every repository's remote in the background, at most every few minutes unless asked. */
  async fetchRemotes(force: boolean): Promise<void> {
    const now = await this.host.engine.now()
    if (this.project === null || (!force && now - this.lastFetchAt < FETCH_INTERVAL_MS)) {
      return
    }
    this.lastFetchAt = now
    await mapLimited(
      [...this.repos.values()].filter(repo => repo.remoteUrl !== null),
      async repo => {
        const plan = await planRemote(this.host, repo.path)
        if (plan.isOk) {
          await fetch(this.host, repo.path, plan.value)
        }
      },
      4,
    )
    await this.refreshRepos(true)
  }

  // ----- Runs -----

  workspace(path: string | null): Workspace | undefined {
    return this.project?.workspaces.find(workspace => workspace.path === path) ?? this.project?.workspaces[0]
  }

  /** Starts the target the Run tab has picked. */
  async run(workspace: Workspace, target: RunTarget): Promise<void> {
    const view = await this.view.get()
    const mainClass = view.mainClasses[workspace.path]
    if (target.source === 'custom' && (mainClass === undefined || mainClass === '')) {
      this.host.engine.toast('Pick the main class to run first.')

      return
    }
    const expected = await this.host.engine.storeGet(taskKey(workspace, target))
    const session = await this.runner.start(workspace, target, 'run', { ...(mainClass === undefined ? {} : { mainClass }), ...(typeof expected === 'number' ? { tasksExpected: expected } : {}) })
    await this.view.set(current => ({ ...current, activeRun: session.id, consoleAnchor: null }))
    await this.host.engine.storeSet(`last-run:${this.project?.root}`, { workspace: workspace.path, target: target.id })
    this.ensureProcessTimer()
  }

  /** Stops a live run, then starts its target again. */
  async restart(session: RunSession): Promise<void> {
    if (isLive(session)) {
      await this.runner.stop(session)
      for (let waited = 0; isLive(session) && waited < 15_000; waited += 250) {
        await this.host.engine.sleep(250)
      }
      if (isLive(session)) {
        await this.runner.kill(session)
      }
    }
    this.runner.remove(session)
    await this.run(session.workspace, session.target)
  }

  session(id: string | null): RunSession | undefined {
    const sessions = this.runner.sessions

    return sessions.find(session => session.id === id) ?? sessions[sessions.length - 1]
  }

  async clearFinishedRuns(): Promise<void> {
    for (const session of [...this.runner.sessions]) {
      if (!isLive(session) && session.kind === 'run') {
        this.runner.remove(session)
      }
    }
    await this.view.set(view => ({ ...view, activeRun: null }))
    this.redraw()
  }

  /** Puts an error and its stack trace into the prompt, ready for a question about it. */
  async askClaude(session: RunSession, entry: LogEntry): Promise<void> {
    const where = session.kind === 'build' ? `building ${session.workspace.label}` : `running ${session.target.label} in ${session.workspace.label}`
    const block = [entry.text, ...(entry.trace ?? [])].join('\n')
    await this.host.engine.fillPrompt(`This came up while ${where} (${session.workspace.path}):\n\n\`\`\`\n${block}\n\`\`\`\n\n`)
  }

  async copy(text: string, surface: RenderSurface, what: string): Promise<void> {
    const copied = await this.host.engine.copy(text, surface)
    this.host.engine.toast(copied.isCopied ? `Copied ${what}.` : `Couldn't copy ${what}.`)
  }

  async loadMainClasses(workspace: Workspace): Promise<void> {
    if (this.mainClasses.has(workspace.path)) {
      return
    }
    this.mainClasses.set(workspace.path, 'loading')
    this.redraw()
    this.mainClasses.set(workspace.path, await findMainClasses(this.host, workspace))
    this.redraw()
  }

  private async onRunEnd(session: RunSession): Promise<void> {
    if (session.kind === 'run' && session.tasksDone > 0 && session.readyAfterMs !== undefined) {
      await this.host.engine.storeSet(taskKey(session.workspace, session.target), session.tasksDone)
    }
    if (this.build !== null && Object.values(this.build.runs).includes(session.id)) {
      void this.continueBuild()
    }
    this.redraw()
  }

  // ----- Build all -----

  /** Builds every workspace with Gradle, one after another, so their daemons don't all hold memory at once. */
  async buildAll(): Promise<void> {
    if (this.project === null || (this.build !== null && this.build.endedAt === undefined)) {
      return
    }
    const order = this.project.workspaces.filter(workspace => workspace.buildTool === 'gradle').map(workspace => workspace.path)
    this.build = { order, current: -1, runs: {}, isCancelled: false, startedAt: await this.host.engine.now() }
    await this.continueBuild()
  }

  async cancelBuild(): Promise<void> {
    if (this.build === null || this.build.endedAt !== undefined) {
      return
    }
    this.build.isCancelled = true
    const current = this.runner.sessions.find(session => session.id === this.build?.runs[this.build.order[this.build.current] ?? ''])
    if (current !== undefined && isLive(current)) {
      await this.runner.stop(current)
    } else {
      await this.continueBuild()
    }
  }

  private async continueBuild(): Promise<void> {
    const build = this.build
    if (build === null) {
      return
    }
    build.current++
    const path = build.order[build.current]
    const workspace = this.project?.workspaces.find(one => one.path === path)
    if (build.isCancelled || workspace === undefined) {
      build.endedAt = await this.host.engine.now()
      this.redraw()

      return
    }
    const target: RunTarget = { id: 'build', label: `Build ${workspace.label}`, source: 'gradle', readsInput: false, isGame: false, argv: [...gradleCommand(workspace), 'build'] }
    const session = await this.runner.start(workspace, target, 'build')
    build.runs[workspace.path] = session.id
    this.redraw()
  }

  /** The jars a workspace's build made, newest layout first: each loader module's `build/libs`, or the root's. */
  async builtJars(workspace: Workspace): Promise<string[]> {
    const folders = workspace.loaders.length > 0 && workspace.modules.length > 0 ? workspace.loaders.map(loader => `${workspace.path}/${loader}/build/libs`) : [`${workspace.path}/build/libs`]
    const jars: string[] = []
    for (const folder of folders) {
      for (const entry of await this.host.list(folder)) {
        if (entry.kind === 'file' && entry.name.endsWith('.jar') && !/-(sources|javadoc|dev|dev-shadow|plain|slim)\.jar$/.test(entry.name)) {
          jars.push(`${folder}/${entry.name}`)
        }
      }
    }

    return jars
  }

  async revealJars(workspace: Workspace): Promise<void> {
    const jars = await this.builtJars(workspace)
    if (jars.length === 0) {
      this.host.engine.toast(`No jars built for ${workspace.label} yet.`)

      return
    }
    await this.host.run(['/usr/bin/open', '-R', ...jars])
  }

  // ----- Memory and daemons -----

  private ensureProcessTimer(): void {
    if (this.processTimer === undefined) {
      this.processTimer = this.host.engine.every(PROCESS_INTERVAL_MS, () => void this.pollProcesses())
      void this.pollProcesses()
    }
  }

  private async pollProcesses(): Promise<void> {
    const hasLive = this.runner.sessions.some(isLive)
    if (!hasLive && !this.isPaneOpen) {
      return
    }
    const processes = await snapshotProcesses(this.host)
    const isChanged = this.runner.updatePrograms(processes)
    const daemons = findDaemons(processes)
    const daemonsChanged = daemons.length !== this.daemons.length || daemons.some((daemon, index) => Math.abs(daemon.rssBytes - (this.daemons[index]?.rssBytes ?? 0)) > 16 * 1024 ** 2)
    this.daemons = daemons
    if (isChanged || daemonsChanged) {
      this.redraw()
    }
  }

  async stopDaemons(): Promise<void> {
    if (this.isStoppingDaemons || this.project === null) {
      return
    }
    this.isStoppingDaemons = true
    this.redraw()
    try {
      const wrappers = this.project.workspaces.filter(workspace => workspace.hasWrapper).map(workspace => ({ path: workspace.path, version: workspace.gradleVersion }))
      await stopDaemons(this.host, wrappers)
      this.daemons = findDaemons(await snapshotProcesses(this.host))
      this.host.engine.toast(this.daemons.length === 0 ? 'Stopped all Gradle daemons.' : `${this.daemons.length} Gradle daemons are still shutting down.`)
    } finally {
      this.isStoppingDaemons = false
      this.redraw()
    }
  }

  // ----- Commit and push -----

  /** The repositories the commit takes: the picked ones, or every one with changes. */
  async commitTargets(): Promise<RepoState[]> {
    const view = await this.view.get()

    return this.selectedRepos(view)
  }

  selectedRepos(view: ViewState): RepoState[] {
    const withChanges = [...this.repos.values()].filter(repo => repo.files.length > 0)
    if (view.commitSelection === null) {
      return withChanges
    }

    return withChanges.filter(repo => view.commitSelection!.includes(repo.path))
  }

  async toggleRepo(path: string): Promise<void> {
    await this.view.set(view => {
      const current = view.commitSelection ?? [...this.repos.values()].filter(repo => repo.files.length > 0).map(repo => repo.path)

      return { ...view, commitSelection: current.includes(path) ? current.filter(one => one !== path) : [...current, path] }
    })
  }

  /** Has Haiku write a message for each picked repository; ports of one change share one message. */
  async writeMessages(): Promise<void> {
    const repos = await this.commitTargets()
    if (repos.length === 0 || this.flow.phase === 'writing' || this.flow.phase === 'working') {
      return
    }
    this.flow = { phase: 'writing', groups: this.flow.groups, steps: {} }
    this.redraw()
    try {
      const changes = await mapLimited(repos, async repo => ({ id: repo.label, label: repo.label, changes: await readPendingChanges(this.host, repo.path) }), 3)
      const written = await writeCommitMessages(this.host.engine.complete, changes)
      if (!written.isOk) {
        this.flow = { phase: 'editing', groups: this.flow.groups.length > 0 ? this.flow.groups : [{ id: 'all', paths: repos.map(repo => repo.path), message: '' }], steps: {}, error: `Haiku couldn't write the messages: ${written.error}.` }
      } else {
        const byMessage = new Map<string, string[]>()
        for (const repo of repos) {
          const message = written.value[repo.label] ?? ''
          byMessage.set(message, [...(byMessage.get(message) ?? []), repo.path])
        }
        this.flow = { phase: 'editing', groups: [...byMessage.entries()].map(([message, paths]) => ({ id: paths[0]!, paths, message })), steps: {} }
      }
    } catch (error) {
      this.flow = { phase: 'editing', groups: [{ id: 'all', paths: repos.map(repo => repo.path), message: '' }], steps: {}, error: `The changes couldn't be read: ${error instanceof Error ? error.message : String(error)}` }
    }
    this.redraw()
  }

  /** The message groups as the form shows them: Haiku's, or one shared field for every picked repository. */
  messageGroups(selected: readonly RepoState[]): MessageGroup[] {
    const paths = selected.map(repo => repo.path)
    const groups = this.flow.groups.map(group => ({ ...group, paths: group.paths.filter(path => paths.includes(path)) })).filter(group => group.paths.length > 0)
    const covered = new Set(groups.flatMap(group => group.paths))
    const missing = paths.filter(path => !covered.has(path))
    if (missing.length > 0) {
      const shared = groups.find(group => group.id === 'all')
      if (shared !== undefined) {
        shared.paths.push(...missing)
      } else {
        groups.push({ id: groups.length === 0 ? 'all' : `more-${missing[0]}`, paths: missing, message: '' })
      }
    }

    return groups
  }

  setMessage(groupId: string, paths: readonly string[], message: string): void {
    const existing = this.flow.groups.find(group => group.id === groupId)
    if (existing !== undefined) {
      existing.message = message
    } else {
      this.flow.groups.push({ id: groupId, paths: [...paths], message })
    }
    if (this.flow.phase === 'idle') {
      this.flow.phase = 'editing'
    }
  }

  /** Commits every picked repository with its message, then pushes each that has a remote. */
  async commitAndPush(shouldPush: boolean): Promise<void> {
    const view = await this.view.get()
    const repos = this.selectedRepos(view)
    const groups = this.messageGroups(repos)
    const messageOf = new Map(groups.flatMap(group => group.paths.map(path => [path, group.message.trim()] as const)))
    const empty = repos.filter(repo => (messageOf.get(repo.path) ?? '') === '')
    if (repos.length === 0 || empty.length > 0) {
      this.host.engine.toast(empty.length > 0 ? `Write a commit message for ${empty.map(repo => repo.label).join(', ')} first.` : 'Nothing to commit.')

      return
    }
    const footer = issueFooter(view)
    this.flow = { ...this.flow, phase: 'working', steps: Object.fromEntries(repos.map(repo => [repo.path, { state: 'waiting' as const }])) }
    this.redraw()
    await mapLimited(
      repos,
      async repo => {
        this.flow.steps[repo.path] = { state: 'committing' }
        this.redraw()
        const committed = await commitAll(this.host, repo.path, `${messageOf.get(repo.path)}${footer}`)
        if (!committed.isOk) {
          this.flow.steps[repo.path] = { state: 'failed', text: committed.error }

          return
        }
        if (!shouldPush || repo.remoteUrl === null) {
          this.flow.steps[repo.path] = { state: 'done', text: `Committed ${committed.value}` }

          return
        }
        this.flow.steps[repo.path] = { state: 'pushing', text: `Committed ${committed.value}` }
        this.redraw()
        const pushed = await this.pushRepo(repo.path)
        this.flow.steps[repo.path] = pushed === null ? { state: 'done', text: `Committed and pushed ${committed.value}` } : { state: 'failed', text: `Committed ${committed.value}, but the push failed: ${pushed}` }
      },
      4,
    )
    const failed = Object.values(this.flow.steps).filter(step => step.state === 'failed').length
    this.flow = { ...this.flow, phase: 'idle', groups: failed === 0 ? [] : this.flow.groups }
    await this.view.set(current => ({ ...current, commitSelection: null, issue: failed === 0 ? '' : current.issue }))
    await this.refreshRepos(true)
    this.history = null
    this.portSubjects.clear()
    this.host.engine.toast(failed === 0 ? `${shouldPush ? 'Committed and pushed' : 'Committed'} ${repos.length === 1 ? repos[0]!.label : `${repos.length} repositories`}.` : `${failed} of ${repos.length} didn't go through. See the Changes tab.`)
  }

  /** Pushes a repository's unpushed commits; null when it worked, else why not. */
  async pushRepo(path: string): Promise<string | null> {
    const plan = await planRemote(this.host, path)
    if (!plan.isOk) {
      return plan.error
    }
    const pushed = await push(this.host, path, plan.value)

    return pushed.isOk ? null : pushed.error
  }

  /** Pushes one repository from its row, with the step drawn there. */
  async pushOnly(path: string): Promise<void> {
    this.flow.steps[path] = { state: 'pushing' }
    this.redraw()
    const error = await this.pushRepo(path)
    this.flow.steps[path] = error === null ? { state: 'done', text: 'Pushed' } : { state: 'failed', text: error }
    await this.refreshRepos(true)
  }

  async pullRepo(path: string): Promise<void> {
    this.flow.steps[path] = { state: 'pulling' }
    this.redraw()
    const plan = await planRemote(this.host, path)
    const pulled = plan.isOk ? await pull(this.host, path, plan.value) : plan
    this.flow.steps[path] = pulled.isOk ? { state: 'done', text: 'Pulled' } : { state: 'failed', text: pulled.error }
    this.history = null
    await this.refreshRepos(true)
  }

  // ----- History -----

  /** The history page for the view's repository and branch, loaded once and then kept. */
  async loadHistory(more: boolean): Promise<void> {
    if (this.project === null) {
      return
    }
    const view = await this.view.get()
    const path = view.historyRepo ?? this.repoEntries().find(entry => !entry.isAgentRoot)?.path ?? this.project.root
    const ref = view.historyBranch ?? 'HEAD'
    const key = `${path}|${ref}`
    if (this.history !== null && this.history.key === key && !more) {
      return
    }
    const page: HistoryPage = this.history?.key === key ? this.history : { key, commits: [], isComplete: false, branches: [], isLoading: false }
    page.isLoading = true
    this.history = page
    this.redraw()
    const count = page.commits.length + HISTORY_PAGE
    const [commits, branches] = await Promise.all([readLog(this.host, path, ref, count), page.branches.length > 0 ? page.branches : readBranches(this.host, path)])
    page.commits = commits
    page.isComplete = commits.length < count
    page.branches = branches
    page.isLoading = false
    this.redraw()
    if (this.project.kind === 'agent-root' && this.portSubjects.size === 0) {
      await this.loadPortSubjects()
    }
  }

  private async loadPortSubjects(): Promise<void> {
    const workspaces = this.project?.workspaces ?? []
    const subjects = await mapLimited(workspaces, workspace => readSubjects(this.host, workspace.path, PORT_SUBJECTS))
    for (const [index, workspace] of workspaces.entries()) {
      this.portSubjects.set(workspace.path, new Set(subjects[index]!.map(normalizeSubject)))
    }
    this.redraw()
  }

  /** The workspaces whose branch has a commit with this subject. */
  portedTo(subject: string): Workspace[] {
    const normalized = normalizeSubject(subject)

    return (this.project?.workspaces ?? []).filter(workspace => this.portSubjects.get(workspace.path)?.has(normalized) ?? false)
  }

  async loadDetails(path: string, hash: string): Promise<void> {
    const key = `${path}|${hash}`
    if (this.details.has(key)) {
      return
    }
    this.details.set(key, 'loading')
    this.redraw()
    this.details.set(key, await readCommitDetails(this.host, path, hash))
    this.redraw()
  }

  async setHistoryRepo(path: string): Promise<void> {
    await this.view.set(view => ({ ...view, historyRepo: path, historyBranch: null }))
    this.history = null
    await this.loadHistory(false)
  }

  async setHistoryBranch(branch: string): Promise<void> {
    await this.view.set(view => ({ ...view, historyBranch: branch === 'HEAD' ? null : branch }))
    await this.loadHistory(false)
  }

  // ----- Opening things -----

  async openInIntelliJ(path: string): Promise<void> {
    if (!(await this.host.open(path, 'IntelliJ IDEA'))) {
      this.host.engine.toast("Couldn't open IntelliJ IDEA.")
    }
  }

  async reveal(path: string): Promise<void> {
    await this.host.open(path)
  }

  /** What the band's button shows: a dot while something builds or runs. */
  bandState(): BandState {
    const live = this.runner.sessions.filter(isLive)

    return live.length === 0 ? 'idle' : live.some(session => session.status === 'running') ? 'running' : 'building'
  }

  /**
   * Parks the pane on the pinned Run tab when a drawing finds it elsewhere (the tab just opened, or a run just showed),
   * so the empty rows around it stay out of view. Deferred: a drawing may not move its own pane while it draws.
   */
  parkPaneIfNeeded(offset: number): void {
    if (offset === PARK_ROW || this.isParking) {
      return
    }
    this.isParking = true
    this.host.engine.after(0, () => {
      void this.host.engine.parkPane().finally(() => {
        this.isParking = false
      })
    })
  }

  /** Turns line wrapping in the console on or off, for every project and session from now on. */
  async toggleWrapLines(): Promise<void> {
    const wrap = !(await this.view.get()).wrapLines
    await this.view.set(view => ({ ...view, wrapLines: wrap }))
    await this.host.engine.storeSet(WRAP_LINES_KEY, wrap)
  }

  /** Brings the console back to the newest output, which it then follows. */
  async followOutput(): Promise<void> {
    await this.view.set(view => (view.consoleAnchor === null ? view : { ...view, consoleAnchor: null }))
  }

  /** How the console lays out a run's rows in the view: its measured room, the wrap setting, the unfolded traces. */
  consoleLayout(view: ViewState, session: RunSession): ConsoleLayout {
    return {
      rows: this.consoleRows ?? Math.max(MIN_GUESSED_CONSOLE_ROWS, this.paneRows - PANE_ROWS_BESIDE_CONSOLE),
      columns: this.consoleColumns,
      wrap: view.wrapLines,
      isTraceOpen: entry => view.expanded.includes(traceKey(session.id, entry.id)),
    }
  }

  /**
   * The row the console's window ends at: the newest while following, else the anchored row, never above the row that
   * puts the oldest at the top (an anchor from a longer filter, or a console that grew taller, is clamped there).
   */
  consoleEnd(entries: readonly LogEntry[], view: ViewState, layout: ConsoleLayout): number {
    const last = entries.length - 1
    if (view.consoleAnchor === null) {
      return last
    }

    return Math.min(last, Math.max(lowestEnd(entries, layout), indexAtOrBefore(entries, view.consoleAnchor)))
  }

  /** The console's height, as its scrollbar measured it: the window is laid out from it. */
  setConsoleRows(rows: number): void {
    if (rows > 0 && rows !== this.consoleRows) {
      this.consoleRows = rows
      this.redraw()
    }
  }

  /** Moves the console to a place in its output, from its scrollbar: 0 the oldest row, 1 the newest. */
  async jumpConsole(fraction: number): Promise<void> {
    const view = await this.view.get()
    const session = this.session(view.activeRun)
    if (session === undefined) {
      return
    }
    const entries = filterEntries(session.buffer.entries, view.level, view.search)
    await this.anchorConsole(view, entries, Math.round(Math.min(1, Math.max(0, fraction)) * (entries.length - 1)), this.consoleLayout(view, session))
  }

  /** Anchors the console's window at a row, kept between the top of the output and the newest row, which follows. */
  private async anchorConsole(view: ViewState, entries: readonly LogEntry[], end: number, layout: ConsoleLayout): Promise<void> {
    const last = entries.length - 1
    const clamped = Math.min(last, Math.max(lowestEnd(entries, layout), end))
    const anchor = clamped >= last ? null : entries[clamped]!.id
    if (anchor !== view.consoleAnchor) {
      await this.view.set(current => ({ ...current, consoleAnchor: anchor }))
    }
  }

  /**
   * Scrolls the console by `rows` wheel rows, negative toward older output. The bottom row is anchored by its id, so
   * output that comes in while scrolled up doesn't move what is shown; reaching the newest row follows again.
   */
  async scrollConsole(rows: number): Promise<void> {
    const view = await this.view.get()
    const session = this.session(view.activeRun)
    if (session === undefined || rows === 0) {
      return
    }
    const entries = filterEntries(session.buffer.entries, view.level, view.search)
    const layout = this.consoleLayout(view, session)
    const end = this.consoleEnd(entries, view, layout)
    const perTick = Math.max(MIN_CONSOLE_ROWS_PER_TICK, Math.round(layout.rows / CONSOLE_SHARE_PER_TICK))
    await this.anchorConsole(view, entries, end + Math.sign(rows) * Math.max(1, Math.round(Math.abs(rows))) * perTick, layout)
  }

  /** Draws again soon: output that arrives within a moment is drawn together. */
  redraw(): void {
    if (this.isRedrawQueued) {
      return
    }
    this.isRedrawQueued = true
    this.host.engine.after(REDRAW_INTERVAL_MS, () => {
      this.isRedrawQueued = false
      void this.view.bump()
      const band = this.bandState()
      if (band !== this.lastBand) {
        this.lastBand = band
        void this.view.band(band)
      }
    })
  }
}

/** The sidebar pane's id: `$.ui.open` opens it, and its `ui.render` hook matches it. */
export const PANE_ID = 'java-workbench'

/** The pinned Run tab's room, by key: the pane is parked on it, between the empty rows that keep the pane scrollable. */
export const PINNED_KEY = 'run-pinned'

/**
 * The row the pane is parked on while the Run tab is pinned: the empty rows above it, so the pane can scroll up from
 * there. With BOTTOM_SLACK_ROWS it can scroll down too, so the desktop app hands every wheel tick to the mod.
 */
export const PARK_ROW = 1

/** Empty rows below the pinned Run tab: enough that the parked pane can still scroll down. */
export const BOTTOM_SLACK_ROWS = 2

/** The pane's title, as its tab names it while several panes are open. */
export const PANE_TITLE = 'Java Workbench'

/** The footer a commit gets for the issue the form names (`Fixes #12`), or nothing. */
export function issueFooter(view: ViewState): string {
  const number = /\d+/.exec(view.issue)?.[0]
  if (number === undefined) {
    return ''
  }

  return `\n\n${view.issueKind === 'fixes' ? 'Fixes' : 'Implements'} #${number}`
}

function taskKey(workspace: Workspace, target: RunTarget): string {
  return `tasks:${workspace.path}:${target.id}`
}

/** A subject as the port check compares it: case, spacing and a trailing PR number don't count. */
function normalizeSubject(subject: string): string {
  return subject.toLowerCase().replace(/\s*\(#\d+\)\s*$/, '').replace(/\s+/g, ' ').trim()
}
