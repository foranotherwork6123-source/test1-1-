/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  X,
  Navigation,
  Play,
  Pause,
  RotateCcw,
  SkipBack,
  SkipForward,
  Activity,
  Gauge,
  Crosshair
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine
} from 'recharts';
import L from 'leaflet';
import {
  TripRecord,
  TelemetryPoint,
  InterpolatedSample,
  buildInitialTripsData,
  ensureTelemetryMetrics,
  resolveTripRouteTelemetry,
  sampleTelemetryAtTime,
  getPlaybackTimeScale,
  getSpeedColor,
  lerpBearingDeg,
  formatDurationLabel,
  bearingToCompass
} from './routeSimulationEngine';

// Extended Road-Based Trip Data exported for App.tsx compatibility
export const RICH_TRIPS_DATA: TripRecord[] = buildInitialTripsData();

// Tile layers for map styles (preserved)
const TILE_LAYERS: Record<string, { url: string; attr: string }> = {
  street: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenStreetMap'
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: 'Tiles &copy; Esri'
  },
  topographical: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenTopoMap'
  },
  road: {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attr: '&copy; CARTO'
  },
  hybrid: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '&copy; CARTO'
  }
};

const PLAYBACK_SPEED_OPTIONS = [0.5, 1, 2, 5] as const;

interface SpeedColorRun {
  color: string;
  startSegIdx: number;
  endSegIdx: number;
  coords: [number, number][];
}

function buildSpeedColorRunsUpTo(
  points: TelemetryPoint[],
  sample: InterpolatedSample
): SpeedColorRun[] {
  if (points.length < 2 || sample.progressFraction <= 0) return [];

  const maxSeg = Math.min(sample.segmentIndex, points.length - 2);
  const runs: SpeedColorRun[] = [];

  for (let i = 0; i <= maxSeg; i++) {
    const pA = points[i];
    const pB = points[i + 1];
    const isPartial = i === maxSeg;
    const endCoord: [number, number] = isPartial
      ? [sample.lat, sample.lng]
      : [pB.lat, pB.lng];
    const segSpeed = isPartial
      ? (pA.speed + sample.speed) / 2
      : (pA.speed + pB.speed) / 2;
    const color = getSpeedColor(segSpeed);

    const lastRun = runs[runs.length - 1];
    if (lastRun && lastRun.color === color) {
      lastRun.coords.push(endCoord);
      lastRun.endSegIdx = i;
    } else {
      runs.push({
        color,
        startSegIdx: i,
        endSegIdx: i,
        coords: [[pA.lat, pA.lng], endCoord]
      });
    }
  }

  return runs;
}

// Interactive Leaflet Playback Modal Component
export default function TripPlaybackModal({
  trip,
  onClose
}: {
  trip: any;
  onClose: () => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const routeCasingRef = useRef<L.Polyline | null>(null);
  const basePolylineRef = useRef<L.Polyline | null>(null);
  const progressLayerGroupRef = useRef<L.FeatureGroup | null>(null);
  const progressPolylinesRef = useRef<{ color: string; poly: L.Polyline }[]>([]);
  const lastTrailSegIdxRef = useRef<number>(-1);
  const startMarkerRef = useRef<L.Marker | null>(null);
  const endMarkerRef = useRef<L.Marker | null>(null);
  const vehicleMarkerRef = useRef<L.Marker | null>(null);
  const vehicleRotatorElRef = useRef<HTMLElement | null>(null);

  // High-frequency animation refs (avoid React re-render jitter at 60fps)
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const simTimeRef = useRef<number>(0);
  const smoothedBearingRef = useRef<number>(0);
  const lastUiSyncTsRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);
  const playbackSpeedRef = useRef<number>(1);
  const isFollowingRef = useRef<boolean>(true);
  const programmaticMoveRef = useRef<boolean>(false);

  // Resolved road telemetry state
  const initialNormalizedPoints = useMemo(
    () => ensureTelemetryMetrics(trip?.gpsPoints || []),
    [trip]
  );
  const [points, setPoints] = useState<TelemetryPoint[]>(initialNormalizedPoints);
  const pointsRef = useRef<TelemetryPoint[]>(initialNormalizedPoints);
  const [routeMeta, setRouteMeta] = useState<{
    usedOsrm: boolean;
    resolving: boolean;
    totalDistanceM: number;
    totalDurationSec: number;
    avgSpeedKmh: number;
    maxSpeedKmh: number;
    startTime: string;
    endTime: string;
  }>(() => {
    const lastPt = initialNormalizedPoints[initialNormalizedPoints.length - 1];
    const totalDistanceM = lastPt?.distM || parseFloat(trip?.distance || '0') * 1000;
    const totalDurationSec = lastPt?.timeSec || 60;
    const maxSpd = Math.max(0, ...initialNormalizedPoints.map((p) => p.speed));
    const avgSpd =
      initialNormalizedPoints.length > 0
        ? Math.round(
            initialNormalizedPoints.reduce((acc, p) => acc + p.speed, 0) /
              initialNormalizedPoints.length
          )
        : 0;
    return {
      usedOsrm: false,
      resolving: Boolean(trip?.waypoints && trip?.dataSource !== 'real-gps'),
      totalDistanceM,
      totalDurationSec,
      avgSpeedKmh: avgSpd,
      maxSpeedKmh: maxSpd,
      startTime: trip?.startTime || '08:30 AM',
      endTime: trip?.endTime || '08:54 AM'
    };
  });

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [mapStyle, setMapStyle] = useState<string>('street');
  const [isFollowing, setIsFollowing] = useState<boolean>(true);
  const [uiSample, setUiSample] = useState<InterpolatedSample>(() =>
    sampleTelemetryAtTime(initialNormalizedPoints, 0)
  );

  // Sync refs with React state
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    playbackSpeedRef.current = playbackSpeed;
  }, [playbackSpeed]);

  useEffect(() => {
    isFollowingRef.current = isFollowing;
  }, [isFollowing]);

  useEffect(() => {
    pointsRef.current = points;
  }, [points]);

  // Efficiently updates Leaflet vehicle marker, rotation, speed-colored progress trail, and camera
  const renderSampleOnMap = useCallback(
    (sample: InterpolatedSample, forceTrailRebuild = false, panCamera = false) => {
      const map = mapInstanceRef.current;
      const pts = pointsRef.current;
      if (!map || pts.length < 2) return;

      // 1. Move vehicle marker cleanly onto exact interpolated road point
      if (vehicleMarkerRef.current) {
        vehicleMarkerRef.current.setLatLng([sample.lat, sample.lng]);
        if (!vehicleRotatorElRef.current) {
          const el = vehicleMarkerRef.current.getElement();
          vehicleRotatorElRef.current = el?.querySelector('.vehicle-rotator') || null;
        }
        if (vehicleRotatorElRef.current) {
          smoothedBearingRef.current = lerpBearingDeg(
            smoothedBearingRef.current,
            sample.bearing,
            forceTrailRebuild ? 1 : 0.28
          );
          vehicleRotatorElRef.current.style.transform = `rotate(${smoothedBearingRef.current.toFixed(1)}deg)`;
        }
      }

      // 2. Update speed-colored travelled path smoothly without recreating all layers per frame
      const layerGroup = progressLayerGroupRef.current;
      if (layerGroup) {
        const segChanged =
          forceTrailRebuild ||
          sample.segmentIndex !== lastTrailSegIdxRef.current ||
          progressPolylinesRef.current.length === 0;

        if (segChanged) {
          const runs = buildSpeedColorRunsUpTo(pts, sample);
          layerGroup.clearLayers();
          progressPolylinesRef.current = [];
          for (const run of runs) {
            const poly = L.polyline(run.coords, {
              color: run.color,
              weight: 5.5,
              opacity: 0.96,
              lineCap: 'round',
              lineJoin: 'round'
            }).addTo(layerGroup);
            progressPolylinesRef.current.push({ color: run.color, poly });
          }
          lastTrailSegIdxRef.current = sample.segmentIndex;
        } else if (progressPolylinesRef.current.length > 0) {
          // Fast O(1) tail update inside the current segment
          const activeEntry =
            progressPolylinesRef.current[progressPolylinesRef.current.length - 1];
          const latLngs = activeEntry.poly.getLatLngs() as L.LatLng[];
          if (latLngs.length >= 2) {
            latLngs[latLngs.length - 1] = L.latLng(sample.lat, sample.lng);
            activeEntry.poly.setLatLngs(latLngs);
          }
        }
      }

      // 3. Smoothly follow vehicle if user has not overridden camera with manual pan/zoom
      if (panCamera && isFollowingRef.current) {
        programmaticMoveRef.current = true;
        map.panTo([sample.lat, sample.lng], { animate: false });
        programmaticMoveRef.current = false;
      }
    },
    []
  );

  // Draw static route layers (muted base route + Start & Destination markers) whenever points resolve
  const drawBaseRouteAndEndpoints = useCallback(
    (pts: TelemetryPoint[], fitView: boolean) => {
      const map = mapInstanceRef.current;
      if (!map || pts.length < 2) return;

      if (routeCasingRef.current) routeCasingRef.current.remove();
      if (basePolylineRef.current) basePolylineRef.current.remove();
      if (startMarkerRef.current) startMarkerRef.current.remove();
      if (endMarkerRef.current) endMarkerRef.current.remove();

      const latLngs = pts.map((p) => [p.lat, p.lng] as [number, number]);

      // Subtle light halo casing for contrast across all 5 map styles
      routeCasingRef.current = L.polyline(latLngs, {
        color: '#ffffff',
        weight: 8,
        opacity: 0.5,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Muted complete route polyline underneath the speed-colored progress trail
      basePolylineRef.current = L.polyline(latLngs, {
        color: '#94a3b8',
        weight: 5,
        opacity: 0.65,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Start Marker (Green)
      const firstPt = pts[0];
      const startIcon = L.divIcon({
        className: 'custom-start-marker',
        html: `<div style="width:24px;height:24px;border-radius:9999px;background:#16a34a;border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.32);display:flex;align-items:center;justify-content:center;color:#ffffff;font-family:'JetBrains Mono',monospace;font-size:10px;font-weight:700;">S</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      startMarkerRef.current = L.marker([firstPt.lat, firstPt.lng], {
        icon: startIcon,
        zIndexOffset: 400
      })
        .bindTooltip(`Start: ${trip?.startLocation || 'Origin'}`, {
          direction: 'top',
          offset: [0, -10]
        })
        .addTo(map);

      // Destination Marker (Red)
      const lastPt = pts[pts.length - 1];
      const endIcon = L.divIcon({
        className: 'custom-end-marker',
        html: `<div style="width:24px;height:24px;border-radius:9999px;background:#dc2626;border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.32);display:flex;align-items:center;justify-content:center;color:#ffffff;font-family:'JetBrains Mono',monospace;font-size:10px;font-weight:700;">D</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      endMarkerRef.current = L.marker([lastPt.lat, lastPt.lng], {
        icon: endIcon,
        zIndexOffset: 400
      })
        .bindTooltip(`Destination: ${trip?.destination || 'End'}`, {
          direction: 'top',
          offset: [0, -10]
        })
        .addTo(map);

      if (progressLayerGroupRef.current) {
        progressLayerGroupRef.current.bringToFront();
      }

      if (fitView) {
        const bounds = basePolylineRef.current.getBounds();
        if (bounds.isValid()) {
          programmaticMoveRef.current = true;
          map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15, animate: false });
          programmaticMoveRef.current = false;
        }
      }
    },
    [trip]
  );

  // Resolve real OpenStreetMap road geometry via OSRM (with cache & deterministic fallback)
  useEffect(() => {
    let cancelled = false;
    const basePoints = ensureTelemetryMetrics(trip?.gpsPoints || []);
    setPoints(basePoints);
    pointsRef.current = basePoints;
    simTimeRef.current = 0;
    smoothedBearingRef.current = basePoints[0]?.bearing || 0;
    setIsPlaying(false);
    setIsFollowing(true);

    const initialSample = sampleTelemetryAtTime(basePoints, 0);
    setUiSample(initialSample);

    setRouteMeta((prev) => ({
      ...prev,
      resolving: Boolean(trip?.waypoints && trip?.dataSource !== 'real-gps')
    }));

    resolveTripRouteTelemetry(trip as TripRecord).then((resolved) => {
      if (cancelled) return;
      setPoints(resolved.points);
      pointsRef.current = resolved.points;
      setRouteMeta({
        usedOsrm: resolved.usedOsrm,
        resolving: false,
        totalDistanceM: resolved.totalDistanceM,
        totalDurationSec: resolved.totalDurationSec,
        avgSpeedKmh: resolved.avgSpeedKmh,
        maxSpeedKmh: resolved.maxSpeedKmh,
        startTime: resolved.startTime,
        endTime: resolved.endTime
      });

      // Keep playback clock valid and consistent
      const clampedTime = Math.min(simTimeRef.current, resolved.totalDurationSec);
      simTimeRef.current = clampedTime;
      const sample = sampleTelemetryAtTime(resolved.points, clampedTime);
      smoothedBearingRef.current = sample.bearing;
      setUiSample(sample);

      drawBaseRouteAndEndpoints(resolved.points, !isPlayingRef.current);
      renderSampleOnMap(sample, true, false);
    });

    return () => {
      cancelled = true;
    };
  }, [trip, drawBaseRouteAndEndpoints, renderSampleOnMap]);

  // Initialize Leaflet Map once per trip modal open
  useEffect(() => {
    if (!mapRef.current) return;
    if (!mapInstanceRef.current) {
      const firstPt = pointsRef.current[0] || { lat: 28.5494, lng: 77.2067, bearing: 0 };
      const map = L.map(mapRef.current, {
        zoomControl: true,
        attributionControl: true
      }).setView([firstPt.lat, firstPt.lng], 13);

      const layerConfig = TILE_LAYERS[mapStyle] || TILE_LAYERS.street;
      const tileLayer = L.tileLayer(layerConfig.url, {
        maxZoom: 19,
        attribution: layerConfig.attr
      }).addTo(map);
      tileLayerRef.current = tileLayer;

      // Progress feature group sits above muted route polyline
      progressLayerGroupRef.current = L.featureGroup().addTo(map);

      // Custom Directional Rotating Vehicle Marker Icon
      const vehicleIcon = L.divIcon({
        className: 'custom-vehicle-marker',
        html: `<div class="vehicle-rotator" style="width:32px;height:32px;border-radius:9999px;background:#2563eb;border:3px solid #ffffff;box-shadow:0 4px 14px rgba(37,99,235,0.48),0 2px 6px rgba(0,0,0,0.28);display:flex;align-items:center;justify-content:center;color:#ffffff;transform:rotate(${firstPt.bearing || 0}deg);will-change:transform;"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/></svg></div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      const marker = L.marker([firstPt.lat, firstPt.lng], {
        icon: vehicleIcon,
        zIndexOffset: 1000
      }).addTo(map);
      vehicleMarkerRef.current = marker;
      vehicleRotatorElRef.current = null;

      // Pan override detection: user dragging or zooming immediately takes control
      const handleUserCameraOverride = () => {
        if (!programmaticMoveRef.current && isFollowingRef.current) {
          isFollowingRef.current = false;
          setIsFollowing(false);
        }
      };
      map.on('dragstart', handleUserCameraOverride);
      map.on('zoomstart', handleUserCameraOverride);

      mapInstanceRef.current = map;

      // Draw initial route immediately
      drawBaseRouteAndEndpoints(pointsRef.current, true);
      const startSample = sampleTelemetryAtTime(pointsRef.current, simTimeRef.current);
      renderSampleOnMap(startSample, true, false);
    }

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
      tileLayerRef.current = null;
      routeCasingRef.current = null;
      basePolylineRef.current = null;
      progressLayerGroupRef.current = null;
      progressPolylinesRef.current = [];
      startMarkerRef.current = null;
      endMarkerRef.current = null;
      vehicleMarkerRef.current = null;
      vehicleRotatorElRef.current = null;
    };
  }, [trip, drawBaseRouteAndEndpoints, renderSampleOnMap]);

  // Update tile layer on mapStyle change (preserved)
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    const map = mapInstanceRef.current;
    if (tileLayerRef.current) {
      tileLayerRef.current.remove();
    }
    const layerConfig = TILE_LAYERS[mapStyle] || TILE_LAYERS.street;
    const tileLayer = L.tileLayer(layerConfig.url, {
      maxZoom: 19,
      attribution: layerConfig.attr
    }).addTo(map);
    tileLayerRef.current = tileLayer;
  }, [mapStyle]);

  // Smooth 60fps requestAnimationFrame playback loop synchronized with simulated timestamps
  useEffect(() => {
    if (!isPlaying) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameTsRef.current = null;
      return;
    }

    const totalDur = pointsRef.current[pointsRef.current.length - 1]?.timeSec || 1;
    const timeScale = getPlaybackTimeScale(totalDur);

    const step = (nowTs: number) => {
      if (!isPlayingRef.current) return;
      const pts = pointsRef.current;
      const maxDur = pts[pts.length - 1]?.timeSec || 1;

      if (lastFrameTsRef.current === null) {
        lastFrameTsRef.current = nowTs;
      }
      // Clamp frame delta to <= 100ms so background tab switches never cause teleportation
      const rawDtSec = Math.max(0, Math.min(0.1, (nowTs - lastFrameTsRef.current) / 1000));
      lastFrameTsRef.current = nowTs;

      const nextSimTime = Math.min(
        maxDur,
        simTimeRef.current + rawDtSec * playbackSpeedRef.current * timeScale
      );
      simTimeRef.current = nextSimTime;

      const sample = sampleTelemetryAtTime(pts, nextSimTime);
      renderSampleOnMap(sample, false, true);

      // Throttle React UI state updates (~15Hz) so Leaflet stays locked at 60fps
      if (nowTs - lastUiSyncTsRef.current >= 65 || nextSimTime >= maxDur) {
        lastUiSyncTsRef.current = nowTs;
        setUiSample(sample);
      }

      if (nextSimTime >= maxDur) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        setUiSample(sample);
        rafIdRef.current = null;
        return;
      }

      rafIdRef.current = requestAnimationFrame(step);
    };

    rafIdRef.current = requestAnimationFrame(step);

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameTsRef.current = null;
    };
  }, [isPlaying, renderSampleOnMap]);

  // Seek helper for slider, chart clicks, step buttons, and reset
  const seekToSimTime = useCallback(
    (targetSec: number, centerCamera = false) => {
      const pts = pointsRef.current;
      if (pts.length < 2) return;
      const maxDur = pts[pts.length - 1].timeSec || 1;
      const clamped = Math.max(0, Math.min(maxDur, targetSec));
      simTimeRef.current = clamped;
      const sample = sampleTelemetryAtTime(pts, clamped);
      smoothedBearingRef.current = sample.bearing;
      renderSampleOnMap(sample, true, centerCamera);
      setUiSample(sample);
    },
    [renderSampleOnMap]
  );

  // Play / Pause / Replay handler
  const handleTogglePlay = () => {
    const pts = pointsRef.current;
    if (pts.length < 2) return;
    const maxDur = pts[pts.length - 1].timeSec || 1;

    if (isPlaying) {
      setIsPlaying(false);
      return;
    }

    // If at destination, cleanly replay from start and re-engage follow camera
    if (simTimeRef.current >= maxDur - 0.05) {
      simTimeRef.current = 0;
      isFollowingRef.current = true;
      setIsFollowing(true);
      const startSample = sampleTelemetryAtTime(pts, 0);
      smoothedBearingRef.current = startSample.bearing;
      renderSampleOnMap(startSample, true, false);
      setUiSample(startSample);
    }

    // Smoothly bring vehicle into a clear street-level focus when starting playback if following
    if (isFollowingRef.current && mapInstanceRef.current) {
      const curSample = sampleTelemetryAtTime(pts, simTimeRef.current);
      const currentZoom = mapInstanceRef.current.getZoom();
      programmaticMoveRef.current = true;
      mapInstanceRef.current.setView(
        [curSample.lat, curSample.lng],
        Math.max(currentZoom, 14),
        { animate: true, duration: 0.45 }
      );
      window.setTimeout(() => {
        programmaticMoveRef.current = false;
      }, 500);
    }

    lastFrameTsRef.current = null;
    setIsPlaying(true);
  };

  // Reset / Rewind handler
  const handleReset = () => {
    setIsPlaying(false);
    isFollowingRef.current = true;
    setIsFollowing(true);
    seekToSimTime(0, false);
    if (mapInstanceRef.current && basePolylineRef.current) {
      const bounds = basePolylineRef.current.getBounds();
      if (bounds.isValid()) {
        programmaticMoveRef.current = true;
        mapInstanceRef.current.fitBounds(bounds, {
          padding: [36, 36],
          maxZoom: 15,
          animate: true
        });
        window.setTimeout(() => {
          programmaticMoveRef.current = false;
        }, 450);
      }
    }
  };

  // Step backward / forward by 5% of trip duration along the road
  const handleStep = (direction: -1 | 1) => {
    const pts = pointsRef.current;
    if (pts.length < 2) return;
    const maxDur = pts[pts.length - 1].timeSec || 1;
    const delta = Math.max(2, maxDur * 0.05) * direction;
    seekToSimTime(simTimeRef.current + delta, isFollowingRef.current);
  };

  // Re-center follow camera after user pan override
  const handleRecenterFollow = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    isFollowingRef.current = true;
    setIsFollowing(true);
    const sample = sampleTelemetryAtTime(pointsRef.current, simTimeRef.current);
    programmaticMoveRef.current = true;
    map.setView([sample.lat, sample.lng], Math.max(map.getZoom(), 14), {
      animate: true,
      duration: 0.4
    });
    window.setTimeout(() => {
      programmaticMoveRef.current = false;
    }, 450);
  };

  // Analytics metrics synchronized with resolved road geometry
  const totalDistanceKm = routeMeta.totalDistanceM / 1000;
  const distanceCoveredKm = Math.min(totalDistanceKm, uiSample.distM / 1000);
  const remainingDistKm = Math.max(0, totalDistanceKm - distanceCoveredKm);
  const distanceCoveredVal = `${distanceCoveredKm.toFixed(2)} km`;
  const remainingDistVal = `${remainingDistKm.toFixed(2)} km`;
  const totalDistanceDisplay = `${totalDistanceKm.toFixed(1)} km`;
  const totalDurationDisplay = formatDurationLabel(routeMeta.totalDurationSec);
  const sliderValue = Math.round(uiSample.progressFraction * 1000);
  const progressPct = Math.round(uiSample.progressFraction * 100);

  // Downsampled Speed vs Time chart data (keeps Recharts crisp while supporting exact click-to-seek)
  const chartData = useMemo(() => {
    if (!points || points.length === 0) return [];
    const maxChartPoints = 56;
    if (points.length <= maxChartPoints) {
      return points.map((p, idx) => ({
        index: idx,
        time: p.time,
        timeSec: p.timeSec,
        speed: p.speed
      }));
    }
    const sampled: { index: number; time: string; timeSec: number; speed: number }[] = [];
    for (let i = 0; i < maxChartPoints; i++) {
      const idx = Math.round((i / (maxChartPoints - 1)) * (points.length - 1));
      const p = points[idx];
      sampled.push({
        index: idx,
        time: p.time,
        timeSec: p.timeSec,
        speed: p.speed
      });
    }
    return sampled;
  }, [points]);

  // Nearest chart label for ReferenceLine playback cursor
  const activeChartTimeLabel = useMemo(() => {
    if (chartData.length === 0) return undefined;
    let best = chartData[0];
    let bestDiff = Math.abs(chartData[0].timeSec - uiSample.timeSec);
    for (let i = 1; i < chartData.length; i++) {
      const diff = Math.abs(chartData[i].timeSec - uiSample.timeSec);
      if (diff < bestDiff) {
        best = chartData[i];
        bestDiff = diff;
      }
    }
    return best.time;
  }, [chartData, uiSample.timeSec]);

  return (
    <div
      className="fixed inset-0 z-70 bg-[rgba(17,21,28,0.55)] backdrop-blur-[6px] flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[1100px] bg-[#f6f6f0] border border-[#c5c5bb] rounded-[24px] shadow-[0_32px_80px_rgba(0,0,0,0.32)] overflow-hidden flex flex-col my-auto max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-[18px_24px] border-b border-[#cfcfc6] flex items-center justify-between bg-[#efefe9]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#11151c] text-white grid place-items-center shadow-md">
              <Navigation className="w-5 h-5 text-blue-400" />
            </div>
            <div>
              <span className="font-mono text-[0.7rem] uppercase text-[#7b818c]">
                {trip.date} • {routeMeta.startTime} to {routeMeta.endTime}
              </span>
              <h2 className="font-space text-[1.25rem] font-bold text-[#11151c]">
                {trip.title} — Route Playback &amp; Analytics
              </h2>
            </div>
          </div>
          <button
            className="w-[34px] h-[34px] rounded-xl border border-[#cfcfc6] bg-white cursor-pointer text-[#11151c] grid place-items-center hover:bg-black/5"
            onClick={onClose}
            aria-label="Close playback modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 overflow-y-auto">
          {/* Left Column: Interactive Map & Playback Controls (7 cols) */}
          <div className="lg:col-span-7 p-5 flex flex-col gap-4 border-r border-[#cfcfc6] bg-[#eaeae3]">
            {/* Map Container */}
            <div className="relative w-full h-[360px] rounded-2xl overflow-hidden border border-[#c6c6bd] shadow-inner bg-white">
              <div ref={mapRef} className="w-full h-full z-10" />

              {/* Top-left Playback Status Badge */}
              <div className="absolute top-3 left-3 z-20 bg-white/92 backdrop-blur-md border border-[#d5d5cc] rounded-xl px-3 py-1.5 shadow-md flex items-center gap-2 pointer-events-none">
                <span className={`dot-live ${!isPlaying ? 'paused' : ''}`} />
                <span className="font-mono text-[0.72rem] font-bold text-[#11151c]">
                  {routeMeta.resolving
                    ? 'Loading Road Route…'
                    : isPlaying
                      ? `GPS Playback Live • ${bearingToCompass(uiSample.bearing)}`
                      : uiSample.progressFraction >= 0.999
                        ? 'Trip Completed'
                        : 'Road Route Ready'}
                </span>
              </div>

              {/* Top-right Map Style Switcher (Preserved) */}
              <div className="absolute top-3 right-3 z-20 bg-white/95 backdrop-blur-md border border-[#d5d5cc] rounded-xl p-1 shadow-md flex items-center gap-1 font-mono text-[0.65rem]">
                {(['street', 'satellite', 'topographical', 'road', 'hybrid'] as const).map((s) => (
                  <button
                    key={s}
                    onClick={() => setMapStyle(s)}
                    className={`px-2 py-1 rounded-lg uppercase tracking-wider transition-all cursor-pointer ${
                      mapStyle === s
                        ? 'bg-blue-600 text-white font-bold shadow-sm'
                        : 'text-[#4e545e] hover:bg-gray-100'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>

              {/* Subtle Re-center Follow Button (Only shown when user manually panned/zoomed) */}
              {!isFollowing && (
                <button
                  type="button"
                  onClick={handleRecenterFollow}
                  className="absolute bottom-3 right-3 z-20 bg-[#11151c]/92 hover:bg-[#11151c] text-white border border-white/20 rounded-xl px-3 py-1.5 shadow-md flex items-center gap-1.5 font-mono text-[0.68rem] cursor-pointer transition-all"
                  title="Re-center and smoothly follow vehicle"
                >
                  <Crosshair className="w-3.5 h-3.5 text-blue-400" />
                  Follow Vehicle
                </button>
              )}
            </div>

            {/* Playback Control Bar */}
            <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-2xl p-4 shadow-sm flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <button
                    className="w-9 h-9 rounded-xl border border-[#cfcfc6] bg-white text-[#11151c] grid place-items-center cursor-pointer hover:bg-black/5 shadow-sm"
                    onClick={handleReset}
                    title="Reset / Replay from Start"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                  <button
                    className="w-9 h-9 rounded-xl border border-[#cfcfc6] bg-white text-[#11151c] grid place-items-center cursor-pointer hover:bg-black/5 shadow-sm"
                    onClick={() => handleStep(-1)}
                    title="Step Backward"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                  <button
                    className="w-11 h-11 rounded-xl bg-[#11151c] text-white grid place-items-center cursor-pointer hover:opacity-90 shadow-md"
                    onClick={handleTogglePlay}
                    title={
                      isPlaying
                        ? 'Pause Playback'
                        : uiSample.progressFraction >= 0.999
                          ? 'Replay Route'
                          : 'Play Playback'
                    }
                  >
                    {isPlaying ? (
                      <Pause className="w-5 h-5" />
                    ) : (
                      <Play className="w-5 h-5 ml-0.5" />
                    )}
                  </button>
                  <button
                    className="w-9 h-9 rounded-xl border border-[#cfcfc6] bg-white text-[#11151c] grid place-items-center cursor-pointer hover:bg-black/5 shadow-sm"
                    onClick={() => handleStep(1)}
                    title="Step Forward"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>
                </div>

                {/* Continuous Synchronized Timeline Slider */}
                <div className="flex-1 min-w-[160px] px-2">
                  <input
                    type="range"
                    min="0"
                    max="1000"
                    value={sliderValue}
                    onChange={(e) => {
                      const frac = Number(e.target.value) / 1000;
                      const maxDur = pointsRef.current[pointsRef.current.length - 1]?.timeSec || 1;
                      seekToSimTime(frac * maxDur, isFollowingRef.current);
                    }}
                    className="w-full accent-[#11151c] cursor-pointer"
                  />
                  <div className="flex justify-between items-center font-mono text-[0.65rem] text-[#7b818c] mt-0.5">
                    <span>{points[0]?.time || '00:00:00'}</span>
                    <span>
                      {progressPct}% • {uiSample.motion}
                    </span>
                    <span>{points[points.length - 1]?.time || '00:00:00'}</span>
                  </div>
                </div>

                {/* Playback Speed Multiplier: 0.5x, 1x, 2x, 5x */}
                <div className="flex items-center gap-1">
                  <span className="font-mono text-[0.68rem] text-[#7b818c] mr-1">Speed:</span>
                  {PLAYBACK_SPEED_OPTIONS.map((spd) => (
                    <button
                      key={spd}
                      className={`px-2 py-1 rounded-lg border text-[0.7rem] font-mono cursor-pointer transition-all ${
                        playbackSpeed === spd
                          ? 'bg-[#11151c] text-white border-[#11151c]'
                          : 'bg-white text-[#11151c] border-[#cfcfc6] hover:bg-black/5'
                      }`}
                      onClick={() => setPlaybackSpeed(spd)}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live Playback Information Panel */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 shadow-sm">
                <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                  Current Speed
                </span>
                <strong className="font-space text-lg text-[#11151c] tabular-nums">
                  {uiSample.speed}{' '}
                  <span className="text-xs font-normal text-[#4e545e]">km/h</span>
                </strong>
              </div>
              <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 shadow-sm">
                <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                  Distance Travelled
                </span>
                <strong className="font-space text-lg text-[#11151c] tabular-nums">
                  {distanceCoveredVal}
                </strong>
              </div>
              <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 shadow-sm">
                <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                  Remaining Dist
                </span>
                <strong className="font-space text-lg text-[#11151c] tabular-nums">
                  {remainingDistVal}
                </strong>
              </div>
              <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 shadow-sm">
                <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                  Timestamp
                </span>
                <strong className="font-space text-sm text-[#11151c] tabular-nums">
                  {uiSample.timeLabel}
                </strong>
              </div>
            </div>
          </div>

          {/* Right Column: Trip Analytics & Speed vs Time Graph (5 cols) */}
          <div className="lg:col-span-5 p-5 flex flex-col gap-4 bg-[#f6f6f0] overflow-y-auto">
            {/* Trip Analytics Cards */}
            <div>
              <h3 className="font-space text-[1.05rem] font-bold text-[#11151c] mb-3 flex items-center gap-2">
                <Activity className="w-4 h-4 text-blue-600" /> Trip Analytics
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3">
                  <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                    Total Distance
                  </span>
                  <strong className="font-space text-base text-[#11151c]">
                    {totalDistanceDisplay}
                  </strong>
                </div>
                <div className="bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3">
                  <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                    Total Duration
                  </span>
                  <strong className="font-space text-base text-[#11151c]">
                    {totalDurationDisplay}
                  </strong>
                </div>
                <div className="bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3">
                  <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                    Average Speed
                  </span>
                  <strong className="font-space text-base text-[#11151c]">
                    {routeMeta.avgSpeedKmh} km/h
                  </strong>
                </div>
                <div className="bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3">
                  <span className="block font-mono text-[0.62rem] uppercase text-[#7b818c]">
                    Maximum Speed
                  </span>
                  <strong className="font-space text-base text-[#11151c]">
                    {routeMeta.maxSpeedKmh} km/h
                  </strong>
                </div>
              </div>
              <div className="mt-2.5 bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3 flex flex-col gap-1">
                <div className="flex justify-between font-mono text-[0.72rem] gap-2">
                  <span className="text-[#7b818c]">Start:</span>
                  <span className="font-medium text-[#11151c] text-right">
                    {trip.startLocation}
                  </span>
                </div>
                <div className="flex justify-between font-mono text-[0.72rem] gap-2">
                  <span className="text-[#7b818c]">Destination:</span>
                  <span className="font-medium text-[#11151c] text-right">
                    {trip.destination}
                  </span>
                </div>
              </div>
            </div>

            {/* Speed vs Time Graph */}
            <div className="flex-1 flex flex-col">
              <h3 className="font-space text-[1.05rem] font-bold text-[#11151c] mb-2 flex items-center gap-2">
                <Gauge className="w-4 h-4 text-blue-600" /> Speed vs Time Graph
              </h3>
              <p className="font-mono text-[0.68rem] text-[#7b818c] mb-3">
                Click any point on the chart to jump playback position
              </p>

              <div className="w-full h-[200px] bg-white border border-[#d5d5cc] rounded-2xl p-3 shadow-sm">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={chartData}
                    margin={{ top: 5, right: 10, left: -25, bottom: 0 }}
                    onClick={(e: any) => {
                      if (e && e.activePayload && e.activePayload[0]) {
                        const targetTimeSec = e.activePayload[0].payload.timeSec;
                        if (typeof targetTimeSec === 'number') {
                          seekToSimTime(targetTimeSec, isFollowingRef.current);
                        }
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                    <XAxis dataKey="time" stroke="#6b7280" fontSize={10} tickLine={false} />
                    <YAxis stroke="#6b7280" fontSize={10} tickLine={false} unit=" km/h" />
                    <Tooltip
                      contentStyle={{
                        background: '#11151c',
                        border: 'none',
                        borderRadius: '8px',
                        color: '#fff',
                        fontSize: '11px'
                      }}
                      itemStyle={{ color: '#60a5fa' }}
                    />
                    {activeChartTimeLabel && (
                      <ReferenceLine
                        x={activeChartTimeLabel}
                        stroke="#11151c"
                        strokeDasharray="3 3"
                        strokeWidth={1.5}
                      />
                    )}
                    <Line
                      type="monotone"
                      dataKey="speed"
                      stroke="#2563eb"
                      strokeWidth={2.5}
                      dot={false}
                      activeDot={{ r: 5, fill: '#1d4ed8' }}
                      isAnimationActive={false}
                      name="Speed"
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Route Color Legend (Preserved & Now Active on Map Trail) */}
            <div className="bg-[#efefe9] border border-[#d5d5cc] rounded-xl p-3 flex items-center justify-between text-[0.7rem] font-mono">
              <span className="text-[#7b818c]">Speed Coding:</span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block" /> Low
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" /> Normal
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" /> High
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500 inline-block" /> Fast
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
