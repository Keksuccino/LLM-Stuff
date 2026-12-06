import type { ProcessRunResult } from 'claude-code'

import type { Host } from './host'
import type { Commit, Outcome, RepoState } from './model'

/**
 * Stops git and any credential helper from asking for input. Nothing can type into these commands, so a prompt would
 * just hang until the timeout.
 */
const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GCM_INTERACTIVE: 'never' }

/** Staging, committing, pushing and pulling a large repository can take longer than the default 30 seconds. */
const SLOW_TIMEOUT_MS = 5 * 60_000

const PREVIEW_INDEX_NAME = 'java-workbench-preview.index'

/** Field and record separators of the log format: characters no subject or name holds. */
const FIELD = '\u001f'
const RECORD = '\u001e'

/** What `git add -A` would commit in one repository, read so Haiku can write the message. */
export type PendingChanges = { stat: string; patch: string; recentSubjects: string[] }

/** Where and how a push or pull goes: remote, refspec, and the `-c` options that carry the GitHub CLI login. */
export type RemotePlan = { remote: string; refspec: string; setsUpstream: boolean; configArgs: string[] }

/** One repository's branch, its distance to the upstream and its changed files. */
export async function readRepoState(host: Host, path: string, label: string): Promise<RepoState> {
  // --no-optional-locks: a background poll must never take index.lock away from Claude's or the person's own git commands
  const status = await git(host, path, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal'])
  if (status.exitCode !== 0) {
    return { path, label, branch: null, upstream: null, ahead: 0, behind: 0, files: [], remoteUrl: null, error: describeFailure(status) }
  }
  const state: RepoState = { path, label, branch: null, upstream: null, ahead: 0, behind: 0, files: [], remoteUrl: null }
  for (const line of status.stdout.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const head = line.slice(14)
      state.branch = head === '(detached)' ? null : head
    } else if (line.startsWith('# branch.upstream ')) {
      state.upstream = line.slice(18)
    } else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(line)
      state.ahead = Number(match?.[1] ?? 0)
      state.behind = Number(match?.[2] ?? 0)
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const parts = line.split(' ')
      const rest = parts.slice(line.startsWith('1 ') ? 8 : line.startsWith('2 ') ? 9 : 10).join(' ')
      state.files.push({ code: describeCode(parts[1]!), path: rest.split('\t')[0]! })
    } else if (line.startsWith('? ')) {
      state.files.push({ code: '?', path: line.slice(2) })
    }
  }
  const remote = await git(host, path, ['remote', 'get-url', 'origin'])
  state.remoteUrl = remote.exitCode === 0 && remote.stdout.trim() !== '' ? remote.stdout.trim() : null

  return state
}

/** The one-letter mark of a file's change: the index's side where it has one, else the worktree's. */
function describeCode(xy: string): string {
  const index = xy[0] ?? '.'
  const worktree = xy[1] ?? '.'
  const code = index !== '.' ? index : worktree

  return code === 'T' ? 'M' : code
}

/**
 * Stages everything into a temporary copy of the index and diffs that, so the commit message describes exactly what
 * `git add -A` will commit while the real index stays untouched until the person confirms.
 */
export async function readPendingChanges(host: Host, path: string): Promise<PendingChanges> {
  const indexPath = await gitValue(host, path, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  const previewIndex = await gitValue(host, path, ['rev-parse', '--path-format=absolute', '--git-path', PREVIEW_INDEX_NAME])
  if (indexPath === undefined || previewIndex === undefined) {
    throw new Error('the git directory could not be read')
  }
  try {
    // A copy keeps the index's stat cache, so only changed files are hashed again. A repository without commits may have no index yet; git then starts from an empty one
    await host.run(['/bin/cp', indexPath, previewIndex])
    const env = { GIT_INDEX_FILE: previewIndex }
    const staged = await git(host, path, ['add', '-A'], { env, timeoutMs: SLOW_TIMEOUT_MS })
    if (staged.exitCode !== 0) {
      throw new Error(describeFailure(staged))
    }
    const stat = await git(host, path, ['diff', '--cached', '--stat', '--no-color'], { env })
    const patch = await git(host, path, ['diff', '--cached', '--no-color', '--no-ext-diff', '--find-renames'], { env })
    const log = await git(host, path, ['log', '-n', '10', '--format=%s'])

    return { stat: stat.stdout, patch: patch.stdout, recentSubjects: log.exitCode === 0 ? lines(log.stdout) : [] }
  } finally {
    await host.run(['/bin/rm', '-f', previewIndex])
  }
}

/** Stages everything and commits it with the person's own git identity; resolves the new commit's short hash. */
export async function commitAll(host: Host, path: string, message: string): Promise<Outcome<string>> {
  const staged = await git(host, path, ['add', '-A'], { timeoutMs: SLOW_TIMEOUT_MS })
  if (staged.exitCode !== 0) {
    return failure(describeFailure(staged))
  }
  const committed = await git(host, path, ['commit', '--quiet', '--file=-'], { stdin: message, timeoutMs: SLOW_TIMEOUT_MS })
  if (committed.exitCode !== 0) {
    return failure(describeFailure(committed))
  }

  return { isOk: true, value: (await gitValue(host, path, ['rev-parse', '--short', 'HEAD'])) ?? '' }
}

/**
 * Picks the remote and refspec git itself would push the current branch to, and wires the GitHub CLI in as the only
 * credential helper. Fails with a readable error when gh is missing or not logged in to the remote's host.
 */
export async function planRemote(host: Host, path: string): Promise<Outcome<RemotePlan>> {
  const branch = await gitValue(host, path, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch === undefined) {
    return failure('HEAD is detached. Check out a branch first.')
  }
  const remotes = lines((await git(host, path, ['remote'])).stdout)
  const trackedRemote = await gitValue(host, path, ['config', '--get', `branch.${branch}.remote`])
  const trackedRef = await gitValue(host, path, ['config', '--get', `branch.${branch}.merge`])
  // git's own order: the branch's pushRemote, then remote.pushDefault, then the remote of its upstream
  const remote = (await gitValue(host, path, ['config', '--get', `branch.${branch}.pushRemote`])) ?? (await gitValue(host, path, ['config', '--get', 'remote.pushDefault'])) ?? trackedRemote ?? (remotes.includes('origin') ? 'origin' : remotes[0])
  if (remote === undefined || remote === '.') {
    return failure('This repository has no remote.')
  }
  const pushesToUpstream = remote === trackedRemote && trackedRef !== undefined
  const plan: RemotePlan = { remote, refspec: pushesToUpstream ? `HEAD:${trackedRef}` : `HEAD:refs/heads/${branch}`, setsUpstream: trackedRef === undefined, configArgs: [] }
  const url = await gitValue(host, path, ['remote', 'get-url', '--push', remote])
  const endpoint = url === undefined ? undefined : parseRemoteUrl(url)
  if (endpoint === undefined) {
    // A local path or file:// remote: there is nothing to log in to
    return { isOk: true, value: plan }
  }
  const gh = await host.gh()
  if (gh === null) {
    return failure(`The GitHub CLI (gh) is needed for ${endpoint.host}, but it wasn't found. Install it and run "gh auth login".`)
  }
  if ((await host.run([gh, 'auth', 'token', '--hostname', endpoint.host])).exitCode !== 0) {
    return failure(`Log in to ${endpoint.host} with the GitHub CLI first: run "gh auth login" in a terminal.`)
  }
  // An empty credential.helper clears every configured helper (Keychain, Git Credential Manager), so only gh answers
  plan.configArgs = ['-c', 'credential.helper=', '-c', `credential.helper=!${shellQuote(gh)} auth git-credential`]
  if (endpoint.sshPrefix !== undefined) {
    plan.configArgs.push('-c', `url.https://${endpoint.host}/.insteadOf=${endpoint.sshPrefix}`)
  }

  return { isOk: true, value: plan }
}

export async function push(host: Host, path: string, plan: RemotePlan): Promise<Outcome<void>> {
  const pushed = await git(host, path, [...plan.configArgs, 'push', ...(plan.setsUpstream ? ['--set-upstream'] : []), plan.remote, plan.refspec], { timeoutMs: SLOW_TIMEOUT_MS })

  return pushed.exitCode === 0 ? { isOk: true, value: undefined } : failure(describeFailure(pushed))
}

/** Pulls the upstream into the current branch, rebasing local commits on top and keeping uncommitted changes. */
export async function pull(host: Host, path: string, plan: RemotePlan): Promise<Outcome<void>> {
  const pulled = await git(host, path, [...plan.configArgs, 'pull', '--rebase', '--autostash', '--quiet'], { timeoutMs: SLOW_TIMEOUT_MS })

  return pulled.exitCode === 0 ? { isOk: true, value: undefined } : failure(describeFailure(pulled))
}

/** Updates the remote branches, so ahead and behind are current. Quiet about failures: it runs in the background. */
export async function fetch(host: Host, path: string, plan: RemotePlan): Promise<boolean> {
  return (await git(host, path, [...plan.configArgs, 'fetch', '--quiet', '--prune', plan.remote], { timeoutMs: 60_000 })).exitCode === 0
}

/** A page of a branch's history, newest first. */
export async function readLog(host: Host, path: string, ref: string, count: number): Promise<Commit[]> {
  const result = await git(host, path, ['log', ref, '-n', String(count), `--format=%H${FIELD}%h${FIELD}%s${FIELD}%an${FIELD}%at${FIELD}%D${RECORD}`, '--'])
  if (result.exitCode !== 0) {
    return []
  }

  return result.stdout
    .split(RECORD)
    .map(record => record.replace(/^\n/, ''))
    .filter(record => record.includes(FIELD))
    .map(record => {
      const [hash, short, subject, author, time, refs] = record.split(FIELD)

      return { hash: hash!, short: short!, subject: subject!, author: author!, time: Number(time) * 1000, refs: refs!.trim() }
    })
}

/** The subjects of a branch's recent commits, for telling which workspaces already have a change. */
export async function readSubjects(host: Host, path: string, count: number): Promise<string[]> {
  const result = await git(host, path, ['log', 'HEAD', '-n', String(count), '--format=%s', '--'])

  return result.exitCode === 0 ? lines(result.stdout) : []
}

/** Local branches, then remote ones, without the remotes' HEAD aliases. */
export async function readBranches(host: Host, path: string): Promise<string[]> {
  const result = await git(host, path, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])
  const local: string[] = []
  const remote: string[] = []
  for (const ref of lines(result.stdout)) {
    if (ref.startsWith('refs/heads/')) {
      local.push(ref.slice(11))
    } else if (!ref.endsWith('/HEAD')) {
      remote.push(ref.slice(13))
    }
  }

  return [...local.sort(), ...remote.sort()]
}

/** A commit's whole message and the files it changed, with counts. */
export async function readCommitDetails(host: Host, path: string, hash: string): Promise<{ body: string; files: string[] }> {
  const body = await git(host, path, ['show', '-s', '--format=%B', hash])
  const stat = await git(host, path, ['show', '--format=', '--stat=200', '--stat-count=40', '--no-color', hash])

  return { body: body.stdout.trim(), files: lines(stat.stdout) }
}

/**
 * Reads the host out of a remote URL. Returns undefined for remotes that need no login: local paths, file:// and git://.
 */
export function parseRemoteUrl(url: string): { host: string; sshPrefix?: string } | undefined {
  const web = /^https?:\/\/(?:[^@/]*@)?([^:/]+)(?::\d+)?\//i.exec(url)
  if (web !== null) {
    return { host: web[1]! }
  }
  const ssh = /^((?:git\+)?ssh:\/\/(?:[^@/]*@)?([^:/]+)(?::\d+)?\/)/i.exec(url)
  if (ssh !== null) {
    return { host: ssh[2]!, sshPrefix: ssh[1]! }
  }
  // scp-like `user@host:path`; a colon followed by `//` is a URL scheme, and a path with a slash before its first colon is local
  const scp = /^((?:[^@/:]+@)?([^:/]+):)(?!\/\/)/.exec(url)
  if (scp !== null) {
    return { host: scp[2]!, sshPrefix: scp[1]! }
  }

  return undefined
}

/** The web page of a remote on GitHub, or null for any other host. */
export function githubPage(remoteUrl: string | null): string | null {
  if (remoteUrl === null) {
    return null
  }
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(remoteUrl)

  return match === null ? null : `https://github.com/${match[1]}/${match[2]}`
}

/** Quotes a word for the POSIX shell git runs `!`-prefixed credential helpers in. */
function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

/** A git command's trimmed output, or undefined when it failed or printed nothing. */
async function gitValue(host: Host, path: string, args: string[]): Promise<string | undefined> {
  const result = await git(host, path, args)
  const value = result.stdout.trim()

  return result.exitCode === 0 && value !== '' ? value : undefined
}

function git(host: Host, path: string, args: string[], options: { env?: Record<string, string>; stdin?: string; timeoutMs?: number } = {}): Promise<ProcessRunResult> {
  return host.run(['git', '-C', path, ...args], {
    env: { ...NON_INTERACTIVE_ENV, ...options.env },
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  })
}

function describeFailure(result: ProcessRunResult): string {
  const meaningful = lines(result.stderr.trim() || result.stdout.trim()).filter(line => !line.startsWith('hint:'))

  return (meaningful.join(' ') || `git exited with code ${result.exitCode}`).slice(0, 400)
}

function failure(error: string): { isOk: false; error: string } {
  return { isOk: false, error }
}

function lines(text: string): string[] {
  return text.split('\n').map(line => line.trim()).filter(line => line !== '')
}
