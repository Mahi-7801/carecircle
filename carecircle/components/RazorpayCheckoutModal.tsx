import { Ionicons } from '@expo/vector-icons';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TurboModuleRegistry,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, T } from './ui';
import { api, errorMessage } from '../lib/api';
import { useRealtime } from '../lib/realtime';
import { colors, spacing } from '../lib/theme';
import type { UserEntitlement } from '../lib/types';

type NativeWebViewComponent = React.ComponentType<{
  originWhitelist?: string[];
  source: { html: string };
  setSupportMultipleWindows?: boolean;
  onShouldStartLoadWithRequest?: (request: { url: string }) => boolean;
  onMessage?: (ev: { nativeEvent: { data: string } }) => void;
}>;

interface PaymentAppOption {
  id: string;
  name: string;
  probeUrl: string;
  scheme: string;
  upiPrefix: string;
  packageName?: string;
  color: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
}

const KNOWN_PAYMENT_APPS: PaymentAppOption[] = [
  {
    id: 'phonepe',
    name: 'PhonePe',
    probeUrl: 'phonepe://pay',
    scheme: 'phonepe',
    upiPrefix: 'phonepe://pay',
    packageName: 'com.phonepe.app',
    color: '#5F259F',
    icon: 'flash',
  },
  {
    id: 'gpay',
    name: 'Google Pay',
    probeUrl: 'tez://upi/pay',
    scheme: 'tez',
    upiPrefix: 'tez://upi/pay',
    packageName: 'com.google.android.apps.nbu.paisa.user',
    color: '#1D4ED8',
    icon: 'logo-google',
  },
  {
    id: 'paytm',
    name: 'Paytm',
    probeUrl: 'paytmmp://pay',
    scheme: 'paytmmp',
    upiPrefix: 'paytmmp://pay',
    packageName: 'net.one97.paytm',
    color: '#0284C7',
    icon: 'wallet',
  },
  {
    id: 'bhim',
    name: 'BHIM UPI',
    probeUrl: 'bhim://upi/pay',
    scheme: 'bhim',
    upiPrefix: 'bhim://upi/pay',
    packageName: 'in.org.npci.upiapp',
    color: '#0F766E',
    icon: 'shield-checkmark',
  },
  {
    id: 'cred',
    name: 'CRED Pay',
    probeUrl: 'credpay://upi/pay',
    scheme: 'credpay',
    upiPrefix: 'credpay://upi/pay',
    packageName: 'com.dreamplug.androidapp',
    color: '#1F2937',
    icon: 'sparkles',
  },
  {
    id: 'amazonpay',
    name: 'Amazon Pay',
    probeUrl: 'amazonpay://pay',
    scheme: 'amazonpay',
    upiPrefix: 'amazonpay://pay',
    packageName: 'in.amazon.mShop.android.shopping',
    color: '#D97706',
    icon: 'cart',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    probeUrl: 'whatsapp://pay',
    scheme: 'whatsapp',
    upiPrefix: 'whatsapp://pay',
    packageName: 'com.whatsapp',
    color: '#15803D',
    icon: 'logo-whatsapp',
  },
  {
    id: 'mobikwik',
    name: 'MobiKwik',
    probeUrl: 'mobikwik://upi',
    scheme: 'mobikwik',
    upiPrefix: 'mobikwik://upi/pay',
    packageName: 'com.mobikwik_new',
    color: '#2563EB',
    icon: 'card',
  },
  {
    id: 'supermoney',
    name: 'Super.money',
    probeUrl: 'supermoney://pay',
    scheme: 'supermoney',
    upiPrefix: 'supermoney://pay',
    packageName: 'money.super.payments',
    color: '#7C3AED',
    icon: 'flash-outline',
  },
];

const ALL_UPI_OPTION: PaymentAppOption = {
  id: 'upi',
  name: 'All UPI Apps',
  probeUrl: 'upi://pay',
  scheme: 'upi',
  upiPrefix: 'upi://pay',
  color: colors.primary,
  icon: 'apps',
};

const UPI_PREFIXES = [
  'upi:',
  'phonepe:',
  'tez:',
  'gpay:',
  'paytmmp:',
  'paytm:',
  'bhim:',
  'credpay:',
  'amazonpay:',
  'mobikwik:',
  'freecharge:',
  'whatsapp:',
  'supermoney:',
  'navi:',
  'slice-upi:',
  'intent:',
];

function isExternalPaymentUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return UPI_PREFIXES.some((p) => lower.startsWith(p));
}

function extractUpiQueryPart(rawUrl: string): string | null {
  const withoutIntent = rawUrl.split('#Intent;')[0];
  const qIdx = withoutIntent.indexOf('?');
  if (qIdx === -1) return null;
  const qs = withoutIntent.slice(qIdx + 1).trim();
  return qs.length > 0 && qs.includes('pa=') ? qs : null;
}

async function openExternalPaymentApp(rawUrl: string, preferredApp?: PaymentAppOption | null): Promise<boolean> {
  const url = rawUrl.trim();
  const candidates: string[] = [];
  const upiQuery = extractUpiQueryPart(url);

  // 1) If user picked an installed UPI app (e.g. PhonePe / GPay / Paytm) and URL is generic upi:// or intent://,
  // target that app's deep link first.
  if (preferredApp && preferredApp.id !== 'upi' && upiQuery) {
    candidates.push(`${preferredApp.upiPrefix}?${upiQuery}`);
  }

  // 2) Honor explicit package= / scheme= from Android intent:// URLs.
  if (url.toLowerCase().startsWith('intent:')) {
    const schemeMatch = /;scheme=([^;]+)/i.exec(url);
    const pkgMatch = /;package=([^;]+)/i.exec(url);
    const scheme = schemeMatch?.[1] ?? 'upi';
    const pkg = pkgMatch?.[1]?.toLowerCase() ?? '';
    const pkgApp = KNOWN_PAYMENT_APPS.find((a) => a.packageName?.toLowerCase() === pkg);

    if (pkgApp && upiQuery) {
      candidates.push(`${pkgApp.upiPrefix}?${upiQuery}`);
    }
    const directSchemeUrl = url.replace(/^intent:/i, `${scheme}:`).split('#Intent;')[0];
    candidates.push(directSchemeUrl);
  } else {
    candidates.push(url);
  }

  // 3) Universal upi://pay?... fallback opens Android's chooser with every installed payment app.
  if (upiQuery) {
    candidates.push(`upi://pay?${upiQuery}`);
  }

  // 4) Browser fallback inside intent URL if any
  const fallbackMatch = /;S\.browser_fallback_url=([^;]+)/i.exec(url);
  if (fallbackMatch?.[1]) {
    try {
      candidates.push(decodeURIComponent(fallbackMatch[1]));
    } catch {
      /* ignore */
    }
  }

  for (const candidate of candidates) {
    try {
      await Linking.openURL(candidate);
      return true;
    } catch {
      /* try next fallback scheme */
    }
  }
  return false;
}

let cachedWebView: NativeWebViewComponent | null | undefined;
function getSafeNativeWebView(): NativeWebViewComponent | null {
  if (Platform.OS === 'web') return null;
  if (cachedWebView !== undefined) return cachedWebView;
  try {
    const mod = TurboModuleRegistry.get('RNCWebViewModule');
    if (!mod) {
      cachedWebView = null;
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('react-native-webview') as { WebView?: NativeWebViewComponent; default?: NativeWebViewComponent };
    cachedWebView = pkg.WebView ?? pkg.default ?? null;
  } catch {
    cachedWebView = null;
  }
  return cachedWebView;
}

export interface RazorpayOrderPayload {
  keyId: string;
  mode?: 'LIVE' | 'TEST';
  orderId: string;
  paymentLinkId?: string | null;
  checkoutUrl?: string | null;
  amountPaise: number;
  currency: string;
  familyId: number;
  plan: {
    id: number;
    code: string;
    name: string;
    durationDays: number;
    priceInr: number;
  };
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
}

function loadWebRazorpayScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Browser window unavailable'));
  }
  const win = window as unknown as { Razorpay?: unknown };
  if (win.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Razorpay SDK')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Razorpay checkout script'));
    document.body.appendChild(script);
  });
}

function buildNativeCheckoutHtml(order: RazorpayOrderPayload, preferUpi: boolean): string {
  const baseCfg: Record<string, unknown> = {
    key: order.keyId,
    amount: order.amountPaise,
    currency: order.currency || 'INR',
    name: 'CareCircle',
    description: `${order.plan.name} (${order.plan.durationDays} days)`,
    order_id: order.orderId,
    prefill: {
      ...(order.prefill ?? {}),
      ...(preferUpi ? { method: 'upi' } : {}),
    },
    theme: { color: '#6D28D9' },
  };
  if (preferUpi) {
    baseCfg.config = {
      display: {
        blocks: {
          upi: {
            name: 'Pay with PhonePe / GPay / UPI App',
            instruments: [{ method: 'upi' }],
          },
        },
        sequence: ['block.upi'],
        preferences: { show_default_blocks: true },
      },
    };
  }
  const safeJson = JSON.stringify(baseCfg).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background:#F4F3FA; display:flex; align-items:center; justify-content:center; height:100vh; }
    .box { text-align:center; padding:24px; color:#111827; }
    .btn { margin-top:16px; background:#6D28D9; color:#fff; border:none; border-radius:12px; padding:12px 20px; font-weight:700; font-size:15px; }
  </style>
</head>
<body>
  <div class="box">
    <h3>Opening Razorpay Checkout...</h3>
    <p id="msg">Select PhonePe, GPay, Paytm, or any UPI app.</p>
    <button class="btn" onclick="openPay()">Pay ₹${order.plan.priceInr}</button>
  </div>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <script>
    var cfg = ${safeJson};
    function send(payload) {
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    }
    function openPay() {
      if (!window.Razorpay) {
        document.getElementById('msg').innerText = 'Unable to load Razorpay. Use the payment app button above.';
        return;
      }
      var rzp = new window.Razorpay({
        ...cfg,
        handler: function (resp) {
          send({ type: 'success', payload: resp });
        },
        modal: {
          ondismiss: function () {
            send({ type: 'dismiss' });
          }
        }
      });
      rzp.on('payment.failed', function (resp) {
        send({ type: 'failed', message: (resp && resp.error && resp.error.description) || 'Payment failed' });
      });
      rzp.open();
    }
    setTimeout(openPay, 180);
  </script>
</body>
</html>`;
}

export function RazorpayCheckoutModal({
  order,
  onClose,
  onVerified,
  onError,
}: {
  order: RazorpayOrderPayload | null;
  onClose: () => void;
  onVerified: (entitlement: UserEntitlement) => void;
  onError: (message: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const { subscribe } = useRealtime();
  const [verifying, setVerifying] = useState(false);
  const [checkingLive, setCheckingLive] = useState(false);
  const [openedBrowser, setOpenedBrowser] = useState(false);
  const [installedApps, setInstalledApps] = useState<PaymentAppOption[]>([]);
  const [selectedAppId, setSelectedAppId] = useState<string>('upi');
  const [preferAllMethods, setPreferAllMethods] = useState(false);
  const [webViewKey, setWebViewKey] = useState(1);

  const handledOrderRef = useRef<string | null>(null);
  const completedRef = useRef<string | null>(null);

  // Scan installed UPI payment apps on this user's phone when modal opens
  useEffect(() => {
    if (!order || Platform.OS === 'web') return;
    let alive = true;
    void Promise.all(
      KNOWN_PAYMENT_APPS.map(async (app) => {
        try {
          const can = await Linking.canOpenURL(app.probeUrl);
          return can ? app : null;
        } catch {
          return null;
        }
      })
    ).then((hits) => {
      if (!alive) return;
      const found = hits.filter((x): x is PaymentAppOption => x !== null);
      setInstalledApps(found);
      if (found.length > 0) {
        setSelectedAppId(found[0].id);
      } else {
        setSelectedAppId('upi');
      }
    });
    return () => {
      alive = false;
    };
  }, [order]);

  const activeApp = installedApps.find((a) => a.id === selectedAppId) ?? ALL_UPI_OPTION;

  const finishSuccess = useCallback(
    (ent: UserEntitlement, orderId: string) => {
      if (completedRef.current === orderId) return;
      completedRef.current = orderId;
      onVerified(ent);
    },
    [onVerified]
  );

  const verifyPayment = useCallback(
    async (payload: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => {
      setVerifying(true);
      try {
        const res = await api.post<{ ok: boolean; entitlement: UserEntitlement }>('/billing/razorpay/verify', payload);
        finishSuccess(res.entitlement, payload.razorpay_order_id);
      } catch (e) {
        onError(errorMessage(e));
        onClose();
      } finally {
        setVerifying(false);
      }
    },
    [finishSuccess, onClose, onError]
  );

  const pollOrderStatusNow = useCallback(
    async (manual = false) => {
      if (!order || completedRef.current === order.orderId) return;
      if (manual) setCheckingLive(true);
      try {
        const res = await api.get<{ ok: boolean; status: string; entitlement?: UserEntitlement }>(
          `/billing/razorpay/status/${encodeURIComponent(order.orderId)}`
        );
        if (res.status === 'PAID' && res.entitlement) {
          finishSuccess(res.entitlement, order.orderId);
        } else if (manual) {
          onError('Payment not completed yet. Complete payment in your UPI app and tap Check Payment Status.');
        }
      } catch (e) {
        if (manual) onError(errorMessage(e));
      } finally {
        if (manual) setCheckingLive(false);
      }
    },
    [finishSuccess, onError, order]
  );

  const openHostedCheckout = useCallback(async () => {
    if (!order?.checkoutUrl) {
      onError('Hosted payment URL is not ready. Check Razorpay API keys in Admin Panel -> Payments.');
      return;
    }
    setOpenedBrowser(true);
    try {
      // On Android, opening via system handler hands off smoothly to PhonePe / GPay / Paytm / BHIM / Bank UPI apps
      if (Platform.OS === 'android') {
        await Linking.openURL(order.checkoutUrl);
      } else {
        await WebBrowser.openBrowserAsync(order.checkoutUrl, {
          toolbarColor: colors.primary,
          controlsColor: colors.white,
        });
        await pollOrderStatusNow(false);
      }
    } catch {
      try {
        await WebBrowser.openBrowserAsync(order.checkoutUrl, {
          toolbarColor: colors.primary,
          controlsColor: colors.white,
        });
        await pollOrderStatusNow(false);
      } catch (err) {
        onError(errorMessage(err));
      }
    }
  }, [onError, order, pollOrderStatusNow]);

  // Real-time background poll + WebSocket listener + AppState foreground resume check (returning from PhonePe / GPay / Paytm)
  useEffect(() => {
    if (!order) return;
    const unsub = subscribe((evt) => {
      if (evt.type === 'billing:updated' && evt.familyId === order.familyId) {
        void pollOrderStatusNow(false);
      }
    });
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void pollOrderStatusNow(false);
      }
    });
    const timer = setInterval(() => {
      void pollOrderStatusNow(false);
    }, 2500);
    return () => {
      unsub();
      appSub.remove();
      clearInterval(timer);
    };
  }, [order, pollOrderStatusNow, subscribe]);

  // Web checkout auto-launch via checkout.razorpay.com JS SDK; on native without WebView auto-launch hosted/UPI checkout
  useEffect(() => {
    if (!order) {
      handledOrderRef.current = null;
      return;
    }
    if (handledOrderRef.current === order.orderId) return;
    handledOrderRef.current = order.orderId;

    if (Platform.OS !== 'web') {
      if (!getSafeNativeWebView() && order.checkoutUrl) {
        const tId = setTimeout(() => {
          void openHostedCheckout();
        }, 120);
        return () => clearTimeout(tId);
      }
      return;
    }

    let cancelled = false;
    void loadWebRazorpayScript()
      .then(() => {
        if (cancelled) return;
        const RazorpayCtor = (window as unknown as {
          Razorpay: new (opts: Record<string, unknown>) => { open: () => void; on: (evt: string, cb: (r: any) => void) => void };
        }).Razorpay;

        const rzp = new RazorpayCtor({
          key: order.keyId,
          amount: order.amountPaise,
          currency: order.currency || 'INR',
          name: 'CareCircle',
          description: `${order.plan.name} (${order.plan.durationDays} days)`,
          order_id: order.orderId,
          prefill: order.prefill ?? {},
          theme: { color: '#6D28D9' },
          handler: (resp: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) => {
            void verifyPayment(resp);
          },
          modal: {
            ondismiss: () => {
              if (!cancelled) onClose();
            },
          },
        });
        rzp.on('payment.failed', (resp: { error?: { description?: string } }) => {
          onError(resp?.error?.description ?? 'Payment was cancelled or failed');
          onClose();
        });
        rzp.open();
      })
      .catch((e) => {
        if (!cancelled) {
          onError(errorMessage(e));
          onClose();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [onClose, onError, openHostedCheckout, order, verifyPayment]);

  if (!order) return null;

  if (Platform.OS === 'web') {
    if (!verifying) return null;
    return (
      <Modal visible transparent animationType="fade">
        <View style={styles.webVerifyBackdrop}>
          <View style={styles.webVerifyCard}>
            <ActivityIndicator size="large" color={colors.primary} />
            <T bold style={{ marginTop: spacing.md }}>Verifying Razorpay Payment...</T>
          </View>
        </View>
      </Modal>
    );
  }

  const NativeWebView = getSafeNativeWebView();
  const webViewEl = NativeWebView
    ? React.createElement(NativeWebView, {
        key: `wv-${order.orderId}-${webViewKey}-${preferAllMethods ? 'all' : 'upi'}`,
        originWhitelist: ['*'],
        setSupportMultipleWindows: true,
        onShouldStartLoadWithRequest: (req: { url: string }) => {
          if (isExternalPaymentUrl(req.url)) {
            setOpenedBrowser(true);
            void openExternalPaymentApp(req.url, preferAllMethods ? ALL_UPI_OPTION : activeApp);
            return false;
          }
          return true;
        },
        source: { html: buildNativeCheckoutHtml(order, !preferAllMethods) },
        onMessage: (ev: { nativeEvent: { data: string } }) => {
          try {
            const msg = JSON.parse(ev.nativeEvent.data) as {
              type: string;
              payload?: {
                razorpay_order_id: string;
                razorpay_payment_id: string;
                razorpay_signature: string;
              };
              message?: string;
            };
            if (msg.type === 'success' && msg.payload) {
              void verifyPayment(msg.payload);
            } else if (msg.type === 'failed') {
              onError(msg.message ?? 'Payment failed');
              onClose();
            } else if (msg.type === 'dismiss') {
              onClose();
            }
          } catch {
            /* ignore parse errors */
          }
        },
      })
    : null;

  const displayedApps = [...installedApps, ALL_UPI_OPTION];

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={[styles.nativeWrap, { paddingTop: Math.max(insets.top, 14) }]}>
        <View style={styles.nativeBar}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T bold size="md" numberOfLines={1}>Razorpay Checkout · ₹{order.plan.priceInr}</T>
            <T size="xs" color={colors.textMuted} numberOfLines={1}>
              {order.plan.name} · {order.orderId}
            </T>
          </View>
          <Pressable onPress={onClose} style={styles.closeBtn}>
            <Ionicons name="close" size={20} color={colors.text} />
          </Pressable>
        </View>

        {/* Detected Installed Payment Apps Bar */}
        <View style={styles.appStripBox}>
          <View style={styles.appStripHeader}>
            <T size="xs" bold color={colors.primaryDark} style={{ flex: 1, minWidth: 0 }} numberOfLines={1}>
              {installedApps.length > 0
                ? `${installedApps.length} Payment App${installedApps.length === 1 ? '' : 's'} Found on This Phone`
                : 'Supports PhonePe, GPay, Paytm & All UPI Apps'}
            </T>
            {order.checkoutUrl ? (
              <Pressable onPress={() => void openHostedCheckout()} style={styles.browserChip}>
                <Ionicons name="open-outline" size={13} color={colors.primaryDark} />
                <T size="xs" bold color={colors.primaryDark}>Open Browser</T>
              </Pressable>
            ) : null}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.appChipScroll}>
            {displayedApps.map((app) => {
              const selected = !preferAllMethods && selectedAppId === app.id;
              return (
                <Pressable
                  key={app.id}
                  onPress={() => {
                    setSelectedAppId(app.id);
                    setPreferAllMethods(false);
                    if (NativeWebView) {
                      setWebViewKey((k) => k + 1);
                    } else if (order.checkoutUrl) {
                      void openHostedCheckout();
                    }
                  }}
                  style={[
                    styles.appChip,
                    selected && { backgroundColor: app.color, borderColor: app.color },
                  ]}
                >
                  <Ionicons name={app.icon} size={14} color={selected ? colors.white : app.color} />
                  <T size="xs" bold color={selected ? colors.white : colors.text}>
                    {app.name}
                  </T>
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => {
                setPreferAllMethods(true);
                if (NativeWebView) {
                  setWebViewKey((k) => k + 1);
                } else if (order.checkoutUrl) {
                  void openHostedCheckout();
                }
              }}
              style={[
                styles.appChip,
                preferAllMethods && { backgroundColor: '#111827', borderColor: '#111827' },
              ]}
            >
              <Ionicons name="card-outline" size={14} color={preferAllMethods ? colors.white : colors.textSecondary} />
              <T size="xs" bold color={preferAllMethods ? colors.white : colors.text}>
                Card / Netbanking
              </T>
            </Pressable>
          </ScrollView>
        </View>

        {verifying ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <T bold style={{ marginTop: spacing.md }}>Verifying Payment &amp; Unlocking Features...</T>
          </View>
        ) : !webViewEl ? (
          <View style={styles.centerBox}>
            <View style={styles.payIconCircle}>
              <Ionicons name={activeApp.icon} size={36} color={activeApp.color} />
            </View>
            <T bold size="lg" style={{ marginTop: spacing.md }} align="center">
              {openedBrowser ? 'Waiting for UPI App Confirmation' : `Pay via ${activeApp.name} or Any UPI App`}
            </T>
            <T size="sm" color={colors.textMuted} style={{ marginTop: spacing.xs, marginBottom: spacing.lg }} align="center">
              {order.plan.name} · ₹{order.plan.priceInr} ({order.plan.durationDays} days). Complete payment in PhonePe, GPay, Paytm, BHIM, or any bank UPI app — your family unlocks automatically when you return.
            </T>
            <View style={styles.liveRow}>
              <ActivityIndicator size="small" color={colors.primary} />
              <T size="xs" bold color={colors.primaryDark}>Listening for live confirmation...</T>
            </View>
            <View style={{ width: '100%', gap: spacing.sm, marginTop: spacing.lg }}>
              {order.checkoutUrl && (
                <Button
                  title={openedBrowser ? `Open ${activeApp.name} / Razorpay Again` : `Pay Now with ${activeApp.name}`}
                  icon="open-outline"
                  onPress={() => void openHostedCheckout()}
                  full
                />
              )}
              <Button
                title={checkingLive ? 'Checking...' : 'Check Payment Status Now'}
                variant="success"
                icon="checkmark-circle-outline"
                loading={checkingLive}
                onPress={() => void pollOrderStatusNow(true)}
                full
              />
              <Button title="Cancel" variant="outline" onPress={onClose} full />
            </View>
          </View>
        ) : (
          webViewEl
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  webVerifyBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  webVerifyCard: {
    backgroundColor: colors.card,
    borderRadius: 20,
    padding: spacing.xl,
    alignItems: 'center',
  },
  nativeWrap: {
    flex: 1,
    backgroundColor: colors.card,
  },
  nativeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  appStripBox: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 8,
  },
  appStripHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  appChipScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingRight: spacing.sm,
  },
  appChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  browserChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    flexShrink: 0,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  payIconCircle: {
    width: 74,
    height: 74,
    borderRadius: 24,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
});
