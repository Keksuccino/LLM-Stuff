import { baseName, type Host, mapLimited, parentOf, parseProperties } from './host'
import type { BuildTool, Loader, Project, Workspace } from './model'
import { discoverTargets } from './targets'

/** Gradle properties the sidebar keeps: the versions, for the details row and the drift check. */
const KEPT_PROPERTY = /(^|_)version$/

/**
 * Versions that differ between Minecraft versions on purpose (the game, Java, loaders, mappings, tools): left out of
 * the drift check, which looks for the mod's own version and its mod dependencies drifting apart.
 */
const PER_MC_PROPERTY = /^(minecraft|mc|java|fabric|fabric_loader|fabric_short|fabric_loom|fabric_api|neoforge|neoforge_loader|neogradle|moddev|forge|forge_loader|parchment|parchment_mc|mixin_extras|loom|gradle|quilt\w*|\w+_mc|\w+_minecraft)_version$/

/** Gradle plugin ids that mark a module as a mod for one loader. */
const LOADER_PLUGINS: readonly [RegExp, Loader][] = [
  [/['"]org\.quiltmc\.loom['"]/, 'quilt'],
  [/['"]fabric-loom['"]|['"]net\.fabricmc\.fabric-loom/, 'fabric'],
  [/['"]net\.neoforged\.(gradle|moddev)/, 'neoforge'],
  [/['"]net\.minecraftforge\.gradle['"]/, 'forge'],
]

const LOADER_ORDER: readonly Loader[] = ['fabric', 'quilt', 'neoforge', 'forge']

/** The Java release each Minecraft line needs, newest first, for projects that do not name one. */
const JAVA_BY_MC: readonly [RegExp, number][] = [
  [/^2\d\./, 25],
  [/^1\.2[01]\.([5-9]|\d\d)|^1\.21/, 21],
  [/^1\.(18|19|20)/, 17],
  [/^1\.17/, 16],
]

/** The desktop app's session files are many; the current one is among the most recently written. */
const MAX_SESSION_FILES = 60

/** Files that make a folder a Gradle build. */
const GRADLE_FILES: readonly string[] = ['settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts']

/**
 * A quick look at whether the session's folder is a Java project, so the band shows its button from its first drawing
 * on while the project is still being read: a build file or Java sources in the folder, or, for an agent root, in a
 * workspace next to it. Folders that only the session's added folders make a project are left to the full read.
 */
export async function looksLikeJavaProject(host: Host, cwd: string): Promise<boolean> {
  const isBuildRoot = async (path: string): Promise<boolean> => {
    const names = new Set((await host.list(path)).map(entry => entry.name))

    return GRADLE_FILES.some(name => names.has(name)) || names.has('pom.xml') || (await host.exists(`${path}/src/main/java`))
  }
  if (await isBuildRoot(cwd)) {
    return true
  }
  const prefix = agentRootPrefix(cwd)
  if (prefix === null) {
    return false
  }
  const found = await mapLimited(await findSiblingWorkspaces(host, cwd, prefix), isBuildRoot)

  return found.includes(true)
}

/**
 * Finds the project of a session: an agent root and the workspaces it gives access to, or a single Java project.
 * Null where the folder holds no Java project at all, so the sidebar stays hidden.
 */
export async function detectProject(host: Host, cwd: string, sessionId: string): Promise<Project | null> {
  const own = await inspectWorkspace(host, cwd, null)
  if (own !== null) {
    const name = own.mod.name ?? own.folder

    return { kind: 'single', root: cwd, name, workspaces: [own], otherFolders: [], links: await readLinks(host, cwd, [own]) }
  }
  const added = await readAddedFolders(host, cwd, sessionId)
  const prefix = agentRootPrefix(cwd)
  if (prefix === null && added.length === 0) {
    return null
  }
  const siblings = prefix === null ? [] : await findSiblingWorkspaces(host, cwd, prefix)
  const candidates = unique([...added, ...siblings])
  const rootRemote = await readRemote(host, cwd)
  const inspected = await mapLimited(candidates, path => inspectWorkspace(host, path, prefix))
  const workspaces: Workspace[] = []
  const otherFolders: string[] = []
  for (const [index, workspace] of inspected.entries()) {
    const path = candidates[index]!
    const isOurs = workspace !== null && ((prefix !== null && baseName(path).startsWith(`${prefix}-`)) || (rootRemote !== null && (await readRemote(host, path)) === rootRemote))
    if (isOurs && workspace !== null) {
      workspaces.push(workspace)
    } else if (added.includes(path)) {
      otherFolders.push(path)
    }
  }
  if (workspaces.length === 0) {
    return null
  }
  workspaces.sort(compareWorkspaces)

  return { kind: 'agent-root', root: cwd, name: workspaces.find(one => one.mod.name !== undefined)?.mod.name ?? titleCase(prefix ?? baseName(cwd)), workspaces, otherFolders, links: await readLinks(host, cwd, workspaces) }
}

/**
 * Reads one folder as a build root, or null where it is no Java project. `prefix` is the agent root's naming prefix:
 * a workspace there is labeled by its Minecraft version.
 */
export async function inspectWorkspace(host: Host, path: string, prefix: string | null): Promise<Workspace | null> {
  const entries = new Set((await host.list(path)).map(entry => entry.name))
  const buildTool: BuildTool = GRADLE_FILES.some(name => entries.has(name)) ? 'gradle' : entries.has('pom.xml') ? 'maven' : 'none'
  if (buildTool === 'none' && !(await host.exists(`${path}/src/main/java`))) {
    return null
  }
  const properties = parseProperties((await host.read(`${path}/gradle.properties`)) ?? '')
  const settings = (await host.read(`${path}/settings.gradle`)) ?? (await host.read(`${path}/settings.gradle.kts`)) ?? ''
  const modules = parseIncludes(settings)
  const rootBuild = (await host.read(`${path}/build.gradle`)) ?? (await host.read(`${path}/build.gradle.kts`)) ?? ''
  const loaders = await detectLoaders(host, path, modules, rootBuild)
  const mcVersion = properties.minecraft_version ?? properties.mc_version
  const isMinecraft = loaders.length > 0 || mcVersion !== undefined
  const folder = baseName(path)
  const versionSuffix = prefix !== null && folder.startsWith(`${prefix}-`) ? folder.slice(prefix.length + 1) : undefined
  const wrapper = parseProperties((await host.read(`${path}/gradle/wrapper/gradle-wrapper.properties`)) ?? '')
  const shown: Record<string, string> = {}
  for (const [key, value] of Object.entries(properties)) {
    if (KEPT_PROPERTY.test(key)) {
      shown[key] = value
    }
  }
  const workspace: Workspace = {
    path,
    folder,
    label: versionSuffix ?? (prefix !== null && mcVersion !== undefined ? mcVersion : folder),
    buildTool,
    hasWrapper: entries.has('gradlew'),
    isMinecraft,
    loaders,
    modules,
    mod: { id: properties.mod_id ?? properties.modid, name: properties.mod_name, version: properties.mod_version ?? properties.version },
    properties: shown,
    targets: [],
    ownPackages: await findOwnPackages(host, path, modules, properties),
  }
  if (mcVersion !== undefined) {
    workspace.mcVersion = mcVersion
  }
  const javaVersion = readJavaVersion(properties, rootBuild, mcVersion)
  if (javaVersion !== undefined) {
    workspace.javaVersion = javaVersion
  }
  const gradleVersion = /gradle-([\w.-]+?)-(bin|all)\.zip/.exec(wrapper.distributionUrl ?? '')?.[1]
  if (gradleVersion !== undefined) {
    workspace.gradleVersion = gradleVersion
  }
  workspace.targets = await discoverTargets(host, workspace)

  return workspace
}

/**
 * The folders the session was given besides its own, as the desktop app records them in its session file (the same
 * file the app keeps per session under `claude-code-sessions/<org>/<account>/local_<id>.json`). Empty in a terminal.
 */
export async function readAddedFolders(host: Host, cwd: string, sessionId: string): Promise<string[]> {
  const home = (await host.engine.home()) ?? ''
  const root = `${home}/Library/Application Support/Claude/claude-code-sessions`
  const files: { path: string; mtimeMs: number }[] = []
  for (const org of await listDirectories(host, root)) {
    for (const account of await listDirectories(host, `${root}/${org}`)) {
      for (const entry of await host.list(`${root}/${org}/${account}`)) {
        if (entry.kind === 'file' && entry.name.startsWith('local_') && entry.name.endsWith('.json')) {
          files.push({ path: `${root}/${org}/${account}/${entry.name}`, mtimeMs: entry.mtimeMs })
        }
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let sameFolder: string[] | null = null
  for (const file of files.slice(0, MAX_SESSION_FILES)) {
    const session = parseSessionFile((await host.read(file.path)) ?? '')
    if (session === null) {
      continue
    }
    if (session.ids.includes(sessionId)) {
      return session.folders.filter(folder => folder !== cwd)
    }
    // A session the app resumed may run under a new CLI id the app has not written yet: the newest one in this folder stands in
    if (sameFolder === null && session.cwd === cwd) {
      sameFolder = session.folders.filter(folder => folder !== cwd)
    }
  }

  return sameFolder ?? []
}

function parseSessionFile(text: string): { ids: string[]; cwd: string; folders: string[] } | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const session = raw as Record<string, unknown>
  const folders: string[] = []
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.startsWith('/')) {
      folders.push(value.replace(/\/+$/, ''))
    }
  }
  for (const key of ['requestedAdditionalFolders', 'startAddedFolders'] as const) {
    for (const item of Array.isArray(session[key]) ? (session[key] as unknown[]) : []) {
      add(typeof item === 'object' && item !== null ? (item as { path?: unknown }).path : undefined)
    }
  }
  for (const item of Array.isArray(session.startListedFolders) ? session.startListedFolders : []) {
    add(item)
  }
  for (const update of Array.isArray(session.sessionPermissionUpdates) ? session.sessionPermissionUpdates : []) {
    const directories = typeof update === 'object' && update !== null && (update as { type?: unknown }).type === 'addDirectories' ? (update as { directories?: unknown }).directories : undefined
    for (const directory of Array.isArray(directories) ? directories : []) {
      add(directory)
    }
  }
  const ids = [session.cliSessionId, session.lastAssistantCliSessionId].filter((id): id is string => typeof id === 'string')

  return { ids, cwd: typeof session.cwd === 'string' ? session.cwd : '', folders: unique(folders) }
}

/** The naming prefix of an agent root (`drippy` for `drippy_agent_root`), or null where the folder is none. */
function agentRootPrefix(cwd: string): string | null {
  const match = /^(.+)_agent_root$/.exec(baseName(cwd))

  return match === null ? null : match[1]!
}

/** The folders next to an agent root named `<prefix>-<version>`: its workspaces when the session lists none. */
async function findSiblingWorkspaces(host: Host, cwd: string, prefix: string): Promise<string[]> {
  const parent = parentOf(cwd)

  return (await host.list(parent)).filter(entry => entry.kind === 'dir' && entry.name.startsWith(`${prefix}-`) && /\d/.test(entry.name.slice(prefix.length + 1))).map(entry => `${parent}/${entry.name}`)
}

async function listDirectories(host: Host, path: string): Promise<string[]> {
  return (await host.list(path)).filter(entry => entry.kind === 'dir').map(entry => entry.name)
}

/** The `origin` remote, else the first one, normalized so SSH and HTTPS spellings of one repository match. */
export async function readRemote(host: Host, path: string): Promise<string | null> {
  const result = await host.run(['git', '-C', path, 'remote', 'get-url', 'origin'])
  const url = result.exitCode === 0 ? result.stdout.trim() : ''

  return url === '' ? null : normalizeRemote(url)
}

/** A remote as `host/owner/repo`, whatever its spelling. */
export function normalizeRemote(url: string): string {
  return url
    .replace(/^[a-z+]+:\/\/(?:[^@/]*@)?/i, '')
    .replace(/^[^@/]+@([^:/]+):/, '$1/')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function parseIncludes(settings: string): string[] {
  const modules: string[] = []
  for (const match of settings.matchAll(/^\s*include\s*\(?([^)\n]*)\)?/gm)) {
    for (const name of match[1]!.matchAll(/['"]:?([\w.-]+)['"]/g)) {
      modules.push(name[1]!)
    }
  }

  return unique(modules)
}

async function detectLoaders(host: Host, path: string, modules: readonly string[], rootBuild: string): Promise<Loader[]> {
  const found = new Set<Loader>()
  for (const module of modules) {
    if ((LOADER_ORDER as readonly string[]).includes(module)) {
      found.add(module as Loader)
    }
  }
  if (found.size === 0) {
    for (const [pattern, loader] of LOADER_PLUGINS) {
      if (pattern.test(rootBuild)) {
        found.add(loader)
      }
    }
    const resources = `${path}/src/main/resources`
    if (await host.exists(`${resources}/fabric.mod.json`)) {
      found.add('fabric')
    }
    if (await host.exists(`${resources}/META-INF/neoforge.mods.toml`)) {
      found.add('neoforge')
    } else if (await host.exists(`${resources}/META-INF/mods.toml`)) {
      found.add(/neoforged/.test(rootBuild) ? 'neoforge' : 'forge')
    }
  }

  return LOADER_ORDER.filter(loader => found.has(loader))
}

function readJavaVersion(properties: Record<string, string>, rootBuild: string, mcVersion: string | undefined): number | undefined {
  const named = properties.java_version ?? /JavaLanguageVersion\.of\((\d+)\)/.exec(rootBuild)?.[1] ?? /JavaVersion\.VERSION_(\d+)/.exec(rootBuild)?.[1] ?? /(?:source|target)Compatibility\s*=\s*['"]?(\d+)/.exec(rootBuild)?.[1]
  if (named !== undefined && /^\d+$/.test(named)) {
    return Number(named)
  }
  if (mcVersion !== undefined) {
    return JAVA_BY_MC.find(([pattern]) => pattern.test(mcVersion))?.[1]
  }

  return undefined
}

/**
 * The packages of the project's own code: its Gradle group, else the package its sources share, found by walking
 * down `src/main/java` while each folder holds a single one.
 */
async function findOwnPackages(host: Host, path: string, modules: readonly string[], properties: Record<string, string>): Promise<string[]> {
  const group = properties.group ?? properties.maven_group
  if (group !== undefined && group.includes('.')) {
    return [group]
  }
  const roots = [`${path}/src/main/java`, ...modules.map(module => `${path}/${module}/src/main/java`)]
  for (const root of roots) {
    const parts: string[] = []
    let folder = root
    for (let depth = 0; depth < 4; depth++) {
      const dirs = (await host.list(folder)).filter(entry => entry.kind === 'dir')
      if (dirs.length !== 1) {
        break
      }
      parts.push(dirs[0]!.name)
      folder = `${folder}/${dirs[0]!.name}`
    }
    if (parts.length >= 2) {
      return [parts.join('.')]
    }
  }

  return []
}

/** The GitHub page of the project, and its Modrinth and CurseForge pages where an upload config names them. */
async function readLinks(host: Host, root: string, workspaces: readonly Workspace[]): Promise<{ label: string; url: string }[]> {
  const links: { label: string; url: string }[] = []
  const remote = (await readRemote(host, root)) ?? (workspaces[0] === undefined ? null : await readRemote(host, workspaces[0].path))
  if (remote !== null && remote.startsWith('github.com/')) {
    links.push({ label: 'GitHub', url: `https://${remote}` })
  }
  for (const workspace of workspaces) {
    const config = await host.read(`${workspace.path}/mod_upload_config.json`)
    if (config === undefined) {
      continue
    }
    try {
      const parsed = JSON.parse(config) as { projects?: Record<string, { modrinth_project_id?: unknown; curseforge_project_id?: unknown }> }
      const project = Object.values(parsed.projects ?? {})[0]
      if (typeof project?.modrinth_project_id === 'string') {
        links.push({ label: 'Modrinth', url: `https://modrinth.com/project/${project.modrinth_project_id}` })
      }
      if (typeof project?.curseforge_project_id === 'string' || typeof project?.curseforge_project_id === 'number') {
        links.push({ label: 'CurseForge', url: `https://www.curseforge.com/projects/${project.curseforge_project_id}` })
      }
    } catch {
      // An unreadable upload config only costs the two links
    }
    break
  }

  return links
}

/** Workspaces by Minecraft version, oldest first, then by name. */
function compareWorkspaces(a: Workspace, b: Workspace): number {
  return compareVersions(a.mcVersion ?? a.label, b.mcVersion ?? b.label) || a.folder.localeCompare(b.folder)
}

/** A version property whose value differs between workspaces, with the workspaces per value. */
export type Drift = { key: string; values: { value: string; labels: string[] }[] }

/** The mod's own version and its dependencies' versions where workspaces disagree; per-Minecraft versions are left out. */
export function findDrift(workspaces: readonly Workspace[]): Drift[] {
  if (workspaces.length < 2) {
    return []
  }
  const all = new Set(workspaces.flatMap(workspace => Object.keys(workspace.properties)))
  // A dependency with a Minecraft version property of its own (`fer_version` beside `fer_mc_version`) is per-version on purpose
  const perMc = (key: string): boolean => PER_MC_PROPERTY.test(key) || all.has(key.replace(/_version$/, '_mc_version')) || all.has(key.replace(/_version$/, '_minecraft_version'))
  const keys = new Set([...all].filter(key => !perMc(key) && key !== 'version'))
  const drift: Drift[] = []
  for (const key of [...keys].sort((a, b) => (a === 'mod_version' ? -1 : b === 'mod_version' ? 1 : a.localeCompare(b)))) {
    const byValue = new Map<string, string[]>()
    for (const workspace of workspaces) {
      const value = workspace.properties[key]
      if (value !== undefined) {
        byValue.set(value, [...(byValue.get(value) ?? []), workspace.label])
      }
    }
    if (byValue.size > 1) {
      drift.push({ key, values: [...byValue.entries()].map(([value, labels]) => ({ value, labels })).sort((a, b) => b.labels.length - a.labels.length) })
    }
  }

  return drift
}

/** Compares dotted versions numerically (`1.21.11` after `1.21.1`, `26.1.2` after `1.21.11`). */
export function compareVersions(a: string, b: string): number {
  const left = a.split(/[.-]/)
  const right = b.split(/[.-]/)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index] ?? ''
    const y = right[index] ?? ''
    const difference = /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x.localeCompare(y)
    if (difference !== 0) {
      return difference
    }
  }

  return 0
}

function titleCase(text: string): string {
  return text.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)]
}
