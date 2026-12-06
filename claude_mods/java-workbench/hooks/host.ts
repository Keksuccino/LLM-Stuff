import type { Child, ChildPiece, FsEntry, ModelCompleteRequest, ModelCompleteResult, ProcessRunInit, ProcessRunResult, RenderSurface, Timer } from 'claude-code'

/**
 * The engine calls the modules make, as closures over a hook's `$` built in the hooks module: `$` itself never leaves
 * that file, so every call is spelled `$.noun.method(...)` where the engine can read it.
 */
export type Engine = {
  run: (argv: readonly string[], init?: ProcessRunInit) => Promise<ProcessRunResult>
  /** Starts a child held open on both pipes, for runs that read console input. */
  open: (argv: readonly string[], cwd: string, env: Record<string, string>) => Promise<{ token: Child; pid?: number }>
  read: (token: Child) => Promise<ChildPiece>
  send: (token: Child, text: string) => Promise<void>
  signal: (token: Child, signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL') => Promise<void>
  close: (token: Child) => Promise<void>
  readFile: (path: string) => Promise<string>
  listDir: (path: string) => Promise<FsEntry[]>
  exists: (path: string) => Promise<boolean>
  home: () => Promise<string | undefined>
  /** The session's project root: where it runs, moved by the app but not by a shell `cd`. */
  root: () => Promise<string>
  sessionId: () => Promise<string>
  now: () => Promise<number>
  sleep: (ms: number) => Promise<void>
  after: (ms: number, fn: () => void) => Timer
  every: (ms: number, fn: () => void) => Timer
  storeGet: (key: string) => Promise<unknown>
  storeSet: (key: string, value: unknown) => Promise<void>
  toast: (text: string) => void
  copy: (text: string, surface: RenderSurface) => Promise<{ isCopied: boolean }>
  fillPrompt: (text: string) => Promise<void>
  openPane: (focus: boolean) => Promise<void>
  /** Scrolls the pane so the pinned Run tab's room starts at its top. */
  parkPane: () => Promise<void>
  complete: (request: ModelCompleteRequest) => Promise<ModelCompleteResult>
  /** The mod's own folder, for files it ships (the Gradle init script). */
  pluginRoot: string
}

/**
 * Where to look for `gh`. The desktop app can start the engine without the login shell's PATH, so Homebrew's install
 * paths are also tried directly.
 */
const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']

/** How many host commands run at once when many repositories or files are read together. */
const PARALLEL_COMMANDS = 6

/**
 * The file system and processes for the other modules, failures turned into plain answers. The engine closures stay
 * usable after the hook that made them returned, as a drawing's buttons and the timers keep theirs, so one Host serves
 * the session's background work.
 */
export class Host {

  private ghPath: string | null | undefined
  private readonly javaHomes = new Map<number, Promise<string | undefined>>()

  constructor(readonly engine: Engine) {}

  /** Runs a command; one that could not start or timed out becomes a failed result instead of a rejection. */
  async run(argv: readonly string[], init?: ProcessRunInit): Promise<ProcessRunResult> {
    try {
      return await this.engine.run(argv, init)
    } catch (error) {
      return { exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error), isStdoutTruncated: false, isStderrTruncated: false }
    }
  }

  async read(path: string): Promise<string | undefined> {
    try {
      return await this.engine.readFile(path)
    } catch {
      return undefined
    }
  }

  async list(path: string): Promise<FsEntry[]> {
    try {
      return await this.engine.listDir(path)
    } catch {
      return []
    }
  }

  async exists(path: string): Promise<boolean> {
    try {
      return await this.engine.exists(path)
    } catch {
      return false
    }
  }

  /** Opens a file or folder with its default app, or with the named one. */
  async open(path: string, app?: string): Promise<boolean> {
    const result = await this.run(app === undefined ? ['/usr/bin/open', path] : ['/usr/bin/open', '-a', app, path])

    return result.exitCode === 0
  }

  /** The GitHub CLI, or null where it is not installed. */
  async gh(): Promise<string | null> {
    if (this.ghPath !== undefined) {
      return this.ghPath
    }
    for (const candidate of GH_CANDIDATES) {
      if ((await this.run([candidate, '--version'])).exitCode === 0) {
        this.ghPath = candidate

        return candidate
      }
    }
    this.ghPath = null

    return null
  }

  /** The JDK macOS knows for a Java release, by `java_home`; undefined where none is installed. */
  javaHome(release: number): Promise<string | undefined> {
    let found = this.javaHomes.get(release)
    if (found === undefined) {
      found = this.run(['/usr/libexec/java_home', '-v', String(release)]).then(result => (result.exitCode === 0 && result.stdout.trim() !== '' ? result.stdout.trim() : undefined))
      this.javaHomes.set(release, found)
    }

    return found
  }
}

/** Runs `work` over `items`, a few at a time, keeping the order of the results. */
export async function mapLimited<T, R>(items: readonly T[], work: (item: T) => Promise<R>, limit = PARALLEL_COMMANDS): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))

  return results
}

/** The last part of a path. */
export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '')

  return trimmed.slice(trimmed.lastIndexOf('/') + 1)
}

/** The folder that holds a path. */
export function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')

  return index <= 0 ? '/' : trimmed.slice(0, index)
}

/** Reads `key=value` lines (Gradle and wrapper properties), ignoring comments; `\:` and `\=` escapes are undone. */
export function parseProperties(text: string): Record<string, string> {
  const properties: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith('!')) {
      continue
    }
    const match = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(line)
    if (match !== null) {
      properties[match[1]!] = match[2]!.replace(/\\(.)/g, '$1').trim()
    }
  }

  return properties
}
