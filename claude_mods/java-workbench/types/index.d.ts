/** The sidebar's tabs, in the order the tab bar shows them. */
export type Tab = 'overview' | 'run' | 'changes' | 'history'

/** The lowest log level the console shows. */
export type LevelFilter = 'all' | 'info' | 'warn' | 'error'

/** The footer a commit gets for a GitHub issue: a fixed bug, or anything else. */
export type IssueKind = 'fixes' | 'implements'

/**
 * Everything the sidebar's controls choose: which tab, workspace, target and run, the console's filters and window,
 * what is expanded, and the commit form. The project data itself lives in the controller and redraws through `rev`.
 */
export type ViewState = {
  tab: Tab
  /** The workspace the Run tab launches in, by path; null picks the first one. */
  runWorkspace: string | null
  /** The run target, by id; null picks the workspace's first one. */
  runTarget: string | null
  /** The run whose console shows, by id; null shows the newest. */
  activeRun: string | null
  level: LevelFilter
  search: string
  /** Long console lines wrap; off, they stay one row each and the console scrolls sideways. */
  wrapLines: boolean
  /** The console row at the bottom of the console while scrolled up, by id; null follows the newest output. */
  consoleAnchor: number | null
  /** Ids of rows the person opened: workspaces, stack traces, commits. */
  expanded: string[]
  /** The repositories the Changes tab commits, by path; null takes every one with changes. */
  commitSelection: string[] | null
  issue: string
  issueKind: IssueKind
  /** The repository the History tab shows, by path; null shows the session's own. */
  historyRepo: string | null
  /** The branch the History tab shows; null shows the checked-out one. */
  historyBranch: string | null
  historySearch: string
  /** The main class a custom run starts, per workspace path. */
  mainClasses: Record<string, string>
}

/**
 * What the band's button shows: nothing outside Java projects, and a dot while something builds or runs. `pending`
 * until the project has been read, while a quick look at the folder decides whether the button shows.
 */
export type BandState = 'pending' | 'hidden' | 'idle' | 'building' | 'running'

declare module 'claude-code' {
  interface PluginState {
    'java-workbench': {
      /** Kept under a shape tag (see its atom in register.tsx): a value stored by an older version reads as the defaults. */
      view: Shaped<ViewState>
      /** Raised whenever the project, a run, git or a build changed, so every drawing that shows them redraws. */
      rev: number
      /** Apart from `rev`, so the band redraws only when its button changes, not with every line of output. */
      band: BandState
    }
  }
}
