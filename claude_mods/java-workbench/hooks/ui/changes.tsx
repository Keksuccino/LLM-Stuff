import type { RenderElement } from 'claude-code'

import type { IssueKind } from '../../types'
import { type CommitStep, issueFooter } from '../controller'
import type { RepoState } from '../model'
import { type Ctx, hint, isExpanded, notice, plural, sectionHeader, TONE_COLOR, type Tone, toggleExpanded } from './kit'

/** Files listed per repository before the rest are counted. */
const FILES_SHOWN = 12

const CODE_TONE: Record<string, Tone> = { M: 'warning', A: 'success', D: 'error', R: 'info', C: 'info', U: 'error', '?': 'success' }

const CODE_LABEL: Record<string, string> = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', U: 'U', '?': 'N' }

export function changesTab(ctx: Ctx): RenderElement {
  const { ui, control, view } = ctx
  const { Box, Button } = ui
  const entries = control.repoEntries()
  const repos = entries.map(entry => control.repos.get(entry.path)).filter((repo): repo is RepoState => repo !== undefined && repo.error === undefined)
  const changed = repos.filter(repo => repo.files.length > 0)
  const selected = control.selectedRepos(view)
  const unchanged = repos.filter(repo => repo.files.length === 0)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        {sectionHeader(ui, changed.length === 0 ? 'Changes' : `Changes · ${plural(changed.length, 'repository', 'repositories')}`, <Button key="refresh-status" label="Refresh" onPress={() => void control.fetchRemotes(true)} />)}
        {repos.length === 0 && hint(ui, 'Reading the repositories')}
        {repos.length > 0 && changed.length === 0 && hint(ui, 'Nothing to commit. Everything is committed.')}
        {changed.map(repo => changedRow(ctx, repo, selected.includes(repo)))}
      </Box>
      {unchanged.length > 0 && syncSection(ctx, unchanged)}
      {changed.length > 0 && messageSection(ctx, selected)}
      {resultsSection(ctx)}
    </Box>
  )
}

/** A repository with changes: its pick, its branch and distance to the remote, its files when opened. */
function changedRow(ctx: Ctx, repo: RepoState, isPicked: boolean): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Text } = ui
  const id = `files:${repo.path}`
  const isOpen = isExpanded(view, id)
  const step = control.flow.steps[repo.path]

  return (
    <Box key={id} flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
        <Button key={`pick:${repo.path}`} plain onPress={() => void control.toggleRepo(repo.path)}>
          <Text color={isPicked ? 'claude' : undefined} dimColor={!isPicked}>{isPicked ? '☑ ' : '☐ '}</Text>
          <Text weight="semibold" dimColor={!isPicked}>{repo.label}</Text>
          {repo.branch !== null && <Text dimColor>{`  ${repo.branch}`}</Text>}
          {repo.ahead > 0 && <Text color="claude">{`  ↑${repo.ahead}`}</Text>}
          {repo.behind > 0 && <Text color="suggestion">{`  ↓${repo.behind}`}</Text>}
        </Button>
        <Button key={id} plain dimColor onPress={() => void toggleExpanded(set, id)}>
          {`${plural(repo.files.length, 'file')} ${isOpen ? '▾' : '▸'}`}
        </Button>
      </Box>
      {step !== undefined && stepLine(ctx, step)}
      {repo.behind > 0 && notice(ui, 'info', `${plural(repo.behind, 'commit')} on the remote you don't have yet. Pull before pushing.`, <Button key={`pull:${repo.path}`} label="Pull" onPress={() => void control.pullRepo(repo.path)} />)}
      {isOpen && (
        <Box flexDirection="column" paddingLeft={2}>
          {repo.files.slice(0, FILES_SHOWN).map(file => (
            <Text key={`file:${repo.path}:${file.path}`} mono wrap="truncate-start">
              <Text color={TONE_COLOR[CODE_TONE[file.code] ?? 'subtle']}>{`${CODE_LABEL[file.code] ?? file.code} `}</Text>
              {file.path}
            </Text>
          ))}
          {repo.files.length > FILES_SHOWN && <Text dimColor>{`and ${repo.files.length - FILES_SHOWN} more`}</Text>}
        </Box>
      )}
    </Box>
  )
}

/** Repositories without changes that still need a push or a pull, and how many are up to date. */
function syncSection(ctx: Ctx, repos: readonly RepoState[]): RenderElement | null {
  const { ui, control } = ctx
  const { Box, Button, Text } = ui
  const pending = repos.filter(repo => repo.ahead > 0 || repo.behind > 0)
  const upToDate = repos.filter(repo => repo.ahead === 0 && repo.behind === 0)

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Up to Date')}
      {pending.map(repo => {
        const step = control.flow.steps[repo.path]

        return (
          <Box key={`sync:${repo.path}`} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
              <Text>
                <Text weight="semibold">{repo.label}</Text>
                {repo.ahead > 0 && <Text color="claude">{`  ↑${repo.ahead} to push`}</Text>}
                {repo.behind > 0 && <Text color="suggestion">{`  ↓${repo.behind} to pull`}</Text>}
              </Text>
              <Box flexDirection="row" columnGap={1}>
                {repo.behind > 0 && <Button key={`pull:${repo.path}`} label="Pull" onPress={() => void control.pullRepo(repo.path)} />}
                {repo.ahead > 0 && repo.behind === 0 && <Button key={`push:${repo.path}`} label="Push" onPress={() => void control.pushOnly(repo.path)} />}
              </Box>
            </Box>
            {step !== undefined && stepLine(ctx, step)}
          </Box>
        )
      })}
      {upToDate.length > 0 && <Text dimColor>{`${upToDate.map(repo => repo.label).join(', ')}: nothing to commit or push`}</Text>}
    </Box>
  )
}

/** The commit message fields, the issue footer and the commit buttons. */
function messageSection(ctx: Ctx, selected: readonly RepoState[]): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Input, Select, Text } = ui
  const flow = control.flow
  const isBusy = flow.phase === 'writing' || flow.phase === 'working'
  const groups = control.messageGroups(selected)
  const labelOf = (path: string): string => control.repos.get(path)?.label ?? path
  const footer = issueFooter(view).trim()
  const hasRemote = selected.some(repo => repo.remoteUrl !== null)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        {sectionHeader(ui, groups.length > 1 ? `Commit Messages · ${groups.length}` : 'Commit Message')}
        {selected.length === 0 && hint(ui, 'Pick at least one repository above.')}
        {groups.map(group => (
          <Box key={`group:${group.id}`} flexDirection="column">
            <Input key={`message:${group.id}`} rows={2} placeholder={flow.phase === 'writing' ? 'Haiku is writing the message' : 'Describe the change'} value={group.message} onInput={value => control.setMessage(group.id, group.paths, value)} onSubmit={value => control.setMessage(group.id, group.paths, value)} />
            {(groups.length > 1 || selected.length > 1) && hint(ui, `For ${group.paths.map(labelOf).join(', ')}`)}
          </Box>
        ))}
        {flow.error !== undefined && notice(ui, 'error', flow.error)}
        {selected.length > 0 && (
          <Box flexDirection="row" marginTop={1}>
            <Button key="write-messages" label={flow.phase === 'writing' ? 'Haiku Is Writing' : groups.some(group => group.message.trim() !== '') ? 'Rewrite with Haiku' : 'Write with Haiku'} dimColor={isBusy} onPress={() => (isBusy ? undefined : void control.writeMessages())} />
          </Box>
        )}
      </Box>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center">
        <Box width={16}>
          <Input key="issue" label="Issue" placeholder="#123" value={view.issue} onInput={value => void set(state => ({ ...state, issue: value }))} onSubmit={value => void set(state => ({ ...state, issue: value }))} />
        </Box>
        <Select
          key="issue-kind"
          options={[
            { value: 'fixes', label: 'Fixes a Bug' },
            { value: 'implements', label: 'Implements a Feature' },
          ]}
          value={view.issueKind}
          onSelect={value => void set(state => ({ ...state, issueKind: value as IssueKind }))}
        />
      </Box>
      {footer !== '' && hint(ui, `Each message ends with "${footer}".`)}
      <Box flexDirection="row" columnGap={1} alignItems="center">
        <Button key="commit-push" variant="primary" label={flow.phase === 'working' ? 'Committing' : hasRemote ? 'Commit & Push' : 'Commit'} dimColor={isBusy || selected.length === 0} onPress={() => (isBusy ? undefined : void control.commitAndPush(true))} />
        {hasRemote && <Button key="commit-only" label="Commit Without Pushing" dimColor={isBusy || selected.length === 0} onPress={() => (isBusy ? undefined : void control.commitAndPush(false))} />}
      </Box>
      {selected.length > 0 && (
        <Text dimColor size="footnote">
          {`Commits every change in ${selected.map(repo => repo.label).join(', ')} with your git identity.`}
        </Text>
      )}
    </Box>
  )
}

/** What the last commit did per repository, kept in view once their changes are gone. */
function resultsSection(ctx: Ctx): RenderElement | null {
  const { ui, control } = ctx
  const finished = Object.entries(control.flow.steps).filter(([path, step]) => (step.state === 'done' || step.state === 'failed') && (control.repos.get(path)?.files.length ?? 0) === 0 && (control.repos.get(path)?.ahead ?? 0) === 0)
  if (finished.length === 0 || control.flow.phase === 'working') {
    return null
  }
  const { Box, Text } = ui

  return (
    <Box flexDirection="column">
      {sectionHeader(ui, 'Last Commit')}
      {finished.map(([path, step]) => (
        <Text key={`result:${path}`}>
          <Text color={step.state === 'done' ? 'success' : 'error'}>{step.state === 'done' ? '✓ ' : '✗ '}</Text>
          <Text weight="semibold">{control.repos.get(path)?.label ?? path}</Text>
          <Text dimColor>{`  ${step.text ?? ''}`}</Text>
        </Text>
      ))}
    </Box>
  )
}

function stepLine(ctx: Ctx, step: CommitStep): RenderElement {
  const words: Record<CommitStep['state'], string> = { waiting: 'Waiting', committing: 'Committing', pushing: 'Pushing', pulling: 'Pulling', done: 'Done', failed: 'Failed' }
  const tone: Tone = step.state === 'done' ? 'success' : step.state === 'failed' ? 'error' : 'subtle'

  return notice(ctx.ui, tone, step.text === undefined ? words[step.state] : step.state === 'pushing' ? `${step.text}, pushing` : step.text)
}
