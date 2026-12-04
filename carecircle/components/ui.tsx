import Ionicons from '@expo/vector-icons/Ionicons';
import { Image as ExpoImage } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text as RNText,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { errorMessage } from '../lib/api';
import { resolveMediaUrl } from '../lib/config';
import { useLang } from '../lib/lang';
import { getLocalAvatarPreview } from '../lib/profilePhoto';
import { colors, CONTENT_MAX_WIDTH, font, MODAL_MAX_WIDTH, radius, shadow, shadowPrimary, shadowStrong, spacing } from '../lib/theme';

/* ------------------------------------------------------------------ Text */

type TextProps = {
  children?: React.ReactNode;
  size?: keyof typeof font | number;
  color?: string;
  bold?: boolean;
  semibold?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  align?: 'auto' | 'left' | 'center' | 'right';
  onPress?: () => void;
  selectable?: boolean;
};

/** App typography wrapper around React Native Text. */
export function T({ children, size = 'base', color, bold, semibold, style, numberOfLines, align, onPress, selectable }: TextProps) {
  const numeric = typeof size === 'number' ? size : font[size];
  return (
    <RNText
      onPress={onPress}
      numberOfLines={numberOfLines}
      selectable={selectable}
      suppressHighlighting={!onPress}
      style={[
        styles.text,
        { fontSize: numeric, color: color ?? colors.text, textAlign: align },
        semibold && styles.semibold,
        bold && styles.bold,
        style,
      ]}
    >
      {children}
    </RNText>
  );
}

/** Computes a safe top inset so headings never collide with the status bar. */
export function safeTopInset(insetsTop: number): number {
  const androidHeight = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 0;
  return Math.max(insetsTop, androidHeight);
}

/* ---------------------------------------------------------------- Screen */

export function Screen({
  children,
  scroll = true,
  padded = true,
  style,
  refreshControl,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
  refreshControl?: React.ComponentProps<typeof ScrollView>['refreshControl'];
}) {
  const insets = useSafeAreaInsets();
  const topInset = safeTopInset(insets.top);
  const body = (
    <View style={[scroll ? styles.screenBody : styles.screenBodyFlex, padded && styles.padded, style]}>
      {children}
    </View>
  );
  return (
    <View style={[styles.screen, { paddingTop: topInset }]}>
      <StatusBar barStyle="dark-content" />
      {scroll ? (
        <ScrollView
          contentContainerStyle={[styles.scrollContent, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
        >
          {body}
        </ScrollView>
      ) : (
        body
      )}
    </View>
  );
}

/* ------------------------------------------------------------ PageHeader */

export function RefreshIconButton({
  onPress,
  refreshing = false,
}: {
  onPress: () => void;
  refreshing?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={refreshing}
      hitSlop={10}
      style={({ pressed }) => [styles.refreshIconBtn, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel="Refresh"
    >
      {refreshing ? (
        <ActivityIndicator size="small" color={colors.primary} />
      ) : (
        <Ionicons name="refresh" size={18} color={colors.primary} />
      )}
    </Pressable>
  );
}

export function PageHeader({
  title,
  subtitle,
  back = true,
  onBack,
  right,
  onRefresh,
  refreshing = false,
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
  onBack?: () => void;
  right?: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/home');
  };
  return (
    <View style={styles.pageHeader}>
      {back && (
        <Pressable
          onPress={handleBack}
          hitSlop={10}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={20} color={colors.text} />
        </Pressable>
      )}
      <View style={styles.pageHeaderCenter}>
        <T size="xl" bold numberOfLines={1}>
          {title}
        </T>
        {subtitle ? (
          <T size="xs" color={colors.textMuted} numberOfLines={1} style={styles.pageHeaderSub}>
            {subtitle}
          </T>
        ) : null}
      </View>
      {onRefresh ? <RefreshIconButton onPress={onRefresh} refreshing={refreshing} /> : null}
      {right ? <View style={styles.pageHeaderRight}>{right}</View> : null}
    </View>
  );
}

/* --------------------------------------------------------------- Button */

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'danger' | 'success' | 'ghost';

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  loading?: boolean;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  full?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled,
  loading,
  icon,
  full,
  style,
}: ButtonProps) {
  const palette = {
    primary: { bg: colors.primary, fg: '#FFFFFF', border: 'transparent', elev: shadowPrimary },
    secondary: { bg: colors.primaryLight, fg: colors.primaryDark, border: colors.primaryBorder, elev: undefined },
    outline: { bg: colors.card, fg: colors.primary, border: colors.primaryBorder, elev: undefined },
    danger: { bg: colors.danger, fg: '#FFFFFF', border: 'transparent', elev: shadow },
    success: { bg: colors.success, fg: '#FFFFFF', border: 'transparent', elev: shadow },
    ghost: { bg: 'transparent', fg: colors.primary, border: 'transparent', elev: undefined },
  }[variant];

  const baseHeight = size === 'sm' ? 38 : size === 'lg' ? 54 : 48;
  const padH = size === 'sm' ? spacing.md : size === 'lg' ? spacing.xl : spacing.lg;
  const textSize = size === 'sm' ? 'xs' : size === 'lg' ? 'md' : 'base';
  const iconSize = size === 'sm' ? 15 : size === 'lg' ? 21 : 19;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      android_ripple={disabled ? undefined : { color: 'rgba(109, 40, 217, 0.14)' }}
      style={({ pressed }) => [
        styles.button,
        palette.elev,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
          borderWidth: palette.border === 'transparent' ? 0 : 1.5,
          minHeight: baseHeight,
          paddingHorizontal: padH,
          opacity: disabled ? 0.45 : pressed ? 0.84 : 1,
        },
        full && styles.full,
        style,
      ]}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      <View style={styles.buttonRow}>
        {loading ? (
          <ActivityIndicator color={palette.fg} size="small" />
        ) : (
          <>
            {icon && <Ionicons name={icon} size={iconSize} color={palette.fg} style={styles.buttonIcon} />}
            <T size={textSize} bold color={palette.fg} numberOfLines={1} style={styles.buttonLabel}>
              {title}
            </T>
          </>
        )}
      </View>
    </Pressable>
  );
}

/* ----------------------------------------------------------------- Card */

export function Card({
  children,
  style,
  onPress,
  accent,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  accent?: string;
}) {
  const inner = (
    <View
      style={[
        styles.card,
        accent ? { borderLeftWidth: 4, borderLeftColor: accent } : undefined,
        style,
      ]}
    >
      {children}
    </View>
  );
  return onPress ? (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: 'rgba(109, 40, 217, 0.08)' }}
      style={({ pressed }) => [pressed && { opacity: 0.88 }]}
    >
      {inner}
    </Pressable>
  ) : (
    inner
  );
}

/* --------------------------------------------------------------- Banner */

export function Banner({
  message,
  tone = 'info',
  onDismiss,
}: {
  message: string;
  tone?: 'success' | 'danger' | 'warning' | 'info';
  onDismiss?: () => void;
}) {
  const map = {
    success: { bg: colors.successLight, fg: colors.successDark, border: '#A7F3D0', icon: 'checkmark-circle' as const },
    danger: { bg: colors.dangerLight, fg: colors.dangerDark, border: '#FECACA', icon: 'alert-circle' as const },
    warning: { bg: colors.warningLight, fg: colors.warningDark, border: '#FDE68A', icon: 'warning' as const },
    info: { bg: colors.infoLight, fg: colors.infoDark, border: '#BFDBFE', icon: 'information-circle' as const },
  }[tone];

  return (
    <View style={[styles.banner, { backgroundColor: map.bg, borderColor: map.border }]}>
      <Ionicons name={map.icon} size={20} color={map.fg} />
      <T size="sm" bold color={map.fg} style={styles.flex1}>
        {message}
      </T>
      {onDismiss && (
        <Pressable onPress={onDismiss} hitSlop={8}>
          <Ionicons name="close" size={18} color={map.fg} />
        </Pressable>
      )}
    </View>
  );
}

/* ----------------------------------------------------------- ModalSheet */

export function ModalSheet({
  visible,
  onClose,
  title,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.modalBackdrop}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.modalBox}>
          <View style={styles.modalHeader}>
            <T size="lg" bold style={styles.flex1}>
              {title}
            </T>
            <Pressable onPress={onClose} hitSlop={10} style={styles.modalCloseBtn}>
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
          </View>
          <ScrollView
            style={{ flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={{ paddingBottom: spacing.md }}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/* ----------------------------------------------------------------- Input */

export function Input({
  label,
  value,
  onChangeText,
  placeholder,
  secure,
  keyboardType,
  multiline,
  error,
  editable = true,
  autoCapitalize,
  icon,
  right,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  keyboardType?: 'default' | 'email-address' | 'phone-pad' | 'numeric' | 'decimal-pad';
  multiline?: boolean;
  error?: string | null;
  editable?: boolean;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  right?: React.ReactNode;
}) {
  const [focused, setFocused] = React.useState(false);
  return (
    <View style={styles.inputWrap}>
      {label ? (
        <T size="sm" semibold color={colors.textSecondary}>
          {label}
        </T>
      ) : null}
      <View style={[styles.inputBox, !label && styles.inputBoxNoLabel]}>
        {icon && (
          <Ionicons
            name={icon}
            size={20}
            color={focused ? colors.primary : colors.textMuted}
            style={styles.inputIcon}
          />
        )}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor="#9CA3AF"
          secureTextEntry={secure}
          keyboardType={keyboardType}
          multiline={multiline}
          editable={editable}
          autoCapitalize={autoCapitalize}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[
            styles.input,
            focused && styles.inputFocused,
            icon ? styles.inputWithIcon : undefined,
            right ? styles.inputWithRight : undefined,
            multiline ? styles.inputMultiline : undefined,
            error ? styles.inputError : undefined,
            !editable ? styles.inputDisabled : undefined,
          ]}
        />
        {right && <View style={styles.inputRight}>{right}</View>}
      </View>
      {error && (
        <T size="xs" color={colors.danger} style={{ marginTop: 4 }}>
          {error}
        </T>
      )}
    </View>
  );
}

/* ---------------------------------------------------------------- Select */

export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = React.useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <View style={styles.inputWrap}>
      <T size="sm" semibold color={colors.textSecondary}>
        {label}
      </T>
      <Pressable
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.selectTrigger, pressed && { borderColor: colors.primary }]}
      >
        <T color={current ? colors.text : colors.textMuted} numberOfLines={1} style={styles.selectValueText}>
          {current?.label ?? t('common.select')}
        </T>
        <Ionicons name="chevron-down" size={18} color={colors.primary} style={{ flexShrink: 0 }} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <T size="lg" bold style={styles.flex1}>
                {label}
              </T>
              <Pressable onPress={() => setOpen(false)} hitSlop={10} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </Pressable>
            </View>
            <ScrollView style={styles.modalList} showsVerticalScrollIndicator={false}>
              {options.map((o) => {
                const active = o.value === value;
                return (
                  <Pressable
                    key={o.value}
                    onPress={() => {
                      onChange(o.value);
                      setOpen(false);
                    }}
                    style={({ pressed }) => [
                      styles.modalItem,
                      active && styles.modalItemActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <T color={active ? colors.primary : colors.text} bold={active} style={styles.selectValueText}>
                      {o.label}
                    </T>
                    {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} style={{ flexShrink: 0 }} />}
                  </Pressable>
                );
              })}
            </ScrollView>
            <Button title={t('common.close')} variant="secondary" onPress={() => setOpen(false)} full />
          </View>
        </View>
      </Modal>
    </View>
  );
}

/* ----------------------------------------------------------- ComboSelect */

/** Hybrid dropdown + quick preset chips + custom text input (supports picking OR free typing). */
export function ComboSelect({
  label,
  value,
  options,
  onChange,
  placeholder,
  icon = 'pricetag-outline',
  onPresetSelect,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  placeholder?: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPresetSelect?: (v: string) => void;
}) {
  const { t } = useLang();
  const [open, setOpen] = React.useState(false);
  const matched = options.find((o) => o.value === value);
  const customText = matched ? '' : value;

  const choose = (v: string) => {
    onChange(v);
    onPresetSelect?.(v);
    setOpen(false);
  };

  return (
    <View style={styles.inputWrap}>
      <T size="sm" semibold color={colors.textSecondary}>
        {label}
      </T>
      <Pressable
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.selectTrigger, pressed && { borderColor: colors.primary }]}
      >
        <T color={value ? colors.text : colors.textMuted} numberOfLines={1} style={styles.selectValueText}>
          {matched?.label ?? (value.trim() ? value : t('common.select'))}
        </T>
        <Ionicons name="chevron-down" size={18} color={colors.primary} style={{ flexShrink: 0 }} />
      </Pressable>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.comboChipRow}
        keyboardShouldPersistTaps="handled"
      >
        {options.map((o) => {
          const active = o.value === value;
          return (
            <Pressable
              key={o.value}
              onPress={() => choose(o.value)}
              style={({ pressed }) => [styles.comboChip, active && styles.comboChipActive, pressed && styles.pressed]}
            >
              <T size="xs" bold={active} color={active ? '#FFFFFF' : colors.primaryDark}>
                {o.label}
              </T>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={[styles.inputBox, { marginTop: 6 }]}>
        <Ionicons
          name={icon}
          size={18}
          color={!matched && Boolean(value.trim()) ? colors.primary : colors.textMuted}
          style={[styles.inputIcon, { top: 12 }]}
        />
        <TextInput
          value={customText}
          onChangeText={(txt) => onChange(txt)}
          placeholder={placeholder ?? t('common.typeCustomOrPick')}
          placeholderTextColor="#9CA3AF"
          style={[
            styles.input,
            styles.inputWithIcon,
            { minHeight: 44, paddingVertical: 8 },
            !matched && Boolean(value.trim()) ? styles.inputFocused : undefined,
          ]}
        />
      </View>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <T size="lg" bold style={styles.flex1}>
                {label}
              </T>
              <Pressable onPress={() => setOpen(false)} hitSlop={10} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </Pressable>
            </View>
            <ScrollView style={styles.modalList} showsVerticalScrollIndicator={false}>
              {options.map((o) => {
                const active = o.value === value;
                return (
                  <Pressable
                    key={o.value}
                    onPress={() => choose(o.value)}
                    style={({ pressed }) => [styles.modalItem, active && styles.modalItemActive, pressed && styles.pressed]}
                  >
                    <T color={active ? colors.primary : colors.text} bold={active} style={styles.selectValueText}>
                      {o.label}
                    </T>
                    {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} style={{ flexShrink: 0 }} />}
                  </Pressable>
                );
              })}
            </ScrollView>
            <Button title={t('common.close')} variant="secondary" onPress={() => setOpen(false)} full />
          </View>
        </View>
      </Modal>
    </View>
  );
}

/* ---------------------------------------------------------------- Badge */

export function Badge({
  label,
  tone = 'info',
}: {
  label: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral' | 'primary';
}) {
  const palette = {
    info: { bg: colors.infoLight, fg: colors.infoDark, border: '#BFDBFE' },
    success: { bg: colors.successLight, fg: colors.successDark, border: '#A7F3D0' },
    warning: { bg: colors.warningLight, fg: colors.warningDark, border: '#FDE68A' },
    danger: { bg: colors.dangerLight, fg: colors.dangerDark, border: '#FECACA' },
    neutral: { bg: '#F3F4F6', fg: colors.textMuted, border: '#E5E7EB' },
    primary: { bg: colors.primaryLight, fg: colors.primaryDark, border: colors.primaryBorder },
  }[tone];
  return (
    <View style={[styles.badge, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <T size="xs" bold color={palette.fg} numberOfLines={1}>
        {label}
      </T>
    </View>
  );
}

/* ------------------------------------------------------------- States */

export function Loading({ label }: { label?: string }) {
  const { t } = useLang();
  return (
    <View style={styles.state}>
      <View style={styles.stateIconWrap}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
      <T color={colors.textMuted} style={styles.stateText}>
        {label ?? t('common.loading')}
      </T>
    </View>
  );
}

export function ErrorView({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useLang();
  return (
    <View style={styles.stateCard}>
      <View style={[styles.stateIconWrap, { backgroundColor: colors.dangerLight }]}>
        <Ionicons name="alert-circle" size={36} color={colors.danger} />
      </View>
      <T size="lg" bold align="center" style={styles.stateTitle}>
        {t('err.title')}
      </T>
      <T size="sm" color={colors.textMuted} align="center">
        {errorMessage(error)}
      </T>
      {retry && <Button title={t('common.retry')} icon="refresh" onPress={retry} style={styles.stateButton} />}
    </View>
  );
}

export function EmptyState({
  icon = 'clipboard-outline',
  title,
  subtitle,
  action,
}: {
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  subtitle?: string;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.stateCard}>
      <View style={styles.stateIconWrap}>
        <Ionicons name={icon} size={32} color={colors.primary} />
      </View>
      <T size="md" bold align="center" style={styles.stateTitle}>
        {title}
      </T>
      {subtitle && (
        <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: 2 }}>
          {subtitle}
        </T>
      )}
      {action && <Button title={action.label} icon="add" onPress={action.onPress} size="sm" style={styles.stateButton} />}
    </View>
  );
}

export function SectionTitle({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={styles.section}>
      <T size="lg" bold color={colors.text} style={{ flex: 1, minWidth: 0 }} numberOfLines={2}>
        {title}
      </T>
      {action && (
        <Pressable
          onPress={action.onPress}
          hitSlop={8}
          style={({ pressed }) => [styles.sectionAction, pressed && styles.pressed]}
        >
          <T size="xs" color={colors.primary} bold numberOfLines={1}>
            {action.label}
          </T>
          <Ionicons name="chevron-forward" size={14} color={colors.primary} />
        </Pressable>
      )}
    </View>
  );
}

/* ----------------------------------------------------------- ActionTile */

export function HeroActionButton({
  icon,
  label,
  subtitle,
  gradient,
  onPress,
  disabled,
  minHeight = 72,
  iconSize = 24,
  style,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  subtitle?: string;
  gradient: readonly [string, string, ...string[]];
  onPress: () => void;
  disabled?: boolean;
  minHeight?: number;
  iconSize?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      android_ripple={disabled ? undefined : { color: 'rgba(255,255,255,0.2)' }}
      style={({ pressed }) => [styles.heroActionWrap, { opacity: disabled ? 0.45 : pressed ? 0.9 : 1 }, style]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <LinearGradient
        colors={gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.heroActionGrad, { minHeight }]}
      >
        <View style={styles.heroActionIcon}>
          <Ionicons name={icon} size={iconSize} color="#FFFFFF" />
        </View>
        <View style={styles.heroActionText}>
          <T size="md" bold color="#FFFFFF" numberOfLines={2}>
            {label}
          </T>
          {subtitle ? (
            <T size="xs" semibold color="rgba(255,255,255,0.88)" numberOfLines={1} style={styles.heroActionSub}>
              {subtitle}
            </T>
          ) : null}
        </View>
        <View style={styles.heroActionArrow}>
          <Ionicons name="arrow-forward" size={16} color={gradient[0]} />
        </View>
      </LinearGradient>
    </Pressable>
  );
}

export function ActionRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.actionRow}>{children}</View>;
}

/** Blend a 6-digit hex color with white into a 100% opaque hex so Android elevation never bleeds through. */
function tintHex(hex: string, amount: number): string {
  const clean = hex.slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const mix = (ch: number) => Math.round(255 + (ch - 255) * amount).toString(16).padStart(2, '0');
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

export function ActionTile({
  icon,
  label,
  subtitle,
  tone = colors.primary,
  bg = colors.primaryLight,
  cardBg,
  borderColor,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  subtitle?: string;
  tone?: string;
  bg?: string;
  cardBg?: string;
  borderColor?: string;
  onPress: () => void;
}) {
  const isHex = /^#[0-9a-fA-F]{6}$/.test(tone);
  const resolvedCardBg = cardBg ?? (isHex ? tintHex(tone, 0.05) : colors.card);
  const resolvedBorder = borderColor ?? (isHex ? tintHex(tone, 0.24) : colors.border);
  const resolvedIconBorder = isHex ? tintHex(tone, 0.22) : colors.border;
  const resolvedRipple = isHex ? `${tone}22` : 'rgba(109, 40, 217, 0.12)';
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: resolvedRipple }}
      style={({ pressed }) => [
        styles.actionTile,
        {
          backgroundColor: resolvedCardBg,
          borderColor: resolvedBorder,
          minHeight: subtitle ? 104 : 88,
          opacity: pressed ? 0.86 : 1,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={styles.actionTileTop}>
        <View style={[styles.actionTileIcon, { backgroundColor: bg, borderColor: resolvedIconBorder }]}>
          <Ionicons name={icon} size={22} color={tone} />
        </View>
        <View style={[styles.actionTileArrow, { backgroundColor: tone }]}>
          <Ionicons name="chevron-forward" size={13} color="#FFFFFF" />
        </View>
      </View>
      <View style={styles.actionTileText}>
        <T size="sm" bold color={colors.text} numberOfLines={2}>
          {label}
        </T>
        {subtitle ? (
          <T size="xs" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
            {subtitle}
          </T>
        ) : null}
      </View>
    </Pressable>
  );
}

function AvatarImage({
  uri,
  placeholderUri,
  size,
  onError,
}: {
  uri: string;
  placeholderUri?: string | null;
  size: number;
  onError: () => void;
}) {
  return (
    <ExpoImage
      source={{ uri }}
      placeholder={placeholderUri ? { uri: placeholderUri } : undefined}
      placeholderContentFit="cover"
      contentFit="cover"
      cachePolicy="memory-disk"
      transition={120}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      onError={onError}
    />
  );
}

export function Avatar({
  name,
  uri,
  size = 46,
  onPress,
  editable,
}: {
  name: string;
  uri?: string | null;
  size?: number;
  onPress?: () => void;
  editable?: boolean;
}) {
  const [failedUri, setFailedUri] = React.useState<string | null>(null);
  const resolved = resolveMediaUrl(uri);
  const localPreview = getLocalAvatarPreview(uri) ?? getLocalAvatarPreview(resolved);
  const showImage = Boolean(resolved && resolved !== failedUri);

  const initials = (name || '?')
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const borderWidth = size >= 56 ? 2.5 : 1.5;
  const innerSize = size - borderWidth * 2;
  const badgeSize = Math.max(22, Math.round(size * 0.34));

  const circle = (
    <View style={{ width: size, height: size, position: 'relative' }}>
      <View
        style={[
          styles.avatar,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth,
            borderColor: colors.primaryBorder,
            overflow: 'hidden',
          },
        ]}
      >
        {showImage && resolved ? (
          <AvatarImage
            key={resolved}
            uri={resolved}
            placeholderUri={localPreview}
            size={innerSize}
            onError={() => setFailedUri(resolved)}
          />
        ) : (
          <T bold color={colors.primaryDark} size={size >= 70 ? 'xl' : size >= 52 ? 'md' : 'sm'}>
            {initials || '?'}
          </T>
        )}
      </View>
      {editable ? (
        <View
          style={[
            styles.avatarBadge,
            {
              width: badgeSize,
              height: badgeSize,
              borderRadius: badgeSize / 2,
            },
          ]}
        >
          <Ionicons name="camera" size={Math.round(badgeSize * 0.56)} color={colors.white} />
        </View>
      ) : null}
    </View>
  );

  if (!onPress) return circle;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [pressed && { opacity: 0.85 }]}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      {circle}
    </Pressable>
  );
}

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useLang();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.modalBackdrop} onPress={onCancel}>
        <Pressable style={styles.modalBox} onPress={(e) => e.stopPropagation()}>
          <View style={[styles.dialogIcon, { backgroundColor: danger ? colors.dangerLight : colors.primaryLight }]}>
            <Ionicons
              name={danger ? 'warning' : 'help-circle'}
              size={28}
              color={danger ? colors.danger : colors.primary}
            />
          </View>
          <T size="lg" bold align="center">
            {title}
          </T>
          <T size="sm" color={colors.textMuted} align="center" style={styles.dialogMessage}>
            {message}
          </T>
          <View style={styles.dialogRow}>
            <Button title={t('common.cancel')} variant="secondary" onPress={onCancel} style={styles.flex1} />
            <Button
              title={confirmLabel ?? t('common.confirm')}
              variant={danger ? 'danger' : 'primary'}
              onPress={onConfirm}
              style={styles.flex1}
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function showAlert(title: string, message: string) {
  Alert.alert(title, message);
}

const styles = StyleSheet.create({
  text: { fontFamily: 'System' },
  semibold: { fontWeight: '600' },
  bold: { fontWeight: '700' },
  screen: { flex: 1, backgroundColor: colors.bg },
  screenBody: { flexGrow: 1, width: '100%', maxWidth: CONTENT_MAX_WIDTH, alignSelf: 'center' },
  screenBodyFlex: { flex: 1, width: '100%', maxWidth: CONTENT_MAX_WIDTH, alignSelf: 'center' },
  padded: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.lg },
  scrollContent: { flexGrow: 1 },

  pageHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.lg,
    marginTop: spacing.xs,
  },
  backBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow,
  },
  refreshIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pageHeaderCenter: { flex: 1, minWidth: 0 },
  pageHeaderSub: { marginTop: 2 },
  pageHeaderRight: { alignItems: 'flex-end', flexShrink: 0, maxWidth: '42%' },

  button: {
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '100%',
    minWidth: 0,
  },
  buttonIcon: { marginRight: 6, flexShrink: 0 },
  buttonLabel: { flexShrink: 1 },
  full: { width: '100%' },

  card: {
    width: '100%',
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    marginBottom: spacing.md,
    ...shadow,
  },

  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    marginBottom: spacing.md,
  },

  inputWrap: { marginBottom: spacing.md },
  inputBox: { position: 'relative', marginTop: 6 },
  inputBoxNoLabel: { marginTop: 0 },
  inputIcon: { position: 'absolute', left: 14, top: 14, zIndex: 2 },
  inputRight: { position: 'absolute', right: 12, top: 12, zIndex: 2 },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 3,
    minHeight: 50,
    fontSize: font.base,
    color: colors.text,
  },
  inputFocused: {
    backgroundColor: colors.card,
    borderColor: colors.primary,
  },
  inputWithIcon: { paddingLeft: 44 },
  inputWithRight: { paddingRight: 52 },
  inputMultiline: { minHeight: 94, textAlignVertical: 'top' },
  inputError: { borderColor: colors.danger },
  inputDisabled: { opacity: 0.65 },

  selectTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: spacing.md,
    minHeight: 50,
    marginTop: 6,
    minWidth: 0,
  },
  selectValueText: {
    flex: 1,
    minWidth: 0,
    marginRight: spacing.sm,
  },

  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalBox: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    maxHeight: '86%',
    backgroundColor: colors.card,
    borderRadius: 24,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadowStrong,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
    gap: spacing.md,
  },
  modalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalList: { maxHeight: 340, marginBottom: spacing.md },
  modalItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: 12,
    marginBottom: 4,
  },
  modalItemActive: { backgroundColor: colors.primarySoft },

  badge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexShrink: 1,
  },

  state: { alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, minHeight: 180 },
  stateCard: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    marginBottom: spacing.md,
    ...shadow,
  },
  stateIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateText: { marginTop: spacing.md },
  stateTitle: { marginTop: spacing.md, marginBottom: spacing.xs },
  stateButton: { marginTop: spacing.lg, minWidth: 160 },

  section: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  sectionAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    flexShrink: 0,
  },

  avatar: { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.72 },
  dialogIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    marginBottom: spacing.md,
  },
  dialogMessage: { marginTop: spacing.xs, marginBottom: spacing.lg },
  dialogRow: { flexDirection: 'row', gap: spacing.sm },
  heroActionWrap: {
    borderRadius: 18,
    overflow: 'hidden',
    marginBottom: spacing.sm,
    ...shadow,
  },
  heroActionGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  heroActionIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  heroActionText: { flex: 1, minWidth: 0 },
  heroActionSub: { marginTop: 2 },
  heroActionArrow: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  actionTile: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 1.5,
    padding: spacing.md,
    justifyContent: 'space-between',
    ...shadow,
  },
  actionTileTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionTileIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionTileArrow: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionTileText: {
    marginTop: spacing.sm,
  },
  avatarBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    backgroundColor: colors.primary,
    borderWidth: 2,
    borderColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex1: { flex: 1 },
  comboChipRow: {
    gap: 6,
    paddingTop: 8,
    paddingBottom: 2,
  },
  comboChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  comboChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
});
