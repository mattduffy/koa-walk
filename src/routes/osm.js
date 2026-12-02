/**
 * @summary Koa router for the openstreetmap queries.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description The router for the openstreetmap query URLs.
 * @file src/routes/osm.js
 */

import Router from '@koa/router'
import { ulid } from 'ulid'
import { ObjectId } from 'mongodb'
import { pointDistance } from '@mattduffy/calories'
import { ramerDouglasPeucker } from '@mattduffy/calories/rdp.js'
import { createAccessToken } from '../utils/accessTokens.js'
import { _log, _error } from '../utils/logging.js'
// import * as mongoClient from '../daos/impl/mongodb/mongo-client.js'
import { findTrailsQueryV1 } from '../utils/osmSqlQueries.js'
import {
  addIpToSession,
  doTokensMatch,
  processFormData,
  // hasFlash,
} from './middlewares.js'

const osmLog = _log.extend('walk:osm')
const osmError = _error.extend('walk:osm')
/* eslint-disable-next-line no-unused-vars */
function sanitize(param) {
  // fill in with some effective input scubbing logic
  if (!param) osmError('missing param')
  return param
}

const GEOJSON_VERSION = 0.2
const PAGE_LIMIT = 8

const geojsonTemplate = {
  _id: null,
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        id: null,
        version: 0.2,
        osm: {
          route_name: null,
          relation_id: null,
          relation_tags_type: null,
          relation_tags_route: null,
          relation_tags_source: null,
        },
        meta: {},
        dateCopiedFromOsm: null,
        name: null,
        geocode: null,
        location: {
          type: 'Point',
          coordinates: [],
        },
        startPosition: {
          longitude: null,
          latitude: null,
          accuracy: null,
          altitude: null,
          heading: null,
        },
        endPosition: {
          longitude: null,
          latitude: null,
          accuracy: null,
          altitude: null,
          heading: null,
          timestamp: null,
          distance: null,
        },
        highestElevation: null,
        lowestElevation: null,
        changeInElevation: null,
        terrain: {
          value: null,
          text: null,
        },
      },
      geometry: {
        type: 'LineString',
        coordinates: [],
      },
    },
  ],
}

function calculateDistance(track) {
  const log = osmLog.extend('calculateDistance')
  // const err = osmError.extend('calculateDistance')
  log('calculateDistance(track)')
  log('track.length', track.length)
  if (track.length < 1) {
    log('returning null')
    return null
  }
  if (track.length < 2) {
    log('returning 0')
    return 0
  }
  let distance = 0
  track.map((c, i) => {
    // call pointDistance(p1, p2, u = 'metric')
    // p1 is track[i], p2 is track[i + 1]
    let next
    if (i <= track.length - 2) {
      next = pointDistance(
        { longitude: track[i][0], latitude: track[i][1] },
        { longitude: track[i + 1][0], latitude: track[i + 1][1] },
      )
    } else {
      next = 0
    }
    // log(`i: ${i}, next: ${next}`)
    distance += next
    return 0
  })
  log('computed distance:', distance)
  return distance
}

async function mapkitReverseGeocode(coord, token) {
  const log = osmLog.extend('mapkitReverseGeocode')
  const err = osmError.extend('mapkitReverseGeocode')
  let formattedAddress = null
  try {
    // const token = await createAccessToken('server_api')
    const { latitude, longitude } = coord
    const url = 'https://maps-api.apple.com/v1/reverseGeocode'
      + `?loc=${latitude}%2C${longitude}&lang=en-US`
    log('mapkit reverse geocode url', url)
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    // log('fetch res', res)
    const json = await res.json()
    // log('mapkit reverse geocode response', json)
    formattedAddress = json.results?.[0]?.formattedAddressLines.join(', ') ?? null
    return formattedAddress
  } catch (e) {
    err('mapkit server_api reverse geocode lookup failed for location', coord)
    err(e)
  }
  return formattedAddress
}

const EPSILON = 3.0
async function convertOsmToGeojson(t, token) {
  const log = osmLog.extend('convertOsmToGeojson')
  const err = osmError.extend('convertOsmToGeojson')
  const tmp = {
    geojson: structuredClone(geojsonTemplate),
    distance_meters: t.distance_meters,
  }
  tmp.geojson._id = new ObjectId()
  tmp.geojson.type = 'FeatureCollection'
  tmp.geojson.features[0].properties.version = GEOJSON_VERSION
  tmp.geojson.features[0].properties.osm.route_name = t.route_name
  tmp.geojson.features[0].properties.osm.relation_id = t.relation_id
  tmp.geojson.features[0].properties.osm.relation_tags = t.relation_tags
  tmp.geojson.features[0].properties.meta.source = 'OpenStreetMaps'
  tmp.geojson.features[0].properties.dateCopiedFromOsm = Date.now()
  tmp.geojson.features[0].properties.name = t.route_name ?? 'Unnamed trail'
  const { lon, lat } = t.sequenced_coordinates[0]
  tmp.geojson.features[0].properties.location.coordinates.push(Number.parseFloat(lon, 10))
  tmp.geojson.features[0].properties.location.coordinates.push(Number.parseFloat(lat, 10))
  tmp.geojson.features[0].properties.highestElevation = undefined
  tmp.geojson.features[0].properties.lowestElevation = undefined
  tmp.geojson.features[0].properties.changeInElevation = undefined
  tmp.geojson.features[0].properties.startPosition = {
    latitude: t.sequenced_coordinates[0].lat,
    longitude: t.sequenced_coordinates[0].lon,
    accuracy: null,
  }
  const len = t.sequenced_coordinates.length
  tmp.geojson.features[0].properties.endPosition = {
    latitude: t.sequenced_coordinates[len - 2].lat,
    longitude: t.sequenced_coordinates[len - 2].lon,
    accuracy: null,
  }
  tmp.geojson.features[0].geometry.type = 'LineString'
  // log('osm trail length:                         ', t.sequenced_coordinates.length)
  tmp.geojson.features[0].geometry.coordinates = ramerDouglasPeucker(t.sequenced_coordinates
    .map((c) => [c.lon, c.lat, null, null, null, null]), EPSILON)
  const calculatedDistance = calculateDistance(
    tmp.geojson.features[0].geometry.coordinates,
  )
  // log('calculated distance', calculatedDistance)
  tmp.geojson.features[0].properties.distance = calculatedDistance
  try {
    const location = {
      latitude: t.sequenced_coordinates[0].lat,
      longitude: t.sequenced_coordinates[0].lon,
    }
    log('calling mapkitReverseGeocode(coordinate)', location)
    const geocode = await mapkitReverseGeocode(location, token)
    log(`geocode: ${geocode}`)
    tmp.geojson.features[0].properties.geocode = geocode
  } catch (e) {
    const msg = 'failed to reverse geoocode location from mapkit server_api'
    err(msg)
    err(e)
  }
  return tmp
}

const router = new Router()

router.use(async (ctx, next) => {
  ctx.startTime = Date.now()
  await next()
})

router.post(
  'discoverPost',
  '/api/v1/osm/trails/:type/:lon/:lat/:radius{/:page}',
  async (ctx) => {
    ctx.status = 418
  },
)

router.put(
  'discoverPut',
  '/api/v1/osm/trails/:type/:lon/:lat/:radius{/:page}',
  async (ctx) => {
    ctx.status = 418
  },
)

router.delete(
  'discoverPut',
  '/api/v1/osm/trails/:type/:lon/:lat/:radius{/:page}',
  async (ctx) => {
    ctx.status = 418
  },
)

router.get(
  'discover',
  '/api/v1/osm/trails/:type/:lon/:lat/:radius{/:page}',
  addIpToSession,
  processFormData,
  async (ctx) => {
    const log = osmLog.extend('search')
    const err = osmError.extend('search')
    log('params', ctx.params)
    log('body', ctx.request.body)
    const [csrfTokenHidden] = ctx.request.body.csrfTokenHidden ?? '0000'
    log(`csrfTokenHidden: ${csrfTokenHidden}`)
    const newCsrfToken = ulid()
    if (doTokensMatch(ctx)) {
      ctx.session.csrfToken = newCsrfToken
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
      let type
      const match = /^(?<type>hiking|walking|running|fitness_trail|foot)$/i
        .exec(ctx.params.type)
      if (!match) {
        ctx.throw(400, 'Invalid type value.')
      } else {
        type = match.groups.type
      }
      let longitude
      if (!/^[+-]?[\d]{1,3}.[\d]{1,}$/.test(ctx.params.lon)) {
        ctx.throw(400, 'Invalid longitude value.')
      } else {
        longitude = ctx.params.lon
      }
      let latitude
      if (!/^[+-]?[\d]{1,3}.[\d]{1,}$/.test(ctx.params.lat)) {
        ctx.throw(400, 'Invalid latitude value.')
      } else {
        latitude = ctx.params.lat
      }
      let radiusMeters
      const n = Number.parseInt(ctx.params.radius, 10)
      if (Number.isNaN(n)) {
        ctx.throw(400, 'Invalid search radius distance value.')
      } else {
        radiusMeters = n // value already in meters
        // radiusMeters = Number.parseInt(n * 1.609 * 1000, 10) // convert miles to meters
      }
      let page
      const p = Number.parseInt(ctx.params.page, 10)
      if (Number.isNaN(p)) {
        page = 1
      } else {
        page = (Math.abs(p) === 0) ? 1 : Math.abs(p)
      }
      // const limit = 10
      log('trail type', type)
      log('longitude', longitude)
      log('latitude', latitude)
      log('radiusMeters', radiusMeters)
      log('page', page)
      // const longitude = -122.20888
      // const latitude = 37.824673
      // // 1 mile equals 1.609 kilometers
      // // 1 kilometer equals 0.621371 miles
      // const radiusMeters = (25 * 1.609) * 1000 // convert 25 miles to meters
      let body = {
        newCsrfToken,
        osm: {
          meta: {
            generatedAt: new Date(),
            cached: false,
            pagination: {
              totalTrails: 0,
              limit: 0,
              offset: 0,
              currentPage: 0,
              totalPages: 0,
            },
          },
          trails: [],
        },
      }
      const queryParams = {
        longitude,
        latitude,
        type,
        radiusMeters,
        page,
        PAGE_LIMIT,
      }
      let cached
      const discovered = ctx.state.mongodb.client.db().collection('discovered')
      try {
        // @TODO: When osm trails from previous queries for a location within a given
        // search radius are cached in the local app database, they are queried first
        // and their osm relation_id or way_id values are excluded from further osm sql
        // queries.  Results from the app database cache are to be interleaved with the
        // osm sql query results, while somehow maintaining the pagination steps.
        // Approach A:
        // Use an aggregation query to find any osm trails previously discovered
        // and cached in app database. Benefit to this aggregation query is the
        // calculated distance value from the user's current location, so the
        // results can be interleaved with osm sql query results.
        const geoNear = [
          {
            $geoNear: {
              near: {
                type: 'Point',
                coordinates: [
                  Number.parseFloat(queryParams.longitude, 10),
                  Number.parseFloat(queryParams.latitude, 10),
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
        const cursor = await discovered.aggregate(geoNear)
        cached = await cursor.toArray()
        log('$geoNear results')
        cached.forEach((t) => log(t.features[0].properties.name, t.distance_meters))
      } catch (e) {
        err('$geoNear query failed to retrieve trails from mongodb discovered collection')
        err(e)
      }
      try {
        // Approach B:
        // Use a regular geospatial indexed query to find any osm trails previously
        // discovered and cached in the app database.  This query doesn't provide the
        // calculated distance from user's current location, which is inconvenient. Results
        // are sorted relative to each (nearest to farthest) from user's location, but how
        // to interleave with osm sql query results?
        const nearSphere = {
          'features.0.properties.location': {
            $nearSphere: {
              $geometry: {
                type: 'Point',
                coordinates: [
                  Number.parseFloat(queryParams.longitude, 10),
                  Number.parseFloat(queryParams.latitude, 10),
                ],
              },
              $maxDistance: queryParams.radiusMeters,
            },
          },
        }
        log('$nearSphere query')
        console.dir(nearSphere, { depth: null })
        cached = await discovered.find(nearSphere)
          // .sort() // automatically sorted nearest / farthest from location
          .skip((page - 1) * PAGE_LIMIT)
          .limit(PAGE_LIMIT)
          .toArray()
        log('$nearSphere results')
        cached.forEach((t) => log(t.features[0].properties.name))
      } catch (e) {
        err('$nearSphere query failed to retrieve trails from mongodb discovered collection')
        err(e)
      }
      try {
        // Exclude trails returned from mongodb app database.  Pass osm relation_id's in
        // an array, or some other uniquely identifiable values, to findTrailsQueryV1() function.
        // Dummy array for the moment.
        const excludeArray = []
        const trails = await findTrailsQueryV1(queryParams, excludeArray)
        // @TODO: If osm sql query returns a list of trails, save them to the local app
        // database (after the osm to geojson conversion has run) so they are more quickly
        // accessible for later queries in the same general location radius.
        //
        // log('found hiking trails', trails)
        const token = await createAccessToken('server_api')
        if (trails.length > 0) {
          body.osm.trails = await Promise.all(trails.map((t) => convertOsmToGeojson(t, token)))
          const jsonDocs = body.osm.trails.map((doc) => doc.geojson)
          log('jsonDocs')
          jsonDocs.forEach((j) => log(j.features[0].properties.name))
          const insertResults = await discovered.insertMany(jsonDocs)
          log('jsonDocs insert results', insertResults)
          body.osm.meta.pagination.totalTrails = trails[0].total_count
          body.osm.meta.pagination.limit = PAGE_LIMIT
          body.osm.meta.pagination.offset = ((page - 1) * 10)
          body.osm.meta.pagination.currentPage = page
          body.osm.meta.pagination.totalPages = Math.ceil(trails[0].total_count / PAGE_LIMIT)
          body.osm.meta.request_duration_milliseconds = Date.now() - ctx.startTime
        }
      } catch (e) {
        err(e)
        body = { status: 'query failed', csrfToken: newCsrfToken, msg: e.toString() }
      }
      ctx.type = 'application/json; charset=utf-8'
      ctx.body = body
    } else {
      ctx.session.csrfToken = newCsrfToken
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
      ctx.body = {
        status: 'failed',
        message: 'csrf token mismatch',
        csrfToken: newCsrfToken,
      }
    }
  },
)

export { router as osm }
