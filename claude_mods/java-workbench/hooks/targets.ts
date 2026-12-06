import type { Host } from './host'
import type { Loader, RunTarget, Workspace } from './model'

/** Stands for the main class a custom run starts, in a target's command line. */
export const MAIN_TOKEN = '{main}'

/** Stands for the Gradle project that holds the custom main class (`:app`), in a target's command line. */
export const PROJECT_TOKEN = '{project}'

/** The init script that adds a `workbenchRun` task for a custom main class; shipped with the mod. */
export const INIT_SCRIPT = 'gradle/run-main.init.gradle'

const LOADER_NAMES: Record<Loader, string> = { fabric: 'Fabric', quilt: 'Quilt', neoforge: 'NeoForge', forge: 'Forge' }

/** Loom defines these runs unless the build replaces them. */
const LOOM_DEFAULT_RUNS = ['client', 'server']

/** Files of the main classes search: past this many the search stops, so a huge tree cannot stall the tab. */
const MAX_MAIN_CLASSES = 200

/**
 * Everything the Run tab can start in a workspace: each loader's Gradle runs, the Gradle run configs saved in
 * IntelliJ, the shell scripts at the project's top, and a custom main class for plain Java projects.
 */
export async function discoverTargets(host: Host, workspace: Workspace): Promise<RunTarget[]> {
  const targets: RunTarget[] = []
  if (workspace.buildTool === 'gradle') {
    const gradle = gradleCommand(workspace)
    const loaderModules = workspace.loaders.length > 0 && workspace.modules.some(module => (workspace.loaders as string[]).includes(module))
    if (loaderModules) {
      for (const loader of workspace.loaders) {
        const build = (await host.read(`${workspace.path}/${loader}/build.gradle`)) ?? (await host.read(`${workspace.path}/${loader}/build.gradle.kts`)) ?? ''
        targets.push(...(await loaderRuns(host, workspace, loader, `:${loader}:`, build, gradle)))
      }
    } else if (workspace.loaders.length > 0) {
      const build = (await host.read(`${workspace.path}/build.gradle`)) ?? (await host.read(`${workspace.path}/build.gradle.kts`)) ?? ''
      targets.push(...(await loaderRuns(host, workspace, workspace.loaders[0]!, '', build, gradle)))
    } else {
      const build = (await host.read(`${workspace.path}/build.gradle`)) ?? (await host.read(`${workspace.path}/build.gradle.kts`)) ?? ''
      if (/\bapplication\b|mainClass/.test(build)) {
        targets.push({ id: 'gradle:run', label: 'Run', source: 'gradle', readsInput: true, isGame: false, argv: [...gradle, 'run'] })
      }
      targets.push({ id: 'custom:gradle', label: 'Main Class', source: 'custom', readsInput: true, isGame: false, argv: [...gradle, '-I', INIT_SCRIPT, `-PworkbenchMain=${MAIN_TOKEN}`, `-PworkbenchProject=${PROJECT_TOKEN}`, `${PROJECT_TOKEN}:workbenchRun`] })
    }
    targets.push(...(await intellijGradleConfigs(host, workspace, gradle, targets)))
  } else if (workspace.buildTool === 'maven') {
    const maven = (await host.exists(`${workspace.path}/mvnw`)) ? ['/bin/sh', `${workspace.path}/mvnw`] : ['mvn']
    targets.push({ id: 'custom:maven', label: 'Main Class', source: 'custom', readsInput: true, isGame: false, argv: [...maven, '-q', 'compile', 'exec:java', `-Dexec.mainClass=${MAIN_TOKEN}`] })
  } else {
    // No build tool: compile the sources into the build folder and start the class from there
    const script = `mkdir -p build/workbench && javac -d build/workbench $(find src/main/java -name '*.java') && exec java -cp build/workbench:src/main/resources "$1"`
    targets.push({ id: 'custom:javac', label: 'Main Class', source: 'custom', readsInput: true, isGame: false, argv: ['/bin/sh', '-c', script, 'workbench', MAIN_TOKEN] })
  }
  targets.push(...(await scriptTargets(host, workspace)))

  return dedupe(targets)
}

/** The Gradle wrapper, or a `gradle` on the PATH; plain console output, which the console parses line by line. */
export function gradleCommand(workspace: Workspace): string[] {
  return [...(workspace.hasWrapper ? ['/bin/sh', `${workspace.path}/gradlew`] : ['gradle']), '--console=plain']
}

/**
 * A loader module's runs, read from its `runs { }` block where it has one: ForgeGradle's `taskName` rename (`Client`)
 * included. Loom's default client and server are always there.
 */
async function loaderRuns(host: Host, workspace: Workspace, loader: Loader, taskPrefix: string, build: string, gradle: string[]): Promise<RunTarget[]> {
  const runs = parseRunsBlock(build)
  if (loader === 'fabric' || loader === 'quilt') {
    for (const name of LOOM_DEFAULT_RUNS) {
      if (!runs.some(run => run.name === name)) {
        runs.unshift({ name, taskName: undefined })
      }
    }
  } else if (runs.length === 0) {
    runs.push({ name: 'client', taskName: undefined }, { name: 'server', taskName: undefined })
  }
  const module = taskPrefix === '' ? '' : taskPrefix.slice(1, -1)
  const targets: RunTarget[] = []
  for (const run of runs) {
    const task = run.taskName ?? `run${run.name.charAt(0).toUpperCase()}${run.name.slice(1)}`
    const kind = runKind(run.name)
    const target: RunTarget = {
      id: `gradle:${taskPrefix}${task}`,
      label: `${LOADER_NAMES[loader]} ${runLabel(run.name)}`,
      source: 'gradle',
      readsInput: kind === 'server',
      isGame: kind !== 'data',
      argv: [...gradle, `${taskPrefix}${task}`],
    }
    const runDir = await findRunDir(host, workspace.path, module, kind)
    if (runDir !== undefined) {
      target.runDir = runDir
    }
    targets.push(target)
  }

  return targets
}

/** The named runs of a `runs { }` block and their `taskName`, read by matching braces. */
export function parseRunsBlock(build: string): { name: string; taskName: string | undefined }[] {
  const start = /\bruns\s*\{/.exec(build)
  if (start === null) {
    return []
  }
  const runs: { name: string; taskName: string | undefined }[] = []
  // Sticky patterns, tried where a word starts: `client {`, `register('client') {`, `taskName 'Client'`
  const opener = /(?:register\s*\(\s*['"])?([A-Za-z]\w*)(?:['"]\s*\))?\s*\{/y
  const rename = /taskName\s*[=(]?\s*['"](\w+)['"]/y
  let depth = 1
  let index = start.index + start[0].length
  let current: { name: string; taskName: string | undefined; depth: number } | null = null
  while (index < build.length && depth > 0) {
    const char = build[index]!
    const isWordStart = /[A-Za-z]/.test(char) && !/[\w.]/.test(build[index - 1] ?? ' ')
    if (isWordStart && depth === 1) {
      opener.lastIndex = index
      const match = opener.exec(build)
      // `configureEach { }` and `all { }` set every run up: a block, but no run of its own
      if (match !== null && match[1] !== 'configureEach' && match[1] !== 'all') {
        current = { name: match[1]!, taskName: undefined, depth: depth + 1 }
        depth++
        index = opener.lastIndex

        continue
      }
    } else if (isWordStart && current !== null && char === 't') {
      rename.lastIndex = index
      const match = rename.exec(build)
      if (match !== null) {
        current.taskName = match[1]
        index = rename.lastIndex

        continue
      }
    }
    if (char === '{') {
      depth++
    } else if (char === '}') {
      if (current !== null && depth === current.depth) {
        runs.push({ name: current.name, taskName: current.taskName })
        current = null
      }
      depth--
    }
    index++
  }

  return runs
}

function runKind(name: string): 'client' | 'server' | 'data' | 'other' {
  const lower = name.toLowerCase()
  if (lower.includes('data')) {
    return 'data'
  }
  if (lower.includes('server') || lower.includes('gametest')) {
    return 'server'
  }

  return lower.includes('client') ? 'client' : 'other'
}

function runLabel(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, letter => letter.toUpperCase()).replace(/^Game Test/, 'GameTest')
}

/** Where a run writes its game files: the folders the build scripts of these projects use, newest layout first. */
async function findRunDir(host: Host, root: string, module: string, kind: 'client' | 'server' | 'data' | 'other'): Promise<string | undefined> {
  const names = kind === 'server' ? ['run_server', 'run/server', 'runs/server', 'run'] : ['run_client', 'run/client', 'runs/client', 'run']
  const bases = module === '' ? [root] : [`${root}/${module}`, root]
  for (const base of bases) {
    for (const name of names) {
      if (await host.exists(`${base}/${name}/logs`)) {
        return `${base}/${name}`
      }
    }
  }

  return undefined
}

/**
 * The Gradle run configs a person saved in IntelliJ: shared ones under `.idea/runConfigurations` and `.run`, and the
 * permanent ones in `workspace.xml`. Application configs need IntelliJ's own build, so only Gradle ones are listed;
 * a config that runs a task already listed is left out.
 */
async function intellijGradleConfigs(host: Host, workspace: Workspace, gradle: string[], existing: readonly RunTarget[]): Promise<RunTarget[]> {
  const xmls: string[] = []
  for (const folder of [`${workspace.path}/.idea/runConfigurations`, `${workspace.path}/.run`]) {
    for (const entry of await host.list(folder)) {
      if (entry.kind === 'file' && entry.name.endsWith('.xml')) {
        xmls.push((await host.read(`${folder}/${entry.name}`)) ?? '')
      }
    }
  }
  const runManager = /<component name="RunManager"[\s\S]*?<\/component>/.exec((await host.read(`${workspace.path}/.idea/workspace.xml`)) ?? '')
  if (runManager !== null) {
    xmls.push(runManager[0])
  }
  const knownTasks = new Set(existing.map(target => target.argv[target.argv.length - 1]))
  const targets: RunTarget[] = []
  for (const xml of xmls) {
    for (const config of xml.matchAll(/<configuration\b([^>]*)>([\s\S]*?)<\/configuration>/g)) {
      const attributes = config[1]!
      if (!/type="GradleRunConfiguration"/.test(attributes) || /temporary="true"/.test(attributes)) {
        continue
      }
      const name = decodeXml(/name="([^"]*)"/.exec(attributes)?.[1] ?? '')
      const tasks = [...config[2]!.matchAll(/<option value="([^"]+)"\s*\/>/g)].map(match => decodeXml(match[1]!))
      const script = decodeXml(/name="scriptParameters" value="([^"]*)"/.exec(config[2]!)?.[1] ?? '')
      if (name === '' || tasks.length === 0 || (tasks.length === 1 && knownTasks.has(tasks[0]!))) {
        continue
      }
      targets.push({ id: `intellij:${name}`, label: name, source: 'intellij', readsInput: false, isGame: tasks.some(task => /run|client|server/i.test(task)), argv: [...gradle, ...tasks, ...splitArguments(script)] })
    }
  }

  return targets
}

/**
 * The shell scripts at the project's top. A script that takes a loader as its first argument (`$1` beside the
 * loaders' names) gets one target per loader.
 */
async function scriptTargets(host: Host, workspace: Workspace): Promise<RunTarget[]> {
  const targets: RunTarget[] = []
  for (const entry of await host.list(workspace.path)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.sh')) {
      continue
    }
    const path = `${workspace.path}/${entry.name}`
    const text = (await host.read(path)) ?? ''
    const takesLoader = /\$\{?1/.test(text) ? workspace.loaders.filter(loader => text.includes(loader)) : []
    const variants: (Loader | null)[] = takesLoader.length > 0 ? takesLoader : [null]
    for (const loader of variants) {
      const label = loader === null ? entry.name : `${entry.name} ${loader}`
      targets.push({ id: `script:${label}`, label, source: 'script', readsInput: false, isGame: loader !== null, argv: ['/bin/sh', path, ...(loader === null ? [] : [loader])] })
    }
  }

  return targets
}

/**
 * The classes with a `main` method, as `project|class` (`project` the Gradle path, `:` for the root), for the custom
 * main class picker. One `grep` over the sources.
 */
export async function findMainClasses(host: Host, workspace: Workspace): Promise<string[]> {
  const result = await host.run(['/usr/bin/grep', '-rlE', '--include=*.java', 'static\\s+void\\s+main\\s*\\(', '.'], { cwd: workspace.path, timeoutMs: 15_000 })
  const classes: string[] = []
  for (const line of result.stdout.split('\n')) {
    const file = line.replace(/^\.\//, '').trim()
    const match = /^(?:(.+?)\/)?src\/main\/java\/(.+)\.java$/.exec(file)
    if (match === null || file.includes('/build/')) {
      continue
    }
    const project = match[1] === undefined ? ':' : `:${match[1].replaceAll('/', ':')}`
    classes.push(`${project}|${match[2]!.replaceAll('/', '.')}`)
    if (classes.length >= MAX_MAIN_CLASSES) {
      break
    }
  }

  return classes.sort()
}

/** Splits IntelliJ's script parameters into arguments, keeping quoted parts together. */
function splitArguments(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(match => match[1] ?? match[2] ?? match[3]!)
}

function decodeXml(text: string): string {
  return text.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

function dedupe(targets: readonly RunTarget[]): RunTarget[] {
  const seen = new Set<string>()

  return targets.filter(target => !seen.has(target.id) && (seen.add(target.id), true))
}
