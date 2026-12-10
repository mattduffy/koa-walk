/**
 * @summary One-off migration for the mongodb discovered (cached osm trails) collection.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Cached osm trails were saved as LineStrings built by naively concatenating
 * relation member ways, which draws long straight lines between disconnected or reversed
 * ways.  Trails are now built as MultiLineStrings (see chainMemberWays()).  The collection
 * is only a cache, so it is emptied and repopulated by the next discover requests.
 * Follows the migration pattern described in 04-convert-to-MultiLineStrings.js:
 *   1. back up the collection to a lossless EJSON file (always, before any write),
 *   2. delete the cached trails (indexes are kept),
 *   3. verify,
 *   4. last step: update app.trailSchema.
 * Usage:
 *   DEBUG=* node src/utils/migrations/05-reset-discovered-cache.js --dry-run
 *   DEBUG=* node src/utils/migrations/05-reset-discovered-cache.js
 *   DEBUG=* node src/utils/migrations/05-reset-discovered-cache.js --restore
 * --restore loads the backup file into a new `restored-discovered-<version>` collection.
 * @file src/utils/migrations/05-reset-discovered-cache.js
 */

import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BSON } from 'mongodb'
import * as mongoClient from '../../daos/impl/mongodb/mongo-client.js'
import { _log, _error } from '../logging.js'
import { App } from '../../models/app.js'

const { EJSON } = BSON
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const appRoot = path.resolve(`${__dirname}/../../..`)

const l = _log.extend('utils:reset-discovered-cache')
const e = _error.extend('utils:reset-discovered-cache')
const dryRun = process.argv.includes('--dry-run')
const restore = process.argv.includes('--restore')

const SITE = 'Walk'
const appCollection = mongoClient.client.db().collection('app')
const discovered = mongoClient.client.db().collection('discovered')
const CURRENT_VERSION = await App.collectionVersion(appCollection, SITE, 'trail')
l('current_version', CURRENT_VERSION)
const NEW_VERSION = 0.3

const backupFile = path.resolve(appRoot, 'tmp', `discovered-${CURRENT_VERSION}.ejson`)

async function restoreDiscovered() {
  const log = l.extend(':restoreDiscovered()')
  const restored = mongoClient.client.db().collection(`restored-discovered-${CURRENT_VERSION}`)
  if (!existsSync(backupFile)) throw new Error(`no backup file: ${backupFile}`)
  const docs = EJSON.parse(readFileSync(backupFile, 'utf-8'), { relaxed: false })
  const result = await restored.insertMany(docs)
  log(`restored ${result.insertedCount} docs into ${restored.collectionName}`)
}

async function backupDiscovered() {
  const log = l.extend(':backupDiscovered()')
  const docs = await discovered.find({}).toArray()
  writeFileSync(backupFile, EJSON.stringify(docs, { relaxed: false }), { encoding: 'utf-8' })
  const reread = EJSON.parse(readFileSync(backupFile, 'utf-8'), { relaxed: true })
  if (reread.length !== docs.length) {
    throw new Error(`backup has ${reread.length} docs, collection has ${docs.length}`)
  }
  log(`backed up ${reread.length} docs to ${backupFile}`)
}

async function migrate() {
  const log = l.extend(':migrate()')
  const types = await discovered.aggregate([
    { $group: { _id: { $first: '$features.geometry.type' }, n: { $sum: 1 } } },
  ]).toArray()
  log(`app.trailSchema: ${CURRENT_VERSION}, new version: ${NEW_VERSION}`)
  types.forEach((t) => log(`cached trails with geometry type ${t._id}: ${t.n}`))
  if (CURRENT_VERSION !== null && CURRENT_VERSION >= NEW_VERSION) {
    log(`app.trailSchema is already ${CURRENT_VERSION}, nothing to do.`)
    return
  }
  if (dryRun) return

  // 1. Lossless backup, always, before any write.
  await backupDiscovered()
  const indexesBefore = (await discovered.indexes()).map((i) => i.name).sort()

  // 2. Empty the cache.
  const deleted = await discovered.deleteMany({})
  log(`deleted ${deleted.deletedCount} cached trails`)

  // 3. Verify: empty, indexes untouched.
  const remaining = await discovered.countDocuments()
  const indexesAfter = (await discovered.indexes()).map((i) => i.name).sort()
  if (remaining !== 0) throw new Error(`${remaining} docs remain in discovered`)
  if (indexesBefore.join() !== indexesAfter.join()) {
    throw new Error(`indexes changed: ${indexesBefore} -> ${indexesAfter}`)
  }
  log(`indexes kept: ${indexesAfter.join(', ')}`)

  // 4. Last step: update the globally stored trail schema version.
  const matched = await App.updateCollectionVersion(appCollection, SITE, 'trail', NEW_VERSION)
  const stored = await App.collectionVersion(appCollection, SITE, 'trail')
  if (matched !== 1 || stored !== NEW_VERSION) {
    throw new Error(`failed to update app.trailSchema (matched ${matched}, now ${stored})`)
  }
  log(`app.trailSchema updated to ${stored}`)
}

try {
  if (restore) {
    await restoreDiscovered()
  } else {
    await migrate()
  }
} catch (err) {
  e('discovered collection migration failed')
  e(err)
  process.exitCode = 1
} finally {
  await mongoClient.client.close()
}
