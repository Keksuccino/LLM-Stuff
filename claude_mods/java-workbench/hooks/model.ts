/** A Minecraft mod loader a Gradle module builds for. */
export type Loader = 'fabric' | 'neoforge' | 'forge' | 'quilt'

/** How a workspace is built. */
export type BuildTool = 'gradle' | 'maven' | 'none'

/** The mod a workspace builds, as its Gradle properties name it. */
export type ModInfo = { id?: string; name?: string; version?: string }

/** Something the Run tab can start in a workspace. */
export type RunTarget = {
  /** Stable within the workspace: what the view remembers. */
  id: string
  label: string
  /** Where the target came from, drawn dim beside it. */
  source: 'gradle' | 'intellij' | 'script' | 'custom'
  /** A dedicated server, a generic app: something that reads console input. */
  readsInput: boolean
  /** A Minecraft client or server, for the startup stages and memory. */
  isGame: boolean
  /** The command line, `{main}` standing for the custom main class. */
  argv: string[]
  /** Extra environment, over the login shell's. */
  env?: Record<string, string>
  /** The folder the game writes its logs to, for Open Log. */
  runDir?: string
}

/** One build root: a Gradle or Maven project, or a folder the sidebar only shows. */
export type Workspace = {
  path: string
  /** The folder's own name. */
  folder: string
  /** What the sidebar calls it: the Minecraft version in an agent root, else the folder name. */
  label: string
  buildTool: BuildTool
  hasWrapper: boolean
  isMinecraft: boolean
  mcVersion?: string
  /** The Java release the project builds for, when it says. */
  javaVersion?: number
  loaders: Loader[]
  /** Gradle subprojects, by name. */
  modules: string[]
  mod: ModInfo
  /** Selected Gradle properties, for the version drift check and the details row. */
  properties: Record<string, string>
  gradleVersion?: string
  targets: RunTarget[]
  /** Packages of the project's own code, for highlighting its stack frames and log lines. */
  ownPackages: string[]
}

/** The project the session works on. */
export type Project = {
  /** `agent-root`: an access point to several workspaces; `single`: the session's folder is the project. */
  kind: 'agent-root' | 'single'
  root: string
  name: string
  workspaces: Workspace[]
  /** Added folders that belong to something else (another mod's sources for reference, say). */
  otherFolders: string[]
  /** Links read from the project: its GitHub page, Modrinth and CurseForge pages. */
  links: { label: string; url: string }[]
}

/** A changed file, as `git status` names it. */
export type ChangedFile = { path: string; code: string }

/** A repository's state for the Changes and Overview tabs. */
export type RepoState = {
  path: string
  label: string
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  files: ChangedFile[]
  remoteUrl: string | null
  /** Set when git could not be read: not a repository, or git failed. */
  error?: string
}

/** One commit in the History tab. */
export type Commit = { hash: string; short: string; subject: string; author: string; time: number; refs: string }

/** A step's value, or the text that explains why it failed. */
export type Outcome<T> = { isOk: true; value: T } | { isOk: false; error: string }
