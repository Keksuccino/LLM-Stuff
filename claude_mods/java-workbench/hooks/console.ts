import type { LevelFilter } from '../types'

/** A log level, lowest first. */
export type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error'

/** A run of message text with Minecraft formatting (`§a`, `§l`) applied. */
export type Span = { text: string; color?: string; bold?: true; italic?: true; underline?: true; strike?: true }

/**
 * One console row: a log line with its parts, a Gradle line, or a plain line. Stack trace lines that follow a row are
 * folded into its `trace` instead of standing as rows of their own.
 */
export type LogEntry = {
  id: number
  kind: 'log' | 'gradle' | 'plain' | 'system'
  level: Level
  time?: string
  thread?: string
  logger?: string
  spans: Span[]
  /** The line as plain text, for search and copy. */
  text: string
  /** The project's own code wrote it: its logger or its mod's name. */
  isOwn: boolean
  /** A Gradle result or a system note that reads as good news. */
  isSuccess?: true
  trace?: string[]
}

export const LEVEL_RANK: Record<Level, number> = { trace: 0, debug: 1, info: 2, warn: 3, error: 4 }

const MIN_LEVEL: Record<LevelFilter, number> = { all: 0, info: LEVEL_RANK.info, warn: LEVEL_RANK.warn, error: LEVEL_RANK.error }

/** The rows that pass a level and a text filter; the sidebar's own notes always pass the level. */
export function filterEntries(entries: readonly LogEntry[], level: LevelFilter, search: string): readonly LogEntry[] {
  const min = MIN_LEVEL[level]
  const query = search.trim().toLowerCase()
  if (min === 0 && query === '') {
    return entries
  }

  return entries.filter(entry => (entry.kind === 'system' || LEVEL_RANK[entry.level] >= min) && (query === '' || entry.text.toLowerCase().includes(query) || (entry.trace?.some(line => line.toLowerCase().includes(query)) ?? false)))
}

/**
 * How the console lays its rows out: its room in cells, whether long lines wrap, and which stack traces are unfolded.
 * The rows a line takes are estimated from it, on the generous side, so output that doesn't fit is never taken as
 * fitting: a row of buttons counts as two rows, and a wrapped line rounds up.
 */
export type ConsoleLayout = { rows: number; columns: number; wrap: boolean; isTraceOpen: (entry: LogEntry) => boolean }

/** A row of buttons is taller than a row of text. */
const BUTTON_ROW_ROWS = 2

/** Trace lines are indented under their row. */
const TRACE_INDENT = 2

/** The key of a run's stack trace in the view's opened rows. */
export function traceKey(sessionId: string, entryId: number): string {
  return `trace:${sessionId}:${entryId}`
}

/** How many rows one console row takes, its folded or unfolded stack trace included. */
export function entryRows(entry: LogEntry, layout: ConsoleLayout): number {
  const wrapped = (length: number, columns: number): number => (layout.wrap ? Math.max(1, Math.ceil(length / Math.max(8, columns))) : 1)
  let rows = wrapped(shownLength(entry), layout.columns)
  const trace = entry.trace
  if (trace !== undefined && trace.length > 0) {
    const columns = layout.columns - TRACE_INDENT
    if (layout.isTraceOpen(entry)) {
      rows += BUTTON_ROW_ROWS + trace.reduce((sum, line) => sum + wrapped(line.length, columns), 0)
    } else {
      rows += BUTTON_ROW_ROWS + (/^\s+at\s/.test(trace[0]!) ? 0 : wrapped(trace[0]!.trim().length, columns))
    }
  }

  return rows
}

/** The characters a row shows: for a log line its time, level, logger and message, not the line as the program wrote it. */
function shownLength(entry: LogEntry): number {
  const message = entry.spans.reduce((sum, span) => sum + span.text.length, 0)
  if (entry.kind !== 'log') {
    return message
  }

  return (entry.time?.length ?? 0) + 1 + (entry.level === 'warn' ? 5 : entry.level === 'error' ? 6 : 0) + (entry.logger === undefined ? 0 : entry.logger.length + 1) + message
}

/**
 * The console's window that ends at row `end`: where it starts, and whether its rows fill the console. A window that
 * doesn't fill it shows from the top; one that does shows its end at the bottom.
 */
export function windowEnding(entries: readonly LogEntry[], end: number, layout: ConsoleLayout): { start: number; fills: boolean } {
  let used = 0
  let start = end + 1
  while (start > 0 && used < layout.rows) {
    start--
    used += entryRows(entries[start]!, layout)
  }

  // A row short of the room counts as filling it: the estimate may be off by one, and a full console keeps its end in view
  return { start, fills: used >= layout.rows - 1 }
}

/**
 * The lowest row the console's window may end at: the first whose rows from the oldest fill the console. Scrolling up
 * stops there, with the oldest row at the top; while all rows fit, it is the newest row, so there is nothing to scroll.
 */
export function lowestEnd(entries: readonly LogEntry[], layout: ConsoleLayout): number {
  let used = 0
  for (const [index, entry] of entries.entries()) {
    used += entryRows(entry, layout)
    if (used >= layout.rows) {
      return index
    }
  }

  return entries.length - 1
}

/** The index of the last row whose id is at most `id` (rows are in id order), or -1 when every row is newer. */
export function indexAtOrBefore(entries: readonly LogEntry[], id: number): number {
  let low = 0
  let high = entries.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (entries[middle]!.id <= id) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }

  return found
}

/** Rows kept per run; past this the oldest go, a block at a time so trimming stays cheap. */
const MAX_ENTRIES = 20_000
const TRIM_BLOCK = 2_000

/** Lines kept per stack trace: enough for the deepest Minecraft traces, bounded against a runaway loop. */
const MAX_TRACE_LINES = 400

/** One line can be huge (a dumped classpath); it is cut so a single row cannot fill the pane's text budget. */
const MAX_LINE_CHARS = 2_000

/**
 * The most text a run's console holds, stack traces included: past it the oldest rows go. Keeps a run that floods its
 * output (a loop logging an exception every frame) from growing the session's memory without bound.
 */
const MAX_CHARS = 4_000_000

/** Output with no line break this long (a progress bar drawn with carriage returns) is taken as a line of its own. */
const MAX_PARTIAL_CHARS = 64 * 1024

/**
 * Minecraft's sixteen colors, picked to stay readable on light and dark themes alike: white and black use the theme's
 * text color, the grays its subtle ones.
 */
const MC_COLORS: Record<string, string | undefined> = {
  '0': undefined,
  '1': '#3449c7',
  '2': '#2f8f2f',
  '3': '#1a8c8c',
  '4': '#b52a2a',
  '5': '#9440b8',
  '6': '#d4880f',
  '7': 'subtle',
  '8': 'inactive',
  '9': '#4f6ff0',
  a: '#3fb53f',
  b: '#1faccc',
  c: '#e04848',
  d: '#cc52cc',
  e: '#c9a400',
  f: undefined,
}

// [time] [thread/LEVEL] then Forge's [logger/MARKER]:, Fabric's (logger) or vanilla's colon. Forge puts a date before the time
const MC_LINE = /^\[(?:[^\]]*?\s)?(\d{1,2}:\d{2}:\d{2})(?:[.,]\d+)?\]\s*\[([^\]]+?)\/([A-Za-z]+)\]\s*(?:\[([^\]]*)\]:?|\(([^)]*)\):?|:)?\s?(.*)$/
const LEVEL_WORD = /\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|SEVERE)\b/
const TRACE_LINE = /^\s+at\s|^\s*\.\.\.\s\d+\s(more|common frames omitted)|^\s*(Caused by|Suppressed):\s/
const EXCEPTION_HEAD = /^(?:Exception in thread "[^"]*"\s)?(?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable)\b(?::.*)?$/
const GRADLE_TASK = /^> (Task|Configure project|Transform|Resolve) /
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g
// Control characters but tab; carriage returns are handled per line
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

/**
 * A run's console: turns the child's output into rows as it arrives, keeping a partial line per stream until it ends.
 * `ownMarkers` name the project's own code (packages, mod ids, the mod's name in capitals as its log prefix).
 */
export class LogBuffer {

  readonly entries: LogEntry[] = []
  /** Raised on every change, so a drawing can tell whether it needs to redraw. */
  version = 0
  private nextId = 1
  /** The characters the rows hold, for the MAX_CHARS bound. */
  private chars = 0
  /** Inside Gradle's failure report: its explanation lines are errors too, up to its `* Try:` part. */
  private isInGradleFailure = false
  private readonly partial: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' }

  constructor(private readonly ownMarkers: readonly string[]) {}

  /** Adds a piece of output; returns the complete lines it held, for the run's stage tracking. */
  push(stream: 'stdout' | 'stderr', text: string): string[] {
    const joined = this.partial[stream] + text
    const parts = joined.split('\n')
    this.partial[stream] = parts.pop() ?? ''
    if (this.partial[stream].length > MAX_PARTIAL_CHARS) {
      parts.push(this.partial[stream])
      this.partial[stream] = ''
    }
    const lines = parts.map(cleanLine)
    for (const line of lines) {
      this.addLine(line, stream)
    }

    return lines
  }

  /** Ends both streams: a last line without a newline becomes a row. */
  flush(): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      if (this.partial[stream] !== '') {
        this.addLine(cleanLine(this.partial[stream]), stream)
        this.partial[stream] = ''
      }
    }
  }

  /** A note of the sidebar's own (started, stopped, exit code), drawn apart from the program's output. */
  note(text: string, level: Level = 'info', isSuccess = false): void {
    this.append({ id: 0, kind: 'system', level, spans: [{ text }], text, isOwn: false, ...(isSuccess ? { isSuccess: true as const } : {}) })
  }

  clear(): void {
    this.entries.length = 0
    this.chars = 0
    this.version++
  }

  /** The whole output as plain text, stack traces included, for Copy. */
  toText(entries: readonly LogEntry[] = this.entries): string {
    return entries.map(entry => [entry.text, ...(entry.trace ?? [])].join('\n')).join('\n')
  }

  private addLine(line: string, stream: 'stdout' | 'stderr'): void {
    const last = this.entries[this.entries.length - 1]
    if (TRACE_LINE.test(line) && last !== undefined) {
      this.addTrace(last, line)

      return
    }
    // An exception's first line right after a warning or error belongs to it: Minecraft logs the message, then the exception
    if (EXCEPTION_HEAD.test(line.trim()) && last !== undefined && last.kind === 'log' && LEVEL_RANK[last.level] >= LEVEL_RANK.warn && (last.trace === undefined || last.trace.length === 0)) {
      this.addTrace(last, line.trim())

      return
    }
    this.append(this.parse(line, stream, last))
  }

  private addTrace(entry: LogEntry, line: string): void {
    entry.trace ??= []
    if (entry.trace.length < MAX_TRACE_LINES) {
      entry.trace.push(line)
      this.chars += line.length
      this.trim()
    }
    if (LEVEL_RANK[entry.level] < LEVEL_RANK.warn && /^\s*(Caused by|Exception)/.test(line)) {
      entry.level = 'error'
    }
    this.version++
  }

  private parse(line: string, stream: 'stdout' | 'stderr', previous: LogEntry | undefined): LogEntry {
    const match = MC_LINE.exec(line)
    if (match !== null) {
      const level = toLevel(match[3]!)
      const fullLogger = match[4] ?? match[5]
      const logger = shortLogger(fullLogger)
      const message = match[6] ?? ''
      // The full name, package included, tells the project's own loggers apart
      const entry: LogEntry = { id: 0, kind: 'log', level, time: match[1]!, thread: match[2]!, spans: formatSpans(message), text: line, isOwn: this.isOwn(fullLogger, message) }
      if (logger !== undefined) {
        entry.logger = logger
      }

      return entry
    }
    if (GRADLE_TASK.test(line)) {
      return { id: 0, kind: 'gradle', level: 'debug', spans: [{ text: line }], text: line, isOwn: false }
    }
    if (/^\* What went wrong:/.test(line)) {
      this.isInGradleFailure = true
    } else if (/^\* (Try|Exception is|Get more help):|^BUILD (FAILED|SUCCESSFUL)/.test(line)) {
      this.isInGradleFailure = false
    } else if (this.isInGradleFailure) {
      return { id: 0, kind: 'gradle', level: 'error', spans: [{ text: line }], text: line, isOwn: false }
    }
    const gradle = gradleLevel(line)
    if (gradle !== null) {
      return { id: 0, kind: 'gradle', level: gradle.level, spans: [{ text: line }], text: line, isOwn: false, ...(gradle.isSuccess ? { isSuccess: true as const } : {}) }
    }
    if (EXCEPTION_HEAD.test(line.trim())) {
      return { id: 0, kind: 'plain', level: 'error', spans: [{ text: line }], text: line, isOwn: false }
    }
    // A line that goes on the one before (an indented list under a warning) keeps that one's level, so filters keep them together
    const continues = /^\s|^ - /.test(line) && previous !== undefined && previous.kind !== 'system'
    const word = LEVEL_WORD.exec(line)?.[1]
    // A level word near the start is another logger's format (`12:00:01 WARN Foo - text`); further in it is just a word
    const level = continues ? previous.level : word !== undefined && line.indexOf(word) < 40 ? toLevel(word) : stream === 'stderr' && /\b(error|exception|failed)\b/i.test(line) ? 'error' : 'info'

    return { id: 0, kind: 'plain', level, spans: formatSpans(line), text: line, isOwn: this.isOwn(undefined, line) }
  }

  private isOwn(logger: string | undefined, message: string): boolean {
    for (const marker of this.ownMarkers) {
      if ((logger !== undefined && logger.toLowerCase().includes(marker.toLowerCase())) || message.startsWith(`[${marker}]`)) {
        return true
      }
    }

    return false
  }

  private append(entry: LogEntry): void {
    entry.id = this.nextId++
    this.entries.push(entry)
    this.chars += entry.text.length
    this.trim()
    this.version++
  }

  /** Drops the oldest rows, a block at a time, while the console holds more rows or text than it may. */
  private trim(): void {
    while (this.entries.length > 1 && (this.entries.length > MAX_ENTRIES || this.chars > MAX_CHARS)) {
      const removed = this.entries.splice(0, Math.min(TRIM_BLOCK, this.entries.length - 1))
      for (const entry of removed) {
        this.chars -= entry.text.length + (entry.trace?.reduce((sum, line) => sum + line.length, 0) ?? 0)
      }
    }
  }
}

/** The project's markers for its own log lines and stack frames. */
export function ownMarkersOf(packages: readonly string[], modId: string | undefined, modName: string | undefined): string[] {
  return [...packages, ...(modId === undefined ? [] : [modId]), ...(modName === undefined ? [] : [modName.toUpperCase()])]
}

/** Whether a stack frame runs the project's own code. */
export function isOwnFrame(frame: string, packages: readonly string[]): boolean {
  const at = /^\s*at\s+(?:[\w.$-]+\/\/?)?([\w.$]+)/.exec(frame)

  return at !== null && packages.some(pack => at[1]!.startsWith(`${pack}.`))
}

/** Splits a message at Minecraft's `§` codes into styled spans. */
export function formatSpans(text: string): Span[] {
  if (!text.includes('§')) {
    return [{ text }]
  }
  const spans: Span[] = []
  let style: Omit<Span, 'text'> = {}
  for (const [index, part] of text.split('§').entries()) {
    let rest = part
    if (index > 0 && part.length > 0) {
      const code = part[0]!.toLowerCase()
      rest = part.slice(1)
      if (code in MC_COLORS) {
        const color = MC_COLORS[code]
        style = color === undefined ? {} : { color }
      } else if (code === 'l') {
        style = { ...style, bold: true }
      } else if (code === 'o') {
        style = { ...style, italic: true }
      } else if (code === 'n') {
        style = { ...style, underline: true }
      } else if (code === 'm') {
        style = { ...style, strike: true }
      } else if (code === 'r') {
        style = {}
      } else if (code !== 'k') {
        rest = `§${part}`
      }
    }
    if (rest !== '') {
      spans.push({ text: rest, ...style })
    }
  }

  return spans
}

function cleanLine(line: string): string {
  // A carriage return redraws the line in a terminal: what follows the last one is what showed (a CRLF ending is no redraw)
  let shown = line.endsWith('\r') ? line.slice(0, -1) : line
  if (shown.includes('\r')) {
    shown = shown.slice(shown.lastIndexOf('\r') + 1)
  }
  const plain = shown.replace(ANSI, '').replace(CONTROL, '').replaceAll('\t', '    ')

  return plain.length > MAX_LINE_CHARS ? `${plain.slice(0, MAX_LINE_CHARS)} [${plain.length - MAX_LINE_CHARS} more characters]` : plain
}

function toLevel(word: string): Level {
  switch (word.toUpperCase()) {
    case 'TRACE':
      return 'trace'
    case 'DEBUG':
      return 'debug'
    case 'WARN':
    case 'WARNING':
      return 'warn'
    case 'ERROR':
    case 'FATAL':
    case 'SEVERE':
      return 'error'
    default:
      return 'info'
  }
}

/** A logger name as the console shows it: a class name without its package, without an empty marker. */
function shortLogger(logger: string | undefined): string | undefined {
  if (logger === undefined || logger === '') {
    return undefined
  }
  const [name, marker] = logger.split('/')
  const short = name!.includes('.') ? name!.slice(name!.lastIndexOf('.') + 1) : name!

  return marker !== undefined && marker !== '' && !name!.includes('.') ? `${short}/${marker}` : short
}

/** Gradle's own result and failure lines, and compiler messages. */
function gradleLevel(line: string): { level: Level; isSuccess: boolean } | null {
  if (/^BUILD SUCCESSFUL/.test(line)) {
    return { level: 'info', isSuccess: true }
  }
  if (/^(BUILD FAILED|FAILURE: |\* What went wrong:)/.test(line) || /\.(java|kt|groovy):\d+: error:/.test(line) || /^e: /.test(line)) {
    return { level: 'error', isSuccess: false }
  }
  if (/\.(java|kt|groovy):\d+: warning:/.test(line) || /^w: /.test(line) || /^(Deprecated Gradle features|warning: )/.test(line)) {
    return { level: 'warn', isSuccess: false }
  }

  return null
}
