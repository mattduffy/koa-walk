/**
 * @summary Helpers to derive geometry and stable keys for cached osm trails.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Shared by the osm router and the discovered collection migration scripts.
 * @file src/utils/trailGeometry.js
 */

/**
 * Chain the member ways of an osm route relation into as few continuous segments as
 * possible.  Ways are taken in relation member order; each is attached to the end (or the
 * start) of the current segment where it shares an end node, reversed if needed.  A way
 * that doesn't connect starts a new segment.  This prevents the long straight connector
 * lines produced by naively concatenating member ways, many of which are stored in the
 * opposite direction of travel.
 * @param {Object[]} ways - Member ways: { first_node, last_node, coords: [[lon, lat], ...] }.
 * @return {Array[]} Segments, each an array of [lon, lat] positions.
 */
function chainMemberWays(ways = []) {
  const segments = []
  let current = null
  ways.forEach((way) => {
    const coords = (way?.coords ?? []).filter((c) => Array.isArray(c) && c.length >= 2)
    if (coords.length === 0) return
    const first = way.first_node
    const last = way.last_node
    const reversed = () => [...coords].reverse()
    if (current && Number.isSafeInteger(first) && Number.isSafeInteger(last)) {
      if (first === current.last) {
        current.coords = current.coords.concat(coords.slice(1))
        current.last = last
        return
      }
      if (last === current.last) {
        current.coords = current.coords.concat(reversed().slice(1))
        current.last = first
        return
      }
      if (last === current.first) {
        current.coords = coords.slice(0, -1).concat(current.coords)
        current.first = first
        return
      }
      if (first === current.first) {
        current.coords = reversed().slice(0, -1).concat(current.coords)
        current.first = last
        return
      }
    }
    current = { first, last, coords }
    segments.push(current)
  })
  return segments.map((s) => s.coords)
}

/**
 * Clean one segment: 2-D [lon, lat] positions, invalid and consecutive duplicate positions
 * removed.
 * @param {Array[]} segment - Array of [lon, lat, ...] positions.
 * @return {Array[]} Cleaned positions.
 */
function cleanSegment(segment = []) {
  const points = []
  segment.forEach((c) => {
    const [lon, lat] = c ?? []
    // typeof check: Number(null) is 0, which would be a valid looking longitude/latitude.
    if (typeof lon !== 'number' || typeof lat !== 'number') return
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return
    const prev = points[points.length - 1]
    if (prev && prev[0] === lon && prev[1] === lat) return
    points.push([lon, lat])
  })
  return points
}

/**
 * Build a clean, 2-D GeoJSON geometry suitable for a mongodb 2dsphere index.  The trail
 * coordinates stored in features[0].geometry carry extra null elements (elevation, etc.)
 * that a 2dsphere index will reject, and consecutive duplicate vertices make an invalid
 * line.
 * @param {Array[][]} segments - MultiLineString coordinates: segments of [lon, lat, ...].
 * @return {Object|null} GeoJSON MultiLineString, a Point (if there is only one distinct
 * position), or null.
 */
function buildTrailGeometry(segments = []) {
  const cleaned = segments.map(cleanSegment)
  const lines = cleaned.filter((s) => s.length >= 2)
  if (lines.length > 0) return { type: 'MultiLineString', coordinates: lines }
  const point = cleaned.find((s) => s.length === 1)?.[0]
  return point ? { type: 'Point', coordinates: point } : null
}

/**
 * Build the stable, unique cache key for an osm trail.
 * @param {String} sourceType - One of 'relation', 'way', or 'line'.
 * @param {String|Number} id - The osm id of the trail in its source table.
 * @return {String} The cache key, e.g. 'relation/13042111'.
 */
function osmKey(sourceType, id) {
  return `${sourceType}/${id}`
}

export {
  buildTrailGeometry,
  chainMemberWays,
  osmKey,
}
