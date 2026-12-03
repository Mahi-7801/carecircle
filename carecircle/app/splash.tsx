import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, View } from 'react-native';

import { T } from '../components/ui';
import { useAuth } from '../lib/auth';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

const CARE_CIRCLE_LOGO = require('../assets/images/icon.png') as number;

export default function SplashScreen() {
  const { status } = useAuth();
  const { t } = useLang();
  const [pop] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(0));
  const [ring] = useState(() => new Animated.Value(0));
  const [progress] = useState(() => new Animated.Value(0));
  const [float1] = useState(() => new Animated.Value(0));
  const [float2] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.parallel([
      Animated.spring(pop, { toValue: 1, friction: 5, tension: 55, useNativeDriver: true }),
      Animated.sequence([
        Animated.delay(220),
        Animated.timing(fade, { toValue: 1, duration: 800, easing: Easing.out(Easing.ease), useNativeDriver: true }),
      ]),
      Animated.loop(
        Animated.timing(ring, { toValue: 1, duration: 2200, easing: Easing.out(Easing.ease), useNativeDriver: true })
      ),
      Animated.timing(progress, { toValue: 1, duration: 2300, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
      Animated.loop(
        Animated.sequence([
          Animated.timing(float1, { toValue: 1, duration: 1800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(float1, { toValue: 0, duration: 1800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      ),
      Animated.loop(
        Animated.sequence([
          Animated.timing(float2, { toValue: 1, duration: 2200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(float2, { toValue: 0, duration: 2200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      ),
    ]).start();

    const timer = setTimeout(() => {
      router.replace(status === 'authed' ? '/(tabs)/home' : '/');
    }, 2400);
    return () => clearTimeout(timer);
  }, [pop, fade, ring, progress, float1, float2, status]);

  const ringStyle = {
    opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
    transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.55] }) }],
  };
  const float1Style = { transform: [{ translateY: float1.interpolate({ inputRange: [0, 1], outputRange: [0, -14] }) }] };
  const float2Style = { transform: [{ translateY: float2.interpolate({ inputRange: [0, 1], outputRange: [0, 12] }) }] };
  const progressStyle = { width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) };

  return (
    <Pressable style={StyleSheet.absoluteFill} onPress={() => router.replace(status === 'authed' ? '/(tabs)/home' : '/')}>
      <LinearGradient colors={['#3B0764', '#5B21B6', '#7C3AED', '#A78BFA']} style={styles.container}>
        <Animated.View style={[styles.orb1, float1Style]} />
        <Animated.View style={[styles.orb2, float2Style]} />
        <View style={styles.grid1} />
        <View style={styles.grid2} />

        <View style={styles.center}>
          <View style={styles.logoArea}>
            <Animated.View style={[styles.pulseRing, ringStyle]} />
            <Animated.View style={[styles.photoFrame, { transform: [{ scale: pop }] }]}>
              <Image source={CARE_CIRCLE_LOGO} style={styles.splashLogoImg} resizeMode="cover" />
            </Animated.View>
            <View style={[styles.spark, styles.spark1]}>
              <Ionicons name="shield-checkmark" size={15} color={colors.white} />
            </View>
            <View style={[styles.spark, styles.spark2]}>
              <Ionicons name="people" size={15} color={colors.white} />
            </View>
            <View style={[styles.spark, styles.spark3]}>
              <Ionicons name="medical" size={15} color={colors.white} />
            </View>
          </View>

          <Animated.View style={[styles.textArea, { opacity: fade }]}>
            <T size="hero" bold color={colors.white} style={styles.title}>{t('common.appName')}</T>
            <T size="md" color="rgba(255,255,255,0.95)" align="center" style={styles.tagline}>{t('common.tagline')}</T>
          </Animated.View>

          <Animated.View style={[styles.pills, { opacity: fade }]}>
            <View style={styles.pill}><Ionicons name="medical-outline" size={14} color={colors.white} /><T size="xs" color={colors.white}>{t('nav.medicines')}</T></View>
            <View style={styles.pill}><Ionicons name="notifications-outline" size={14} color={colors.white} /><T size="xs" color={colors.white}>{t('nav.alerts')}</T></View>
            <View style={styles.pill}><Ionicons name="people-outline" size={14} color={colors.white} /><T size="xs" color={colors.white}>{t('nav.family')}</T></View>
          </Animated.View>
        </View>

        <View style={styles.bottom}>
          <View style={styles.progressTrack}>
            <Animated.View style={[styles.progressFill, progressStyle]} />
          </View>
          <T size="xs" color="rgba(255,255,255,0.65)" style={styles.version}>CareCircle · Care Today. Together Always.</T>
        </View>
      </LinearGradient>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  orb1: { position: 'absolute', width: 320, height: 320, borderRadius: 160, backgroundColor: 'rgba(167,139,250,0.18)', top: -90, left: -110 },
  orb2: { position: 'absolute', width: 260, height: 260, borderRadius: 130, backgroundColor: 'rgba(255,255,255,0.07)', bottom: -80, right: -90 },
  grid1: { position: 'absolute', width: 420, height: 420, borderRadius: 210, borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)' },
  grid2: { position: 'absolute', width: 300, height: 300, borderRadius: 150, borderWidth: 1, borderColor: 'rgba(255,255,255,0.10)' },
  center: { alignItems: 'center', justifyContent: 'center', marginTop: -40 },
  logoArea: { width: 190, height: 190, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.xl },
  pulseRing: { position: 'absolute', width: 132, height: 132, borderRadius: 66, borderWidth: 2, borderColor: 'rgba(255,255,255,0.5)' },
  photoFrame: {
    width: 128,
    height: 128,
    borderRadius: 34,
    backgroundColor: '#5B21B6',
    borderWidth: 4,
    borderColor: 'rgba(255,255,255,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 8,
  },
  splashLogoImg: { width: '100%', height: '100%' },
  spark: { position: 'absolute', width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.22)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)', alignItems: 'center', justifyContent: 'center' },
  spark1: { top: 12, right: 18 },
  spark2: { bottom: 22, left: 6 },
  spark3: { top: 30, left: 14 },
  textArea: { alignItems: 'center', paddingHorizontal: spacing.xl },
  title: { marginBottom: spacing.sm, textShadowColor: 'rgba(0,0,0,0.15)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 },
  tagline: { letterSpacing: 0.3 },
  pills: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xl },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 999, paddingHorizontal: spacing.md, paddingVertical: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  bottom: { position: 'absolute', bottom: 44, alignItems: 'center', width: '100%', paddingHorizontal: 48 },
  progressTrack: { width: 160, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.25)', overflow: 'hidden' },
  progressFill: { height: 4, borderRadius: 2, backgroundColor: colors.white },
  version: { marginTop: spacing.md },
});
