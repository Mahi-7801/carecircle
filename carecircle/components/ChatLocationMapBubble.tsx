import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import React, { useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { colors } from '../lib/theme';
import { T } from './ui';

export interface ParsedSosLocation {
  latitude: number;
  longitude: number;
  mapsUrl: string;
  address: string | null;
  cleanText: string;
}

const TILE_SIZE = 256;
const MAP_HEIGHT = 166;
const DEFAULT_ZOOM = 16;

const MAPS_URL_REGEX =
  /https?:\/\/(?:maps\.google\.com\/\?q=|www\.google\.com\/maps\?(?:[^&\s]*&)*q=)([-+]?\d+(?:\.\d+)?),([-+]?\d+(?:\.\d+)?)/i;

export function extractSosLocationFromText(rawText?: string | null): ParsedSosLocation | null {
  if (!rawText) return null;
  const match = rawText.match(MAPS_URL_REGEX);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  let extractedAddress: string | null = null;
  const keptLines: string[] = [];

  for (const line of rawText.split(/\r?\n/)) {
    const lineMatch = line.match(MAPS_URL_REGEX);
    if (lineMatch) {
      const prefix = line
        .slice(0, lineMatch.index ?? line.length)
        .replace(/📍/g, '')
        .replace(/live location\s*:/gi, '')
        .replace(/location\s*:/gi, '')
        .replace(/[·\-:\s]+$/g, '')
        .replace(/^[·\-:\s]+/g, '')
        .trim();
      if (prefix && !extractedAddress) {
        extractedAddress = prefix;
      }
      continue;
    }
    if (line.trim()) keptLines.push(line);
  }

  return {
    latitude: lat,
    longitude: lng,
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`,
    address: extractedAddress,
    cleanText: keptLines.join('\n').trim(),
  };
}

function latLngToTileInfo(lat: number, lng: number, zoom: number) {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const xFloat = ((lng + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const centerX = Math.floor(xFloat);
  const centerY = Math.floor(yFloat);
  const fracPxX = (xFloat - centerX) * TILE_SIZE;
  const fracPxY = (yFloat - centerY) * TILE_SIZE;

  return { centerX, centerY, fracPxX, fracPxY, n };
}

function MapTileImg({ z, x, y, top, left }: { z: number; x: number; y: number; top: number; left: number }) {
  const [providerIdx, setProviderIdx] = useState(0);
  const wrappedX = ((x % (2 ** z)) + 2 ** z) % (2 ** z);
  const maxY = 2 ** z - 1;
  if (y < 0 || y > maxY || providerIdx >= 2) return null;

  const uri =
    providerIdx === 0
      ? `https://basemaps.cartocdn.com/rastertiles/voyager/${z}/${wrappedX}/${y}.png`
      : `https://tile.openstreetmap.org/${z}/${wrappedX}/${y}.png`;

  return (
    <ExpoImage
      source={{ uri }}
      style={{
        position: 'absolute',
        top,
        left,
        width: TILE_SIZE,
        height: TILE_SIZE,
      }}
      contentFit="cover"
      onError={() => setProviderIdx((i) => i + 1)}
    />
  );
}

export function ChatLocationMapBubble({
  latitude,
  longitude,
  address,
  mapsUrl,
  mine,
}: {
  latitude: number;
  longitude: number;
  address?: string | null;
  mapsUrl: string;
  mine?: boolean;
}) {
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [boxWidth, setBoxWidth] = useState(244);

  const { centerX, centerY, fracPxX, fracPxY } = useMemo(
    () => latLngToTileInfo(latitude, longitude, zoom),
    [latitude, longitude, zoom]
  );

  const gridLeft = boxWidth / 2 - (TILE_SIZE + fracPxX);
  const gridTop = MAP_HEIGHT / 2 - (TILE_SIZE + fracPxY);

  const tiles = useMemo(() => {
    const out: { key: string; x: number; y: number; top: number; left: number }[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        out.push({
          key: `${zoom}-${centerX + dx}-${centerY + dy}`,
          x: centerX + dx,
          y: centerY + dy,
          left: (dx + 1) * TILE_SIZE,
          top: (dy + 1) * TILE_SIZE,
        });
      }
    }
    return out;
  }, [zoom, centerX, centerY]);

  const openExternalMaps = () => {
    void Linking.openURL(mapsUrl).catch(() => {});
  };

  return (
    <View style={[styles.card, mine ? styles.cardMine : styles.cardTheirs]}>
      <Pressable
        onPress={openExternalMaps}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 80) setBoxWidth(w);
        }}
        style={styles.mapBox}
      >
        {/* Subtle stylized road-grid backdrop if tiles are still loading or offline */}
        <View style={styles.offlineGridBg} pointerEvents="none">
          <View style={styles.roadH1} />
          <View style={styles.roadH2} />
          <View style={styles.roadV1} />
          <View style={styles.roadV2} />
        </View>

        {/* Live 3x3 Slippy Map Tile Layer centered on exact (latitude, longitude) */}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: gridLeft,
            top: gridTop,
            width: TILE_SIZE * 3,
            height: TILE_SIZE * 3,
          }}
        >
          {tiles.map((t) => (
            <MapTileImg key={t.key} z={zoom} x={t.x} y={t.y} top={t.top} left={t.left} />
          ))}
        </View>

        {/* Google-style center GPS marker pin + accuracy halo */}
        <View style={styles.centerPinWrap} pointerEvents="none">
          <View style={styles.pinHalo} />
          <View style={styles.pinBadge}>
            <Ionicons name="location" size={26} color="#DC2626" />
          </View>
        </View>

        <View style={styles.liveTag} pointerEvents="none">
          <Ionicons name="radio" size={11} color="#FFFFFF" />
          <T size="xs" bold color="#FFFFFF" style={{ fontSize: 10 }}>
            LIVE MAP
          </T>
        </View>

        {/* Zoom + / - controls */}
        <View style={styles.zoomControls}>
          <Pressable
            onPress={(e) => {
              e?.stopPropagation?.();
              setZoom((z) => Math.min(18, z + 1));
            }}
            style={styles.zoomBtn}
            hitSlop={4}
          >
            <T size="sm" bold color="#0F172A">+</T>
          </Pressable>
          <View style={styles.zoomDivider} />
          <Pressable
            onPress={(e) => {
              e?.stopPropagation?.();
              setZoom((z) => Math.max(13, z - 1));
            }}
            style={styles.zoomBtn}
            hitSlop={4}
          >
            <T size="sm" bold color="#0F172A">−</T>
          </Pressable>
        </View>

        <View style={styles.attrPill} pointerEvents="none">
          <T size="xs" color="#334155" style={{ fontSize: 9 }}>
            Tap to open Google Maps
          </T>
        </View>
      </Pressable>

      <Pressable
        onPress={openExternalMaps}
        style={({ pressed }) => [styles.footer, pressed && { backgroundColor: '#FEF2F2' }]}
      >
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size="xs" bold color={colors.text} numberOfLines={2}>
            {address || 'Live Emergency GPS Pin'}
          </T>
          <T size="xs" color={colors.textMuted} style={{ fontSize: 10, marginTop: 1 }}>
            {latitude.toFixed(5)}, {longitude.toFixed(5)}
          </T>
        </View>
        <View style={styles.openBtn}>
          <Ionicons name="navigate" size={13} color="#FFFFFF" />
          <T size="xs" bold color="#FFFFFF" style={{ fontSize: 11 }}>
            Google Maps
          </T>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: 244,
    maxWidth: '100%',
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FECACA',
    marginTop: 6,
  },
  cardMine: {
    borderColor: 'rgba(255,255,255,0.45)',
  },
  cardTheirs: {
    borderColor: '#FECACA',
  },
  mapBox: {
    width: '100%',
    height: MAP_HEIGHT,
    backgroundColor: '#E8EEF4',
    position: 'relative',
    overflow: 'hidden',
  },
  offlineGridBg: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#EDF2F7',
  },
  roadH1: {
    position: 'absolute',
    top: '34%',
    left: 0,
    right: 0,
    height: 6,
    backgroundColor: '#FFFFFF',
    transform: [{ rotate: '-5deg' }],
  },
  roadH2: {
    position: 'absolute',
    top: '72%',
    left: 0,
    right: 0,
    height: 10,
    backgroundColor: '#FEF3C7',
    transform: [{ rotate: '4deg' }],
  },
  roadV1: {
    position: 'absolute',
    left: '28%',
    top: 0,
    bottom: 0,
    width: 6,
    backgroundColor: '#FFFFFF',
    transform: [{ rotate: '6deg' }],
  },
  roadV2: {
    position: 'absolute',
    left: '68%',
    top: 0,
    bottom: 0,
    width: 8,
    backgroundColor: '#FFFFFF',
    transform: [{ rotate: '-4deg' }],
  },
  centerPinWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinHalo: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(220, 38, 38, 0.22)',
    borderWidth: 1.5,
    borderColor: 'rgba(220, 38, 38, 0.5)',
  },
  pinBadge: {
    marginBottom: 16,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 2 },
  },
  liveTag: {
    position: 'absolute',
    top: 8,
    left: 8,
    zIndex: 3,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DC2626',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  zoomControls: {
    position: 'absolute',
    top: 8,
    right: 8,
    zIndex: 3,
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    overflow: 'hidden',
  },
  zoomBtn: {
    width: 26,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
  },
  attrPill: {
    position: 'absolute',
    bottom: 6,
    left: 8,
    zIndex: 3,
    backgroundColor: 'rgba(255,255,255,0.9)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DC2626',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    flexShrink: 0,
  },
});
