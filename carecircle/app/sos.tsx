import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Linking, RefreshControl, ScrollView, View } from 'react-native';

import { EmptyCard, FeatureHeader, InfoRow, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ErrorView, HeroActionButton, Input, Loading, Screen, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime } from '../lib/format';
import { useLang } from '../lib/lang';
import { openLocationInMaps } from '../lib/location';
import { usePowerSos } from '../lib/powerSos';
import { useRealtime } from '../lib/realtime';
import { isSosAlarmActive, playSound, stopSosAlarm, subscribeSosAlarm } from '../lib/sounds';
import { colors, spacing } from '../lib/theme';
import type { EmergencyEvent, ListResponse } from '../lib/types';

type Contact = { name: string; phone: string; relation?: string };
type SosSnap = { events: EmergencyEvent[]; contacts: Contact[] };

export default function SosScreen() {
  const { familyId, loading: familyLoading } = useFamily();
  const { t } = useLang();
  const { subscribe } = useRealtime();
  const {
    sosBusy,
    liveTrackingSosId,
    locationPermission,
    enableLocationForSos,
    triggerInstantSos,
    lastSosError,
  } = usePowerSos();
  const snapKey = familyId ? `sos:${familyId}` : '';
  const initial = snapKey ? getCached<SosSnap>(snapKey) : undefined;
  const [events, setEvents] = useState<EmergencyEvent[]>(initial?.events ?? []);
  const [contacts, setContacts] = useState<Contact[]>(initial?.contacts ?? []);
  const [loading, setLoading] = useState(!initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [alarmPlaying, setAlarmPlaying] = useState(() => isSosAlarmActive());

  useEffect(() => subscribeSosAlarm(setAlarmPlaying), []);

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `sos:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<SosSnap>(key);
      if (disk) {
        setEvents(disk.events);
        setContacts(disk.contacts);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
    }
    try {
      const [ev, ov] = await Promise.all([
        api.get<ListResponse<EmergencyEvent>>(`/families/${familyId}/emergency`),
        api.get<{ emergencyContacts: Contact[] }>(`/families/${familyId}/overview`),
      ]);
      const snap: SosSnap = { events: ev.items ?? [], contacts: ov.emergencyContacts ?? [] };
      setCache(key, snap);
      setEvents(snap.events);
      setContacts(snap.contacts);
      setError(null);
    } catch (e) {
      if (!getCached(key)) setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    const unsub = subscribe((evt) => {
      if (evt.type === 'alert:sos' || evt.type === 'alert:sos:updated') {
        if (evt.familyId === familyId) void load(true);
      } else if (evt.type === 'alert:sos:location' && evt.familyId === familyId && evt.event) {
        setEvents((curr) =>
          curr.map((item) =>
            item.id === evt.event.id
              ? {
                  ...item,
                  latitude: evt.event.latitude,
                  longitude: evt.event.longitude,
                  locationShared: evt.event.locationShared,
                  locationAddress: evt.event.locationAddress ?? item.locationAddress ?? null,
                  locationUpdatedAt: evt.event.locationUpdatedAt ?? item.locationUpdatedAt ?? null,
                }
              : item
          )
        );
      }
    });
    return unsub;
  }, [subscribe, familyId, load]);

  const trigger = async () => {
    if (!familyId) return;
    setToast(null);
    const ev = await triggerInstantSos(message.trim() || 'I need help! (Emergency SOS)');
    if (ev) {
      setToast(
        ev.locationShared
          ? `${t('sos.sent')} · Live GPS location & voice alert sent to all family members!`
          : `${t('sos.sent')} · Voice alert & "I need help" sent to Family Chat`,
      );
      setMessage('');
      await load(true);
    } else if (lastSosError) {
      setToast(lastSosError);
    }
  };

  const act = async (id: number, action: 'ack' | 'resolve', status?: 'RESOLVED' | 'FALSE_ALARM') => {
    setBusy(true);
    try {
      await api.post(`/emergency/${id}/${action}`, action === 'resolve' ? { status: status ?? 'RESOLVED' } : {});
      stopSosAlarm();
      if (action === 'resolve') {
        void playSound('confirm');
      }
      await load(true);
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && events.length === 0 && contacts.length === 0) return <Screen><Loading /></Screen>;
  if (error && events.length === 0 && contacts.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const active = events.find((e) => e.status === 'ACTIVE' || e.status === 'ACKNOWLEDGED');
  const past = events.filter((e) => e.id !== active?.id);

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('sos.title')}
        subtitle="Send an urgent alert to your family"
        icon="alert-circle"
        tone="red"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
      />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor={colors.primary} />}
      >
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}

        <HeroActionButton
          icon="alert-circle"
          label={t('sos.press')}
          gradient={['#B91C1C', '#DC2626', '#EF4444']}
          minHeight={82}
          iconSize={28}
          disabled={busy || sosBusy}
          onPress={() => void trigger()}
        />

        <Card style={{ marginTop: spacing.xs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Ionicons
              name="location"
              size={20}
              color={locationPermission === 'granted' ? colors.success : colors.danger}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <T bold size="sm">Live GPS Location</T>
                <Badge
                  label={locationPermission === 'granted' ? 'Allowed' : 'Not Allowed'}
                  tone={locationPermission === 'granted' ? 'success' : 'warning'}
                />
              </View>
            </View>
            {locationPermission !== 'granted' && (
              <Button
                title="Allow"
                size="sm"
                variant="danger"
                onPress={() => void enableLocationForSos()}
              />
            )}
          </View>
        </Card>

        {alarmPlaying && (
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="SOS Siren Active (20s+) · Stop Alarm"
              variant="danger"
              icon="volume-mute"
              onPress={stopSosAlarm}
              full
            />
          </View>
        )}

        <View style={{ height: spacing.md }} />
        <Input label={t('sos.message')} value={message} onChangeText={setMessage} placeholder="What happened?" multiline icon="create-outline" />

        {active && (
          <SectionCard title={t('sos.active')} tone="red">
            <Card style={{ backgroundColor: colors.dangerLight }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <T bold color={colors.danger}>
                  {t(`sos.status.${active.status}` as never)}
                  {(active.triggeredByName || active.fullName) ? ` · ${active.triggeredByName ?? active.fullName}` : ''}
                </T>
                <T size="sm" color={colors.danger}>{active.createdAt ? formatDateTime(active.createdAt) : '-'}</T>
              </View>
              {active.message && <T style={{ marginTop: spacing.sm }}>{active.message}</T>}
              {liveTrackingSosId === active.id && (
                <T size="xs" bold color={colors.success} style={{ marginTop: spacing.xs }}>
                  ● Live real-time GPS streaming to family...
                </T>
              )}
              {active.locationShared && active.latitude != null && active.longitude != null && (
                <View style={{ marginTop: spacing.sm, padding: 10, borderRadius: 10, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#FECACA' }}>
                  {active.locationAddress ? (
                    <T size="sm" bold color={colors.text} style={{ marginBottom: 4 }}>
                      {active.locationAddress}
                    </T>
                  ) : null}
                  <T size="xs" bold color={colors.dangerDark}>
                    Live GPS: {active.latitude.toFixed(5)}, {active.longitude.toFixed(5)}
                    {active.locationUpdatedAt ? ` · ${formatDateTime(active.locationUpdatedAt)}` : ''}
                  </T>
                  <Button
                    title="Open Live Location (Maps)"
                    size="sm"
                    icon="navigate"
                    onPress={() => {
                      if (active.latitude != null && active.longitude != null) {
                        void openLocationInMaps(active.latitude, active.longitude);
                      }
                    }}
                    style={{ marginTop: 8 }}
                    full
                  />
                </View>
              )}
              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
                {active.status === 'ACTIVE' && <Button title={t('sos.ack')} size="sm" onPress={() => act(active.id, 'ack')} style={{ flex: 1 }} />}
                <Button title={t('sos.resolve')} variant="success" size="sm" onPress={() => act(active.id, 'resolve', 'RESOLVED')} style={{ flex: 1 }} />
              </View>
              <View style={{ height: spacing.sm }} />
              <Button title={t('sos.falseAlarm')} variant="secondary" size="sm" onPress={() => act(active.id, 'resolve', 'FALSE_ALARM')} full />
            </Card>
          </SectionCard>
        )}

        <SectionCard title={t('sos.contacts')} tone="blue">
          {contacts.length === 0 ? <EmptyCard icon="call-outline" title={t('common.none')} /> : contacts.map((c, i) => (
            <Card key={i} onPress={() => Linking.openURL(`tel:${c.phone}`)}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.infoLight, alignItems: 'center', justifyContent: 'center' }}>
                  <T size="lg">📞</T>
                </View>
                <View style={{ flex: 1 }}>
                  <T bold>{c.name}</T>
                  <T size="sm" color={colors.textMuted} numberOfLines={1}>{c.relation ? `${c.relation} · ` : ''}{c.phone}</T>
                </View>
                <Badge label={i === 0 ? 'Primary' : 'Backup'} tone={i === 0 ? 'primary' : 'neutral'} />
              </View>
            </Card>
          ))}
        </SectionCard>

        <SectionCard title={t('sos.history')}>
          {past.length === 0 ? <EmptyCard icon="time-outline" title={t('sos.empty')} /> : past.map((e) => (
            <Card key={e.id}>
              <InfoRow icon="alert" label={t('common.status')} value={t(`sos.status.${e.status}` as never)} tone="red" />
              {(e.triggeredByName || e.fullName) && (
                <InfoRow icon="person" label={t('common.member')} value={e.triggeredByName ?? e.fullName ?? '-'} tone="red" />
              )}
              <InfoRow icon="time" label={t('common.date')} value={e.createdAt ? formatDateTime(e.createdAt) : '-'} tone="red" />
              {e.message && <T size="sm" style={{ marginTop: spacing.sm }}>{e.message}</T>}
              {e.locationAddress ? (
                <T size="xs" bold color={colors.textSecondary} style={{ marginTop: spacing.xs }}>
                  Location: {e.locationAddress}
                </T>
              ) : null}
              {e.locationShared && e.latitude != null && e.longitude != null && (
                <Button
                  title={`Open GPS Location (${e.latitude.toFixed(4)}, ${e.longitude.toFixed(4)})`}
                  size="sm"
                  variant="outline"
                  icon="location"
                  onPress={() => {
                    if (e.latitude != null && e.longitude != null) {
                      void openLocationInMaps(e.latitude, e.longitude);
                    }
                  }}
                  style={{ marginTop: spacing.sm }}
                  full
                />
              )}
            </Card>
          ))}
        </SectionCard>
      </ScrollView>
    </Screen>
  );
}
