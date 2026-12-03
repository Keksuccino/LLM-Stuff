import type { Register } from 'claude-code'

import { BUILD_SCRIPT, describeBuildFailure, describeOutcome, folderName, HELPER_PATH, parseOutcome, postArguments, readInput, TOOL_SPEC } from './notify'

/** How long building the helper may take: a first Swift build fetches nothing, but compiles everything. */
const BUILD_TIMEOUT_MS = 5 * 60 * 1000

/** How long showing one notification may take: on the first one macOS asks the user, and the helper waits a minute for that. */
const POST_TIMEOUT_MS = 90 * 1000

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.tool.register(TOOL_SPEC)

    return started
  })

  on('tool.call', { tool: 'mcp__notifier__notify' }, async ($, e) => {
    const input = readInput(e)
    if ('problem' in input) {
      return { deny: input.problem }
    }
    const helper = `${await $.env.get('HOME')}/${HELPER_PATH}`
    if (!(await $.fs.exists(helper))) {
      const built = await $.process.run(['/bin/bash', `${$.plugin.root}/${BUILD_SCRIPT}`], { timeoutMs: BUILD_TIMEOUT_MS }).catch(() => null)
      if (built === null || built.exitCode !== 0 || !(await $.fs.exists(helper))) {
        return { deny: describeBuildFailure(built) }
      }
    }
    // The app that started Claude Code (the desktop app, or the terminal): a click on the notification brings it back.
    const activateBundleId = await $.env.get('__CFBundleIdentifier')
    const argv = postArguments(helper, input, { id: `notify-${e.tool_use_id}`, project: folderName(await $.session.cwd()), ...(activateBundleId === undefined ? {} : { activateBundleId }) })
    const ran = await $.process.run(argv, { timeoutMs: POST_TIMEOUT_MS }).catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }))
    const answer = describeOutcome(parseOutcome(ran.stdout), input, ran)

    return answer.isShown ? { result: answer.text } : { deny: answer.text }
  }).catch(() => ({ deny: 'Not shown: the notifier mod failed before the helper app could run.' }))
}
