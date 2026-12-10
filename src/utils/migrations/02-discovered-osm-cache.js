/**
 * @summary One-off migration for the mongodb discovered (cached osm trails) collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Backfill osm_key and features[0].properties.trailGeometry on existing docs,
 * remove duplicate trails (keeping the oldest), then create the unique osm_key index and
 * the trailGeometry 2dsphere index used by findCachedTrailsGeoNear().
 * Usage: DEBUG=* node src/utils/migrations/02-discovered-osm-cache.js [--dry-run]
 * @file src/utils/migrations/02-discovered-osm-cache.js
 */

import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { buildTrailGeometry, osmKey } from '../trailGeometry.js'
import { toMultiLineCoords } from '../../../public/j/geometry.js'
import { TRAIL_GEOMETRY_KEY } from '../osmDBQueries.js'
import { _log, _error } from '../logging.js'

const log = _log.extend('utils:migrate-discovered')
const error = _error.extend('utils:migrate-discovered')
const dryRun = process.argv.includes('--dry-run')

function keyFor(doc) {
  const osm = doc.features?.[0]?.properties?.osm ?? {}
  if (osm.relation_id) return osmKey('relation', osm.relation_id)
  if (osm.way_id) return osmKey('way', osm.way_id)
  if (osm.line_id) return osmKey('line', osm.line_id)
  return null
}

async function migrate() {
  const discovered = mongoClient.client.db().collection('discovered')
  log(`dry run: ${dryRun}`)
  log(`docs before: ${await discovered.countDocuments()}`)

  // 1. Group docs by osm key, oldest first, to find duplicates.
  const docs = await discovered
    .find({}, {
      projection: {
        osm_key: 1,
        'features.properties.osm': 1,
        'features.properties.trailGeometry': 1,
        'features.properties.dateCopiedFromOsm': 1,
        'features.geometry.coordinates': 1,
      },
    })
    .sort({ 'features.0.properties.dateCopiedFromOsm': 1, _id: 1 })
    .toArray()
  const seen = new Set()
  const duplicateIds = []
  const updates = []
  docs.forEach((doc) => {
    const key = doc.osm_key ?? keyFor(doc)
    if (!key) {
      error(`doc ${doc._id} has no osm id, leaving as-is`)
      return
    }
    if (seen.has(key)) {
      duplicateIds.push(doc._id)
      return
    }
    seen.add(key)
    const $set = {}
    if (!doc.osm_key) $set.osm_key = key
    if (!doc.features[0].properties.trailGeometry) {
      const geometry = buildTrailGeometry(toMultiLineCoords(doc.features[0].geometry))
      if (geometry) {
        $set[TRAIL_GEOMETRY_KEY] = geometry
      } else {
        error(`doc ${doc._id} (${key}) has no usable coordinates for trailGeometry`)
      }
    }
    if (Object.keys($set).length > 0) {
      updates.push({ updateOne: { filter: { _id: doc._id }, update: { $set } } })
    }
  })
  log(`duplicates to delete: ${duplicateIds.length}`)
  log(`docs to backfill: ${updates.length}`)
  if (dryRun) return

  // 2. Remove duplicates, 3. backfill fields.
  if (duplicateIds.length > 0) {
    const del = await discovered.deleteMany({ _id: { $in: duplicateIds } })
    log(`deleted: ${del.deletedCount}`)
  }
  if (updates.length > 0) {
    const upd = await discovered.bulkWrite(updates, { ordered: false })
    log(`backfilled: ${upd.modifiedCount}`)
  }

  // 4. Indexes.
  const uniq = await discovered.createIndex(
    { osm_key: 1 },
    { unique: true, partialFilterExpression: { osm_key: { $type: 'string' } } },
  )
  log(`created index: ${uniq}`)
  const geo = await discovered.createIndex({ [TRAIL_GEOMETRY_KEY]: '2dsphere' })
  log(`created index: ${geo}`)
  log(`docs after: ${await discovered.countDocuments()}`)
}

try {
  await migrate()
} catch (e) {
  error('discovered collection migration failed')
  error(e)
  process.exitCode = 1
} finally {
  await mongoClient.client.close()
  // osmDBQueries.js imports the postgres client, which holds the event loop open.
  const { sql } = await import('../../daos/impl/postgres/postgres-client.js')
  await sql.end({ timeout: 1 })
}
