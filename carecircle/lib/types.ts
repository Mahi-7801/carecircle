/** Entity types mirroring the CareCircle API contract (lib/api.ts). */

export interface User {
  id: number;
  email: string;
  phone?: string | null;
  role?: 'user' | 'admin';
  fullName: string;
  avatarUrl?: string | null;
  locale?: string;
  timezone?: string;
  easyMode?: boolean;
  ttsEnabled?: boolean;
  heartConditionSafe?: boolean;
  heartSafetyAnswered?: boolean;
  soundVolume?: number;
}

export interface Family {
  id: number;
  name: string;
  members?: FamilyMember[];
}

export type MemberRole = 'ADMIN' | 'CAREGIVER' | 'MEMBER' | 'SENIOR';
export type MemberStatus = 'PENDING' | 'ACTIVE' | 'REMOVED';

export interface FamilyMember {
  id: number;
  userId: number;
  role: MemberRole;
  status: MemberStatus;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  avatarUrl?: string | null;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
  refreshToken: string;
}

export interface ListResponse<T> {
  items: T[];
  total?: number;
}

export interface Medicine {
  id: number;
  familyId?: number;
  name: string;
  dosage?: string | null;
  instructions?: string | null;
  foodNote?: string | null;
  doctorName?: string | null;
  imageUrl?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
  status?: 'ACTIVE' | 'PAUSED' | 'ENDED';
  seniorUserId?: number | null;
  seniorName?: string | null;
  scheduleCount?: number;
  createdAt?: string;
  schedules?: MedicineSchedule[];
}

export type Recurrence = 'DAILY' | 'WEEKDAYS' | 'CUSTOM';

export interface MedicineSchedule {
  id: number;
  medicineId?: number;
  label?: string | null;
  timeOfDay: string;
  recurrence: Recurrence;
  weekdays?: number[] | null;
  startDate?: string | null;
  endDate?: string | null;
  status?: 'ACTIVE' | 'PAUSED';
}

export type OccurrenceStatus =
  | 'SCHEDULED'
  | 'NOTIFIED'
  | 'CONFIRMED'
  | 'MISSED'
  | 'CANCELLED';

export interface TodayOccurrence {
  occurrenceId: number;
  medicineId: number;
  name: string;
  dosage?: string | null;
  foodNote?: string | null;
  imageUrl?: string | null;
  scheduledAt?: string | null;
  status: OccurrenceStatus;
  time?: string | null;
  takenBy?: string | number | null;
  takenAt?: string | null;
}

export type AlertStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'CALL_PENDING'
  | 'FOLLOW_UP_REQUIRED'
  | 'MEDICINE_CONFIRMED'
  | 'UNCONFIRMED'
  | 'ESCALATED'
  | 'CANCELLED'
  | 'RESOLVED';

export interface Alert {
  id: number;
  familyId?: number;
  familyName?: string;
  occurrenceId?: number;
  medicineId?: number;
  type?: string;
  status: AlertStatus;
  escalationLevel?: number;
  acceptanceStatus?: 'PENDING' | 'ACCEPTED';
  acceptedBy?: string | null;
  acceptedAt?: string | null;
  callOutcome?: string | null;
  responseCategory?: string | null;
  followupAt?: string | null;
  screenshotAttached?: boolean;
  medicineStatus?: string | null;
  resolvedAt?: string | null;
  scheduledAt?: string | null;
  deadlineAt?: string | null;
  escalatedAt?: string | null;
  medicine?: {
    id?: number;
    name?: string;
    dosage?: string | null;
    foodNote?: string | null;
    imageUrl?: string | null;
  } | null;
  medicineName?: string | null;
  dosage?: string | null;
  foodNote?: string | null;
  imageUrl?: string | null;
  seniorUserId?: number | null;
  seniorName?: string | null;
  seniorPhone?: string | null;
  occurrenceStatus?: string | null;
  createdAt?: string;
}

export interface AlertEvent {
  id: number;
  alertId?: number;
  type?: string;
  message?: string | null;
  createdAt?: string;
}

export interface AlertAcceptance {
  memberId: number;
  memberName: string;
  acceptedAt: string;
}

export interface CallRecord {
  id: number;
  memberId?: number;
  memberName?: string | null;
  callOutcome?: CallOutcome;
  outcome?: CallOutcome;
  responseCategory?: string | null;
  notes?: string | null;
  attemptedAt?: string | null;
  submittedAt?: string | null;
  hasEvidence?: boolean;
  evidenceCount?: number;
  createdAt?: string;
  calledAt?: string;
}

export type CallOutcome = 'ANSWERED' | 'NO_ANSWER' | 'UNABLE_TO_CALL' | 'FOLLOW_UP_REQUIRED';

export type ResolveMedicineStatus = 'CONFIRMED' | 'UNCONFIRMED' | 'FOLLOW_UP_REQUIRED';

export interface AlertDetail {
  alert: Alert;
  events?: AlertEvent[];
  acceptance?: AlertAcceptance | null;
  confirmedByName?: string | null;
  calls?: CallRecord[];
  canAccept?: boolean;
}

export type CheckInPeriod = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export type CheckInStatus = 'EXPECTED' | 'SUBMITTED' | 'OVERDUE';

export interface CheckIn {
  id: number;
  familyId?: number;
  userId?: number;
  fullName?: string | null;
  avatarUrl?: string | null;
  period: CheckInPeriod;
  expectedAt?: string | null;
  status: CheckInStatus;
  response?: 'FINE' | 'NEEDS_HELP' | null;
  note?: string | null;
  respondedAt?: string | null;
  createdAt?: string;
}

export type EmergencyStatus = 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_ALARM';

export interface EmergencyEvent {
  id: number;
  familyId?: number;
  familyName?: string;
  userId?: number;
  triggeredByName?: string | null;
  fullName?: string | null;
  type?: string;
  status: EmergencyStatus;
  message?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  locationShared?: boolean;
  locationAddress?: string | null;
  locationUpdatedAt?: string | null;
  createdAt?: string | null;
  ackAt?: string | null;
  resolvedAt?: string | null;
}

export interface Doctor {
  id: number;
  name: string;
  specialty?: string | null;
  hospital?: string | null;
  phone?: string | null;
  email?: string | null;
  doctorUserId?: number | null;
  linked?: boolean;
  avatarUrl?: string | null;
  notes?: string | null;
}

export type AppointmentStatus = 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' | 'MISSED';

export interface Appointment {
  id: number;
  doctorId?: number | null;
  doctorName?: string | null;
  doctorPhone?: string | null;
  doctorUserId?: number | null;
  specialty?: string | null;
  hospital?: string | null;
  appointmentAt: string;
  reason?: string | null;
  notes?: string | null;
  status: AppointmentStatus;
  remindBeforeMin?: number | null;
}

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface CareTask {
  id: number;
  title: string;
  description?: string | null;
  assignedTo?: number | null;
  assignedToName?: string | null;
  dueAt?: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  completedAt?: string | null;
  createdAt?: string;
}

export type HealthKind = string;

export interface HealthRecord {
  id: number;
  userId?: number;
  userName?: string | null;
  kind: HealthKind;
  valueNum1?: number | null;
  valueNum2?: number | null;
  unit?: string | null;
  note?: string | null;
  measuredAt: string;
}

export type ExpenseCategory = string;

export interface Expense {
  id: number;
  category: ExpenseCategory;
  amount: number | string;
  spentOn: string;
  paidBy?: number | null;
  paidByName?: string | null;
  description?: string | null;
  notes?: string | null;
}

export type ShiftStatus = 'SCHEDULED' | 'ACTIVE' | 'COMPLETED' | 'SWAPPED' | 'CANCELLED';

export interface CareShift {
  id: number;
  memberId: number;
  memberName?: string | null;
  startsAt: string;
  endsAt: string;
  status: ShiftStatus;
  notes?: string | null;
}

export type DocumentCategory = string;

export interface MedicalDocument {
  id: number;
  title: string;
  category: DocumentCategory;
  fileName?: string | null;
  contentType?: string | null;
  sizeBytes?: number | null;
  fileUrl?: string | null;
  uploadedByName?: string | null;
  isRevoked?: boolean;
  createdAt?: string;
}

export interface Overview {
  serverTime?: string;
  family: { id: number; name: string };
  todayMedicines: TodayOccurrence[];
  activeAlerts: Alert[];
  pendingTasks: CareTask[];
  upcomingAppointments: Appointment[];
  lowStock: { id: number; name: string; quantity: number | string; unit?: string | null; refillThreshold?: number | string }[];
  pendingCheckIns: { id: number; period: CheckInPeriod; expectedAt?: string | null }[];
  todayCheckIns?: CheckIn[];
  memberCount: number;
}

export interface DailyReport {
  date: string;
  medicines: { id: number; medicine_id: number; name: string; dosage?: string | null; image_url?: string | null; scheduled_at: string; status: string; confirmed_by_name?: string | null }[];
  alerts: { id: number; status: string; scheduled_at: string; medicine_name?: string; senior_name?: string; accepted_by_name?: string | null; escalation_level?: number }[];
  checkins: { id: number; period: string; expected_at: string; status: string; response?: string | null; member_name?: string | null }[];
  tasks: { id: number; title: string; status: string; priority: string; due_at?: string | null; assigned_to_name?: string | null }[];
  appointments: { id: number; doctor_name?: string | null; appointment_at: string; reason?: string | null; status: string }[];
  expenses: { id: number; category: string; amount: string | number; description?: string | null }[];
  shifts: { id: number; starts_at: string; ends_at: string; status: string; member_name?: string | null }[];
  health: { id: number; kind: string; value_num1: number | null; value_num2?: number | null; unit?: string | null; measured_at: string; member_name?: string | null }[];
  missing: { kind: string; label: string; detail: string }[];
}

export interface Invite {
  token: string;
  expiresAt?: string | null;
  url?: string | null;
}

export type ChatMessageKind = 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'CALL';

export interface ChatPresence {
  online: boolean;
  onlineSince?: string | null;
  lastSeenAt?: string | null;
}

export interface ChatMessage {
  id: number;
  familyId: number;
  senderId: number;
  recipientId: number | null;
  senderName: string;
  senderAvatarUrl?: string | null;
  kind: ChatMessageKind;
  body?: string | null;
  mediaUrl?: string | null;
  mediaKey?: string | null;
  mediaName?: string | null;
  mediaMime?: string | null;
  mediaSize?: number | null;
  durationSec?: number | null;
  createdAt?: string | null;
}

export interface ChatThread {
  peerId: number;
  fullName: string;
  role: MemberRole | 'DOCTOR';
  isDoctor?: boolean;
  doctorId?: number | null;
  specialty?: string | null;
  hospital?: string | null;
  phone?: string | null;
  avatarUrl?: string | null;
  online: boolean;
  onlineSince?: string | null;
  lastSeenAt?: string | null;
  lastMessage: ChatMessage | null;
  unreadCount: number;
}

export type ChatCallType = 'VIDEO' | 'AUDIO';
export type ChatCallStatus = 'RINGING' | 'ACTIVE' | 'ENDED' | 'DECLINED' | 'MISSED';

export interface ChatCall {
  id: number;
  familyId: number;
  familyName?: string;
  callerId: number;
  callerName: string;
  callerAvatarUrl?: string | null;
  calleeId: number | null;
  calleeName?: string | null;
  callType: ChatCallType;
  status: ChatCallStatus;
  startedAt?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
}

export interface ChatInbox {
  onlineUserIds: number[];
  presence?: Record<number, ChatPresence>;
  totalUnread: number;
  group: {
    peerId: number;
    title: string;
    lastMessage: ChatMessage | null;
    unreadCount: number;
  };
  threads: ChatThread[];
  activeCalls: ChatCall[];
  activeSos?: EmergencyEvent[];
}

export interface MedicineReminderEvent {
  occurrenceId: number;
  alertId?: number | null;
  medicineId: number;
  familyId: number;
  medicineName: string;
  dosage?: string | null;
  foodNote?: string | null;
  instructions?: string | null;
  imageUrl?: string | null;
  seniorName?: string | null;
  familyName?: string | null;
  scheduledAt: string;
  timeLabel: string;
}

export interface AppointmentReminderEvent {
  appointmentId: number;
  familyId: number;
  familyName?: string | null;
  doctorId?: number | null;
  doctorUserId?: number | null;
  doctorName: string;
  doctorPhone?: string | null;
  specialty?: string | null;
  hospital?: string | null;
  appointmentAt: string;
  timeLabel: string;
  reason?: string | null;
  remindKind: 'DUE' | 'UPCOMING';
}

export interface DeviceUpcomingScheduleItem {
  dedupeKey: string;
  kind: 'MEDICINE' | 'APPOINTMENT_DUE' | 'APPOINTMENT_UPCOMING' | 'TASK_DUE';
  familyId: number;
  familyName: string | null;
  occurrenceId?: number;
  appointmentId?: number;
  medicineId?: number;
  taskId?: number;
  triggerAtUtcMs: number;
  scheduledAt: string;
  timeLabel: string;
  title: string;
  body: string;
  spokenText: string;
  payload:
    | { type: 'alert:medicine'; familyId: number; reminder: MedicineReminderEvent }
    | { type: 'alert:appointment'; familyId: number; appointment: AppointmentReminderEvent }
    | ({ type: 'alert:voice_notice'; familyId: number } & Partial<FamilyVoiceNoticeEvent>);
}

export type FeatureKey =
  | 'voiceReminders'
  | 'languageSwitch'
  | 'pdfExport'
  | 'backgroundReminders'
  | 'chatText'
  | 'chatMedia'
  | 'chatCalls';

export type FeatureLockMap = Record<FeatureKey, boolean>;

export interface SubscriptionPlan {
  id: number;
  code: string;
  name: string;
  description: string | null;
  durationDays: number;
  priceInr: number;
  originalPriceInr: number | null;
  offerLabel: string | null;
  maxMembers: number | null;
  isActive: boolean;
  sortOrder: number;
  updatedAt?: string | null;
}

export interface UserEntitlement {
  serverTime: string;
  userId: number;
  role: 'user' | 'admin';
  familyId: number | null;
  familyName: string | null;
  planStatus: 'ADMIN' | 'PAID' | 'TRIAL' | 'EXPIRED';
  planCode: string | null;
  planName: string;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  trialStartedAt: string;
  trialEndsAt: string;
  trialDays: number;
  trialMaxMembers?: number;
  maxMembers?: number | null;
  activeMemberCount?: number;
  canAddMoreMembers?: boolean;
  isFamilyBuyerOrAdmin?: boolean;
  familyBuyerName?: string | null;
  feedbackPromptDays: number;
  hasFullAccess: boolean;
  features: FeatureLockMap;
  locks: FeatureLockMap;
  offerBannerText: string;
  razorpayConfigured: boolean;
  hasSubmittedFeedback: boolean;
  shouldAskFeedback: boolean;
}

export interface PaymentHistoryItem {
  id: number;
  planCode: string;
  planName: string;
  amountInr: number;
  durationDays: number;
  status: string;
  startsAt: string | null;
  expiresAt: string | null;
  razorpayPaymentId?: string | null;
  paidByName?: string | null;
  createdAt?: string | null;
}

export interface BillingStatusResponse {
  entitlement: UserEntitlement;
  plans: SubscriptionPlan[];
  paymentHistory: PaymentHistoryItem[];
}

export interface AppBillingConfig {
  trialDays: number;
  trialMaxMembers?: number;
  feedbackPromptDays: number;
  offerBannerText: string;
  locks: FeatureLockMap;
}

export interface AdminOverviewStats {
  totalUsers: number;
  activeUsers: number;
  totalFamilies: number;
  paidFamilies: number;
  trialFamilies: number;
  expiredFamilies: number;
  totalRevenueInr: number;
  paidOrders: number;
  totalFeedback: number;
  avgRating: number;
  newFeedback: number;
  activeMedicines: number;
  openAlerts: number;
  activeSos: number;
}

export interface AdminDailyChartPoint {
  date: string;
  label: string;
  newUsers: number;
  newFamilies: number;
  revenueInr: number;
  paidOrders: number;
}

export interface AdminPlanBreakdownPoint {
  planCode: string;
  planName: string;
  subscriptions: number;
  revenueInr: number;
}

export interface AdminRatingPoint {
  rating: number;
  count: number;
}

export interface AdminOverviewCharts {
  dailySeries: AdminDailyChartPoint[];
  planBreakdown: AdminPlanBreakdownPoint[];
  ratingBreakdown: AdminRatingPoint[];
  adherence: {
    taken: number;
    skipped: number;
    missed: number;
  };
}

export interface AdminUserFamilyMembership {
  familyId: number;
  familyName: string;
  memberRole: string;
  joinedAt: string | null;
}

export interface AdminFamilyMemberItem {
  userId: number;
  email: string;
  phone: string | null;
  fullName: string;
  avatarUrl: string | null;
  status: string;
  accountRole: 'user' | 'admin';
  memberRole: string;
  joinedAt: string | null;
  feedbackRating: number | null;
}

export interface AdminFamilyGroup {
  id: number;
  name: string;
  timezone: string;
  createdAt: string | null;
  ownerUserId?: number | null;
  ownerName?: string;
  ownerEmail?: string | null;
  paidByUserId?: number | null;
  paidByName?: string | null;
  planPriceInr?: number | null;
  maxMembers?: number | null;
  planStatus: 'PAID' | 'TRIAL' | 'EXPIRED';
  planCode: string | null;
  planName: string;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  trialEndsAt: string | null;
  memberCount: number;
  members: AdminFamilyMemberItem[];
}

export interface AdminUserItem {
  id: number;
  email: string;
  phone: string | null;
  role: 'user' | 'admin';
  status: string;
  locale: string;
  fullName: string;
  avatarUrl: string | null;
  firstSeenAt: string | null;
  createdAt: string | null;
  familyId: number | null;
  familyName: string | null;
  families?: AdminUserFamilyMembership[];
  planStatus: 'ADMIN' | 'PAID' | 'TRIAL' | 'EXPIRED';
  planCode: string | null;
  planName: string;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  trialEndsAt: string | null;
  feedbackRating: number | null;
}

export interface AdminGatewayStatus {
  configured: boolean;
  keyId: string;
  hasKeySecret: boolean;
  hasWebhookSecret: boolean;
  mode: 'LIVE' | 'TEST' | 'UNCONFIGURED';
  source: 'admin' | 'env' | 'none';
}

export interface AdminPaymentOrderItem {
  id: number;
  familyId: number;
  familyName: string;
  userId: number;
  userName: string;
  userEmail: string | null;
  planCode: string;
  amountInr: number;
  currency: string;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  paymentLinkId: string | null;
  checkoutUrl: string | null;
  status: 'CREATED' | 'PAID' | 'FAILED';
  paidAt: string | null;
  createdAt: string | null;
}

export interface AdminFeedbackItem {
  id: number;
  userId: number;
  familyId: number | null;
  familyName: string | null;
  fullName: string;
  email: string;
  phone: string | null;
  rating: number;
  category: string;
  comment: string | null;
  status: 'NEW' | 'REVIEWED' | 'RESOLVED';
  adminNote: string | null;
  createdAt: string | null;
}

export interface FamilyVoiceNoticeEvent {
  noticeKind:
    | 'APPOINTMENT_CREATED'
    | 'TASK_ASSIGNED'
    | 'TASK_DUE'
    | 'EXPENSE_ADDED'
    | 'DOCUMENT_ADDED'
    | 'CHECKIN_OVERDUE'
    | string;
  familyId: number;
  title: string;
  body: string;
  spokenText: string;
  actorName?: string | null;
  memberName?: string | null;
  period?: string | null;
  familyName?: string | null;
  doctorName?: string | null;
  hospital?: string | null;
  reason?: string | null;
  dateStr?: string | null;
  timeLabel?: string | null;
  taskId?: number | null;
  taskTitle?: string | null;
  priority?: string | null;
  category?: string | null;
  amount?: number | null;
  docTitle?: string | null;
  route?: string | null;
}
