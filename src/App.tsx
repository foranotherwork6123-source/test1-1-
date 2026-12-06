/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Shield,
  MapPin,
  Zap,
  Radio,
  Sliders,
  ChevronDown,
  Check,
  AlertTriangle,
  Lock,
  Smartphone,
  Cpu,
  Wifi,
  ArrowDown,
  X,
  Compass,
  Battery,
  Share2,
  Bell,
  Settings as SettingsIcon,
  LogOut,
  LogIn,
  RefreshCw,
  Navigation,
  Search,
  Menu,
  MoreVertical,
  ArrowLeft
} from 'lucide-react';
import { auth } from './firebase';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from 'recharts';
import TripPlaybackModal, { RICH_TRIPS_DATA } from './TripPlaybackModal';
import VehicleSecuritySection, { SecurityTab } from './VehicleSecuritySection';
import {
  SecurityStorageState,
  DEFAULT_SECURITY_STATE,
  loadSecurityState,
  saveSecurityState
} from './bleSecurityBridge';
import {
  TelemetryPoint,
  TripRecord,
  LIVE_SIM_BHOPAL_FALLBACK,
  buildDeterministicRouteTelemetry,
  resolveLiveSimulationLoop,
  sampleTelemetryAtTime,
  snapGpsPointsToRoad,
  ensureTelemetryMetrics,
  bearingToCompass,
  formatDurationLabel,
  formatSecondsTo12Hour
} from './routeSimulationEngine';
import {
  resolveTripLocationNaming,
  resolveTripLocationNamingSync,
  isGenericTripTitle,
  isNominatimInCooldown
} from './routeNamingService';

export default function App() {
  // Firebase Auth State
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [isSignUp, setIsSignUp] = useState<boolean>(false);
  const [authEmail, setAuthEmail] = useState<string>('');
  const [authPassword, setAuthPassword] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [bypassAuth, setBypassAuth] = useState<boolean>(false);

  // Dashboard State
  const [velocity, setVelocity] = useState<number>(45);
  const [cruiseTarget, setCruiseTarget] = useState<number>(60);
  const [lat, setLat] = useState<number>(23.2599);
  const [lon, setLon] = useState<number>(77.4126);
  const [heading, setHeading] = useState<string>('NW');
  const [simRunning, setSimRunning] = useState<boolean>(true);
  const [ignitionCutoff, setIgnitionCutoff] = useState<boolean>(false);
  const [safeZoneOn, setSafeZoneOn] = useState<boolean>(true);
  const [ownerUnlocked, setOwnerUnlocked] = useState<boolean>(true);
  const [alerts, setAlerts] = useState<number>(2);
  const [battery, setBattery] = useState<number>(98);
  const [ecoMode, setEcoMode] = useState<boolean>(false);
  const [pingLatency, setPingLatency] = useState<number | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [selectedTrip, setSelectedTrip] = useState<any | null>(null);
  const [tripSearchQuery, setTripSearchQuery] = useState<string>('');
  const [tripFilterStatus, setTripFilterStatus] = useState<string>('all');
  const [useRealGps, setUseRealGps] = useState<boolean>(false);
  const [isRecordingTrip, setIsRecordingTrip] = useState<boolean>(false);
  const [recordedGpsPoints, setRecordedGpsPoints] = useState<any[]>([]);
  const [tripsList, setTripsList] = useState<TripRecord[]>(() =>
    RICH_TRIPS_DATA.map((trip) => {
      const named = resolveTripLocationNamingSync(trip);
      return {
        ...trip,
        title: named.title,
        startLocation: named.startLocation,
        destination: named.destination,
        namingPendingRetry: named.namingPendingRetry
      };
    })
  );
  const [liveMapStyle, setLiveMapStyle] = useState<string>('street');
  const [dashboardLayout, setDashboardLayout] = useState<'left-right' | 'top-bottom'>(() => {
    try {
      const saved = localStorage.getItem('autoSentinel_dashboardLayout');
      if (saved === 'left-right' || saved === 'top-bottom') return saved;
    } catch {
      // Ignore storage access errors
    }
    return 'left-right';
  });
  const [mapWidthPct, setMapWidthPct] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem('autoSentinel_mapWidthPct') || '');
      if (!Number.isNaN(saved) && saved >= 30 && saved <= 72) return saved;
    } catch {
      // Ignore storage access errors
    }
    return 48;
  });
  const [mapHeightPct, setMapHeightPct] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem('autoSentinel_mapHeightPct') || '');
      if (!Number.isNaN(saved) && saved >= 22 && saved <= 75) return saved;
    } catch {
      // Ignore storage access errors
    }
    return 38;
  });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isDraggingPartition, setIsDraggingPartition] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<'dashboard' | 'trips' | 'protection' | 'security' | 'live'>('dashboard');
  const [securityTab, setSecurityTab] = useState<SecurityTab>('overview');
  const [isThreeDotOpen, setIsThreeDotOpen] = useState<boolean>(false);
  const [selectedTripDate, setSelectedTripDate] = useState<string | null>(null);

  // Account-scoped Vehicle Owner, Bluetooth & Keyless Security State
  const securityAccountScope = currentUser?.uid || (bypassAuth ? 'demo' : 'guest');
  const [securityState, setSecurityState] = useState<SecurityStorageState>(() =>
    loadSecurityState('guest')
  );
  const loadedScopeRef = useRef<string>('');

  useEffect(() => {
    const loaded = loadSecurityState(securityAccountScope);
    loadedScopeRef.current = securityAccountScope;
    setSecurityState(loaded);
  }, [securityAccountScope]);

  useEffect(() => {
    if (loadedScopeRef.current !== securityAccountScope) return;
    saveSecurityState(securityAccountScope, securityState);
  }, [securityAccountScope, securityState]);

  useEffect(() => {
    try {
      localStorage.setItem('autoSentinel_dashboardLayout', dashboardLayout);
    } catch {
      // Ignore storage access errors
    }
  }, [dashboardLayout]);

  useEffect(() => {
    try {
      localStorage.setItem('autoSentinel_mapWidthPct', mapWidthPct.toFixed(2));
    } catch {
      // Ignore storage access errors
    }
  }, [mapWidthPct]);

  useEffect(() => {
    try {
      localStorage.setItem('autoSentinel_mapHeightPct', mapHeightPct.toFixed(2));
    } catch {
      // Ignore storage access errors
    }
  }, [mapHeightPct]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isDragging) {
        const newPct = (e.clientX / window.innerWidth) * 100;
        if (newPct >= 30 && newPct <= 72) {
          setMapWidthPct(newPct);
        }
      }
      if (isDraggingPartition) {
        const availableH = window.innerHeight - 66;
        const topOffset = 66;
        const currentY = e.clientY - topOffset;
        const newPct = (currentY / availableH) * 100;
        if (newPct >= 22 && newPct <= 75) {
          setMapHeightPct(newPct);
        }
      }
    };
    const handleMouseUp = () => {
      setIsDragging(false);
      setIsDraggingPartition(false);
    };
    if (isDragging || isDraggingPartition) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, isDraggingPartition]);

  const mapStyleThemes: Record<string, { bg: string; road: string; block: string }> = {
    street: { bg: '#d6e2ee', road: '#b8cddc', block: '#e8f0f8' },
    satellite: { bg: '#0f172a', road: '#334155', block: '#1e293b' },
    topographical: { bg: '#f3eee2', road: '#d8ccb8', block: '#eae3d2' },
    road: { bg: '#ffffff', road: '#cbd5e1', block: '#f8fafc' },
    hybrid: { bg: '#090d16', road: '#1e3a8a', block: '#0f172a' }
  };
  const currentTheme = mapStyleThemes[liveMapStyle] || mapStyleThemes.street;

  // Road-following Live Simulation Loop (Strictly isolated from Real Hardware/Device GPS)
  const liveSimRouteRef = useRef<TelemetryPoint[]>(
    buildDeterministicRouteTelemetry(LIVE_SIM_BHOPAL_FALLBACK, {
      cruiseKmh: 44,
      maxKmh: 62,
      minTurnKmh: 18,
      startTimeStr: '09:00:00',
      stopFractions: [0.35, 0.72]
    }).points
  );
  const liveSimClockRef = useRef<number>(0);

  useEffect(() => {
    let cancelled = false;
    resolveLiveSimulationLoop().then((resolvedLoop) => {
      if (!cancelled && resolvedLoop.length >= 2) {
        liveSimRouteRef.current = resolvedLoop;
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Background Auto-Recording of trips with OSRM road snapping
  const autoPointsRef = useRef<any[]>([]);
  const autoTripCounterRef = useRef<number>(RICH_TRIPS_DATA.length);
  const isFinalizingAutoTripRef = useRef<boolean>(false);

  useEffect(() => {
    if (!simRunning && !useRealGps) return;
    if (ignitionCutoff && velocity === 0) return;

    const now = new Date();
    const timeStr = now.toTimeString().split(' ')[0];
    const prevPt = autoPointsRef.current[autoPointsRef.current.length - 1];
    if (prevPt && Math.abs(prevPt.lat - lat) < 1e-6 && Math.abs(prevPt.lng - lon) < 1e-6) {
      return;
    }

    const point = {
      lat,
      lng: lon,
      speed: velocity,
      alt: 215,
      sats: 14,
      time: timeStr,
      motion: velocity > 5 ? 'Moving' : 'Idle'
    };
    autoPointsRef.current.push(point);

    if (autoPointsRef.current.length >= 16 && !isFinalizingAutoTripRef.current) {
      const capturedPts = [...autoPointsRef.current];
      const capturedFromRealGps = useRealGps;
      autoPointsRef.current = [];
      isFinalizingAutoTripRef.current = true;

      (async () => {
        try {
          const { coords: snappedCoords, snapped } = await snapGpsPointsToRoad(
            capturedPts.map((p) => ({ lat: p.lat, lng: p.lng }))
          );

          const avgRawSpeed = Math.max(
            20,
            Math.round(
              capturedPts.reduce((acc, p) => acc + (Number(p.speed) || 0), 0) /
                capturedPts.length
            )
          );
          const maxRawSpeed = Math.max(
            avgRawSpeed + 10,
            ...capturedPts.map((p) => Number(p.speed) || 0)
          );

          let finalPoints: TelemetryPoint[];
          let totalDistanceM: number;
          let totalDurationSec: number;
          let avgSpeedKmh: number;
          let maxSpeedKmh: number;
          let startTimeLabel: string;
          let endTimeLabel: string;

          if (!capturedFromRealGps && snappedCoords.length >= 2) {
            const built = buildDeterministicRouteTelemetry(snappedCoords, {
              cruiseKmh: avgRawSpeed,
              maxKmh: Math.min(110, maxRawSpeed),
              minTurnKmh: 14,
              startTimeStr: capturedPts[0].time || '09:00:00'
            });
            finalPoints = built.points;
            totalDistanceM = built.totalDistanceM;
            totalDurationSec = built.totalDurationSec;
            avgSpeedKmh = built.avgSpeedKmh;
            maxSpeedKmh = built.maxSpeedKmh;
            startTimeLabel = built.startTime12h;
            endTimeLabel = built.endTime12h;
          } else {
            const basePoints = snapped
              ? snappedCoords.map((c, idx) => ({
                  ...capturedPts[Math.min(capturedPts.length - 1, Math.floor((idx / snappedCoords.length) * capturedPts.length))],
                  lat: c.lat,
                  lng: c.lng
                }))
              : capturedPts;
            finalPoints = ensureTelemetryMetrics(basePoints);
            totalDistanceM = finalPoints[finalPoints.length - 1]?.distM || 0;
            totalDurationSec = finalPoints[finalPoints.length - 1]?.timeSec || 60;
            avgSpeedKmh = avgRawSpeed;
            maxSpeedKmh = maxRawSpeed;
            const startParts = (capturedPts[0].time || '09:00:00').split(':').map(Number);
            const startSec =
              (startParts[0] || 9) * 3600 + (startParts[1] || 0) * 60 + (startParts[2] || 0);
            startTimeLabel = formatSecondsTo12Hour(startSec);
            endTimeLabel = formatSecondsTo12Hour(startSec + totalDurationSec);
          }

          autoTripCounterRef.current += 1;
          const draftAutoTrip: TripRecord = {
            id: Date.now(),
            title: '',
            date: new Date().toISOString().split('T')[0],
            startTime: startTimeLabel,
            endTime: endTimeLabel,
            duration: formatDurationLabel(totalDurationSec),
            distance: `${(totalDistanceM / 1000).toFixed(1)} km`,
            avgSpeed: `${avgSpeedKmh} km/h`,
            maxSpeed: `${maxSpeedKmh} km/h`,
            minSpeed: '0 km/h',
            startLocation: '',
            destination: '',
            status: 'Completed',
            dataSource: capturedFromRealGps ? 'real-gps' : 'simulated',
            isRoadResolved: snapped,
            totalDistanceM,
            totalDurationSec,
            gpsPoints: finalPoints
          };
          const resolvedName = await resolveTripLocationNaming(draftAutoTrip);
          const newAutoTrip: TripRecord = {
            ...draftAutoTrip,
            title: resolvedName.title,
            startLocation: resolvedName.startLocation,
            destination: resolvedName.destination,
            namingPendingRetry: resolvedName.namingPendingRetry
          };
          setTripsList((prev) => [newAutoTrip, ...prev]);
        } finally {
          isFinalizingAutoTripRef.current = false;
        }
      })();
    }
  }, [lat, lon, velocity, simRunning, useRealGps, ignitionCutoff]);

  // Enrich existing trips & retry any fallback-named trips politely after Nominatim cooldown
  const tripsListRef = useRef<TripRecord[]>(tripsList);
  useEffect(() => {
    tripsListRef.current = tripsList;
  }, [tripsList]);

  useEffect(() => {
    let cancelled = false;
    let retryRunning = false;

    const resolvePendingTrips = async () => {
      if (retryRunning || isNominatimInCooldown()) return;
      const candidates = tripsListRef.current.filter(
        (t) =>
          (t.namingPendingRetry || isGenericTripTitle(t.title)) &&
          Array.isArray(t.gpsPoints) &&
          t.gpsPoints.length >= 2
      );
      if (candidates.length === 0) return;

      retryRunning = true;
      try {
        for (const trip of candidates) {
          if (cancelled || isNominatimInCooldown()) break;
          const resolved = await resolveTripLocationNaming(trip);
          if (cancelled) break;
          setTripsList((prev) =>
            prev.map((item) =>
              item.id === trip.id
                ? {
                    ...item,
                    title: resolved.title,
                    startLocation: resolved.startLocation,
                    destination: resolved.destination,
                    namingPendingRetry: resolved.namingPendingRetry
                  }
                : item
            )
          );
        }
      } finally {
        retryRunning = false;
      }
    };

    resolvePendingTrips();
    const retryTimer = window.setInterval(resolvePendingTrips, 60000);
    return () => {
      cancelled = true;
      clearInterval(retryTimer);
    };
  }, []);

  // Real Geolocation Watcher (Kept cleanly separate from simulated GPS)
  useEffect(() => {
    if (!useRealGps) return;
    if (!navigator.geolocation) {
      showToast('Geolocation is not supported by your browser');
      setUseRealGps(false);
      return;
    }
    showToast('Connecting to actual device GPS location...');
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const { latitude, longitude, speed, heading: gpsHeading } = position.coords;
        setLat(latitude);
        setLon(longitude);
        if (speed !== null && speed >= 0) {
          setVelocity(Math.round(speed * 3.6));
        }
        if (gpsHeading !== null && !Number.isNaN(gpsHeading)) {
          setHeading(bearingToCompass(gpsHeading));
        }
        if (isRecordingTrip) {
          const now = new Date();
          const timeStr = now.toTimeString().split(' ')[0];
          setRecordedGpsPoints((prev) => [
            ...prev,
            {
              lat: latitude,
              lng: longitude,
              speed: speed !== null ? Math.round(speed * 3.6) : velocity,
              alt: 215,
              sats: 14,
              time: timeStr,
              motion: speed !== null && speed * 3.6 > 5 ? 'Moving' : 'Idle',
            },
          ]);
        }
      },
      (error) => {
        showToast(`GPS Error: ${error.message}. Using simulation mode.`);
        setUseRealGps(false);
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [useRealGps, isRecordingTrip, velocity]);

  const handleToggleRecording = () => {
    if (isRecordingTrip) {
      if (recordedGpsPoints.length < 2) {
        showToast('Not enough GPS points recorded yet.');
        setIsRecordingTrip(false);
        setRecordedGpsPoints([]);
        return;
      }
      const normalizedRealPoints = ensureTelemetryMetrics(recordedGpsPoints);
      const totalDistanceM = normalizedRealPoints[normalizedRealPoints.length - 1]?.distM || 0;
      const totalDurationSec = normalizedRealPoints[normalizedRealPoints.length - 1]?.timeSec || 60;
      const draftRealTrip: TripRecord = {
        id: Date.now(),
        title: '',
        date: new Date().toISOString().split('T')[0],
        startTime: normalizedRealPoints[0].time,
        endTime: normalizedRealPoints[normalizedRealPoints.length - 1].time,
        duration: formatDurationLabel(totalDurationSec),
        distance: `${(totalDistanceM / 1000).toFixed(1)} km`,
        avgSpeed: `${Math.round(normalizedRealPoints.reduce((acc, p) => acc + p.speed, 0) / normalizedRealPoints.length)} km/h`,
        maxSpeed: `${Math.max(...normalizedRealPoints.map((p) => p.speed))} km/h`,
        minSpeed: `${Math.min(...normalizedRealPoints.map((p) => p.speed))} km/h`,
        startLocation: '',
        destination: '',
        status: 'Completed',
        dataSource: 'real-gps',
        totalDistanceM,
        totalDurationSec,
        gpsPoints: normalizedRealPoints
      };
      const syncNamed = resolveTripLocationNamingSync(draftRealTrip);
      const newTrip: TripRecord = {
        ...draftRealTrip,
        title: syncNamed.title,
        startLocation: syncNamed.startLocation,
        destination: syncNamed.destination,
        namingPendingRetry: syncNamed.namingPendingRetry
      };
      setTripsList((prev) => [newTrip, ...prev]);
      setIsRecordingTrip(false);
      setRecordedGpsPoints([]);
      showToast('Actual GPS journey saved to Trip History!');

      // Asynchronously enrich via OpenStreetMap Nominatim while preserving all GPS & trip data
      resolveTripLocationNaming({ ...newTrip, namingPendingRetry: true }).then((resolved) => {
        setTripsList((prev) =>
          prev.map((item) =>
            item.id === newTrip.id
              ? {
                  ...item,
                  title: resolved.title,
                  startLocation: resolved.startLocation,
                  destination: resolved.destination,
                  namingPendingRetry: resolved.namingPendingRetry
                }
              : item
          )
        );
      });
    } else {
      setUseRealGps(true);
      setRecordedGpsPoints([]);
      setIsRecordingTrip(true);
      showToast('Recording actual GPS points...');
    }
  };

  // UI state for dropdowns and modals
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [modalConfig, setModalConfig] = useState<{ isOpen: boolean; type: string; title: string; content?: React.ReactNode } | { isOpen: false; type: ''; title: ''; content?: undefined }>({
    isOpen: false,
    type: '',
    title: ''
  });
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Auth observer
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // Toast helper
  const showToast = (msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 2800);
  };

  // Road-Following Live Simulation Interval (Pauses automatically when Real GPS is active)
  useEffect(() => {
    if (!simRunning || useRealGps || (!currentUser && !bypassAuth)) return;
    const interval = setInterval(() => {
      if (ignitionCutoff) {
        setVelocity((v) => Math.max(0, v - 4));
        return;
      }

      const routePts = liveSimRouteRef.current;
      if (!routePts || routePts.length < 2) return;
      const totalDur = routePts[routePts.length - 1].timeSec || 60;

      // Advance deterministically along the ordered Bhopal road loop
      liveSimClockRef.current = (liveSimClockRef.current + 2.4) % totalDur;
      const sample = sampleTelemetryAtTime(routePts, liveSimClockRef.current);
      const cappedSpeed = Math.min(cruiseTarget + 4, Math.max(8, sample.speed));

      setVelocity(cappedSpeed);
      setLat(sample.lat);
      setLon(sample.lng);
      setHeading(bearingToCompass(sample.bearing));
    }, 1400);
    return () => clearInterval(interval);
  }, [simRunning, useRealGps, ignitionCutoff, cruiseTarget, currentUser, bypassAuth]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.nav-item')) {
        setOpenDropdown(null);
      }
    };
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, []);

  const toggleDropdownMenu = (menuKey: string) => {
    setOpenDropdown(openDropdown === menuKey ? null : menuKey);
  };

  // Auth Submit Handler
  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      if (isSignUp) {
        await createUserWithEmailAndPassword(auth, authEmail, authPassword);
        showToast('Account created successfully');
      } else {
        await signInWithEmailAndPassword(auth, authEmail, authPassword);
        showToast('Signed in successfully');
      }
    } catch (err: any) {
      const code = err?.code || '';
      if (isSignUp) {
        if (code === 'auth/email-already-in-use') {
          setAuthError('User already exists. Please sign in');
        } else {
          setAuthError(err?.message || 'Authentication failed');
        }
      } else {
        if (
          code === 'auth/invalid-credential' ||
          code === 'auth/wrong-password' ||
          code === 'auth/user-not-found' ||
          code === 'auth/invalid-email'
        ) {
          setAuthError('Email or password is incorrect');
        } else {
          setAuthError('Email or password is incorrect');
        }
      }
    }
  };

  const handleLogout = async () => {
    try {
      setBypassAuth(false);
      await signOut(auth);
      showToast('Signed out successfully');
    } catch (err) {
      setBypassAuth(false);
    }
  };

  // Ignition Toggle with Safety Check (< 10 km/h)
  const attemptIgnitionToggle = () => {
    if (!ignitionCutoff && velocity >= 10) {
      openSafetyWarningModal();
      return;
    }
    const nextState = !ignitionCutoff;
    setIgnitionCutoff(nextState);
    if (nextState) {
      setVelocity(0);
      showToast('Engine Kill Switch ENGAGED — starter immobilized');
    } else {
      showToast('Engine Kill Switch RELEASED — ready to ride');
    }
  };

  const openSafetyWarningModal = () => {
    setModalConfig({
      isOpen: true,
      type: 'safety_warning',
      title: 'Rider Safety Protection (< 10 km/h)',
      content: (
        <div>
          <p className="text-[#4e545e] mb-4">
            Your vehicle is currently moving at <strong>{velocity} km/h</strong>. For rider safety, Auto Sentinel prevents remote engine shutdown while speed is above <strong>10 km/h</strong>.
          </p>
          <div className="grid grid-cols-2 gap-2.5 mb-5">
            <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
              <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Current Speed</label>
              <strong className="font-space text-base text-[#11151c]">{velocity} km/h</strong>
            </div>
            <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
              <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Safe Cutoff Limit</label>
              <strong className="font-space text-base text-[#11151c]">Below 10 km/h</strong>
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button
              className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
              onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
            >
              Cancel
            </button>
            <button
              className="bg-[#991b1b] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
              onClick={() => {
                setSimRunning(false);
                setVelocity(0);
                setIgnitionCutoff(true);
                setModalConfig({ isOpen: false, type: '', title: '' });
                showToast('Vehicle stopped (0 km/h) — Engine Kill Switch ENGAGED');
              }}
            >
              Simulate Stop (0 km/h) &amp; Lock Engine
            </button>
          </div>
        </div>
      )
    });
  };

  // Fully Working Module Modals
  const openModuleModal = (key: string) => {
    setOpenDropdown(null);
    let title = '';
    let bodyContent: React.ReactNode = null;

    switch (key) {
      case 'location':
        title = 'Live Location Tracking';
        bodyContent = (
          <div>
            <p className="text-[#4e545e] mb-4">
              Real-time GPS coordinates and route telemetry. Virtual perimeter safe-zones are actively protecting your parked vehicle.
            </p>
            <div className="grid grid-cols-2 gap-2.5 mb-5">
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Coordinates</label>
                <strong className="font-space text-xs text-[#11151c]">{lat.toFixed(4)}° N, {lon.toFixed(4)}° E</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Parking Safe Zone</label>
                <strong className="font-space text-base text-[#11151c]">{safeZoneOn ? 'Active (500 m)' : 'Off'}</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Heading</label>
                <strong className="font-space text-base text-[#11151c]">{heading} ({velocity} km/h)</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">GPS Lock</label>
                <strong className="font-space text-base text-[#11151c]">12 Satellites (High Precision)</strong>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
              >
                Close
              </button>
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => {
                  const nextState = !safeZoneOn;
                  setSafeZoneOn(nextState);
                  showToast(nextState ? 'Parking Safe Zone enabled (500m perimeter)' : 'Parking Safe Zone deactivated');
                  openModuleModal('location');
                }}
              >
                {safeZoneOn ? 'Disable Safe Zone' : 'Enable Safe Zone'}
              </button>
              <button
                className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                onClick={() => {
                  const shareUrl = `https://autosentinel.app/live?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
                  navigator.clipboard?.writeText(shareUrl).catch(() => {});
                  setModalConfig({ isOpen: false, type: '', title: '' });
                  showToast('Live tracking URL copied to clipboard!');
                }}
              >
                Copy Live GPS Link
              </button>
            </div>
          </div>
        );
        break;

      case 'alerts':
        title = 'Tamper & Crash Alerts';
        bodyContent = (
          <div>
            <p className="text-[#4e545e] mb-4">
              Motion-activated tilt/tow sensors and g-force crash detection monitor your ride 24/7.
            </p>
            <div className="grid grid-cols-2 gap-2.5 mb-5">
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Active Notices</label>
                <strong className="font-space text-base text-[#11151c]">{alerts} Alert{alerts === 1 ? '' : 's'} Pending</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Tilt Gyro Sensor</label>
                <strong className="font-space text-base text-[#11151c]">Calibrated &amp; Armed</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Crash Impact SOS</label>
                <strong className="font-space text-base text-[#11151c]">Ready (0.4G Threshold)</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Siren Decibels</label>
                <strong className="font-space text-base text-[#11151c]">110 dB Piezo Alarm</strong>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
              >
                Close
              </button>
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => {
                  setAlerts(a => a + 1);
                  showToast('Motion sensor test: Tilt warning dispatched!');
                  openModuleModal('alerts');
                }}
              >
                Test Tilt Sensor
              </button>
              <button
                className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                onClick={() => {
                  setAlerts(0);
                  setModalConfig({ isOpen: false, type: '', title: '' });
                  showToast('All security alerts acknowledged & cleared');
                }}
              >
                Clear All Alerts
              </button>
            </div>
          </div>
        );
        break;

      case 'unlock':
        title = 'Keyless Auto-Unlock';
        break;

      case 'battery':
        title = 'Backup Battery Health';
        bodyContent = (
          <div>
            <p className="text-[#4e545e] mb-4">
              Dual-battery architecture ensures GPS tracking and tamper alarms remain powered even if the main vehicle battery is disconnected.
            </p>
            <div className="grid grid-cols-2 gap-2.5 mb-5">
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Internal Backup Cell</label>
                <strong className="font-space text-base text-[#11151c]">{battery}% ({ecoMode ? 'Eco Standby' : 'Normal'})</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Main Battery Voltage</label>
                <strong className="font-space text-base text-[#11151c]">12.7 V (Alternator OK)</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Reserve Endurance</label>
                <strong className="font-space text-base text-[#11151c]">{ecoMode ? '36 Hours' : '18 Hours'}</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Charging Circuit</label>
                <strong className="font-space text-base text-[#11151c]">Trickle Charging Active</strong>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
              >
                Close
              </button>
              <button
                className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                onClick={() => {
                  const nextEco = !ecoMode;
                  setEcoMode(nextEco);
                  showToast(nextEco ? 'Eco standby power mode enabled (36h reserve)' : 'Normal power mode restored');
                  openModuleModal('battery');
                }}
              >
                {ecoMode ? 'Disable Eco Mode' : 'Enable Eco Standby'}
              </button>
            </div>
          </div>
        );
        break;

      case 'killswitch':
        title = 'Engine Kill Switch';
        bodyContent = (
          <div>
            <p className="text-[#4e545e] mb-4">
              Remotely cut off fuel injection and ignition relay. Safety protection ensures activation only occurs below 10 km/h.
            </p>
            <div className="grid grid-cols-2 gap-2.5 mb-5">
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Engine Relay State</label>
                <strong className="font-space text-base text-[#11151c]">{ignitionCutoff ? 'Immobilized (Locked)' : 'Energized (Running)'}</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Current Speed</label>
                <strong className="font-space text-base text-[#11151c]">{velocity} km/h</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Safety Lockout</label>
                <strong className="font-space text-base text-[#11151c]">{velocity < 10 ? 'Ready (< 10 km/h)' : 'Active (Speed > 10)'}</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Fail-Safe Channel</label>
                <strong className="font-space text-base text-[#11151c]">Cellular + SMS Backup</strong>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
              >
                Close
              </button>
              <button
                className={`${ignitionCutoff ? 'bg-[#11151c]' : 'bg-[#991b1b]'} text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90`}
                onClick={() => {
                  setModalConfig({ isOpen: false, type: '', title: '' });
                  attemptIgnitionToggle();
                }}
              >
                {ignitionCutoff ? 'Restore Engine Start' : 'Engage Engine Kill Switch'}
              </button>
            </div>
          </div>
        );
        break;

      case 'cloud':
        title = 'Cloud & SMS Link';
        bodyContent = (
          <div>
            <p className="text-[#4e545e] mb-4">
              Hardware connected via SIM800L 2G GSM module, providing GPRS data transmission and direct SMS command control for remote security and ignition cutoff.
            </p>
            <div className="grid grid-cols-2 gap-2.5 mb-5">
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">Module</label>
                <strong className="font-space text-base text-[#11151c]">SIM800L (2G GPRS)</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">SMS Command</label>
                <strong className="font-space text-base text-[#11151c]">Active &amp; Ready</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">RSSI Signal</label>
                <strong className="font-space text-base text-[#11151c]">28/31 (SIM800L)</strong>
              </div>
              <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                <label className="block font-mono text-[0.65xl] uppercase text-[#7b818c] mb-1">AT Command Ping</label>
                <strong className="font-space text-base text-[#11151c]">{pingLatency !== null ? `${pingLatency} ms (OK)` : 'Ready to test'}</strong>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
              >
                Close
              </button>
              <button
                className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                onClick={() => {
                  const simulatedLatency = Math.floor(Math.random() * 25) + 22;
                  setPingLatency(simulatedLatency);
                  showToast(`Live IoT Cloud Ping successful: ${simulatedLatency} ms`);
                  openModuleModal('cloud');
                }}
              >
                Send Diagnostic Ping
              </button>
            </div>
          </div>
        );
        break;
    }

    setModalConfig({ isOpen: true, type: key, title, content: bodyContent });
  };

  const openAuthModal = (type: string) => {
    setOpenDropdown(null);
    if (type === 'settings') {
      setModalConfig({
        isOpen: true,
        type: 'settings',
        title: 'Dashboard Preferences'
      });
    }
  };

  const categoryNames: Record<string, string> = {
    all: 'ALL FEATURES',
    security: 'ANTI-THEFT & SAFETY',
    tracking: 'LIVE LOCATION & TRACKING',
    power: 'ENGINE & BATTERY',
    connectivity: 'CLOUD, SMS & WIRELESS LINK'
  };

  const cardsData = [
    {
      id: 'location',
      order: 1,
      tags: ['tracking', 'connectivity'],
      title: 'Live Location\nTracking',
      bgClass: 'card-slate',
      meta: safeZoneOn ? 'Safe Zone On' : 'Safe Zone Off',
      badge: <Check className="w-3.5 h-3.5 text-[#27323f]" />,
      icon1: <MapPin className="w-3.5 h-3.5" />,
      icon2: <Compass className="w-3.5 h-3.5" />
    },
    {
      id: 'alerts',
      order: 2,
      tags: ['security'],
      title: 'Tamper &\nCrash Alerts',
      bgClass: 'card-amber',
      meta: alerts > 0 ? `— ${alerts} Alert${alerts > 1 ? 's' : ''}` : '— All Clear',
      badge: alerts > 0 ? <span className="font-bold text-xs">!</span> : <Check className="w-3.5 h-3.5 text-[#27323f]" />,
      icon1: <Bell className="w-3.5 h-3.5" />,
      icon2: <AlertTriangle className="w-3.5 h-3.5" />
    },
    {
      id: 'unlock',
      order: 3,
      tags: ['security', 'connectivity'],
      title: 'Keyless Auto-Unlock',
      bgClass: 'card-crimson',
      meta: ownerUnlocked ? 'Owner Nearby' : 'Locked',
      badge: null,
      icon1: <Smartphone className="w-3.5 h-3.5" />,
      icon2: <Lock className="w-3.5 h-3.5" />
    },
    {
      id: 'battery',
      order: 4,
      tags: ['power'],
      title: 'Backup Battery\nHealth',
      bgClass: 'card-sage',
      meta: `${battery}% Charged`,
      badge: null,
      isBattery: true,
      batteryPct: battery
    },
    {
      id: 'killswitch',
      order: 5,
      tags: ['power', 'security'],
      title: 'Engine Kill Switch',
      bgClass: ignitionCutoff ? 'card-terracotta cutoff-active' : 'card-terracotta',
      isRelay: true,
      relayActive: ignitionCutoff
    },
    {
      id: 'cloud',
      order: 6,
      tags: ['tracking', 'connectivity'],
      title: 'Cloud & SMS Link',
      subtitle: 'Connected',
      bgClass: 'card-indigo',
      meta: 'Live + SMS',
      badge: null,
      isCloud: true
    }
  ];

  const filteredCards = cardsData.filter((card) => {
    if (activeCategory === 'all') return true;
    return card.tags.includes(activeCategory);
  });

  const filterCategories = [
    { id: 'all', label: 'All Features', icon: <Sliders className="w-4 h-4" />, smallIcon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'security', label: 'Anti-Theft', icon: <Shield className="w-4 h-4" />, smallIcon: <Shield className="w-3.5 h-3.5" /> },
    { id: 'tracking', label: 'Tracking', icon: <MapPin className="w-4 h-4" />, smallIcon: <MapPin className="w-3.5 h-3.5" /> },
    { id: 'power', label: 'Power & Engine', icon: <Zap className="w-4 h-4" />, smallIcon: <Zap className="w-3.5 h-3.5" /> },
    { id: 'connectivity', label: 'Cloud & SMS', icon: <Radio className="w-4 h-4" />, smallIcon: <Radio className="w-3.5 h-3.5" /> }
  ];

  const renderMapInner = (isLeftRight: boolean) => (
    <>
      {isLeftRight ? (
        <div className="absolute top-4 right-4 z-20 flex flex-col items-end gap-2 max-w-[calc(100%-32px)]">
          {/* Live Map Style Selector */}
          <div className="bg-white/95 backdrop-blur-md border border-[#c6c6bc] rounded-xl p-1 shadow-md flex items-center gap-0.5 font-mono text-[0.62rem] overflow-x-auto max-w-full">
            {(['street', 'satellite', 'topographical', 'road', 'hybrid'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setLiveMapStyle(s)}
                className={`px-2 py-1 rounded-lg uppercase tracking-wider transition-all whitespace-nowrap cursor-pointer ${liveMapStyle === s ? 'bg-blue-600 text-white font-bold shadow-sm' : 'text-[#4e545e] hover:bg-gray-100'}`}
              >
                {s}
              </button>
            ))}
          </div>
          {/* Floating Connection & Live Controls */}
          <div className="flex items-center gap-2">
            <button
              className="bg-[#f6f6f1]/94 border border-[#c6c6bc] shadow-[0_4px_12px_rgba(0,0,0,0.08)] rounded-md p-[5px_10px] text-[0.74rem] font-medium text-[#11151c] inline-flex items-center gap-1.5 cursor-pointer hover:bg-white hover:-translate-y-px transition-all whitespace-nowrap"
              onClick={() => openModuleModal('cloud')}
              title="Check Vehicle Connection"
            >
              <span className={`dot-live ${!simRunning ? 'paused' : ''}`} />
              <span>Vehicle — Connected</span>
            </button>
            <button
              className="bg-[#f6f6f1]/94 border border-[#c6c6bc] shadow-[0_4px_12px_rgba(0,0,0,0.08)] rounded-md p-[5px_12px] text-[0.74rem] font-medium text-[#11151c] inline-flex items-center gap-1.5 cursor-pointer hover:bg-white hover:-translate-y-px transition-all whitespace-nowrap"
              onClick={() => {
                setSimRunning(!simRunning);
                showToast(!simRunning ? 'Live trip tracking resumed' : 'Live trip tracking paused');
              }}
              title="Pause or Resume Live Trip"
            >
              <span>{simRunning ? 'Live' : 'Paused'}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Live Map Style Selector (Preserved Top-Bottom placement) */}
          <div className="absolute top-5 right-5 z-20 bg-white/95 backdrop-blur-md border border-[#c6c6bc] rounded-xl p-1 shadow-md flex items-center gap-1 font-mono text-[0.65rem]">
            {(['street', 'satellite', 'topographical', 'road', 'hybrid'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setLiveMapStyle(s)}
                className={`px-2 py-1 rounded-lg uppercase tracking-wider transition-all ${liveMapStyle === s ? 'bg-blue-600 text-white font-bold shadow-sm' : 'text-[#4e545e] hover:bg-gray-100'}`}
              >
                {s}
              </button>
            ))}
          </div>
        </>
      )}

      <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 800 860" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="blueGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="7" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id="routeGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.15" />
            <stop offset="45%" stopColor="#2563eb" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#1d4ed8" stopOpacity="1" />
          </linearGradient>
        </defs>

        <rect width="800" height="860" fill={currentTheme.bg} />

        {/* Vector Road Network */}
        <g stroke={currentTheme.road} fill="none" strokeLinecap="round">
          <path d="M -40 130 L 340 60 L 840 -10" strokeWidth="5" />
          <path d="M -40 280 L 420 190 L 840 120" strokeWidth="6" />
          <path d="M -40 430 L 490 320 L 840 250" strokeWidth="7" />
          <path d="M -40 590 L 560 460 L 840 410" strokeWidth="5" />
          <path d="M -40 740 L 620 620 L 840 570" strokeWidth="5" />

          <path d="M 90 -30 L 260 880" strokeWidth="5" />
          <path d="M 220 -30 L 410 880" strokeWidth="8" stroke={currentTheme.road} />
          <path d="M 370 -30 L 580 880" strokeWidth="5" />
          <path d="M 520 -30 L 750 880" strokeWidth="7" stroke={currentTheme.road} />
          <path d="M 670 -30 L 860 660" strokeWidth="5" />

          <path d="M -20 510 L 360 170 L 790 480" strokeWidth="4" stroke={currentTheme.road} />
          <path d="M 110 780 L 550 380 L 820 590" strokeWidth="4" stroke={currentTheme.road} />
          <path d="M 40 210 L 290 470 L 660 110" strokeWidth="3.5" stroke={currentTheme.road} />
        </g>

        {/* Architectural City Block Polygons */}
        <g fill={currentTheme.block} opacity="0.72">
          <polygon points="118,108 242,84 265,196 142,222" />
          <polygon points="274,80 398,55 422,164 297,190" />
          <polygon points="444,185 574,158 602,276 472,304" />
          <polygon points="175,365 310,336 338,452 204,480" />
          <polygon points="362,482 496,454 522,566 388,595" />
        </g>

        {/* Glowing Blue GPS Route & Animated Dashed Flow */}
        <path
          d="M 205 685 L 330 515 L 442 365 L 518 422 L 602 292"
          fill="none"
          stroke="#60a5fa"
          strokeWidth="14"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.32"
          filter="url(#blueGlow)"
        />
        <path
          d="M 205 685 L 330 515 L 442 365 L 518 422 L 602 292"
          fill="none"
          stroke="url(#routeGrad)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="route-flow"
          style={{ animationPlayState: simRunning ? 'running' : 'paused' }}
          d="M 205 685 L 330 515 L 442 365 L 518 422 L 602 292"
          fill="none"
          stroke="#dbeafe"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Pulsing Radar Pin Marker */}
        <g transform="translate(602, 292)">
          <circle r="48" fill="rgba(59,130,246,0.12)" stroke="rgba(59,130,246,0.22)" strokeWidth="1.5" />
          <circle className="radar-pulse" r="34" fill="rgba(37,99,235,0.2)" stroke="rgba(37,99,235,0.45)" strokeWidth="1.5" />
          <circle className="radar-pulse delay" r="34" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.35)" strokeWidth="1.5" />

          <g transform="translate(0, -14)">
            <ellipse cx="0" cy="18" rx="11" ry="4.5" fill="rgba(17,24,39,0.22)" />
            <path
              d="M 0 16 C -11 2 -17 -6 -17 -16 C -17 -26 -9.4 -33 0 -33 C 9.4 -33 17 -26 17 -16 C 17 -6 11 2 0 16 Z"
              fill="#5d738d"
              stroke="#ffffff"
              strokeWidth="2"
            />
            <circle cx="0" cy="-16" r="5.5" fill="#1e293b" stroke="#e2e8f0" strokeWidth="1.5" />
          </g>
        </g>
      </svg>

      <div className="absolute inset-0 bg-gradient-to-b from-[rgba(239,239,233,0.06)] via-[rgba(239,239,233,0.12)] via-48% to-[rgba(239,239,233,0.98)] pointer-events-none" />

      {!isLeftRight && (
        /* Top-Right Floating Status Badges (Preserved Top-Bottom placement) */
        <div className="absolute top-[22px] right-[22px] z-5 flex flex-col items-end gap-2">
          <button
            className="bg-[#f6f6f1]/92 border border-[#c6c6bc] shadow-[0_4px_12px_rgba(0,0,0,0.08)] rounded-md p-[6px_12px] text-[0.78rem] font-medium text-[#11151c] inline-flex items-center gap-1.7 cursor-pointer hover:bg-white hover:-translate-y-px transition-all"
            onClick={() => openModuleModal('cloud')}
            title="Check Vehicle Connection"
          >
            <span className={`dot-live ${!simRunning ? 'paused' : ''}`} />
            <span>Vehicle — Connected</span>
          </button>
          <button
            className="bg-[#f6f6f1]/92 border border-[#c6c6bc] shadow-[0_4px_12px_rgba(0,0,0,0.08)] rounded-md p-[6px_12px] text-[0.78rem] font-medium text-[#11151c] inline-flex items-center gap-1.7 cursor-pointer hover:bg-white hover:-translate-y-px transition-all"
            onClick={() => {
              setSimRunning(!simRunning);
              showToast(!simRunning ? 'Live trip tracking resumed' : 'Live trip tracking paused');
            }}
            title="Pause or Resume Live Trip"
          >
            <span>{simRunning ? 'Live' : 'Paused'}</span>
          </button>
        </div>
      )}

      {/* Bottom Speed & Location Typography */}
      <div className="relative z-5">
        <div className={`flex items-stretch ${isLeftRight ? 'gap-5 sm:gap-7 mb-3.5 flex-wrap' : 'gap-7 mb-[18px]'}`}>
          <div className="flex flex-col">
            <div className="font-space font-medium text-[0.92rem] tracking-[0.04em] text-[#11151c] mb-1 flex items-center gap-2">
              LIVE VELOCITY
            </div>
            <div className="flex items-baseline gap-2">
              <span className={`font-space font-bold ${isLeftRight ? 'text-[clamp(2.8rem,4.8vw,5.4rem)]' : 'text-[clamp(3.8rem,6.8vw,6.4rem)]'} leading-[0.92] tracking-[-0.04em] tabular-nums transition-colors duration-250 ${ignitionCutoff ? 'text-[#9b2c2c]' : 'text-[#0e131b]'}`}>
                {velocity}
              </span>
              <span className={`font-space font-semibold ${isLeftRight ? 'text-[clamp(0.95rem,1.35vw,1.35rem)]' : 'text-[clamp(1.1rem,1.8vw,1.55rem)]'} text-[#1c222d] tracking-[0.01em]`}>KM/H</span>
            </div>
          </div>

          <div className="w-[1px] bg-[#474d56] my-1.5" />

          <div className="flex flex-col">
            <div className="font-space font-medium text-[0.92rem] tracking-[0.04em] text-[#11151c] mb-1 flex items-center gap-2">
              SPEED LIMIT ALERT
              <span className="inline-flex gap-1 ml-1.5">
                <button
                  className="w-[22px] h-[22px] rounded border border-[#b8b8ae] bg-white/70 font-mono text-[0.8rem] leading-none cursor-pointer text-[#11151c] grid place-items-center hover:bg-[#11151c] hover:text-white hover:border-[#11151c]"
                  onClick={() => setCruiseTarget((c) => Math.max(20, c - 5))}
                  title="Lower Speed Limit"
                >
                  −
                </button>
                <button
                  className="w-[22px] h-[22px] rounded border border-[#b8b8ae] bg-white/70 font-mono text-[0.8rem] leading-none cursor-pointer text-[#11151c] grid place-items-center hover:bg-[#11151c] hover:text-white hover:border-[#11151c]"
                  onClick={() => setCruiseTarget((c) => Math.min(120, c + 5))}
                  title="Raise Speed Limit"
                >
                  +
                </button>
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className={`font-space font-bold ${isLeftRight ? 'text-[clamp(2.8rem,4.8vw,5.4rem)]' : 'text-[clamp(3.8rem,6.8vw,6.4rem)]'} leading-[0.92] tracking-[-0.04em] text-[#0e131b] tabular-nums`}>
                {cruiseTarget}
              </span>
              <span className={`font-space font-semibold ${isLeftRight ? 'text-[clamp(0.95rem,1.35vw,1.35rem)]' : 'text-[clamp(1.1rem,1.8vw,1.55rem)]'} text-[#1c222d] tracking-[0.01em]`}>KM/H</span>
            </div>
          </div>
        </div>

        <div className={`font-sans text-[0.9rem] font-medium text-[#1f242c] tracking-[-0.01em] tabular-nums ${isLeftRight ? 'mb-1' : 'mb-[18px]'}`}>
          Lat: {lat.toFixed(4)}° N, Lon: {lon.toFixed(4)}° E, Speed: {velocity} km/h, Heading: {heading}
        </div>
      </div>
    </>
  );

  const renderFeatureCard = (card: any, idx: number, isLeftRight: boolean) => (
    <article
      key={card.id}
      className={`tactile-card ${card.bgClass} animate-in cursor-pointer flex flex-col justify-between transition-all ${
        isLeftRight ? '!h-[164px] !p-5' : 'p-5 min-h-[160px] rounded-2xl shadow-sm hover:-translate-y-1'
      }`}
      style={{ animationDelay: `${idx * 45}ms` }}
      onClick={() => openModuleModal(card.id)}
    >
      <div className="relative z-2 flex justify-between items-start gap-2">
        <div className={`font-sans font-medium leading-[1.25] tracking-[-0.015em] [text-shadow:0_1px_2px_rgba(0,0,0,0.22)] whitespace-pre-line ${isLeftRight ? 'text-[1.05rem]' : 'text-[0.98rem]'}`}>
          {card.title}
        </div>
        <div className="inline-flex items-center gap-1 shrink-0 mt-0.5">
          {card.badge && (
            <div className="w-[20px] h-[20px] rounded-full bg-white/88 text-[#27323f] grid place-items-center text-[0.68rem] font-bold shadow-sm">
              {card.badge}
            </div>
          )}
          <span className="opacity-85 text-[0.85rem]">›</span>
        </div>
      </div>

      <div className={`relative z-2 flex items-center justify-between gap-2 ${isLeftRight ? 'mt-3 pt-2.5' : 'mt-4 pt-3 border-t border-white/20'}`}>
        {card.isBattery ? (
          <div className="inline-flex items-center gap-1">
            <div className="flex gap-[2px] p-1 rounded-md border-[1.5px] border-white/65 bg-black/12">
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/90" />
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/90" />
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/90" />
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/90" />
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/90" />
              <span className="w-[5px] h-[14px] rounded-[1px] bg-white/35" />
            </div>
            <span className="w-[2px] h-[8px] rounded-r bg-white/65" />
          </div>
        ) : card.isRelay ? (
          <button
            className="relay-switch scale-90 origin-left"
            onClick={(e) => {
              e.stopPropagation();
              attemptIgnitionToggle();
            }}
            title="Tap to engage or release the safe-speed engine cutoff"
          >
            <span>On/Off</span>
            <span className="relay-knob">
              <Zap className="w-3 h-3" />
            </span>
          </button>
        ) : card.isCloud ? (
          <div className="inline-flex items-center gap-1.5 opacity-92">
            <span className="w-6 h-6 rounded-full bg-white/20 grid place-items-center">
              <Wifi className="w-3 h-3" />
            </span>
            <Radio className="w-4 h-3.5" />
          </div>
        ) : (
          <div className="flex items-center">
            <span className="w-6 h-6 rounded-full bg-black/72 text-[#f3f4f6] border border-white/25 grid place-items-center mr-[-5px]">
              {card.icon1}
            </span>
            <span className="w-6 h-6 rounded-full bg-white/86 text-[#1f2937] border border-white/55 grid place-items-center">
              {card.icon2}
            </span>
          </div>
        )}
        <span className={`status-pill ${isLeftRight ? 'text-[0.72rem] px-3 py-1' : 'text-[0.68rem] px-2 py-0.5'}`}>
          {card.isRelay ? (ignitionCutoff ? 'Locked' : 'Ready') : card.meta}
        </span>
      </div>
    </article>
  );

  if (authLoading) {
    return (
      <div className="min-h-screen bg-transparent text-[#11151c] flex items-center justify-center font-sans">
        <div className="flex items-center gap-3">
          <div className="dot-live" />
          <span className="font-mono text-sm tracking-wider uppercase">Loading Auto Sentinel...</span>
        </div>
      </div>
    );
  }

  // Authentication Screen (if not logged in and not bypassed)
  if (!currentUser && !bypassAuth) {
    return (
      <div className="min-h-screen bg-transparent text-[#11151c] flex flex-col lg:flex-row items-center justify-center p-6 lg:p-12 font-sans relative overflow-hidden">
        {/* Background decorative map radar circles */}
        <div className="absolute inset-0 pointer-events-none opacity-40 flex items-center justify-center">
          <div className="w-[500px] h-[500px] lg:w-[700px] lg:h-[700px] rounded-full border border-[#d2d2c9] absolute animate-[radar-ring_6s_linear_infinite]" />
          <div className="w-[300px] h-[300px] lg:w-[450px] lg:h-[450px] rounded-full border border-[#c6c6bd] absolute animate-[radar-ring_4s_linear_infinite]" />
          <div className="w-[120px] h-[120px] lg:w-[200px] lg:h-[200px] rounded-full border border-[#b8b8ae] absolute animate-[radar-ring_2.5s_linear_infinite]" />
        </div>

        {/* Left Branding / Creative Showcase Panel */}
        <div className="max-w-[480px] w-full mb-8 lg:mb-0 lg:mr-16 z-10 text-center lg:text-left">
          <div className="inline-flex items-center gap-2 bg-[#e6e6df] border border-[#cfcfc6] rounded-full px-3.5 py-1.5 font-mono text-[0.72rem] text-[#4e545e] mb-4 shadow-sm">
            <span className="dot-live" />
            <span>SIM800L 2G GSM • SECURE IOT GATEWAY</span>
          </div>
          <h1 className="font-space font-bold text-[2.6rem] lg:text-[3.4rem] tracking-[-0.03em] leading-[1.05] mb-4 text-[#11151c]">
            AUTO<br />SENTINEL
          </h1>
          <p className="font-sans text-[1.02rem] text-[#4e545e] leading-[1.6] mb-6">
            Smart vehicle security and live tracking powered by real-time GPS telemetry, g-force crash detection, Bluetooth keyless proximity, and safe-speed ignition cutoff.
          </p>
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 text-center">
              <span className="block font-space font-bold text-lg text-[#11151c]">24/7</span>
              <span className="font-mono text-[0.65rem] uppercase text-[#7b818c]">Anti-Theft</span>
            </div>
            <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 text-center">
              <span className="block font-space font-bold text-lg text-[#11151c]">&lt;10km/h</span>
              <span className="font-mono text-[0.65xl] uppercase text-[#7b818c]">Safe Cutoff</span>
            </div>
            <div className="bg-[#f6f6f0] border border-[#d5d5cc] rounded-xl p-3 text-center">
              <span className="block font-space font-bold text-lg text-[#11151c]">SIM800L</span>
              <span className="font-mono text-[0.65xl] uppercase text-[#7b818c]">2G Gateway</span>
            </div>
          </div>
        </div>

        {/* Right Authentication Card */}
        <div className="w-full max-w-[420px] bg-[#f6f6f0] border border-[#c5c5bb] rounded-[24px] shadow-[0_28px_60px_rgba(0,0,0,0.16)] p-8 z-10 backdrop-blur-md bg-opacity-96">
          <div className="mb-6 flex items-center justify-between">
            <div>
              <h2 className="font-space font-bold text-[1.3rem] tracking-[-0.02em] text-[#11151c]">
                {isSignUp ? 'Create Owner Account' : 'Owner Sign In'}
              </h2>
              <p className="font-mono text-[0.7rem] uppercase tracking-[0.04em] text-[#7b818c]">Secure Firebase Authentication</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-[#11151c] text-[#f7f7f2] grid place-items-center shadow-md">
              <Shield className="w-5 h-5 text-blue-400" />
            </div>
          </div>

          <form onSubmit={handleAuthSubmit} className="flex flex-col gap-4">
            <div>
              <label className="block font-mono text-[0.7rem] uppercase text-[#7b818c] mb-1">Email Address</label>
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="owner@autosentinel.app"
                className="w-full p-3.5 rounded-xl border border-[#c6c6bc] bg-white text-[0.9rem] outline-none font-sans focus:border-[#2563eb] transition-colors"
              />
            </div>

            <div>
              <label className="block font-mono text-[0.7rem] uppercase text-[#7b818c] mb-1">Password</label>
              <input
                type="password"
                required
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full p-3.5 rounded-xl border border-[#c6c6bc] bg-white text-[0.9rem] outline-none font-sans focus:border-[#2563eb] transition-colors"
              />
            </div>

            {authError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-[#991b1b] text-[0.82rem] font-medium text-center animate-shake">
                {authError}
              </div>
            )}

            <button
              type="submit"
              className="w-full mt-2 bg-[#11151c] text-white rounded-xl py-3.5 font-mono text-[0.82rem] tracking-[0.04em] cursor-pointer hover:opacity-90 transition-opacity shadow-lg"
            >
              {isSignUp ? 'CREATE ACCOUNT' : 'SIGN IN TO DASHBOARD'}
            </button>
          </form>

          <div className="mt-6 text-center pt-5 border-t border-[#cfcfc6] flex flex-col gap-3">
            <button
              type="button"
              className="bg-transparent border-none font-mono text-[0.78rem] text-[#4e545e] cursor-pointer hover:underline"
              onClick={() => {
                setIsSignUp(!isSignUp);
                setAuthError(null);
              }}
            >
              {isSignUp ? 'Already have an account? Sign in' : "Don't have an account? Sign up"}
            </button>
            <button
              type="button"
              className="w-full bg-transparent border border-[#96968d] text-[#11151c] rounded-xl py-3 font-mono text-[0.78rem] tracking-[0.04em] cursor-pointer hover:bg-[#11151c] hover:text-[#f7f7f2] hover:border-[#11151c] transition-all"
              onClick={() => {
                setBypassAuth(true);
                showToast('Entered Live Demo Mode');
              }}
            >
              [ PREVIEW DEMO DASHBOARD ]
            </button>
          </div>
        </div>

        {/* Toast */}
        <div className={`toast ${toastMessage ? 'show' : ''}`} role="status" aria-live="polite">
          <Shield className="w-4 h-4 shrink-0 text-blue-400" />
          <span>{toastMessage}</span>
        </div>
      </div>
    );
  }

  // Dashboard View (when logged in)
  return (
    <div className="min-h-screen bg-transparent text-[#11151c] font-sans antialiased selection:bg-[#2563eb] selection:text-white">
      {/* ================= 1. TOP NAVIGATION BAR ================= */}
      <header className="sticky top-0 z-40 h-[66px] bg-white/25 backdrop-blur-[14px] border-b border-black/10 flex items-center justify-between px-7">
        <div className="flex items-center gap-4">
          {/* Three-Dot Navigation Menu Button */}
          <div className="relative">
            <button
              className="w-10 h-10 rounded-xl border border-[#cfcfc6] bg-white text-[#11151c] grid place-items-center cursor-pointer hover:bg-black/5 shadow-sm transition-all"
              onClick={() => setIsThreeDotOpen(!isThreeDotOpen)}
              title="Open Navigation Menu"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {isThreeDotOpen && (
              <div className="absolute top-[calc(100%+10px)] left-0 w-[270px] bg-[#f7f7f2] border border-[#cfcfc6] rounded-2xl p-2 shadow-[0_20px_50px_rgba(0,0,0,0.18)] flex flex-col gap-1 z-50 animate-[pop-in_0.2s_cubic-bezier(0.16,1,0.3,1)]">
                <div className="px-3 py-2 border-b border-[#cfcfc6] font-mono text-[0.68rem] uppercase tracking-wider text-[#7b818c]">
                  Auto Sentinel Menu
                </div>
                <button
                  className={`w-full text-left p-3 rounded-xl text-[0.85rem] font-medium flex items-center justify-between cursor-pointer transition-colors ${currentPage === 'dashboard' ? 'bg-[#11151c] text-white font-bold' : 'text-[#11151c] hover:bg-black/5'}`}
                  onClick={() => { setCurrentPage('dashboard'); setIsThreeDotOpen(false); }}
                >
                  <span>1. Dashboard</span>
                  <span className="font-mono text-[0.65rem] opacity-75">Live Mon</span>
                </button>
                <button
                  className={`w-full text-left p-3 rounded-xl text-[0.85rem] font-medium flex items-center justify-between cursor-pointer transition-colors ${currentPage === 'trips' ? 'bg-[#11151c] text-white font-bold' : 'text-[#11151c] hover:bg-black/5'}`}
                  onClick={() => { setCurrentPage('trips'); setSelectedTripDate(null); setIsThreeDotOpen(false); }}
                >
                  <span>2. Recent Trip History</span>
                  <span className="font-mono text-[0.65rem] opacity-75">{tripsList.length} Trips</span>
                </button>
                <button
                  className={`w-full text-left p-3 rounded-xl text-[0.85rem] font-medium flex items-center justify-between cursor-pointer transition-colors ${currentPage === 'protection' ? 'bg-[#11151c] text-white font-bold' : 'text-[#11151c] hover:bg-black/5'}`}
                  onClick={() => { setCurrentPage('protection'); setIsThreeDotOpen(false); }}
                >
                  <span>3. Rider Protection Overview</span>
                  <span className="font-mono text-[0.65rem] opacity-75">Score 96</span>
                </button>
                <button
                  className={`w-full text-left p-3 rounded-xl text-[0.85rem] font-medium flex items-center justify-between cursor-pointer transition-colors ${currentPage === 'security' ? 'bg-[#11151c] text-white font-bold' : 'text-[#11151c] hover:bg-black/5'}`}
                  onClick={() => { setCurrentPage('security'); setIsThreeDotOpen(false); }}
                >
                  <span>4. Vehicle Security</span>
                  <span className="font-mono text-[0.65rem] opacity-75">BLE &amp; Keyless</span>
                </button>
                <button
                  className={`w-full text-left p-3 rounded-xl text-[0.85rem] font-medium flex items-center justify-between cursor-pointer transition-colors ${currentPage === 'live' ? 'bg-[#11151c] text-white font-bold' : 'text-[#11151c] hover:bg-black/5'}`}
                  onClick={() => { setCurrentPage('live'); setIsThreeDotOpen(false); }}
                >
                  <span>5. Live Monitoring</span>
                  <span className="font-mono text-[0.65rem] opacity-75">GPS &amp; GSM</span>
                </button>
              </div>
            )}
          </div>
          <a
            href="#"
            className="flex items-center gap-3.5 no-underline text-[#11151c]"
            onClick={(e) => {
              e.preventDefault();
              setActiveCategory('all');
            }}
          >
            <span className="font-space font-bold text-[1.32rem] tracking-[-0.02em] whitespace-nowrap">AUTO SENTINEL</span>
            <span className="font-mono text-[0.62rem] leading-[1.25] text-[#4e545e] uppercase tracking-[0.04em] border-l border-[#cfcfc6] pl-3">
              Smart Vehicle Security<br />&amp; Live Tracking
            </span>
          </a>
        </div>

        <nav className="flex items-center gap-7 relative" aria-label="Primary">
          {/* Features Dropdown */}
          <div className="relative nav-item">
            <button className="font-mono text-[0.78rem] font-medium text-[#11151c] tracking-[0.05em] bg-transparent border-none cursor-pointer flex items-center gap-1.5 py-2 px-1 hover:opacity-65" onClick={() => toggleDropdownMenu('features')}>
              FEATURES <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {openDropdown === 'features' && (
              <div className="absolute top-[calc(100%+8px)] left-0 min-w-[245px] bg-[#f7f7f2] border border-[#cfcfc6] rounded-[10px] p-1.5 shadow-[0_14px_30px_rgba(0,0,0,0.09)] flex flex-col gap-0.5 z-50">
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('location')}>
                  Live Location Tracking <small className="font-mono text-[0.64rem] text-[#7b818c]">ACTIVE</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('alerts')}>
                  Tamper &amp; Crash Alerts <small className="font-mono text-[0.64rem] text-[#7b818c]">{alerts > 0 ? `${alerts} ALERTS` : 'CLEAR'}</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('unlock')}>
                  Keyless Auto-Unlock <small className="font-mono text-[0.64rem] text-[#7b818c]">{ownerUnlocked ? 'UNLOCKED' : 'LOCKED'}</small>
                </button>
              </div>
            )}
          </div>

          {/* Protection Dropdown */}
          <div className="relative nav-item">
            <button className="font-mono text-[0.78rem] font-medium text-[#11151c] tracking-[0.05em] bg-transparent border-none cursor-pointer flex items-center gap-1.5 py-2 px-1 hover:opacity-65" onClick={() => toggleDropdownMenu('protection')}>
              PROTECTION <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {openDropdown === 'protection' && (
              <div className="absolute top-[calc(100%+8px)] left-0 min-w-[245px] bg-[#f7f7f2] border border-[#cfcfc6] rounded-[10px] p-1.5 shadow-[0_14px_30px_rgba(0,0,0,0.09)] flex flex-col gap-0.5 z-50">
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('killswitch')}>
                  Engine Kill Switch <small className="font-mono text-[0.64rem] text-[#7b818c]">&lt; 10 KM/H</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('battery')}>
                  Backup Battery Health <small className="font-mono text-[0.64rem] text-[#7b818c]">{battery}%</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => openModuleModal('cloud')}>
                  Cloud &amp; SMS Link <small className="font-mono text-[0.64rem] text-[#7b818c]">ONLINE</small>
                </button>
              </div>
            )}
          </div>

          {/* Filter Tiles Dropdown */}
          <div className="relative nav-item">
            <button className="font-mono text-[0.78rem] font-medium text-[#11151c] tracking-[0.05em] bg-transparent border-none cursor-pointer flex items-center gap-1.5 py-2 px-1 hover:opacity-65" onClick={() => toggleDropdownMenu('filter')}>
              FILTER TILES <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {openDropdown === 'filter' && (
              <div className="absolute top-[calc(100%+8px)] left-0 min-w-[245px] bg-[#f7f7f2] border border-[#cfcfc6] rounded-[10px] p-1.5 shadow-[0_14px_30px_rgba(0,0,0,0.09)] flex flex-col gap-0.5 z-50">
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => { setActiveCategory('all'); setOpenDropdown(null); }}>
                  Show All Features <small className="font-mono text-[0.64rem] text-[#7b818c]">6 TILES</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => { setActiveCategory('security'); setOpenDropdown(null); }}>
                  Anti-Theft &amp; Safety <small className="font-mono text-[0.64rem] text-[#7b818c]">3 TILES</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => { setActiveCategory('tracking'); setOpenDropdown(null); }}>
                  Live Location &amp; Link <small className="font-mono text-[0.64rem] text-[#7b818c]">2 TILES</small>
                </button>
                <button className="w-full text-left bg-transparent border-none p-[9px_12px] rounded-[7px] text-[0.8rem] font-medium text-[#11151c] cursor-pointer flex justify-between items-center gap-2.5 hover:bg-[#e6e6de]" onClick={() => { setActiveCategory('power'); setOpenDropdown(null); }}>
                  Engine &amp; Battery <small className="font-mono text-[0.64rem] text-[#7b818c]">2 TILES</small>
                </button>
              </div>
            )}
          </div>
        </nav>

        <div className="flex items-center gap-3">
          {currentUser ? (
            <>
              <span className="font-mono text-[0.74rem] text-[#4e545e] hidden sm:inline">
                {currentUser.email}
              </span>
              <button className="bg-transparent border border-[#96968d] rounded px-3.5 py-2 font-mono text-[0.75rem] font-medium tracking-[0.04em] text-[#11151c] cursor-pointer transition-all duration-200 hover:bg-[#11151c] hover:text-[#f7f7f2] hover:border-[#11151c] inline-flex items-center gap-1.5" onClick={handleLogout}>
                <LogOut className="w-3.5 h-3.5" /> [ LOGOUT ]
              </button>
            </>
          ) : bypassAuth ? (
            <>
              <span className="font-mono text-[0.74rem] text-[#4e545e] hidden md:inline">
                DEMO MODE
              </span>
              <button
                className="bg-[#11151c] text-[#f7f7f2] border border-[#11151c] rounded px-4 py-2 font-mono text-[0.75rem] font-medium tracking-[0.04em] cursor-pointer hover:opacity-90 transition-all inline-flex items-center gap-1.5 shadow-sm"
                onClick={() => setBypassAuth(false)}
              >
                <LogIn className="w-3.5 h-3.5" /> [ OWNER LOGIN ]
              </button>
            </>
          ) : (
            <button className="bg-transparent border border-[#96968d] rounded px-3.5 py-2 font-mono text-[0.75rem] font-medium tracking-[0.04em] text-[#11151c] cursor-pointer transition-all duration-200 hover:bg-[#11151c] hover:text-[#f7f7f2] hover:border-[#11151c] inline-flex items-center gap-1.5" onClick={handleLogout}>
              <LogOut className="w-3.5 h-3.5" /> [ LOGOUT ]
            </button>
          )}
        </div>
      </header>

      {/* ================= DYNAMIC PAGE ROUTING ================= */}
      {currentPage === 'dashboard' && dashboardLayout === 'top-bottom' && (
        <div className={`flex flex-col h-[calc(100vh-66px)] w-full bg-transparent overflow-hidden ${isDraggingPartition ? 'select-none' : ''}`}>
          {/* 2. TOP PANE: LIVE ROUTE MAP & SPEED READOUT */}
          <section
            className={`relative w-full overflow-hidden flex flex-col justify-end p-5 lg:p-[16px_28px_14px] border-b border-[#cfcfc6] shrink-0 transition-all ${isDraggingPartition ? 'pointer-events-none' : ''}`}
            style={{ height: `${mapHeightPct}%`, backgroundColor: currentTheme.bg }}
          >
            {renderMapInner(false)}
          </section>

          {/* Compact Draggable Horizontal Partition */}
          <div
            className="h-2 bg-[#d8ccb8] hover:bg-blue-600 cursor-row-resize transition-colors relative z-30 flex items-center justify-center group shrink-0"
            onMouseDown={() => setIsDraggingPartition(true)}
            title="Drag up or down to resize map and tiles"
          >
            <div className="w-12 h-1 rounded-full bg-[#96968d] group-hover:bg-white transition-colors" />
          </div>

          {/* ================= 2. BOTTOM HALF: COMPACT FEATURE TILES RESPONSIVE GRID ================= */}
          <section className="w-full bg-transparent p-4 lg:p-6 flex-1 overflow-y-auto flex flex-col gap-4">
            <div className="max-w-[1320px] mx-auto w-full flex flex-col gap-5">
              {/* Category Filter Bar */}
              <div className="flex items-center justify-between flex-wrap gap-3 pb-2 border-b border-[#d8ccb8]">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs uppercase text-[#7b818c] mr-2">Filter Tiles:</span>
                  {filterCategories.map((cat) => (
                    <button
                      key={cat.id}
                      onClick={() => setActiveCategory(cat.id)}
                      className={`px-3 py-1.5 rounded-lg font-mono text-[0.75rem] inline-flex items-center gap-1.5 transition-all cursor-pointer border ${activeCategory === cat.id ? 'bg-[#11151c] text-white border-[#11151c] font-bold shadow-sm' : 'bg-white/80 text-[#11151c] border-[#c6c6bc] hover:bg-white'}`}
                    >
                      {cat.smallIcon}
                      <span>{cat.label}</span>
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    className="px-3 py-1.5 rounded-lg font-mono text-[0.75rem] bg-white/80 border border-[#c6c6bc] text-[#11151c] hover:bg-white inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                    onClick={() => openAuthModal('settings')}
                  >
                    <SettingsIcon className="w-3.5 h-3.5" /> Settings
                  </button>
                </div>
              </div>

              {/* Active Filter Pill Banner */}
              {activeCategory !== 'all' && (
                <div className="flex items-center justify-between bg-[#f6f6f1] border border-[#c8c8be] rounded-full p-[6px_16px] font-mono text-[0.75rem] text-[#4e545e] shadow-sm">
                  <span>SHOWING: <strong className="text-[#11151c]">{categoryNames[activeCategory]}</strong> ({filteredCards.length} tiles)</span>
                  <button
                    className="bg-[#11151c] text-[#f7f7f2] border-none rounded-full px-3 py-0.5 font-mono text-[0.68rem] cursor-pointer hover:opacity-80"
                    onClick={() => setActiveCategory('all')}
                  >
                    SHOW ALL ×
                  </button>
                </div>
              )}

              {/* Responsive Grid for Feature Tiles (2 cols on mobile, 3-6 cols on desktop) */}
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {filteredCards.map((card, idx) => renderFeatureCard(card, idx, false))}
              </div>
            </div>
          </section>
        </div>
      )}

      {currentPage === 'dashboard' && dashboardLayout === 'left-right' && (
        <div
          className={`flex flex-col lg:flex-row lg:h-[calc(100vh-66px)] w-full bg-transparent lg:overflow-hidden ${isDragging ? 'select-none' : ''}`}
          style={{ '--map-width': `${mapWidthPct}%` } as React.CSSProperties}
        >
          {/* LEFT PANE: LIVE ROUTE MAP & SPEED READOUT */}
          <section
            className={`relative w-full lg:w-[var(--map-width)] h-[430px] sm:h-[480px] lg:h-full overflow-hidden flex flex-col justify-end p-5 lg:p-7 border-b lg:border-b-0 border-[#cfcfc6] shrink-0 ${isDragging ? 'pointer-events-none' : ''}`}
            style={{ backgroundColor: currentTheme.bg }}
          >
            {renderMapInner(true)}
          </section>

          {/* VERTICAL DRAGGABLE DIVIDER (Desktop) */}
          <div
            className="hidden lg:flex w-2.5 bg-white/20 backdrop-blur-[4px] border-l border-black/10 hover:bg-blue-600/15 cursor-col-resize transition-colors relative z-30 items-center justify-center group shrink-0"
            onMouseDown={() => setIsDragging(true)}
            title="Drag left or right to resize map and feature tiles"
          >
            <div className="w-[3px] h-7 rounded-full bg-[#11151c]/75 group-hover:bg-blue-600 transition-colors" />
          </div>

          {/* RIGHT PANE: VERTICAL ICON RAIL + 2-COLUMN FEATURE TILES GRID */}
          <section className={`flex-1 min-w-0 dotted-canvas flex flex-col sm:flex-row lg:overflow-y-auto ${isDragging ? 'pointer-events-none' : ''}`}>
            {/* Vertical Icon Filter Rail (Adapts horizontally on narrow phones) */}
            <aside
              aria-label="Feature category filters and settings"
              className="flex sm:flex-col items-center justify-center gap-2 sm:gap-4 px-4 py-3 sm:px-0 sm:py-8 sm:w-[64px] shrink-0 border-b sm:border-b-0 border-[#d8ccb8]/70"
            >
              {filterCategories.map((cat) => {
                const isActive = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategory(cat.id)}
                    title={cat.label}
                    aria-label={cat.label}
                    className={`w-10 h-10 rounded-xl grid place-items-center transition-all cursor-pointer ${
                      isActive
                        ? 'bg-[#11151c] text-white shadow-sm'
                        : 'text-[#4e545e] hover:bg-black/8 hover:text-[#11151c]'
                    }`}
                  >
                    {cat.icon}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => openAuthModal('settings')}
                title="Dashboard Preferences & Layout Settings"
                aria-label="Dashboard Preferences & Layout Settings"
                className="w-10 h-10 rounded-xl grid place-items-center transition-all cursor-pointer text-[#4e545e] hover:bg-black/8 hover:text-[#11151c]"
              >
                <SettingsIcon className="w-4 h-4" />
              </button>
            </aside>

            {/* Centered 2-Column Feature Tiles Grid */}
            <div className="flex-1 min-w-0 p-5 sm:p-7 lg:py-8 lg:pr-9 lg:pl-3 flex flex-col justify-center">
              <div className="max-w-[680px] w-full mx-auto flex flex-col gap-4 my-auto">
                {activeCategory !== 'all' && (
                  <div className="flex items-center justify-between bg-[#f6f6f1] border border-[#c8c8be] rounded-full p-[6px_16px] font-mono text-[0.75rem] text-[#4e545e] shadow-sm">
                    <span>SHOWING: <strong className="text-[#11151c]">{categoryNames[activeCategory]}</strong> ({filteredCards.length} tiles)</span>
                    <button
                      className="bg-[#11151c] text-[#f7f7f2] border-none rounded-full px-3 py-0.5 font-mono text-[0.68rem] cursor-pointer hover:opacity-80"
                      onClick={() => setActiveCategory('all')}
                    >
                      SHOW ALL ×
                    </button>
                  </div>
                )}

                <div className={`grid grid-cols-1 sm:grid-cols-2 gap-5 cards-grid ${activeCategory !== 'all' ? 'filtered-view' : ''}`}>
                  {filteredCards.map((card, idx) => renderFeatureCard(card, idx, true))}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ================= 2. RECENT TRIP HISTORY DEDICATED PAGE ================= */}
      {currentPage === 'trips' && (
        <div className="max-w-[1200px] mx-auto p-8">
          <div className="flex items-center justify-between mb-8 pb-4 border-b border-[#cfcfc6]">
            <div>
              <button
                onClick={() => { setCurrentPage('dashboard'); setSelectedTripDate(null); }}
                className="inline-flex items-center gap-2 font-mono text-[0.8rem] text-[#2563eb] mb-2 hover:underline bg-transparent border-none cursor-pointer p-0"
              >
                <ArrowLeft className="w-4 h-4" /> Back to Dashboard
              </button>
              <h1 className="font-space font-bold text-2xl lg:text-3xl text-[#11151c]">Recent Trip History</h1>
              <p className="font-mono text-xs text-[#7b818c]">Hierarchical date-wise organization &amp; interactive playback</p>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-[#7b818c] absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Search trips..."
                  value={tripSearchQuery}
                  onChange={(e) => setTripSearchQuery(e.target.value)}
                  className="pl-9 pr-3 py-2 bg-white border border-[#c6c6bc] rounded-xl text-[0.8rem] outline-none font-sans w-[220px]"
                />
              </div>
              <button
                onClick={() => setUseRealGps(!useRealGps)}
                className={`px-3 py-2 rounded-xl text-[0.8rem] font-sans font-medium border transition-all ${useRealGps ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-white text-[#11151c] border-[#c6c6bc] hover:bg-gray-50'}`}
              >
                🛰️ Real GPS: {useRealGps ? 'ON' : 'OFF'}
              </button>
              <button
                onClick={handleToggleRecording}
                className={`px-3 py-2 rounded-xl text-[0.8rem] font-sans font-medium border transition-all ${isRecordingTrip ? 'bg-red-600 text-white border-red-600 animate-pulse' : 'bg-white text-[#11151c] border-[#c6c6bc] hover:bg-gray-50'}`}
              >
                {isRecordingTrip ? '⏹️ Stop & Save' : '🔴 Record Journey'}
              </button>
            </div>
          </div>

          {selectedTripDate === null ? (
            // Level 1: Date Selection Grouping
            <div>
              <h2 className="font-mono text-xs uppercase tracking-wider text-[#7b818c] mb-4">Level 1 — Recorded Dates</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {Object.entries(
                  tripsList
                    .filter((trip) => {
                      const q = tripSearchQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        trip.title?.toLowerCase().includes(q) ||
                        trip.startLocation?.toLowerCase().includes(q) ||
                        trip.destination?.toLowerCase().includes(q) ||
                        trip.date?.toLowerCase().includes(q)
                      );
                    })
                    .reduce((acc: Record<string, any[]>, trip) => {
                      const d = trip.date || '2026-12-03';
                      if (!acc[d]) acc[d] = [];
                      acc[d].push(trip);
                      return acc;
                    }, {})
                ).map(([date, dateTrips]) => {
                  const totalDist = dateTrips.reduce((sum, t) => sum + parseFloat(t.distance || '0'), 0).toFixed(1);
                  return (
                    <div
                      key={date}
                      onClick={() => setSelectedTripDate(date)}
                      className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm hover:border-blue-600 cursor-pointer transition-all hover:-translate-y-1"
                    >
                      <div className="flex justify-between items-start mb-3">
                        <span className="font-space font-bold text-lg text-[#11151c]">{date}</span>
                        <span className="font-mono text-xs bg-blue-100 text-blue-800 px-2.5 py-1 rounded-full">{dateTrips.length} Trips</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 pt-3 border-t border-[#f0f0e8] font-mono text-xs text-[#4e545e]">
                        <div>Total Distance: <strong className="text-[#11151c]">{totalDist} km</strong></div>
                        <div>Recordings: <strong className="text-[#11151c]">{dateTrips.length} available</strong></div>
                      </div>
                      <div className="mt-4 font-mono text-xs text-blue-600 flex items-center gap-1">
                        View trips for this date →
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            // Level 2: Individual Trip Records for Selected Date
            <div>
              <div className="flex items-center justify-between mb-4">
                <button
                  onClick={() => setSelectedTripDate(null)}
                  className="inline-flex items-center gap-1.5 font-mono text-xs text-[#2563eb] hover:underline bg-transparent border-none cursor-pointer p-0"
                >
                  ← Back to All Dates
                </button>
                <span className="font-mono text-xs uppercase tracking-wider text-[#7b818c]">Showing Trips for {selectedTripDate}</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {tripsList
                  .filter((t) => {
                    if (t.date !== selectedTripDate) return false;
                    const q = tripSearchQuery.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      t.title?.toLowerCase().includes(q) ||
                      t.startLocation?.toLowerCase().includes(q) ||
                      t.destination?.toLowerCase().includes(q)
                    );
                  })
                  .map((trip) => (
                    <div
                      key={trip.id}
                      onClick={() => setSelectedTrip(trip)}
                      className="bg-white border border-[#cfcfc6] rounded-2xl p-5 shadow-sm hover:border-blue-600 cursor-pointer transition-all"
                    >
                      <div className="flex justify-between items-start mb-2">
                        <span className="font-mono text-xs text-[#7b818c]">{trip.startTime} – {trip.endTime}</span>
                        <span className="font-mono text-xs bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">{trip.status}</span>
                      </div>
                      <h3 className="font-space font-bold text-base text-[#11151c] mb-3">{trip.title}</h3>
                      <div className="grid grid-cols-3 gap-2 py-3 border-t border-b border-[#f0f0e8] mb-3 font-mono text-xs">
                        <div>
                          <span className="block text-[#7b818c]">Distance</span>
                          <strong className="text-[#11151c]">{trip.distance}</strong>
                        </div>
                        <div>
                          <span className="block text-[#7b818c]">Max Speed</span>
                          <strong className="text-[#11151c]">{trip.maxSpeed}</strong>
                        </div>
                        <div>
                          <span className="block text-[#7b818c]">Duration</span>
                          <strong className="text-[#11151c]">{trip.duration}</strong>
                        </div>
                      </div>
                      <div className="font-mono text-xs text-blue-600 font-medium">
                        Level 3: Launch Interactive Playback Map →
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= 3. RIDER PROTECTION OVERVIEW DEDICATED PAGE ================= */}
      {currentPage === 'protection' && (
        <div className="max-w-[1200px] mx-auto p-8">
          <div className="flex items-center justify-between mb-8 pb-4 border-b border-[#cfcfc6]">
            <div>
              <button
                onClick={() => setCurrentPage('dashboard')}
                className="inline-flex items-center gap-2 font-mono text-[0.8rem] text-[#2563eb] mb-2 hover:underline bg-transparent border-none cursor-pointer p-0"
              >
                <ArrowLeft className="w-4 h-4" /> Back to Dashboard
              </button>
              <h1 className="font-space font-bold text-2xl lg:text-3xl text-[#11151c]">Rider Protection Overview</h1>
              <p className="font-mono text-xs text-[#7b818c]">Detailed driver behavior score, safety events &amp; performance analytics</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Driver Behaviour Score</span>
              <div className="font-space font-bold text-4xl text-emerald-600 mt-2">96 / 100</div>
              <p className="text-xs text-[#4e545e] mt-1">Excellent defensive riding rating</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Harsh Acceleration</span>
              <div className="font-space font-bold text-4xl text-[#11151c] mt-2">1 Event</div>
              <p className="text-xs text-[#4e545e] mt-1">Within safe threshold (&lt; 0.3g)</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Harsh Braking</span>
              <div className="font-space font-bold text-4xl text-emerald-600 mt-2">0 Events</div>
              <p className="text-xs text-[#4e545e] mt-1">Smooth stopping performance</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Accident Detection</span>
              <div className="font-space font-bold text-4xl text-blue-600 mt-2">Armed</div>
              <p className="text-xs text-[#4e545e] mt-1">0.4G g-force SOS ready</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <h3 className="font-space font-bold text-lg mb-4">Safety Protection Features</h3>
              <div className="flex flex-col gap-4">
                <div className="p-4 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc]">
                  <h4 className="font-space font-bold text-sm mb-1">Safe-Speed Ignition Cutoff</h4>
                  <p className="text-xs text-[#4e545e]">Prevents remote engine shutdown while vehicle speed exceeds 10 km/h, ensuring rider stability.</p>
                </div>
                <div className="p-4 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc]">
                  <h4 className="font-space font-bold text-sm mb-1">Tilt &amp; Tow Motion Sensor</h4>
                  <p className="text-xs text-[#4e545e]">Triggers 110 dB alarm and instant push notification if unauthorized lifting or towing is detected.</p>
                </div>
                <div className="p-4 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc]">
                  <h4 className="font-space font-bold text-sm mb-1">Parking Safe Zone (Geofence)</h4>
                  <p className="text-xs text-[#4e545e]">Maintains a 500m virtual perimeter around parked vehicle with instant boundary violation alerts.</p>
                </div>
              </div>
            </div>

            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <h3 className="font-space font-bold text-lg mb-2">Driving Performance Trend</h3>
                <p className="font-mono text-xs text-[#7b818c] mb-4">Speed smoothness &amp; stability over recent journeys</p>
              </div>
              <div className="h-[220px] w-full bg-[#f9f9f5] rounded-xl border border-[#e5e5dc] flex items-center justify-center p-4">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={[
                    { time: '08:00', speed: 35, stability: 98 },
                    { time: '10:00', speed: 48, stability: 95 },
                    { time: '12:00', speed: 42, stability: 97 },
                    { time: '14:00', speed: 55, stability: 92 },
                    { time: '16:00', speed: 40, stability: 96 }
                  ]}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e5dc" />
                    <XAxis dataKey="time" stroke="#7b818c" fontSize={11} />
                    <YAxis stroke="#7b818c" fontSize={11} />
                    <Tooltip />
                    <Line type="monotone" dataKey="speed" stroke="#2563eb" strokeWidth={2} name="Speed (km/h)" />
                    <Line type="monotone" dataKey="stability" stroke="#10b981" strokeWidth={2} name="Stability Index" />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 4. VEHICLE SECURITY DEDICATED PAGE ================= */}
      {currentPage === 'security' && (
        <VehicleSecuritySection
          activeTab={securityTab}
          onTabChange={setSecurityTab}
          onBackToDashboard={() => setCurrentPage('dashboard')}
          ownerUnlocked={ownerUnlocked}
          onToggleOwnerUnlocked={() => {
            const nextState = !ownerUnlocked;
            setOwnerUnlocked(nextState);
            showToast(nextState ? 'Vehicle unlocked via proximity' : 'Vehicle locked securely');
          }}
          ignitionCutoff={ignitionCutoff}
          onAttemptIgnitionToggle={attemptIgnitionToggle}
          securityState={securityState}
          onUpdateSecurityState={setSecurityState}
          defaultEmail={currentUser?.email || ''}
          showToast={showToast}
        />
      )}

      {/* ================= 5. LIVE MONITORING DEDICATED PAGE ================= */}
      {currentPage === 'live' && (
        <div className="max-w-[1200px] mx-auto p-8">
          <div className="flex items-center justify-between mb-8 pb-4 border-b border-[#cfcfc6]">
            <div>
              <button
                onClick={() => setCurrentPage('dashboard')}
                className="inline-flex items-center gap-2 font-mono text-[0.8rem] text-[#2563eb] mb-2 hover:underline bg-transparent border-none cursor-pointer p-0"
              >
                <ArrowLeft className="w-4 h-4" /> Back to Dashboard
              </button>
              <h1 className="font-space font-bold text-2xl lg:text-3xl text-[#11151c]">Live Monitoring &amp; Telemetry</h1>
              <p className="font-mono text-xs text-[#7b818c]">Real-time GPS tracking, geofencing, SIM800L 2G GPRS link &amp; diagnostics</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">GPS Coordinates</span>
              <div className="font-space font-bold text-base text-[#11151c] mt-2">{lat.toFixed(4)}° N, {lon.toFixed(4)}° E</div>
              <p className="text-xs text-[#4e545e] mt-1">14 Satellites locked</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">GSM Signal (SIM800L)</span>
              <div className="font-space font-bold text-xl text-emerald-600 mt-2">28 / 31 (Strong)</div>
              <p className="text-xs text-[#4e545e] mt-1">2G GPRS Online</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Parking Safe Zone</span>
              <div className="font-space font-bold text-xl text-[#11151c] mt-2">{safeZoneOn ? 'Active (500m)' : 'Off'}</div>
              <p className="text-xs text-[#4e545e] mt-1">Virtual perimeter armed</p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Backup Battery</span>
              <div className="font-space font-bold text-xl text-[#11151c] mt-2">{battery}%</div>
              <p className="text-xs text-[#4e545e] mt-1">Trickle charging active</p>
            </div>
          </div>

          <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
            <h3 className="font-space font-bold text-lg mb-4">Live Hardware Diagnostics</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-5 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc] flex items-center justify-between">
                <div>
                  <h4 className="font-space font-bold text-base">Parking Safe Zone Geofence</h4>
                  <p className="text-xs text-[#4e545e] mt-1">Get instantly notified if vehicle moves outside 500m.</p>
                </div>
                <button
                  onClick={() => {
                    setSafeZoneOn(!safeZoneOn);
                    showToast(!safeZoneOn ? 'Parking Safe Zone enabled (500m)' : 'Safe Zone deactivated');
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-mono font-bold cursor-pointer ${safeZoneOn ? 'bg-[#11151c] text-white' : 'bg-gray-200 text-[#11151c]'}`}
                >
                  {safeZoneOn ? 'Disable Safe Zone' : 'Enable Safe Zone'}
                </button>
              </div>

              <div className="p-5 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc] flex items-center justify-between">
                <div>
                  <h4 className="font-space font-bold text-base">IoT Cloud Ping Test</h4>
                  <p className="text-xs text-[#4e545e] mt-1">Test real-time cellular latency with SIM800L module.</p>
                </div>
                <button
                  onClick={() => {
                    const latenc = Math.floor(Math.random() * 20) + 24;
                    setPingLatency(latenc);
                    showToast(`Cloud Ping successful: ${latenc} ms`);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-mono font-bold bg-[#11151c] text-white cursor-pointer"
                >
                  Run Ping Test
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= INTERACTIVE FEATURE MODAL ================= */}
      {modalConfig.isOpen && (
        <div className="fixed inset-0 z-60 bg-[rgba(17,21,28,0.38)] backdrop-blur-[4px] flex items-center justify-center p-5" onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}>
          <div className={`w-full ${modalConfig.type === 'settings' ? 'max-w-[540px]' : 'max-w-[470px]'} bg-[#f6f6f0] border border-[#c5c5bb] rounded-[20px] shadow-[0_28px_60px_rgba(0,0,0,0.24)] overflow-hidden animate-[pop-in_0.2s_cubic-bezier(0.16,1,0.3,1)]`} onClick={(e) => e.stopPropagation()}>
            <div className="p-[18px_22px] border-b border-[#cfcfc6] flex items-center justify-between">
              <h3 className="font-space text-[1.1rem]">{modalConfig.title}</h3>
              <button
                className="w-[30px] h-[30px] rounded-lg border border-[#cfcfc6] bg-white cursor-pointer text-base text-[#11151c] grid place-items-center hover:bg-black/5"
                onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-[20px_22px_24px] text-[0.88rem] text-[#4e545e] leading-[1.55]">
              {modalConfig.type === 'unlock' ? (
                <div>
                  <p className="text-[#4e545e] mb-3.5">
                    Bluetooth LE proximity authentication &amp; keyless lock management. Automatic proximity unlocking remains hardware-gated until ESP32 BLE verification is active.
                  </p>

                  {/* Honest Hardware Status Banner */}
                  <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong className="block text-[#11151c]">
                        {securityState.keyless.hardwareVerified ? 'Device Authorized' : 'Hardware Integration Pending'}
                      </strong>
                      <span>
                        {securityState.owner
                          ? `Owner: ${securityState.owner.fullName} · ${securityState.devices.length} registered device(s) · Live Auto-Unlock ${securityState.keyless.hardwareVerified ? 'Active' : 'Disabled until ESP32 handshake'}`
                          : 'No vehicle owner registered yet. Complete Owner Setup to configure authorized smartphones.'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 mb-5">
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Door Lock State</label>
                      <strong className="font-space text-base text-[#11151c]">{ownerUnlocked ? 'Unlocked (Manual)' : 'Secured (Locked)'}</strong>
                    </div>
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Proximity Range</label>
                      <strong className="font-space text-base text-[#11151c]">
                        {securityState.keyless.proximityRangeMeters.toFixed(1)} Meters ({securityState.keyless.rssiThresholdDbm} dBm)
                      </strong>
                    </div>
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Primary Smartphone</label>
                      <strong className="font-space text-sm text-[#11151c]">
                        {securityState.devices.find((d) => d.isPrimary)?.name || 'Not Configured'}
                      </strong>
                    </div>
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Auto Walk-Away</label>
                      <strong className="font-space text-base text-[#11151c]">
                        {securityState.keyless.hardwareVerified ? `Enabled (${securityState.keyless.walkAwayDelaySec}s)` : `Pending (${securityState.keyless.walkAwayDelaySec}s)`}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 justify-between items-center">
                    <button
                      type="button"
                      className="bg-white border border-[#cfcfc6] text-[#11151c] rounded-lg px-3 py-2 text-[0.78rem] font-mono cursor-pointer hover:bg-black/5"
                      onClick={() => {
                        setModalConfig({ isOpen: false, type: '', title: '' });
                        setSecurityTab(securityState.owner ? 'bluetooth' : 'owner');
                        setCurrentPage('security');
                      }}
                    >
                      Configure Owner &amp; BLE →
                    </button>

                    <div className="flex gap-2">
                      <button
                        className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                        onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
                      >
                        Close
                      </button>
                      <button
                        className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                        onClick={() => {
                          const nextState = !ownerUnlocked;
                          setOwnerUnlocked(nextState);
                          showToast(nextState ? 'Vehicle unlocked manually' : 'Vehicle locked securely');
                        }}
                      >
                        {ownerUnlocked ? 'Lock Doors Now' : 'Unlock Doors Now'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : modalConfig.type === 'settings' ? (
                <div>
                  <p className="text-[#4e545e] mb-4">Customize your dashboard layout, live map updates, and rider protection preferences.</p>

                  {/* Dashboard Layout Section */}
                  <div className="mb-5">
                    <label className="block font-mono text-[0.7rem] uppercase tracking-wider text-[#7b818c] mb-2.5">
                      Dashboard Layout
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {/* Option 1: Top-Bottom Layout */}
                      <button
                        type="button"
                        onClick={() => {
                          setDashboardLayout('top-bottom');
                          showToast('Switched to Top-Bottom Layout');
                        }}
                        className={`text-left rounded-xl p-3.5 border transition-all cursor-pointer flex flex-col gap-2.5 ${
                          dashboardLayout === 'top-bottom'
                            ? 'bg-white border-[#2563eb] ring-2 ring-[#2563eb]/20 shadow-sm'
                            : 'bg-[#ecece4]/70 border-[#d5d5cc] hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-space font-bold text-[0.9rem] text-[#11151c]">Top-Bottom Layout</span>
                          {dashboardLayout === 'top-bottom' && (
                            <span className="w-5 h-5 rounded-full bg-[#2563eb] text-white grid place-items-center shrink-0">
                              <Check className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        {/* Mini Visual Preview: Map on top, Tiles below */}
                        <div className="w-full h-14 rounded-lg border border-[#cfcfc6] bg-[#f4f0e6] p-1.5 flex flex-col gap-1">
                          <div className="w-full h-5 rounded-sm bg-[#b8cddc] border border-[#9cb7cb]" />
                          <div className="w-full h-0.5 bg-[#d8ccb8]" />
                          <div className="grid grid-cols-3 gap-1 flex-1">
                            <div className="rounded-sm bg-[#597184]" />
                            <div className="rounded-sm bg-[#ca9938]" />
                            <div className="rounded-sm bg-[#943030]" />
                          </div>
                        </div>
                        <span className="text-[0.74rem] text-[#4e545e] leading-snug">
                          Map on top, Feature Tiles below.
                        </span>
                      </button>

                      {/* Option 2: Left-Right Layout */}
                      <button
                        type="button"
                        onClick={() => {
                          setDashboardLayout('left-right');
                          showToast('Switched to Left-Right Layout');
                        }}
                        className={`text-left rounded-xl p-3.5 border transition-all cursor-pointer flex flex-col gap-2.5 ${
                          dashboardLayout === 'left-right'
                            ? 'bg-white border-[#2563eb] ring-2 ring-[#2563eb]/20 shadow-sm'
                            : 'bg-[#ecece4]/70 border-[#d5d5cc] hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-space font-bold text-[0.9rem] text-[#11151c]">Left-Right Layout</span>
                          {dashboardLayout === 'left-right' && (
                            <span className="w-5 h-5 rounded-full bg-[#2563eb] text-white grid place-items-center shrink-0">
                              <Check className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        {/* Mini Visual Preview: Map on left, Tiles on right */}
                        <div className="w-full h-14 rounded-lg border border-[#cfcfc6] bg-[#f4f0e6] p-1.5 flex gap-1">
                          <div className="w-[46%] h-full rounded-sm bg-[#b8cddc] border border-[#9cb7cb]" />
                          <div className="w-0.5 h-full bg-[#d8ccb8]" />
                          <div className="flex-1 grid grid-cols-2 gap-1">
                            <div className="rounded-sm bg-[#597184]" />
                            <div className="rounded-sm bg-[#ca9938]" />
                            <div className="rounded-sm bg-[#943030]" />
                            <div className="rounded-sm bg-[#759a73]" />
                          </div>
                        </div>
                        <span className="text-[0.74rem] text-[#4e545e] leading-snug">
                          Map on the left, Feature Tiles on the right.
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 mb-5">
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Live Map Stream</label>
                      <strong className="font-space text-base text-[#11151c]">{simRunning ? 'Active' : 'Paused'}</strong>
                    </div>
                    <div className="bg-[#ecece4] border border-[#d5d5cc] rounded-[10px] p-3">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">Active Layout</label>
                      <strong className="font-space text-base text-[#11151c]">{dashboardLayout === 'left-right' ? 'Left-Right' : 'Top-Bottom'}</strong>
                    </div>
                  </div>
                  <div className="flex gap-2 justify-end">
                    <button
                      className="bg-transparent border border-[#cfcfc6] text-[#11151c] rounded-lg px-3.5 py-2 text-[0.82rem] cursor-pointer hover:bg-black/5"
                      onClick={() => setModalConfig({ isOpen: false, type: '', title: '' })}
                    >
                      Close
                    </button>
                    <button
                      className="bg-[#11151c] text-white rounded-lg px-4 py-2 text-[0.82rem] font-medium cursor-pointer hover:opacity-90"
                      onClick={() => {
                        setSimRunning(!simRunning);
                        setModalConfig({ isOpen: false, type: '', title: '' });
                        showToast(!simRunning ? 'Live trip tracking resumed' : 'Live trip tracking paused');
                      }}
                    >
                      {simRunning ? 'Pause Live Map' : 'Resume Live Map'}
                    </button>
                  </div>
                </div>
              ) : (
                modalConfig.content
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= TRIP PLAYBACK & ANALYTICS MODAL ================= */}
      {selectedTrip && (
        <TripPlaybackModal trip={selectedTrip} onClose={() => setSelectedTrip(null)} />
      )}

      {/* ================= TOAST FEEDBACK ================= */}
      <div className={`toast ${toastMessage ? 'show' : ''}`} role="status" aria-live="polite">
        <Shield className="w-4 h-4 shrink-0 text-blue-400" />
        <span>{toastMessage}</span>
      </div>
    </div>
  );
}
