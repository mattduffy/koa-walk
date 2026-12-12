/**
 * @summary Database queries for openstreetmap trail discovery.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Mongodb (cached trails) and postgres (osm db) queries for trail discovery.
 * @file src/utils/osmDBQueries.js
 */

import * as mongoClient from '../daos/impl/mongodb/mongo-client.js'
import { sql } from '../daos/impl/postgres/postgres-client.js'
import { _log, _error } from './logging.js'

const queryLog = _log.extend('walk:osmDBQueries')
const queryError = _error.extend('walk:osmDBQueries')

const DISCOVERED = 'discovered'
// 2dsphere indexed field holding a clean 2-D copy of the trail line.  Querying the line,
// not just its start point, matches how the osm sql query measures distance (nearest
// segment of the trail to the search point).
const TRAIL_GEOMETRY_KEY = 'features.0.properties.trailGeometry'

function discoveredCollection() {
  return mongoClient.client.db().collection(DISCOVERED)
}

/**
 * Find all previously discovered (cached) trails with any part of the trail within
 * radiusMeters of the search point, sorted nearest to farthest.  Not paginated; the full
 * set is needed to exclude these trails from the osm sql query and to merge results.
 * @param {Object} o - Query parameters.
 * @param {String|Number} o.longitude - Search point longitude.
 * @param {String|Number} o.latitude - Search point latitude.
 * @param {Number} o.radiusMeters - Search radius in meters.
 * @return {Object[]} Cached geojson trail docs with a distance_meters property.
 */
async function findCachedTrailsGeoNear({ longitude, latitude, radiusMeters }) {
  const log = queryLog.extend('findCachedTrailsGeoNear')
  const err = queryError.extend('findCachedTrailsGeoNear')
  const geoNear = [
    {
      $geoNear: {
        near: {
          type: 'Point',
          coordinates: [Number.parseFloat(longitude), Number.parseFloat(latitude)],
        },
        key: TRAIL_GEOMETRY_KEY,
        distanceField: 'distance_meters',
        maxDistance: radiusMeters,
        spherical: true,
      },
    },
    { $project: { 'features.properties.trailGeometry': 0 } },
  ]
  try {
    const cached = await discoveredCollection().aggregate(geoNear).toArray()
    log(`found ${cached.length} cached trails`)
    cached.forEach((t) => log(t.features[0].properties.name, t.distance_meters))
    return cached
  } catch (e) {
    err('MongoDB cached trails $geoNear query failed.')
    err(e)
    return []
  }
}

/**
 * Save newly discovered osm trails, skipping any already cached (matched on osm_key).
 * @param {Object[]} docs - Geojson trail docs, each with a unique osm_key property.
 * @return {Object|null} The mongodb BulkWriteResult, or null if nothing to save.
 */
async function saveDiscoveredTrails(docs = []) {
  const log = queryLog.extend('saveDiscoveredTrails')
  if (docs.length < 1) return null
  const ops = docs.map((doc) => {
    const { osm_key: key, ...rest } = doc
    return {
      updateOne: {
        filter: { osm_key: key },
        update: { $setOnInsert: rest },
        upsert: true,
      },
    }
  })
  const result = await discoveredCollection().bulkWrite(ops, { ordered: false })
  log(`upserted: ${result.upsertedCount}, already cached: ${result.matchedCount}`)
  return result
}

/**
 * Work in progress, not yet used.  Find trails from planet_osm_rels and planet_osm_ways.
 * @TODO: drop source_priority ordering, apply excluded ids per source table, true meters.
 */
function findTrailsQueryV2({
  longitude,
  latitude,
  type,
  radiusMeters,
  page,
  PAGE_LIMIT,
}, excludeArray) {
  queryLog.extend('findTrailsQueryV2')(excludeArray)
  return sql`WITH search_point AS (
    SELECT ST_Transform(ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326), 3857) AS geom
    ),
    nearby_lines AS (
        SELECT osm_id, way
        FROM planet_osm_line, search_point
        WHERE ST_DWithin(way, search_point.geom, ${radiusMeters})
        UNION ALL
        SELECT osm_id, way
        FROM planet_osm_roads, search_point
        WHERE ST_DWithin(way, search_point.geom, ${radiusMeters})
    ),
    matched_relations AS (
        SELECT
            r.id AS id,
            'relation'::text AS source_type,
            -- Lower number = higher priority; prioritize 'way' (1) over 'relation' (2)
            2 AS source_priority,
            r.tags->>'name' AS name,
            r.tags AS tags,
            MIN(ST_Distance(nl.way, sp.geom)) AS distance_meters
        FROM planet_osm_rels r
        CROSS JOIN search_point sp
        JOIN LATERAL unnest(planet_osm_member_ids(r.members, 'W')) AS way_id ON true
        JOIN nearby_lines nl ON nl.osm_id = way_id
        WHERE
            r.tags->>'route' = ${type}
            OR COALESCE(r.tags->>'route', '') ~ 'hiking|walking|foot'
        GROUP BY r.id, r.tags
    ),
    relation_member_ways AS (
        -- All member way IDs belonging to any matched relation
        SELECT DISTINCT (elem->>'ref')::bigint AS way_id
        FROM matched_relations mr
        JOIN planet_osm_rels r ON r.id = mr.id
        CROSS JOIN LATERAL jsonb_array_elements(r.members) AS elem
        WHERE elem->>'type' = 'W'
    ),
    matched_ways AS (
        SELECT
            w.id AS id,
            'way'::text AS source_type,
            1 AS source_priority,
            w.tags->>'name' AS name,
            w.tags AS tags,
            MIN(ST_Distance(nl.way, sp.geom)) AS distance_meters
        FROM planet_osm_ways w
        CROSS JOIN search_point sp
        JOIN nearby_lines nl ON nl.osm_id = w.id
        WHERE (
            w.tags->>'route' = ${type}
            OR COALESCE(w.tags->>'route', '') ~ 'hiking|walking|foot'
            OR COALESCE(w.tags->>'highway', '') IN ('path', 'footway', 'steps', 'bridleway')
            OR (
                COALESCE(w.tags->>'highway', '') = 'track'
                AND COALESCE(w.tags->>'foot', '') NOT IN ('no', 'private')
            )
        )
        -- Exclude ways that are already part of a matched hiking/walking/foot relation
        AND NOT EXISTS (
            SELECT 1
            FROM relation_member_ways rmw
            WHERE rmw.way_id = w.id
        )
        GROUP BY w.id, w.tags
    ),
    all_matches AS (
        SELECT * FROM matched_relations
        UNION ALL
        SELECT * FROM matched_ways
    ),
    paginated AS (
        SELECT
            id,
            name,
            tags,
            source_type,
            source_priority,
            distance_meters,
            COUNT(*) OVER() AS total_count
        FROM all_matches
        ORDER BY source_priority ASC, distance_meters ASC, source_type ASC, id ASC
        LIMIT ${PAGE_LIMIT}
        OFFSET ((${page} - 1) * ${PAGE_LIMIT})
    )
    SELECT
        p.id,
        p.name AS route_name,
        p.tags,
        p.source_type,
        ROUND(p.distance_meters::numeric, 2) AS distance_meters,
        p.total_count,
        CASE
            WHEN p.source_type = 'relation' THEN (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'lon', n.lon::double precision / 10000000.0,
                        'lat', n.lat::double precision / 10000000.0
                    )
                    ORDER BY m.ord, n_idx.node_idx
                )
                FROM planet_osm_rels r2
                CROSS JOIN LATERAL jsonb_array_elements(r2.members) WITH ORDINALITY AS m(elem, ord)
                JOIN planet_osm_ways w ON w.id = (elem->>'ref')::bigint
                CROSS JOIN LATERAL unnest(w.nodes) WITH ORDINALITY AS n_idx(node_id, node_idx)
                JOIN planet_osm_nodes n ON n.id = node_id
                WHERE r2.id = p.id AND elem->>'type' = 'W'
            )
            WHEN p.source_type = 'way' THEN (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'lon', n.lon::double precision / 10000000.0,
                        'lat', n.lat::double precision / 10000000.0
                    )
                    ORDER BY n_idx.node_idx
                )
                FROM planet_osm_ways w
                CROSS JOIN LATERAL unnest(w.nodes) WITH ORDINALITY AS n_idx(node_id, node_idx)
                JOIN planet_osm_nodes n ON n.id = node_id
                WHERE w.id = p.id
            )
        END AS sequenced_coordinates
    FROM paginated p
    ORDER BY p.distance_meters ASC, p.source_priority ASC, p.source_type ASC, p.id ASC;`
}

/**
 * Build the parameterized query to find trail relations near a point.  Returns a
 * postgres.js PendingQuery (not a string), so every ${} value is sent as a bound parameter.
 * The query is executed when the returned value is awaited.
 *
 * The osm geometries are stored in EPSG:3857 (Web Mercator), whose units are not true
 * meters (1 meter is ~1/cos(latitude) mercator units).  The index-friendly ST_DWithin
 * prefilter scales the radius accordingly, then distance is computed on the geography
 * type (true meters) and filtered to exactly radiusMeters, matching the mongodb $geoNear
 * query on cached trails.
 * @param {Object} o - Query parameters.
 * @param {String|Number} o.longitude - Search point longitude.
 * @param {String|Number} o.latitude - Search point latitude.
 * @param {String} o.type - Route type, e.g. hiking.
 * @param {Number} o.radiusMeters - Search radius in meters.
 * @param {Number} o.limit - Max number of rows to return.
 * @param {Number} [o.offset=0] - Number of rows to skip.
 * @param {String[]} [excludeRelationIds=[]] - Relation ids to exclude (already cached).
 * @return {PendingQuery} Lazy postgres.js query object.
 */
function findTrailsQueryV1({
  longitude,
  latitude,
  type,
  radiusMeters,
  limit,
  offset = 0,
}, excludeRelationIds = []) {
  queryLog.extend('findTrailsQueryV1')('excluding relation ids', excludeRelationIds)
  return sql`
    WITH nearby_ways AS (
          SELECT osm_id, way
          FROM planet_osm_line
          WHERE ST_DWithin(
              way,
              ST_Transform(
                ST_SetSRID(ST_MakePoint(${longitude}::float8, ${latitude}::float8), 4326),
                3857
              ),
              ${radiusMeters}::float8 / cos(radians(${latitude}::float8))
          )
          UNION ALL
          SELECT osm_id, way
          FROM planet_osm_roads
          WHERE ST_DWithin(
              way,
              ST_Transform(
                ST_SetSRID(ST_MakePoint(${longitude}::float8, ${latitude}::float8), 4326),
                3857
              ),
              ${radiusMeters}::float8 / cos(radians(${latitude}::float8))
          )
      ),
      matched_relations AS (
          SELECT
              r.id AS relation_id,
              r.tags->>'name' AS route_name,
              r.tags AS relation_tags,
              MIN(ST_Distance(
                  ST_Transform(nw.way, 4326)::geography,
                  ST_SetSRID(
                    ST_MakePoint(${longitude}::float8, ${latitude}::float8),
                    4326
                  )::geography
              )) AS distance_meters
          FROM
              planet_osm_rels r --
          JOIN LATERAL unnest(planet_osm_member_ids(r.members, 'W')) AS way_id ON true
          JOIN nearby_ways nw ON nw.osm_id = way_id
          WHERE
              (
                r.tags->>'route' = ${type}
                OR r.tags->>'route' = 'foot'
                OR r.tags->>'highway' = 'pedestrian' -- add tag check for highway=pedestrian
                OR r.tags->>'highway' = 'path'       -- add tag check for highway=path
                OR r.tags->>'highway' = 'footway'    -- add tag check for highway=footway
              )
              -- exclude trails already cached in the app's mongodb discovered collection
              AND r.id <> ALL(${excludeRelationIds}::int8[])
          GROUP BY
              r.id, r.tags
      ),
      paginated AS (
          SELECT
              relation_id,
              route_name,
              relation_tags,
              distance_meters,
              COUNT(*) OVER() AS total_count
          FROM
              matched_relations
          WHERE
              distance_meters <= ${radiusMeters}::float8
          ORDER BY
              distance_meters ASC, relation_id ASC
          LIMIT ${limit}
          OFFSET ${offset}
      )
      SELECT
          p.relation_id,
          p.route_name,
          p.relation_tags,
          ROUND(p.distance_meters::numeric, 2)::float8 AS distance_meters,
          p.total_count,
          -- Member ways, in relation member order, each with its own ordered [lon, lat]
          -- coordinates and end node ids.  Ways are chained into segments (reversing
          -- ways as needed) by chainMemberWays() in src/utils/trailGeometry.js.
          (
              SELECT jsonb_agg(
                  jsonb_build_object(
                      'way_id', w.id,
                      'role', m.elem->>'role',
                      'first_node', w.nodes[1],
                      'last_node', w.nodes[array_length(w.nodes, 1)],
                      'coords', (
                          SELECT jsonb_agg(
                              jsonb_build_array(
                                  n.lon::double precision / 10000000.0,
                                  n.lat::double precision / 10000000.0
                              )
                              ORDER BY n_idx.node_idx
                          )
                          FROM unnest(w.nodes) WITH ORDINALITY AS n_idx(node_id, node_idx)
                          JOIN planet_osm_nodes n ON n.id = n_idx.node_id
                      )
                  )
                  ORDER BY m.ord
              )
              FROM planet_osm_rels r2
              CROSS JOIN LATERAL jsonb_array_elements(r2.members)
                WITH ORDINALITY AS m(elem, ord)
              JOIN planet_osm_ways w ON w.id = (m.elem->>'ref')::bigint
              WHERE r2.id = p.relation_id AND m.elem->>'type' = 'W'
          ) AS member_ways
      FROM
          paginated p
      ORDER BY
          p.distance_meters ASC, p.relation_id ASC;`
}

export {
  TRAIL_GEOMETRY_KEY,
  findCachedTrailsGeoNear,
  findTrailsQueryV1,
  findTrailsQueryV2,
  saveDiscoveredTrails,
}
