/**
 * @summary SQL statements for openstreetmap queries.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description  SQL statements for openstreetmap query.
 * @file src/utils/osmSqlQueries.js
 */

import * as mongoClient from '../daos/impl/mongodb/mongo-client.js'
import { sql } from '../daos/impl/postgres/postgres-client.js'

// console.log(mongoClient.db())

async function findCachedTrailsNearSphere({
  longitude,
  latitude,
  radiusMeters,
  page,
  PAGE_LIMIT,
}) {
  try {
    const nearSphere = {
      'features.0.properties.location': {
        $nearSphere: {
          $geometry: {
            type: 'Point',
            coordinates: [
              Number.parseFloat(longitude, 10),
              Number.parseFloat(latitude, 10),
            ],
          },
          $maxDistance: radiusMeters,
        },
      },
    }
    console.log('$nearSphere query')
    console.dir(nearSphere, { depth: null })
    const discovered = mongoClient.client.db().collection('discovered')
    const cached = await discovered.find(nearSphere)
      // .sort() // automatically sorted nearest / farthest from location
      .skip((page - 1) * PAGE_LIMIT)
      .limit(PAGE_LIMIT)
      .toArray()
    cached.forEach((t) => console.log(t.features[0].properties.name))
    return cached
  } catch (e) {
    console.log('MongoDB cached trails $nearSphere query failed.')
    console.log(e)
    return false
  }
}

async function findCachedTrailsGeoNear({
  longitude,
  latitude,
  radiusMeters,
  page,
  PAGE_LIMIT,
}) {
  try {
    const geoNear = [
      {
        $geoNear: {
          near: {
            type: 'Point',
            coordinates: [
              Number.parseFloat(longitude, 10),
              Number.parseFloat(latitude, 10),
            ],
          },
          distanceField: 'distance_meters',
          maxDistance: radiusMeters,
          // query: {},
          spherical: true,
        },
      },
      { $skip: (page - 1) * PAGE_LIMIT },
      { $limit: PAGE_LIMIT },
    ]
    console.dir(geoNear, { depth: null })
    const discovered = mongoClient.client.db().collection('discovered')
    const cursor = await discovered.aggregate(geoNear)
    const cached = await cursor.toArray()
    cached.forEach((t) => console.log(t.features[0].properties.name, t.distance_meters))
    return cached
  } catch (e) {
    console.log('MongoDB cached trails query failed.')
    console.log(e)
    return false
  }
}

function findTrailQueryV2({
  longitude,
  latitude,
  type,
  radiusMeters,
  page,
  PAGE_LIMIT,
}, excludeArray) {
  console.log(excludeArray)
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
 * Build the parameterized query to find trails near a point.  Returns a postgres.js
 * PendingQuery (not a string), so every ${} value is sent as a bound parameter.
 * The query is executed when the returned value is awaited.
 * @param {Object} o - Query parameters.
 * @return {PendingQuery} Lazy postgres.js query object.
 */
function findTrailsQueryV1({
  longitude,
  latitude,
  type,
  radiusMeters,
  page,
  PAGE_LIMIT,
}, excludeArray) {
  console.log(excludeArray)
  return sql`
    WITH nearby_ways AS (
          SELECT osm_id, way 
          FROM planet_osm_line
          WHERE ST_DWithin(
              way, 
              ST_Transform(ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326), 3857), 
              ${radiusMeters}
          )
          UNION ALL
          SELECT osm_id, way 
          FROM planet_osm_roads
          WHERE ST_DWithin(
              way, 
              ST_Transform(ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326), 3857), 
              ${radiusMeters} 
          )
      ),
      matched_relations AS (
          SELECT 
              r.id AS relation_id,
              r.tags->>'name' AS route_name,
              r.tags AS relation_tags,
              MIN(ST_Distance(
                  nw.way,
                  ST_Transform(ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326), 3857)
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
          ORDER BY 
              distance_meters ASC
          LIMIT ${PAGE_LIMIT}
          OFFSET ( (${page} - 1) * ${PAGE_LIMIT} )
      )
      SELECT 
          p.relation_id,
          p.route_name,
          p.relation_tags,
          ROUND(p.distance_meters::numeric, 2) AS distance_meters,
          p.total_count,
          -- Replaces node IDs with a sequential JSONB array of {lon, lat} coordinate objects
          (
              SELECT jsonb_agg(
                  jsonb_build_object(
                      'lon', n.lon::double precision / 10000000.0,
                      'lat', n.lat::double precision / 10000000.0
                  )
                  ORDER BY m.ord, node_idx
              )
              FROM planet_osm_rels r2
              CROSS JOIN LATERAL jsonb_array_elements(r2.members)
                WITH ORDINALITY AS m(elem, ord)
              JOIN planet_osm_ways w ON w.id = (elem->>'ref')::bigint
              CROSS JOIN LATERAL unnest(w.nodes) WITH ORDINALITY AS n_idx(node_id, node_idx)
              JOIN planet_osm_nodes n ON n.id = node_id
              WHERE r2.id = p.relation_id AND elem->>'type' = 'W'
          ) AS sequenced_coordinates
      FROM 
          paginated p
      ORDER BY 
          p.distance_meters ASC;`
}

export {
  findCachedTrailsGeoNear,
  findCachedTrailsNearSphere,
  findTrailsQueryV1,
  findTrailQueryV2,
}
