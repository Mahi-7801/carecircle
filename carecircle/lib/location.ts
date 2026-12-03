import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Linking, Platform } from 'react-native';

export type LocationPermissionState = 'granted' | 'denied' | 'undetermined';

export interface LocationCoords {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  address?: string | null;
  capturedAt?: number;
}

const PROMPT_KEY_PREFIX = 'cc_loc_first_login_prompted_v1:';
const MAX_LIVE_FIX_AGE_MS = 25_000;

function isValidLiveCoord(lat: unknown, lng: unknown): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) < 0.00001 && Math.abs(lng) < 0.00001) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function formatPlacemarkAddress(place: Partial<Location.LocationGeocodedAddress> | null | undefined): string | null {
  if (!place) return null;
  const streetPart = [place.streetNumber, place.street].filter(Boolean).join(' ').trim();
  const primary =
    place.name && place.name !== place.streetNumber && !/^\d+$/.test(place.name)
      ? place.name
      : streetPart;
  const parts: string[] = [];
  for (const candidate of [primary, place.district, place.subregion, place.city, place.region]) {
    const clean = typeof candidate === 'string' ? candidate.trim() : '';
    if (!clean) continue;
    if (!parts.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      parts.push(clean);
    }
    if (parts.length >= 3) break;
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

export async function reverseGeocodeViaHttp(
  latitude: number,
  longitude: number,
  timeoutMs = 2000
): Promise<string | null> {
  if (!isValidLiveCoord(latitude, longitude)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(String(latitude))}&longitude=${encodeURIComponent(String(longitude))}&localityLanguage=en`,
      { signal: controller.signal, headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      locality?: string;
      city?: string;
      principalSubdivision?: string;
      localityInfo?: { administrative?: { name?: string; order?: number }[] };
    };
    const parts: string[] = [];
    for (const cand of [data.locality, data.city, data.principalSubdivision]) {
      const clean = typeof cand === 'string' ? cand.trim() : '';
      if (clean && !parts.some((p) => p.toLowerCase() === clean.toLowerCase())) {
        parts.push(clean);
      }
      if (parts.length >= 3) break;
    }
    return parts.length > 0 ? parts.join(', ') : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function reverseGeocodeLocationName(
  latitude: number,
  longitude: number,
  timeoutMs = 2200
): Promise<string | null> {
  if (!isValidLiveCoord(latitude, longitude)) return null;
  if (Platform.OS !== 'web') {
    try {
      const res = await Promise.race([
        Location.reverseGeocodeAsync({ latitude, longitude }).catch(() => []),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      if (Array.isArray(res) && res.length > 0) {
        const formatted = formatPlacemarkAddress(res[0]);
        if (formatted) return formatted;
      }
    } catch {
      /* fall through to HTTP reverse geocode */
    }
  }
  return reverseGeocodeViaHttp(latitude, longitude, 1800);
}

export async function shouldPromptLocationForUser(userId: number): Promise<boolean> {
  if (!userId) return false;
  try {
    const [prompted, perm] = await Promise.all([
      AsyncStorage.getItem(`${PROMPT_KEY_PREFIX}${userId}`),
      getLocationPermissionStatus(),
    ]);
    if (perm === 'granted') return false;
    return prompted !== '1';
  } catch {
    return false;
  }
}

export async function markLocationPromptedForUser(userId: number): Promise<void> {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(`${PROMPT_KEY_PREFIX}${userId}`, '1');
  } catch {
    /* ignore storage unavailability */
  }
}

export async function getLocationPermissionStatus(): Promise<LocationPermissionState> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return 'denied';
      const perms = (navigator as unknown as {
        permissions?: { query?: (d: { name: string }) => Promise<{ state: string }> };
      }).permissions;
      if (perms?.query) {
        try {
          const status = await perms.query({ name: 'geolocation' });
          if (status.state === 'granted') return 'granted';
          if (status.state === 'denied') return 'denied';
        } catch {
          /* Safari/some browsers don't support permissions.query('geolocation') */
        }
      }
      return 'undetermined';
    }
    const res = await Location.getForegroundPermissionsAsync();
    if (res.status === 'granted') return 'granted';
    if (res.status === 'denied' && !res.canAskAgain) return 'denied';
    return res.status === 'denied' ? 'denied' : 'undetermined';
  } catch {
    return 'undetermined';
  }
}

export async function requestLocationPermission(): Promise<boolean> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return false;
      return await new Promise<boolean>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          () => resolve(true),
          () => resolve(false),
          { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
        );
      });
    }
    const res = await Location.requestForegroundPermissionsAsync();
    return res.status === 'granted';
  } catch {
    return false;
  }
}

/**
 * Fetch ONLY a fresh real-time GPS location (never falls back to stale/cached lastKnown coordinates).
 * Also resolves a human-readable area/street address when available within a tight bound.
 */
export async function getCurrentLocationFast(timeoutMs = 4500): Promise<LocationCoords | null> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return null;
      const raw = await new Promise<LocationCoords | null>((resolve) => {
        let settled = false;
        const done = (val: LocationCoords | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            if (!isValidLiveCoord(pos.coords.latitude, pos.coords.longitude)) {
              done(null);
              return;
            }
            const addr = await reverseGeocodeViaHttp(pos.coords.latitude, pos.coords.longitude, 1800);
            done({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? null,
              address: addr,
              capturedAt: pos.timestamp || Date.now(),
            });
          },
          () => done(null),
          { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
        );
      });
      return raw;
    }

    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') return null;

    const liveLoc = await new Promise<Location.LocationObject | null>((resolve) => {
      let settled = false;
      let watchSub: Location.LocationSubscription | null = null;

      const finish = (loc: Location.LocationObject | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (watchSub) {
          try {
            watchSub.remove();
          } catch {
            /* ignore */
          }
          watchSub = null;
        }
        resolve(loc);
      };

      const acceptIfFresh = (loc: Location.LocationObject | null | undefined) => {
        if (!loc?.coords) return;
        if (!isValidLiveCoord(loc.coords.latitude, loc.coords.longitude)) return;
        const fixAge = loc.timestamp ? Math.abs(Date.now() - loc.timestamp) : 0;
        if (fixAge > MAX_LIVE_FIX_AGE_MS) return;
        finish(loc);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);

      const accuracy = Location.Accuracy.BestForNavigation ?? Location.Accuracy.High;
      void Location.getCurrentPositionAsync({ accuracy })
        .then((loc) => acceptIfFresh(loc))
        .catch(() => {});

      void Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 400,
          distanceInterval: 0,
        },
        (loc) => acceptIfFresh(loc)
      )
        .then((sub) => {
          if (settled) {
            try {
              sub.remove();
            } catch {
              /* ignore */
            }
            return;
          }
          watchSub = sub;
        })
        .catch(() => {});
    });

    if (!liveLoc?.coords) return null;

    const address = await reverseGeocodeLocationName(
      liveLoc.coords.latitude,
      liveLoc.coords.longitude,
      1400
    );

    return {
      latitude: liveLoc.coords.latitude,
      longitude: liveLoc.coords.longitude,
      accuracy: liveLoc.coords.accuracy ?? null,
      address,
      capturedAt: liveLoc.timestamp || Date.now(),
    };
  } catch {
    return null;
  }
}

/**
 * Stream continuous real-time GPS updates while an emergency SOS remains ACTIVE.
 * Returns a stop/unsubscribe function.
 */
export async function startLiveLocationWatcher(
  onUpdate: (coords: LocationCoords) => void,
  options: { timeIntervalMs?: number; distanceIntervalMeters?: number } = {}
): Promise<() => void> {
  const intervalMs = options.timeIntervalMs ?? 5000;
  const distanceMeters = options.distanceIntervalMeters ?? 8;

  if (Platform.OS === 'web') {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return () => {};
    let lastPushAt = 0;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!isValidLiveCoord(pos.coords.latitude, pos.coords.longitude)) return;
        const now = Date.now();
        if (now - lastPushAt < intervalMs - 500) return;
        lastPushAt = now;
        void reverseGeocodeViaHttp(pos.coords.latitude, pos.coords.longitude, 1600).then((addr) => {
          onUpdate({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy ?? null,
            address: addr,
            capturedAt: pos.timestamp || now,
          });
        });
      },
      () => {},
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    );
    return () => {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        /* ignore */
      }
    };
  }

  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') return () => {};

    let stopped = false;
    let lastEmitMs = 0;
    const sub = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.High,
        timeInterval: intervalMs,
        distanceInterval: distanceMeters,
      },
      async (loc) => {
        if (stopped || !loc?.coords) return;
        if (!isValidLiveCoord(loc.coords.latitude, loc.coords.longitude)) return;
        const fixAge = loc.timestamp ? Math.abs(Date.now() - loc.timestamp) : 0;
        if (fixAge > MAX_LIVE_FIX_AGE_MS) return;
        const now = Date.now();
        if (now - lastEmitMs < intervalMs - 800) return;
        lastEmitMs = now;
        const address = await reverseGeocodeLocationName(
          loc.coords.latitude,
          loc.coords.longitude,
          1200
        );
        if (stopped) return;
        onUpdate({
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
          accuracy: loc.coords.accuracy ?? null,
          address,
          capturedAt: loc.timestamp || now,
        });
      }
    );

    return () => {
      stopped = true;
      try {
        sub.remove();
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => {};
  }
}

export function distanceMetersBetween(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Dynamically build a location-aware Emergency SOS spoken script based on live place/GPS and language.
 */
export function buildDynamicSosVoiceAlert(params: {
  sender: string;
  locationShared: boolean;
  locationAddress?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  message?: string | null;
  lang?: string;
  isLocationUpdate?: boolean;
}): string {
  const sender = params.sender.trim() || 'Family member';
  const addr = params.locationAddress?.trim() || '';
  const hasCoords =
    params.locationShared &&
    params.latitude != null &&
    params.longitude != null &&
    Number.isFinite(params.latitude) &&
    Number.isFinite(params.longitude);
  const coordsSpeech = hasCoords
    ? `${Number(params.latitude).toFixed(4)} latitude, ${Number(params.longitude).toFixed(4)} longitude`
    : '';
  const cleanMsg = params.message?.trim() || '';

  if (params.lang === 'te') {
    if (params.isLocationUpdate) {
      const place = addr || coordsSpeech || 'కొత్త ప్రదేశం';
      return `${sender} యొక్క లైవ్ లొకేషన్ అప్‌డేట్. ఇప్పుడు ${place} వద్ద ఉన్నారు.`;
    }
    if (addr) {
      return `${sender} నుండి అత్యవసర ఎస్ ఓ ఎస్ అలర్ట్! ప్రస్తుతం లైవ్ లొకేషన్ ${addr} వద్ద ఉంది. వెంటనే కేర్ సర్కిల్ లో సహాయం చేయండి.${cleanMsg ? ` ${cleanMsg}` : ''}`;
    }
    if (hasCoords) {
      return `${sender} నుండి అత్యవసర ఎస్ ఓ ఎస్ అలర్ట్! రియల్ టైమ్ జీపీఎస్ లొకేషన్ షేర్ చేయబడింది. వెంటనే మ్యాప్ చూడండి.${cleanMsg ? ` ${cleanMsg}` : ''}`;
    }
    return `${sender} నుండి అత్యవసర ఎస్ ఓ ఎస్ అలర్ట్! లైవ్ లొకేషన్ కోసం చూస్తోంది.${cleanMsg ? ` ${cleanMsg}` : ''}`;
  }

  if (params.isLocationUpdate) {
    const place = addr || coordsSpeech || 'new live position';
    return `Live SOS location update for ${sender}. Currently near ${place}.`;
  }

  if (addr) {
    return `Emergency SOS alert from ${sender}! Live location near ${addr}. Please check CareCircle and help immediately.${cleanMsg ? ` Note: ${cleanMsg}` : ''}`;
  }
  if (hasCoords) {
    return `Emergency SOS alert from ${sender}! Real-time GPS coordinates ${coordsSpeech} shared. Open CareCircle map immediately.${cleanMsg ? ` Note: ${cleanMsg}` : ''}`;
  }
  return `Emergency SOS alert from ${sender}! Obtaining live GPS location.${cleanMsg ? ` ${cleanMsg}` : ''}`;
}

export function formatMapsUrl(latitude: number, longitude: number): string {
  return `https://maps.google.com/?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
}

export async function openLocationInMaps(latitude: number, longitude: number): Promise<void> {
  const url = formatMapsUrl(latitude, longitude);
  try {
    await Linking.openURL(url);
  } catch {
    /* ignore if no maps handler */
  }
}
