import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useLang } from '../../lib/lang';
import { useRealtime } from '../../lib/realtime';
import { colors, CONTENT_MAX_WIDTH, shadowStrong } from '../../lib/theme';

const tabIcons: Record<string, { active: string; inactive: string }> = {
  home: { active: 'home', inactive: 'home-outline' },
  medicines: { active: 'medkit', inactive: 'medkit-outline' },
  family: { active: 'people', inactive: 'people-outline' },
  chat: { active: 'chatbubbles', inactive: 'chatbubbles-outline' },
  alerts: { active: 'notifications', inactive: 'notifications-outline' },
  profile: { active: 'person', inactive: 'person-outline' },
};

export default function TabsLayout() {
  const { t } = useLang();
  const { unreadChatCount } = useRealtime();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const sidePad = width > CONTENT_MAX_WIDTH + 32 ? Math.round((width - CONTENT_MAX_WIDTH) / 2) : 0;
  const bottomPad = Math.max(insets.bottom, 8);
  const iconSize = 21;

  return (
    <Tabs
      screenOptions={({ route }) => ({
        tabBarIcon: ({ focused, color }) => {
          const icons = tabIcons[route.name] ?? tabIcons.home;
          return (
            <View
              style={{
                width: 42,
                height: 28,
                borderRadius: 14,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: focused ? colors.primaryLight : 'transparent',
              }}
            >
              <Ionicons
                name={(focused ? icons.active : icons.inactive) as React.ComponentProps<typeof Ionicons>['name']}
                size={iconSize}
                color={color as string}
              />
            </View>
          );
        },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarIconStyle: {
          width: 44,
          height: 30,
          marginBottom: 1,
        },
        tabBarItemStyle: {
          paddingTop: 4,
        },
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          borderTopWidth: 1,
          paddingBottom: bottomPad,
          paddingTop: 4,
          paddingHorizontal: sidePad,
          height: 64 + bottomPad,
          ...(Platform.OS === 'ios' ? shadowStrong : { elevation: 12 }),
        },
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: '700',
        },
        headerShown: false,
      })}
    >
      <Tabs.Screen name="home" options={{ title: t('nav.home') }} />
      <Tabs.Screen name="medicines" options={{ title: t('nav.medicines') }} />
      <Tabs.Screen name="family" options={{ title: t('nav.family') }} />
      <Tabs.Screen
        name="chat"
        options={{
          title: t('nav.chat'),
          tabBarBadge: unreadChatCount > 0 ? unreadChatCount : undefined,
        }}
      />
      <Tabs.Screen name="alerts" options={{ title: t('nav.alerts') }} />
      <Tabs.Screen name="profile" options={{ title: t('nav.profile') }} />
    </Tabs>
  );
}
