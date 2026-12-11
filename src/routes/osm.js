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
import { App } from '../models/app.js'
import { buildTrailGeometry, chainMemberWays, osmKey } from '../utils/trailGeometry.js'
import {
  findCachedTrailsGeoNear,
  findTrailsQueryV1,
  saveDiscoveredTrails,
} from '../utils/osmDBQueries.js'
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

const PAGE_LIMIT = 8

const geojsonTemplate = {
  _id: null,
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        id: null,
        version: null,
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
        type: 'MultiLineString',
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

/**
 * Simplify each segment with RDP.  Segments with fewer than 2 positions can't be
 * simplified (or drawn) and are dropped.
 * @param {Array[][]} segments - Segments of [lon, lat] positions.
 * @return {Array[][]} Simplified segments of [lon, lat, null, null, null, null] positions.
 */
function simplifySegments(segments) {
  return segments
    .filter((segment) => segment.length >= 2)
    .map((segment) => ramerDouglasPeucker(
      segment.map(([lon, lat]) => [lon, lat, null, null, null, null]),
      EPSILON,
    ))
}

/**
 * Convert an osm route relation (findTrailsQueryV1() row) into a cached trail geojson doc,
 * with MultiLineString geometry built by chaining the relation's member ways.
 * @param {Object} t - Query result row.
 * @param {String} token - Mapkit server api access token.
 * @param {Number} version - Trail geojson schema version (app.trailSchema).
 * @return {Object|null} { geojson, distance_meters }, or null if the trail has no line.
 */
async function convertOsmToGeojson(t, token, version) {
  const log = osmLog.extend('convertOsmToGeojson')
  const err = osmError.extend('convertOsmToGeojson')
  const segments = simplifySegments(chainMemberWays(t.member_ways ?? []))
  if (segments.length < 1) {
    err(`osm relation ${t.relation_id} has too few coordinates, skipping.`)
    return null
  }
  log(`relation ${t.relation_id}: ${t.member_ways.length} ways -> ${segments.length} segments`)
  const [firstLon, firstLat] = segments[0][0]
  const lastSegment = segments[segments.length - 1]
  const [lastLon, lastLat] = lastSegment[lastSegment.length - 1]
  const tmp = {
    geojson: structuredClone(geojsonTemplate),
    distance_meters: Number(t.distance_meters),
  }
  tmp.geojson._id = new ObjectId()
  // Unique cache key, used to prevent duplicate trails in the discovered collection.
  tmp.geojson.osm_key = osmKey('relation', t.relation_id)
  tmp.geojson.type = 'FeatureCollection'
  tmp.geojson.features[0].properties.version = version
  tmp.geojson.features[0].properties.osm.route_name = t.route_name
  tmp.geojson.features[0].properties.osm.relation_id = t.relation_id
  tmp.geojson.features[0].properties.osm.relation_tags_type = t.relation_tags?.type ?? null
  tmp.geojson.features[0].properties.osm.relation_tags_route = t.relation_tags?.route ?? null
  tmp.geojson.features[0].properties.osm.relation_tags_source = t.relation_tags?.source ?? null
  tmp.geojson.features[0].properties.osm.relation_tags = t.relation_tags
  tmp.geojson.features[0].properties.meta.source = 'OpenStreetMaps'
  tmp.geojson.features[0].properties.dateCopiedFromOsm = Date.now()
  tmp.geojson.features[0].properties.name = t.route_name ?? 'Unnamed trail'
  tmp.geojson.features[0].properties.location.coordinates = [firstLon, firstLat]
  tmp.geojson.features[0].properties.highestElevation = undefined
  tmp.geojson.features[0].properties.lowestElevation = undefined
  tmp.geojson.features[0].properties.changeInElevation = undefined
  tmp.geojson.features[0].properties.startPosition = {
    latitude: firstLat,
    longitude: firstLon,
    accuracy: null,
  }
  tmp.geojson.features[0].properties.endPosition = {
    latitude: lastLat,
    longitude: lastLon,
    accuracy: null,
  }
  tmp.geojson.features[0].geometry.type = 'MultiLineString'
  tmp.geojson.features[0].geometry.coordinates = segments
  // Clean 2-D copy of the lines for the 2dsphere index used by findCachedTrailsGeoNear().
  // Stripped from the response body before being sent to the client.
  tmp.geojson.features[0].properties.trailGeometry = buildTrailGeometry(segments)
  // Sum of each segment's length; gaps between segments are not part of the trail.
  tmp.geojson.features[0].properties.distance = segments
    .reduce((total, segment) => total + calculateDistance(segment), 0)
  try {
    const location = { latitude: firstLat, longitude: firstLon }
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

/**
 * Return a copy of a trail geojson doc without the 2dsphere index-only trailGeometry.
 * @param {Object} geojson - Geojson trail doc.
 * @return {Object} Shallow copy of the doc, minus features[0].properties.trailGeometry.
 */
function withoutTrailGeometry(geojson) {
  const [feature, ...rest] = geojson.features
  /* eslint-disable-next-line no-unused-vars */
  const { trailGeometry, ...properties } = feature.properties
  return { ...geojson, features: [{ ...feature, properties }, ...rest] }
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
  'discoverDelete',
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
      if (!/^[+-]?[\d]{1,3}\.[\d]{1,}$/.test(ctx.params.lon)
        || Math.abs(Number.parseFloat(ctx.params.lon)) > 180) {
        ctx.throw(400, 'Invalid longitude value.')
      } else {
        longitude = ctx.params.lon
      }
      let latitude
      if (!/^[+-]?[\d]{1,2}\.[\d]{1,}$/.test(ctx.params.lat)
        || Math.abs(Number.parseFloat(ctx.params.lat)) > 90) {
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
      }
      const offset = (page - 1) * PAGE_LIMIT
      try {
        // 1. All previously discovered trails cached in mongodb within the search radius,
        //    sorted nearest to farthest, with a calculated distance_meters value.
        const cachedDocs = await findCachedTrailsGeoNear(queryParams)
        const cachedTrails = cachedDocs.map(({ distance_meters: meters, ...geojson }) => ({
          geojson,
          distance_meters: meters,
          fromCache: true,
        }))
        // 2. Query the osm db, excluding the cached trails.  Because cached trails are
        //    excluded, osm offsets no longer line up with the merged result set, so fetch
        //    the first page * PAGE_LIMIT osm trails; the merged top-N is guaranteed to be
        //    contained in (all cached) + (top-N osm).
        const excludeRelationIds = cachedDocs
          .map((d) => d.features[0].properties.osm?.relation_id)
          .filter((id) => id !== null && id !== undefined)
          .map(String)
        const osmRows = await findTrailsQueryV1(
          { ...queryParams, limit: page * PAGE_LIMIT, offset: 0 },
          excludeRelationIds,
        )
        const osmTotal = Number(osmRows[0]?.total_count ?? 0)
        let osmTrails = []
        if (osmRows.length > 0) {
          const token = await createAccessToken('server_api')
          const trailVersion = await App.collectionVersion(
            ctx.state.mongodb.client.db().collection('app'),
            ctx.app.site,
            'trail',
          )
          osmTrails = (await Promise.all(
            osmRows.map((t) => convertOsmToGeojson(t, token, trailVersion)),
          ))
            .filter(Boolean)
          // 3. Cache the newly discovered trails, skipping any already saved.
          try {
            await saveDiscoveredTrails(osmTrails.map((t) => t.geojson))
          } catch (e) {
            err('failed to save osm trails to mongodb discovered collection')
            err(e)
          }
          osmTrails = osmTrails.map((t) => ({
            ...t,
            geojson: withoutTrailGeometry(t.geojson),
            fromCache: false,
          }))
        }
        // 4. Coalesce, order nearest to farthest, and paginate.
        const pageTrails = [...cachedTrails, ...osmTrails]
          .sort((a, b) => a.distance_meters - b.distance_meters)
          .slice(offset, offset + PAGE_LIMIT)
        const totalTrails = cachedTrails.length + osmTotal
        log(`cached: ${cachedTrails.length}, osm: ${osmTotal}, page: ${pageTrails.length}`)
        body.osm.trails = pageTrails.map((t) => ({
          geojson: t.geojson,
          distance_meters: t.distance_meters,
        }))
        body.osm.meta.cached = pageTrails.some((t) => t.fromCache)
        body.osm.meta.pagination.totalTrails = totalTrails
        body.osm.meta.pagination.limit = PAGE_LIMIT
        body.osm.meta.pagination.offset = offset
        body.osm.meta.pagination.currentPage = page
        body.osm.meta.pagination.totalPages = Math.ceil(totalTrails / PAGE_LIMIT)
        body.osm.meta.request_duration_milliseconds = Date.now() - ctx.startTime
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
