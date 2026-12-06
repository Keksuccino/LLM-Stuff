import type { ClientModule } from 'claude-code'

/** Which of the console's rows its window shows: the first and the last, of how many. */
export type ScrollbarProps = { first: number; last: number; total: number }

/**
 * The console's scrollbar, drawn by the surface itself so it knows its exact height: a thumb as tall as the share of
 * rows in view, at their place. It tells the hooks module the console's height whenever that changes (the window is
 * laid out from it), and a click or a drag posts where in the output to jump to (0 the oldest row, 1 the newest).
 */
const Scrollbar: ClientModule<ScrollbarProps, { rows: number }> = (props, surface) => {
  const { Box, Text } = surface.elements
  const rows = surface.rows
  if (rows > 0 && surface.state?.rows !== rows) {
    surface.setState({ rows })
    surface.post({ rows })
  }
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
  const shown = Math.max(1, props.last - props.first + 1)
  const thumb = shown >= total ? rows : Math.max(1, Math.round((rows * shown) / total))
  const top = shown >= total ? 0 : Math.min(rows - thumb, Math.round((props.first / total) * rows))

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
