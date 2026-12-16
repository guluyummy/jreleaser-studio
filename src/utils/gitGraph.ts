type Node = { hash: string; parents: readonly string[] }
const x = (lane: number) => 12 + lane * 16

/** Input is in git --topo-order. Each occupied lane awaits one parent.
 * Keep unrelated lanes straight and reuse gaps only after their node. */
export function layoutGraph(commits: readonly Node[]) {
  const lanes: (string | null)[] = []
  const laneByHash = new Map<string, number>()
  const straightCache: string[] = []
  let width = 24
  function straightPath(i: number) {
    let p = straightCache[i]
    if (!p) {
      p = `M${x(i)} 0V68`
      straightCache[i] = p
    }
    return p
  }
  function allocate(hash: string) {
    let slot = -1
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === null) {
        slot = i
        break
      }
    }
    if (slot < 0) slot = lanes.length
    lanes[slot] = hash
    laneByHash.set(hash, slot)
    const right = x(slot) + 12
    if (right > width) width = right
    return slot
  }
  const rows = new Array<{ x: number; paths: string[] }>(commits.length)
  for (let idx = 0; idx < commits.length; idx++) {
    const { hash, parents } = commits[idx]
    const paths: string[] = []
    const existing = laneByHash.get(hash)
    const incoming = existing === undefined ? -1 : existing
    const lane = incoming < 0 ? allocate(hash) : incoming
    const center = x(lane)
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] !== null && i !== lane) paths.push(straightPath(i))
    }
    if (incoming >= 0) paths.push(`M${center} 0V34`)
    lanes[lane] = null
    laneByHash.delete(hash)
    const pLen = parents.length
    if (pLen === 1) {
      const parent = parents[0]
      let dest = laneByHash.get(parent)
      if (dest === undefined) {
        dest = lane
        lanes[dest] = parent
        laneByHash.set(parent, dest)
      }
      paths.push(dest === lane ? `M${center} 34V68`
        : `M${center} 34C${center} 53 ${x(dest)} 49 ${x(dest)} 68`)
    } else if (pLen > 1) {
      const seen = new Set<string>()
      for (let j = 0; j < pLen; j++) {
        const parent = parents[j]
        if (seen.has(parent)) continue
        seen.add(parent)
        let dest = laneByHash.get(parent)
        if (dest === undefined) {
          // Let the first new parent continue down the current column.
          if (lanes[lane] === null) {
            dest = lane
            lanes[dest] = parent
            laneByHash.set(parent, dest)
          } else {
            dest = allocate(parent)
          }
        }
        paths.push(dest === lane ? `M${center} 34V68`
          : `M${center} 34C${center} 53 ${x(dest)} 49 ${x(dest)} 68`)
      }
    }
    rows[idx] = { x: center, paths }
  }
  return { width, rows }
}
