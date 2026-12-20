## Pre-calculate calories for found hiking trails
- [ ] correlate trail waypoints track from OSM search with DEM for lat/long/elevation data
- [ ] pre-calculate calories for correlated trail dataset
- [ ] difficulty maxtrix of person size (sml, med, lrg) x hiking speed (slow, med, fast)

## DEM private webservice using .hgt tiles
- [ ] get local copy of .hgt tiles for coterminus US
- [ ] create python program that gets elevation data from .hgt tiles by lat/lon
- [ ] set up python (bottle? or flask?) micro-service that accepts GET requests with lat/lon, returns elevation in meters

## Community-building Features
- [ ] allow users to share the route of their completed hikes
- [ ] create a metadata dictionary of trail POIs (like drinking fountains, bathrooms, photos, etc)
- [ ] trail POIs should populate on the trail in the map view
- [ ] anyone can contribute new POIs to shared trails
- [ ] when a saved trail is shared, any POIs originally created get made public
- [ ] while hiking, tap a button in map view to trigger menu of POI types to select

## OpenStreet Map search for nearby trails
- [x] look into setting up local deployment of OSM, for reasons...
- [x] add new button/tab to nav bar to display trail search card
- [ ] ~~use OSM overpass api to query for nearby hiking trails~~
- [ ] search parameters: distance from user, trail difficulty, etc
- [ ] allow user to save a discovered trail to their personal list of trails-to-hike

## Enriched after-hike report
- [ ] add distance half-way time split
- [ ] add per-mile time splits
- [ ] add mile marker map annotations on linestring
- [x] add dropdown list of available calorie model values

## Progress reporting during active hike
- [ ] keep a running distance total during the active hike
- [ ] keep a running calorie total during the active hike
- [ ] keep a running elevation-climbed total during the active hike 

## Improve app loading times
- [x] make icon file sizes much smaller
- [ ] ~~maybe convert png icons to svg format~~
- [x] maybe base64 encode icons, embed directly in walk.css reducing total # of http requests
- [x] nginx compression ???
- [ ] nginx proxy cache ???

## Add more fields to user preferences
- [x] preferred calorie model to use (pandolf, minimum mechanics, or lcda)
- [x] first and last name fields
- [x] some kind of list of shoes worn during hikes
- [x] BMR values (age, height, weight, gender) for minimum mechanics model
- [x] default ruck weights (to be automatically populated in Start Walk card)
- [x] map orientation (north up vs heading up)
- [x] preference for units displayed

## Calorie estimates for completed hikes
- [x] implement pandolf-santee predictive model for hike waypoint dataset
- [x] add calorie hook to save hike routine
- [x] add calorie result to geojson file when saving hike

## Set up Koa stub server for testing
- [x] install koa
- [x] set up a basic koa app with simple routes
- [x] set up view template system (probably ejs)
- [x] set up minimally necessary middle wares
- [x] set up basic session handling
- [x] ↳ set up redis session handler
- [x] add model for user account objects
- [x] add router / controller for exposing user model actions
- [x] add login / logout router 
- [x] ↳ add ctx middleware to check if user is logged in and repopulate ctx.state.user
- [x] add application middleware to handle webfinger and host-meta requests
- [x] add /user/:username and /:@<username> routes to in prep for webfinger support
