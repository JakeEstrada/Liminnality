import {
  Box,
  Button,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import {
  Close as CloseIcon,
  Fullscreen as FullscreenIcon,
  FullscreenExit as FullscreenExitIcon,
} from '@mui/icons-material';
import { useTheme } from '@mui/material/styles';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../utils/axios';
import { lookupCityCenter, milesBetween } from '../../voice/ocCityCenters';
import { subscribeMapCommands, type MapShowCommand, type MapViewId } from '../../voice/mapCommandBus';
import JobDetailModal from '../jobs/JobDetailModal';
import { chartPanelSx } from './dashboardChartPrimitives';

type MapPin = {
  id: string;
  title: string;
  stage: string;
  customerName: string;
  city?: string;
  amount?: number;
  address: string;
  lat: number;
  lng: number;
  group?: 'unscheduled' | 'scheduled' | 'completed' | 'archived' | 'active';
  scheduled?: boolean;
  isArchived?: boolean;
  isDeadEstimate?: boolean;
  isCompletedClosedOut?: boolean;
};

type MapFilters = {
  query: string;
  city: string;
  near: string;
  radiusMiles: number;
  stage: string;
  scheduled: 'any' | 'yes' | 'no';
  minAmount: string;
  maxAmount: string;
  jobIds: string[];
};

const EMPTY_FILTERS: MapFilters = {
  query: '',
  city: '',
  near: '',
  radiusMiles: 10,
  stage: '',
  scheduled: 'any',
  minAmount: '',
  maxAmount: '',
  jobIds: [],
};

const VIEWS: { id: MapViewId; label: string }[] = [
  { id: 'pipeline', label: 'Pipeline' },
  { id: 'current', label: 'On site now' },
  { id: 'week', label: 'This week' },
  { id: 'completed', label: 'Completed' },
  { id: 'archived', label: 'Archived' },
];

const STAGE_LABELS: Record<string, string> = {
  DEPOSIT_PENDING: 'Signed / deposit pending',
  JOB_PREP: 'Job prep',
  TAKEOFF_COMPLETE: 'Fabrication',
  READY_TO_SCHEDULE: 'Ready to schedule',
  SCHEDULED: 'Scheduled',
  IN_PRODUCTION: 'In production',
  INSTALLED: 'Installed',
  FINAL_PAYMENT_CLOSED: 'Final payment closed',
  CONTRACT_SIGNED: 'Contract signed',
};

const PIN_COLORS: Record<string, string> = {
  unscheduled: '#f59e0b',
  scheduled: '#34d399',
  completed: '#34d399',
  archived: '#94a3b8',
  active: '#f59e0b',
};

const CITY_ALIASES: Record<string, string> = {
  'dana pt': 'dana point',
  'sj clemente': 'san clemente',
  's clemente': 'san clemente',
};

function normalizePlace(value: string) {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/\bcalifornia\b|\bca\b/g, ' ')
    .replace(/\bpt\.?\b/g, 'point')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return CITY_ALIASES[cleaned] || cleaned;
}

function placeMatch(hay: string, needle: string) {
  const a = normalizePlace(hay);
  const b = normalizePlace(needle);
  if (!a || !b) return false;
  return a === b || (` ${a} `).includes(` ${b} `);
}

const SCHEDULED_STAGES = new Set([
  'SCHEDULED',
  'IN_PRODUCTION',
  'INSTALLED',
  'FINAL_PAYMENT_CLOSED',
]);

function resolvePinGroup(pin: MapPin) {
  if (pin.group && PIN_COLORS[pin.group]) return pin.group;
  if (pin.isArchived || pin.isDeadEstimate) return 'archived';
  if (pin.isCompletedClosedOut || pin.scheduled || SCHEDULED_STAGES.has(pin.stage)) return 'scheduled';
  return 'unscheduled';
}

function pinIcon(pin: MapPin, featured = false) {
  const color = PIN_COLORS[resolvePinGroup(pin)] || PIN_COLORS.unscheduled;
  const size = featured ? 24 : 18;
  return L.divIcon({
    className: 'paarth-job-pin',
    html: `<span class="paarth-job-pin-dot${featured ? ' is-featured' : ''}" style="display:block;width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,0.25)"></span>`,
    iconSize: featured ? [28, 28] : [22, 22],
    iconAnchor: featured ? [14, 14] : [11, 11],
    popupAnchor: [0, -12],
  });
}

function escapeHtml(value: string) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pinLabel(pin: MapPin) {
  const name = pin.customerName || pin.title || 'Job';
  const city = pin.city ? ` · ${pin.city}` : '';
  return `${name}${city}`;
}

function pinsForView(pins: Record<MapViewId, MapPin[]>, view: MapViewId) {
  const list = pins[view] || [];
  if (view === 'pipeline' || view === 'current' || view === 'week' || view === 'all') {
    return list.filter(
      (pin) =>
        pin.group !== 'archived' &&
        !pin.isArchived &&
        !pin.isDeadEstimate &&
        !pin.isCompletedClosedOut &&
        pin.stage !== 'FINAL_PAYMENT_CLOSED',
    );
  }
  if (view === 'completed') {
    return list.filter((pin) => !pin.isDeadEstimate && Boolean(pin.isCompletedClosedOut));
  }
  return list;
}

function pinMatches(pin: MapPin, filters: MapFilters) {
  const query = filters.query.trim().toLowerCase();
  if (query) {
    const hay = `${pin.title} ${pin.customerName} ${pin.city} ${pin.address}`.toLowerCase();
    if (!hay.includes(query)) return false;
  }
  if (filters.near) {
    const center = lookupCityCenter(filters.near);
    const radius = filters.radiusMiles > 0 ? filters.radiusMiles : 10;
    if (center) {
      const miles = milesBetween(pin.lat, pin.lng, center.lat, center.lng);
      if (miles > radius) return false;
    } else if (!placeMatch(`${pin.city || ''} ${pin.address || ''}`, filters.near)) {
      return false;
    }
  } else if (filters.city && !placeMatch(`${pin.city || ''} ${pin.address || ''}`, filters.city)) {
    return false;
  }
  if (filters.stage && pin.stage !== filters.stage) return false;
  if (filters.scheduled === 'yes' && !pin.scheduled) return false;
  if (filters.scheduled === 'no' && pin.scheduled) return false;
  const amount = Number(pin.amount) || 0;
  const min = Number(filters.minAmount);
  const max = Number(filters.maxAmount);
  if (Number.isFinite(min) && filters.minAmount !== '' && amount < min) return false;
  if (Number.isFinite(max) && filters.maxAmount !== '' && amount > max) return false;
  if (filters.jobIds.length && !filters.jobIds.includes(pin.id)) return false;
  return true;
}

const OC_CENTER: L.LatLngExpression = [33.67, -117.78];
const OC_BOUNDS = L.latLngBounds([33.28, -118.26], [34.04, -117.32]);

type VanTrailPoint = {
  latitude: number;
  longitude: number;
  timestamp: string;
  readingId?: string | null;
};

type VanFix = {
  deviceId: string;
  label: string;
  latitude: number;
  longitude: number;
  speedKmh: number | null;
  altitudeM: number | null;
  satellites: number | null;
  rpm?: number | null;
  coolantC?: number | null;
  engineLoadPct?: number | null;
  throttlePct?: number | null;
  fuelLevelPct?: number | null;
  intakeC?: number | null;
  oilC?: number | null;
  fuelRateLph?: number | null;
  batteryV?: number | null;
  troubleCodes?: string | null;
  readingId?: string | null;
  timestamp: string;
  receivedAt?: string | null;
  trail?: VanTrailPoint[];
};

const VAN_ONLINE_SECONDS = 60;

function vanAgeSeconds(timestamp: string, nowMs = Date.now()) {
  const recorded = Date.parse(timestamp);
  if (!Number.isFinite(recorded)) return null;
  return Math.max(0, Math.round((nowMs - recorded) / 1000));
}

function formatAge(seconds: number | null) {
  if (seconds == null) return '';
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

function vanContactTime(van: VanFix) {
  return van.receivedAt || van.timestamp;
}

function vanIsOnline(van: VanFix, nowMs: number) {
  const age = vanAgeSeconds(vanContactTime(van), nowMs);
  return age != null && age <= VAN_ONLINE_SECONDS;
}

function chooseDisplayedVan(previous: VanFix | undefined, incoming: VanFix): VanFix {
  if (!previous) return incoming;
  const previousMs = Date.parse(previous.timestamp);
  const incomingMs = Date.parse(incoming.timestamp);
  if (!Number.isFinite(previousMs) || !Number.isFinite(incomingMs)) return incoming;
  const previousId = previous.readingId || '';
  const incomingId = incoming.readingId || '';
  const incomingWins =
    incomingMs > previousMs || (incomingMs === previousMs && incomingId > previousId);
  if (incomingWins) return incoming;
  return {
    ...previous,
    receivedAt: incoming.receivedAt || previous.receivedAt,
    trail: incoming.trail && incoming.trail.length ? incoming.trail : previous.trail,
  };
}

function vanIcon() {
  return L.divIcon({
    className: 'paarth-van-pin',
    html: '<img src="/van-icon.svg?v=2" width="36" height="20" alt="" style="display:block;" />',
    iconSize: [36, 20],
    iconAnchor: [18, 10],
    tooltipAnchor: [0, -12],
  });
}

function formatUtcClock(timestamp: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '--';
  return `${date.toISOString().slice(11, 19)} UTC`;
}

function engineLines(van: VanFix) {
  const lines: string[] = [];
  const keep = (item: string | null): item is string => item != null;
  const motion = [
    van.rpm == null ? null : `${van.rpm} rpm`,
    van.engineLoadPct == null ? null : `${van.engineLoadPct}% load`,
    van.throttlePct == null ? null : `${van.throttlePct}% throttle`,
  ].filter(keep);
  if (motion.length) lines.push(motion.join(' · '));
  const heat = [
    van.coolantC == null ? null : `${van.coolantC}°C coolant`,
    van.oilC == null ? null : `${van.oilC}°C oil`,
    van.intakeC == null ? null : `${van.intakeC}°C intake`,
  ].filter(keep);
  if (heat.length) lines.push(heat.join(' · '));
  const fuel = [
    van.fuelLevelPct == null ? null : `${van.fuelLevelPct}% fuel`,
    van.fuelRateLph == null ? null : `${van.fuelRateLph} L/h`,
    van.batteryV == null ? null : `${Number(van.batteryV).toFixed(1)} V`,
  ].filter(keep);
  if (fuel.length) lines.push(fuel.join(' · '));
  if (van.troubleCodes) lines.push(`Codes ${van.troubleCodes.replace(/,/g, ', ')}`);
  return lines;
}

function vanLabel(van: VanFix) {
  const speed = van.speedKmh == null ? '--' : `${van.speedKmh} km/h`;
  const age = vanAgeSeconds(van.timestamp);
  const ageText = formatAge(age);
  const sats = van.satellites == null ? '' : `${van.satellites} sats`;
  return [van.label || 'Sprinter', speed, sats, ageText].filter(Boolean).join(' · ');
}

function fitPins(map: L.Map, pins: MapPin[], vans: VanFix[] = []) {
  const bounds = L.latLngBounds([]);
  pins.forEach((pin) => bounds.extend([pin.lat, pin.lng]));
  vans.forEach((van) => bounds.extend([van.latitude, van.longitude]));
  if (!bounds.isValid()) {
    map.setView(OC_CENTER, 10);
    return;
  }
  const maxZoom = pins.length <= 2 ? 13 : pins.length <= 6 ? 12 : 11;
  map.fitBounds(bounds, {
    padding: [90, 90],
    maxZoom,
    animate: true,
  });
}

function addBasemap(map: L.Map) {
  const mapbox = String(import.meta.env.VITE_MAPBOX_ACCESS_TOKEN || '').trim();
  if (mapbox) {
    L.tileLayer(
      `https://api.mapbox.com/styles/v1/mapbox/satellite-streets-v12/tiles/{z}/{x}/{y}?access_token=${mapbox}`,
      {
        tileSize: 512,
        zoomOffset: -1,
        maxZoom: 18,
        attribution: '&copy; Mapbox &copy; OpenStreetMap',
      },
    ).addTo(map);
    return;
  }

  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 18,
    attribution: 'Tiles &copy; Esri',
  }).addTo(map);
  L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Reference_Overlay/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 18, pane: 'overlayPane' },
  ).addTo(map);
}

export default function OrangeCountyJobMap({
  hideSensitive = false,
  kiosk = false,
}: {
  hideSensitive?: boolean;
  kiosk?: boolean;
} = {}) {
  const theme = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<{ map: L.Map; markers: L.LayerGroup } | null>(null);
  const markerByIdRef = useRef<Map<string, { marker: L.Marker; pin: MapPin }>>(new Map());
  const [view, setView] = useState<MapViewId>('pipeline');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<MapFilters>(EMPTY_FILTERS);
  const [featuredJobId, setFeaturedJobId] = useState<string | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [openJobId, setOpenJobId] = useState<string | null>(null);
  const [vans, setVans] = useState<VanFix[]>([]);
  const [clock, setClock] = useState(() => Date.now());
  const vansRef = useRef<VanFix[]>([]);
  const vanLayerRef = useRef<L.LayerGroup | null>(null);
  const vanMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const vanTrailsRef = useRef<Map<string, L.Polyline>>(new Map());
  const didFitVan = useRef(false);
  vansRef.current = vans;
  const [pins, setPins] = useState<Record<MapViewId, MapPin[]>>({
    all: [],
    pipeline: [],
    current: [],
    week: [],
    completed: [],
    archived: [],
  });

  useEffect(() => {
    let cancelled = false;
    void api
      .get('/jobs/map-pins')
      .then((response) => {
        if (cancelled) return;
        setPins({
          all: response.data?.all || [],
          pipeline: response.data?.pipeline || [],
          current: response.data?.current || [],
          week: response.data?.week || [],
          completed: response.data?.completed || [],
          archived: response.data?.archived || [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setPins({ all: [], pipeline: [], current: [], week: [], completed: [], archived: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void api
        .get('/telemetry')
        .then((response) => {
          if (cancelled) return;
          const rows = Array.isArray(response.data?.vehicles) ? response.data.vehicles : [];
          setVans((current) => {
            const previous = new Map(current.map((van) => [van.deviceId, van]));
            return rows
              .filter((row: VanFix) => Number.isFinite(row.latitude) && Number.isFinite(row.longitude))
              .map((row: VanFix) => chooseDisplayedVan(previous.get(row.deviceId), row));
          });
        })
        .catch(() => {
          /* keep the last van if a refresh fails */
        });
    };
    load();
    const timer = window.setInterval(load, 5000);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(clockTimer);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || mapRef.current) return;

    const map = L.map(host, {
      center: OC_CENTER,
      zoom: 10,
      minZoom: 8,
      maxZoom: 18,
      maxBounds: OC_BOUNDS.pad(0.18),
      scrollWheelZoom: true,
      attributionControl: true,
    });
    addBasemap(map);
    const markers = L.layerGroup().addTo(map);
    mapRef.current = { map, markers };
    setMapReady(true);
    window.setTimeout(() => map.invalidateSize(), 80);

    return () => {
      map.remove();
      mapRef.current = null;
      vanLayerRef.current = null;
      vanMarkersRef.current.clear();
      setMapReady(false);
    };
  }, []);

  useEffect(() => {
    const ctx = mapRef.current;
    if (!ctx) return undefined;
    const timer = window.setTimeout(() => ctx.map.invalidateSize(), 200);
    return () => window.clearTimeout(timer);
  }, [fullScreen, kiosk, filtersOpen]);

  const viewPins = useMemo(() => pinsForView(pins, view), [pins, view]);
  const visiblePins = useMemo(() => viewPins.filter((pin) => pinMatches(pin, filters)), [filters, viewPins]);
  const cities = useMemo(() => {
    const unique = new Set(
      viewPins.map((pin) => String(pin.city || '').trim()).filter(Boolean),
    );
    return [...unique].sort((a, b) => a.localeCompare(b));
  }, [viewPins]);
  const stages = useMemo(() => {
    const unique = new Set(viewPins.map((pin) => pin.stage).filter(Boolean));
    return [...unique].sort((a, b) =>
      (STAGE_LABELS[a] || a).localeCompare(STAGE_LABELS[b] || b),
    );
  }, [viewPins]);
  const filtersActive =
    Boolean(filters.query.trim()) ||
    Boolean(filters.city) ||
    Boolean(filters.near) ||
    Boolean(filters.stage) ||
    filters.scheduled !== 'any' ||
    filters.minAmount !== '' ||
    filters.maxAmount !== '' ||
    filters.jobIds.length > 0;

  useEffect(() => {
    return subscribeMapCommands({
      show: (command: MapShowCommand) => {
        setFullScreen(true);
        setFiltersOpen(command.openFilters !== false);
        setView(command.view && command.view !== 'all' ? command.view : 'pipeline');
        setFilters({
          query: command.query || '',
          city: command.near ? '' : command.city || '',
          near: command.near || '',
          radiusMiles: command.radiusMiles && command.radiusMiles > 0 ? command.radiusMiles : 10,
          stage: command.stage || '',
          scheduled: command.scheduled || 'any',
          minAmount: command.minAmount != null ? String(command.minAmount) : '',
          maxAmount: command.maxAmount != null ? String(command.maxAmount) : '',
          jobIds: command.jobIds || [],
        });
        setFeaturedJobId(null);
      },
      highlight: (command) => {
        setFeaturedJobId(command.jobId || null);
      },
      reset: () => {
        setView('pipeline');
        setFilters(EMPTY_FILTERS);
        setFeaturedJobId(null);
      },
    });
  }, []);

  useEffect(() => {
    const ctx = mapRef.current;
    if (!ctx || !mapReady) return;
    ctx.markers.clearLayers();
    markerByIdRef.current.clear();
    visiblePins.forEach((pin) => {
      const marker = L.marker([pin.lat, pin.lng], {
        icon: pinIcon(pin, false),
        keyboard: true,
      });
      marker.bindTooltip(escapeHtml(pinLabel(pin)), {
        direction: 'top',
        offset: [0, -12],
        opacity: 1,
        sticky: true,
        className: 'paarth-job-tooltip',
      });
      marker.on('click', (event) => {
        L.DomEvent.stopPropagation(event);
        setOpenJobId(pin.id);
      });
      marker.addTo(ctx.markers);
      markerByIdRef.current.set(pin.id, { marker, pin });
    });
    window.setTimeout(() => {
      ctx.map.invalidateSize();
      fitPins(
        ctx.map,
        visiblePins,
        vansRef.current.filter((van) => vanIsOnline(van, Date.now())),
      );
      markerByIdRef.current.forEach(({ marker, pin }) => {
        marker.setIcon(pinIcon(pin, false));
      });
    }, 40);
  }, [visiblePins, mapReady]);

  useEffect(() => {
    const ctx = mapRef.current;
    if (!ctx || !mapReady) return;
    if (!vanLayerRef.current) vanLayerRef.current = L.layerGroup().addTo(ctx.map);
    const seen = new Set<string>();
    vans.forEach((van) => {
      if (!vanIsOnline(van, clock)) return;
      seen.add(van.deviceId);
      let marker = vanMarkersRef.current.get(van.deviceId);
      if (!marker) {
        marker = L.marker([van.latitude, van.longitude], {
          icon: vanIcon(),
          keyboard: true,
          zIndexOffset: 1000,
        });
        marker.addTo(vanLayerRef.current as L.LayerGroup);
        vanMarkersRef.current.set(van.deviceId, marker);
      } else {
        marker.setLatLng([van.latitude, van.longitude]);
        marker.setIcon(vanIcon());
      }
      const trail = (van.trail || []).filter(
        (point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude),
      );
      let line = vanTrailsRef.current.get(van.deviceId);
      if (trail.length >= 2) {
        const latlngs = trail.map((point) => [point.latitude, point.longitude] as L.LatLngExpression);
        if (!line) {
          line = L.polyline(latlngs, { color: '#f8fafc', weight: 3, opacity: 0.85 });
          line.addTo(vanLayerRef.current as L.LayerGroup);
          vanTrailsRef.current.set(van.deviceId, line);
        } else {
          line.setLatLngs(latlngs);
        }
      } else if (line) {
        line.remove();
        vanTrailsRef.current.delete(van.deviceId);
      }
      marker.unbindTooltip();
      marker.bindTooltip(escapeHtml(vanLabel(van)), {
        direction: 'top',
        offset: [0, -12],
        opacity: 1,
        sticky: true,
        className: 'paarth-job-tooltip',
      });
    });
    vanMarkersRef.current.forEach((marker, id) => {
      if (seen.has(id)) return;
      marker.remove();
      vanMarkersRef.current.delete(id);
      const line = vanTrailsRef.current.get(id);
      if (line) {
        line.remove();
        vanTrailsRef.current.delete(id);
      }
    });
    const online = vans.filter((van) => vanIsOnline(van, clock));
    if (!didFitVan.current && online.length) {
      didFitVan.current = true;
      fitPins(ctx.map, visiblePins, online);
    }
  }, [vans, mapReady, visiblePins, clock]);

  useEffect(() => {
    const ctx = mapRef.current;
    if (!ctx) return;
    markerByIdRef.current.forEach(({ marker, pin }, id) => {
      const featured = id === featuredJobId;
      marker.setIcon(pinIcon(pin, featured));
      marker.setZIndexOffset(featured ? 800 : 0);
      marker.unbindTooltip();
      marker.bindTooltip(escapeHtml(pinLabel(pin)), {
        direction: 'top',
        offset: [0, -12],
        opacity: 1,
        sticky: !featured,
        permanent: featured,
        className: featured ? 'paarth-job-tooltip is-featured' : 'paarth-job-tooltip',
      });
      if (featured) {
        marker.openTooltip();
        const currentZoom = ctx.map.getZoom();
        ctx.map.flyTo(marker.getLatLng(), Math.min(13, Math.max(currentZoom, 12)), {
          duration: 0.4,
        });
      } else {
        marker.closeTooltip();
      }
    });
  }, [featuredJobId, visiblePins]);

  const handleJobUpdate = useCallback(async (jobId: string, updates: Record<string, unknown>) => {
    await api.patch(`/jobs/${jobId}`, updates);
  }, []);

  const closeJob = useCallback(() => {
    setOpenJobId(null);
  }, []);

  useEffect(() => {
    if (!fullScreen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreen]);

  const fieldSx = { minWidth: { xs: '100%', sm: 140 }, flex: { sm: '0 0 auto' } };
  const liveVan = [...vans]
    .filter((van) => vanIsOnline(van, clock))
    .sort((a, b) => {
      const delta = Date.parse(b.timestamp) - Date.parse(a.timestamp);
      if (delta) return delta;
      return String(b.readingId || '').localeCompare(String(a.readingId || ''));
    })[0];
  const readout = fullScreen ? liveVan : null;
  const readoutEngine = readout ? engineLines(readout) : [];

  return (
    <Paper
      id="orange-county-job-map"
      elevation={0}
      sx={{
        ...chartPanelSx(theme),
        display: { xs: kiosk || fullScreen ? 'flex' : 'none', md: 'flex' },
        ...(fullScreen
          ? {
              position: 'fixed',
              inset: 0,
              zIndex: 1400,
              borderRadius: 0,
              width: '100vw',
              height: '100vh',
              minHeight: '100vh',
              m: 0,
            }
          : {
              minHeight: kiosk ? 0 : { md: 720 },
              height: kiosk ? '100%' : 'auto',
              flex: kiosk ? 1 : undefined,
            }),
      }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, mb: 1.5, flexShrink: 0 }}>
        <FormControl size="small" sx={{ minWidth: 168 }}>
          <Select
            value={view}
            onChange={(event) => {
              setView(event.target.value as MapViewId);
              setFilters((current) => ({ ...current, jobIds: [] }));
            }}
            sx={{ textTransform: 'none' }}
          >
            {VIEWS.map((item) => (
              <MenuItem key={item.id} value={item.id}>
                {item.label}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <Button
          size="small"
          variant={filtersOpen || filtersActive ? 'contained' : 'outlined'}
          onClick={() => setFiltersOpen((open) => !open)}
          sx={{ textTransform: 'none', minWidth: 0, ml: 'auto' }}
        >
          Filters
        </Button>
        <IconButton
          size="small"
          aria-label={fullScreen ? 'Exit full screen' : 'Full screen map'}
          onClick={() => setFullScreen((open) => !open)}
        >
          {fullScreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
        </IconButton>
        {fullScreen ? (
          <IconButton size="small" aria-label="Close full screen map" onClick={() => setFullScreen(false)}>
            <CloseIcon />
          </IconButton>
        ) : null}
      </Box>
      {filtersOpen ? (
        <Box
          sx={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 1,
            mb: 1.5,
            flexShrink: 0,
          }}
        >
          <TextField
            size="small"
            label="Name"
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value, jobIds: [] }))}
            sx={{ minWidth: { xs: '100%', sm: 180 }, flex: 1 }}
          />
          <FormControl size="small" sx={fieldSx}>
            <InputLabel>City</InputLabel>
            <Select
              label="City"
              value={filters.city}
              onChange={(event) => {
                const city = String(event.target.value);
                if (!city) setView('pipeline');
                setFilters((current) => ({ ...current, city, near: '', jobIds: [] }));
              }}
            >
              <MenuItem value="">All cities</MenuItem>
              {cities.map((city) => (
                <MenuItem key={city} value={city}>
                  {city}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl size="small" sx={fieldSx}>
            <InputLabel>Stage</InputLabel>
            <Select
              label="Stage"
              value={filters.stage}
              onChange={(event) => setFilters((current) => ({ ...current, stage: String(event.target.value), jobIds: [] }))}
            >
              <MenuItem value="">All stages</MenuItem>
              {stages.map((stage) => (
                <MenuItem key={stage} value={stage}>
                  {STAGE_LABELS[stage] || stage}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl size="small" sx={fieldSx}>
            <InputLabel>Scheduled</InputLabel>
            <Select
              label="Scheduled"
              value={filters.scheduled}
              onChange={(event) =>
                setFilters((current) => ({
                  ...current,
                  scheduled: event.target.value as MapFilters['scheduled'],
                  jobIds: [],
                }))
              }
            >
              <MenuItem value="any">Any</MenuItem>
              <MenuItem value="yes">Scheduled</MenuItem>
              <MenuItem value="no">Not scheduled</MenuItem>
            </Select>
          </FormControl>
          {hideSensitive ? null : (
            <>
              <TextField
                size="small"
                label="Min $"
                type="number"
                value={filters.minAmount}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, minAmount: event.target.value, jobIds: [] }))
                }
                sx={{ width: 110 }}
              />
              <TextField
                size="small"
                label="Max $"
                type="number"
                value={filters.maxAmount}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, maxAmount: event.target.value, jobIds: [] }))
                }
                sx={{ width: 110 }}
              />
            </>
          )}
          {filtersActive ? (
            <Button
              size="small"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                setFeaturedJobId(null);
              }}
              sx={{ textTransform: 'none' }}
            >
              Clear
            </Button>
          ) : null}
        </Box>
      ) : null}
      <Box
        sx={{
          position: 'relative',
          flex: 1,
          minHeight: fullScreen ? 0 : kiosk ? 0 : 620,
          borderRadius: 2,
          overflow: 'hidden',
          '& .leaflet-container': {
            height: '100%',
            width: '100%',
            background: '#0b1c24',
            fontFamily: 'inherit',
          },
          '& .paarth-job-pin': { background: 'none', border: 0, cursor: 'pointer' },
          '& .paarth-job-pin-dot': {
            display: 'block',
            width: 18,
            height: 18,
            borderRadius: '50%',
            border: '2px solid #fff',
            boxShadow: '0 0 0 1px rgba(0,0,0,0.25)',
          },
          '& .paarth-job-pin-dot.is-featured': {
            width: 24,
            height: 24,
            boxShadow: '0 0 0 4px rgba(56, 189, 248, 0.9), 0 0 18px 6px rgba(14, 165, 233, 0.55)',
            animation: 'paarth-pin-pulse 0.9s ease-in-out infinite',
          },
          '@keyframes paarth-pin-pulse': {
            '0%': { transform: 'scale(1)' },
            '50%': { transform: 'scale(1.18)' },
            '100%': { transform: 'scale(1)' },
          },
          '& .paarth-job-tooltip': {
            background: theme.palette.background.paper,
            color: theme.palette.text.primary,
            border: 'none',
            borderRadius: 8,
            boxShadow:
              theme.palette.mode === 'dark'
                ? '0 8px 24px rgba(0,0,0,0.45)'
                : '0 8px 24px rgba(15, 23, 42, 0.18)',
            fontWeight: 700,
            fontSize: 13,
            padding: '6px 10px',
          },
          '& .paarth-job-tooltip.is-featured': {
            outline: '2px solid #38bdf8',
          },
          '& .paarth-job-tooltip.leaflet-tooltip-top::before': {
            borderTopColor: theme.palette.background.paper,
          },
        }}
      >
        <Box ref={hostRef} sx={{ position: 'absolute', inset: 0 }} />
        {readout ? (
          <Box
            sx={{
              position: 'absolute',
              left: 24,
              bottom: 24,
              zIndex: 500,
              minWidth: 440,
              maxWidth: 720,
              px: 3,
              py: 2.5,
              borderRadius: 3,
              color: 'common.white',
              background: '#0f1419',
              border: '1px solid #3a3f46',
              pointerEvents: 'none',
            }}
          >
            <Typography sx={{ fontSize: 28, fontWeight: 700, lineHeight: 1.25 }}>
              {readout.label || 'Sprinter'}
            </Typography>
            <Typography sx={{ mt: 1, fontSize: 28, lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
              {readout.latitude.toFixed(6)}, {readout.longitude.toFixed(6)}
            </Typography>
            <Typography sx={{ mt: 0.5, fontSize: 28, lineHeight: 1.3 }}>
              {readout.speedKmh == null ? '--' : `${readout.speedKmh} km/h`}
              {' · '}
              {readout.altitudeM == null ? '--' : `${readout.altitudeM} m`}
              {' · '}
              {readout.satellites == null ? '--' : `${readout.satellites} sats`}
            </Typography>
            <Typography sx={{ display: 'block', mt: 0.5, fontSize: 24, lineHeight: 1.3 }}>
              GPS location as of {formatUtcClock(readout.timestamp)}
              {formatAge(vanAgeSeconds(readout.timestamp, clock))
                ? ` · ${formatAge(vanAgeSeconds(readout.timestamp, clock))}`
                : ''}
            </Typography>
            {readout.receivedAt ? (
              <Typography sx={{ display: 'block', mt: 0.5, fontSize: 24, lineHeight: 1.3 }}>
                Last contact {formatUtcClock(readout.receivedAt)}
                {formatAge(vanAgeSeconds(readout.receivedAt, clock))
                  ? ` · ${formatAge(vanAgeSeconds(readout.receivedAt, clock))}`
                  : ''}
              </Typography>
            ) : null}
            {readoutEngine.map((line) => (
              <Typography key={line} sx={{ mt: 0.5, fontSize: 28, lineHeight: 1.3 }}>
                {line}
              </Typography>
            ))}
          </Box>
        ) : null}
        {!visiblePins.length ? (
          <Typography
            variant="body2"
            color="common.white"
            sx={{
              position: 'absolute',
              left: 16,
              bottom: readout ? 236 + (readout.receivedAt ? 36 : 0) + readoutEngine.length * 44 : 16,
              maxWidth: 360,
              zIndex: 500,
              textShadow: '0 1px 4px rgba(0,0,0,0.7)',
            }}
          >
            {filtersActive
              ? 'No mapped jobs match these filters.'
              : 'Jobs show up here after their street address is converted to a map point.'}
          </Typography>
        ) : null}
      </Box>
      <JobDetailModal
        jobId={openJobId}
        open={Boolean(openJobId)}
        onClose={closeJob}
        onJobUpdate={handleJobUpdate}
        onJobDelete={closeJob}
        onJobArchive={closeJob}
        hideSensitive={hideSensitive}
        shopDisplayMode={kiosk}
      />
    </Paper>
  );
}
