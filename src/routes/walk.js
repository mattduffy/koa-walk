/**
 * @summary Koa router for the main top-level pages.
 * @module @mattduffy/koa-stub
 * @author Matthew Duffy <mattduffy@gmail.com>
 * @description The router for the top level app URLs.
 * @file src/routes/walk.js
 */

import Router from '@koa/router'
import { ulid } from 'ulid'
import { ObjectId } from 'mongodb'
import { App } from '../models/app.js'
// import { Users } from '../models/users.js'
// import { models as calorieModels } from '@mattduffy/calories'
import { _log, _error } from '../utils/logging.js'
import { toMultiLineString } from '../../public/j/geometry.js'
import { redis } from '../daos/impl/redis/redis-client.js'
import {
  addIpToSession,
  doTokensMatch,
  processFormData,
  hasFlash,
} from './middlewares.js'

const walkLog = _log.extend('walk')
const walkError = _error.extend('walk')
/* eslint-disable-next-line no-unused-vars */
function sanitize(param) {
  // fill in with some effective input scubbing logic
  if (!param) walkError('missing param')
  return param
}

walkLog(await redis.ping())

const router = new Router()

router.get('test', '/test', addIpToSession, async (ctx) => {
  const log = walkLog.extend('index-TEST')
  log(router.stack[0].path)
  log(router.stack[0].opts)
  log(router.stack[0].methods)
  log(router.stack[0].stack)
  ctx.type = 'application/json; charset=utf-8'
  ctx.body = router.stack
})

router.get('ruckIndex', '/ruck', addIpToSession, hasFlash, async (ctx) => {
  const log = walkLog.extend('ruckIndex')
  // const error = walkError.extend('ruckIndex')
  log('inside ruck index')
  ctx.status = 200
  const csrfToken = ulid()
  ctx.session.csrfToken = csrfToken
  ctx.cookies.set('csrfToken', csrfToken, { httpOnly: true, sameSite: 'strict' })
  const locals = {
    layout: '../ruck/template',
    csrfToken,
    sessionUser: ctx.state.sessionUser,
    flash: ctx.flash?.ruck ?? {},
    title: `${ctx.app.site}: Ruck`,
    isAuthenticated: ctx.state.isAuthenticated ?? false,
    preferences: ctx.state.sessionUser?.preferences ?? false,
  }
  await ctx.render('index', locals)
})

router.get('index', '/', addIpToSession, hasFlash, async (ctx) => {
  const log = walkLog.extend('index')
  // const error = walkError.extend('index')
  log('inside walk router: /')
  // log('was this a redirect from /mapkit/getToken?', ctx.request.headers)
  ctx.status = 200
  const csrfToken = ulid()
  ctx.session.csrfToken = csrfToken
  ctx.cookies.set('csrfToken', csrfToken, { httpOnly: true, sameSite: 'strict' })
  log('sessionUser: ', ctx.state?.sessionUser?.username)
  log('sessionUser email: ', ctx.state?.sessionUser?.email?.primary)
  log('isAuthenticated: ', ctx.state.isAuthenticated ?? false)
  log('preferences: ', ctx.state?.sessionUser?.preferences)
  log('preferences.orientation: ', ctx.state?.sessionUser?.preferences?.orientation)

  const db = ctx.state.mongodb.client.db(ctx.state.mongodb.client.dbName)
    .collection('app')
  const locals = {
    csrfToken,
    sessionUser: ctx.state.sessionUser,
    body: ctx.body,
    flash: ctx.flash?.index ?? {},
    title: `${ctx.app.site}: Walk`,
    isAuthenticated: ctx.state.isAuthenticated ?? false,
    preferences: ctx.state.sessionUser?.preferences ?? false,
    VERSION: await App.collectionVersion(db, ctx.app.site, 'walk'),
  }
  await ctx.render('index', locals)
})

router.post('refresh', '/user/refresh', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('refresh')
  // const error = walkError.extend('refresh')
  log('inside walk router: /refresh')
  let body
  const [csrfTokenHidden] = ctx.request.body.csrfTokenHidden
  log(`csrfTokenHidden: ${csrfTokenHidden}`)
  const newCsrfToken = ulid()
  if (doTokensMatch(ctx)) {
    ctx.session.csrfToken = newCsrfToken
    ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
    if (ctx.state?.sessionUser) {
      body = {
        status: 'success',
        user: {
          first: ctx.state.sessionUser.firstName,
          last: ctx.state.sessionUser.lastName,
          email: ctx.state.sessionUser.email.primary,
        },
        newCsrfToken,
      }
      log(`refreshing user: ${body}`)
    } else {
      // body = { status: 'failed', user: {}, newCsrfToken }
      body = { status: 'annonymous', user: {}, newCsrfToken }
    }
    ctx.status = 200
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
})

router.post(
  'setPref',
  '/user/preferences/update',
  addIpToSession,
  processFormData,
  async (ctx) => {
    const log = walkLog.extend('setPref')
    const error = walkError.extend('setPref')
    const newCsrfToken = ulid()
    const body = {}
    body.newCsrfToken = newCsrfToken
    ctx.status = 200
    ctx.type = 'application/json; charset=utf-8'
    log('inside walk router: /user/preferences/update')
    if (doTokensMatch(ctx)) {
      if (!ctx.state?.isAuthenticated) {
        const msg = 'user is not authenticated, no access to saved preferences.'
        error(msg)
        body.message = msg
        body.status = 401
      } else {
        log('sessionUser: ', ctx.state?.sessionUser?.username)
        log('sessionUser email: ', ctx.state?.sessionUser?.email?.primary)
        log('isAuthenticated: ', ctx.state.isAuthenticated ?? false)
        log('request body: ', ctx.request.body)
        let units
        if (ctx.request.body?.units) {
          // eslint-disable-next-line
          [units] = ctx.request.body?.units
        }
        let orientation
        if (ctx.request.body?.orientation) {
          // eslint-disable-next-line
          [orientation] = ctx.request.body?.orientation
        }
        let height
        if (ctx.request.body?.height) {
          // eslint-disable-next-line
          [height] = ctx.request.body?.height
        }
        let age
        if (ctx.request.body?.age) {
          // eslint-disable-next-line
          [age] = ctx.request.body?.age
        }
        let sex
        if (ctx.request.body?.sex) {
          // eslint-disable-next-line
          [sex] = ctx.request.body?.sex
        }
        let bodyWeight
        if (ctx.request.body?.bodyWeight) {
          // eslint-disable-next-line
          [bodyWeight] = ctx.request.body.bodyWeight
        }
        let ruckWeight
        if (ctx.request.body?.ruckWeight) {
          // eslint-disable-next-line
          [ruckWeight] = ctx.request.body.ruckWeight
        }
        let waterOunces
        if (ctx.request.body?.waterOunces) {
          // eslint-disable-next-line
          [waterOunces] = ctx.request.body.waterOunces
        }
        let shoes
        if (ctx.request.body?.shoes) {
          // eslint-disable-next-line
          [shoes] = ctx.request.body.shoes
        }
        let firstName
        if (ctx.request.body?.firstName) {
          // eslint-disable-next-line
          [firstName] = ctx.request.body.firstName
        }
        let lastName
        if (ctx.request.body?.lastName) {
          // eslint-disable-next-line
          [lastName] = ctx.request.body.lastName
        }
        let calorieModel
        if (ctx.request.body?.calorieModel) {
          // eslint-disable-next-line
          [calorieModel] = ctx.request.body.calorieModel
        }
        log('preference units:       ', units)
        log('preference orientation: ', orientation)
        log('preference height: ', height)
        log('preference age: ', age)
        log('preference sex: ', sex)
        log('preference bodyWeight: ', bodyWeight)
        log('preference ruckWeight: ', ruckWeight)
        log('preference waterOunces: ', waterOunces)
        log('preference shoes: ', shoes)
        log('preference firstName: ', firstName)
        log('preference lastName: ', lastName)
        log('preference calorieModel: ', calorieModel)
        if (units) {
          ctx.state.sessionUser.preferences.units = units
        }
        if (orientation) {
          ctx.state.sessionUser.preferences.orientation = orientation
        }
        if (height) {
          ctx.state.sessionUser.preferences.height = Number.parseInt(height, 10)
        }
        if (age) {
          ctx.state.sessionUser.preferences.age = Number.parseInt(age, 10)
        }
        if (sex) {
          ctx.state.sessionUser.preferences.sex = sex.toLowerCase()
        }
        if (bodyWeight) {
          ctx.state.sessionUser.preferences.bodyWeight = bodyWeight
        }
        if (ruckWeight) {
          ctx.state.sessionUser.preferences.ruckWeight = ruckWeight
        }
        if (waterOunces) {
          ctx.state.sessionUser.preferences.waterOunces = waterOunces
        }
        if (shoes) {
          if (Array.isArray(ctx.state.sessionUser.preferences?.shoes)) {
            ctx.state.sessionUser.preferences.shoes.unshift(shoes)
          } else {
            ctx.state.sessionUser.preferences.shoes = [shoes]
          }
        }
        if (firstName) {
          ctx.state.sessionUser.preferences.firstName = firstName
          ctx.state.sessionUser.firstName = firstName
        }
        if (lastName) {
          ctx.state.sessionUser.preferences.lastName = lastName
          ctx.state.sessionUser.lastName = lastName
        }
        if (calorieModel) {
          ctx.state.sessionUser.preferences.calorieModel = calorieModel
          ctx.state.sessionUser.calorieModel = calorieModel
        }
        try {
          const temp = await ctx.state.sessionUser.update()
          log('did user.update() work to update preferences?')
          log(temp._preferences)
          body.status = 'ok'
          body.message = 'Preferences updated.'
        } catch (e) {
          error('failed to save update to user preferences.')
          error(e)
        }
        ctx.session.csrfToken = newCsrfToken
        ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
        ctx.body = body
      }
    } else {
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
      ctx.body = {
        status: 'fail',
        message: 'user is not authenticated',
        csrfToken: newCsrfToken,
      }
    }
  },
)

router.post('showWalk', '/showWalk', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('showWalk')
  const error = walkError.extend('showWalk')
  log('inside walk router: /showWalk')
  const body = {}
  const newCsrfToken = ulid()
  body.newCsrfToken = newCsrfToken
  ctx.status = 200
  ctx.type = 'application/json; charset=utf-8'
  if (doTokensMatch(ctx)) {
    if (!ctx.state?.isAuthenticated) {
      const msg = 'User is not authenticated, not able to show saved walk.'
      error(msg)
      body.message = msg
      ctx.status = 401
    } else {
      log('sessionUser: ', ctx.state?.sessionUser?.username)
      log('isAuthenticated: ', ctx.state.isAuthenticated)
      log('retrieving saved walk')
      const walkId = ctx.request.body.walkId[0]
      log(walkId)
      try {
        const db = ctx.state.mongodb.client.db()
        const collection = db.collection('walks')
        const query = { _id: new ObjectId(walkId) }
        const walk = await collection.findOne(query)
        log(walk)
        body.walk = walk
        body.msg = `found saved walk (id: ${walkId}`
      } catch (e) {
        error('failed to retrieve saved walk from db')
        error(e)
        ctx.status = 500
        body.msg = 'failed to retrieve saved walk from db'
        body.e = e
      }
      ctx.session.csrfToken = newCsrfToken
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
    }
  } else {
    ctx.session.csrfToken = newCsrfToken
    ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
  }
  ctx.body = body
})

router.get('saveWalkRedirect', '/save', addIpToSession, async (ctx) => {
  ctx.redirect('/')
})

router.post('saveWalk', '/save', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('save')
  const error = walkError.extend('save')
  log('inside walk router: /save')
  const body = {}
  const newCsrfToken = ulid()
  body.newCsrfToken = newCsrfToken
  ctx.status = 200
  ctx.type = 'application/json; charset=utf-8'
  if (doTokensMatch(ctx)) {
    const walk = JSON.parse(ctx.request.body.walk[0])
    // Clients running a cached pre-0.4 State.js still send LineStrings.
    if (walk?.features?.[0]?.geometry) {
      walk.features[0].geometry = toMultiLineString(walk.features[0].geometry)
    }
    if (!ctx.state?.isAuthenticated) {
      // const msg = 'User is not authenticated, not able to save walk.'
      // error(msg)
      // body.message = msg
      // ctx.status = 401
      log("saving an annonymous user's walk.")
      walk.userId = 'annonymous'
    } else {
      log('sessionUser: ', ctx.state?.sessionUser?.username)
      log('isAuthenticated: ', ctx.state.isAuthenticated)
      log('saving walk')
      walk.userId = ctx.state.sessionUser.id
    }
    log(walk)
    try {
      const db = ctx.state.mongodb.client.db()
      const collection = db.collection('walks')
      const saved = await collection.insertOne(walk)
      log(saved)
      body.saved = saved
      body.msg = 'saved a walk.'
    } catch (e) {
      error('failed to save walk to db')
      error(e)
      ctx.status = 500
      body.msg = 'failed to save walk to db'
      body.e = e
    }
    // }
  } else {
    ctx.session.csrfToken = newCsrfToken
    ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
  }
  ctx.body = body
})

router.post('deleteWalk', '/delete', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('delete')
  const error = walkError.extend('delete')
  log('inside walk router: /delete')
  const newCsrfToken = ulid()
  const body = {}
  body.newCsrfToken = newCsrfToken
  ctx.status = 200
  ctx.type = 'application/json; charset=utf-8'
  if (doTokensMatch(ctx)) {
    if (!ctx.state.isAuthenticated) {
      const msg = 'User is not authenticated, unable to delete walk.'
      error(msg)
      body.msg = msg
      ctx.status = 401
    } else {
      log('sessionUser: ', ctx.state?.sessionUser?.username)
      log('isAuthenticated: ', ctx.state.isAuthenticated)
      log('deleting walk')
      const [walkId] = ctx.request.body.toBeDeleted
      try {
        const db = ctx.state.mongodb.client.db()
        const collection = db.collection('walks')
        const query = { _id: new ObjectId(walkId) }
        const deleted = await collection.deleteOne(query)
        log(deleted)
        body.deleted = deleted
        if (deleted.deletedCount === 1) {
          body.msg = `deleted walk (id: ${walkId}).`
        } else {
          body.msg = `failed to delete walk ${walkId} for some reason.`
        }
      } catch (e) {
        error(e)
        error(`failed to delete walk ${walkId} from db`)
        ctx.status = 500
        body.msg = 'failed to delete walk from db'
        body.e = e
      }
      ctx.session.csrfToken = newCsrfToken
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
    }
  } else {
    ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
  }
  ctx.body = body
})

router.get('getDeleteWalk', '/delete', addIpToSession, async (ctx) => {
  ctx.redirect('/')
})

router.post('getList', '/getList', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('getList')
  const error = walkError.extend('getList')
  log('inside walk router: /getList')
  const newCsrfToken = ulid()
  const list = []
  if (doTokensMatch(ctx)) {
    if (!ctx.state?.isAuthenticated) {
      error('user is not authenticated, no list available')
      list.push({ date: new Date(), coords: [], waypoints: [] })
    } else {
      log('sessionUser: ', ctx.state?.sessionUser.username)
      log('sessionUser email: ', ctx.state?.sessionUser?.email?.primary)
      log('isAuthenticated: ', ctx.state.isAuthenticated ?? false)
      const db = ctx.state.mongodb.client.db()
      const collection = db.collection('walks')
      const filter = { userId: new ObjectId(ctx.state.sessionUser.id) }
      const project = { 'features.properties.name': 1, 'features.properties.date': 1 }
      const options = { sort: { 'features.properties.date': -1 } }
      const walks = await collection.find(filter, options).project(project).toArray()
      log(walks)
      ctx.session.csrfToken = newCsrfToken
      ctx.cookies.set('csrfToken', newCsrfToken, { httpOnly: true, sameSite: 'strict' })
      const body = {
        newCsrfToken,
        list: [...list, ...walks],
      }
      ctx.status = 200
      ctx.type = 'application/json; charset=utf-8'
      ctx.body = body
    }
  } else {
    ctx.type = 'application/json; charset=utf-8'
    ctx.body = {
      status: 'token mismatch',
      user: null,
      error: 'token mismatch',
      newCsrfToken,
    }
  }
})

router.post('getWalk', '/getWalk', addIpToSession, processFormData, async (ctx) => {
  const log = walkLog.extend('getWalk')
  const error = walkError.extend('getWalk')
  log('inside walk router: /getWalk')
  const newCsrfToken = ulid()
  let walk
  if (doTokensMatch(ctx)) {
    if (!ctx.state?.isAuthenticated) {
      error('user is not authenticated, no saved walks available')
      ctx.status = 401
      ctx.type = 'application/json; charset=utf-8'
      ctx.body = {
        status: 'not authenticated',
        walk: null,
        error: 'forbidden',
        newCsrfToken,
      }
    } else {
      log('sessionUser: ', ctx.state?.sessionUser.username)
      log('sessionUser email: ', ctx.state?.sessionUser?.email?.primary)
      log('isAuthenticated: ', ctx.state.isAuthenticated ?? false)
      const walkId = ctx.request.body.walkId[0]
      const db = ctx.state.mongodb.client.db()
      const collection = db.collection('walks')
      const query = {
        _id: new ObjectId(walkId),
        userId: new ObjectId(ctx.state.sessionUser.id),
      }
      walk = await collection.findOne(query)
      log(walk)
      ctx.status = 200
      ctx.type = 'application/json; charset=utf-8'
      ctx.body = {
        newCsrfToken,
        walk,
      }
    }
  } else {
    ctx.type = 'application/json; charset=utf-8'
    ctx.body = {
      status: 'token mismatch',
      walk: null,
      error: 'token mismatch',
      newCsrfToken,
    }
  }
})

router.get('/getGetWalk', '/getWalk', addIpToSession, async (ctx) => {
  ctx.redirect('/')
})
export { router as walk }
