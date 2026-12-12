/**
 * @summary Helpers to read walk / trail geojson geometry as MultiLineString segments.
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Walks saved before schema version 0.4, and walks stored locally in a
 * device's IndexedDB, are LineStrings.  Newer walks and osm trails are MultiLineStrings.
 * These helpers let callers handle both shapes the same way.  Plain ES module, usable in
 * the browser, the web worker, and node.
 * @file public/j/geometry.js
 */

/**
 * Return the geometry's coordinates as an array of segments (MultiLineString shape).
 * @param {Object} geometry - A geojson LineString or MultiLineString geometry object.
 * @return {Array[]} Array of segments, each an array of positions.  [] for other types.
 */
function toMultiLineCoords(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return []
  if (geometry.type === 'MultiLineString') return geometry.coordinates
  if (geometry.type === 'LineString') return [geometry.coordinates]
  return []
}

/**
 * Return a MultiLineString version of a LineString or MultiLineString geometry.
 * Other geometry types are returned unchanged.
 * @param {Object} geometry - A geojson geometry object.
 * @return {Object} A geojson MultiLineString geometry object.
 */
function toMultiLineString(geometry) {
  if (geometry?.type !== 'LineString') return geometry
  return { ...geometry, type: 'MultiLineString', coordinates: [geometry.coordinates] }
}

export {
  toMultiLineCoords,
  toMultiLineString,
}
