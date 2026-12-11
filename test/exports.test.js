/**
 * @summary Validate KML and GPX walk exports, and the geojson saved by State.js.
 * @description Requires xmllint (apt install libxml2-utils).  Schemas are in test/schemas.
 * Run: npm test
 * @file test/exports.test.js
 */

import { describe, it, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'
import {
  gpxTrack,
  hasTimestamps,
  kmlLineString,
  kmlTrack,
  walkToKml,
} from '../public/j/exports.js'
import { toMultiLineCoords, toMultiLineString } from '../public/j/geometry.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SCHEMAS = path.resolve(__dirname, 'schemas')
const GPX_XSD = path.resolve(SCHEMAS, 'gpx.xsd')
const KML_XSD = path.resolve(SCHEMAS, 'kml22gx.xsd')
const OPTS = { origin: 'https://walk.example.com', appName: 'Walk' }

register('./helpers/browser-modules.js', import.meta.url)

let tmp
before(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'walk-exports-'))
  process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
})

/**
 * Validate an xml document with xmllint against an XSD.  Throws with xmllint's message.
 */
function validate(text, xsd, name) {
  const file = path.join(tmp, name)
  writeFileSync(file, text)
  try {
    execFileSync('xmllint', ['--noout', '--nonet', '--schema', xsd, file], {
      stdio: 'pipe',
    })
  } catch (e) {
    assert.fail(`${name} failed schema validation:\n${e.stderr?.toString()}`)
  }
}

function count(text, re) {
  return (text.match(re) ?? []).length
}

const T0 = Date.UTC(2026, 11, 1, 16, 0, 0)

function waypoints(n, startLon, t0, altitude = 120) {
  return Array.from({ length: n }, (_, i) => [
    startLon + (i * 0.0001), 37.8246 + (i * 0.0001), 90, altitude, 5, t0 + (i * 1000),
  ])
}

function walkWith(geometry, props = {}) {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {
        version: 0.4,
        date: T0,
        name: 'Piers & <Lakes> "test" walk',
        geocode: 'Lake Geneva, WI & Co',
        startTime: T0,
        endTime: T0 + 60000,
        duration: 60000,
        distance: 1234.56,
        startPosition: {
          longitude: -122.2, latitude: 37.82, altitude: null, heading: 0,
        },
        endPosition: { longitude: -122.19, latitude: 37.83, altitude: 120 },
        ...props,
      },
      geometry,
    }],
  }
}

const fixtures = {
  // new walk shape, three segments, some null altitudes
  multiSegment: walkWith({
    type: 'MultiLineString',
    coordinates: [
      waypoints(5, -122.2, T0),
      waypoints(4, -122.19, T0 + 10000, null),
      waypoints(3, -122.18, T0 + 20000),
    ],
  }),
  // migrated v0.4 walk, single segment
  singleSegment: walkWith({
    type: 'MultiLineString',
    coordinates: [waypoints(6, -122.2, T0)],
  }),
  // legacy LineString with [lon, lat] coords and properties.timestamps (IndexedDB walks)
  legacyLineString: walkWith(
    { type: 'LineString', coordinates: waypoints(4, -122.2, T0).map(([x, y]) => [x, y]) },
    { version: 0.1, timestamps: [T0, T0 + 1000, T0 + 2000, T0 + 3000] },
  ),
  // no timestamps at all, so KML falls back to LineString
  noTimes: walkWith({
    type: 'MultiLineString',
    coordinates: [waypoints(3, -122.2, T0).map(([x, y, h, a]) => [x, y, h, a])],
  }),
}

describe('geometry helpers', () => {
  it('normalizes LineString and MultiLineString to segments', () => {
    const line = { type: 'LineString', coordinates: [[1, 2], [3, 4]] }
    assert.deepEqual(toMultiLineCoords(line), [[[1, 2], [3, 4]]])
    assert.deepEqual(toMultiLineString(line), {
      type: 'MultiLineString', coordinates: [[[1, 2], [3, 4]]],
    })
    const multi = toMultiLineString(line)
    assert.equal(toMultiLineString(multi), multi)
    assert.deepEqual(toMultiLineCoords({ type: 'Point', coordinates: [1, 2] }), [])
    assert.deepEqual(toMultiLineCoords(undefined), [])
  })
})

describe('GPX export', () => {
  Object.entries(fixtures).forEach(([name, walk]) => {
    it(`${name}: valid GPX 1.1 with one trkseg per segment`, () => {
      const gpx = gpxTrack(walk, OPTS)
      validate(gpx, GPX_XSD, `${name}.gpx`)
      const segments = toMultiLineCoords(walk.features[0].geometry)
      assert.equal(count(gpx, /<trkseg>/g), segments.length)
      assert.equal(count(gpx, /<trkpt /g), segments.flat().length)
      assert.doesNotMatch(gpx, /<ele>null<\/ele>|Invalid Date|undefined/)
      assert.doesNotMatch(gpx, /<\/xml>/)
    })
  })

  it('takes waypoint times from [5] or from properties.timestamps', () => {
    const gpx = gpxTrack(fixtures.legacyLineString, OPTS)
    assert.equal(count(gpx, /<time>/g), 1 + 4) // metadata time + 4 waypoints
    assert.match(gpx, new RegExp(`<time>${new Date(T0 + 3000).toISOString()}</time>`))
  })
})

describe('KML export', () => {
  Object.entries(fixtures).forEach(([name, walk]) => {
    const segments = toMultiLineCoords(walk.features[0].geometry)

    it(`${name}: LineString KML is valid, one LineString per segment`, () => {
      const kml = kmlLineString(walk)
      validate(kml, KML_XSD, `${name}-line.kml`)
      assert.equal(count(kml, /<LineString>/g), segments.filter((s) => s.length > 1).length)
      assert.doesNotMatch(kml, /null|undefined|NaN|Invalid Date|pushin\//)
      assert.doesNotMatch(kml, /<coordinates>[^<]*\d,\s+-?\d/) // no spaces inside a tuple
    })

    if (hasTimestamps(walk)) {
      it(`${name}: track KML is valid, one gx:Track per segment`, () => {
        const kml = kmlTrack(walk)
        validate(kml, KML_XSD, `${name}-track.kml`)
        assert.equal(count(kml, /<gx:MultiTrack>/g), 1)
        assert.equal(count(kml, /<gx:Track>/g), segments.length)
        assert.equal(count(kml, /<when>/g), segments.flat().length)
        assert.equal(count(kml, /<gx:coord>/g), segments.flat().length)
        assert.doesNotMatch(kml, /null|undefined|NaN|Invalid Date/)
      })
    }
  })

  it('walkToKml picks the track only when every waypoint has a time', () => {
    assert.match(walkToKml(fixtures.multiSegment), /<gx:MultiTrack>/)
    assert.match(walkToKml(fixtures.legacyLineString), /<gx:MultiTrack>/)
    assert.doesNotMatch(walkToKml(fixtures.noTimes), /<gx:MultiTrack>/)
  })
})

describe('State.js geojson (new walks)', () => {
  it('saves waypoints as a single segment MultiLineString', async () => {
    const { default: State } = await import('../public/j/State.js')
    const state = new State(0.4, false)
    state.weights = { body: 180, ruck: 0, water: 0 }
    state.date = T0
    state.name = 'State test walk'
    state.startTime = T0
    state.endTime = T0 + 120000
    waypoints(5, -122.2, T0).forEach(([longitude, latitude, heading, altitude, accuracy, ts]) => {
      state.addPoint({
        longitude, latitude, heading, altitude, accuracy, timestamp: ts,
      })
    })
    const { geometry, properties } = state.geojson.features[0]
    assert.equal(geometry.type, 'MultiLineString')
    assert.equal(geometry.coordinates.length, 1)
    assert.equal(geometry.coordinates[0].length, 5)
    assert.equal(geometry.coordinates[0][0].length, 6)
    assert.equal(properties.version, 0.4)
    validate(gpxTrack(state.geojson, OPTS), GPX_XSD, 'state.gpx')
  })
})
