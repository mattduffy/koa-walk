/**
 * @summary Build KML and GPX exports of a saved walk.
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description Pure functions (no worker globals) so they can be tested from node.  Accepts
 * walks with LineString or MultiLineString geometry.  Waypoint coordinate layout:
 *   [0] longitude, [1] latitude, [2] heading, [3] altitude, [4] gps accuracy, [5] timestamp
 * Older walks may only have [lon, lat] (or 4 values), with the waypoint timestamps stored in
 * features[0].properties.timestamps, aligned 1:1 with the flattened coordinates.
 * @file public/j/exports.js
 */

import { toMultiLineCoords } from './geometry.js'

const LONG_DATE = { year: 'numeric', month: 'short', day: 'numeric' }
const SHORT_DATE = { year: 'numeric', month: '2-digit', day: 'numeric' }
const PIN = 'http://maps.google.com/mapfiles/kml/pushpin'

/**
 * Escape text for use in XML element content or attribute values.
 * @param {*} value - Value to escape.
 * @return {String} Escaped string.
 */
function xml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Make text safe to embed inside a CDATA section.
 * @param {*} value - Value to embed.
 * @return {String} String without a premature CDATA terminator.
 */
function cdata(value) {
  return String(value ?? '').replace(/]]>/g, ']]]]><![CDATA[>')
}

function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n)
}

function isoTime(ms) {
  return isNum(ms) ? new Date(ms).toISOString() : null
}

function hms(ms) {
  return isNum(ms) ? new Date(ms).toISOString().slice(11, 19) : '00:00:00'
}

function meters(distance) {
  return isNum(distance) ? distance.toFixed(1) : '0.0'
}

/**
 * The walk's segments, with each waypoint's timestamp resolved from [5] or from
 * properties.timestamps.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @return {Object[][]} Segments of { lon, lat, alt, time } points.
 */
function segmentsOf(walk) {
  const feature = walk.features[0]
  const timestamps = feature.properties?.timestamps ?? []
  let i = 0
  return toMultiLineCoords(feature.geometry).map((segment) => segment.map((c) => {
    const point = {
      lon: c[0],
      lat: c[1],
      alt: isNum(c[3]) ? c[3] : null,
      time: [c[5], timestamps[i]].find(isNum) ?? null,
    }
    i += 1
    return point
  })).filter((segment) => segment.length > 0)
}

/**
 * True if every waypoint has a timestamp, so the walk can be exported as a timed track.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @return {Boolean}
 */
function hasTimestamps(walk) {
  const segments = segmentsOf(walk)
  return segments.length > 0 && segments.every((s) => s.every((p) => p.time !== null))
}

// KML coordinate tuple: lon,lat[,alt] with no whitespace inside the tuple.
function kmlTuple(lon, lat, alt) {
  return isNum(alt) ? `${lon},${lat},${alt}` : `${lon},${lat}`
}

function summary(walk) {
  const p = walk.features[0].properties
  return {
    p,
    niceDate: new Date(p.date).toLocaleString('en-US', LONG_DATE),
    shortDate: new Date(p.date).toLocaleString('en-US', SHORT_DATE),
  }
}

function kmlDescription(p, niceDate, heading = 'p') {
  return `<![CDATA[<${heading}>${cdata(p.name)}</${heading}>
        <p>${cdata(p.geocode)}</p>
        <p>${cdata(niceDate)}</p>
        <p>Duration ${hms(p.duration)}</p>
        <p>Distance ${meters(p.distance)} meters</p>]]>`
}

function kmlLookAt(position, { timeSpan = '', range = 1000 } = {}) {
  if (!isNum(position?.longitude) || !isNum(position?.latitude)) return ''
  return `<LookAt>${timeSpan}
        <longitude>${position.longitude}</longitude>
        <latitude>${position.latitude}</latitude>
        ${isNum(position.altitude) ? `<altitude>${position.altitude}</altitude>` : ''}
        ${isNum(position.heading) ? `<heading>${position.heading}</heading>` : ''}
        <tilt>0</tilt>
        <range>${range}</range>
      </LookAt>`
}

function kmlStyles() {
  return `<Style id="myWalkStyle">
      <LineStyle>
        <color>ffD94F32</color>
        <width>5</width>
      </LineStyle>
    </Style>
    <Style id="grn-pushpin">
      <IconStyle>
        <scale>1.0</scale>
        <Icon>
          <href>${PIN}/grn-pushpin.png</href>
        </Icon>
      </IconStyle>
    </Style>
    <Style id="ylw-pushpin">
      <IconStyle>
        <scale>1.0</scale>
        <Icon>
          <href>${PIN}/ylw-pushpin.png</href>
        </Icon>
      </IconStyle>
    </Style>`
}

function kmlPin(label, style, time, position) {
  if (!isNum(position?.longitude) || !isNum(position?.latitude)) return ''
  return `<Placemark>
      <name>${label}</name>
      <description><![CDATA[
        <p>${label} time: ${hms(time)}</p>
        <p>
          ${label} location:<br>
          longitude ${position.longitude}<br>
          latitude  ${position.latitude}<br>
          altitude  ${position.altitude ?? ''}
        </p>]]>
      </description>
      <styleUrl>#${style}</styleUrl>
      <Point>
        <coordinates>${
  kmlTuple(position.longitude, position.latitude, position.altitude)
}</coordinates>
      </Point>
    </Placemark>`
}

function kmlDocument(name, body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"
  xmlns:gx="http://www.google.com/kml/ext/2.2"
  xmlns:atom="http://www.w3.org/2005/Atom">
  <Document>
    <name>${xml(name)}</name>
    <visibility>1</visibility>
    <open>1</open>
    <atom:author>
      <atom:name>Matthew Duffy</atom:name>
    </atom:author>
    <atom:link href="http://walk.genevalakepiers.com" />
    ${body}
  </Document>
</kml>
`
}

/**
 * Export a walk as a KML timed track: one gx:Track per segment inside a gx:MultiTrack.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @return {String} KML document.
 */
function kmlTrack(walk) {
  const { p, niceDate, shortDate } = summary(walk)
  const segments = segmentsOf(walk)
  const timeSpan = (isNum(p.startTime) && isNum(p.endTime))
    ? `
        <gx:TimeSpan>
          <begin>${isoTime(p.startTime)}</begin>
          <end>${isoTime(p.endTime)}</end>
        </gx:TimeSpan>`
    : ''
  const tracks = segments.map((segment) => `<gx:Track>
          <altitudeMode>clampToGround</altitudeMode>
          ${segment.map((pt) => `<when>${isoTime(pt.time)}</when>`).join('\n          ')}
          ${segment.map((pt) => `<gx:coord>${pt.lon} ${pt.lat} ${pt.alt ?? 0}</gx:coord>`)
    .join('\n          ')}
        </gx:Track>`).join('\n        ')
  return kmlDocument(`${p.name} ${shortDate}`, `<description>
      ${kmlDescription(p, niceDate)}
    </description>
    ${kmlLookAt(p.startPosition, { timeSpan, range: 1300 })}
    <styleUrl>#check-hide-children</styleUrl>
    <Style id="check-hide-children">
      <ListStyle>
        <listItemType>check</listItemType>
      </ListStyle>
    </Style>
    ${kmlStyles()}
    ${kmlPin('Start', 'grn-pushpin', p.startTime, p.startPosition)}
    ${kmlPin('Finish', 'ylw-pushpin', p.endTime, p.endPosition)}
    <Placemark>
      <name>walk route</name>
      <description>
        ${kmlDescription(p, niceDate)}
      </description>
      <styleUrl>#myWalkStyle</styleUrl>
      <gx:MultiTrack>
        <altitudeMode>clampToGround</altitudeMode>
        <gx:interpolate>0</gx:interpolate>
        ${tracks}
      </gx:MultiTrack>
    </Placemark>`)
}

/**
 * Export a walk as KML: one LineString per segment inside a MultiGeometry.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @return {String} KML document.
 */
function kmlLineString(walk) {
  const { p, niceDate, shortDate } = summary(walk)
  const lines = segmentsOf(walk).filter((s) => s.length > 1).map((segment) => `<LineString>
          <tessellate>1</tessellate>
          <altitudeMode>clampToGround</altitudeMode>
          <coordinates>
            ${segment.map((pt) => kmlTuple(pt.lon, pt.lat, pt.alt)).join('\n            ')}
          </coordinates>
        </LineString>`).join('\n        ')
  return kmlDocument(`${p.name} ${shortDate}`, `${kmlStyles()}
    <Placemark>
      <name>${xml(`${p.name} ${shortDate}`)}</name>
      <description>
        ${kmlDescription(p, niceDate, 'h3')}
      </description>
      ${kmlLookAt(p.startPosition)}
      <styleUrl>#myWalkStyle</styleUrl>
      <MultiGeometry>
        ${lines}
      </MultiGeometry>
    </Placemark>
    ${kmlPin('Start', 'grn-pushpin', p.startTime, p.startPosition)}
    ${kmlPin('Finish', 'ylw-pushpin', p.endTime, p.endPosition)}`)
}

/**
 * Export a walk as KML, as a timed track if every waypoint has a timestamp.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @return {String} KML document.
 */
function walkToKml(walk) {
  return hasTimestamps(walk) ? kmlTrack(walk) : kmlLineString(walk)
}

/**
 * Export a walk as GPX 1.1: one trkseg per segment.
 * @param {Object} walk - Walk geojson FeatureCollection.
 * @param {Object} o - Export options.
 * @param {String} o.origin - The app's origin URL.
 * @param {String} o.appName - The app's name.
 * @return {String} GPX document.
 */
function gpxTrack(walk, { origin, appName }) {
  const { p } = summary(walk)
  const trksegs = segmentsOf(walk).map((segment) => `<trkseg>
      ${segment.map((pt) => `<trkpt lat="${pt.lat}" lon="${pt.lon}">${
    pt.alt !== null ? `<ele>${pt.alt}</ele>` : ''}${
    pt.time !== null ? `<time>${isoTime(pt.time)}</time>` : ''}<fix>3d</fix></trkpt>`)
    .join('\n      ')}
    </trkseg>`).join('\n    ')
  const metadataTime = isoTime(p.date)
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1"
  version="1.1"
  creator="${xml(origin)}"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${xml(appName)}</name>
    <desc>Take a walk.  Record where you went.  Export the data in GPX format.</desc>
    <author>
      <name>Matthew Duffy</name>
      <email id="mattduffy" domain="gmail.com"/>
      <link href="${xml(origin)}">
        <text>Record your walk.</text>
        <type>text/html</type>
      </link>
    </author>
    <copyright author="Matthew Duffy">
      <year>2025</year>
    </copyright>
    <link href="${xml(origin)}">
      <text>Record your walk.</text>
      <type>text/html</type>
    </link>
    ${metadataTime ? `<time>${metadataTime}</time>` : ''}
  </metadata>
  <trk>
    <name>${xml(p.name)}</name>
    <cmt>${xml(p.geocode)}</cmt>
    <desc>Duration: ${hms(p.duration)}, Distance: ${meters(p.distance)} meters.</desc>
    <type>Walk</type>
    ${trksegs}
  </trk>
</gpx>
`
}

export {
  gpxTrack,
  hasTimestamps,
  kmlLineString,
  kmlTrack,
  segmentsOf,
  walkToKml,
  xml,
}
