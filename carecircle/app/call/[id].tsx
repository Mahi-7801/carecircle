import { Ionicons } from '@expo/vector-icons';
import {
  createAudioPlayer,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import { Camera } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PermissionsAndroid, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { Avatar, Loading, Screen, T } from '../../components/ui';
import { api, getAccessToken } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { buildCallWebViewHtml } from '../../lib/callBridgeHtml';
import { createPcmAudioPlayer, startCanvasFrameSender, startPcmAudioSender, type PcmAudioPlayer } from '../../lib/callRelay';
import { uploadChatMedia } from '../../lib/chatMedia';
import { resolveAuthorizedMediaUrl } from '../../lib/config';
import { useFamily } from '../../lib/family';
import { useLang } from '../../lib/lang';
import { useRealtime } from '../../lib/realtime';
import { playSound, startCallRingtone, startOutgoingRingtone, stopCallRingtone } from '../../lib/sounds';
import { colors, spacing } from '../../lib/theme';
import type { ChatCall } from '../../lib/types';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

type WebViewHandle = { injectJavaScript?: (script: string) => void };
type NativeWebViewProps = React.ComponentProps<typeof WebView> & { ref?: React.Ref<WebViewHandle> };
const NativeWebView = WebView as unknown as React.ComponentType<NativeWebViewProps>;

function formatElapsed(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export default function CallRoomScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const callId = Number(id);
  const { user, status: authStatus } = useAuth();
  const { members } = useFamily();
  const { t } = useLang();
  const { sendWsPayload, subscribe } = useRealtime();
  const insets = useSafeAreaInsets();

  const [call, setCall] = useState<ChatCall | null>(null);
  const [loading, setLoading] = useState(true);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [mobilePermsReady, setMobilePermsReady] = useState(Platform.OS === 'web');
  const [elapsed, setElapsed] = useState(0);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [hasLocalVideo, setHasLocalVideo] = useState(false);
  const [remoteRelayFrame, setRemoteRelayFrame] = useState<string | null>(null);
  const [relayActive, setRelayActive] = useState(false);
  const [rtcState, setRtcState] = useState<'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed'>('idle');
  const [rtcError, setRtcError] = useState<string | null>(null);
  const [needAudioTap, setNeedAudioTap] = useState(false);
  const [talking, setTalking] = useState(false);
  const [pulseAnim] = useState(() => new Animated.Value(0));

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const rtcReadyRef = useRef(false);
  const rtcStateRef = useRef(rtcState);
  const mutedRef = useRef(muted);
  const camOffRef = useRef(camOff);
  const facingRef = useRef(facing);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const remoteVideoStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioStreamRef = useRef<MediaStream | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const hasRemoteRtcVideoRef = useRef(false);
  const localVideoElRef = useRef<HTMLVideoElement | null>(null);
  const remoteMediaElRef = useRef<HTMLMediaElement | null>(null);
  const remoteAudioElRef = useRef<HTMLAudioElement | null>(null);
  const pendingOfferRef = useRef<{ fromUserId: number; sdp: RTCSessionDescriptionInit } | null>(null);
  const pendingAnswerRef = useRef<RTCSessionDescriptionInit | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const readyFromUserRef = useRef<number | null>(null);
  const readyRetryRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const relayBootTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaCheckTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopAudioRelayRef = useRef<(() => void) | null>(null);
  const stopVideoRelayRef = useRef<(() => void) | null>(null);
  const relayBootedRef = useRef(false);
  const peerVideoOkRef = useRef(false);
  const peerAudioOkRef = useRef(false);
  const rtcVideoConfirmedRef = useRef(false);
  const rtcAudioConfirmedRef = useRef(false);
  const lastSentVideoOkRef = useRef(false);
  const lastSentAudioOkRef = useRef(false);
  const prevFramesDecodedRef = useRef(0);
  const staleVideoTicksRef = useRef(0);
  const prevAudioBytesRef = useRef(0);
  const staleAudioTicksRef = useRef(0);
  const lastOfferSentAtRef = useRef(0);
  const pcmPlayerRef = useRef<PcmAudioPlayer | null>(null);
  const webViewRef = useRef<WebViewHandle | null>(null);
  const wvReadyRef = useRef(false);
  const wvPendingRef = useRef<Record<string, unknown>[]>([]);
  const closedBackRef = useRef(false);
  const callRef = useRef<ChatCall | null>(null);
  const prevStatusRef = useRef<ChatCall['status'] | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const activeCallId = call?.status === 'ACTIVE' ? call.id : null;
  const activeCallType = call?.callType ?? null;
  const activeCallerId = call?.callerId ?? null;
  const callStatus = call?.status ?? null;
  const callAnsweredAt = call?.answeredAt ?? null;

  useEffect(() => {
    callRef.current = call;
  }, [call]);

  useEffect(() => {
    rtcStateRef.current = rtcState;
  }, [rtcState]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    camOffRef.current = camOff;
  }, [camOff]);

  useEffect(() => {
    facingRef.current = facing;
  }, [facing]);

  const sendToWebView = useCallback((payload: Record<string, unknown>) => {
    const wv = webViewRef.current;
    if (!wv || !wvReadyRef.current || !wv.injectJavaScript) {
      if (payload.type === 'stream' && payload.kind === 'frame') {
        wvPendingRef.current = wvPendingRef.current.filter(
          (item) => !(item.type === 'stream' && item.kind === 'frame')
        );
      }
      wvPendingRef.current.push(payload);
      return;
    }
    wv.injectJavaScript(
      `try{window.__ccHostMsg&&window.__ccHostMsg(${JSON.stringify(payload)})}catch(_e){}true;`
    );
  }, []);

  const exitCallScreen = useCallback(() => {
    if (closedBackRef.current) return;
    closedBackRef.current = true;
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/chat');
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const remoteEl = remoteMediaElRef.current;
    const targetVideoStream = callRef.current?.callType === 'VIDEO'
      ? (remoteVideoStreamRef.current ?? remoteStreamRef.current)
      : (remoteAudioStreamRef.current ?? remoteStreamRef.current);
    if (remoteEl && targetVideoStream) {
      if (callRef.current?.callType === 'VIDEO') {
        remoteEl.muted = true;
      }
      if (remoteEl.srcObject !== targetVideoStream) {
        remoteEl.srcObject = targetVideoStream;
      }
      void remoteEl.play?.().catch(() => {
        if (callRef.current?.callType !== 'VIDEO') setNeedAudioTap(true);
      });
    }
    const audioEl = remoteAudioElRef.current;
    if (audioEl && remoteAudioStreamRef.current) {
      if (audioEl.srcObject !== remoteAudioStreamRef.current) {
        audioEl.srcObject = remoteAudioStreamRef.current;
      }
      void audioEl.play?.().catch(() => setNeedAudioTap(true));
    }
    const localEl = localVideoElRef.current;
    if (localEl && localStreamRef.current) {
      localEl.muted = true;
      if (localEl.srcObject !== localStreamRef.current) {
        localEl.srcObject = localStreamRef.current;
      }
      void localEl.play?.().catch(() => {});
    }
  }, [activeCallType, callStatus, hasRemoteVideo, hasLocalVideo, camOff, rtcState]);

  const resumeRemoteAudio = () => {
    setNeedAudioTap(false);
    if (Platform.OS !== 'web') {
      sendToWebView({ type: 'resumeAudio' });
      return;
    }
    pcmPlayerRef.current?.resume();
    const audioEl = remoteAudioElRef.current;
    if (audioEl && remoteAudioStreamRef.current) {
      if (audioEl.srcObject !== remoteAudioStreamRef.current) {
        audioEl.srcObject = remoteAudioStreamRef.current;
      }
      void audioEl.play?.().catch(() => setNeedAudioTap(true));
    }
    const el = remoteMediaElRef.current;
    if (el) {
      const targetStream = callRef.current?.callType === 'VIDEO'
        ? (remoteVideoStreamRef.current ?? remoteStreamRef.current)
        : (remoteAudioStreamRef.current ?? remoteStreamRef.current);
      if (targetStream && el.srcObject !== targetStream) {
        el.srcObject = targetStream;
      }
      void el.play?.().catch(() => {
        if (callRef.current?.callType !== 'VIDEO') setNeedAudioTap(true);
      });
    }
  };

  const loadCall = useCallback(async () => {
    if (!Number.isFinite(callId) || authStatus !== 'authed') return;
    try {
      const res = await api.get<{ call: ChatCall; iceServers?: RTCIceServer[] }>(`/calls/${callId}`);
      if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        iceServersRef.current = res.iceServers;
      }
      setCall(res.call);
    } catch {
      // Handle gently
    } finally {
      setLoading(false);
    }
  }, [callId, authStatus]);

  useEffect(() => {
    if (authStatus === 'loading') return;
    const kick = setTimeout(() => void loadCall(), 0);
    const poll = setInterval(() => void loadCall(), 3000);
    return () => {
      clearTimeout(kick);
      clearInterval(poll);
    };
  }, [loadCall, authStatus]);

  // Play outgoing calling ringback on caller side & incoming ringtone on callee side while RINGING
  useEffect(() => {
    if (!callStatus || !activeCallerId || !user?.id) return;

    if (callStatus === 'RINGING') {
      if (activeCallerId === user.id) {
        void startOutgoingRingtone();
      } else {
        void startCallRingtone();
      }
    } else {
      stopCallRingtone();
      if (prevStatusRef.current === 'RINGING' && callStatus === 'ACTIVE') {
        void playSound('confirm');
      }
    }
    prevStatusRef.current = callStatus;
  }, [callStatus, activeCallerId, user?.id]);

  useEffect(() => {
    return () => {
      stopCallRingtone();
    };
  }, []);

  useEffect(() => {
    if (callStatus !== 'RINGING') {
      pulseAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulseAnim, {
        toValue: 1,
        duration: 1800,
        easing: Easing.out(Easing.ease),
        useNativeDriver: Platform.OS !== 'web',
      })
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [callStatus, pulseAnim]);

  useEffect(() => {
    if (callStatus !== 'ACTIVE') return;
    const timer = setInterval(() => {
      const start = callAnsweredAt ? new Date(callAnsweredAt).getTime() : Date.now();
      setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [callStatus, callAnsweredAt]);

  // Request OS camera & microphone permissions on mobile before launching the WebRTC bridge
  useEffect(() => {
    if (Platform.OS === 'web' || !activeCallId || !activeCallType) return;
    let alive = true;
    (async () => {
      try {
        if (activeCallType === 'VIDEO') {
          await Camera.requestCameraPermissionsAsync().catch(() => {});
        }
        await requestRecordingPermissionsAsync().catch(() => {});
        if (Platform.OS === 'android') {
          const androidPerms =
            activeCallType === 'VIDEO'
              ? [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, PermissionsAndroid.PERMISSIONS.CAMERA]
              : [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
          await PermissionsAndroid.requestMultiple(androidPerms).catch(() => {});
        } else if (Platform.OS === 'ios') {
          await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }).catch(() => {});
        }
      } finally {
        if (alive) setMobilePermsReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeCallId, activeCallType]);

  const hasVerifiedRemoteWebRtcVideo = useCallback((): boolean => {
    if (callRef.current?.callType !== 'VIDEO') return false;
    const stream = remoteVideoStreamRef.current ?? remoteStreamRef.current;
    if (!stream || !stream.getVideoTracks().some((t) => t.readyState === 'live')) return false;
    const el = remoteMediaElRef.current;
    if (!el || typeof HTMLVideoElement === 'undefined' || !(el instanceof HTMLVideoElement)) return false;
    return el.videoWidth > 0 && el.videoHeight > 0 && el.readyState >= 2;
  }, []);

  const stopWebRelay = useCallback(() => {
    relayBootedRef.current = false;
    if (relayBootTimerRef.current) {
      clearTimeout(relayBootTimerRef.current);
      relayBootTimerRef.current = null;
    }
    if (stopAudioRelayRef.current) {
      stopAudioRelayRef.current();
      stopAudioRelayRef.current = null;
    }
    if (stopVideoRelayRef.current) {
      stopVideoRelayRef.current();
      stopVideoRelayRef.current = null;
    }
    setRelayActive(false);
  }, []);

  const ensurePcmPlayer = useCallback(() => {
    if (!pcmPlayerRef.current) {
      pcmPlayerRef.current = createPcmAudioPlayer(() => setNeedAudioTap(true));
    }
    return pcmPlayerRef.current;
  }, []);

  const syncWebRelaySenders = useCallback(
    (stream: MediaStream | null, callTypeValue: ChatCall['callType']) => {
      if (Platform.OS !== 'web' || !relayBootedRef.current) return;
      ensurePcmPlayer();
      const needAudio = !peerAudioOkRef.current && Boolean(stream && stream.getAudioTracks().length > 0);
      const needVideo = callTypeValue === 'VIDEO' && !peerVideoOkRef.current && !camOffRef.current;

      if (needAudio && !stopAudioRelayRef.current && stream) {
        stopAudioRelayRef.current = startPcmAudioSender(
          stream,
          () => mutedRef.current,
          (data, sampleRate) => {
            sendWsPayload({ type: 'call:stream', callId, kind: 'audio', sampleRate, data });
          }
        );
      } else if (!needAudio && stopAudioRelayRef.current) {
        stopAudioRelayRef.current();
        stopAudioRelayRef.current = null;
      }

      if (needVideo && !stopVideoRelayRef.current) {
        stopVideoRelayRef.current = startCanvasFrameSender(
          () => localVideoElRef.current,
          () => camOffRef.current,
          (data) => {
            sendWsPayload({ type: 'call:stream', callId, kind: 'frame', data });
          }
        );
      } else if (!needVideo && stopVideoRelayRef.current) {
        stopVideoRelayRef.current();
        stopVideoRelayRef.current = null;
      }

      setRelayActive(Boolean(stopAudioRelayRef.current || stopVideoRelayRef.current));
    },
    [callId, ensurePcmPlayer, sendWsPayload]
  );

  const startWebRelay = useCallback(
    (stream: MediaStream | null, callTypeValue: ChatCall['callType']) => {
      if (Platform.OS !== 'web') return;
      relayBootedRef.current = true;
      syncWebRelaySenders(stream, callTypeValue);
    },
    [syncWebRelaySenders]
  );

  const cleanupWebRtc = useCallback(() => {
    rtcReadyRef.current = false;
    hasRemoteRtcVideoRef.current = false;
    rtcVideoConfirmedRef.current = false;
    rtcAudioConfirmedRef.current = false;
    peerVideoOkRef.current = false;
    peerAudioOkRef.current = false;
    lastSentVideoOkRef.current = false;
    lastSentAudioOkRef.current = false;
    prevFramesDecodedRef.current = 0;
    staleVideoTicksRef.current = 0;
    prevAudioBytesRef.current = 0;
    staleAudioTicksRef.current = 0;
    lastOfferSentAtRef.current = 0;
    if (mediaCheckTimerRef.current) {
      clearInterval(mediaCheckTimerRef.current);
      mediaCheckTimerRef.current = null;
    }
    stopWebRelay();
    if (pcmPlayerRef.current) {
      pcmPlayerRef.current.close();
      pcmPlayerRef.current = null;
    }
    setRemoteRelayFrame(null);

    if (Platform.OS !== 'web') {
      if (wvReadyRef.current && webViewRef.current?.injectJavaScript) {
        webViewRef.current.injectJavaScript(`window.__ccHostMsg && window.__ccHostMsg({"type":"cleanup"}); true;`);
      }
      wvReadyRef.current = false;
      wvPendingRef.current = [];
    }

    if (readyRetryRef.current) {
      clearInterval(readyRetryRef.current);
      readyRetryRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.ontrack = null;
      pcRef.current.onicecandidate = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    remoteStreamRef.current = null;
    remoteVideoStreamRef.current = null;
    remoteAudioStreamRef.current = null;
    pendingOfferRef.current = null;
    pendingAnswerRef.current = null;
    pendingIceRef.current = [];
    readyFromUserRef.current = null;
  }, [stopWebRelay]);

  const flushIceQueue = useCallback(async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription) return;
    const queued = pendingIceRef.current.splice(0, pendingIceRef.current.length);
    for (const c of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    }
  }, []);

  const sendOfferToPeer = useCallback(
    async (pc: RTCPeerConnection, targetUserId?: number | null, iceRestart = false) => {
      const currentCall = callRef.current;
      if (!currentCall) return;
      if (pc.signalingState !== 'stable') {
        await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
      }
      lastOfferSentAtRef.current = Date.now();
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: currentCall.callType === 'VIDEO',
        iceRestart,
      });
      await pc.setLocalDescription(offer);
      sendWsPayload({
        type: 'call:signal',
        callId,
        ...(targetUserId ? { targetUserId } : {}),
        signalType: 'offer',
        data: offer,
      });
    },
    [callId, sendWsPayload]
  );

  const acceptOffer = useCallback(
    async (pc: RTCPeerConnection, fromUserId: number, sdp: RTCSessionDescriptionInit) => {
      if (pc.signalingState !== 'stable') {
        await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
      }
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendWsPayload({
        type: 'call:signal',
        callId,
        targetUserId: fromUserId,
        signalType: 'answer',
        data: answer,
      });
      if (readyRetryRef.current) {
        clearInterval(readyRetryRef.current);
        readyRetryRef.current = null;
      }
      await flushIceQueue(pc);
    },
    [callId, flushIceQueue, sendWsPayload]
  );

  // Built-in peer-to-peer WebRTC on Web + automatic self-hosted live WS relay fallback
  useEffect(() => {
    if (Platform.OS !== 'web' || !activeCallId || !activeCallType || !activeCallerId || !user?.id || pcRef.current) return;
    if (typeof RTCPeerConnection === 'undefined') {
      const tId = setTimeout(() => setRtcError('WebRTC not supported in this browser'), 0);
      return () => clearTimeout(tId);
    }

    let cancelled = false;
    const isCallerSide = activeCallerId === user.id;

    const startRtc = async () => {
      setRtcState('connecting');
      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcRef.current = pc;

      const pollWebMediaHealth = async () => {
        if (pcRef.current !== pc) return;
        const vidEl = remoteMediaElRef.current;
        if (callRef.current?.callType === 'VIDEO' && remoteVideoStreamRef.current && vidEl?.paused) {
          void vidEl.play?.().catch(() => {});
        }
        const vidReady = hasVerifiedRemoteWebRtcVideo();
        let vidActive = vidReady;
        let audActive = false;

        if (typeof pc.getStats === 'function') {
          try {
            const stats = await pc.getStats();
            let framesNow = 0;
            let audioBytesNow = 0;
            stats.forEach((report: Record<string, unknown>) => {
              if (report.type === 'inbound-rtp' && !report.isRemote) {
                if (report.kind === 'video' || report.mediaType === 'video') {
                  framesNow += Number(report.framesDecoded ?? 0);
                } else if (report.kind === 'audio' || report.mediaType === 'audio') {
                  audioBytesNow += Number(report.bytesReceived ?? 0);
                }
              }
            });
            if (vidReady) {
              if (framesNow > prevFramesDecodedRef.current) {
                staleVideoTicksRef.current = 0;
                vidActive = true;
              } else if (framesNow > 0 && rtcStateRef.current === 'connected' && staleVideoTicksRef.current < 5) {
                staleVideoTicksRef.current += 1;
                vidActive = true;
              } else {
                staleVideoTicksRef.current += 1;
                vidActive = framesNow === 0 ? false : staleVideoTicksRef.current < 5;
              }
              prevFramesDecodedRef.current = framesNow;
            } else {
              staleVideoTicksRef.current += 1;
              vidActive = false;
            }
            const audioEl = callRef.current?.callType === 'VIDEO' ? remoteAudioElRef.current : remoteMediaElRef.current;
            if (audioBytesNow > prevAudioBytesRef.current && !audioEl?.paused) {
              staleAudioTicksRef.current = 0;
              audActive = true;
            } else if (audioBytesNow > 0 && rtcStateRef.current === 'connected' && !audioEl?.paused && staleAudioTicksRef.current < 5) {
              staleAudioTicksRef.current += 1;
              audActive = true;
            } else {
              staleAudioTicksRef.current += 1;
              audActive = false;
            }
            prevAudioBytesRef.current = audioBytesNow;
          } catch {
            vidActive = vidReady;
          }
        }

        hasRemoteRtcVideoRef.current = vidReady;
        rtcVideoConfirmedRef.current = vidActive;
        rtcAudioConfirmedRef.current = audActive;

        if (vidReady) {
          setRemoteRelayFrame(null);
          setHasRemoteVideo(true);
        }

        if (rtcVideoConfirmedRef.current && !lastSentVideoOkRef.current) {
          lastSentVideoOkRef.current = true;
          sendWsPayload({
            type: 'call:signal',
            callId,
            ...(readyFromUserRef.current ? { targetUserId: readyFromUserRef.current } : {}),
            signalType: 'videoOk',
            data: { active: true },
          });
        } else if (!rtcVideoConfirmedRef.current && lastSentVideoOkRef.current && staleVideoTicksRef.current >= 5) {
          lastSentVideoOkRef.current = false;
          sendWsPayload({
            type: 'call:signal',
            callId,
            ...(readyFromUserRef.current ? { targetUserId: readyFromUserRef.current } : {}),
            signalType: 'videoOk',
            data: { active: false },
          });
        }

        if (rtcAudioConfirmedRef.current && !lastSentAudioOkRef.current) {
          lastSentAudioOkRef.current = true;
          sendWsPayload({
            type: 'call:signal',
            callId,
            ...(readyFromUserRef.current ? { targetUserId: readyFromUserRef.current } : {}),
            signalType: 'audioOk',
            data: { active: true },
          });
        } else if (!rtcAudioConfirmedRef.current && lastSentAudioOkRef.current && staleAudioTicksRef.current >= 5) {
          lastSentAudioOkRef.current = false;
          sendWsPayload({
            type: 'call:signal',
            callId,
            ...(readyFromUserRef.current ? { targetUserId: readyFromUserRef.current } : {}),
            signalType: 'audioOk',
            data: { active: false },
          });
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          sendWsPayload({
            type: 'call:signal',
            callId,
            ...(readyFromUserRef.current ? { targetUserId: readyFromUserRef.current } : {}),
            signalType: 'ice',
            data: ev.candidate,
          });
        }
      };

      const syncConnectionUi = () => {
        const st = pc.connectionState;
        const ice = pc.iceConnectionState;
        if (st === 'connected' || ice === 'connected' || ice === 'completed') {
          setRtcState('connected');
          void pollWebMediaHealth();
        } else if (st === 'failed' || ice === 'failed') {
          setRtcState('failed');
          peerVideoOkRef.current = false;
          peerAudioOkRef.current = false;
          startWebRelay(localStreamRef.current, activeCallType);
          if (isCallerSide && rtcReadyRef.current) {
            void sendOfferToPeer(pc, readyFromUserRef.current, true).catch(() => {});
          }
        } else if (st === 'disconnected' || ice === 'disconnected') {
          setRtcState('reconnecting');
          startWebRelay(localStreamRef.current, activeCallType);
        }
      };
      pc.onconnectionstatechange = syncConnectionUi;
      pc.oniceconnectionstatechange = syncConnectionUi;

      pc.ontrack = (ev) => {
        let remoteStream = remoteStreamRef.current;
        if (!remoteStream) {
          remoteStream = new MediaStream();
          remoteStreamRef.current = remoteStream;
        }
        const tracks: MediaStreamTrack[] = [];
        if (ev.track) tracks.push(ev.track);
        if (ev.streams?.[0]) {
          for (const st of ev.streams[0].getTracks()) {
            if (!tracks.includes(st)) tracks.push(st);
          }
        }
        let addedVideo = false;
        let addedAudio = false;
        for (const tr of tracks) {
          if (!remoteStream.getTracks().some((x) => x.id === tr.id)) {
            remoteStream.addTrack(tr);
          }
          if (tr.kind === 'video') {
            if (!remoteVideoStreamRef.current) remoteVideoStreamRef.current = new MediaStream();
            if (!remoteVideoStreamRef.current.getTracks().some((x) => x.id === tr.id)) {
              remoteVideoStreamRef.current.addTrack(tr);
              addedVideo = true;
            }
            tr.onunmute = () => {
              void remoteMediaElRef.current?.play?.().catch(() => {});
              void pollWebMediaHealth();
            };
            tr.onended = () => {
              void pollWebMediaHealth();
            };
          } else if (tr.kind === 'audio') {
            if (!remoteAudioStreamRef.current) remoteAudioStreamRef.current = new MediaStream();
            if (!remoteAudioStreamRef.current.getTracks().some((x) => x.id === tr.id)) {
              remoteAudioStreamRef.current.addTrack(tr);
              addedAudio = true;
            }
            tr.onunmute = () => {
              const targetAudio = activeCallType === 'VIDEO' ? remoteAudioElRef.current : remoteMediaElRef.current;
              void targetAudio?.play?.().catch(() => setNeedAudioTap(true));
              void pollWebMediaHealth();
            };
          }
        }
        if (addedVideo && activeCallType === 'VIDEO' && remoteMediaElRef.current) {
          remoteMediaElRef.current.muted = true;
          remoteMediaElRef.current.srcObject = remoteVideoStreamRef.current;
          void remoteMediaElRef.current.play?.().catch(() => {});
        }
        if (addedAudio) {
          const targetAudio = activeCallType === 'VIDEO' ? remoteAudioElRef.current : remoteMediaElRef.current;
          if (targetAudio) {
            targetAudio.srcObject = remoteAudioStreamRef.current;
            void targetAudio.play?.().catch(() => setNeedAudioTap(true));
          }
        }
        void pollWebMediaHealth();
      };

      let stream: MediaStream | null = null;
      const canCapture = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
      const audioCfg = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      if (canCapture) {
        if (activeCallType === 'VIDEO') {
          stream = await navigator.mediaDevices
            .getUserMedia({ video: { facingMode: facingRef.current === 'back' ? 'environment' : 'user' }, audio: audioCfg })
            .catch(() => navigator.mediaDevices.getUserMedia({ video: true, audio: audioCfg }))
            .catch(() => navigator.mediaDevices.getUserMedia({ video: false, audio: audioCfg }))
            .catch(() => null);
        } else {
          stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: audioCfg }).catch(() => null);
        }
      }

      if (cancelled || pcRef.current !== pc) {
        stream?.getTracks().forEach((tr) => tr.stop());
        return;
      }

      if (stream) {
        localStreamRef.current = stream;
        stream.getAudioTracks().forEach((t) => {
          t.enabled = !mutedRef.current;
        });
        stream.getVideoTracks().forEach((t) => {
          t.enabled = !camOffRef.current;
        });
        setHasLocalVideo(stream.getVideoTracks().length > 0);
        stream.getTracks().forEach((track) => pc.addTrack(track, stream!));
        if (localVideoElRef.current && stream.getVideoTracks().length > 0) {
          localVideoElRef.current.muted = true;
          localVideoElRef.current.srcObject = stream;
          void localVideoElRef.current.play?.().catch(() => {});
        }
        if (activeCallType === 'VIDEO' && stream.getVideoTracks().length === 0) {
          pc.addTransceiver('video', { direction: 'recvonly' });
          setRtcError('Camera unavailable — audio only');
        }
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        if (activeCallType === 'VIDEO') {
          pc.addTransceiver('video', { direction: 'recvonly' });
        }
        const isInsecureOrigin =
          typeof window !== 'undefined' &&
          !window.isSecureContext &&
          window.location.hostname !== 'localhost' &&
          window.location.hostname !== '127.0.0.1';
        setRtcError(
          isInsecureOrigin
            ? 'Browser mic/camera blocked over HTTP LAN — listening only (open via localhost or HTTPS to talk)'
            : 'Camera/microphone permission denied — listening only'
        );
      }

      rtcReadyRef.current = true;

      if (mediaCheckTimerRef.current) clearInterval(mediaCheckTimerRef.current);
      mediaCheckTimerRef.current = setInterval(() => {
        void pollWebMediaHealth();
      }, 600);

      if (relayBootTimerRef.current) clearTimeout(relayBootTimerRef.current);
      relayBootTimerRef.current = setTimeout(() => {
        if (pcRef.current === pc) {
          startWebRelay(localStreamRef.current, activeCallType);
        }
      }, 1200);

      if (isCallerSide) {
        try {
          if (pendingAnswerRef.current) {
            await pc.setRemoteDescription(new RTCSessionDescription(pendingAnswerRef.current));
            pendingAnswerRef.current = null;
            await flushIceQueue(pc);
          } else {
            await sendOfferToPeer(pc, readyFromUserRef.current);
          }
        } catch {
          // Will retry when callee sends ready
        }
      } else {
        if (pendingOfferRef.current) {
          const queued = pendingOfferRef.current;
          pendingOfferRef.current = null;
          readyFromUserRef.current = queued.fromUserId;
          await acceptOffer(pc, queued.fromUserId, queued.sdp).catch(() => {});
        } else {
          const pingReady = () => {
            if (!pcRef.current || pcRef.current.remoteDescription) {
              if (readyRetryRef.current) {
                clearInterval(readyRetryRef.current);
                readyRetryRef.current = null;
              }
              return;
            }
            sendWsPayload({
              type: 'call:signal',
              callId,
              targetUserId: activeCallerId,
              signalType: 'ready',
              data: {},
            });
          };
          pingReady();
          let attempts = 0;
          readyRetryRef.current = setInterval(() => {
            attempts += 1;
            if (attempts >= 30 || !pcRef.current || pcRef.current.remoteDescription) {
              if (readyRetryRef.current) {
                clearInterval(readyRetryRef.current);
                readyRetryRef.current = null;
              }
              return;
            }
            pingReady();
          }, 1400);
        }
      }
    };

    void startRtc();
    return () => {
      cancelled = true;
    };
  }, [
    activeCallId,
    activeCallType,
    activeCallerId,
    callId,
    user?.id,
    acceptOffer,
    flushIceQueue,
    hasVerifiedRemoteWebRtcVideo,
    sendOfferToPeer,
    sendWsPayload,
    startWebRelay,
  ]);

  useEffect(() => {
    const curr = callRef.current;
    if (Platform.OS !== 'web' || !relayBootedRef.current || !curr) return;
    syncWebRelaySenders(localStreamRef.current, curr.callType);
  }, [camOff, syncWebRelaySenders]);

  const handleWebViewMessage = useCallback(
    (rawData: string) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'readyToBridge') {
        wvReadyRef.current = true;
        const currentCall = callRef.current;
        const initMsg = {
          type: 'init',
          isCaller: currentCall?.callerId === user?.id,
          callType: currentCall?.callType ?? 'VIDEO',
          muted: mutedRef.current,
          camOff: camOffRef.current,
          facing: facingRef.current,
          iceServers: iceServersRef.current,
        };
        sendToWebView(initMsg);
        const queued = wvPendingRef.current.splice(0, wvPendingRef.current.length);
        for (const item of queued) {
          sendToWebView(item);
        }
        return;
      }

      if (msg.type === 'signalOut') {
        sendWsPayload({
          type: 'call:signal',
          callId,
          ...(msg.targetUserId ? { targetUserId: msg.targetUserId } : {}),
          signalType: msg.signalType,
          data: msg.data,
        });
        return;
      }

      if (msg.type === 'streamOut') {
        sendWsPayload({
          type: 'call:stream',
          callId,
          kind: msg.kind,
          sampleRate: msg.sampleRate,
          data: msg.data,
        });
        return;
      }

      if (msg.type === 'rtcState') {
        const nextState = msg.state as typeof rtcState;
        if (nextState) setRtcState(nextState);
        if (typeof msg.relayActive === 'boolean') setRelayActive(msg.relayActive);
        if (typeof msg.hasRemoteVideo === 'boolean') setHasRemoteVideo(msg.hasRemoteVideo);
        if (typeof msg.hasLocalVideo === 'boolean') setHasLocalVideo(msg.hasLocalVideo);
        if (typeof msg.error === 'string' || msg.error === null) setRtcError(msg.error);
        if (msg.needAudioTap) setNeedAudioTap(true);
      }
    },
    [callId, sendToWebView, sendWsPayload, user?.id]
  );

  // Listen for real-time call status updates, WebRTC signaling, live media relay, & PTT clips
  useEffect(() => {
    const unsub = subscribe((evt) => {
      if (evt.type === 'call:status' && evt.call.id === callId) {
        setCall(evt.call);
        if (evt.call.status === 'ENDED' || evt.call.status === 'DECLINED' || evt.call.status === 'MISSED') {
          cleanupWebRtc();
          setTimeout(exitCallScreen, 800);
        }
      }

      if (evt.type === 'call:voice' && evt.callId === callId && evt.fromUserId !== user?.id) {
        const uri = resolveAuthorizedMediaUrl(evt.mediaUrl, getAccessToken());
        if (uri) {
          const playIncomingVoice = () => {
            try {
              const player = createAudioPlayer({ uri });
              const sub = player.addListener('playbackStatusUpdate', (s) => {
                if (s.didJustFinish) {
                  sub.remove();
                  player.remove();
                }
              });
              player.play();
            } catch {
              // Ignore autoplay guard
            }
          };
          if (Platform.OS !== 'web') {
            void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true })
              .catch(() => {})
              .finally(playIncomingVoice);
          } else {
            playIncomingVoice();
          }
        }
      }

      if (evt.type === 'call:stream' && evt.callId === callId && evt.fromUserId !== user?.id) {
        if (Platform.OS !== 'web') {
          sendToWebView({
            type: 'stream',
            fromUserId: evt.fromUserId,
            kind: evt.kind,
            data: evt.data,
            sampleRate: evt.sampleRate,
          });
          return;
        }
        if (!relayBootedRef.current) {
          startWebRelay(localStreamRef.current, callRef.current?.callType ?? 'VIDEO');
        }
        if (evt.kind === 'audio' && evt.data) {
          if (!rtcAudioConfirmedRef.current) {
            ensurePcmPlayer().playChunk(evt.data, evt.sampleRate ?? 16000);
          }
        } else if (evt.kind === 'frame' && evt.data && callRef.current?.callType === 'VIDEO') {
          if (!hasVerifiedRemoteWebRtcVideo()) {
            setRemoteRelayFrame(evt.data);
            setHasRemoteVideo(true);
          }
        } else if (evt.kind === 'camOff' && evt.data === '1' && callRef.current?.callType === 'VIDEO') {
          setRemoteRelayFrame(null);
          if (!hasVerifiedRemoteWebRtcVideo()) {
            setHasRemoteVideo(false);
          }
        }
        return;
      }

      if (evt.type === 'call:signal' && evt.callId === callId && evt.fromUserId !== user?.id) {
        if (Platform.OS !== 'web') {
          sendToWebView({
            type: 'signal',
            fromUserId: evt.fromUserId,
            signalType: evt.signalType,
            data: evt.data,
          });
          return;
        }

        const pc = pcRef.current;
        if (evt.signalType === 'videoOk') {
          const info = (evt.data ?? {}) as { active?: boolean };
          peerVideoOkRef.current = Boolean(info.active);
          syncWebRelaySenders(localStreamRef.current, callRef.current?.callType ?? 'VIDEO');
          return;
        }
        if (evt.signalType === 'audioOk') {
          const info = (evt.data ?? {}) as { active?: boolean };
          peerAudioOkRef.current = Boolean(info.active);
          syncWebRelaySenders(localStreamRef.current, callRef.current?.callType ?? 'VIDEO');
          return;
        }
        if (evt.signalType === 'ready') {
          readyFromUserRef.current = evt.fromUserId;
          if (pc && rtcReadyRef.current && callRef.current?.callerId === user?.id) {
            const alreadyAnswered = Boolean(pc.currentRemoteDescription);
            const offerFresh = pc.signalingState === 'have-local-offer' && Date.now() - lastOfferSentAtRef.current < 3000;
            if (!alreadyAnswered && !offerFresh) {
              void sendOfferToPeer(pc, evt.fromUserId, false).catch(() => {});
            }
          }
          return;
        }
        if (evt.signalType === 'offer') {
          readyFromUserRef.current = evt.fromUserId;
          const sdp = evt.data as RTCSessionDescriptionInit;
          if (!pc || !rtcReadyRef.current) {
            pendingOfferRef.current = { fromUserId: evt.fromUserId, sdp };
            return;
          }
          void acceptOffer(pc, evt.fromUserId, sdp).catch(() => {});
          return;
        }
        if (evt.signalType === 'answer') {
          const sdp = evt.data as RTCSessionDescriptionInit;
          if (!pc || !rtcReadyRef.current) {
            pendingAnswerRef.current = sdp;
            return;
          }
          void pc
            .setRemoteDescription(new RTCSessionDescription(sdp))
            .then(() => flushIceQueue(pc))
            .catch(() => {});
          return;
        }
        if (evt.signalType === 'ice') {
          const cand = evt.data as RTCIceCandidateInit;
          if (!pc || !rtcReadyRef.current || !pc.remoteDescription) {
            pendingIceRef.current.push(cand);
          } else {
            void pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        }
      }
    });
    return unsub;
  }, [
    subscribe,
    callId,
    cleanupWebRtc,
    exitCallScreen,
    acceptOffer,
    ensurePcmPlayer,
    flushIceQueue,
    hasVerifiedRemoteWebRtcVideo,
    sendOfferToPeer,
    sendToWebView,
    startWebRelay,
    syncWebRelaySenders,
    user?.id,
  ]);

  useEffect(() => cleanupWebRtc, [cleanupWebRtc]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (Platform.OS !== 'web') {
      sendToWebView({ type: 'mute', muted: next });
      return;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((tr) => {
        tr.enabled = !next;
      });
    }
  };

  const toggleCamera = () => {
    const next = !camOff;
    setCamOff(next);
    if (Platform.OS !== 'web') {
      sendToWebView({ type: 'camOff', camOff: next });
      return;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((tr) => {
        tr.enabled = !next;
      });
    }
    if (relayBootedRef.current) {
      sendWsPayload({ type: 'call:stream', callId, kind: 'camOff', data: next ? '1' : '0' });
    }
  };

  const flipCamera = () => {
    const next = facing === 'front' ? 'back' : 'front';
    setFacing(next);
    if (Platform.OS !== 'web') {
      sendToWebView({ type: 'flip', facing: next });
      return;
    }
    if (localStreamRef.current && callRef.current?.callType === 'VIDEO' && navigator.mediaDevices?.getUserMedia) {
      void navigator.mediaDevices
        .getUserMedia({ video: { facingMode: next === 'back' ? 'environment' : 'user' }, audio: false })
        .then(async (camStream) => {
          const newTrack = camStream.getVideoTracks()[0];
          const currStream = localStreamRef.current;
          if (!newTrack || !currStream) return;
          newTrack.enabled = !camOffRef.current;
          for (const old of currStream.getVideoTracks()) {
            currStream.removeTrack(old);
            old.stop();
          }
          currStream.addTrack(newTrack);
          const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
          if (sender) await sender.replaceTrack(newTrack);
          if (localVideoElRef.current) {
            localVideoElRef.current.srcObject = new MediaStream(currStream.getTracks());
            void localVideoElRef.current.play?.().catch(() => {});
          }
        })
        .catch(() => {});
    }
  };

  const togglePushToTalk = async () => {
    if (!call) return;
    if (!talking) {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) return;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }).catch(() => {});
      await recorder.prepareToRecordAsync();
      recorder.record();
      setTalking(true);
      return;
    }
    setTalking(false);
    try {
      await recorder.stop();
    } catch {
      // Ignore
    }
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
    if (recorder.uri) {
      try {
        const ext = Platform.OS === 'web' ? 'webm' : 'm4a';
        const mimeType = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
        const uploaded = await uploadChatMedia({
          familyId: call.familyId,
          kind: 'AUDIO',
          uri: recorder.uri,
          fileName: `call-voice-${Date.now()}.${ext}`,
          mimeType,
        });
        sendWsPayload({ type: 'call:voice', callId: call.id, mediaUrl: uploaded.mediaUrl });
      } catch {
        // Ignore transient clip upload error
      }
    }
  };

  const hangup = async () => {
    stopCallRingtone();
    cleanupWebRtc();
    try {
      await api.post(`/calls/${callId}/end`, {});
    } catch {
      // Ignore if already ended
    }
    exitCallScreen();
  };

  const topPipOffset = Math.max(insets.top, 16) + 92;
  const [initialTopPip] = useState(topPipOffset);
  const webViewHtml = useMemo(() => buildCallWebViewHtml(initialTopPip), [initialTopPip]);

  useEffect(() => {
    if (Platform.OS !== 'web' && wvReadyRef.current) {
      sendToWebView({ type: 'layout', topPipPx: topPipOffset });
    }
  }, [topPipOffset, sendToWebView]);

  if (authStatus === 'loading' || loading || !call) {
    return (
      <Screen scroll={false} padded={false}>
        <View style={styles.stage}>
          <Loading />
        </View>
      </Screen>
    );
  }

  const isCaller = call.callerId === user?.id;
  const peerName = isCaller ? (call.calleeName ?? call.familyName ?? t('chat.everyone')) : call.callerName;
  const peerAvatarUrl = isCaller
    ? (call.calleeId ? members.find((m) => m.userId === call.calleeId)?.avatarUrl : undefined)
    : call.callerAvatarUrl;
  const pulseScale = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.48] });
  const pulseOpacity = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] });
  const canPushToTalk = call.status === 'ACTIVE' && Boolean(rtcError) && !relayActive;
  const rtcSuffix =
    call.status === 'ACTIVE'
      ? rtcState === 'connected'
        ? ' · HD'
        : relayActive
          ? ' · Live'
          : rtcState === 'reconnecting'
            ? ' · Reconnecting'
            : rtcState === 'connecting'
              ? ' · Connecting'
              : ''
      : '';
  const statusLabel =
    call.status === 'ACTIVE'
      ? `${t('call.connected')} · ${formatElapsed(elapsed)}${rtcSuffix}`
      : call.status === 'ENDED' || call.status === 'DECLINED' || call.status === 'MISSED'
        ? t('call.ended')
        : isCaller
          ? t('call.calling', { name: peerName })
          : call.callType === 'VIDEO'
            ? t('call.incomingVideo')
            : t('call.incomingAudio');

  return (
    <View style={styles.stage}>
      {/* Web Live Media Elements */}
      {Platform.OS === 'web' && call.callType === 'AUDIO' && (
        React.createElement('audio', {
          ref: remoteMediaElRef,
          autoPlay: true,
          playsInline: true,
          style: { display: 'none' },
        })
      )}

      {Platform.OS === 'web' && call.callType === 'VIDEO' && (
        <>
          {React.createElement('audio', {
            ref: remoteAudioElRef,
            autoPlay: true,
            playsInline: true,
            style: { display: 'none' },
          })}
          {React.createElement('video', {
            ref: remoteMediaElRef,
            autoPlay: true,
            muted: true,
            playsInline: true,
            onLoadedMetadata: () => {
              if (hasVerifiedRemoteWebRtcVideo()) {
                setRemoteRelayFrame(null);
                setHasRemoteVideo(true);
              }
            },
            onPlaying: () => {
              if (hasVerifiedRemoteWebRtcVideo()) {
                setRemoteRelayFrame(null);
                setHasRemoteVideo(true);
              }
            },
            style: {
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              backgroundColor: '#0F172A',
              zIndex: 1,
            },
          })}
          {remoteRelayFrame &&
            React.createElement('img', {
              src: remoteRelayFrame,
              alt: '',
              style: {
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                zIndex: 2,
              },
            })}
          {!camOff && hasLocalVideo &&
            React.createElement('video', {
              ref: localVideoElRef,
              autoPlay: true,
              muted: true,
              playsInline: true,
              style: {
                position: 'absolute',
                right: 16,
                top: topPipOffset,
                width: 120,
                height: 164,
                borderRadius: 16,
                objectFit: 'cover',
                transform: facing === 'back' ? 'none' : 'scaleX(-1)',
                border: '2px solid rgba(255,255,255,0.45)',
                backgroundColor: '#1E1B4B',
                zIndex: 6,
              },
            })}
        </>
      )}

      {/* Mobile (Android / iOS Expo Go) Built-In WebRTC + Live Relay Bridge */}
      {Platform.OS !== 'web' && call.status === 'ACTIVE' && mobilePermsReady && (
        <View style={styles.webViewWrap}>
          <NativeWebView
            ref={webViewRef}
            key={call.id}
            source={{ html: webViewHtml, baseUrl: 'https://carecircle.local' }}
            originWhitelist={['*']}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="grant"
            mixedContentMode="compatibility"
            scrollEnabled={false}
            bounces={false}
            style={styles.webView}
            onMessage={(ev) => handleWebViewMessage(ev.nativeEvent.data)}
          />
        </View>
      )}

      {/* Audio-only / Ringing / Waiting Avatar Centerpiece */}
      {(call.callType === 'AUDIO' || call.status !== 'ACTIVE' || !hasRemoteVideo) && (
        <View style={styles.centerStage} pointerEvents="none">
          {call.status === 'RINGING' && (
            <Animated.View
              style={[styles.pulseRing, { transform: [{ scale: pulseScale }], opacity: pulseOpacity }]}
            />
          )}
          <View style={styles.ringGlow}>
            <Avatar name={peerName} uri={peerAvatarUrl} size={108} />
          </View>
        </View>
      )}

      {/* Top Overlay Header */}
      <View pointerEvents="box-none" style={[styles.topOverlay, { paddingTop: Math.max(insets.top, 16) + 8 }]}>
        <T size="xl" bold color="#FFFFFF" align="center">{peerName}</T>
        <View style={styles.statusChip}>
          <View
            style={[
              styles.liveDot,
              {
                backgroundColor:
                  call.status === 'ACTIVE'
                    ? rtcState === 'connected' || relayActive
                      ? colors.success
                      : '#FBBF24'
                    : '#FBBF24',
              },
            ]}
          />
          <Ionicons name={call.callType === 'VIDEO' ? 'videocam' : 'call'} size={13} color="#FFFFFF" />
          <T size="xs" bold color="#FFFFFF">{statusLabel}</T>
          <Pressable onPress={() => void loadCall()} hitSlop={8} style={{ marginLeft: 4 }}>
            <Ionicons name="refresh" size={13} color="rgba(255,255,255,0.85)" />
          </Pressable>
        </View>
        {needAudioTap && (
          <Pressable onPress={resumeRemoteAudio} style={styles.audioTapPill}>
            <Ionicons name="volume-high" size={14} color="#FFFFFF" />
            <T size="xs" bold color="#FFFFFF">Tap to unmute speaker</T>
          </Pressable>
        )}
        <T size="xs" color="rgba(255,255,255,0.72)" align="center" style={{ marginTop: 4 }}>
          {rtcError ?? t('call.liveHint')}
        </T>
      </View>

      {/* Bottom Controls Bar */}
      <View style={[styles.controlsBar, { paddingBottom: Math.max(insets.bottom, 20) + 12 }]}>
        <CallBtn
          icon={muted ? 'mic-off' : 'mic'}
          label={muted ? t('call.unmute') : t('call.mute')}
          active={muted}
          onPress={toggleMute}
        />
        {call.callType === 'VIDEO' && (
          <CallBtn
            icon={camOff ? 'videocam-off' : 'videocam'}
            label={camOff ? t('call.camOn') : t('call.camOff')}
            active={camOff}
            onPress={toggleCamera}
          />
        )}
        {call.callType === 'VIDEO' && (
          <CallBtn
            icon="camera-reverse"
            label={t('call.flip')}
            onPress={flipCamera}
          />
        )}
        {canPushToTalk && (
          <CallBtn
            icon={talking ? 'radio' : 'chatbubble-ellipses'}
            label={talking ? 'Send' : t('call.pushTalk')}
            active={talking}
            onPress={() => void togglePushToTalk()}
          />
        )}
        <Pressable onPress={() => void hangup()} style={({ pressed }) => [styles.hangupBtn, pressed && { opacity: 0.85 }]}>
          <Ionicons name="call" size={26} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
        </Pressable>
      </View>
    </View>
  );
}

function CallBtn({
  icon,
  label,
  active,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.ctrlWrap, pressed && { opacity: 0.8 }]}>
      <View style={[styles.ctrlBtn, active && styles.ctrlBtnActive]}>
        <Ionicons name={icon} size={22} color="#FFFFFF" />
      </View>
      <T size="xs" color="rgba(255,255,255,0.88)" numberOfLines={1} style={{ marginTop: 4 }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    backgroundColor: '#0F172A',
    justifyContent: 'space-between',
  },
  webViewWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 1,
    backgroundColor: '#0F172A',
  },
  webView: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  centerStage: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  pulseRing: {
    position: 'absolute',
    width: 144,
    height: 144,
    borderRadius: 72,
    borderWidth: 2,
    borderColor: 'rgba(167, 139, 250, 0.72)',
    backgroundColor: 'rgba(109, 40, 217, 0.24)',
  },
  ringGlow: {
    padding: 16,
    borderRadius: 80,
    backgroundColor: 'rgba(109, 40, 217, 0.28)',
    borderWidth: 2,
    borderColor: 'rgba(167, 139, 250, 0.5)',
  },
  topOverlay: {
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    zIndex: 10,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    marginTop: 8,
  },
  audioTapPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    marginTop: 8,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-evenly',
    paddingHorizontal: spacing.md,
    paddingTop: spacing.lg,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    zIndex: 10,
  },
  ctrlWrap: {
    alignItems: 'center',
    maxWidth: 74,
  },
  ctrlBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnActive: {
    backgroundColor: colors.primary,
  },
  hangupBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
