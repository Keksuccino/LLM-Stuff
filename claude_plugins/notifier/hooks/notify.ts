import type { ToolSpec } from 'claude-code'

/** The helper's program inside the user's home folder, where helper/build.sh installs it (and says why it has to be there). */
export const HELPER_PATH = 'Applications/Claude Notifier.app/Contents/MacOS/claude-notifier'

/** Builds the helper; the tool runs it on its first call when the helper is not built yet. */
export const BUILD_SCRIPT = 'helper/build.sh'

/** How long a notification that is not persistent stays on screen before the helper takes it away. */
export const SHORT_LIFETIME_SECONDS = 30

/** The tool as the model sees it, listed from the start rather than behind ToolSearch, so it is reached for. */
export const TOOL_SPEC: ToolSpec = {
  name: 'notify',
  description: [
    "Shows a notification on the user's Mac right away, also while they are looking at this chat (PushNotification skips it then).",
    'Use it when the user asks for a notification, or to tell them something they would want to know now: a long task finished, or you are blocked on a decision of theirs.',
    'Lead the message with what they would act on. A click on the notification brings this app to the front.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'The notification text: one or two short sentences, leading with what the user would act on.' },
      title: { type: 'string', description: 'A short heading. Defaults to "Claude".' },
      persistent: { type: 'boolean', description: `true keeps it on screen until the user closes it, for something they must not miss. false, the default, takes it away after ${SHORT_LIFETIME_SECONDS} seconds.` },
      silent: { type: 'boolean', description: 'true shows it without a sound. false, the default, plays the usual notification sound.' },
    },
    required: ['message'],
    additionalProperties: false,
  },
  isDeferred: false,
}

export type NotifyInput = { message: string; title: string; isPersistent: boolean; isSilent: boolean }

/** Reads the model's arguments, or says what is wrong with them. */
export function readInput(e: Readonly<Record<string, unknown>>): NotifyInput | { problem: string } {
  const message = typeof e.message === 'string' ? e.message.trim() : ''
  if (message === '') {
    return { problem: '`message` must be a non-empty text.' }
  }
  for (const flag of ['persistent', 'silent'] as const) {
    if (e[flag] !== undefined && typeof e[flag] !== 'boolean') {
      return { problem: `\`${flag}\` must be true or false.` }
    }
  }
  const title = typeof e.title === 'string' && e.title.trim() !== '' ? e.title.trim() : 'Claude'

  return { message, title, isPersistent: e.persistent === true, isSilent: e.silent === true }
}

/** Where a notification comes from: its id, the project it is about, and the app a click brings to the front. */
export type Origin = { id: string; project?: string; activateBundleId?: string }

/** The helper's argument vector for showing one notification. */
export function postArguments(helper: string, input: NotifyInput, origin: Origin): string[] {
  const argv = [helper, 'post', '--id', origin.id, '--title', input.title, '--message', input.message]
  if (origin.project !== undefined && origin.project !== '') {
    argv.push('--subtitle', origin.project)
  }
  if (!input.isPersistent) {
    argv.push('--lifetime', String(SHORT_LIFETIME_SECONDS))
  }
  if (input.isSilent) {
    argv.push('--silent')
  }
  if (origin.activateBundleId !== undefined && origin.activateBundleId !== '') {
    argv.push('--activate', origin.activateBundleId)
  }

  return argv
}

/** The one line of JSON the helper answers `post` with. */
export type PostOutcome = { isShown: boolean; alertStyle?: 'alert' | 'banner' | 'none'; reason?: 'not-allowed' | 'no-answer' | 'failed'; detail?: string }

/** Reads the helper's answer: its last line of JSON with an `isShown`, or null when there is none. */
export function parseOutcome(stdout: string): PostOutcome | null {
  const lines = stdout.split('\n').map(line => line.trim()).filter(line => line !== '')
  try {
    const parsed: unknown = JSON.parse(lines[lines.length - 1] ?? '')

    return typeof parsed === 'object' && parsed !== null && typeof (parsed as PostOutcome).isShown === 'boolean' ? (parsed as PostOutcome) : null
  } catch {
    return null
  }
}

/** What the model reads back: that it was shown and how long it stays, or why not and what the user can do about it. */
export function describeOutcome(outcome: PostOutcome | null, input: NotifyInput, ran: { exitCode: number; stderr: string }): { isShown: boolean; text: string } {
  if (outcome === null) {
    const said = ran.stderr.trim()

    return { isShown: false, text: `Not shown: the helper app gave no answer (exit code ${ran.exitCode})${said === '' ? '.' : `: ${said.slice(0, 500)}`}` }
  }
  if (!outcome.isShown) {
    switch (outcome.reason) {
      case 'not-allowed':
        return { isShown: false, text: 'Not shown: notifications for Claude Notifier are turned off. The user can allow them in System Settings > Notifications > Claude Notifier.' }
      case 'no-answer':
        return { isShown: false, text: 'Not shown: macOS is asking the user whether Claude Notifier may send notifications, and they have not answered yet. Once they allow it, try again.' }
      default:
        return { isShown: false, text: `Not shown: ${outcome.detail ?? 'macOS refused the notification.'}` }
    }
  }
  const extra = outcome.detail === undefined ? '' : ` ${outcome.detail}`
  if (outcome.alertStyle === 'none') {
    return { isShown: true, text: `Sent, but macOS shows Claude Notifier's notifications only in Notification Center, not on screen. The user can change that in System Settings > Notifications > Claude Notifier.${extra}` }
  }
  if (!input.isPersistent) {
    return { isShown: true, text: `Shown. It leaves the screen after ${SHORT_LIFETIME_SECONDS} seconds.${extra}` }
  }
  if (outcome.alertStyle === 'banner') {
    return { isShown: true, text: `Shown, but macOS shows Claude Notifier's notifications as banners, so it leaves the screen after a few seconds. To keep persistent ones on screen, the user can set Claude Notifier to Alerts in System Settings > Notifications.${extra}` }
  }

  return { isShown: true, text: `Shown. It stays on screen until the user closes it.${extra}` }
}

/** What the model reads when the helper could not be built: the build's last lines say why. */
export function describeBuildFailure(ran: { exitCode: number; stdout: string; stderr: string } | null): string {
  if (ran === null) {
    return 'Not shown: the helper app is not built, and building it did not start or ran out of time. The user can run helper/build.sh in the notifier plugin\'s folder (it needs macOS and Xcode\'s command line tools).'
  }
  const tail = `${ran.stdout}\n${ran.stderr}`.trim().split('\n').slice(-8).join('\n')

  return `Not shown: the helper app is not built, and building it failed (exit code ${ran.exitCode}). It needs macOS and Xcode's command line tools. The build said:\n${tail}`
}

/** The last part of a path: the project folder a session works in. */
export function folderName(path: string): string {
  return path.split('/').filter(part => part !== '').pop() ?? ''
}
