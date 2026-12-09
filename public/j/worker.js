/*
 * file: public/j/worker.js
 */
/* worker globals are provided by eslint.config.js */
// import Observer from './Observer.js'
import State from './State.js'
import { heading, pointDistance } from './Heading.js'
import { ObjectId } from './lib/bson.mjs' // eslint-disable-line import-x/no-relative-packages

const worker = self // eslint-disable-line no-restricted-globals
let origin
let appName
let VERSION
let VERBOSE

const IDB_OBJ_VER = 1
const DBNAME = 'walks'
const OBJSTORENAME = 'walk'
let db
function openDB() {
  const DBOpenRequest = worker.indexedDB.open(DBNAME, IDB_OBJ_VER)
  DBOpenRequest.onupgradeneeded = (e) => {
    db = e.target.result
    const objectStore = db.createObjectStore(OBJSTORENAME, { keyPath: '_id' })
    objectStore.createIndex('dateIdx', 'date', { unique: false })
    objectStore.createIndex('nameIdx', 'name', { unique: false })
  }
  DBOpenRequest.onsuccess = (e) => {
    console.log(e)
    setTimeout(() => {
      console.log('waiting .1 second')
    }, 100)
    // db = e.target.result
    db = DBOpenRequest.result
  }
  DBOpenRequest.onerror = (e) => {
    console.info(e)
  }
  return db
}
openDB()
let walkState
if (walkState === undefined) {
  walkState = new State(VERSION, VERBOSE)
}
console.log('worker state: ', walkState)

let isLoggedIn = false
let user = null

async function setPref(credentials) {
  console.log('setPref(credentials): ', user)
  let response
  let json
  const formData = new FormData()
  formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
  if (credentials?.units) {
    formData.append('units', credentials.units)
  }
  if (credentials?.orientation) {
    formData.append('orientation', credentials.orientation)
    // formData.append('userId', user.userId)
  }
  if (credentials?.height) {
    formData.append('height', credentials.height)
  }
  if (credentials?.age) {
    formData.append('age', credentials.age)
  }
  if (credentials?.sex) {
    formData.append('sex', credentials.sex)
  }
  if (credentials?.bodyWeight) {
    formData.append('bodyWeight', credentials.bodyWeight)
  }
  if (credentials?.ruckWeight) {
    formData.append('ruckWeight', credentials.ruckWeight)
  }
  if (credentials?.waterOunces) {
    formData.append('waterOunces', credentials.waterOunces)
  }
  if (credentials?.shoes) {
    formData.append('shoes', credentials.shoes)
  }
  if (credentials?.firstName) {
    formData.append('firstName', credentials.firstName)
  }
  if (credentials?.lastName) {
    formData.append('lastName', credentials.lastName)
  }
  if (credentials?.calorie) {
    formData.append('calorieModel', credentials.calorie)
  }
  const opts = {
    method: 'POST',
    headeers: {
      Accept: 'application/json',
      Authorization: `Bearer ${credentials.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(credentials.url, opts)
  try {
    response = await fetch(request)
    console.log(response)
    json = await response.json()
    if (credentials?.units) {
      json.newUnits = credentials.units
    } else if (credentials.calorie) {
      json.newCalorieModel = credentials.calorie
    } else if (credentials?.orientation) {
      json.newOrientation = credentials.orientation
    }
    console.log('setPref response: ', json)
  } catch (e) {
    console.error(e)
  }
  return json
}
async function deleteWalk(credentials) {
  console.log('worker::deleteWalk(credentials)', credentials)
  let response
  let json
  const deleted = { status: null, msg: null }
  // if (!isLoggedIn) {
  if (credentials.scope === 'local') {
    // return await new Promise((resolve, reject) => {
    return new Promise((resolve, reject) => {
      console.log(`deleting local walk id ${credentials.id}`)
      const transaction = db.transaction(OBJSTORENAME, 'readwrite')
      const store = transaction.objectStore(OBJSTORENAME)
      console.log('store', store)
      const request = store.delete(credentials.id)
      request.onerror = (e) => {
        console.log(`rejecting store.delete(${credentials.id})`)
        deleted.status = 'failed'
        deleted.msg = `rejecting store.delete(${credentials.id})`
        deleted.error = e
        reject(deleted)
      }
      request.onsuccess = (e) => {
        deleted.status = 'ok'
        deleted.msg = `walk id ${credentials.id} deleted from the database.`
        deleted.res = json
        deleted.id = credentials.id
        deleted.newCsrfToken = credentials.csrfTokenHidden
        deleted.scope = 'local'
        if (e.target.result !== undefined) {
          deleted.status = 'failed'
          deleted.msg = `rejecting store.delete(${credentials.id})`
          console.log(e.target)
          reject()
        } else {
          resolve(deleted)
        }
      }
      transaction.oncomplete = (e) => {
        console.log('transaction complete', e)
        console.log(deleted)
      }
    })
  }
  // } else {
  const formData = new FormData()
  formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
  formData.append('toBeDeleted', credentials.id)
  const opts = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer: ${credentials.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(credentials.url, opts)
  try {
    response = await fetch(request)
    json = await response.json()
    console.log(json)
    deleted.status = 'ok'
    deleted.msg = `walk id ${credentials.id} deleted from the database.`
    deleted.res = json
    deleted.id = credentials.id
    deleted.newCsrfToken = json.newCsrfToken
    deleted.scope = 'remote'
  } catch (e) {
    console.log(e)
    deleted.status = 'failed'
    deleted.msg = 'Failed to delete walk from the database for some reason.'
  }
  // }
  console.log(deleted)
  return deleted
}
async function saveWalk(credentials) {
  console.log('worker::saveWalk(credentials)', credentials)
  let response
  let json
  let localSaved
  let remoteSaved
  if (credentials.scope === 'local') {
    const _id = new ObjectId().toString()
    console.log('new ObjectId()', _id)
    const walk = walkState.geojson
    walk._id = _id
    walk.date = walk.features[0].properties.date
    walk.name = walk.features[0].properties.name
    console.log('db handle opened', db)
    // return new Promise((resolve, reject) => {
    localSaved = new Promise((resolve, reject) => {
      const saved = { status: null, msg: null }
      console.log('before transaction', db)
      const transaction = db.transaction(OBJSTORENAME, 'readwrite')
      console.log('transaction', transaction)
      const store = transaction.objectStore(OBJSTORENAME)
      console.log('store', store)
      const request = store.add(walk)
      request.onerror = (e) => {
        console.log('rejecting store.add request', e)
        reject(e)
      }
      request.onsuccess = (e) => {
        console.log('put result', request)
        console.log('e', e)
        saved.status = 'ok'
        saved.msg = 'Saved walk to device local storage.'
        saved.res = { saved: { insertedId: _id } }
        saved.scope = 'local'
        saved.newCsrfToken = credentials.csrfTokenHidden
        console.log('local isaved', saved)
        resolve(saved)
      }
      transaction.oncomplete = (e) => {
        console.log('tranaction complete', e)
        console.log(saved)
      }
    })
    console.log('localSaved', localSaved)
  }
  const formData = new FormData()
  formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
  formData.append('walk', JSON.stringify(walkState.geojson))
  const opts = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer: ${credentials.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(credentials.url, opts)
  const saved = { status: null, msg: null }
  try {
    response = await fetch(request)
    json = await response.json()
    console.log(json)
    if (json.saved.acknowledged === true && json.saved.insertedId) {
      console.log('new walk _id:', json.saved.insertedId)
    }
    saved.status = 'ok'
    saved.msg = 'Saved walk.'
    saved.res = json
    saved.scope = 'remote'
    console.log('what happened to saved?', saved)
    // return saved
    remoteSaved = saved
  } catch (e) {
    console.log('worker::save::fetch failed')
    console.log(e)
    saved.status = 'failed'
    saved.msg = 'Failed to save walk to database for some reason.'
    console.log('what happened to saved?', saved)
    return saved
  }
  return (credentials.scope === 'local') ? localSaved : remoteSaved
}
async function exportAs(credentials) {
  console.log('worker::exportAs(credentials)', credentials)
  let response
  const { format } = credentials
  const body = {}
  let kml
  let gpx
  // let geojson
  let walk
  let newCsrfToken
  if (credentials.scope === 'local') {
    console.log(`getting local walk id ${credentials.id}`)
    walk = await new Promise((resolve, reject) => {
      console.log('db handle opened?', db)
      const transaction = db.transaction(OBJSTORENAME, 'readonly')
      const store = transaction.objectStore(OBJSTORENAME)
      console.log('store', store)
      const request = store.get(credentials.id)
      request.onerror = (e) => {
        console.log(`rejecting store.get(${credentials.id})`, e)
        // eslint-disable-next-line
        reject({ status: 'failed', msg: 'failed to get walk from idb' })
      }
      request.onsuccess = (e) => {
        console.log(`store.get(${credentials.id})`, e.target)
        console.log('request.result', e.target.result)
        const _walk = e.target.result ?? {}
        console.log('about to resolve local walk', _walk)
        resolve(_walk)
      }
      transaction.oncomplete = (e) => {
        console.log('transaction complete', e)
        // console.log(walk)
      }
    })
    body.newCsrfToken = credentials.csrfTokenHidden
    body.msg = 'Walk retrieved fom local device.'
    body.status = 'ok'
    body.scope = credentials.scope
  } else {
    const formData = new FormData()
    formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
    formData.append('walkId', credentials.id)
    const opts = {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${credentials.jwtAccess}`,
        'X-ASYNCREQUEST': true,
      },
      body: formData,
    }
    const request = new Request(credentials.url, opts)
    try {
      response = await fetch(request)
      const json = await response.json()
      console.log('showWalk response:', json)
      walk = json.walk
      newCsrfToken = json.newCsrfToken
      body.newCsrfToken = newCsrfToken
    } catch (e) {
      console.error(e)
      walk = { status: 'failed', msg: 'failed to retrieve walk from db', e }
    }
  }
  /* eslint-disable no-use-before-define */
  if (format === 'kml') {
    if (walk.features[0].properties?.timestamps) {
      console.log('exporting kmlTrack')
      kml = kmlTrack(walk)
    } else {
      console.log('exporting kmlLineString')
      kml = kmlLineString(walk)
    }
    console.log('kml', kml)
    body.kml = kml
  }
  if (format === 'gpx') {
    gpx = gpxTrack(walk)
    console.log('gpx', gpx)
    body.gpx = gpx
  }
  if (format === 'geojson') {
    delete walk._id
    delete walk.userId
    body.geojson = JSON.stringify(walk)
    console.log('geojson', walk)
  }
  /* eslint-enable no-use-before-define */
  const fmt = { year: 'numeric', month: 'short', day: 'numeric' }
  const niceDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', fmt)
  const _name = `${walk.features[0].properties.name} ${niceDate}`
    .replace(/ /g, '-')
    .replace(/[()]/g, '_')
    .replace(/[,’?!#]/g, '')
  body.filename = `${_name}.${format}`
  return body
}

function gpxTrack(walk) {
  const fmt = { year: 'numeric', month: 'short', day: 'numeric' }
  const niceDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', fmt)
  console.log('niceDate', niceDate)
  const shortDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', { year: 'numeric', month: '2-digit', day: 'numeric' })
  console.log('shortDate', shortDate)
  // const last = walk.features[0].geometry.coordinates.length - 1
  // console.log('last', last)
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1"
version="1.1"
creator="${origin}"
xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
xsi:schemaLocation="`
  + 'http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd\n'
  + 'http://www.topografix.com/GPX/gpx_style/0/2 '
  + 'http://www.topografix.com/GPX/gpx_style/0/2/gpx_style.xsd \n'
  + 'http://www.topografix.com/GPX/gpx_overlay/0/4 '
  + 'http://www.topografix.com/GPX/gpx_overlay/0/4/gpx_overlay.xsd \n'
  + 'http://www.topografix.com/GPX/gpx_modified/0/1 '
  + 'http://www.topografix.com/GPX/gpx_modified/0/1/gpx_modified.xsd">\n '
  + `<metadata>
     <name>${appName}</name>
     <desc>Take a walk.  Record where you went.  Export the data in GPX format.</desc>
     <author>
       <name>Matthew Duffy</name>
       <email>mattduffy@gmail.com</email>
       <link href="${origin}">
         <text>Record your walk.</text>
         <type>text/html</type>
       </link>
     </author>
     <copyright author="Matthew Duffy">
       <year>2025</year>
     </copyright>
     <link href="${origin}">
       <text>Record your walk.</text>
       <type>text/html</type>
     </link>
     <time>${new Date(walk.features[0].properties.date).toISOString()}</time>
  </metadata>
  <trk>
     <name>${walk.features[0].properties.name}</name>
     <cmt>${walk.features[0].properties.geocode}</cmt>
     <desc>
         Duration: ${
  new Date(walk.features[0].properties.duration)
    .toISOString().slice(11, 19)
}\n
         Distance: ${walk.features[0].properties.distance.toFixed(1)} meters.
     </desc>
     <type>Walk</type>
     <trkseg>
       ${walk.features[0].geometry.coordinates.map((segment) => { // eslint-disable-line
         return segment.map((c) => { // eslint-disable-line
    return `<trkpt lat="${c[1]}" lon="${c[0]}">
      <ele>${c[3]}</ele>
      <time>${new Date(c[6]).toISOString()}</time>
      <fix>3d</fix>
    </trkpt>`
         }).join('\n')
  }).join('\n')}
     </trkseg>
  </trk>
 </gpx>
</xml>`
}

function kmlTrack(walk) {
  const fmt = { year: 'numeric', month: 'short', day: 'numeric' }
  const niceDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', fmt)
  const shortDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', { year: 'numeric', month: '2-digit', day: 'numeric' })
  // const last = walk.features[0].geometry.coordinates.length - 1
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"
  xmlns:gx="http://www.google.com/kml/ext/2.2"
  xmlns:atom="http://www.w3.org/2005/Atom">
  <Document>
    <atom:author>
      <atom:name>Matthew Duffy</atom:name>
    </atom:author>
    <atom:link href="http://walk.genevalakepiers.com" />
    <open>1</open>
    <name>${walk.features[0].properties.name} ${shortDate}</name>
    <visibility>1</visibility>
    <description>
      <![CDATA[
      <p>${walk.features[0].properties.name}</p>
      <p>${walk.features[0].properties.geocode}</p>
      <p>${niceDate}</p>
      <p>Duration ${new Date(walk.features[0].properties.duration)
    .toISOString().slice(11, 19)}</p> 
      <p>Distance ${walk.features[0].properties.distance.toFixed(1)} meters</p>
      ]]>
    </description>
    <LookAt>
      <gx:TimeSpan>
        <begin>${new Date(walk.features[0].properties.startTime).toISOString()}</begin>
        <end>${new Date(walk.features[0].properties.endTime).toISOString()}</end>
      </gx:TimeSpan>
      <longitude>${walk.features[0].properties.startPosition.longitude}</longitude>
      <latitude>${walk.features[0].properties.startPosition.latitude}</latitude>
      <range>1300.000000</range> 
    </LookAt> 
    <Style id="check-hide-children">
      <ListStyle>
        <listItemType>check</listItemType>
      </ListStyle>
    </Style>
    <styleUrl>#check-hide-children</styleUrl>
    <Style id="myWalkStyle">
      <LineStyle>
        <color>ffD94F32</color>
        <width>6</width>
      </LineStyle>
      <IconStyle>
        <Icon>
          <href>http://maps.google.com/mapfiles/dir_0.png</href>
          <scale>1.0</scale>
        </Icon>
      </IconStyle>
    </Style>
    <Placemark>
      <name>Start</name>
      <Style id="grn-pushpin">
        <IconStyle>
          <Icon>
            <href>http://maps.google.com/mapfiles/kml/pushpin/grn-pushpin.png</href>
            <scale>1.0</scale>
          </Icon>
        </IconStyle>
      </Style>
      <styleUrl>#grn-pushpin</styleUrl>
      <description><![CDATA[
        <p>Start time: ${new Date(walk.features[0].properties.startTime)
    .toISOString().slice(11, 19)}</p>
        <p>
          Start location:<br>
          longitude ${walk.features[0].properties.startPosition.longitude}<br>
          latitude  ${walk.features[0].properties.startPosition.latitude}
        </p>
        ]]>
      </description>
      <Point>
        <coordinates>
          ${walk.features[0].properties.startPosition.longitude},
          ${walk.features[0].properties.startPosition.latitude},
          ${walk.features[0].properties.startPosition.altitude}
        </coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <name>Finish</name>
      <Style id="ylw-pushpin">
        <IconStyle>
          <Icon>
            <href>http://maps.google.com/mapfiles/kml/pushpin/ylw-pushpin.png</href>
            <scale>1.0</scale>
          </Icon>
        </IconStyle>
      </Style>
      <styleUrl>#ylw-pushpin</styleUrl>
      <description>
        <![CDATA[<p>Finish time: ${new Date(walk.features[0].properties.endTime)
    .toISOString().slice(11, 19)}</p>
        <p>
          Finish location: <br>
          longitude ${walk.features[0].properties.endPosition.longitude}<br>
          latitude  ${walk.features[0].properties.endPosition.latitude}
        </p>]]>
      </description>
      <Point>
        <coordinates>
          ${walk.features[0].properties.endPosition.longitude},
          ${walk.features[0].properties.endPosition.latitude},
          ${walk.features[0].properties.endPosition.altitude}
        </coordinates>
      </Point>
    </Placemark>
    <Placemark> 
      <styleUrl>#myWalkStyle</styleUrl> 
      <name>walk route</name>
      <description>
      <![CDATA[<p>${walk.features[0].properties.name}</p>
      <p>${walk.features[0].properties.geocode}</p>
      <p>${niceDate}</p>
      <p>Duration ${new Date(walk.features[0].properties.duration)
    .toISOString().slice(11, 19)}</p> 
      <p>Distance ${walk.features[0].properties.distance.toFixed(1)} meters</p>]]>
    </description>
    <gx:Track id="theWalk">
        <gx:interpolate>1</gx:interpolate>
        <tessellate>1</tessellate>
        <altitudeMode>clampToGround</altitudeMode>
        ${walk.features[0].geometry.coordinates.map((segment) => { // eslint-disable-line
          return segment.map((t) => { // eslint-disable-line
    return `<when>${new Date(t[5]).toISOString()}</when>`
          }).join('\n')
        }).join('\n')}
        ${walk.features[0].geometry.coordinates.map((segment) => { // eslint-disable-line
          return segment.map((w) => { // eslint-disable-line
    return `<gx:coord>${w[0]} ${w[1]} ${w[3]}</gx:coord>`
          }).join('\n')
        }).join('\n')}
      </gx:Track> 
    </Placemark>
  </Document>
</kml>
`
}

function kmlLineString(walk) {
  console.log('kmlLineString(walk)', walk)
  // const coords = walk.features[0].geometry.coordinates
  const coords = walk.features[0].geometry.coordinates
  const fmt = { year: 'numeric', month: 'short', day: 'numeric' }
  const niceDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', fmt)
  const shortDate = new Date(walk.features[0].properties.date)
    .toLocaleString('en-US', { year: 'numeric', month: '2-digit', day: 'numeric' })
  // const last = walk.features[0].geometry.coordinates.length - 1
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"
  xmlns:gx="http://www.google.com/kml/ext/2.2"
  xmlns:atom="http://www.w3.org/2005/Atom">
  <Document>
    <atom:author>
      <atom:name>Matthew Duffy</atom:name>
    </atom:author>
    <atom:link href="http://walk.genevalakepiers.com" />
    <open>1</open>
    <visibility>1</visibility>
    <Style id="myWalkStyle">
      <LineStyle id="walk">
        <color>ffD94F32</color>
        <width>5.0</width>
      </LineStyle>
    </Style>
    <Style id="grn-pushpin">
      <IconStyle id="mygrnpushpin">
        <Icon>
          <href>http://maps.google.com/mapfiles/kml/pushpin/grn-pushpin.png</href>
          <scale>1.0</scale>
        </Icon>
      </IconStyle>
    </Style>
    <Style id="ylw-pushpin">
      <IconStyle id="myylwpushpin">
        <Icon>
          <href>http://maps.google.com/mapfiles/kml/pushin/ylw-pushpin.png</href>
          <scale>1.0</scale>
        </Icon>
      </IconStyle>
    </Style>
    <Placemark>
      <name>${walk.features[0].properties.name} ${shortDate}</name>
      <styleUrl>#myWalkStyle</styleUrl> 
      <description>
        <![CDATA[<h3>${walk.features[0].properties.name}</h3>
        <h4>${walk.features[0].properties.geocode}</h4>
        <h4>${niceDate}</h4>
        <p>Duration ${new Date(walk.features[0].properties.duration)
    .toISOString().slice(11, 19)}</p> 
        <p>Distance ${walk.features[0].properties.distance.toFixed(1)} meters</p>]]>
      </description>
      <LookAt>
        <longitude>${walk.features[0].properties.startPosition.longitude}</longitude>
        <latitude>${walk.features[0].properties.startPosition.latitude}</latitude>
        <heading>${walk.features[0].properties.startPosition.heading}</heading>
        <altitude>${walk.features[0].properties.startPosition.altitude}</altitude>
        <tilt>0</tilt>
        <range>1000</range>
      </LookAt>
      <MultiGeometry>
        <LineString>
          <tessellate>1</tessellate>
          <altitudeMode>clampToGround</altitudeMode>
          <coordinates>
            ${coords.map((segment) => { // eslint-disable-line
              return segment.map((c) => { // eslint-disable-line
                return `${c[0]},${c[1]},${c[3]} `
              }).join('\n')
            }).join('\n')}
          </coordinates>
        </LineString>
      </MultiGeometry>
    </Placemark>
    <Placemark>
      <name>Start</name>
      <description><![CDATA[
        <p>Start time: ${new Date(walk.features[0].properties.startTime)
    .toISOString().slice(11, 19)}</p>
        <p>
          Start location:<br>
          longitude ${walk.features[0].properties.startPosition.longitude}<br>
          latitude  ${walk.features[0].properties.startPosition.latitude}<br>
          altitude  ${walk.features[0].properties.startPosition.altitude}
        </p>
        ]]>
      </description>
      <Style id="grn-pushpin">
        <IconStyle id="mygrnpushpin">
          <Icon>
            <href>http://maps.google.com/mapfiles/kml/pushpin/grn-pushpin.png</href>
            <scale>1.0</scale>
          </Icon>
        </IconStyle>
      </Style>
      <Point>
        <coordinates>
          ${walk.features[0].properties.startPosition.longitude},
          ${walk.features[0].properties.startPosition.latitude},
          ${walk.features[0].properties.startPosition.altitude},
        </coordinates>
      </Point>
    </Placemark>
    <Placemark>
      <MultiGeometry>
        <LineString>
          <tessellate>1</tessellate>
          <altitudeMode>clampToGround</altitudeMode>
          <coordinates>
            ${coords.map((c) => `${c[0]}, ${c[1]}, ${c[2]}`).join('\n')}
          </coordinates>
        </LineString>
      </MultiGeometry>
    </Placemark>
    <Placemark>
      <name>Finish</name>
      <description><![CDATA[
        <p>Finish time: ${new Date(walk.features[0].properties.endTime)
    .toISOString().slice(11, 19)}</p>
        <p>
          Finish location: <br>
          longitude ${walk.features[0].properties.endPosition.longitude}<br>
          latitude  ${walk.features[0].properties.endPosition.latitude}<br>
          altitude  ${walk.features[0].properties.endPosition.altitude}
        </p>
        ]]></description>
      <Style id="ylw-pushpin">
        <IconStyle id="myylwpushpin">
          <Icon>
            <href>http://maps.google.com/mapfiles/kml/pushpin/ylw-pushpin.png</href>
            <scale>1.0</scale>
          </Icon>
        </IconStyle>
      </Style>
      <Point>
        <coordinates>
          ${walk.features[0].properties.endPosition.longitude},
          ${walk.features[0].properties.endPosition.latitude},
          ${walk.features[0].properties.endPosition.altitude},
        </coordinates>
      </Point>
    </Placemark>
  </Document>
</kml>
`
}

async function showWalk(credentials) {
  console.log('woker::showWalk(credentials)', credentials)
  let response
  let walk
  let auth
  if (credentials.scope === 'local') {
    console.log(`getting local walk id ${credentials.id}`)
    walk = {}
    auth = 'no'
    // return await new Promise((resolve, reject) => {
    return new Promise((resolve, reject) => {
      console.log('db handle opened?', db)
      const transaction = db.transaction(OBJSTORENAME, 'readonly')
      const store = transaction.objectStore(OBJSTORENAME)
      console.log('store', store)
      const request = store.get(credentials.id)
      request.onerror = (e) => {
        console.log(`rejecting store.get(${credentials.id})`, e)
        // eslint-disable-next-line
        reject({ status: 'failed', msg: 'failed to get walk from idb' })
      }
      request.onsuccess = (e) => {
        console.log(`store.get(${credentials.id})`, e.target)
        console.log('request.result', e.target.result)
        walk.walk = e.target.result ?? {}
        walk.scope = credentials.scope
        walk.msg = 'Walk retrieved fom local device.'
        walk.status = 'ok'
        walk.newCsrfToken = credentials.csrfTokenHidden
        walk.auth = auth
        walk.test = 'request.onsuccess'
        console.log('about to resolve local walk', walk)
        resolve(walk)
      }
      transaction.oncomplete = (e) => {
        walk.test = 'transaction.oncomplete'
        console.log('transaction complete', e)
        console.log(walk)
        // resolve(walk)
      }
    })
  }
  const formData = new FormData()
  formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
  formData.append('walkId', credentials.id)
  const opts = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${credentials.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(credentials.url, opts)
  try {
    response = await fetch(request)
    const json = await response.json()
    console.log('showWalk response:', json)
    walk = json
    walk.newCsrfToken = json.newCsrfToken
  } catch (e) {
    console.error(e)
    walk = { status: 'failed', msg: 'failed to retrieve walk from db', e }
  }
  return walk
}
async function getList(credentials) {
  console.log('woker::getList')
  let response
  const list = { remoteList: null, localList: null, auth: null }
  let auth
  console.log('is logged in: ', isLoggedIn)
  console.log('user: ', user)
  console.log('list request scope', credentials.scope)
  if (credentials.scope === 'local' || credentials.scope === 'both') {
    auth = 'no'
    await new Promise((resolve, reject) => {
      console.log('db handle opened?', db)
      const transaction = db.transaction(OBJSTORENAME, 'readonly')
      const store = transaction.objectStore(OBJSTORENAME)
      const dateIdx = store.index('dateIdx')
      console.log('dateIdx', dateIdx)
      const request = dateIdx.getAll()
      request.onerror = (e) => {
        console.log('rejecting store.getAll() result', e)
        reject(e)
      }
      request.onsuccess = (e) => {
        console.log('store.getAll()', e.target)
        console.log('request.result', e.target.result)
        list.localList = e.target.result.reverse() ?? []
        list.scope = credentials.scope
        list.msg = 'All walks saved to local device.'
        list.status = 'ok'
        list.newCsrfToken = credentials.csrfTokenHidden
        list.auth = auth
        console.log('about to resolve local list', list)
        resolve(list)
      }
      transaction.oncomplete = (e) => {
        console.log('transaction complete', e)
        console.log(list)
        resolve(list)
      }
    })
    if (!isLoggedIn) {
      console.log('getList not logged in, returning store.getAll().result')
      return list
    }
  }
  if (credentials.scope !== 'local') {
    const formData = new FormData()
    formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
    formData.append('userEmail', user.email)
    const opts = {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${credentials.jwtAccess}`,
        'X-ASYNCREQUEST': true,
      },
      body: formData,
    }
    const request = new Request(credentials.url, opts)
    auth = 'yes'
    try {
      response = await fetch(request)
      console.log(response)
      const json = await response.json()
      console.log('getList response: ', json)
      if (json.error && json.error === 'token mismatch') {
        list.remoteList = []
      } else {
        list.remoteList = json.list
      }
      list.auth = auth
      list.newCsrfToken = json.newCsrfToken
    } catch (e) {
      console.error(e)
      list.remoteList = []
      list.localList = []
      list.auth = auth
      list.error = e
    }
  }
  console.log('about to return final list', list)
  return list
}
async function refresh(o) {
  console.log('worker::refresh(o) ', o)
  const formData = new FormData()
  formData.append('jwtAccess', o.jwtAccess)
  formData.append('csrfTokenHidden', o.csrfTokenHidden)
  const opts = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${o.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(o.url, opts)
  let response
  let _user
  try {
    response = await fetch(request)
    _user = await response.json()
  } catch (e) {
    console.error('failed to refresh user.')
    console.error(e)
  }
  isLoggedIn = true
  user = _user
  console.log('refreshed isLoggedIn: ', isLoggedIn)
  console.log('refreshed user: %o', user)
  return user
}
async function login(credentials) {
  console.log('worker::login(credentials): ', credentials)
  const formData = new FormData()
  formData.append('csrfTokenHidden', credentials.csrfTokenHidden)
  formData.append('username', credentials.email)
  formData.append('password', credentials.password)
  formData.append('jwtAccess', credentials.jwtAccess)
  const opts = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${credentials.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
    body: formData,
  }
  const request = new Request(credentials.url, opts)
  let response
  let _user
  try {
    response = await fetch(request)
    _user = await response.json()
    console.log(_user)
    if (!/failed/i.test(_user.status)) {
      isLoggedIn = true
      console.log('worker::login - success: ', _user)
    } else {
      console.log('worker::login - failed : ', _user)
      return {
        TASK: 'LOGIN',
        login: 'failed',
        user: null,
        cause: _user,
        newCsrfToken: _user.newCsrfToken,
      }
    }
  } catch (e) {
    console.error(e)
    return { TASK: 'LOGIN', login: 'failed', cause: e }
  }
  user = _user
  console.log('is logged in: ', isLoggedIn)
  console.log('user: ', user)
  return { TASK: 'LOGIN', user: _user, cause: { status: null } }
}

async function logout(data) {
  const opts = {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${data.jwtAccess}`,
      'X-ASYNCREQUEST': true,
    },
  }
  const request = new Request(data.url, opts)
  let response
  let json
  try {
    response = await fetch(request)
    json = await response.json()
  } catch (e) {
    return { TASK: 'LOGOUT', logout: 'failed', cause: e }
  }
  isLoggedIn = false
  user = null
  return { TASK: 'LOGOUT', response: json }
}

function startWalk(s) {
  console.log('worker::startWalk(s)', s)
  walkState.name = s.name
  walkState.geocode = s.geocode
  walkState.location = s.location
  walkState.weights = s.weights
  walkState.bmr = s.bmr
  walkState.terrain = s.terrain
  walkState.shoe = s.shoe
  walkState.date = s.date
  walkState.startTime = s.startTime
  walkState.startPosition = s.startPosition
  walkState.addPoint(
    { ...s.startPosition, timestamp: walkState.startTime, distance: 0 },
    s.u,
    s.verbose,
  )
  walkState.c = s.c
}

function setWayPoint(w) {
  walkState.addPoint(w.wp, w.u, w.verbose)
  walkState.c = w.c
  // walkState.printPoints()
}

function endWalk(e) {
  console.log('worker::endWalk(e)', e)
  walkState.endTime = e.endPosition.timestamp
  walkState.endPosition = e.endPosition
  walkState.addPoint(e.endPosition, e.u, e.verbose)
  walkState.c = e.c
}

onmessage = async (e) => {
  if (e.data?.TASK) {
    switch (e.data.TASK) {
      case 'INIT':
        ({
          origin,
          appName,
          VERSION,
          VERBOSE,
        } = e.data)
        if (walkState && !walkState.version) {
          walkState.version = VERSION
        }
        break
      case 'SETUP':
        if (e.data.isAuth) {
          postMessage({ TASK: 'SETUP', ...await refresh(e.data) })
        }
        break
      case 'LOGIN':
        try {
          const result = await login(e.data)
          console.log('worker: ', result)
          postMessage(result)
        } catch (err) {
          console.log('worker: login failed: ', err)
          postMessage({ err: 'login failed', cause: err })
        }
        break
      case 'LOGOUT':
        try {
          const result = await logout(e.data)
          console.log('worker: ', result)
          postMessage(result)
        } catch (err) {
          console.log('logout failed: ', err)
          postMessage({ err: 'logout failed', cause: err })
        }
        break
      case 'GET_LIST':
        console.log(e.data.TASK)
        try {
          postMessage({ TASK: 'GET_LIST', ...await getList(e.data) })
        } catch (err) {
          console.error(`${e.data.TASK} failed.`, err)
          postMessage({ TASK: 'GET_LIST', err: 'getList failed', cause: err })
        }
        break
      case 'SET_PREF':
        console.log(e.data.TASK, e.data)
        postMessage({ TASK: 'SET_PREF', ...await setPref(e.data) })
        break
      case 'GET_HEADING':
        heading(e.data.p1, e.data.p2)
        pointDistance(e.data.p1, e.data.p2)
        break
      case 'START_WALK':
        console.log(e.data.TASK, e.data)
        startWalk(e.data)
        break
      case 'SET_WAYPOINT':
        console.log(e.data.TASK, e.data.wp)
        setWayPoint(e.data)
        break
      case 'STOP_WALK':
        console.log(e.data.TASK, e.data)
        endWalk(e.data)
        break
      case 'SAVE_WALK':
        console.log(e.data.TASK, e.data)
        postMessage({ TASK: 'SAVE', ...await saveWalk(e.data) })
        break
      case 'CLEAR_WALK':
        console.log(e.data.TASK)
        walkState.clear()
        // console.log('walk state is clear: ', walkState.get())
        break
      case 'DELETE_WALK':
        console.log('worker', e.data.TASK)
        postMessage({ TASK: 'DELETE', ...await deleteWalk(e.data) })
        break
      case 'GET_WALK':
        console.log('worker', e.data.TASK)
        postMessage({ TASK: 'GET_WALK', ...await showWalk(e.data) })
        break
      case 'EXPORT_WALK':
        console.log('worker', e.data.TASK)
        postMessage({ TASK: 'EXPORT_WALK', ...await exportAs(e.data) })
        break
      default:
        console.info(e)
        console.warn('Worker: received an unknown task from the main script.')
        console.warn('message data: ', e.data)
        throw new Error(`unsupported task: ${e.data.TASK}`)
    }
  }
}
postMessage('Take a walk.')
