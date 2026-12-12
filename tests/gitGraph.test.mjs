import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutGraph } from '../src/utils/gitGraph.ts'

const node = (hash, ...parents) => ({ hash, parents })

test('merge splits into two lanes and rejoins at a shared parent', () => {
  const { rows, width } = layoutGraph([node('merge', 'left', 'right'), node('right', 'root'), node('left', 'root'), node('root')])
  assert.deepEqual(rows.map(row => row.x), [12, 28, 12, 28])
  assert.equal(width, 40)
  assert.ok(rows[0].paths.some(d => d.endsWith('28 68')))
  assert.ok(rows[1].paths.includes('M12 0V68'))
  assert.ok(rows[2].paths.some(d => d.endsWith('28 68')))
  assert.deepEqual(rows[3].paths, ['M28 0V34'])
})

test('independent tips, octopus merge, clipped parents and empty history', () => {
  assert.deepEqual(layoutGraph([]).rows, [])
  const { rows, width } = layoutGraph([node('tip', 'a'), node('other'), node('a', 'b', 'c', 'd')])
  assert.equal(rows[1].x, 28)
  assert.deepEqual(rows[1].paths, ['M12 0V68'])
  assert.equal(rows[2].paths.length, 4)
  assert.equal(width, 56)
})
