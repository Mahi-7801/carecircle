import { Stack } from 'expo-router';
import React from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AuthProvider } from '../lib/auth';
import { BackgroundRemindersProvider } from '../lib/backgroundReminders';
import { BillingProvider } from '../lib/billing';
import { EasyModeProvider } from '../lib/easy';
import { FamilyProvider } from '../lib/family';
import { LangProvider } from '../lib/lang';
import { PowerSosProvider } from '../lib/powerSos';
import { RealtimeProvider } from '../lib/realtime';
import { colors } from '../lib/theme';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LangProvider>
        <EasyModeProvider>
          <AuthProvider>
            <FamilyProvider>
              <BackgroundRemindersProvider>
                <RealtimeProvider>
                  <BillingProvider>
                  <PowerSosProvider>
                  <StatusBar barStyle="dark-content" />
                  <Stack
                    screenOptions={{
                      headerShown: false,
                      contentStyle: { backgroundColor: colors.bg },
                    }}
                  >
                    <Stack.Screen name="splash" />
                    <Stack.Screen name="index" />
                    <Stack.Screen name="login" />
                    <Stack.Screen name="register" />
                    <Stack.Screen name="forgot" />
                    <Stack.Screen name="admin" />
                    <Stack.Screen name="(admin)" />
                    <Stack.Screen name="(tabs)" />
                    <Stack.Screen name="alert/[id]" />
                    <Stack.Screen name="chat/[id]" />
                    <Stack.Screen name="call/[id]" />
                    <Stack.Screen name="medication/add" />
                    <Stack.Screen name="medication/[id]" />
                    <Stack.Screen name="checkin" />
                    <Stack.Screen name="sos" />
                    <Stack.Screen name="appointments" />
                    <Stack.Screen name="doctors" />
                    <Stack.Screen name="tasks" />
                    <Stack.Screen name="health" />
                    <Stack.Screen name="expenses" />
                    <Stack.Screen name="roster" />
                    <Stack.Screen name="documents" />
                    <Stack.Screen name="settings" />
                    <Stack.Screen name="family/member/[id]" />
                  </Stack>
                </PowerSosProvider>
                  </BillingProvider>
                </RealtimeProvider>
              </BackgroundRemindersProvider>
            </FamilyProvider>
          </AuthProvider>
        </EasyModeProvider>
      </LangProvider>
    </SafeAreaProvider>
  );
}
