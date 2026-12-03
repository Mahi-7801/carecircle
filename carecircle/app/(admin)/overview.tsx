import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AdminShell } from '../../components/AdminShell';
import { Badge, Button, Card, T } from '../../components/ui';
import { useAdminData } from '../../lib/adminData';
import { formatDate } from '../../lib/format';
import { colors, radius, shadow, spacing } from '../../lib/theme';
import type { AdminDailyChartPoint } from '../../lib/types';

export default function AdminOverviewPage() {
  const {
    stats,
    charts,
    gateway,
    reports,
    actionBusy,
    pdfBusyId,
    inspectFamilyDay,
    exportFamilyPdf,
    openPlanModal,
  } = useAdminData();
  const [showAllPayments, setShowAllPayments] = useState(false);
  const [chartTab, setChartTab] = useState<'revenue' | 'growth'>('revenue');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const allPayments = reports?.payments ?? [];
  const visiblePayments = showAllPayments ? allPayments : allPayments.slice(0, 5);
  const dailySeries = charts?.dailySeries ?? [];
  const activeDay: AdminDailyChartPoint | null =
    dailySeries.find((d) => d.date === selectedDate) ?? dailySeries[dailySeries.length - 1] ?? null;

  const totalFamForRatio = Math.max(1, stats?.totalFamilies ?? 0);
  const paidPct = Math.round(((stats?.paidFamilies ?? 0) / totalFamForRatio) * 100);
  const trialPct = Math.round(((stats?.trialFamilies ?? 0) / totalFamForRatio) * 100);
  const expPct = Math.max(0, 100 - paidPct - trialPct);

  const maxRevenueDay = Math.max(100, ...dailySeries.map((d) => d.revenueInr));
  const maxGrowthDay = Math.max(1, ...dailySeries.map((d) => Math.max(d.newUsers, d.newFamilies)));
  const planBreakdown = charts?.planBreakdown ?? [];
  const maxPlanRev = Math.max(1, ...planBreakdown.map((p) => p.revenueInr || p.subscriptions));
  const ratingBreakdown = charts?.ratingBreakdown ?? [];
  const totalRatingVotes = Math.max(1, ratingBreakdown.reduce((sum, r) => sum + r.count, 0));

  const adhTaken = charts?.adherence.taken ?? 0;
  const adhSkipped = charts?.adherence.skipped ?? 0;
  const adhMissed = charts?.adherence.missed ?? 0;
  const adhTotal = Math.max(1, adhTaken + adhSkipped + adhMissed);

  return (
    <AdminShell title="Admin Control Panel" subtitle="Live graphs, user analytics & real-time control">
      {stats && (
        <View style={styles.kpiGrid}>
          <KpiCard
            icon="people"
            label="Total Users"
            value={String(stats.totalUsers)}
            sub={`${stats.activeUsers} active accounts`}
            tone={colors.primaryDark}
            bg="#F5F3FF"
            border="#DDD6FE"
          />
          <KpiCard
            icon="wallet"
            label="Total Revenue"
            value={`₹${stats.totalRevenueInr.toFixed(0)}`}
            sub={`${stats.paidOrders} paid orders`}
            tone={colors.successDark}
            bg="#ECFDF5"
            border="#A7F3D0"
          />
          <KpiCard
            icon="shield-checkmark"
            label="Paid / Trial / Exp"
            value={`${stats.paidFamilies} / ${stats.trialFamilies} / ${stats.expiredFamilies}`}
            sub={`${stats.totalFamilies} total families`}
            tone="#1D4ED8"
            bg="#EFF6FF"
            border="#BFDBFE"
          />
          <KpiCard
            icon="star"
            label="Feedback Rating"
            value={`${stats.avgRating} ★`}
            sub={`${stats.newFeedback} new · ${stats.totalFeedback} total`}
            tone={colors.warningDark}
            bg="#FFFBEB"
            border="#FDE68A"
          />
        </View>
      )}

      {/* 7-Day Interactive Vertical Bar Graph (Revenue ₹ vs User/Family Growth) */}
      {dailySeries.length > 0 && (
        <Card style={styles.sectionCard}>
          <View style={styles.cardHeaderWrap}>
            <View style={{ flex: 1, minWidth: 160 }}>
              <T bold size="base">
                {chartTab === 'revenue' ? '7-Day Revenue Bar Graph' : '7-Day Users & Families Growth'}
              </T>
              <T size="xs" color={colors.textMuted}>
                Tap any bar to inspect daily performance
              </T>
            </View>
            <View style={styles.segmentPillWrap}>
              <Pressable
                onPress={() => setChartTab('revenue')}
                style={[styles.segmentPill, chartTab === 'revenue' && styles.segmentPillActive]}
              >
                <T size="xs" bold color={chartTab === 'revenue' ? colors.white : colors.primaryDark}>
                  Revenue ₹
                </T>
              </Pressable>
              <Pressable
                onPress={() => setChartTab('growth')}
                style={[styles.segmentPill, chartTab === 'growth' && styles.segmentPillActive]}
              >
                <T size="xs" bold color={chartTab === 'growth' ? colors.white : colors.primaryDark}>
                  Signups
                </T>
              </Pressable>
            </View>
          </View>

          {activeDay && (
            <View style={styles.calloutStrip}>
              <View style={styles.calloutLeft}>
                <Ionicons
                  name={chartTab === 'revenue' ? 'bar-chart' : 'trending-up'}
                  size={16}
                  color={colors.primary}
                />
                <T size="xs" bold color={colors.primaryDark}>
                  {activeDay.label}
                </T>
              </View>
              <T size="xs" bold color={colors.text}>
                {chartTab === 'revenue'
                  ? `₹${activeDay.revenueInr.toFixed(0)} · ${activeDay.paidOrders} paid order(s)`
                  : `${activeDay.newUsers} user(s) · ${activeDay.newFamilies} family(ies)`}
              </T>
            </View>
          )}

          {chartTab === 'growth' && (
            <View style={styles.legendRow}>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#2563EB' }]} />
                <T size="xs" color={colors.textSecondary}>New Users</T>
              </View>
              <View style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: '#059669' }]} />
                <T size="xs" color={colors.textSecondary}>New Families</T>
              </View>
            </View>
          )}

          <View style={styles.vChartArea}>
            {dailySeries.map((day) => {
              const isSelected = activeDay?.date === day.date;
              if (chartTab === 'revenue') {
                const hPct = day.revenueInr > 0 ? Math.max(12, Math.round((day.revenueInr / maxRevenueDay) * 100)) : 4;
                return (
                  <Pressable
                    key={day.date}
                    onPress={() => setSelectedDate(day.date)}
                    style={styles.vBarCol}
                  >
                    <T size={10} bold color={isSelected ? colors.primaryDark : colors.textMuted} numberOfLines={1}>
                      {day.revenueInr > 0 ? `₹${Math.round(day.revenueInr)}` : '0'}
                    </T>
                    <View style={styles.vBarTrack}>
                      <LinearGradient
                        colors={
                          day.revenueInr > 0
                            ? isSelected
                              ? ['#5B21B6', '#7C3AED']
                              : ['#7C3AED', '#A78BFA']
                            : ['#E5E7EB', '#E5E7EB']
                        }
                        style={[styles.vBarFill, { height: `${hPct}%` }]}
                      />
                    </View>
                    <T size={10} bold={isSelected} color={isSelected ? colors.primaryDark : colors.textMuted} numberOfLines={1}>
                      {day.label.split(' ')[0]}
                    </T>
                  </Pressable>
                );
              }

              const uPct = day.newUsers > 0 ? Math.max(12, Math.round((day.newUsers / maxGrowthDay) * 100)) : 5;
              const fPct = day.newFamilies > 0 ? Math.max(12, Math.round((day.newFamilies / maxGrowthDay) * 100)) : 5;
              return (
                <Pressable
                  key={day.date}
                  onPress={() => setSelectedDate(day.date)}
                  style={styles.vBarCol}
                >
                  <T size={10} bold color={isSelected ? colors.primaryDark : colors.textMuted} numberOfLines={1}>
                    {day.newUsers}/{day.newFamilies}
                  </T>
                  <View style={styles.dualBarTrack}>
                    <View style={styles.dualTrackSlot}>
                      <View
                        style={[
                          styles.dualBarFill,
                          {
                            height: `${uPct}%`,
                            backgroundColor: day.newUsers > 0 ? '#2563EB' : '#E5E7EB',
                          },
                        ]}
                      />
                    </View>
                    <View style={styles.dualTrackSlot}>
                      <View
                        style={[
                          styles.dualBarFill,
                          {
                            height: `${fPct}%`,
                            backgroundColor: day.newFamilies > 0 ? '#059669' : '#E5E7EB',
                          },
                        ]}
                      />
                    </View>
                  </View>
                  <T size={10} bold={isSelected} color={isSelected ? colors.primaryDark : colors.textMuted} numberOfLines={1}>
                    {day.label.split(' ')[0]}
                  </T>
                </Pressable>
              );
            })}
          </View>
        </Card>
      )}

      {/* Family Plan Distribution Segmented Ratio Bar */}
      {stats && (
        <Card style={styles.sectionCard}>
          <View style={styles.cardHeaderWrap}>
            <View style={{ flex: 1, minWidth: 150 }}>
              <T bold size="base">Family Plan Breakdown</T>
              <T size="xs" color={colors.textMuted}>{stats.totalFamilies} total families tracked</T>
            </View>
            <Badge label={`${paidPct}% Paid`} tone="success" />
          </View>

          <View style={styles.stackedBar}>
            {stats.paidFamilies > 0 && (
              <View style={[styles.stackSeg, { flex: stats.paidFamilies, backgroundColor: '#10B981' }]} />
            )}
            {stats.trialFamilies > 0 && (
              <View style={[styles.stackSeg, { flex: stats.trialFamilies, backgroundColor: '#7C3AED' }]} />
            )}
            {stats.expiredFamilies > 0 && (
              <View style={[styles.stackSeg, { flex: stats.expiredFamilies, backgroundColor: '#EF4444' }]} />
            )}
            {stats.totalFamilies === 0 && (
              <View style={[styles.stackSeg, { flex: 1, backgroundColor: colors.border }]} />
            )}
          </View>

          <View style={styles.distLegendGrid}>
            <View style={styles.distChip}>
              <View style={[styles.legendDot, { backgroundColor: '#10B981' }]} />
              <T size="xs" bold color={colors.text}>Paid: {stats.paidFamilies} ({paidPct}%)</T>
            </View>
            <View style={styles.distChip}>
              <View style={[styles.legendDot, { backgroundColor: '#7C3AED' }]} />
              <T size="xs" bold color={colors.text}>7-Day Trial: {stats.trialFamilies} ({trialPct}%)</T>
            </View>
            <View style={styles.distChip}>
              <View style={[styles.legendDot, { backgroundColor: '#EF4444' }]} />
              <T size="xs" bold color={colors.text}>Expired: {stats.expiredFamilies} ({expPct}%)</T>
            </View>
          </View>
        </Card>
      )}

      {/* Horizontal Bar Graphs: Plan Revenue Share + Ratings & Medicine Adherence */}
      <Card style={styles.sectionCard}>
        <T bold size="base" style={{ marginBottom: 2 }}>Plan Popularity &amp; Revenue Graph</T>
        <T size="xs" color={colors.textMuted} style={{ marginBottom: spacing.sm }}>
          Subscriptions &amp; revenue generated per plan
        </T>
        {planBreakdown.length === 0 ? (
          <T size="xs" color={colors.textMuted}>No subscriptions activated yet.</T>
        ) : (
          <View style={{ gap: 10 }}>
            {planBreakdown.map((pl) => {
              const metric = pl.revenueInr > 0 ? pl.revenueInr : pl.subscriptions;
              const pct = Math.max(8, Math.round((metric / maxPlanRev) * 100));
              return (
                <View key={pl.planCode} style={{ gap: 4 }}>
                  <View style={styles.hbarTop}>
                    <T size="xs" bold numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
                      {pl.planName} ({pl.subscriptions})
                    </T>
                    <T size="xs" bold color={colors.primaryDark}>₹{pl.revenueInr.toFixed(0)}</T>
                  </View>
                  <View style={styles.hbarTrack}>
                    <LinearGradient
                      colors={['#6D28D9', '#8B5CF6']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={[styles.hbarFill, { width: `${pct}%` }]}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </Card>

      <Card style={styles.sectionCard}>
        <T bold size="base" style={{ marginBottom: 2 }}>Feedback Ratings &amp; 7-Day Adherence</T>
        <T size="xs" color={colors.textMuted} style={{ marginBottom: spacing.sm }}>
          4-day user ratings &amp; recent medicine log rates
        </T>

        <View style={{ gap: 7, marginBottom: spacing.md }}>
          {ratingBreakdown.map((rb) => {
            const pct = rb.count > 0 ? Math.max(6, Math.round((rb.count / totalRatingVotes) * 100)) : 0;
            return (
              <View key={rb.rating} style={styles.starRow}>
                <T size="xs" bold style={{ width: 34 }}>{rb.rating} ★</T>
                <View style={styles.hbarTrack}>
                  <View
                    style={[
                      styles.hbarFill,
                      {
                        width: `${pct}%`,
                        backgroundColor: rb.rating >= 4 ? '#F59E0B' : rb.rating === 3 ? '#60A5FA' : '#F87171',
                      },
                    ]}
                  />
                </View>
                <T size="xs" color={colors.textMuted} style={{ width: 28, textAlign: 'right' }}>
                  {rb.count}
                </T>
              </View>
            );
          })}
        </View>

        <View style={styles.adhHeader}>
          <T size="xs" bold color={colors.textSecondary}>Medicine Adherence (Last 7 Days)</T>
          <T size="xs" bold color={colors.successDark}>
            {adhTaken + adhSkipped + adhMissed > 0
              ? `${Math.round((adhTaken / adhTotal) * 100)}% Taken`
              : 'No logs yet'}
          </T>
        </View>
        <View style={styles.stackedBar}>
          {adhTaken > 0 && <View style={[styles.stackSeg, { flex: adhTaken, backgroundColor: '#059669' }]} />}
          {adhSkipped > 0 && <View style={[styles.stackSeg, { flex: adhSkipped, backgroundColor: '#F59E0B' }]} />}
          {adhMissed > 0 && <View style={[styles.stackSeg, { flex: adhMissed, backgroundColor: '#DC2626' }]} />}
          {adhTaken + adhSkipped + adhMissed === 0 && (
            <View style={[styles.stackSeg, { flex: 1, backgroundColor: colors.border }]} />
          )}
        </View>
        <View style={styles.distLegendGrid}>
          <T size="xs" color={colors.successDark} bold>Taken: {adhTaken}</T>
          <T size="xs" color={colors.warningDark} bold>Skipped: {adhSkipped}</T>
          <T size="xs" color={colors.dangerDark} bold>Missed: {adhMissed}</T>
        </View>
      </Card>

      {/* Razorpay Real-Time Gateway Status Card */}
      <Card
        accent={gateway?.configured ? colors.success : colors.warning}
        onPress={() => router.push('/(admin)/payments')}
        style={styles.sectionCard}
      >
        <View style={styles.cardHeaderRow}>
          <View style={styles.gwIcon}>
            <Ionicons name="card" size={20} color={gateway?.configured ? colors.successDark : colors.warningDark} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <T bold size="sm">Razorpay Real-Time Gateway</T>
              <Badge
                label={gateway?.mode ?? 'UNCONFIGURED'}
                tone={gateway?.mode === 'LIVE' ? 'success' : gateway?.mode === 'TEST' ? 'primary' : 'warning'}
              />
            </View>
            <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
              {gateway?.configured
                ? `Active Key: ${gateway.keyId} · Tap to manage keys & live orders`
                : 'Tap here to add Razorpay Key ID & Secret for instant payments'}
            </T>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </View>
      </Card>

      {/* Quick Navigation Tiles */}
      <Card style={styles.sectionCard}>
        <T bold size="sm" style={{ marginBottom: spacing.sm }}>Admin Pages</T>
        <View style={styles.quickGrid}>
          <QuickBtn
            icon="people"
            label="Users & Families"
            color={colors.primary}
            bg={colors.primarySoft}
            onPress={() => router.push('/(admin)/users')}
          />
          <QuickBtn
            icon="pricetag"
            label="Plans & Locks"
            color={colors.successDark}
            bg={colors.successLight}
            onPress={() => router.push('/(admin)/plans')}
          />
          <QuickBtn
            icon="card"
            label="Razorpay & Logs"
            color="#1D4ED8"
            bg={colors.infoLight}
            onPress={() => router.push('/(admin)/payments')}
          />
          <QuickBtn
            icon="chatbox-ellipses"
            label="User Feedback"
            color={colors.warningDark}
            bg={colors.warningLight}
            onPress={() => router.push('/(admin)/feedback')}
          />
        </View>
      </Card>

      {/* Recent Subscriptions */}
      <Card style={styles.sectionCard}>
        <View style={styles.cardHeaderWrap}>
          <View style={{ flex: 1, minWidth: 140 }}>
            <T bold size="base">Recent Subscriptions</T>
            <T size="xs" color={colors.textMuted}>{allPayments.length} total plan activation(s)</T>
          </View>
          {allPayments.length > 5 && (
            <Button
              title={showAllPayments ? 'Top 5' : `All (${allPayments.length})`}
              size="sm"
              variant="secondary"
              onPress={() => setShowAllPayments((v) => !v)}
              style={{ flexShrink: 0 }}
            />
          )}
        </View>
        {allPayments.length === 0 ? (
          <T size="xs" color={colors.textMuted}>No subscriptions or Razorpay orders recorded yet.</T>
        ) : (
          visiblePayments.map((p, idx, arr) => (
            <View key={p.id} style={[styles.listRow, idx < arr.length - 1 && styles.divider]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size="sm" bold numberOfLines={1}>{p.familyName} · {p.planName}</T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>
                  {p.paidByName}{p.razorpayPaymentId ? ` · ${p.razorpayPaymentId}` : ''}
                </T>
                <T size="xs" color={colors.textMuted}>
                  {p.startsAt ? formatDate(p.startsAt) : '-'} → {p.expiresAt ? formatDate(p.expiresAt) : '-'}
                </T>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 4 }}>
                <T bold size="sm" color={colors.primaryDark}>₹{p.amountInr.toFixed(0)}</T>
                <Badge
                  label={p.status}
                  tone={p.status === 'ACTIVE' || p.status === 'GRANTED' ? 'success' : 'neutral'}
                />
              </View>
            </View>
          ))
        )}
      </Card>

      {/* Family Care Reports & Plans */}
      <Card style={styles.sectionCard}>
        <T bold size="base" style={{ marginBottom: 2 }}>
          Family Care Reports &amp; Plans ({reports?.families.length ?? 0})
        </T>
        <T size="xs" color={colors.textMuted} style={{ marginBottom: spacing.sm }}>
          Inspect daily adherence, export PDF reports, or manually manage a family plan.
        </T>
        {(reports?.families ?? []).map((f, idx, arr) => (
          <View key={f.id} style={[styles.familyRowCard, idx < arr.length - 1 && styles.divider]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="sm" bold numberOfLines={1}>{f.name} (#{f.id})</T>
              <T size="xs" color={colors.textMuted}>
                {f.memberCount} members · {f.medicineCount} meds · {f.openAlerts} open alerts
              </T>
            </View>
            <View style={styles.familyBtnRow}>
              <Button
                title="Report"
                size="sm"
                variant="outline"
                icon="analytics-outline"
                disabled={actionBusy}
                onPress={() => void inspectFamilyDay(f.id, f.name)}
                style={styles.flexBtn}
              />
              <Button
                title={pdfBusyId === f.id ? 'Saving...' : 'PDF'}
                size="sm"
                variant="secondary"
                icon="download-outline"
                disabled={pdfBusyId !== null}
                onPress={() => void exportFamilyPdf(f.id, f.name)}
                style={styles.flexBtn}
              />
              <Button
                title="Plan"
                size="sm"
                variant="primary"
                icon="card-outline"
                onPress={() =>
                  openPlanModal({
                    familyId: f.id,
                    familyName: f.name,
                    ownerName: f.name,
                    ownerEmail: `Family #${f.id}`,
                  })
                }
                style={styles.flexBtn}
              />
            </View>
          </View>
        ))}
      </Card>
    </AdminShell>
  );
}

function KpiCard({
  icon,
  label,
  value,
  sub,
  tone,
  bg,
  border,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  value: string;
  sub: string;
  tone: string;
  bg: string;
  border: string;
}) {
  return (
    <View style={[styles.kpiCard, { backgroundColor: bg, borderColor: border }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <T size="xs" bold color={colors.textSecondary} numberOfLines={1} style={{ flex: 1 }}>
          {label}
        </T>
        <Ionicons name={icon} size={16} color={tone} />
      </View>
      <T size="lg" bold color={tone} numberOfLines={1}>{value}</T>
      <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }} numberOfLines={1}>{sub}</T>
    </View>
  );
}

function QuickBtn({
  icon,
  label,
  color,
  bg,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  color: string;
  bg: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.quickBtn, { backgroundColor: bg }, pressed && { opacity: 0.8 }]}>
      <Ionicons name={icon} size={18} color={color} />
      <T size="xs" bold color={color} numberOfLines={1} style={{ flexShrink: 1 }}>{label}</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  kpiCard: {
    width: '48%',
    minWidth: 138,
    flexGrow: 1,
    borderRadius: radius,
    borderWidth: 1,
    padding: spacing.md,
    ...shadow,
  },
  sectionCard: {
    marginBottom: spacing.md,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  cardHeaderWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  segmentPillWrap: {
    flexDirection: 'row',
    backgroundColor: colors.primarySoft,
    borderRadius: 999,
    padding: 3,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    flexShrink: 0,
  },
  segmentPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  segmentPillActive: {
    backgroundColor: colors.primary,
  },
  calloutStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    backgroundColor: colors.primarySoft,
    borderRadius: 12,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    marginBottom: spacing.sm,
  },
  calloutLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.xs,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  vChartArea: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 6,
    paddingTop: spacing.xs,
  },
  vBarCol: {
    flex: 1,
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  vBarTrack: {
    width: '100%',
    maxWidth: 28,
    height: 112,
    backgroundColor: colors.surface,
    borderRadius: 10,
    justifyContent: 'flex-end',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  vBarFill: {
    width: '100%',
    borderRadius: 8,
  },
  dualBarTrack: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 3,
    width: '100%',
    height: 112,
    backgroundColor: colors.surface,
    borderRadius: 10,
    paddingHorizontal: 4,
    paddingBottom: 2,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dualTrackSlot: {
    flex: 1,
    height: '100%',
    justifyContent: 'flex-end',
  },
  dualBarFill: {
    width: '100%',
    borderRadius: 4,
  },
  stackedBar: {
    flexDirection: 'row',
    height: 14,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    gap: 2,
    marginBottom: spacing.sm,
  },
  stackSeg: {
    height: '100%',
    borderRadius: 999,
  },
  distLegendGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  distChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  hbarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  hbarTrack: {
    flex: 1,
    height: 10,
    backgroundColor: colors.surface,
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  hbarFill: {
    height: '100%',
    borderRadius: 999,
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  adhHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  gwIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  quickBtn: {
    width: '48%',
    minWidth: 138,
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    borderRadius: 12,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 10,
  },
  familyRowCard: {
    paddingVertical: 10,
    gap: spacing.xs,
  },
  familyBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: 6,
  },
  flexBtn: {
    flexGrow: 1,
    minWidth: 90,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
});
