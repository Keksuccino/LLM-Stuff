import type { ChildPiece, On, ProcessRunResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

/**
 * An agent root with two Minecraft workspaces, as files in memory. The tests answer the mod's file reads, git commands
 * and process calls from these, so every tab draws real project data on each surface.
 */
const ROOT = '/work/demo_agent_root'
const OLD = '/work/demo-1.21.1'
const NEW = '/work/demo-26.2.0'

const FILES: Record<string, string> = {
  [`${ROOT}/AGENTS.md`]: 'agent root',
  [`${OLD}/settings.gradle`]: 'include("common")\ninclude("fabric")\ninclude("neoforge")\n',
  [`${OLD}/build.gradle`]: 'plugins {}\n',
  [`${OLD}/gradlew`]: '#!/bin/sh\n',
  [`${OLD}/gradle.properties`]: 'mod_id=demo\nmod_name=Demo Mod\nmod_version=1.0.0\ngroup=de.example.demo\nminecraft_version=1.21.1\njava_version=21\n',
  [`${OLD}/gradle/wrapper/gradle-wrapper.properties`]: 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip\n',
  [`${OLD}/fabric/build.gradle`]: "plugins { id 'fabric-loom' }\n",
  [`${OLD}/neoforge/build.gradle`]: 'runs {\n    configureEach {\n        modSource project.sourceSets.main\n    }\n    client {\n        workingDirectory project.file("../run_client")\n    }\n    server {\n        arguments.add("--nogui")\n    }\n}\n',
  [`${OLD}/run_client/logs/latest.log`]: '',
  [`${NEW}/settings.gradle`]: 'include("common")\ninclude("fabric")\n',
  [`${NEW}/build.gradle`]: 'plugins {}\n',
  [`${NEW}/gradlew`]: '#!/bin/sh\n',
  [`${NEW}/gradle.properties`]: 'mod_id=demo\nmod_name=Demo Mod\nmod_version=1.0.1\ngroup=de.example.demo\nminecraft_version=26.2\njava_version=25\n',
  [`${NEW}/fabric/build.gradle`]: "plugins { id 'fabric-loom' }\n",
}

/** What a folder holds, from the file paths under it. */
function listing(path: string): { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }[] | undefined {
  const prefix = `${path}/`
  const names = new Map<string, 'file' | 'dir'>()
  for (const file of Object.keys(FILES)) {
    if (file.startsWith(prefix)) {
      const rest = file.slice(prefix.length)
      names.set(rest.split('/')[0]!, rest.includes('/') ? 'dir' : 'file')
    }
  }
  if (path === '/work') {
    for (const folder of [ROOT, OLD, NEW]) {
      names.set(folder.slice(6), 'dir')
    }
  }

  return names.size === 0 ? undefined : [...names.entries()].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false }))
}

const F = '\u001f'
const R = '\u001e'

/** git's answers for the fake repositories. */
function gitAnswer(argv: readonly string[]): string {
  const path = argv[2]!
  const args = argv.slice(3).join(' ')
  if (args.includes('status --porcelain=v2')) {
    return path === OLD
      ? '# branch.oid abc\n# branch.head v3-1.21.1\n# branch.upstream origin/v3-1.21.1\n# branch.ab +1 -0\n1 .M N... 100644 100644 100644 abc abc common/src/main/java/de/example/demo/Demo.java\n? notes.txt\n'
      : `# branch.oid abc\n# branch.head ${path === ROOT ? 'agent_root' : '26.2.0'}\n# branch.upstream origin/x\n# branch.ab +0 -0\n`
  }
  if (args.startsWith('remote get-url')) {
    return 'https://github.com/example/Demo.git\n'
  }
  if (args.startsWith('log HEAD -n 600')) {
    return path === OLD ? 'Fix the loading bar\nAdd the demo\n' : 'Add the demo\n'
  }
  if (args.startsWith('log ')) {
    return `${'a'.repeat(40)}${F}aaaaaaa${F}Fix the loading bar${F}Dev${F}1765000000${F}HEAD -> v3-1.21.1${R}\n${'b'.repeat(40)}${F}bbbbbbb${F}Add the demo${F}Dev${F}1764000000${F}${R}\n`
  }
  if (args.startsWith('for-each-ref')) {
    return 'refs/heads/v3-1.21.1\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/26.2.0\n'
  }
  if (args.startsWith('show -s')) {
    return 'Fix the loading bar\n\nIt jumped back on reloads.\n'
  }
  if (args.startsWith('show --format=')) {
    return ' common/src/Demo.java | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)\n'
  }

  return ''
}

const OUTPUT = [
  '> Task :fabric:compileJava\n',
  '> Task :fabric:runServer\n',
  '[12:00:01] [main/INFO] (FabricLoader/GameProvider) Loading Minecraft 26.2 with Fabric Loader 0.18.0\n',
  '[12:00:02] [main/WARN] (Sodium) Force-disabling a mixin\n',
  '[12:00:03] [Server thread/ERROR] (de.example.demo.Demo) Couldn\'t load the layout\n',
  'java.lang.IllegalStateException: broken\n\tat de.example.demo.Demo.load(Demo.java:12)\n\tat net.minecraft.Server.tick(Server.java:40)\n',
  '[12:00:04] [Server thread/INFO] (Minecraft) Done (3.210s)! For help, type "help"\n',
]

/** Answers every engine call the mod makes from the fake project; the run's output waits for `release` to end. */
function fakeEngine(on: On, state: { release: () => void; signals: string[]; sent: string[]; opened: string[]; root: string }) {
  const clock = mock.clock(on, { now: 1_765_100_000_000 })
  mock.store(on)
  mock.env(on, { HOME: '/home/dev' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'workbench' } }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.root', () => ({ value: state.root }))
  on('classic.SessionStart', () => ({}))
  on('ui.open', (_, e) => {
    state.opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.scroll', () => ({}))
  on('fs.list', (_, e) => {
    const entries = listing(e.path)
    if (entries === undefined) {
      throw new Error(`ENOENT ${e.path}`)
    }

    return { value: entries }
  })
  on('fs.exists', (_, e) => ({ value: e.path in FILES || listing(e.path) !== undefined }))
  on('fs.read', (_, e) => {
    if (!(e.path in FILES)) {
      throw new Error(`ENOENT ${e.path}`)
    }

    return { value: FILES[e.path]! }
  })
  on('process.run', (_, e) => {
    const stdout = e.argv[0] === 'git' ? gitAnswer(e.argv) : e.argv[0] === '/usr/libexec/java_home' ? '/jdk\n' : ''
    const result: ProcessRunResult = { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

    return { value: result }
  })
  const pieces: ChildPiece[] = OUTPUT.map(text => ({ stream: 'stdout' as const, text }))
  const ended = new Promise<void>(resolve => (state.release = resolve))
  on('process.open', () => ({ value: { token: 'child-1', pid: 4242 } }))
  on('process.read', async () => {
    const next = pieces.shift()
    if (next !== undefined) {
      return { value: next }
    }
    await ended

    return { value: { exit: { code: 0, signal: null } } }
  })
  on('process.send', (_, e) => {
    state.sent.push(e.text)

    return { value: undefined }
  })
  on('process.signal', (_, e) => {
    state.signals.push(e.signal)
    state.release()

    return { value: undefined }
  })

  return clock
}

const PANE = (surface: 'desktop' | 'terminal', placement: 'dock' | 'widget' = 'dock') =>
  ({
    plugin: 'java-workbench',
    surface,
    component: 'Pane',
    requestId: 'java-workbench',
    props: { title: 'Java Workbench', isFocused: false, bodyColumns: 70, placement, scroll: { offset: 0, bodyRows: 60 }, view: {} },
  }) as const

const BAND = (surface: 'desktop' | 'terminal') =>
  ({
    plugin: 'java-workbench',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4, bodyColumns: 80, scroll: { offset: 0, bodyRows: 4 }, view: {} },
  }) as const

for (const surface of ['desktop', 'terminal'] as const) {
  test(`every tab draws an agent root's workspaces on the ${surface} surface`, { timeoutMs: 20_000 }, async ($, on) => {
    const state = { release: () => {}, signals: [] as string[], sent: [] as string[], opened: [] as string[], root: ROOT }
    const clock = fakeEngine(on, state)
    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await clock.advance(1_000)

    const band = await $.ui.mount(BAND(surface))
    expect(await band.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()

    // Drawing the pane marks it open; the next tick reads every repository's git state
    const pane = await $.ui.mount(PANE(surface))
    await clock.advance(6_000)
    expect((await pane.find({ type: 'Text', text: 'Demo Mod' }))?.text).toBe('Demo Mod')
    expect(await pane.find({ type: 'Button', key: `ws:${OLD}` })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /mod_version/ })).toBeDefined()

    await pane.press({ key: `ws:${OLD}` })
    expect(await pane.find({ type: 'Button', key: `idea:${OLD}` })).toBeDefined()

    await pane.press({ key: 'tab:changes' })
    await clock.advance(1_000)
    expect(await pane.find({ type: 'Button', key: `pick:${OLD}` })).toBeDefined()
    expect(await pane.find({ type: 'Button', key: 'commit-push' })).toBeDefined()
    await pane.press({ key: `files:${OLD}` })
    expect(await pane.find({ type: 'Text', text: /notes\.txt/ })).toBeDefined()

    await pane.press({ key: 'tab:history' })
    await clock.advance(1_000)
    expect(await pane.find({ type: 'Button', key: `hash:${'a'.repeat(40)}` })).toBeDefined()
    await pane.press({ key: `commit:${'a'.repeat(40)}` })
    await clock.advance(1_000)
    expect(await pane.find({ type: 'Button', key: `copy-full:${'a'.repeat(40)}` })).toBeDefined()

    await pane.press({ key: 'tab:run' })
    await clock.advance(500)
    await pane.select({ key: 'run-workspace', value: NEW })
    await pane.select({ key: 'run-target', value: 'gradle::fabric:runServer' })
    await pane.press({ key: 'run' })
    await clock.advance(1_000)
    expect(await pane.find({ type: 'Button', key: 'stop' })).toBeDefined()
    expect(await pane.find({ type: 'Button', key: 'kill' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /Force-disabling/ })).toBeDefined()
    expect(await pane.find({ type: 'Button', key: 'ask:trace:run-1:6' })).toBeDefined()
    await pane.input({ key: 'console-input:run-1:0', text: 'list' })
    expect(state.sent).toEqual(['list\n'])
    await pane.press({ key: 'console-wrap' })
    expect(await pane.find({ type: 'Box', text: /Force-disabling/ })).toBeDefined()

    // Output that fits the console can't be scrolled: a click on the scrollbar's top keeps following
    await pane.resize({ columns: 1, rows: 50, in: 'console-scrollbar' })
    await pane.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'console-scrollbar' })
    expect(await pane.find({ type: 'Button', key: 'console-follow' })).toBeUndefined()

    // The scrollbar: a click near its top jumps to the oldest output, which stops following; Follow Output comes back
    await pane.resize({ columns: 1, rows: 4, in: 'console-scrollbar' })
    await pane.pointer({ type: 'down', x: 0, y: 0, button: 'left', in: 'console-scrollbar' })
    expect(await pane.find({ type: 'Button', key: 'console-follow' })).toBeDefined()
    await pane.press({ key: 'console-follow' })
    expect(await pane.find({ type: 'Button', key: 'console-follow' })).toBeUndefined()

    // The same pane minimized to a widget: what runs, at a glance
    await pane.unmount()
    const widget = await $.ui.mount(PANE(surface, 'widget'))
    expect(await widget.find({ type: 'Text', text: /Fabric Server/ })).toBeDefined()
    await widget.unmount()

    const again = await $.ui.mount(PANE(surface))
    await again.press({ key: 'stop' })
    await clock.advance(1_000)
    expect(state.signals).toEqual(['SIGINT'])
    // Ended, the controls at the top are a Run button again
    expect(await again.find({ type: 'Button', key: 'run' })).toBeDefined()
    expect(await again.find({ type: 'Button', key: 'stop' })).toBeUndefined()

    await again.unmount()
    await band.unmount()
  })
}

// A new session draws the band before the project has been read: the button must be there from that first drawing on
test('the button shows from the first drawing of a new session', async ($, on) => {
  const state = { release: () => {}, signals: [] as string[], sent: [] as string[], opened: [] as string[], root: ROOT }
  const clock = fakeEngine(on, state)
  const early = await $.ui.mount(BAND('desktop'))
  expect(await early.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()

  // Pressed before the session started, the sidebar opens at once
  await early.press({ key: 'open-workbench' })
  expect(state.opened).toEqual(['java-workbench'])

  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount(BAND('desktop'))
  expect(await band.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()
  await clock.advance(1_000)
  expect(await band.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()
  expect(await early.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()

  // The sidebar opened early shows the project once it has been read
  const pane = await $.ui.mount(PANE('desktop'))
  await clock.advance(6_000)
  expect(await pane.find({ type: 'Button', key: `ws:${OLD}` })).toBeDefined()

  await pane.unmount()
  await early.unmount()
  await band.unmount()
})

test('outside Java projects the button opens a sidebar without project data', async ($, on) => {
  const state = { release: () => {}, signals: [] as string[], sent: [] as string[], opened: [] as string[], root: '/work/notes' }
  const clock = fakeEngine(on, state)
  await $.session.start({ cwd: '/work/notes', surface: 'desktop', isInteractive: true })
  await clock.advance(1_000)

  const band = await $.ui.mount(BAND('desktop'))
  expect(await band.find({ type: 'Button', key: 'open-workbench' })).toBeDefined()
  await band.press({ key: 'open-workbench' })
  expect(state.opened).toEqual(['java-workbench'])
  const pane = await $.ui.mount(PANE('desktop'))
  expect(await pane.find({ type: 'Button', key: 'tab:run' })).toBeUndefined()

  await pane.unmount()
  await band.unmount()
})

// The desktop app starts spare engines in a neutral folder and moves one into a new session's folder after session.start
for (const way of ['SessionStart', 'tick'] as const) {
  test(`a spare engine reads the project once it moved into the session's folder (${way})`, async ($, on) => {
    const state = { release: () => {}, signals: [] as string[], sent: [] as string[], opened: [] as string[], root: '/spare' }
    const clock = fakeEngine(on, state)
    await $.session.start({ cwd: '/spare', surface: 'desktop', isInteractive: true })
    await clock.advance(1_000)
    const pane = await $.ui.mount(PANE('desktop'))
    expect(await pane.find({ type: 'Button', key: 'tab:run' })).toBeUndefined()

    state.root = ROOT
    if (way === 'SessionStart') {
      await $.classic.SessionStart({ source: 'startup', cwd: ROOT })
      await clock.advance(1_000)
    } else {
      await clock.advance(6_000)
    }
    expect(await pane.find({ type: 'Button', key: 'tab:run' })).toBeDefined()

    await pane.unmount()
  })
}
