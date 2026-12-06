import type { ClientModule } from 'claude-code'

/** Which of the console's rows its window shows: the first and the last, of how many. */
export type ScrollbarProps = { first: number; last: number; total: number }

/**
 * The console's scrollbar, drawn by the surface itself so it knows its exact height: a thumb as tall as the share of
 * rows in view, at their place. It tells the hooks module the console's height whenever that changes (the window is
 * laid out from it), and a click or a drag posts where in the output to jump to (0 the oldest row, 1 the newest).
 */
const Scrollbar: ClientModule<ScrollbarProps, { rows: number }> = (props, surface) => {
  const { Box } = surface.elements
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
  const total = Math.max(1, props.total)
  const shown = Math.max(1, props.last - props.first + 1)
  // Like an overlay scrollbar: no track, and no thumb at all while every row is in view
  if (rows <= 0 || shown >= total) {
    return <Box />
  }
  const thumb = Math.max(1, Math.round((rows * shown) / total))
  const top = Math.min(rows - thumb, Math.round((props.first / total) * rows))

  // Filled cells rather than line glyphs: glyphs leave a gap between rows, fills join into one solid bar
  return (
    <Box flexDirection="column" width={1}>
      {top > 0 && <Box height={top} />}
      <Box width={1} height={thumb} backgroundColor="subtle" />
    </Box>
  )
}

export default Scrollbar
