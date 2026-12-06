import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BandState, ViewState } from '../types'
import { Controller, PANE_ID, PANE_TITLE, PARK_ROW, PINNED_KEY, type ViewAccess } from './controller'
import { looksLikeJavaProject } from './detect'
import { type Engine, Host } from './host'
import type { Ctx } from './ui/kit'
import { bandLine, bandRow, isPinned, renderPane, renderWidget } from './ui/pane'
import { SCROLLBAR_KEY } from './ui/run'

/** The mod's name, as plugin.json gives it: how the band tells this mod's own row apart from the others. */
const PLUGIN = 'java-workbench'

/** How often the controller checks whether git needs reading again. */
const TICK_MS = 5_000

const DEFAULT_VIEW: ViewState = {
  tab: 'overview',
  runWorkspace: null,
  runTarget: null,
  activeRun: null,
  level: 'all',
  search: '',
  wrapLines: true,
  consoleAnchor: null,
  expanded: [],
  commitSelection: null,
  issue: '',
  issueKind: 'fixes',
  historyRepo: null,
  historyBranch: null,
  historySearch: '',
  mainClasses: {},
}

// The sidebar's $.state values. The engine reads which values a module uses off these declarations, so they live in this file.
// Change the view's shape tag when its fields change: an older version's value then reads as the defaults.
const view = atom({ plugin: 'java-workbench', key: 'view' } as const, DEFAULT_VIEW, { shape: 'view-3' })
const rev = atom({ plugin: 'java-workbench', key: 'rev' } as const, 0)
const band = atom({ plugin: 'java-workbench', key: 'band' } as const, 'pending' as BandState)

export const register: Register = on => {
  let control: Controller | null = null
  /** The band's quick look at the session's folder, made once by the band's first drawing. */
  let looksLikeJava: Promise<boolean> | null = null
  /** The band's button was pressed before the session started: the sidebar opens once the controller exists. */
  let isOpenRequested = false

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    control = new Controller(new Host(engine($)), access($))
    await $.command.register({ name: 'workbench', description: 'Open Java Workbench: run configs with a live console, commits, history and builds of this Java project' })
    const ready = control
    if (isOpenRequested) {
      void ready.openPane(false)
    }
    void ready.init(e.cwd, await $.session.id())
    $.clock.every(TICK_MS, () => void ready.tick())

    return started
  })

  on('command.run', { command: 'workbench' }, async () => {
    if (control === null) {
      return { text: 'Java Workbench is still starting. Try again in a moment.' }
    }
    if (control.project === null && control.hasDetected) {
      return { text: 'Java Workbench only works in Java projects, and this folder holds none.' }
    }
    await control.openPane(true)

    return { text: 'Opened Java Workbench.' }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // Claude may have changed files: the changes count and the Changes tab follow
    if (control?.isPaneOpen === true) {
      void control.refreshRepos(false)
    }

    return result
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE_ID) {
      control?.onPaneClosed()
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    if (e.surface !== 'terminal' && e.surface !== 'desktop') {
      return <Text>Java Workbench opens in the desktop app or a terminal.</Text>
    }
    // Read first, so a pane opened before the session started draws again once the project has been read
    await read($, rev)
    if (control === null) {
      return <Text dimColor>Starting</Text>
    }
    // A pane left open across a reload draws before anyone opened it in this copy of the module
    control.isPaneOpen = true
    const ctx: Ctx = {
      ui: $.ui.resolve({ ...e, surface: e.surface }),
      control,
      view: await read($, view),
      set: access($).set,
      surface: e.surface,
      rows: e.props.scroll.bodyRows,
      now: await $.clock.now(),
    }
    control.visibleTab = e.props.placement === 'widget' ? null : ctx.view.tab
    control.paneRows = e.props.scroll.bodyRows
    // The console's text columns: the pane's width less the console's frame, its padding and its scrollbar
    control.consoleColumns = Math.max(20, e.props.bodyColumns - 4)
    if (e.props.placement !== 'widget' && isPinned(ctx)) {
      control.parkPaneIfNeeded(e.props.scroll.offset)
    }

    return e.props.placement === 'widget' ? renderWidget(ctx) : renderPane(ctx)
  })

  // The Run tab is pinned to the pane's height while it shows a run: a wheel tick there scrolls the console, and the pane
  // stays parked on the pinned room (see PARK_ROW)
  on('ui.scroll', { requestId: PANE_ID }, async ($, e, next) => {
    const state = await read($, view)
    if (control === null || e.origin.kind !== 'person' || control.visibleTab !== 'run' || control.session(state.activeRun) === undefined) {
      return next(e)
    }
    // `by` is the move asked for; where a surface reports none, the distance from the parked row says it
    await control.scrollConsole(e.by !== 0 ? e.by : e.offset - PARK_ROW)

    return next({ ...e, offset: PARK_ROW })
  })

  // The console scrollbar: the console's measured height, and its clicks and drags (where in the output to jump to)
  on('ui.message', async ($, e, next) => {
    const data = typeof e.data === 'object' && e.data !== null ? (e.data as { jump?: unknown; rows?: unknown }) : {}
    if (control === null || e.element !== SCROLLBAR_KEY) {
      return next(e)
    }
    if (typeof data.rows === 'number') {
      control.setConsoleRows(data.rows)
    }
    if (typeof data.jump === 'number') {
      await control.jumpConsole(data.jump)
    }

    return {}
  })

  /**
   * What the band's button shows. Until the project has been read, a quick look at the folder decides: a new session's
   * band draws before the read is done, and the app doesn't always draw it again once the read is.
   */
  const bandShown = async (state: BandState, calls: Engine): Promise<BandState> => {
    if (state !== 'pending') {
      return state
    }
    // A look that failed is made again by the next drawing
    looksLikeJava ??= calls
      .cwd()
      .then(cwd => looksLikeJavaProject(new Host(calls), cwd))
      .catch(() => {
        looksLikeJava = null

        return false
      })

    return (await looksLikeJava) ? 'idle' : 'hidden'
  }

  /** The button's press: the sidebar opens at once, also while the session is starting or the project is being read. */
  const openFromBand = (calls: Engine) => (): void => {
    if (control !== null) {
      void control.openPane(false)

      return
    }
    isOpenRequested = true
    void calls.openPane(false)
  }

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const calls = engine($)
    const state = await bandShown(await read($, band), calls)
    if (state === 'hidden' || e.props.hasSurvey || e.surface === 'mobile') {
      return next(e)
    }

    return bandRow($.ui.resolve({ ...e, surface: e.surface }), state, openFromBand(calls))
  })

  // The band stacks one row per mod. With other rows there, this one is taken out and its button drawn after them, at the
  // right end of the same line, so it adds no line of its own
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    const calls = engine($)
    const state = await bandShown(await read($, band), calls)
    const others = e.props.rows.filter(row => row.plugin !== PLUGIN)
    if (state === 'hidden' || e.props.hasSurvey || e.surface === 'mobile' || others.length === e.props.rows.length || others.length === 0) {
      return next(e)
    }
    const stacked = await next({ ...e, props: { ...e.props, rows: others } })

    return bandLine($.ui.resolve({ ...e, surface: e.surface }), stacked, state, openFromBand(calls))
  })
}

/**
 * The engine calls of the other modules, as closures over the session's `$`. Timers and the runs' read loops keep these
 * closures past the hook that made them, as a drawing's buttons keep theirs.
 */
function engine($: EngineInterface): Engine {
  return {
    run: (argv, init) => $.process.run(argv, init),
    open: (argv, cwd, env) => $.process.open({ argv, cwd, env }),
    read: token => $.process.read({ token }),
    send: (token, text) => $.process.send({ token, text }),
    signal: (token, signal) => $.process.signal({ token, signal, to: 'group' }),
    close: token => $.process.close({ token }),
    readFile: path => $.fs.read(path),
    listDir: path => $.fs.list(path),
    exists: path => $.fs.exists(path),
    home: () => $.env.get('HOME'),
    cwd: () => $.session.cwd(),
    now: () => $.clock.now(),
    sleep: ms => $.clock.sleep(ms),
    after: (ms, fn) => $.clock.after(ms, fn),
    every: (ms, fn) => $.clock.every(ms, fn),
    storeGet: key => $.store.get(key),
    storeSet: async (key, value) => void (await $.store.set(key, value)),
    toast: text => void $.ui.toast(text),
    copy: (text, surface) => $.ui.copy({ text, surface }),
    fillPrompt: async text => void (await $.prompt.fill({ text, mode: 'insert' })),
    openPane: async focus => void (await $.ui.open({ id: PANE_ID, title: PANE_TITLE, ...(focus ? { focus: true } : {}) })),
    // Refused where no surface scrolls this pane right now: the next drawing asks again
    parkPane: async () => void (await $.ui.scroll({ in: PANE_ID, to: { key: PINNED_KEY }, block: 'start' }).catch(() => undefined)),
    complete: request => $.model.complete(request),
    pluginRoot: $.plugin.root,
  }
}

/**
 * The closures the controller reaches the view through, over a hook's `$`. A drawing's buttons and the timers keep the
 * closures of the hook that made them, so their `$` stays usable after it returned.
 */
function access($: EngineInterface): ViewAccess {
  return {
    get: () => read($, view),
    set: async change => void (await update($, view, change)),
    bump: async () => void (await update($, rev, count => count + 1)),
    band: async state => void (await update($, band, () => state)),
  }
}

