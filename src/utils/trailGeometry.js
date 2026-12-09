/**
 * @summary Helpers to derive indexable geometry and stable keys for cached osm trails.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Shared by the osm router and the discovered collection migration script.
 * @file src/utils/trailGeometry.js
 */

/**
 * Build a clean, 2-D GeoJSON geometry suitable for a mongodb 2dsphere index.  The trail
 * coordinates stored in features[0].geometry carry extra null elements (elevation, etc.)
 * that a 2dsphere index will reject, and consecutive duplicate vertices make an invalid
 * LineString.
 * @param {Array[]} coordinates - Array of [lon, lat, ...] positions.
 * @return {Object|null} GeoJSON LineString, Point (if only one distinct position), or null.
 */
function buildTrailGeometry(coordinates = []) {
  const points = []
  coordinates.forEach((c) => {
    const lon = Number(c?.[0])
    const lat = Number(c?.[1])
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return
    const prev = points[points.length - 1]
    if (prev && prev[0] === lon && prev[1] === lat) return
    points.push([lon, lat])
  })
  if (points.length === 0) return null
  if (points.length === 1) return { type: 'Point', coordinates: points[0] }
  return { type: 'LineString', coordinates: points }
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
  osmKey,
}
