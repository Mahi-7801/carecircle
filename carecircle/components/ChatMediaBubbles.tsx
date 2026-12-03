import { Ionicons } from '@expo/vector-icons';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Image as ExpoImage } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { openDocumentInDevice } from '../lib/openDocument';
import { colors, spacing } from '../lib/theme';
import { T } from './ui';

function fmtSec(sec: number): string {
  const clean = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(clean / 60);
  const s = String(clean % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function fmtBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChatImageBubble({ uri, onPress }: { uri: string; onPress: () => void }) {
  const [failed, setFailed] = useState(false);

  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.imgWrap, pressed && { opacity: 0.9 }]}>
      {failed ? (
        <View style={styles.imgFallback}>
          <Ionicons name="image-outline" size={28} color={colors.primary} />
          <T size="xs" semibold color={colors.textMuted} style={{ marginTop: 4 }}>
            Tap to open image
          </T>
        </View>
      ) : (
        <ExpoImage
          source={{ uri }}
          style={styles.img}
          contentFit="cover"
          transition={150}
          onError={() => setFailed(true)}
        />
      )}
    </Pressable>
  );
}

export function ChatVideoBubble({ uri }: { uri: string }) {
  const player = useVideoPlayer({ uri }, (p) => {
    p.loop = false;
  });

  return (
    <View style={styles.videoWrap}>
      <VideoView
        style={styles.video}
        player={player}
        nativeControls
        contentFit="contain"
        fullscreenOptions={{ enable: true }}
      />
    </View>
  );
}

export function ChatAudioBubble({
  uri,
  mine,
  durationSec,
  label,
}: {
  uri: string;
  mine: boolean;
  durationSec?: number | null;
  label?: string | null;
}) {
  const player = useAudioPlayer({ uri });
  const status = useAudioPlayerStatus(player);

  const total = status.duration && status.duration > 0 ? status.duration : (durationSec ?? 0);
  const pct = total > 0 ? Math.min(100, Math.round(((status.currentTime ?? 0) / total) * 100)) : 0;

  const toggle = async () => {
    try {
      if (status.playing) {
        player.pause();
        return;
      }
      if (total > 0 && status.currentTime >= total - 0.15) {
        await player.seekTo(0).catch(() => { });
      }
      player.play();
    } catch {
      // Ignore playback error cleanly
    }
  };

  return (
    <View style={styles.audioRow}>
      <Pressable
        onPress={toggle}
        style={({ pressed }) => [
          styles.playBtn,
          { backgroundColor: mine ? '#FFFFFF' : colors.primary },
          pressed && { opacity: 0.85 },
        ]}
      >
        <Ionicons
          name={status.playing ? 'pause' : 'play'}
          size={18}
          color={mine ? colors.primaryDark : '#FFFFFF'}
        />
      </Pressable>
      <View style={styles.audioMeta}>
        <View style={[styles.track, { backgroundColor: mine ? 'rgba(255,255,255,0.28)' : colors.primaryLight }]}>
          <View
            style={[
              styles.fill,
              {
                width: `${pct}%`,
                backgroundColor: mine ? '#FFFFFF' : colors.primary,
              },
            ]}
          />
        </View>
        <View style={styles.audioTimes}>
          <T size="xs" color={mine ? 'rgba(255,255,255,0.88)' : colors.textMuted} numberOfLines={1} style={{ flex: 1 }}>
            {label ?? 'Voice note'}
          </T>
          <T size="xs" bold color={mine ? '#FFFFFF' : colors.primaryDark}>
            {status.playing ? fmtSec(status.currentTime) : fmtSec(total)}
          </T>
        </View>
      </View>
    </View>
  );
}

export function ChatDocumentBubble({
  uri,
  mine,
  fileName,
  mimeType,
  sizeBytes,
}: {
  uri: string;
  mine: boolean;
  fileName?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
}) {
  const [opening, setOpening] = useState(false);
  const isPdf = (fileName ?? '').toLowerCase().endsWith('.pdf') || mimeType?.toLowerCase() === 'application/pdf';
  const sizeText = fmtBytes(sizeBytes);

  const handleOpen = async (forceChooser = false) => {
    if (opening) return;
    setOpening(true);
    try {
      await openDocumentInDevice({ uri, fileName, mimeType, forceChooser });
    } catch {
      // Ignore user cancellation or unavailable viewer cleanly
    } finally {
      setOpening(false);
    }
  };

  return (
    <Pressable
      onPress={() => void handleOpen(false)}
      onLongPress={() => void handleOpen(true)}
      disabled={opening}
      style={({ pressed }) => [
        styles.docRow,
        { backgroundColor: mine ? 'rgba(255,255,255,0.16)' : colors.bg },
        pressed && { opacity: 0.85 },
      ]}
    >
      <View style={[styles.docIcon, { backgroundColor: mine ? '#FFFFFF' : (isPdf ? colors.dangerLight : colors.primaryLight) }]}>
        {opening ? (
          <ActivityIndicator size="small" color={isPdf ? colors.danger : colors.primary} />
        ) : (
          <Ionicons
            name={isPdf ? 'document-text' : 'document-attach'}
            size={20}
            color={isPdf ? colors.danger : colors.primary}
          />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T size="sm" bold color={mine ? '#FFFFFF' : colors.text} numberOfLines={1}>
          {fileName ?? 'Document'}
        </T>
        <T size="xs" color={mine ? 'rgba(255,255,255,0.8)' : colors.textMuted} numberOfLines={1}>
          {isPdf ? 'PDF' : 'Document'}
          {sizeText ? ` · ${sizeText}` : ''} · {opening ? 'Opening...' : 'Tap to view'}
        </T>
      </View>
      <Pressable
        onPress={(e) => {
          e.stopPropagation();
          void handleOpen(true);
        }}
        hitSlop={8}
        accessibilityLabel="Open with"
        style={{ padding: 4 }}
      >
        <Ionicons name="share-outline" size={17} color={mine ? '#FFFFFF' : colors.primary} />
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  imgWrap: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.bg,
  },
  img: {
    width: 220,
    height: 170,
    borderRadius: 12,
  },
  imgFallback: {
    width: 220,
    height: 120,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    padding: spacing.md,
  },
  videoWrap: {
    width: 235,
    height: 175,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
  },
  video: {
    width: 235,
    height: 175,
  },
  audioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minWidth: 205,
  },
  playBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  audioMeta: {
    flex: 1,
    minWidth: 0,
  },
  track: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
    marginBottom: 4,
  },
  fill: {
    height: 5,
    borderRadius: 3,
  },
  audioTimes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 12,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    minWidth: 205,
  },
  docIcon: {
    width: 38,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
