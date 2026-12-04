/**
 * @summary One-off migration for the mongodb walks collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Rename features[0].properties.location field to ...geocode on existing docs,
 * then create the unique geospatial index in the old ...location field with geojson
 * Point document.
 * Usage: DEBUG=* node src/utils/migrations/rename-location-field-to-geocode.js [--dry-run]
 * @file src/utils/migrations/rename-location-field-to-geocode.js
 */

import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { _log, _error } from '../logging.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(`${__dirname}/../../..`)

const log = _log.extend('utils:rename-location-field')
const error = _error.extend('utils:rename-location-field')
const dryRun = process.argv.includes('--dry-run')

async function migrate() {
  const walks = mongoClient.client.db().collection('walks')
  log(`dry run: ${dryRun}`)
  log(`docs before: ${await walks.countDocuments()}`)

  // 1. Grab all the saved walks and dump them into tmp/saved-walks.json.
  let file
  try {
    const walksDump = await walks.find({}).toArray()
    file = path.resolve(appRoot, 'tmp', 'saved-walks.json')
    log('saving walks collection dump to file:', file)
    writeFileSync(file, JSON.stringify(walksDump), { encoding: 'utf-8' })
  } catch (e) {
    error(`Failed to write saved walks geojsons to file ${file}.`)
    error(e)
    throw new Error(e)
  }

  // 2. Rename existing locaction field to geocode and create a new location
  // field that is a geojson { type: 'Point', coordinates: [lon, lat] }
  if (!dryRun) {
    try {
      log('about to $rename the location field to geocode')
      const docs = await walks
        .updateMany(
          { 'features.properties.location': { $ne: null } },
          {
            $rename: { 'features.properties.location': 'features.0.properties.geocode' },
          },
        )
      log(`docs found: ${docs}`)
    } catch (e) {
      error('Failed to $rename location field to geocode.')
      error(e)
      throw new Error(e)
    }
    try {
      log('about to $set the location field to first element of coordinates array.')
      const docs = await walks
        .updateMany(
          { 'features.properties.location': { $ne: null } },
          {
            $set: {
              'features.properties.location': {
                type: 'Point',
                coordinates: { $arrayElemAt: ['$features.geometry.coordinates', 0] },
              },
            },
          },
        )
      log(`docs found: ${docs}`)
    } catch (e) {
      error('Failed to $set location field to first element of coordinates array.')
      error(e)
      throw new Error(e)
    }
  }
  if (dryRun) return

  log(`docs after: ${await walks.countDocuments()}`)
}

try {
  await migrate()
} catch (e) {
  error('walks collection migration failed')
  error(e)
  process.exitCode = 1
} finally {
  await mongoClient.client.close()
  // osmDBQueries.js imports the postgres client, which holds the event loop open.
  const { sql } = await import('../../daos/impl/postgres/postgres-client.js')
  await sql.end({ timeout: 1 })
}
