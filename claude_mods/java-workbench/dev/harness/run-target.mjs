// Runs one target of a workspace the way the sidebar does, then stops it: waits until the game is up (or the run
// ends), sends an optional console line, and checks that Stop leaves no process of the run behind.
// node --import ./loader.mjs run-target.mjs <workspace> <agent root prefix | -> "<target label>" [console line]
// A custom target's main class comes from MAIN (`MAIN=demo.App`, or `MAIN=':app|demo.App'` for a Gradle subproject).
import { makeEngine } from './engine.mjs'

const { Host } = await import('./out/hooks/host.js')
const { inspectWorkspace } = await import('./out/hooks/detect.js')
const { Runner, isLive } = await import('./out/hooks/runner.js')
const { snapshotProcesses } = await import('./out/hooks/system.js')
const [path, prefix, label, line] = process.argv.slice(2)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts)
const host = new Host(makeEngine({ pluginRoot: new URL('../..', import.meta.url).pathname, log: text => log('[engine]', text) }))
const workspace = await inspectWorkspace(host, path, prefix === '-' ? null : prefix)
const target = workspace?.targets.find(one => one.label === label)
if (target === undefined) {
  console.log('targets:', workspace?.targets.map(one => one.label))
  process.exit(1)
}
const runner = new Runner(host, () => {}, session => log(`[end] ${session.status} code=${session.exitCode} stage=${session.stage}`))
const session = await runner.start(workspace, target, 'run', process.env.MAIN === undefined ? {} : { mainClass: process.env.MAIN })
let last = ''
// A game is up once it says so; any other program gets five seconds of output
const limit = target.isGame ? 600_000 : 5_000
for (let waited = 0; waited < limit && isLive(session) && session.readyAfterMs === undefined; waited += 1000) {
  if (waited % 3000 === 0) runner.updatePrograms(await snapshotProcesses(host))
  const state = `${session.status}/${session.stage} tasks=${session.tasksDone} pid=${session.programPid ?? '-'}`
  if (state !== last) log((last = state))
  await sleep(1000)
}
if (isLive(session)) {
  if (line !== undefined) {
    await runner.send(session, line)
    await sleep(2000)
  }
  const pid = session.programPid
  await runner.stop(session)
  for (let waited = 0; waited < 30_000 && isLive(session); waited += 250) await sleep(250)
  log('program still running after Stop:', pid === undefined ? 'no program found' : (await snapshotProcesses(host)).some(one => one.pid === pid))
}
for (const entry of session.buffer.entries.slice(-15)) log(`  ${entry.kind} ${entry.level} ${entry.logger ?? ''} ${entry.text.slice(0, 140)}`)
process.exit(0)
