type Node = { hash: string; parents: readonly string[] }
const x = (lane: number) => 12 + lane * 16

/** Input is in git --topo-order. Each occupied lane awaits one parent.
 * Keep unrelated lanes straight and reuse gaps only after their node. */
export function layoutGraph(commits: readonly Node[]) {
  const lanes: (string | null)[] = []
  let width = 24
  function allocate(hash: string) {
    const gap = lanes.indexOf(null)
    const slot = gap < 0 ? lanes.length : gap
    lanes[slot] = hash
    width = Math.max(width, x(slot) + 12)
    return slot
  }
  const rows = commits.map(({ hash, parents }) => {
    const paths: string[] = []
    const incoming = lanes.indexOf(hash)
    const lane = incoming < 0 ? allocate(hash) : incoming
    const center = x(lane)
    lanes.forEach((ref, i) => {
      if (ref && i !== lane) paths.push(`M${x(i)} 0V68`)
    })
    if (incoming >= 0) paths.push(`M${center} 0V34`)
    lanes[lane] = null
    for (const parent of new Set(parents)) {
      let dest = lanes.indexOf(parent)
      if (dest < 0) {
        // Let the first new parent continue down the current column.
        dest = lanes[lane] === null ? lane : allocate(parent)
        lanes[dest] = parent
      }
      paths.push(dest === lane ? `M${center} 34V68`
        : `M${center} 34C${center} 53 ${x(dest)} 49 ${x(dest)} 68`)
    }
    return { x: center, paths }
  })
  return { width, rows }
}
