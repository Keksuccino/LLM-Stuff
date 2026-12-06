import type { ClientModule } from 'claude-code'

/** Where the console's window sits in its rows: the index of its last row, of how many. */
export type ScrollbarProps = { end: number; total: number }

/**
 * The console's scrollbar, drawn by the surface itself so it knows its exact height: a thumb as tall as the share of
 * rows in view, at their place. A click or a drag posts where in the output to jump to (0 the oldest row, 1 the newest);
 * the hooks module moves the console there.
 */
const Scrollbar: ClientModule<ScrollbarProps> = (props, surface) => {
  const { Box, Text } = surface.elements
  const rows = surface.rows
  surface.onPointer(event => {
    const isDrag = event.type === 'down' || (event.type === 'move' && event.button !== undefined)
    if (isDrag && surface.rows > 0) {
      const y = event.fine?.y ?? event.y + 0.5
      surface.post({ jump: Math.min(1, Math.max(0, y / surface.rows)) })
    }
  })
  if (rows <= 0) {
    return <Box />
  }
  const total = Math.max(1, props.total)
  const thumb = props.total <= rows ? rows : Math.max(1, Math.round((rows * rows) / total))
  const firstShown = Math.max(0, props.end + 1 - rows)
  const top = props.total <= rows ? 0 : Math.min(rows - thumb, Math.round((firstShown / total) * rows))

  return (
    <Box flexDirection="column">
      {Array.from({ length: rows }, (_, row) => {
        const isThumb = row >= top && row < top + thumb

        return (
          <Text color={isThumb ? 'subtle' : undefined} dimColor={!isThumb}>
            {isThumb ? '┃' : '│'}
          </Text>
        )
      })}
    </Box>
  )
}

export default Scrollbar
