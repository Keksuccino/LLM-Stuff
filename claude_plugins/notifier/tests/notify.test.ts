import { describe, expect, test } from 'claude-code/testing'
import type { On, ToolSpec } from 'claude-code'

import { HELPER_PATH, parseOutcome, SHORT_LIFETIME_SECONDS } from '../hooks/notify'

const TOOL = 'mcp__notifier__notify'
const HOME = '/Users/alice'

/** Answers what the mod reaches outside itself: the helper's file, the processes it runs, the session's folder and app. */
function fakeHost(on: On, options: { isBuilt?: boolean; answer?: string; buildExitCode?: number } = {}): { runs: (readonly string[])[]; registered: ToolSpec[] } {
  let isBuilt = options.isBuilt ?? true
  const runs: (readonly string[])[] = []
  const registered: ToolSpec[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('tool.register', ($, e) => {
    registered.push(e)

    return { value: { tool: `mcp__notifier__${e.name}` } }
  })
  on('fs.exists', ($, e) => ({ value: e.path.endsWith(HELPER_PATH) && isBuilt }))
  on('session.cwd', () => ({ value: '/work/Alice' }))
  const environment: Record<string, string> = { HOME, __CFBundleIdentifier: 'com.anthropic.claudefordesktop' }
  on('env.get', ($, e) => ({ value: environment[e.name] }))
  on('process.run', ($, e) => {
    runs.push(e.argv)
    if (e.argv[0] === '/bin/bash') {
      isBuilt = (options.buildExitCode ?? 0) === 0

      return { value: { exitCode: options.buildExitCode ?? 0, stdout: 'Built', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }

    return { value: { exitCode: 0, stdout: options.answer ?? '{"alertStyle":"alert","isShown":true}\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { runs, registered }
}

describe('the notify tool', () => {
  test('is registered at session start, listed up front', async ($, on) => {
    const { registered } = fakeHost(on)
    await $.session.start({ cwd: '/work/Alice', surface: 'desktop', isInteractive: true })

    expect(registered.map(spec => [spec.name, spec.isDeferred])).toEqual([['notify', false]])
  })

  test('shows a short-lived notification by default, about the session\'s project, bringing its app back on a click', async ($, on) => {
    const { runs } = fakeHost(on)
    const result = await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_1', message: '  Build done.  ' })

    expect(result.deny).toBeUndefined()
    expect(runs).toEqual([[
      `${HOME}/${HELPER_PATH}`,
      'post', '--id', 'notify-toolu_1', '--title', 'Claude', '--message', 'Build done.', '--subtitle', 'Alice',
      '--lifetime', String(SHORT_LIFETIME_SECONDS), '--activate', 'com.anthropic.claudefordesktop',
    ]])
  })

  test('a persistent one gets no lifetime, and a silent one no sound', async ($, on) => {
    const { runs } = fakeHost(on)
    await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_2', message: 'Decide please.', title: 'Blocked', persistent: true, silent: true })

    const argv = runs[0] ?? []
    expect(argv).not.toContain('--lifetime')
    expect(argv).toContain('--silent')
    expect(argv[argv.indexOf('--title') + 1]).toBe('Blocked')
  })

  test('refuses arguments it cannot use without running anything', async ($, on) => {
    const { runs } = fakeHost(on)

    expect((await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_3', message: '   ' })).deny).toBeDefined()
    expect((await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_4', message: 'Hi', persistent: 'yes' })).deny).toBeDefined()
    expect(runs).toEqual([])
  })

  test('a notification macOS did not show comes back as an error', async ($, on) => {
    fakeHost(on, { answer: '{"isShown":false,"reason":"not-allowed"}\n' })

    expect((await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_5', message: 'Hi' })).deny).toBeDefined()
  })

  test('builds the helper on the first call when it is missing', async ($, on) => {
    const { runs } = fakeHost(on, { isBuilt: false })
    expect((await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_6', message: 'Hi' })).deny).toBeUndefined()
    expect(runs.map(argv => argv[0] === '/bin/bash' ? 'build' : argv[1])).toEqual(['build', 'post'])
  })

  test('a failed build shows nothing', async ($, on) => {
    const { runs } = fakeHost(on, { isBuilt: false, buildExitCode: 1 })

    expect((await $.tool.call({ tool: TOOL, tool_use_id: 'toolu_7', message: 'Hi' })).deny).toBeDefined()
    expect(runs.length).toBe(1)
  })
})

describe('parseOutcome', () => {
  test('reads the last JSON line, and nothing else', () => {
    expect(parseOutcome('noise\n{"isShown":true,"alertStyle":"banner"}\n')).toEqual({ isShown: true, alertStyle: 'banner' })
    expect(parseOutcome('')).toBeNull()
    expect(parseOutcome('{"shown":true}')).toBeNull()
    expect(parseOutcome('not json')).toBeNull()
  })
})
