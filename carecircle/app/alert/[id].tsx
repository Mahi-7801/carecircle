import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { MedicinePhotoModal, MedicinePhotoPicker, MedicineThumb } from '../../components/MedicineMedia';
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  ErrorView,
  Input,
  Loading,
  PageHeader,
  Screen,
  SectionTitle,
  T,
} from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { uploadChatMedia } from '../../lib/chatMedia';
import { useFamily } from '../../lib/family';
import { formatDateTime, formatTime } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { uriToBase64, type PickedMedicineImage } from '../../lib/medicinePhoto';
import { useRealtime } from '../../lib/realtime';
import { playSound } from '../../lib/sounds';
import { colors, spacing } from '../../lib/theme';
import type { AlertDetail, CallOutcome, ChatCall, ResolveMedicineStatus } from '../../lib/types';

const OUTCOMES: CallOutcome[] = ['ANSWERED', 'NO_ANSWER', 'UNABLE_TO_CALL', 'FOLLOW_UP_REQUIRED'];
const RESPONSES = ['CONFIRMED_REMINDER', 'CONFIRMED_TAKEN', 'NOT_TAKEN_YET', 'NEEDS_ASSISTANCE', 'OTHER'];
const MEDICINE_STATUSES: { value: ResolveMedicineStatus; labelKey: string }[] = [
  { value: 'CONFIRMED', labelKey: 'alert.resolved' },
  { value: 'UNCONFIRMED', labelKey: 'alert.unresolved' },
  { value: 'FOLLOW_UP_REQUIRED', labelKey: 'alert.followUp' },
];

export default function AlertDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const { familyId, members } = useFamily();
  const { subscribe } = useRealtime();
  const { t } = useLang();
  const [data, setData] = useState<AlertDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [zoomPhoto, setZoomPhoto] = useState(false);

  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [response, setResponse] = useState<string | null>(null);
  const [medicineStatus, setMedicineStatus] = useState<ResolveMedicineStatus>('CONFIRMED');
  const [noResponseConfirmed, setNoResponseConfirmed] = useState(false);
  const [notes, setNotes] = useState('');
  const [proofPhoto, setProofPhoto] = useState<PickedMedicineImage | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get<AlertDetail>(`/alerts/${id}`);
      setData(res);
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
    }, [load])
  );

  useEffect(() => {
    return subscribe((evt) => {
      if ((evt.type === 'alert:updated' || evt.type === 'alert:handled') && String(evt.alertId) === String(id)) {
        void load(true);
      } else if (evt.type === 'alert:medicine:updated') {
        void load(true);
      }
    });
  }, [subscribe, id, load]);

  const accept = async () => {
    setBusy(true);
    setConflict(null);
    setErr(null);
    try {
      await api.post(`/alerts/${id}/accept`, {});
      void playSound('confirm');
      setToast(t('alert.acceptedBy', { name: user?.fullName ?? 'You' }));
      await load();
    } catch (e) {
      setConflict(errorMessage(e) || t('alert.alreadyAccepted'));
      await load();
    } finally {
      setBusy(false);
    }
  };

  const seniorPhone =
    data?.alert.seniorPhone ??
    members.find((m) => String(m.userId) === String(data?.alert.seniorUserId))?.phone ??
    members.find((m) => m.phone)?.phone ??
    null;

  const callGrandmother = async () => {
    if (!seniorPhone) {
      setErr(t('alert.noPhone'));
      return;
    }
    try {
      await Linking.openURL(`tel:${seniorPhone}`);
    } catch {
      setErr(t('alert.noPhone'));
    }
  };

  const startAppVoiceCall = async () => {
    const fam = data?.alert.familyId ?? familyId;
    const calleeId =
      data?.alert.seniorUserId && Number(data.alert.seniorUserId) !== user?.id
        ? Number(data.alert.seniorUserId)
        : null;
    if (!fam || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.post<{ call: ChatCall }>(`/families/${fam}/calls`, {
        calleeId,
        callType: 'AUDIO',
      });
      router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const completeHandling = async () => {
    setErr(null);
    setToast(null);
    if (!outcome) {
      setErr(t('call.missingOutcome'));
      return;
    }
    if (outcome === 'ANSWERED' && !response) {
      setErr(t('call.missingResponse'));
      return;
    }
    if (outcome === 'NO_ANSWER' && !noResponseConfirmed) {
      setErr(t('call.missingNoResponse'));
      return;
    }
    if (!proofPhoto) {
      setErr(t('call.evidenceRequired'));
      return;
    }

    const fam = data?.alert.familyId ?? familyId;
    if (!fam) return;

    setBusy(true);
    try {
      let mediaPayload: Record<string, unknown> = {};
      const inlineBase64 = proofPhoto.base64 ?? (await uriToBase64(proofPhoto.uri));

      // Prefer atomic inline screenshotBase64 for standard photos (<= ~10.5 MB binary),
      // falling back cleanly to binary chat/upload for oversized files.
      if (inlineBase64 && inlineBase64.length <= 14_500_000) {
        mediaPayload = {
          screenshotBase64: inlineBase64,
          screenshotFileName: proofPhoto.fileName,
          screenshotMimeType: proofPhoto.mimeType,
        };
      } else if (proofPhoto.uri) {
        const uploaded = await uploadChatMedia({
          familyId: fam,
          kind: 'IMAGE',
          uri: proofPhoto.uri,
          fileName: proofPhoto.fileName,
          mimeType: proofPhoto.mimeType,
          base64: inlineBase64,
        });
        mediaPayload = {
          mediaKey: uploaded.mediaKey,
          mediaName: uploaded.mediaName,
          mediaMime: uploaded.mediaMime,
          mediaSize: uploaded.mediaSize,
        };
      } else {
        throw new Error(t('call.evidenceRequired'));
      }

      await api.post(`/alerts/${id}/complete-handling`, {
        callOutcome: outcome,
        responseCategory: outcome === 'ANSWERED' ? response : outcome === 'NO_ANSWER' ? 'NO_RESPONSE' : undefined,
        medicineStatus,
        notes: notes.trim() || undefined,
        ...mediaPayload,
      });

      void playSound('confirm');
      setOutcome(null);
      setResponse(null);
      setNoResponseConfirmed(false);
      setNotes('');
      setProofPhoto(null);
      setToast(t('alert.handledChatToast'));
      await load();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (status: ResolveMedicineStatus) => {
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/alerts/${id}/resolve`, { medicineStatus: status, note: resolveNote.trim() || undefined });
      if (status === 'CONFIRMED') void playSound('confirm');
      setResolveNote('');
      setToast(t('common.saved'));
      await load();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const escalate = async () => {
    setBusy(true);
    setEscalateOpen(false);
    try {
      await api.post(`/alerts/${id}/escalate`, {});
      void playSound('alert');
      await load();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const cancelAlert = async () => {
    setBusy(true);
    setCancelOpen(false);
    try {
      await api.post(`/alerts/${id}/cancel`, {});
      router.back();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <Screen><PageHeader title={t('alert.title')} /><Loading /></Screen>;
  if ((error || !data) && !data) return <Screen><PageHeader title={t('alert.title')} /><ErrorView error={error} retry={() => load()} /></Screen>;

  const a = data.alert;
  const medTitle = String(a.medicine?.name ?? a.medicineName ?? t('alert.medicine'));
  const medDosage = a.medicine?.dosage ?? a.dosage ?? null;
  const medImage = a.medicine?.imageUrl ?? a.imageUrl ?? null;
  const accepted = !!data.acceptance;
  const terminal = ['MEDICINE_CONFIRMED', 'UNCONFIRMED', 'RESOLVED', 'CANCELLED'].includes(a.status);
  const lastCall = data.calls?.[data.calls.length - 1] ?? null;
  const followupSubmitted = !!lastCall?.submittedAt;

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor={colors.primary} />}>
      <PageHeader title={t('alert.title')} refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />

      {/* Alert Hero Card — Medicine thumbnail + clean wrap */}
      <Card accent={a.status === 'MEDICINE_CONFIRMED' ? colors.success : colors.danger}>
        <View style={styles.heroHeader}>
          <MedicineThumb
            imageUrl={medImage}
            size={56}
            onPress={medImage ? () => setZoomPhoto(true) : undefined}
          />
          <View style={styles.heroTitleBox}>
            <T size="xl" bold numberOfLines={2}>{medTitle}</T>
            <T size="sm" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
              {a.seniorName ?? t('alert.senior')} · {a.scheduledAt ? formatTime(a.scheduledAt) : '-'}
            </T>
          </View>
        </View>
        <View style={styles.heroBadges}>
          <Badge
            label={t(`alert.status.${a.status}` as never)}
            tone={a.status === 'MEDICINE_CONFIRMED' ? 'success' : a.status === 'ESCALATED' ? 'danger' : 'warning'}
          />
          {medDosage && <Badge label={medDosage} tone="primary" />}
          {(a.escalationLevel ?? 0) > 0 && (
            <Badge label={t('alert.level', { n: a.escalationLevel ?? 0 })} tone="danger" />
          )}
        </View>
      </Card>

      {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
      {conflict && (
        <Banner
          message={`${t('alert.alreadyAccepted')}${data.acceptance ? ` (${data.acceptance.memberName})` : ''}`}
          tone="warning"
        />
      )}
      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

      {/* Dashboard status card */}
      <Card accent={a.status === 'MEDICINE_CONFIRMED' ? colors.success : colors.danger}>
        <Row label={t('alert.scheduledAt')} value={a.scheduledAt ? formatTime(a.scheduledAt) : '-'} />
        <Row
          label={t('dash.acceptedBy')}
          value={
            data.acceptance?.memberName ??
            (terminal ? (data.confirmedByName ?? t(`alert.status.${a.status}` as never)) : t('alert.status.PENDING'))
          }
        />
        {data.acceptance && <Row label={t('dash.acceptedAt')} value={formatDateTime(data.acceptance.acceptedAt)} />}
        {lastCall && (
          <>
            <Row label={t('call.outcome')} value={t(`call.outcome.${lastCall.callOutcome ?? lastCall.outcome}` as never)} />
            <Row label={t('dash.screenshot')} value={lastCall.hasEvidence ? t('common.yes') : t('common.no')} />
            {lastCall.submittedAt && <Row label={t('dash.followupTime')} value={formatDateTime(lastCall.submittedAt)} />}
          </>
        )}
        <Row label={t('dash.medicineStatus')} value={a.status === 'MEDICINE_CONFIRMED' ? t('dash.confirmed') : t('dash.notConfirmed')} />
        {(a.escalationLevel ?? 0) > 0 && <Row label={t('dash.escalation')} value={t('alert.level', { n: a.escalationLevel ?? 0 })} />}
      </Card>

      {/* Handling status / claim */}
      {accepted ? (
        <Banner
          message={`${t('alert.handlingBy', { name: data.acceptance?.memberName ?? '' })}${data.acceptance ? ` · ${formatDateTime(data.acceptance.acceptedAt)}` : ''}`}
          tone="success"
        />
      ) : (
        <Button title={t('alert.accept')} icon="hand-right" size="lg" onPress={accept} loading={busy} disabled={!data.canAccept || terminal} full />
      )}

      {terminal && (
        <View style={[styles.actionRowWrap, { marginTop: spacing.xs }]}>
          <Button
            title={t('alert.openChatBox')}
            icon="chatbubbles"
            variant="primary"
            size="md"
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: 'group' } })}
            style={styles.actionBtnFlex}
          />
          <Button
            title={t('alert.backToAlerts')}
            icon="notifications"
            variant="outline"
            size="md"
            onPress={() => router.replace('/(tabs)/alerts')}
            style={styles.actionBtnFlex}
          />
        </View>
      )}

      {/* Interactive Handle Workflow: Step 1 (Call) -> Step 2 (Questions) -> Step 3 (Proof & Handle) */}
      {!terminal && (!accepted || data.acceptance?.memberId === user?.id) && (
        <>
          <SectionTitle title={t('alert.step1Call', { name: a.seniorName ?? t('alert.senior') })} />
          <Card>
            <T size="sm" color={colors.textMuted}>{t('alert.callHint')}</T>
            <View style={[styles.actionRowWrap, { marginTop: spacing.md }]}>
              <Button
                title={t('alert.callBtn', { name: a.seniorName ?? t('alert.senior') })}
                icon="call"
                variant="primary"
                onPress={callGrandmother}
                disabled={!seniorPhone}
                style={styles.actionBtnFlex}
              />
              <Button
                title={t('alert.appCallBtn')}
                icon="videocam"
                variant="secondary"
                onPress={() => { void startAppVoiceCall(); }}
                loading={busy}
                style={styles.actionBtnFlex}
              />
            </View>
            <T size="xs" color={colors.textMuted} style={{ marginTop: spacing.sm }}>
              {t('alert.step1OptionalHint')}
            </T>
          </Card>

          <SectionTitle title={t('alert.step2Questions')} />
          <Card>
            <T bold style={{ marginBottom: spacing.md }}>{t('call.outcomeTitle')}</T>
            {OUTCOMES.map((o) => {
              const selected = outcome === o;
              return (
                <Pressable
                  key={o}
                  onPress={() => {
                    setOutcome(o);
                    setResponse(null);
                    setNoResponseConfirmed(false);
                    if (o === 'NO_ANSWER' || o === 'FOLLOW_UP_REQUIRED') {
                      setMedicineStatus('FOLLOW_UP_REQUIRED');
                    } else if (o === 'UNABLE_TO_CALL') {
                      setMedicineStatus('UNCONFIRMED');
                    }
                  }}
                  style={[styles.choiceRow, selected && styles.choiceRowActive]}
                >
                  <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={selected ? colors.primary : colors.textMuted} />
                  <T bold={selected} color={selected ? colors.primaryDark : colors.text} style={{ flex: 1 }}>
                    {t(`call.outcome.${o}` as never)}
                  </T>
                </Pressable>
              );
            })}

            {outcome === 'ANSWERED' && (
              <View style={{ marginTop: spacing.md }}>
                <T bold style={{ marginBottom: spacing.sm }}>{t('call.responseTitle')}</T>
                {RESPONSES.map((v) => {
                  const selected = response === v;
                  return (
                    <Pressable
                      key={v}
                      onPress={() => {
                        setResponse(v);
                        if (v === 'CONFIRMED_TAKEN' || v === 'CONFIRMED_REMINDER') {
                          setMedicineStatus('CONFIRMED');
                        } else if (v === 'NOT_TAKEN_YET' || v === 'NEEDS_ASSISTANCE') {
                          setMedicineStatus('FOLLOW_UP_REQUIRED');
                        }
                      }}
                      style={[styles.choiceRow, selected && styles.choiceRowActive]}
                    >
                      <Ionicons name={selected ? 'checkbox' : 'square-outline'} size={20} color={colors.primary} />
                      <T bold={selected} style={{ flex: 1 }}>{t(`call.response.${v}` as never)}</T>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {outcome === 'NO_ANSWER' && (
              <View style={{ marginTop: spacing.md }}>
                <Pressable
                  onPress={() => setNoResponseConfirmed(!noResponseConfirmed)}
                  style={[styles.choiceRow, noResponseConfirmed && styles.choiceRowActive]}
                >
                  <Ionicons name={noResponseConfirmed ? 'checkbox' : 'square-outline'} size={20} color={colors.primary} />
                  <T style={{ flex: 1 }}>{t('call.noResponseConfirm')}</T>
                </Pressable>
                <View style={styles.actionRowWrap}>
                  <Button title={t('call.callAgain')} icon="call" size="sm" onPress={callGrandmother} disabled={!seniorPhone} style={styles.actionBtnFlex} />
                  <Button title={t('call.notifyBackup')} variant="secondary" size="sm" onPress={() => setEscalateOpen(true)} style={styles.actionBtnFlex} />
                </View>
              </View>
            )}

            {(outcome === 'UNABLE_TO_CALL' || outcome === 'FOLLOW_UP_REQUIRED') && (
              <Banner message={t('alert.stillPending')} tone="warning" />
            )}

            <T bold style={{ marginTop: spacing.md, marginBottom: spacing.sm }}>
              {t('alert.medicineResult')}
            </T>
            {MEDICINE_STATUSES.map((opt) => {
              const selected = medicineStatus === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setMedicineStatus(opt.value)}
                  style={[styles.choiceRow, selected && styles.choiceRowActive]}
                >
                  <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={selected ? colors.primary : colors.textMuted} />
                  <T bold={selected} color={selected ? colors.primaryDark : colors.text} style={{ flex: 1 }}>
                    {t(opt.labelKey)}
                  </T>
                </Pressable>
              );
            })}

            <View style={{ height: spacing.sm }} />
            <Input label={t('common.notes')} value={notes} onChangeText={setNotes} multiline />
          </Card>

          <SectionTitle title={t('alert.step3Proof')} />
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: spacing.xs }}>
              <T size="sm" color={colors.textMuted} style={{ flex: 1, minWidth: 160 }}>
                {t('alert.proofOptionalHint')}
              </T>
              <Badge label={proofPhoto ? t('common.yes') : t('alert.proofRequiredBadge')} tone={proofPhoto ? 'success' : 'warning'} />
            </View>
            <MedicinePhotoPicker
              picked={proofPhoto}
              onPick={(img) => {
                setProofPhoto(img);
                setToast(t('call.detected'));
              }}
              onRemove={() => setProofPhoto(null)}
              onError={(msg) => setErr(msg)}
              busy={busy}
              required
            />
          </Card>

          <Card style={styles.checklistCard}>
            <View style={styles.checkRow}>
              <Ionicons
                name={outcome ? 'checkmark-circle' : 'ellipse-outline'}
                size={18}
                color={outcome ? colors.success : colors.textMuted}
              />
              <T size="xs" semibold color={outcome ? colors.successDark : colors.textMuted} style={{ flex: 1 }}>
                {t('call.outcomeTitle')}{outcome ? ` · ${t(`call.outcome.${outcome}` as never)}` : ''}
              </T>
            </View>
            {outcome === 'ANSWERED' && (
              <View style={styles.checkRow}>
                <Ionicons
                  name={response ? 'checkmark-circle' : 'ellipse-outline'}
                  size={18}
                  color={response ? colors.success : colors.textMuted}
                />
                <T size="xs" semibold color={response ? colors.successDark : colors.textMuted} style={{ flex: 1 }}>
                  {t('call.responseTitle')}{response ? ` · ${t(`call.response.${response}` as never)}` : ''}
                </T>
              </View>
            )}
            {outcome === 'NO_ANSWER' && (
              <View style={styles.checkRow}>
                <Ionicons
                  name={noResponseConfirmed ? 'checkmark-circle' : 'ellipse-outline'}
                  size={18}
                  color={noResponseConfirmed ? colors.success : colors.textMuted}
                />
                <T size="xs" semibold color={noResponseConfirmed ? colors.successDark : colors.textMuted} style={{ flex: 1 }}>
                  {t('call.noResponseConfirm')}
                </T>
              </View>
            )}
            <View style={styles.checkRow}>
              <Ionicons
                name={proofPhoto ? 'checkmark-circle' : 'ellipse-outline'}
                size={18}
                color={proofPhoto ? colors.success : colors.textMuted}
              />
              <T size="xs" semibold color={proofPhoto ? colors.successDark : colors.textMuted} style={{ flex: 1 }}>
                {t('alert.proofRequiredBadge')}
              </T>
            </View>
          </Card>

          {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}
          {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}

          <Button
            title={t('alert.completeAndHandle')}
            icon="checkmark-done"
            variant="success"
            size="lg"
            onPress={() => { void completeHandling(); }}
            loading={busy}
            full
          />
        </>
      )}

      {/* Call history */}
      {(data.calls?.length ?? 0) > 0 && (
        <>
          <SectionTitle title={t('alert.calls')} />
          {data.calls?.map((c) => (
            <Card key={c.id}>
              <View style={styles.between}>
                <T bold>{t(`call.outcome.${c.callOutcome ?? c.outcome}` as never)}</T>
                <Badge label={c.submittedAt ? t('call.submittedBadge') : t('call.draftBadge')} tone={c.submittedAt ? 'success' : 'warning'} />
              </View>
              {c.responseCategory && <T size="sm" color={colors.primary} style={{ marginTop: spacing.sm }}>{t(`call.response.${c.responseCategory}` as never)}</T>}
              {c.notes && <T size="sm" style={{ marginTop: spacing.sm }}>{c.notes}</T>}
              <T size="xs" color={colors.textMuted} style={{ marginTop: spacing.sm }}>
                {t('call.screenshotAttached', { v: c.hasEvidence ? t('common.yes') : t('common.no') })}
                {c.attemptedAt ? ` · ${formatDateTime(c.attemptedAt)}` : ''}
              </T>
            </Card>
          ))}
        </>
      )}

      {/* Independent medicine confirmation */}
      {followupSubmitted && !terminal && (
        <>
          <SectionTitle title={t('alert.resolveTitle')} />
          <Card>
            <T size="sm" color={colors.textMuted}>{t('alert.resolveHint')}</T>
            <View style={{ height: spacing.md }} />
            <Input label={t('alert.resolveNote')} value={resolveNote} onChangeText={setResolveNote} multiline />
            <View style={{ gap: spacing.sm }}>
              <Button title={t('alert.resolved')} variant="success" icon="checkmark" onPress={() => resolve('CONFIRMED')} disabled={busy} full />
              <Button title={t('alert.unresolved')} variant="danger" icon="close" onPress={() => resolve('UNCONFIRMED')} disabled={busy} full />
              <Button title={t('alert.followUp')} variant="secondary" icon="refresh" onPress={() => resolve('FOLLOW_UP_REQUIRED')} disabled={busy} full />
            </View>
          </Card>
        </>
      )}

      {/* Timeline */}
      <SectionTitle title={t('alert.timeline')} />
      {(data.events?.length ?? 0) === 0 ? (
        <T color={colors.textMuted}>{t('alert.stillPending')}</T>
      ) : (
        <Card>
          {data.events?.map((ev, idx) => (
            <View
              key={ev.id}
              style={[
                styles.timelineRow,
                idx < (data.events?.length ?? 0) - 1 && { borderBottomWidth: 1, borderBottomColor: colors.border },
              ]}
            >
              <View style={styles.dot} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size="sm" bold numberOfLines={2}>{ev.type}</T>
                {ev.message ? <T size="xs" color={colors.textMuted}>{ev.message}</T> : null}
                <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
                  {ev.createdAt ? formatDateTime(ev.createdAt) : ''}
                </T>
              </View>
            </View>
          ))}
        </Card>
      )}

      <SectionTitle title={t('common.status')} />
      <View style={styles.actionRowWrap}>
        <Button title={t('alert.escalate')} variant="outline" onPress={() => setEscalateOpen(true)} disabled={busy || terminal} style={styles.actionBtnFlex} />
        <Button title={t('alert.cancelAlert')} variant="danger" onPress={() => setCancelOpen(true)} disabled={busy || terminal} style={styles.actionBtnFlex} />
      </View>
      <View style={{ height: spacing.xxl }} />

      <MedicinePhotoModal visible={zoomPhoto} imageUrl={medImage} title={medTitle} onClose={() => setZoomPhoto(false)} />
      <ConfirmDialog visible={cancelOpen} title={t('alert.cancelAlert')} message={t('common.confirm')} danger onConfirm={cancelAlert} onCancel={() => setCancelOpen(false)} />
      <ConfirmDialog visible={escalateOpen} title={t('alert.escalate')} message={t('common.confirm')} onConfirm={escalate} onCancel={() => setEscalateOpen(false)} />
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.dashRow}>
      <T size="sm" color={colors.textMuted} style={{ flex: 0.9, minWidth: 0 }}>{label}</T>
      <T size="sm" bold style={{ flex: 1.2, textAlign: 'right', minWidth: 0 }}>{value}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  heroHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, minWidth: 0 },
  heroTitleBox: { flex: 1, minWidth: 0 },
  heroBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  dashRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border, minWidth: 0 },
  actionRowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  actionBtnFlex: { flexGrow: 1, flexBasis: '45%', minWidth: 120 },
  choiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.xs,
    backgroundColor: colors.surface,
  },
  choiceRowActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  previewImg: { width: '100%', height: 190, borderRadius: 14, backgroundColor: colors.bg },
  checklistCard: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, marginBottom: spacing.sm, backgroundColor: '#F8FAFC' },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: 4, minWidth: 0 },
  timelineRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary },
});
