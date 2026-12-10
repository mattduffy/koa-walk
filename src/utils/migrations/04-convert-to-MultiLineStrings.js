/**
 * @summary One-off migration for the mongodb walks collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Refactor the geojson geometry type property from LineString to
 * MultiLineString, wrapping the existing coordinates array as the single segment.
 *
 * Migration pattern (follow for future schema migrations):
 *   1. back up the collection to a lossless EJSON file (always, before any write),
 *   2. select docs with an idempotent filter (old version AND old shape),
 *   3. $set only the fields that change,
 *   4. verify every changed doc against its backup copy,
 *   5. last step: update the global schema version in the app collection.
 *
 * Usage:
 *   DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js --dry-run
 *   DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js
 *   DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js --backup-collection
 *   DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js --dump
 *   DEBUG=* node src/utils/migrations/04-convert-to-MultiLineStrings.js --restore
 * --restore loads the backup file into a new `restored-walks-<version>` collection.  To roll
 * back, drop (or rename) `walks`, then rename the restored collection to `walks`, e.g. in
 * mongosh: db['restored-walks-0.3'].renameCollection('walks', true), recreate the walks
 * indexes, and set app.walkSchema back to the previous version.
 * @file src/utils/migrations/04-convert-to-MultiLineStrings.js
 */

import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { BSON } from 'mongodb'
import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { _log, _error } from '../logging.js'
import { App } from '../../models/app.js'

const { EJSON } = BSON
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(`${__dirname}/../../..`)

const l = _log.extend('utils:convert-to-MultiLineString')
const e = _error.extend('utils:convert-to-MultiLineString')
const dryRun = process.argv.includes('--dry-run')
const restore = process.argv.includes('--restore')
const dump = process.argv.includes('--dump')
const backupCollection = process.argv.includes('--backup-collection')

const SITE = 'Walk'
const appCollection = mongoClient.client.db().collection('app')
const walks = mongoClient.client.db().collection('walks')
const CURRENT_VERSION = await App.collectionVersion(appCollection, SITE, 'walk')
l('current_version', CURRENT_VERSION)
const NEW_VERSION = 0.4

const backupFile = path.resolve(appRoot, 'tmp', `saved-walks-${CURRENT_VERSION}.ejson`)
const restoreFile = backupFile
const dumpFile = path.resolve(appRoot, 'tmp', `saved-walks-${NEW_VERSION}.ejson`)

// Idempotent selection: old version AND still a LineString.  Walks with no version field
// (early testing) never match $lt and are intentionally left alone.  The type check keeps
// walks already saved as MultiLineString by the new client (stamped with the old version)
// from being wrapped a second time.
const toConvert = {
  'features.0.properties.version': { $lt: NEW_VERSION },
  'features.0.geometry.type': 'LineString',
}

function toEJSON(docs) {
  return EJSON.stringify(docs, { relaxed: false })
}

// relaxed: false keeps exact BSON types (Double vs Int32, etc.) for restoring.
// relaxed: true yields plain JS numbers, comparable with docs read through the driver.
function fromEJSON(text, relaxed = false) {
  return EJSON.parse(text, { relaxed })
}

// Plain, comparable representation of a doc (ObjectId -> { $oid }, Date -> { $date }).
function plain(doc) {
  return EJSON.serialize(doc, { relaxed: true })
}

async function restoreWalks() {
  const log = l.extend(':restoreWalks()')
  const error = e.extend(':restoreWalks()')
  const restored = mongoClient.client.db().collection(`restored-walks-${CURRENT_VERSION}`)
  log(`restore: ${restore}`)
  log(`docs before: ${await restored.countDocuments()}`)
  try {
    log(`file path: ${restoreFile}`)
    const docs = fromEJSON(readFileSync(restoreFile, 'utf-8'))
    const result = await restored.insertMany(docs)
    log(`restored ${result.insertedCount} docs into ${restored.collectionName}`)
  } catch (err) {
    error('Failed to restore walks data.')
    error(err)
    throw new Error(err)
  }
}

/**
 * Write the whole walks collection to a lossless (canonical EJSON) backup file.
 * @return {Object[]} The backed up docs, re-parsed from the file to prove it is restorable.
 */
async function backupWalks() {
  const log = l.extend(':backupWalks()')
  const error = e.extend(':backupWalks()')
  log(`docs before: ${await walks.countDocuments()}`)
  try {
    const walksDump = await walks.find({}).toArray()
    log('saving walks collection backup to file:', backupFile)
    writeFileSync(backupFile, toEJSON(walksDump), { encoding: 'utf-8' })
    const reread = fromEJSON(readFileSync(backupFile, 'utf-8'), true)
    if (reread.length !== walksDump.length) {
      throw new Error(`backup has ${reread.length} docs, collection has ${walksDump.length}`)
    }
    log(`backed up ${reread.length} docs`)
    return reread
  } catch (err) {
    error('Failed to backup the Walks collection.')
    error(err)
    throw new Error(err)
  }
}

async function dumpWalks() {
  const log = l.extend(':dumpWalks()')
  const error = e.extend(':dumpWalks()')
  log(`dump walks: ${dump}`)
  try {
    const newVersion = { 'features.0.properties.version': NEW_VERSION }
    const walksDump = await walks.find(newVersion).toArray()
    log(`saving ${walksDump.length} v${NEW_VERSION} walks to file:`, dumpFile)
    writeFileSync(dumpFile, toEJSON(walksDump), { encoding: 'utf-8' })
  } catch (err) {
    error(`Failed to write saved walks geojsons to file ${dumpFile}.`)
    error(err)
    throw new Error(err)
  }
}

async function report(log) {
  const counts = await walks.aggregate([
    {
      $group: {
        _id: {
          version: { $first: '$features.properties.version' },
          type: { $first: '$features.geometry.type' },
        },
        n: { $sum: 1 },
      },
    },
    { $sort: { '_id.version': 1 } },
  ]).toArray()
  counts.forEach((c) => log(
    `version: ${c._id.version ?? '(none)'}, type: ${c._id.type}, docs: ${c.n}`,
  ))
}

/**
 * Undo the conversion on a migrated doc, so it can be compared with its backup copy.
 * @param {Object} doc - Migrated walk doc, in plain (relaxed EJSON) form.
 * @param {Number} oldVersion - The version value from the backup copy.
 * @return {Object} A copy shaped like the pre-migration doc.
 */
function unconvert(doc, oldVersion) {
  const copy = structuredClone(doc)
  const [segment] = copy.features[0].geometry.coordinates
  copy.features[0].geometry.type = 'LineString'
  copy.features[0].geometry.coordinates = segment
  copy.features[0].properties.version = oldVersion
  return copy
}

async function verify(backupById, convertedIds) {
  const log = l.extend(':verify()')
  const error = e.extend(':verify()')
  const remaining = await walks.countDocuments(toConvert)
  if (remaining !== 0) throw new Error(`${remaining} docs still match the conversion filter`)
  const after = await walks.find({}).toArray()
  let diffs = 0
  after.forEach((doc) => {
    const id = doc._id.toHexString()
    const before = backupById.get(id)
    if (!before) {
      error(`doc ${id} is not in the backup (saved during migration?)`)
      diffs += 1
      return
    }
    let actual = plain(doc)
    if (convertedIds.has(id)) {
      const g = doc.features[0].geometry
      const ok = g.type === 'MultiLineString'
        && g.coordinates.length === 1
        && Array.isArray(g.coordinates[0][0])
        && doc.features[0].properties.version === NEW_VERSION
      if (!ok) {
        error(`doc ${id} is not a single segment v${NEW_VERSION} MultiLineString`)
        diffs += 1
      }
      actual = unconvert(actual, before.features[0].properties.version)
    }
    if (!isDeepStrictEqual(plain(before), actual)) {
      error(`doc ${id} has unexpected changes`)
      diffs += 1
    }
  })
  if (after.length !== backupById.size) {
    error(`doc count changed: ${backupById.size} before, ${after.length} after`)
    diffs += 1
  }
  if (diffs > 0) throw new Error(`verification failed with ${diffs} problems`)
  log(`verified ${after.length} docs: ${convertedIds.size} converted, `
    + `${after.length - convertedIds.size} unchanged, no other changes`)
}

async function migrate() {
  const log = l.extend(':migrate()')
  const error = e.extend(':migrate()')
  log(`dry run: ${dryRun}`)
  log(`app.walkSchema: ${CURRENT_VERSION}, new version: ${NEW_VERSION}`)
  await report(log)
  const pending = await walks.countDocuments(toConvert)
  log(`docs to convert: ${pending}`)
  if (CURRENT_VERSION !== null && CURRENT_VERSION >= NEW_VERSION) {
    log(`app.walkSchema is already ${CURRENT_VERSION}, nothing to do.`)
    return
  }
  if (dryRun) return

  // 1. Lossless backup, always, before any write.
  const backup = await backupWalks()
  const backupById = new Map(backup.map((d) => [d._id.toHexString(), d]))

  // 2 & 3. Convert, $set-ing only the three changed fields.
  const docs = await walks.find(toConvert, {
    projection: { 'features.geometry.coordinates': 1 },
  }).toArray()
  const ops = docs.map((doc) => ({
    updateOne: {
      filter: { _id: doc._id, 'features.0.geometry.type': 'LineString' },
      update: {
        $set: {
          'features.0.geometry.type': 'MultiLineString',
          'features.0.geometry.coordinates': [doc.features[0].geometry.coordinates],
          'features.0.properties.version': NEW_VERSION,
        },
      },
    },
  }))
  const convertedIds = new Set(docs.map((d) => d._id.toHexString()))
  if (ops.length > 0) {
    try {
      log('converting geometry type from LineString to MultiLineString')
      const result = await walks.bulkWrite(ops, { ordered: true })
      log(`matched: ${result.matchedCount}, modified: ${result.modifiedCount}`)
    } catch (err) {
      error('Failed to convert geometry type to MultiLineString.')
      error(err)
      throw new Error(err)
    }
  }

  // 4. Verify against the backup before touching the global schema version.
  await verify(backupById, convertedIds)
  await report(log)

  // 5. Last step: update the globally stored walk schema version.
  const matched = await App.updateCollectionVersion(appCollection, SITE, 'walk', NEW_VERSION)
  const stored = await App.collectionVersion(appCollection, SITE, 'walk')
  if (matched !== 1 || stored !== NEW_VERSION) {
    throw new Error(`failed to update app.walkSchema (matched ${matched}, now ${stored})`)
  }
  log(`app.walkSchema updated to ${stored}`)
}

try {
  if (backupCollection) {
    await backupWalks()
  }
  if (dump) {
    await dumpWalks()
  } else if (restore) {
    if (!existsSync(restoreFile)) throw new Error(`no backup file: ${restoreFile}`)
    await restoreWalks()
  } else if (!backupCollection) {
    await migrate()
  }
} catch (err) {
  e('walks collection migration failed')
  e(err)
  process.exitCode = 1
} finally {
  await mongoClient.client.close()
}
