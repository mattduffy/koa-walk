/**
 * @summary Tests for chaining osm relation member ways into MultiLineString segments.
 * @file test/trailGeometry.test.js
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildTrailGeometry, chainMemberWays } from '../src/utils/trailGeometry.js'

// A way between end nodes a and b; node n is at position [n, n] so results are readable.
function way(...nodes) {
  return {
    first_node: nodes[0],
    last_node: nodes[nodes.length - 1],
    coords: nodes.map((n) => [n, n]),
  }
}

const positions = (...nodes) => nodes.map((n) => [n, n])

describe('chainMemberWays', () => {
  it('joins ways that continue forward, dropping the shared node', () => {
    assert.deepEqual(chainMemberWays([way(1, 2, 3), way(3, 4), way(4, 5)]), [
      positions(1, 2, 3, 4, 5),
    ])
  })

  it('reverses a way stored in the opposite direction', () => {
    assert.deepEqual(chainMemberWays([way(1, 2, 3), way(5, 4, 3)]), [
      positions(1, 2, 3, 4, 5),
    ])
  })

  it('flips the first way when the second connects at its start', () => {
    assert.deepEqual(chainMemberWays([way(3, 2, 1), way(3, 4, 5)]), [
      positions(5, 4, 3, 2, 1),
    ])
  })

  it('prepends a way that connects to the start of the segment', () => {
    assert.deepEqual(chainMemberWays([way(3, 4), way(1, 2, 3)]), [positions(1, 2, 3, 4)])
  })

  it('starts a new segment at a true gap', () => {
    assert.deepEqual(chainMemberWays([way(1, 2), way(2, 3), way(7, 8), way(9, 8)]), [
      positions(1, 2, 3),
      positions(7, 8, 9),
    ])
  })

  it('skips ways with no coordinates and handles empty input', () => {
    assert.deepEqual(chainMemberWays([]), [])
    assert.deepEqual(chainMemberWays([{ first_node: 1, last_node: 2, coords: null }]), [])
  })
})

describe('buildTrailGeometry', () => {
  it('returns a 2-D MultiLineString without duplicate or invalid positions', () => {
    const segments = [
      [[1, 1, null, null], [1, 1, null, null], [2, 2, 5, 6]],
      [[3, 3], [null, 4], [4, 4]],
      [[9, 9]],
    ]
    assert.deepEqual(buildTrailGeometry(segments), {
      type: 'MultiLineString',
      coordinates: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]],
    })
  })

  it('falls back to a Point, or null', () => {
    assert.deepEqual(buildTrailGeometry([[[1, 1], [1, 1]]]), {
      type: 'Point', coordinates: [1, 1],
    })
    assert.equal(buildTrailGeometry([]), null)
  })
})
