import type { RenderElement } from 'claude-code'

import { findDrift } from '../detect'
import type { Loader, RepoState, Workspace } from '../model'
import { formatDuration, isLive } from '../runner'
import { formatBytes } from '../system'
import { type Ctx, hint, isExpanded, notice, plural, runState, sectionHeader, TONE_COLOR, type Tone, toggleExpanded } from './kit'

const LOADER_LABEL: Record<Loader, string> = { fabric: 'Fabric', quilt: 'Quilt', neoforge: 'NeoForge', forge: 'Forge' }

export function overviewTab(ctx: Ctx): RenderElement {
  const { Box } = ctx.ui
  const project = ctx.control.project!

  return (
    <Box flexDirection="column" gap={1}>
      {workspacesSection(ctx)}
      {driftSection(ctx)}
      {project.otherFolders.length > 0 && otherFoldersSection(ctx)}
      {memorySection(ctx)}
      {project.links.length > 0 && linksSection(ctx)}
    </Box>
  )
}

function workspacesSection(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Button } = ui
  const project = control.project!
  const build = control.build
  const isBuilding = build !== null && build.endedAt === undefined
  const canBuild = project.workspaces.some(workspace => workspace.buildTool === 'gradle')
  const agentRoot = project.kind === 'agent-root' ? control.repos.get(project.root) : undefined
  const controls = (
    <Box flexDirection="row" columnGap={1}>
      <Button key="detect" label={control.isDetecting ? 'Refreshing' : 'Refresh'} dimColor={control.isDetecting} onPress={() => void control.detect()} />
      {canBuild && (isBuilding ? <Button key="cancel-build" label="Cancel Build" onPress={() => void control.cancelBuild()} /> : <Button key="build-all" label={project.workspaces.length > 1 ? 'Build All' : 'Build'} onPress={() => void control.buildAll()} />)}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, project.kind === 'agent-root' ? `Workspaces · ${project.workspaces.length}` : 'Project', controls)}
      {buildSummary(ctx)}
      {project.workspaces.map(workspace => workspaceRow(ctx, workspace))}
      {agentRoot !== undefined && agentRootRow(ctx, agentRoot)}
    </Box>
  )
}

/** The progress of Build All, or how it ended. */
function buildSummary(ctx: Ctx): RenderElement | null {
  const { ui, control } = ctx
  const build = control.build
  if (build === null) {
    return null
  }
  const { Progress } = ui
  const sessions = build.order.map(path => control.runner.sessions.find(session => session.id === build.runs[path]))
  const failed = sessions.filter(session => session?.status === 'failed').length
  if (build.endedAt === undefined) {
    const current = control.project?.workspaces.find(workspace => workspace.path === build.order[build.current])

    return <Progress label={`Building ${current?.label ?? ''}`} value={Math.max(0, build.current)} max={build.order.length} valueText={`${Math.max(0, build.current) + 1} of ${build.order.length}`} />
  }
  const done = sessions.filter(session => session?.status === 'exited').length
  const duration = formatDuration(build.endedAt - build.startedAt)
  if (build.isCancelled) {
    return notice(ui, 'subtle', `Build cancelled after ${duration}: ${done} of ${build.order.length} built.`)
  }

  return failed === 0 ? notice(ui, 'success', `All ${plural(done, 'workspace')} built in ${duration}.`) : notice(ui, 'error', `${failed} of ${build.order.length} failed to build (${duration}). Open one to see its log.`)
}

function workspaceRow(ctx: Ctx, workspace: Workspace): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Text } = ui
  const id = `ws:${workspace.path}`
  const isOpen = isExpanded(view, id)
  const repo = control.repos.get(workspace.path)
  const loaders = workspace.loaders.map(loader => LOADER_LABEL[loader]).join(' · ') || (workspace.buildTool === 'none' ? 'Java' : workspace.buildTool === 'maven' ? 'Maven' : 'Gradle')
  const branch = repo?.branch !== null && repo?.branch !== undefined && !repo.branch.includes(workspace.label) ? repo.branch : null
  const status = buildStatus(ctx, workspace) ?? repoStatus(repo)

  return (
    <Box key={id} flexDirection="column">
      <Button key={id} plain onPress={() => void toggleExpanded(set, id)}>
        <Text dimColor>{isOpen ? '▾ ' : '▸ '}</Text>
        <Text weight="semibold">{workspace.label}</Text>
        <Text dimColor>{`  ${loaders}`}</Text>
        {branch !== null && <Text dimColor>{`  ${branch}`}</Text>}
        {status.map(part => (
          <Text color={TONE_COLOR[part.tone]}>{`  ${part.text}`}</Text>
        ))}
      </Button>
      {isOpen && workspaceDetails(ctx, workspace)}
    </Box>
  )
}

function workspaceDetails(ctx: Ctx, workspace: Workspace): RenderElement {
  const { ui, control } = ctx
  const { Box, Button, Text } = ui
  const facts = [
    workspace.mcVersion === undefined ? null : `Minecraft ${workspace.mcVersion}`,
    workspace.javaVersion === undefined ? null : `Java ${workspace.javaVersion}`,
    workspace.gradleVersion === undefined ? null : `Gradle ${workspace.gradleVersion}`,
    workspace.mod.version === undefined ? null : `${workspace.mod.id ?? 'Version'} ${workspace.mod.version}`,
  ].filter((fact): fact is string => fact !== null)
  const buildRun = control.build === null ? undefined : control.runner.sessions.find(session => session.id === control.build?.runs[workspace.path])
  const repo = control.repos.get(workspace.path)

  return (
    <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
      {facts.length > 0 && <Text dimColor>{facts.join(' · ')}</Text>}
      {workspace.modules.length > 0 && <Text dimColor>{`Modules: ${workspace.modules.join(', ')}`}</Text>}
      {repo?.branch !== null && repo?.branch !== undefined && <Text dimColor>{`Branch: ${repo.branch}${repo.upstream === null ? ' (not on the remote yet)' : ''}`}</Text>}
      <Text dimColor wrap="truncate-middle">
        {workspace.path}
      </Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} marginTop={1}>
        <Button key={`idea:${workspace.path}`} label="Open in IntelliJ" onPress={() => void control.openInIntelliJ(workspace.path)} />
        <Button key={`finder:${workspace.path}`} label="Show in Finder" onPress={() => void control.reveal(workspace.path)} />
        {workspace.buildTool === 'gradle' && <Button key={`jars:${workspace.path}`} label="Show Jars" onPress={() => void control.revealJars(workspace)} />}
        {buildRun !== undefined && <Button key={`buildlog:${workspace.path}`} label="Build Log" onPress={() => void ctx.set(view => ({ ...view, tab: 'run', activeRun: buildRun.id })).then(() => control.followOutput())} />}
      </Box>
    </Box>
  )
}

function agentRootRow(ctx: Ctx, repo: RepoState): RenderElement {
  const { Box, Text } = ctx.ui

  return (
    <Box key="agent-root" flexDirection="row" paddingLeft={2}>
      <Text weight="semibold">Agent Root</Text>
      {repo.branch !== null && <Text dimColor>{`  ${repo.branch}`}</Text>}
      {repoStatus(repo).map(part => (
        <Text color={TONE_COLOR[part.tone]}>{`  ${part.text}`}</Text>
      ))}
    </Box>
  )
}

/** A workspace's part in Build All, while one ran or runs. */
function buildStatus(ctx: Ctx, workspace: Workspace): { text: string; tone: Tone }[] | null {
  const build = ctx.control.build
  if (build === null || !build.order.includes(workspace.path)) {
    return null
  }
  const session = ctx.control.runner.sessions.find(one => one.id === build.runs[workspace.path])
  if (session === undefined) {
    return build.endedAt === undefined ? [{ text: 'queued', tone: 'subtle' }] : [{ text: 'not built', tone: 'subtle' }]
  }
  const state = runState(session)
  const duration = session.endedAt === undefined ? '' : ` ${formatDuration(session.endedAt - session.startedAt)}`

  return [{ text: isLive(session) ? `${state.glyph} building` : `${state.glyph} ${session.status === 'exited' ? 'built' : session.status === 'failed' ? 'failed' : 'cancelled'}${duration}`, tone: state.tone }]
}

/** A repository's changes and distance to its remote, in a few words. */
export function repoStatus(repo: RepoState | undefined): { text: string; tone: Tone }[] {
  if (repo === undefined) {
    return []
  }
  if (repo.error !== undefined) {
    return [{ text: 'no git', tone: 'subtle' }]
  }
  const parts: { text: string; tone: Tone }[] = []
  if (repo.files.length > 0) {
    parts.push({ text: `${repo.files.length} changed`, tone: 'warning' })
  }
  if (repo.ahead > 0) {
    parts.push({ text: `↑${repo.ahead}`, tone: 'accent' })
  }
  if (repo.behind > 0) {
    parts.push({ text: `↓${repo.behind}`, tone: 'info' })
  }

  return parts.length > 0 ? parts : [{ text: 'clean', tone: 'subtle' }]
}

function driftSection(ctx: Ctx): RenderElement | null {
  const { ui, control } = ctx
  const drift = findDrift(control.project!.workspaces)
  if (drift.length === 0) {
    return null
  }
  const { Box } = ui

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Version Drift')}
      {drift.map(one => notice(ui, 'warning', `${one.key}: ${one.values.map(value => `${value.value} in ${value.labels.length > 2 ? plural(value.labels.length, 'workspace') : value.labels.join(' and ')}`).join(', ')}`))}
    </Box>
  )
}

function otherFoldersSection(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Text } = ui
  const folders = control.project!.otherFolders

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Other Folders')}
      <Text dimColor>{folders.map(folder => folder.slice(folder.lastIndexOf('/') + 1)).join(', ')}</Text>
      {hint(ui, 'Added to this session, but not part of the project: left out of commits and builds.')}
    </Box>
  )
}

function memorySection(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Button, Text } = ui
  const daemons = control.daemons
  const daemonBytes = daemons.reduce((sum, daemon) => sum + daemon.rssBytes, 0)
  const programs = control.runner.sessions.filter(session => isLive(session) && session.memoryBytes !== undefined)
  const hasLive = control.runner.sessions.some(isLive)
  const stopButton =
    daemons.length > 0 ? (
      <Button key="stop-daemons" label={control.isStoppingDaemons ? 'Stopping Daemons' : 'Stop Daemons'} dimColor={hasLive || control.isStoppingDaemons} onPress={() => (hasLive || control.isStoppingDaemons ? undefined : void control.stopDaemons())} />
    ) : null

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Memory')}
      <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2}>
        <Text>
          {daemons.length === 0 ? <Text dimColor>No Gradle daemons running</Text> : `${plural(daemons.length, 'Gradle daemon')}: ${formatBytes(daemonBytes)}`}
          {daemons.length > 0 && <Text dimColor>{`  (${[...new Set(daemons.map(daemon => daemon.version ?? '?'))].join(', ')})`}</Text>}
        </Text>
        {stopButton}
      </Box>
      {programs.map(session => (
        <Text key={`mem:${session.id}`}>
          {`${session.title}`}
          <Text dimColor>{` · ${session.workspace.label}: `}</Text>
          {formatBytes(session.memoryBytes!)}
        </Text>
      ))}
      {daemons.length > 0 && hasLive && hint(ui, 'Stop the running games and builds first: stopping the daemons would end them too.')}
    </Box>
  )
}

function linksSection(ctx: Ctx): RenderElement {
  const { ui, control } = ctx
  const { Box, Link } = ui

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Links')}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {control.project!.links.map(link => (
          <Link href={link.url} label={link.label} />
        ))}
      </Box>
    </Box>
  )
}
