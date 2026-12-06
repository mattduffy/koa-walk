/**
 * @summary One-off migration for the mongodb walks collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Rename features[0].properties.location field to ...geocode on existing docs,
 * then create the unique geospatial index in the old ...location field with geojson
 * Point document.
 * Usage: DEBUG=* node src/utils/migrations/03-rename-location-field-to-geocode.js [--dry-run]
 * @file src/utils/migrations/03-rename-location-field-to-geocode.js
 */

import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { _log, _error } from '../logging.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(`${__dirname}/../../..`)

const log = _log.extend('utils:rename-location-field')
const error = _error.extend('utils:rename-location-field')
const dryRun = process.argv.includes('--dry-run')
const restore = process.argv.includes('--restore')
const dump = process.argv.includes('--dump')
const doLocation = process.argv.includes('--location')
const doGeocode = process.argv.includes('--geocode')

const VERSION = 0.3

async function restoreWalks() {
  const restored = mongoClient.client.db().collection('restored')
  log(`restore: ${restore}`)
  log(`docs before: ${await restored.countDocuments()}`)
  try {
    const filepath = path.resolve(appRoot, 'tmp', 'saved-walks.json')
    log(`file path: ${filepath}`)
    const data = readFileSync(filepath, 'utf-8')
    const jsonData = JSON.parse(data)
    const insertModels = jsonData.map((doc) => {
      const myDoc = doc
      // log(`_id: ${doc._id}, userId: ${doc.userId}`)
      const _id = new mongoClient.ObjectId(doc._id)
      const userId = (doc.userId !== 'annonymous')
        ? new mongoClient.ObjectId(doc.userId) : doc.userId
      myDoc._id = _id
      myDoc.userId = userId
      const walk = {
        insertOne: {
          document: myDoc,
        },
      }
      // log(`myDoc._id: ${myDoc._id}, myDoc.userId: ${myDoc.userId}`)
      return walk
    })
    const result = await restored.bulkWrite(insertModels)
    log(result)
  } catch (e) {
    error('Failed to restore walks data.')
    error(e)
    throw new Error(e)
  }
}

async function dumpWalks() {
  const walks = mongoClient.client.db().collection('walks')
  log(`dump walks: ${dump}`)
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
}

async function migrate() {
  const walks = mongoClient.client.db().collection('walks')
  log(`dry run: ${dryRun}`)
  log(`docs before: ${await walks.countDocuments()}`)

  // 1. Create a new field named
  //    features[0]properties.geocode and set the value to the
  //    current value of features[0]properties.location.
  if (doGeocode && !dryRun) {
    try {
      log('about to copy the location field to geocode')
      const lessThanVersion = { 'features[0].properties.version': { $lt: VERSION } }
      const docs = await walks.find(lessThanVersion).toArray()
      await Promise.all(
        docs.map(async (doc) => {
          // log(`myDoc location: ${doc.features[0].properties.location}`)
          const myDoc = doc
          myDoc.features[0].properties.version = VERSION
          myDoc.features[0].properties.geocode = doc.features[0].properties.location
          // log(`myDoc geocode: ${doc.features[0].properties.geocode}`)
          await walks.replaceOne({ _id: doc._id }, myDoc)
        }),
      )
      log('docs found', docs)
    } catch (e) {
      error('Failed to $rename location field to geocode.')
      error(e)
      throw new Error(e)
    }
  }
  if (doLocation && !dryRun) {
    // 2. Change the current value of
    //    features[0]properties.location to a new value of
    //    { type: 'Point', coordinates: [<lon>, <lat>] }
    //    where the coordinates value is the first to elements (longitude and latitude)
    //    values of the first element in the features[0]geometry.coordinates array.
    try {
      log('about to change the location field to geojson Point value.')
      const equalsVersion = { 'features[0].properties.version': { $eq: VERSION } }
      const docs = await walks.find(equalsVersion).toArray()
      await Promise.all(
        docs.map(async (doc) => {
          const myDoc = doc
          myDoc.features[0].properties.version = VERSION
          myDoc.features[0].properties.location = {
            type: 'Point',
            coordinates: [
              myDoc.features[0].geometry.coordinates[0][0],
              myDoc.features[0].geometry.coordinates[0][1],
            ],
          }
          await walks.replaceOne({ _id: doc._id }, myDoc)
        }),
      )
      log('docs found', docs)
    } catch (e) {
      error('Failed to $set location field to $firstN element of coordinates array.')
      error(e)
      throw new Error(e)
    }
  }
  if (dryRun) return

  log(`docs after: ${await walks.countDocuments()}`)
}

try {
  if (dump) {
    await dumpWalks()
  } else if (restore) {
    await restoreWalks()
  } else {
    await migrate()
  }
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
