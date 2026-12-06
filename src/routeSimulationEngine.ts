/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Road-Based Route Resolution, Deterministic Speed Simulation,
 * and Smooth Playback Interpolation Engine for Auto Sentinel.
 *
 * Keeps simulated GPS routing cleanly isolated from real hardware /
 * device / future ESP32 & MQTT GPS telemetry streams.
 */

export type GpsDataSource = 'simulated' | 'real-gps' | 'hardware-mqtt';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RouteSpeedProfile {
  cruiseKmh: number;
  maxKmh: number;
  minTurnKmh: number;
  startTimeStr: string; // HH:MM:SS (24-hour)
  stopFractions?: number[]; // normalized 0..1 positions for realistic traffic/junction slowdowns
}

export interface TelemetryPoint {
  lat: number;
  lng: number;
  speed: number; // km/h
  alt: number;
  sats: number;
  time: string; // HH:MM:SS
  timeSec: number; // elapsed simulated seconds from start
  distM: number; // cumulative distance in meters
  bearing: number; // heading in degrees [0, 360)
  motion: string;
}

export interface TripRecord {
  id: number;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  duration: string;
  distance: string;
  avgSpeed: string;
  maxSpeed: string;
  minSpeed: string;
  startLocation: string;
  destination: string;
  status: string;
  dataSource?: GpsDataSource;
  routeCacheKey?: string;
  waypoints?: LatLngPoint[];
  routeProfile?: RouteSpeedProfile;
  fallbackRoadCoords?: LatLngPoint[];
  isRoadResolved?: boolean;
  namingPendingRetry?: boolean;
  totalDurationSec?: number;
  totalDistanceM?: number;
  gpsPoints: TelemetryPoint[];
}

export interface InterpolatedSample {
  lat: number;
  lng: number;
  speed: number;
  bearing: number;
  distM: number;
  timeSec: number;
  timeLabel: string;
  motion: string;
  segmentIndex: number;
  progressFraction: number;
}

const OSRM_BASE_URL = 'https://router.project-osrm.org';
const ROUTE_CACHE_PREFIX = 'autoSentinel_osrmRoute_v1_';
const memoryRouteCache = new Map<string, LatLngPoint[]>();

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6371000;

/**
 * Great-circle Haversine distance in meters.
 */
export function haversineMeters(a: LatLngPoint, b: LatLngPoint): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/**
 * Forward azimuth bearing from point A to point B in degrees [0, 360).
 * 0 = North, 90 = East, 180 = South, 270 = West.
 */
export function computeBearingDeg(a: LatLngPoint, b: LatLngPoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) return 0;
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
}

/**
 * Smallest signed angular difference (to - from) in [-180, 180].
 */
export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return (((toDeg - fromDeg) % 360) + 540) % 360 - 180;
}

/**
 * Shortest-arc linear interpolation between two compass bearings.
 */
export function lerpBearingDeg(fromDeg: number, toDeg: number, t: number): number {
  const delta = shortestAngleDeltaDeg(fromDeg, toDeg);
  return ((fromDeg + delta * t) + 360) % 360;
}

/**
 * Converts numeric bearing (0..360) into a 16-point compass label (e.g. NNW, SE).
 */
export function bearingToCompass(deg: number): string {
  const dirs = [
    'N', 'NNE', 'NE', 'ENE',
    'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW',
    'W', 'WNW', 'NW', 'NNW'
  ];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

/**
 * Matches the existing Speed Coding legend in TripPlaybackModal:
 * Low (Blue), Normal (Emerald), High (Amber), Fast (Red).
 */
export function getSpeedColor(speedKmh: number): string {
  if (speedKmh < 25) return '#3b82f6'; // Low - Blue
  if (speedKmh < 50) return '#10b981'; // Normal - Emerald
  if (speedKmh < 75) return '#f59e0b'; // High - Amber
  return '#ef4444'; // Fast - Red
}

export function getMotionLabel(speedKmh: number, isStart: boolean, isEnd: boolean): string {
  if (isStart && speedKmh < 2) return 'Idle';
  if (isEnd && speedKmh < 2) return 'Destination';
  if (speedKmh < 3) return 'Stopped';
  if (speedKmh < 15) return 'Traffic';
  if (speedKmh < 35) return 'Cruising';
  if (speedKmh < 65) return 'Moving';
  if (speedKmh < 85) return 'Highway';
  return 'High Speed';
}

function parseStartTimeToSeconds(timeStr: string): number {
  const parts = timeStr.split(':').map((n) => parseInt(n, 10));
  if (parts.length < 2 || parts.some((n) => Number.isNaN(n))) return 8 * 3600 + 30 * 60;
  const [h, m, s = 0] = parts;
  return h * 3600 + m * 60 + s;
}

export function formatSecondsToClock(totalSec: number): string {
  const wrapped = ((Math.round(totalSec) % 86400) + 86400) % 86400;
  const h = Math.floor(wrapped / 3600);
  const m = Math.floor((wrapped % 3600) / 60);
  const s = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatSecondsTo12Hour(totalSec: number): string {
  const wrapped = ((Math.round(totalSec) % 86400) + 86400) % 86400;
  const h24 = Math.floor(wrapped / 3600);
  const m = Math.floor((wrapped % 3600) / 60);
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatDurationLabel(totalSec: number): string {
  const mins = Math.max(1, Math.round(totalSec / 60));
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'}`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/**
 * Cleans duplicate adjacent coordinates and subdivides overly long straight road
 * segments (> maxSegmentM) so speed profiles and trail colors stay continuous.
 */
function prepareOrderedRoadCoords(rawCoords: LatLngPoint[], maxSegmentM = 65): LatLngPoint[] {
  if (rawCoords.length < 2) return rawCoords;

  const cleaned: LatLngPoint[] = [rawCoords[0]];
  for (let i = 1; i < rawCoords.length; i++) {
    const prev = cleaned[cleaned.length - 1];
    const curr = rawCoords[i];
    if (haversineMeters(prev, curr) >= 1.5) {
      cleaned.push(curr);
    }
  }
  if (cleaned.length < 2) return rawCoords.slice(0, 2);

  const densified: LatLngPoint[] = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i++) {
    const a = cleaned[i - 1];
    const b = cleaned[i];
    const d = haversineMeters(a, b);
    if (d > maxSegmentM) {
      const steps = Math.min(24, Math.ceil(d / maxSegmentM));
      for (let s = 1; s <= steps; s++) {
        const frac = s / steps;
        densified.push({
          lat: a.lat + (b.lat - a.lat) * frac,
          lng: a.lng + (b.lng - a.lng) * frac
        });
      }
    } else {
      densified.push(b);
    }
  }
  return densified;
}

/**
 * Generates a deterministic, physics-based telemetry sequence along an ordered
 * road coordinate array. Produces identical speeds and timestamps every replay.
 */
export function buildDeterministicRouteTelemetry(
  rawCoords: LatLngPoint[],
  profile: RouteSpeedProfile
): {
  points: TelemetryPoint[];
  totalDistanceM: number;
  totalDurationSec: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  startTime12h: string;
  endTime12h: string;
} {
  const coords = prepareOrderedRoadCoords(rawCoords, 60);
  const n = coords.length;
  if (n < 2) {
    const baseSec = parseStartTimeToSeconds(profile.startTimeStr);
    const single: TelemetryPoint = {
      lat: coords[0]?.lat ?? 28.5494,
      lng: coords[0]?.lng ?? 77.2067,
      speed: 0,
      alt: 216,
      sats: 14,
      time: formatSecondsToClock(baseSec),
      timeSec: 0,
      distM: 0,
      bearing: 0,
      motion: 'Idle'
    };
    return {
      points: [single],
      totalDistanceM: 0,
      totalDurationSec: 0,
      avgSpeedKmh: 0,
      maxSpeedKmh: 0,
      startTime12h: formatSecondsTo12Hour(baseSec),
      endTime12h: formatSecondsTo12Hour(baseSec)
    };
  }

  // 1. Cumulative distances and segment bearings
  const distM = new Array<number>(n).fill(0);
  const bearings = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    distM[i] = distM[i - 1] + haversineMeters(coords[i - 1], coords[i]);
    bearings[i - 1] = computeBearingDeg(coords[i - 1], coords[i]);
  }
  bearings[n - 1] = bearings[n - 2];
  const totalDistanceM = distM[n - 1];

  // 2. Target speed per vertex based on road curvature, straightaway cruise, and junction stops
  const targetSpeedMs = new Array<number>(n).fill(profile.cruiseKmh / 3.6);
  const lookWindowM = 45;

  for (let i = 0; i < n; i++) {
    const frac = totalDistanceM > 0 ? distM[i] / totalDistanceM : 0;

    // Look back & ahead ~45m to measure true road cornering angle
    let backIdx = i;
    while (backIdx > 0 && distM[i] - distM[backIdx] < lookWindowM) backIdx--;
    let fwdIdx = i;
    while (fwdIdx < n - 1 && distM[fwdIdx] - distM[i] < lookWindowM) fwdIdx++;

    let turnDeg = 0;
    if (backIdx < i && fwdIdx > i) {
      const bIn = computeBearingDeg(coords[backIdx], coords[i]);
      const bOut = computeBearingDeg(coords[i], coords[fwdIdx]);
      turnDeg = Math.abs(shortestAngleDeltaDeg(bIn, bOut));
    }

    // Gentle deterministic wave between cruiseKmh and maxKmh on open straights
    const corridorBoost =
      0.5 + 0.5 * Math.sin(frac * Math.PI * 3.0 - Math.PI / 4);
    let desiredKmh =
      profile.cruiseKmh +
      (profile.maxKmh - profile.cruiseKmh) * corridorBoost * (turnDeg < 12 ? 1 : 0.25);

    // Slow smoothly for road bends & intersections
    if (turnDeg > 14) {
      const severity = Math.min(1, (turnDeg - 14) / 68);
      desiredKmh = Math.min(
        desiredKmh,
        profile.cruiseKmh - severity * (profile.cruiseKmh - profile.minTurnKmh)
      );
    }

    // Realistic mid-route traffic / junction slowdowns (deterministic)
    if (profile.stopFractions && profile.stopFractions.length > 0) {
      for (const sf of profile.stopFractions) {
        const distFromStopFrac = Math.abs(frac - sf);
        if (distFromStopFrac < 0.045) {
          const blend = distFromStopFrac / 0.045;
          const stopCapKmh = 6 + blend * blend * (profile.cruiseKmh - 6);
          desiredKmh = Math.min(desiredKmh, stopCapKmh);
        }
      }
    }

    targetSpeedMs[i] = Math.max(profile.minTurnKmh / 3.6, desiredKmh / 3.6);
  }

  // Exact 0 km/h at start and destination
  targetSpeedMs[0] = 0;
  targetSpeedMs[n - 1] = 0;

  // 3. Forward-backward kinematic pass for gradual acceleration & braking
  const accelMs2 = 1.45; // smooth city/highway acceleration
  const decelMs2 = 2.05; // smooth progressive braking
  const speedMs = [...targetSpeedMs];

  for (let i = 1; i < n; i++) {
    const ds = Math.max(0.5, distM[i] - distM[i - 1]);
    const prevV = i === 1 ? Math.max(speedMs[0], 2.2) : speedMs[i - 1];
    const maxReachable = Math.sqrt(prevV * prevV + 2 * accelMs2 * ds);
    speedMs[i] = Math.min(speedMs[i], maxReachable);
  }

  speedMs[n - 1] = 0;
  for (let i = n - 2; i >= 1; i--) {
    const ds = Math.max(0.5, distM[i + 1] - distM[i]);
    const nextV = i === n - 2 ? Math.max(speedMs[n - 1], 2.2) : speedMs[i + 1];
    const maxBraking = Math.sqrt(nextV * nextV + 2 * decelMs2 * ds);
    speedMs[i] = Math.min(speedMs[i], maxBraking);
  }

  // Gentle 3-point smoothing on interior speeds to eliminate sharp corners in velocity profile
  const smoothedSpeedMs = [...speedMs];
  for (let i = 1; i < n - 1; i++) {
    smoothedSpeedMs[i] =
      speedMs[i - 1] * 0.2 + speedMs[i] * 0.6 + speedMs[i + 1] * 0.2;
  }
  smoothedSpeedMs[0] = 0;
  smoothedSpeedMs[n - 1] = 0;

  // 4. Exact cumulative timestamps synchronized with distance & velocity
  const baseClockSec = parseStartTimeToSeconds(profile.startTimeStr);
  const timeSec = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const ds = Math.max(0.5, distM[i] - distM[i - 1]);
    const avgV = Math.max(1.8, (smoothedSpeedMs[i - 1] + smoothedSpeedMs[i]) / 2);
    timeSec[i] = timeSec[i - 1] + ds / avgV;
  }

  const totalDurationSec = timeSec[n - 1];
  let maxSpeedKmh = 0;
  const points: TelemetryPoint[] = coords.map((pt, i) => {
    const speedKmh = Math.min(profile.maxKmh, Math.round(smoothedSpeedMs[i] * 3.6));
    if (speedKmh > maxSpeedKmh) maxSpeedKmh = speedKmh;
    const frac = totalDistanceM > 0 ? distM[i] / totalDistanceM : 0;
    const alt = Math.round(215 + 6 * Math.sin(frac * Math.PI * 2));
    const sats = 13 + (i % 3);
    return {
      lat: Number(pt.lat.toFixed(6)),
      lng: Number(pt.lng.toFixed(6)),
      speed: i === 0 || i === n - 1 ? 0 : speedKmh,
      alt,
      sats,
      time: formatSecondsToClock(baseClockSec + timeSec[i]),
      timeSec: Number(timeSec[i].toFixed(2)),
      distM: Number(distM[i].toFixed(1)),
      bearing: Number(bearings[i].toFixed(1)),
      motion: getMotionLabel(i === 0 || i === n - 1 ? 0 : speedKmh, i === 0, i === n - 1)
    };
  });

  const avgSpeedKmh =
    totalDurationSec > 0
      ? Math.round((totalDistanceM / 1000) / (totalDurationSec / 3600))
      : 0;

  return {
    points,
    totalDistanceM,
    totalDurationSec,
    avgSpeedKmh,
    maxSpeedKmh,
    startTime12h: formatSecondsTo12Hour(baseClockSec),
    endTime12h: formatSecondsTo12Hour(baseClockSec + totalDurationSec)
  };
}

/**
 * Normalizes any existing trip (including real device GPS trips that may only
 * have { lat, lng, speed, time }) into full TelemetryPoint[] with exact distM,
 * timeSec, and bearing so playback interpolation works seamlessly for all trips.
 */
export function ensureTelemetryMetrics(rawPoints: any[]): TelemetryPoint[] {
  if (!rawPoints || rawPoints.length === 0) return [];
  if (
    typeof rawPoints[0].timeSec === 'number' &&
    typeof rawPoints[0].distM === 'number' &&
    typeof rawPoints[0].bearing === 'number' &&
    rawPoints.length > 1 &&
    rawPoints[rawPoints.length - 1].timeSec > 0
  ) {
    return rawPoints as TelemetryPoint[];
  }

  let cumDist = 0;
  let cumTime = 0;
  const baseSec = parseStartTimeToSeconds(rawPoints[0]?.time || '08:00:00');

  return rawPoints.map((pt, i) => {
    if (i > 0) {
      const ds = haversineMeters(rawPoints[i - 1], pt);
      cumDist += ds;
      const prevSpeed = Number(rawPoints[i - 1]?.speed ?? 20);
      const currSpeed = Number(pt?.speed ?? 20);
      const avgMs = Math.max(2.0, ((prevSpeed + currSpeed) / 2) / 3.6);
      cumTime += Math.max(0.5, ds / avgMs);
    }
    const nextPt = rawPoints[Math.min(rawPoints.length - 1, i + 1)];
    const prevPt = rawPoints[Math.max(0, i - 1)];
    const bearing =
      i < rawPoints.length - 1
        ? computeBearingDeg(pt, nextPt)
        : computeBearingDeg(prevPt, pt);
    const speedVal = Number(pt?.speed ?? 0);

    return {
      lat: Number(pt.lat),
      lng: Number(pt.lng),
      speed: speedVal,
      alt: Number(pt.alt ?? 215),
      sats: Number(pt.sats ?? 14),
      time: pt.time || formatSecondsToClock(baseSec + cumTime),
      timeSec: Number(cumTime.toFixed(2)),
      distM: Number(cumDist.toFixed(1)),
      bearing: Number(bearing.toFixed(1)),
      motion: pt.motion || getMotionLabel(speedVal, i === 0, i === rawPoints.length - 1)
    };
  });
}

/**
 * Binary-searches ordered telemetry points by simulated elapsed time and returns
 * the exact continuously interpolated position, speed, distance, and heading.
 * Guarantees the vehicle never jumps or leaves the road polyline at any speed.
 */
export function sampleTelemetryAtTime(
  points: TelemetryPoint[],
  simTimeSec: number
): InterpolatedSample {
  if (!points || points.length === 0) {
    return {
      lat: 28.5494,
      lng: 77.2067,
      speed: 0,
      bearing: 0,
      distM: 0,
      timeSec: 0,
      timeLabel: '00:00:00',
      motion: 'Idle',
      segmentIndex: 0,
      progressFraction: 0
    };
  }

  const totalDur = points[points.length - 1].timeSec || 1;
  const clamped = Math.max(0, Math.min(totalDur, simTimeSec));

  if (points.length === 1 || clamped <= 0) {
    const p0 = points[0];
    return {
      lat: p0.lat,
      lng: p0.lng,
      speed: p0.speed,
      bearing: p0.bearing,
      distM: p0.distM,
      timeSec: 0,
      timeLabel: p0.time,
      motion: p0.motion,
      segmentIndex: 0,
      progressFraction: 0
    };
  }

  if (clamped >= totalDur) {
    const last = points[points.length - 1];
    return {
      lat: last.lat,
      lng: last.lng,
      speed: last.speed,
      bearing: last.bearing,
      distM: last.distM,
      timeSec: totalDur,
      timeLabel: last.time,
      motion: last.motion,
      segmentIndex: points.length - 2,
      progressFraction: 1
    };
  }

  // Binary search for segment [lo, lo + 1] containing clamped time
  let lo = 0;
  let hi = points.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].timeSec <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const a = points[lo];
  const b = points[lo + 1];
  const segDur = Math.max(1e-6, b.timeSec - a.timeSec);
  const t = Math.max(0, Math.min(1, (clamped - a.timeSec) / segDur));

  const lat = a.lat + (b.lat - a.lat) * t;
  const lng = a.lng + (b.lng - a.lng) * t;
  const speed = Math.round(a.speed + (b.speed - a.speed) * t);
  const distM = a.distM + (b.distM - a.distM) * t;
  const segBearing = computeBearingDeg(a, b);
  const nextBearing =
    lo + 2 < points.length ? computeBearingDeg(b, points[lo + 2]) : segBearing;
  // Blend smoothly into next segment bearing during the last 25% of the segment
  const turnBlend = t > 0.75 ? (t - 0.75) / 0.25 : 0;
  const bearing = lerpBearingDeg(segBearing, nextBearing, turnBlend * 0.5);

  const startClockSec = parseStartTimeToSeconds(points[0].time);
  const timeLabel = formatSecondsToClock(startClockSec + clamped);

  return {
    lat,
    lng,
    speed,
    bearing,
    distM,
    timeSec: clamped,
    timeLabel,
    motion: getMotionLabel(speed, false, false),
    segmentIndex: lo,
    progressFraction: clamped / totalDur
  };
}

/**
 * Deterministic playback time-scale so long multi-kilometer trips play smoothly
 * in ~65–95 seconds at 1x while short 1-minute trips play near real-time.
 * Keeps timestamps, speed, and road position strictly synchronized.
 */
export function getPlaybackTimeScale(totalDurationSec: number): number {
  if (totalDurationSec <= 45) return 1;
  return Number(Math.min(16, Math.max(1, totalDurationSec / 65)).toFixed(3));
}

// ---------- OSRM Caching & Network Fetching ----------

function readCachedRoute(cacheKey: string): LatLngPoint[] | null {
  if (memoryRouteCache.has(cacheKey)) {
    return memoryRouteCache.get(cacheKey)!;
  }
  try {
    const raw = localStorage.getItem(ROUTE_CACHE_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length >= 2) {
      memoryRouteCache.set(cacheKey, parsed);
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeCachedRoute(cacheKey: string, coords: LatLngPoint[]): void {
  memoryRouteCache.set(cacheKey, coords);
  try {
    localStorage.setItem(ROUTE_CACHE_PREFIX + cacheKey, JSON.stringify(coords));
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<any | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches full OpenStreetMap road geometry from OSRM Routing API.
 * Returns null if offline, rate-limited, or timed out so callers can fall back.
 */
export async function fetchOsrmRoadGeometry(
  waypoints: LatLngPoint[],
  cacheKey?: string
): Promise<LatLngPoint[] | null> {
  if (!waypoints || waypoints.length < 2) return null;
  if (cacheKey) {
    const cached = readCachedRoute(cacheKey);
    if (cached) return cached;
  }

  const coordStr = waypoints
    .map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`)
    .join(';');
  const url = `${OSRM_BASE_URL}/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`;
  const data = await fetchJsonWithTimeout(url, 4800);

  const rawLine = data?.routes?.[0]?.geometry?.coordinates;
  if (data?.code === 'Ok' && Array.isArray(rawLine) && rawLine.length >= 2) {
    const coords: LatLngPoint[] = rawLine.map(([lng, lat]: [number, number]) => ({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6))
    }));
    if (cacheKey) writeCachedRoute(cacheKey, coords);
    return coords;
  }
  return null;
}

/**
 * Snaps a recorded array of GPS points onto actual OpenStreetMap roads using
 * OSRM Match API, falling back to OSRM Route API, or preserving the existing
 * ordered points cleanly if OSRM is unreachable.
 */
export async function snapGpsPointsToRoad(
  rawPoints: LatLngPoint[]
): Promise<{ coords: LatLngPoint[]; snapped: boolean }> {
  if (!rawPoints || rawPoints.length < 2) {
    return { coords: rawPoints || [], snapped: false };
  }

  // Subsample to <= 25 waypoints for OSRM public API limits while preserving shape
  const maxPts = 25;
  const sampled: LatLngPoint[] = [];
  if (rawPoints.length <= maxPts) {
    sampled.push(...rawPoints);
  } else {
    for (let i = 0; i < maxPts; i++) {
      const idx = Math.round((i / (maxPts - 1)) * (rawPoints.length - 1));
      sampled.push(rawPoints[idx]);
    }
  }

  // 1. Try OSRM Map Matching API
  const coordStr = sampled
    .map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`)
    .join(';');
  const radiuses = sampled.map(() => '35').join(';');
  const matchUrl = `${OSRM_BASE_URL}/match/v1/driving/${coordStr}?overview=full&geometries=geojson&tidy=true&radiuses=${radiuses}`;
  const matchData = await fetchJsonWithTimeout(matchUrl, 4200);

  if (
    matchData?.code === 'Ok' &&
    Array.isArray(matchData.matchings) &&
    matchData.matchings.length > 0
  ) {
    const stitched: LatLngPoint[] = [];
    for (const m of matchData.matchings) {
      const line = m?.geometry?.coordinates;
      if (Array.isArray(line)) {
        for (const [lng, lat] of line) {
          stitched.push({
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6))
          });
        }
      }
    }
    if (stitched.length >= 2) {
      return { coords: stitched, snapped: true };
    }
  }

  // 2. Fallback to OSRM Route API through start, midpoint, end
  const anchorPts =
    sampled.length >= 3
      ? [sampled[0], sampled[Math.floor(sampled.length / 2)], sampled[sampled.length - 1]]
      : [sampled[0], sampled[sampled.length - 1]];
  const routed = await fetchOsrmRoadGeometry(anchorPts);
  if (routed && routed.length >= 2) {
    return { coords: routed, snapped: true };
  }

  return { coords: rawPoints, snapped: false };
}

/**
 * Resolves a TripRecord to its full road-following TelemetryPoint[] using OSRM
 * (with cache) or its deterministic road-accurate fallback coordinates.
 */
export async function resolveTripRouteTelemetry(trip: TripRecord): Promise<{
  points: TelemetryPoint[];
  usedOsrm: boolean;
  totalDistanceM: number;
  totalDurationSec: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  startTime: string;
  endTime: string;
}> {
  // Real hardware / device GPS trips preserve their authentic recorded coordinates
  if (trip.dataSource === 'real-gps' || trip.dataSource === 'hardware-mqtt') {
    const normalized = ensureTelemetryMetrics(trip.gpsPoints);
    const totalDistanceM = normalized[normalized.length - 1]?.distM || 0;
    const totalDurationSec = normalized[normalized.length - 1]?.timeSec || 1;
    const maxSpeedKmh = Math.max(0, ...normalized.map((p) => p.speed));
    const avgSpeedKmh =
      normalized.length > 0
        ? Math.round(normalized.reduce((acc, p) => acc + p.speed, 0) / normalized.length)
        : 0;
    return {
      points: normalized,
      usedOsrm: false,
      totalDistanceM,
      totalDurationSec,
      avgSpeedKmh,
      maxSpeedKmh,
      startTime: trip.startTime,
      endTime: trip.endTime
    };
  }

  // Simulated trips: resolve road geometry via OSRM + deterministic telemetry
  const profile: RouteSpeedProfile = trip.routeProfile || {
    cruiseKmh: 36,
    maxKmh: 56,
    minTurnKmh: 16,
    startTimeStr: trip.gpsPoints?.[0]?.time || '08:30:00'
  };

  let roadCoords: LatLngPoint[] | null = null;
  let usedOsrm = false;

  if (trip.waypoints && trip.waypoints.length >= 2) {
    roadCoords = await fetchOsrmRoadGeometry(trip.waypoints, trip.routeCacheKey);
    if (roadCoords && roadCoords.length >= 2) {
      usedOsrm = true;
    }
  }

  if (!roadCoords) {
    roadCoords =
      trip.fallbackRoadCoords && trip.fallbackRoadCoords.length >= 2
        ? trip.fallbackRoadCoords
        : trip.gpsPoints.map((p) => ({ lat: p.lat, lng: p.lng }));
  }

  const built = buildDeterministicRouteTelemetry(roadCoords, profile);
  return {
    points: built.points,
    usedOsrm,
    totalDistanceM: built.totalDistanceM,
    totalDurationSec: built.totalDurationSec,
    avgSpeedKmh: built.avgSpeedKmh,
    maxSpeedKmh: built.maxSpeedKmh,
    startTime: built.startTime12h,
    endTime: built.endTime12h
  };
}

// ---------- Predefined Road-Following Fallback Coordinates ----------
// Curated along real OpenStreetMap arterial streets so playback remains smooth,
// road-following, and consistent even when the public OSRM server is unavailable.

const TRIP_1_FALLBACK_ROAD: LatLngPoint[] = [
  { lat: 28.5494, lng: 77.2067 }, // Hauz Khas / Sri Aurobindo Marg
  { lat: 28.5538, lng: 77.2072 },
  { lat: 28.5582, lng: 77.2078 }, // Green Park
  { lat: 28.5629, lng: 77.2084 }, // Yusuf Sarai
  { lat: 28.5673, lng: 77.2091 }, // AIIMS Flyover
  { lat: 28.5724, lng: 77.2097 }, // INA Market
  { lat: 28.5782, lng: 77.2102 },
  { lat: 28.5838, lng: 77.2107 }, // Safdarjung Airport
  { lat: 28.5893, lng: 77.2110 }, // Safdarjung Tomb
  { lat: 28.5944, lng: 77.2115 }, // Jor Bagh
  { lat: 28.5992, lng: 77.2142 }, // Rajesh Pilot Marg
  { lat: 28.6032, lng: 77.2183 }, // Prithviraj Rd
  { lat: 28.6074, lng: 77.2226 }, // India Gate Circle approach
  { lat: 28.6108, lng: 77.2265 }, // C-Hexagon South
  { lat: 28.6138, lng: 77.2272 }, // C-Hexagon East
  { lat: 28.6161, lng: 77.2248 }, // Shahjahan / Janpath turn
  { lat: 28.6178, lng: 77.2206 }, // Janpath South
  { lat: 28.6224, lng: 77.2196 }, // Janpath Mid
  { lat: 28.6269, lng: 77.2186 }, // Janpath North
  { lat: 28.6305, lng: 77.2178 }, // Outer Circle Connaught Place
  { lat: 28.6319, lng: 77.2167 }  // Connaught Place Inner Circle
];

const TRIP_2_FALLBACK_ROAD: LatLngPoint[] = [
  { lat: 28.5484, lng: 77.2412 }, // Greater Kailash / Outer Ring Rd
  { lat: 28.5468, lng: 77.2345 }, // Nehru Place approach
  { lat: 28.5446, lng: 77.2278 }, // Chirag Delhi Flyover
  { lat: 28.5432, lng: 77.2194 }, // Panchsheel Enclave
  { lat: 28.5444, lng: 77.2098 }, // Hauz Khas Outer Ring Rd
  { lat: 28.5458, lng: 77.1995 }, // IIT Gate Flyover
  { lat: 28.5482, lng: 77.1878 }, // Ber Sarai
  { lat: 28.5528, lng: 77.1755 }, // Munirka
  { lat: 28.5564, lng: 77.1636 }, // Vasant Vihar RTR Marg
  { lat: 28.5535, lng: 77.1482 }, // Rao Tula Ram Flyover
  { lat: 28.5476, lng: 77.1332 }, // NH-48 Merge
  { lat: 28.5425, lng: 77.1216 }, // Mahipalpur
  { lat: 28.5326, lng: 77.1135 }, // Rangpuri NH-48
  { lat: 28.5215, lng: 77.1052 }, // Rajokri Flyover
  { lat: 28.5112, lng: 77.0984 }, // Sirhaul Toll
  { lat: 28.5042, lng: 77.0942 }, // Ambience / DLF Phase 3
  { lat: 28.4988, lng: 77.0906 }, // Cyber Hub approach
  { lat: 28.4949, lng: 77.0895 }  // Cyber City, Gurugram
];

const TRIP_3_FALLBACK_ROAD: LatLngPoint[] = [
  { lat: 28.5508, lng: 77.3198 }, // Noida Toll / Mahamaya Flyover
  { lat: 28.5442, lng: 77.3292 }, // Sector 44 Expressway
  { lat: 28.5364, lng: 77.3404 }, // Sector 94
  { lat: 28.5276, lng: 77.3526 }, // Sector 126 Amity
  { lat: 28.5178, lng: 77.3662 }, // Sector 128
  { lat: 28.5074, lng: 77.3812 }, // Sector 132
  { lat: 28.4968, lng: 77.3964 }, // Sector 137
  { lat: 28.4864, lng: 77.4126 }, // Sector 142 Advant
  { lat: 28.4765, lng: 77.4288 }, // Sector 144
  { lat: 28.4678, lng: 77.4446 }, // Sector 148
  { lat: 28.4596, lng: 77.4608 }, // Sector 150
  { lat: 28.4552, lng: 77.4762 }, // Zero Point approach
  { lat: 28.4584, lng: 77.4918 }, // Knowledge Park Rd
  { lat: 28.4628, lng: 77.5034 }, // Pari Chowk approach
  { lat: 28.4652, lng: 77.5112 }  // Greater Noida Pari Chowk
];

const TRIP_4_FALLBACK_ROAD: LatLngPoint[] = [
  { lat: 28.5608, lng: 77.1588 }, // Vasant Vihar Sector 2
  { lat: 28.5634, lng: 77.1604 }, // Poorvi Marg South
  { lat: 28.5665, lng: 77.1628 }, // Poorvi Marg Mid
  { lat: 28.5692, lng: 77.1656 }, // Poorvi Marg North
  { lat: 28.5706, lng: 77.1688 }, // Munirka Marg junction
  { lat: 28.5684, lng: 77.1714 }, // Paschimi Marg turn
  { lat: 28.5651, lng: 77.1702 }, // Paschimi Marg
  { lat: 28.5618, lng: 77.1678 }, // Vasant Marg
  { lat: 28.5592, lng: 77.1652 }, // Basant Lok approach
  { lat: 28.5579, lng: 77.1618 }, // Priya Market East
  { lat: 28.5586, lng: 77.1589 }  // Vasant Vihar Market
];

// Live Dashboard Bhopal Road Loop (preserves initial ~23.2599° N, 77.4126° E locale)
export const LIVE_SIM_BHOPAL_WAYPOINTS: LatLngPoint[] = [
  { lat: 23.2599, lng: 77.4126 }, // Bhopal City Center / Peer Gate
  { lat: 23.2512, lng: 77.4038 }, // Kamla Park / VIP Rd
  { lat: 23.2412, lng: 77.4032 }, // Polytechnic Square
  { lat: 23.2348, lng: 77.4112 }, // New Market / Link Rd 1
  { lat: 23.2335, lng: 77.4302 }, // MP Nagar Zone 1 / DB City
  { lat: 23.2448, lng: 77.4258 }, // Arera Hills
  { lat: 23.2564, lng: 77.4184 }, // Jehangirabad / Pul Bogda approach
  { lat: 23.2599, lng: 77.4126 }  // Back to start for seamless loop
];

export const LIVE_SIM_BHOPAL_FALLBACK: LatLngPoint[] = [
  { lat: 23.2599, lng: 77.4126 },
  { lat: 23.2572, lng: 77.4092 },
  { lat: 23.2544, lng: 77.4060 },
  { lat: 23.2512, lng: 77.4038 },
  { lat: 23.2468, lng: 77.4033 },
  { lat: 23.2412, lng: 77.4032 },
  { lat: 23.2374, lng: 77.4066 },
  { lat: 23.2348, lng: 77.4112 },
  { lat: 23.2338, lng: 77.4188 },
  { lat: 23.2332, lng: 77.4254 },
  { lat: 23.2335, lng: 77.4302 },
  { lat: 23.2386, lng: 77.4288 },
  { lat: 23.2448, lng: 77.4258 },
  { lat: 23.2504, lng: 77.4222 },
  { lat: 23.2564, lng: 77.4184 },
  { lat: 23.2599, lng: 77.4126 }
];

function createPredefinedTrip(config: {
  id: number;
  title: string;
  date: string;
  startLocation: string;
  destination: string;
  status: string;
  routeCacheKey: string;
  waypoints: LatLngPoint[];
  fallbackRoadCoords: LatLngPoint[];
  routeProfile: RouteSpeedProfile;
}): TripRecord {
  const built = buildDeterministicRouteTelemetry(
    config.fallbackRoadCoords,
    config.routeProfile
  );
  return {
    id: config.id,
    title: config.title,
    date: config.date,
    startTime: built.startTime12h,
    endTime: built.endTime12h,
    duration: formatDurationLabel(built.totalDurationSec),
    distance: `${(built.totalDistanceM / 1000).toFixed(1)} km`,
    avgSpeed: `${built.avgSpeedKmh} km/h`,
    maxSpeed: `${built.maxSpeedKmh} km/h`,
    minSpeed: '0 km/h',
    startLocation: config.startLocation,
    destination: config.destination,
    status: config.status,
    dataSource: 'simulated',
    routeCacheKey: config.routeCacheKey,
    waypoints: config.waypoints,
    fallbackRoadCoords: config.fallbackRoadCoords,
    routeProfile: config.routeProfile,
    isRoadResolved: false,
    totalDistanceM: built.totalDistanceM,
    totalDurationSec: built.totalDurationSec,
    gpsPoints: built.points
  };
}

/**
 * Deterministic road-based predefined trips.
 * On playback open, each trip resolves full OpenStreetMap road geometry via
 * OSRM (cached locally) and falls back seamlessly to its curated road path.
 */
export function buildInitialTripsData(): TripRecord[] {
  return [
    createPredefinedTrip({
      id: 1,
      title: 'Downtown Commute',
      date: '2026-12-02',
      startLocation: 'Hauz Khas Enclave, Delhi',
      destination: 'Connaught Place, Delhi',
      status: 'Completed',
      routeCacheKey: 'trip_1_hauzkhas_cp',
      waypoints: [
        { lat: 28.5494, lng: 77.2067 },
        { lat: 28.5673, lng: 77.2091 },
        { lat: 28.5893, lng: 77.2110 },
        { lat: 28.6108, lng: 77.2265 },
        { lat: 28.6319, lng: 77.2167 }
      ],
      fallbackRoadCoords: TRIP_1_FALLBACK_ROAD,
      routeProfile: {
        cruiseKmh: 38,
        maxKmh: 58,
        minTurnKmh: 16,
        startTimeStr: '08:30:00',
        stopFractions: [0.46, 0.78]
      }
    }),
    createPredefinedTrip({
      id: 2,
      title: 'Evening City Ride',
      date: '2026-12-01',
      startLocation: 'Greater Kailash, Delhi',
      destination: 'Cyber City, Gurugram',
      status: 'Completed',
      routeCacheKey: 'trip_2_gk_cybercity',
      waypoints: [
        { lat: 28.5484, lng: 77.2412 },
        { lat: 28.5458, lng: 77.1995 },
        { lat: 28.5564, lng: 77.1636 },
        { lat: 28.5425, lng: 77.1216 },
        { lat: 28.4949, lng: 77.0895 }
      ],
      fallbackRoadCoords: TRIP_2_FALLBACK_ROAD,
      routeProfile: {
        cruiseKmh: 42,
        maxKmh: 62,
        minTurnKmh: 18,
        startTimeStr: '18:15:00',
        stopFractions: [0.32, 0.71]
      }
    }),
    createPredefinedTrip({
      id: 3,
      title: 'Expressway Highway Test',
      date: '2026-11-30',
      startLocation: 'Noida Toll Plaza',
      destination: 'Greater Noida Pari Chowk',
      status: 'Speed Alert',
      routeCacheKey: 'trip_3_noida_expressway',
      waypoints: [
        { lat: 28.5508, lng: 77.3198 },
        { lat: 28.5074, lng: 77.3812 },
        { lat: 28.4678, lng: 77.4446 },
        { lat: 28.4652, lng: 77.5112 }
      ],
      fallbackRoadCoords: TRIP_3_FALLBACK_ROAD,
      routeProfile: {
        cruiseKmh: 76,
        maxKmh: 98,
        minTurnKmh: 34,
        startTimeStr: '14:20:00',
        stopFractions: []
      }
    }),
    createPredefinedTrip({
      id: 4,
      title: 'Parking Safe Zone Loop',
      date: '2026-11-29',
      startLocation: 'Vasant Vihar Sector 2',
      destination: 'Vasant Vihar Market',
      status: 'Completed',
      routeCacheKey: 'trip_4_vasant_vihar_loop',
      waypoints: [
        { lat: 28.5608, lng: 77.1588 },
        { lat: 28.5692, lng: 77.1656 },
        { lat: 28.5651, lng: 77.1702 },
        { lat: 28.5586, lng: 77.1589 }
      ],
      fallbackRoadCoords: TRIP_4_FALLBACK_ROAD,
      routeProfile: {
        cruiseKmh: 26,
        maxKmh: 36,
        minTurnKmh: 14,
        startTimeStr: '11:05:00',
        stopFractions: [0.52]
      }
    })
  ];
}

/**
 * Resolves the live dashboard Bhopal road loop (OSRM with deterministic fallback).
 */
export async function resolveLiveSimulationLoop(): Promise<TelemetryPoint[]> {
  const osrmCoords = await fetchOsrmRoadGeometry(
    LIVE_SIM_BHOPAL_WAYPOINTS,
    'live_sim_bhopal_loop'
  );
  const coords =
    osrmCoords && osrmCoords.length >= 2 ? osrmCoords : LIVE_SIM_BHOPAL_FALLBACK;
  const built = buildDeterministicRouteTelemetry(coords, {
    cruiseKmh: 44,
    maxKmh: 62,
    minTurnKmh: 18,
    startTimeStr: '09:00:00',
    stopFractions: [0.35, 0.72]
  });
  return built.points;
}
