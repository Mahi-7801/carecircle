import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AdminDataProvider, useAdminData } from '../../lib/adminData';
import { colors, CONTENT_MAX_WIDTH, shadowStrong } from '../../lib/theme';

const adminTabIcons: Record<
  string,
  { active: React.ComponentProps<typeof Ionicons>['name']; inactive: React.ComponentProps<typeof Ionicons>['name'] }
> = {
  overview: { active: 'stats-chart', inactive: 'stats-chart-outline' },
  users: { active: 'people', inactive: 'people-outline' },
  plans: { active: 'pricetag', inactive: 'pricetag-outline' },
  payments: { active: 'card', inactive: 'card-outline' },
  feedback: { active: 'chatbox-ellipses', inactive: 'chatbox-ellipses-outline' },
};

function AdminTabsInner() {
  const { stats } = useAdminData();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const sidePad = width > CONTENT_MAX_WIDTH + 32 ? Math.round((width - CONTENT_MAX_WIDTH) / 2) : 0;
  const bottomPad = Math.max(insets.bottom, 8);
  const newFeedbackCount = stats?.newFeedback ?? 0;

  return (
    <Tabs
      screenOptions={({ route }) => ({
        tabBarIcon: ({ focused, color }) => {
          const icons = adminTabIcons[route.name] ?? adminTabIcons.overview;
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
              <Ionicons name={focused ? icons.active : icons.inactive} size={20} color={color as string} />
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
      <Tabs.Screen name="overview" options={{ title: 'Overview' }} />
      <Tabs.Screen name="users" options={{ title: 'Users' }} />
      <Tabs.Screen name="plans" options={{ title: 'Plans' }} />
      <Tabs.Screen name="payments" options={{ title: 'Payments' }} />
      <Tabs.Screen
        name="feedback"
        options={{
          title: 'Feedback',
          tabBarBadge: newFeedbackCount > 0 ? newFeedbackCount : undefined,
        }}
      />
    </Tabs>
  );
}

export default function AdminTabsLayout() {
  return (
    <AdminDataProvider>
      <AdminTabsInner />
    </AdminDataProvider>
  );
}
