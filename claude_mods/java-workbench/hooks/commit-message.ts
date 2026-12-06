import type { PendingChanges } from './git'
import type { Engine } from './host'
import type { Outcome } from './model'

/**
 * Resolved the same way as `--model haiku`: always the newest Haiku this Claude Code version knows. That keeps the mod
 * working when a Haiku model is retired. Don't pin a dated model id here.
 */
const MODEL = 'haiku'

/** All diffs together get this much; each repository's share shrinks as more are committed at once. */
const TOTAL_PATCH_CHARS = 120_000

const TIMEOUT_MS = 90_000

const SYSTEM = 'You write git commit messages. You reply with JSON only.'

/** One repository's changes, under the id the reply names it by. */
export type RepoChanges = { id: string; label: string; changes: PendingChanges }

/**
 * Asks Haiku for one commit message per repository in one call, so the same change ported to several Minecraft
 * versions gets the same message. Resolves a message for every id, or says why there are none.
 */
export async function writeCommitMessages(complete: Engine['complete'], repos: readonly RepoChanges[]): Promise<Outcome<Record<string, string>>> {
  const withChanges = repos.filter(repo => repo.changes.stat.trim() !== '')
  if (withChanges.length === 0) {
    return { isOk: false, error: 'nothing would be committed' }
  }
  const result = await complete({
    model: MODEL,
    system: SYSTEM,
    prompt: buildPrompt(withChanges),
    maxTokens: 300 + 120 * withChanges.length,
    effort: 'low',
    timeoutMs: TIMEOUT_MS,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['messages'],
      properties: {
        messages: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, required: ['id', 'message'], properties: { id: { type: 'string' }, message: { type: 'string' } } },
        },
      },
    },
  })
  if (!result.isAnswered) {
    return { isOk: false, error: `Haiku gave no reply (${result.reason})` }
  }
  const messages = parseReply(result.text, withChanges.map(repo => repo.id))
  if (Object.keys(messages).length === 0) {
    return { isOk: false, error: 'Haiku replied with no usable message' }
  }

  return { isOk: true, value: messages }
}

/** Reads the reply's messages: the JSON it was asked for, or `id: message` lines where the schema did not apply. */
export function parseReply(text: string, ids: readonly string[]): Record<string, string> {
  const messages: Record<string, string> = {}
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  try {
    const parsed = JSON.parse(json) as { messages?: { id?: unknown; message?: unknown }[] }
    for (const item of parsed.messages ?? []) {
      if (typeof item.id === 'string' && typeof item.message === 'string' && ids.includes(item.id)) {
        messages[item.id] = toSubjectLine(item.message)
      }
    }
  } catch {
    for (const line of text.split('\n')) {
      const match = /^\s*-?\s*([^:]+):\s*(.+)$/.exec(line)
      if (match !== null && ids.includes(match[1]!.trim())) {
        messages[match[1]!.trim()] = toSubjectLine(match[2]!)
      }
    }
  }

  return Object.fromEntries(Object.entries(messages).filter(([, message]) => message !== ''))
}

/** A message's first line of text, without code fences or wrapping quotes: the field holds one line. */
export function toSubjectLine(reply: string): string {
  const line = reply.split('\n').map(part => part.trim()).find(part => part !== '' && !part.startsWith('```')) ?? ''

  return line.replace(/^(["'`])(.*)\1$/, '$2').trim()
}

function buildPrompt(repos: readonly RepoChanges[]): string {
  const share = Math.floor(TOTAL_PATCH_CHARS / repos.length)
  const recent = [...new Set(repos.flatMap(repo => repo.changes.recentSubjects))].slice(0, 12)
  const sections = repos.map(repo => {
    const patch = repo.changes.patch.length > share ? `${repo.changes.patch.slice(0, share)}\n[diff truncated]` : repo.changes.patch

    return [`<repository id="${repo.id}" name="${repo.label}">`, '<changed_files>', repo.changes.stat.trim(), '</changed_files>', '<diff>', patch.trim(), '</diff>', '</repository>'].join('\n')
  })

  return [
    `Write one commit message for each of the ${repos.length} repositories below.`,
    '',
    'Rules:',
    '- Each message is exactly one line, at most 72 characters, no trailing period.',
    '- Imperative mood ("Add", "Fix", "Update"), saying what the change does.',
    '- The repositories are often the same project for different Minecraft versions. When their changes do the same thing, give them the exact same message.',
    '- If the recent commit messages follow a clear convention (prefixes such as "feat:", capitalization), follow it.',
    '- No quotes, no code formatting, no trailers, no issue numbers.',
    '',
    'Reply with JSON: {"messages": [{"id": "<repository id>", "message": "<commit message>"}]}, one entry per repository.',
    '',
    '<recent_commit_messages>',
    recent.length > 0 ? recent.map(subject => `- ${subject}`).join('\n') : '(none)',
    '</recent_commit_messages>',
    '',
    ...sections,
  ].join('\n')
}
