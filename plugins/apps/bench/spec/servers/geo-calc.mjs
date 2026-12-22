// geo-calc: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// Its tool and parameter names are camelCase, as many real MCP servers' are (Tool-Genesis's
// own servers among them), so the Oracle task checks that a plugin keeps the names a request
// gives. The requirement states every convention the tests rely on.

export const slug = 'geo-calc'
export const level = 'medium'
export const split = 'train'
export const label = 'Travel & Maps'

export const requirement = `**System Scope:** Great-circle calculations on a spherical Earth for a flight-planning assistant.

**Required Capabilities:**

1. **Feature: Distance**
   - Description: The great-circle (haversine) distance between two points on a sphere of radius 6371 km, in kilometres (\`km\`, the default), statute miles (\`mi\`, 1.609344 km) or nautical miles (\`nmi\`, 1.852 km), rounded to 3 decimals. Any other unit is an error.
   - Key Inputs: The latitude and longitude of the start and of the end, in decimal degrees, and the unit.

2. **Feature: Initial Bearing**
   - Description: The initial great-circle bearing from the start to the end, in degrees clockwise from true north, from 0 up to but not including 360, rounded to 2 decimals (a bearing that rounds to 360 is 0). The bearing between two identical points is an error.
   - Key Inputs: The latitude and longitude of the start and of the end.

3. **Feature: Destination Point**
   - Description: The point reached by travelling a distance along a great circle from a start point on an initial bearing, with its latitude and its longitude (normalised to -180 up to but not including 180), each rounded to 6 decimals.
   - Key Inputs: The start latitude and longitude, the initial bearing in degrees, the distance (not negative), and its unit (as for Distance; \`km\` when not given).

A latitude outside -90 to 90 or a longitude outside -180 to 180 is an error.`

const point = (p, what) => ({ [`${p}Lat`]: { type: 'number', description: `Latitude of the ${what}, decimal degrees.` }, [`${p}Lon`]: { type: 'number', description: `Longitude of the ${what}, decimal degrees.` } })
const unit = { type: 'string', enum: ['km', 'mi', 'nmi'], description: 'Unit of distance. Default km.' }
export const tools = [
  {
    name: 'haversineDistance',
    description: 'Great-circle distance between two points (sphere of radius 6371 km), rounded to 3 decimals.',
    parameters: { type: 'object', properties: { ...point('from', 'start'), ...point('to', 'end'), unit }, required: ['fromLat', 'fromLon', 'toLat', 'toLon'] },
  },
  {
    name: 'initialBearing',
    description: 'Initial great-circle bearing from the start to the end, degrees from true north (0 to <360).',
    parameters: { type: 'object', properties: { ...point('from', 'start'), ...point('to', 'end') }, required: ['fromLat', 'fromLon', 'toLat', 'toLon'] },
  },
  {
    name: 'destinationPoint',
    description: 'The point reached from a start point on an initial bearing after a distance.',
    parameters: {
      type: 'object',
      properties: { lat: { type: 'number', description: 'Start latitude, decimal degrees.' }, lon: { type: 'number', description: 'Start longitude, decimal degrees.' }, bearingDeg: { type: 'number', description: 'Initial bearing, degrees from true north.' }, distance: { type: 'number', description: 'Distance to travel, not negative.' }, unit },
      required: ['lat', 'lon', 'bearingDeg', 'distance'],
    },
  },
]

const R = 6371, UNITS = { km: 1, mi: 1.609344, nmi: 1.852 }
const rad = d => (d * Math.PI) / 180, deg = r => (r * 180) / Math.PI
const round = (x, n) => { const v = Math.round(x * 10 ** n) / 10 ** n; return Object.is(v, -0) ? 0 : v }
function lat(v) { if (typeof v !== 'number' || !Number.isFinite(v) || v < -90 || v > 90) throw new Error(`latitude out of range: ${v}`); return v }
function lon(v) { if (typeof v !== 'number' || !Number.isFinite(v) || v < -180 || v > 180) throw new Error(`longitude out of range: ${v}`); return v }
function km(u = 'km') { if (!(u in UNITS)) throw new Error(`unknown unit: ${u}`); return UNITS[u] }

export const impl = {
  haversineDistance: ({ fromLat, fromLon, toLat, toLon, unit: u }) => {
    const f = km(u), p1 = rad(lat(fromLat)), p2 = rad(lat(toLat)), dp = p2 - p1, dl = rad(lon(toLon) - lon(fromLon))
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2
    return { distance: round((2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))) / f, 3), unit: u ?? 'km' }
  },
  initialBearing: ({ fromLat, fromLon, toLat, toLon }) => {
    lat(fromLat); lat(toLat); lon(fromLon); lon(toLon)
    if (fromLat === toLat && fromLon === toLon) throw new Error('the two points are identical')
    const p1 = rad(fromLat), p2 = rad(toLat), dl = rad(toLon - fromLon)
    const t = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl))
    const b = round((deg(t) + 360) % 360, 2)
    return { bearing: b === 360 ? 0 : b }
  },
  destinationPoint: ({ lat: la, lon: lo, bearingDeg, distance, unit: u }) => {
    lat(la); lon(lo)
    if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) throw new Error(`distance must not be negative: ${distance}`)
    const d = (distance * km(u)) / R, th = rad(bearingDeg), p1 = rad(la), l1 = rad(lo)
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th))
    const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
    let L = ((deg(l2) + 540) % 360) - 180
    L = round(L, 6); if (L === 180) L = -180
    return { lat: round(deg(p2), 6), lon: L }
  },
}

export const tests = [
  { tool: 'haversineDistance', arguments: { fromLat: 51.4775, fromLon: -0.4614, toLat: 40.6413, toLon: -73.7781 } },
  { tool: 'haversineDistance', arguments: { fromLat: 51.4775, fromLon: -0.4614, toLat: 40.6413, toLon: -73.7781, unit: 'nmi' } },
  { tool: 'haversineDistance', arguments: { fromLat: -33.9461, fromLon: 151.1772, toLat: 1.3644, toLon: 103.9915, unit: 'mi' } },
  { tool: 'haversineDistance', arguments: { fromLat: 0, fromLon: 179.5, toLat: 0, toLon: -179.5 } },
  { tool: 'haversineDistance', arguments: { fromLat: 91, fromLon: 0, toLat: 0, toLon: 0 } },
  { tool: 'haversineDistance', arguments: { fromLat: 10, fromLon: 0, toLat: 20, toLon: 0, unit: 'ft' } },
  { tool: 'initialBearing', arguments: { fromLat: 51.4775, fromLon: -0.4614, toLat: 40.6413, toLon: -73.7781 } },
  { tool: 'initialBearing', arguments: { fromLat: 0, fromLon: 0, toLat: -10, toLon: 0 } },
  { tool: 'initialBearing', arguments: { fromLat: 0, fromLon: 179.5, toLat: 0, toLon: -179.5 } },
  { tool: 'initialBearing', arguments: { fromLat: -33.9461, fromLon: 151.1772, toLat: 1.3644, toLon: 103.9915 } },
  { tool: 'initialBearing', arguments: { fromLat: 35, fromLon: 139, toLat: 35, toLon: 139 } },
  { tool: 'destinationPoint', arguments: { lat: 51.4775, lon: -0.4614, bearingDeg: 288.1, distance: 1000 } },
  { tool: 'destinationPoint', arguments: { lat: 21.3069, lon: -157.8583, bearingDeg: 270, distance: 2500, unit: 'nmi' } },
  { tool: 'destinationPoint', arguments: { lat: 0, lon: 179, bearingDeg: 90, distance: 333.585 } },
  { tool: 'destinationPoint', arguments: { lat: 0, lon: 0, bearingDeg: 0, distance: -5 } },
  { tool: 'destinationPoint', arguments: { lat: 0, lon: 200, bearingDeg: 0, distance: 5 } },
]
