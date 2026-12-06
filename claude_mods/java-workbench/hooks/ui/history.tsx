import type { RenderElement } from 'claude-code'

import { githubPage } from '../git'
import type { Commit } from '../model'
import { type Ctx, hint, isExpanded, relativeTime, sectionHeader, toggleExpanded } from './kit'

/** Commits drawn at once; past this the list asks for a search, which keeps the pane's text budget. */
const MAX_DRAWN = 150

export function historyTab(ctx: Ctx): RenderElement {
  const { ui, control, view } = ctx
  const { Box, Button, Input, Select } = ui
  const page = control.history
  const entries = control.repoEntries()
  const repoPath = view.historyRepo ?? entries.find(entry => !entry.isAgentRoot)?.path ?? control.project!.root
  const repo = control.repos.get(repoPath)
  const query = view.historySearch.trim().toLowerCase()
  const commits = (page?.commits ?? []).filter(commit => query === '' || commit.subject.toLowerCase().includes(query) || commit.author.toLowerCase().includes(query) || commit.hash.startsWith(query))
  const branchOptions = [{ value: 'HEAD', label: repo?.branch === null || repo?.branch === undefined ? 'Checked Out' : `${repo.branch} (Checked Out)` }, ...(page?.branches ?? []).filter(branch => branch !== repo?.branch).map(branch => ({ value: branch, label: branch }))]

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center">
        {entries.length > 1 && <Select key="history-repo" options={entries.map(entry => ({ value: entry.path, label: entry.label }))} value={repoPath} onSelect={value => void control.setHistoryRepo(value)} />}
        <Select key="history-branch" options={branchOptions} value={view.historyBranch ?? 'HEAD'} onSelect={value => void control.setHistoryBranch(value)} />
        <Box flexGrow={1} minWidth={16}>
          <Input key="history-search" placeholder="Search messages, authors, hashes" value={view.historySearch} onInput={value => void ctx.set(state => ({ ...state, historySearch: value }))} onSubmit={value => void ctx.set(state => ({ ...state, historySearch: value }))} />
        </Box>
      </Box>
      <Box flexDirection="column">
        {sectionHeader(ui, page === null || page.isLoading ? 'Commits' : `Commits · ${commits.length}${page.isComplete ? '' : '+'}`)}
        {(page === null || (page.isLoading && page.commits.length === 0)) && hint(ui, 'Reading the history')}
        {page !== null && !page.isLoading && commits.length === 0 && hint(ui, query === '' ? 'No commits on this branch yet.' : 'No loaded commit matches. Load more to search further back.')}
        {commits.slice(0, MAX_DRAWN).map(commit => commitRow(ctx, repoPath, repo?.remoteUrl ?? null, commit))}
        {commits.length > MAX_DRAWN && hint(ui, `${commits.length - MAX_DRAWN} more match. Narrow the search to see them.`)}
      </Box>
      {page !== null && !page.isComplete && (
        <Box>
          <Button key="history-more" label={page.isLoading ? 'Loading' : 'Load More'} dimColor={page.isLoading} onPress={() => (page.isLoading ? undefined : void control.loadHistory(true))} />
        </Box>
      )}
      {control.project!.kind === 'agent-root' && hint(ui, '"In 5 of 7" counts the workspaces whose branch has a commit with the same message: a change missing from some versions shows in yellow.')}
    </Box>
  )
}

function commitRow(ctx: Ctx, repoPath: string, remoteUrl: string | null, commit: Commit): RenderElement {
  const { ui, control, view, set } = ctx
  const { Box, Button, Text } = ui
  const id = `commit:${commit.hash}`
  const isOpen = isExpanded(view, id)
  const port = portMark(ctx, commit)
  const open = async (): Promise<void> => {
    await toggleExpanded(set, id)
    void control.loadDetails(repoPath, commit.hash)
  }

  return (
    <Box key={id} flexDirection="column" paddingBottom={isOpen ? 1 : 0}>
      <Box flexDirection="row" columnGap={1} alignItems="flex-start">
        <Button key={`hash:${commit.hash}`} onPress={press => void control.copy(commit.hash, press.surface, `the hash of ${commit.short}`)}>
          <Text mono>{commit.short}</Text>
        </Button>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Button key={id} plain onPress={() => void open()}>
            <Text wrap={isOpen ? 'wrap' : 'truncate-end'}>{commit.subject}</Text>
          </Button>
          <Text dimColor size="footnote">
            {`${commit.author} · ${relativeTime(commit.time, ctx.now)}`}
            {commit.refs !== '' && <Text color="suggestion">{`  ${shortRefs(commit.refs)}`}</Text>}
            {port}
          </Text>
        </Box>
      </Box>
      {isOpen && commitDetails(ctx, repoPath, remoteUrl, commit)}
    </Box>
  )
}

/** How many workspaces have this change, colored by whether every version has it. */
function portMark(ctx: Ctx, commit: Commit): RenderElement | null {
  const { ui, control } = ctx
  const workspaces = control.project!.workspaces
  if (control.project!.kind !== 'agent-root' || workspaces.length < 2 || control.portSubjects.size === 0) {
    return null
  }
  const { Text } = ui
  const count = control.portedTo(commit.subject).length
  if (count === 0) {
    return null
  }

  return <Text color={count === workspaces.length ? 'success' : 'warning'}>{`  in ${count} of ${workspaces.length}`}</Text>
}

function commitDetails(ctx: Ctx, repoPath: string, remoteUrl: string | null, commit: Commit): RenderElement {
  const { ui, control } = ctx
  const { Box, Button, Link, Text } = ui
  const details = control.details.get(`${repoPath}|${commit.hash}`)
  const page = githubPage(remoteUrl)
  const workspaces = control.project!.workspaces
  const ported = new Set(control.portedTo(commit.subject).map(workspace => workspace.path))
  const body = details === undefined || details === 'loading' ? '' : details.body.split('\n').slice(1).join('\n').trim()

  return (
    <Box flexDirection="column" paddingLeft={2} gap={1}>
      {(details === undefined || details === 'loading') && hint(ui, 'Reading the commit')}
      {body !== '' && <Text>{body}</Text>}
      {details !== undefined && details !== 'loading' && details.files.length > 0 && (
        <Box flexDirection="column">
          {details.files.map(line => (
            <Text mono dimColor wrap="truncate-start">
              {line}
            </Text>
          ))}
        </Box>
      )}
      {control.project!.kind === 'agent-root' && control.portSubjects.size > 0 && (
        <Text>
          {workspaces.map(workspace => (
            <Text color={ported.has(workspace.path) ? 'success' : 'subtle'}>{`${ported.has(workspace.path) ? '✓' : '✗'} ${workspace.label}   `}</Text>
          ))}
        </Text>
      )}
      <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={1} alignItems="center">
        <Button key={`copy-full:${commit.hash}`} label="Copy Full Hash" onPress={press => void control.copy(commit.hash, press.surface, 'the full hash')} />
        <Button key={`copy-short:${commit.hash}`} label="Copy Short Hash" onPress={press => void control.copy(commit.short, press.surface, `${commit.short}`)} />
        <Button key={`copy-message:${commit.hash}`} label="Copy Message" onPress={press => void control.copy(details !== undefined && details !== 'loading' ? details.body : commit.subject, press.surface, 'the message')} />
        {page !== null && <Link href={`${page}/commit/${commit.hash}`} label="Open on GitHub" />}
      </Box>
    </Box>
  )
}

/** Branch and tag names beside a commit, without the remote's HEAD pointer. */
function shortRefs(refs: string): string {
  return refs
    .split(',')
    .map(ref => ref.trim().replace(/^HEAD -> /, '').replace(/^tag: /, 'tag '))
    .filter(ref => ref !== '' && !ref.endsWith('/HEAD'))
    .join(', ')
}
