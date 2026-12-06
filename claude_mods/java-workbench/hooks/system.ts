import type { Host } from './host'

/** One process of the snapshot. */
export type ProcessInfo = { pid: number; ppid: number; rssBytes: number; command: string }

/** A Gradle daemon, with the Gradle version its command line names. */
export type DaemonInfo = { pid: number; rssBytes: number; version: string | undefined }

/** Java helpers of the build itself (the daemon, its workers, the wrapper the run started), never a run's program. */
const GRADLE_INFRA = /GradleDaemon|GradleWrapperMain|GradleWorkerMain|GradleMain|KotlinCompileDaemon|kotlin-daemon|gradle-launcher|gradle-wrapper\.jar|org\.gradle\./

/** Whether a process is a Java program, and none of the build's own helpers. */
export function isProgramJava(process: ProcessInfo): boolean {
  return /(^|\/)java$/.test(process.command.split(' ')[0] ?? '') && !GRADLE_INFRA.test(process.command)
}

/** Every process of the user, read by one `ps`: cheap enough to repeat every few seconds while something runs. */
export async function snapshotProcesses(host: Host): Promise<ProcessInfo[]> {
  const result = await host.run(['/bin/ps', '-axww', '-o', 'pid=,ppid=,rss=,command='], { timeoutMs: 10_000 })
  if (result.exitCode !== 0) {
    return []
  }
  const processes: ProcessInfo[] = []
  for (const line of result.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (match !== null) {
      processes.push({ pid: Number(match[1]), ppid: Number(match[2]), rssBytes: Number(match[3]) * 1024, command: match[4]! })
    }
  }

  return processes
}

/** The running Gradle daemons. */
export function findDaemons(processes: readonly ProcessInfo[]): DaemonInfo[] {
  return processes
    .filter(process => process.command.includes('org.gradle.launcher.daemon.bootstrap.GradleDaemon'))
    .map(process => ({ pid: process.pid, rssBytes: process.rssBytes, version: /GradleDaemon\s+([\d.]+(?:-[\w.]+)?)/.exec(process.command)?.[1] ?? /gradle-([\d.]+(?:-[\w.]+)?)[/-]/.exec(process.command)?.[1] }))
}

/**
 * The Java process a run started: its command line names the workspace, it is none of Gradle's own helpers, and it
 * matches the run's side (`client` or `server` in the launch arguments) or main class. Processes other runs already
 * claimed are skipped, so a client and a server of one workspace each find their own.
 */
export function findProgram(processes: readonly ProcessInfo[], workspacePath: string, hint: RegExp | null, claimed: ReadonlySet<number>): ProcessInfo | undefined {
  const candidates = processes.filter(process => !claimed.has(process.pid) && isProgramJava(process) && process.command.includes(workspacePath))

  return (hint === null ? undefined : candidates.find(process => hint.test(process.command))) ?? (candidates.length === 1 ? candidates[0] : undefined)
}

/** Every descendant of a process, for ending a run's whole tree. */
export function descendantsOf(processes: readonly ProcessInfo[], pid: number): number[] {
  const children = new Map<number, number[]>()
  for (const process of processes) {
    children.set(process.ppid, [...(children.get(process.ppid) ?? []), process.pid])
  }
  const found: number[] = []
  const queue = [pid]
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      found.push(child)
      queue.push(child)
    }
  }

  return found
}

/** Sends a signal to processes by pid; ones already gone are ignored. */
export async function signalPids(host: Host, pids: readonly number[], signal: 'TERM' | 'KILL' | 'INT'): Promise<void> {
  if (pids.length > 0) {
    await host.run(['/bin/kill', `-${signal}`, ...pids.map(String)])
  }
}

/**
 * Stops the Gradle daemons: `gradle --stop` through each wrapper version the project uses (the daemons finish
 * cleanly), then a TERM for any daemon of another version still running.
 */
export async function stopDaemons(host: Host, wrappers: readonly { path: string; version: string | undefined }[]): Promise<number> {
  const seen = new Set<string>()
  for (const wrapper of wrappers) {
    const key = wrapper.version ?? wrapper.path
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    await host.run(['/bin/sh', `${wrapper.path}/gradlew`, '--stop', '--quiet'], { cwd: wrapper.path, timeoutMs: 60_000 })
  }
  const left = findDaemons(await snapshotProcesses(host))
  await signalPids(host, left.map(daemon => daemon.pid), 'TERM')

  return left.length
}

/** A byte count as people read memory: `812 MB`, `2.3 GB`. */
export function formatBytes(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}
