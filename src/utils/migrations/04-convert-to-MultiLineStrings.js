/**
 * @summary One-off migration for the mongodb walks collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Refactor the geojson type property from LineString to MultiLineString.
 * @file src/utils/migrations/04-convert-to-MultiLineStrings.js
 * Usage: DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js [--dry-run]
 */

import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { _log, _error } from '../logging.js'
import { App } from '../../models/app.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(`${__dirname}/../../..`)

const l = _log.extend('utils:convert-to-MultiLineString')
const e = _error.extend('utils:convert-to-MultiLineString')
const dryRun = process.argv.includes('--dry-run')
const restore = process.argv.includes('--restore')
const dump = process.argv.includes('--dump')
const backupCollection = process.argv.includes('--backup-collection')

// const CURRENT_VERSION = 0.3
const db = mongoClient.client.db().collection('app')
const CURRENT_VERSION = await App.collectionVersion(db, 'Walk', 'walk')
l('current_version', CURRENT_VERSION)
const NEW_VERSION = 0.4

const backupFile = path.resolve(appRoot, 'tmp', `saved-walks-${CURRENT_VERSION}.json`)
const restoreFile = path.resolve(appRoot, 'tmp', `saved-walks-${CURRENT_VERSION}.json`)
const dumpFile = path.resolve(appRoot, 'tmp', `saved-walks-${NEW_VERSION}.json`)

async function restoreWalks() {
  const log = l.extend(':restoreWalks()')
  const error = e.extend(':restoreWalks()')
  const restored = mongoClient.client.db().collection(`restored-walks-${CURRENT_VERSION}`)
  log(`restore: ${restore}`)
  log(`docs before: ${await restored.countDocuments()}`)
  try {
    // const filepath = path.resolve(appRoot, 'tmp', 'saved-walks.json')
    const filepath = restoreFile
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
  } catch (err) {
    error('Failed to restore walks data.')
    error(err)
    throw new Error(err)
  }
}

async function backupWalks() {
  const log = l.extend(':backupWalks()')
  const error = e.extend(':backupWalks()')
  const walks = mongoClient.client.db().collection('walks')
  log(`dump walks: ${backupCollection}`)
  log(`docs before: ${await walks.countDocuments()}`)

  let file
  // 1. Grab all the saved walks and dump them into tmp/saved-walks-{CURRENT_VERSION}.json.
  try {
    const wholeCollection = { }
    const walksDump = await walks.find(wholeCollection).toArray()
    // file = path.resolve(appRoot, 'tmp', `saved-walks-${CURRENT_VERSION}.json`)
    file = backupFile
    log('saving walks collection dump to file:', file)
    writeFileSync(file, JSON.stringify(walksDump), { encoding: 'utf-8' })
  } catch (err) {
    error('Failed to backup the Walks collection.')
    error(err)
    throw new Error(err)
  }
}

async function dumpWalks() {
  const log = l.extend(':dumpWalks()')
  const error = e.extend(':dumpWalks()')
  const walks = mongoClient.client.db().collection('walks')
  log(`dump walks: ${dump}`)
  log(`docs before: ${await walks.countDocuments()}`)

  // 1. Grab all the saved walks and dump them into tmp/saved-walks.json.
  let file
  try {
    const lessThanVersion04 = { 'eatures.0.properties.version': { $lt: NEW_VERSION } }
    const walksDump = await walks.find(lessThanVersion04).toArray()
    // file = path.resolve(appRoot, 'tmp', `saved-walks-${CURRENT_VERSION}.json`)
    file = dumpFile
    log('saving walks collection dump to file:', file)
    writeFileSync(file, JSON.stringify(walksDump), { encoding: 'utf-8' })
  } catch (err) {
    error(`Failed to write saved walks geojsons to file ${file}.`)
    error(err)
    throw new Error(err)
  }
}

async function migrate() {
  const log = l.extend(':migrate()')
  const error = e.extend(':migrate()')
  const walks = mongoClient.client.db().collection('walks')
  log(`dry run: ${dryRun}`)
  log(`docs before: ${await walks.countDocuments()}`)

  // 1. Create a new field named
  //    features[0]properties.geocode and set the value to the
  //    current value of features[0]properties.location.
  if (!dryRun) {
    try {
      log('about to convert geometry type from LineString to MultiLineString')
      const lessThanVersion = { 'features[0].properties.version': { $lt: NEW_VERSION } }
      const docs = await walks.find(lessThanVersion).toArray()
      await Promise.all(
        docs.map(async (doc) => {
          const myDoc = doc
          myDoc.features[0].properties.version = NEW_VERSION
          myDoc.features[0].geometry.type = 'MultiLineString'
          myDoc.features[0].geometry.coordinates = [doc.features[0].geometry.coordinates]
          await walks.replaceOne({ _id: doc._id }, myDoc)
        }),
      )
      log('docs found', docs)
    } catch (err) {
      error('Failed to convert geometry type to MultiLineString.')
      error(err)
      throw new Error(err)
    }
    try {
      // await updateVersionNumber('walk')
      await App.updateCollectionVersion(db, 'Walk', 'walk', NEW_VERSION)
    } catch (err) {
      error('Failed to update walk schema version number.')
      error(err)
      throw new Error(err)
    }
  }
  if (dryRun) return

  log(`docs after: ${await walks.countDocuments()}`)
}

try {
  if (backupCollection) {
    await backupWalks()
  }
  if (dump) {
    await dumpWalks()
  } else if (restore) {
    await restoreWalks()
  } else {
    await migrate()
  }
} catch (err) {
  e('walks collection migration failed')
  e(err)
  process.exitCode = 1
} finally {
  await mongoClient.client.close()
  // osmDBQueries.js imports the postgres client, which holds the event loop open.
  const { sql } = await import('../../daos/impl/postgres/postgres-client.js')
  await sql.end({ timeout: 1 })
}
