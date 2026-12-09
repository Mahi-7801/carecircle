/**
 * Self-contained browser WebRTC + live WebSocket PCM/JPEG fallback HTML engine
 * rendered inside `react-native-webview` on Android and iOS (including Expo Go).
 */
export function buildCallWebViewHtml(topPipPx = 112): string {
  const safeTop = Math.max(72, Math.round(topPipPx));
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: #0F172A;
    overflow: hidden;
  }
  #remoteVideo {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: #0F172A;
    opacity: 0;
    pointer-events: none;
    z-index: 1;
  }
  #remoteRelay {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: #0F172A;
    display: none;
    z-index: 2;
  }
  #remoteAudio {
    display: none;
  }
  #localVideo {
    position: fixed;
    right: 14px;
    top: ${safeTop}px;
    width: 112px;
    height: 152px;
    border-radius: 16px;
    object-fit: cover;
    background: #1E1B4B;
    border: 2px solid rgba(255, 255, 255, 0.45);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    transform: scaleX(-1);
    display: none;
    z-index: 5;
  }
</style>
</head>
<body>
<video id="remoteVideo" autoplay muted playsinline></video>
<img id="remoteRelay" alt="" />
<audio id="remoteAudio" autoplay playsinline></audio>
<video id="localVideo" autoplay muted playsinline></video>
<script>
(function () {
  var DEFAULT_ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];

  var remoteVideo = document.getElementById('remoteVideo');
  var remoteRelay = document.getElementById('remoteRelay');
  var remoteAudio = document.getElementById('remoteAudio');
  var localVideo = document.getElementById('localVideo');

  var pc = null;
  var localStream = null;
  var remoteStream = null;
  var remoteVideoStream = null;
  var remoteAudioStream = null;
  var iceServers = DEFAULT_ICE_SERVERS;
  var callType = 'VIDEO';
  var isCaller = false;
  var isMuted = false;
  var isCamOff = false;
  var facing = 'front';
  var rtcReady = false;
  var rtcState = 'idle';
  var currentError = null;
  var readyFromUser = null;
  var pendingOffer = null;
  var pendingAnswer = null;
  var pendingIce = [];
  var readyTimer = null;
  var relayBootTimer = null;
  var mediaCheckTimer = null;
  var lastOfferSentAt = 0;

  var relayBooted = false;
  var hasRelayVideo = false;
  var relayAudioSending = false;
  var relayVideoSending = false;
  var rtcVideoConfirmed = false;
  var rtcAudioConfirmed = false;
  var peerVideoOk = false;
  var peerAudioOk = false;
  var lastSentVideoOk = false;
  var lastSentAudioOk = false;
  var prevFramesDecoded = 0;
  var prevVideoBytes = 0;
  var staleVideoTicks = 0;
  var prevAudioBytes = 0;
  var staleAudioTicks = 0;

  var txCtx = null;
  var txSource = null;
  var txProc = null;
  var txSilent = null;
  var frameTimer = null;
  var frameCanvas = document.createElement('canvas');
  var frameCtx = frameCanvas.getContext('2d');

  var rxCtx = null;
  var nextPlayTime = 0;

  function post(obj) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(obj));
      }
    } catch (_e) {}
  }

  function hasLiveVideoTrack(stream) {
    if (!stream) return false;
    var tracks = stream.getVideoTracks();
    for (var i = 0; i < tracks.length; i += 1) {
      if (tracks[i].readyState === 'live') return true;
    }
    return false;
  }

  function hasVerifiedRemoteRtcVideo() {
    if (callType !== 'VIDEO' || !remoteVideo) return false;
    var stream = remoteVideoStream || remoteStream;
    if (!hasLiveVideoTrack(stream)) return false;
    if (remoteVideo.videoWidth <= 0 || remoteVideo.videoHeight <= 0) return false;
    if (remoteVideo.readyState < 2) return false;
    return true;
  }

  function notifyState(extra) {
    var hasRtcVid = hasVerifiedRemoteRtcVideo();
    var hasRemoteVid = callType === 'VIDEO' && (hasRtcVid || hasRelayVideo);
    var hasLocalVid = callType === 'VIDEO' && hasLiveVideoTrack(localStream);

    if (callType === 'VIDEO') {
      remoteVideo.style.opacity = hasRtcVid ? '1' : '0';
      if (!hasRtcVid && hasRelayVideo) {
        remoteRelay.style.display = 'block';
      } else {
        remoteRelay.style.display = 'none';
      }
      localVideo.style.display = (hasLocalVid && !isCamOff) ? 'block' : 'none';
      localVideo.style.transform = facing === 'back' ? 'none' : 'scaleX(-1)';
    } else {
      remoteVideo.style.opacity = '0';
      remoteRelay.style.display = 'none';
      localVideo.style.display = 'none';
    }

    var msg = {
      type: 'rtcState',
      state: rtcState,
      relayActive: relayAudioSending || relayVideoSending,
      hasRemoteVideo: hasRemoteVid,
      hasLocalVideo: hasLocalVid,
      error: currentError,
    };
    if (extra && extra.needAudioTap) msg.needAudioTap = true;
    post(msg);
  }

  function clearReadyTimer() {
    if (readyTimer) {
      clearInterval(readyTimer);
      readyTimer = null;
    }
  }

  function getAudioCtor() {
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function int16ToBase64(pcm) {
    var bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    var bin = '';
    var chunk = 8192;
    for (var i = 0; i < bytes.length; i += chunk) {
      var sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
      bin += String.fromCharCode.apply(null, Array.prototype.slice.call(sub));
    }
    return btoa(bin);
  }

  function base64ToFloat32(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    var int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    var out = new Float32Array(int16.length);
    for (var j = 0; j < int16.length; j += 1) out[j] = int16[j] / 32768;
    return out;
  }

  function downsampleToInt16(input, inRate, outRate) {
    if (inRate <= outRate) {
      var direct = new Int16Array(input.length);
      for (var k = 0; k < input.length; k += 1) {
        var s = Math.max(-1, Math.min(1, input[k]));
        direct[k] = s < 0 ? s * 32768 : s * 32767;
      }
      return direct;
    }
    var ratio = inRate / outRate;
    var len = Math.max(1, Math.floor(input.length / ratio));
    var res = new Int16Array(len);
    for (var i = 0; i < len; i += 1) {
      var start = Math.floor(i * ratio);
      var end = Math.min(input.length, Math.floor((i + 1) * ratio));
      var sum = 0;
      var cnt = 0;
      for (var j = start; j < end; j += 1) {
        sum += input[j];
        cnt += 1;
      }
      var v = cnt > 0 ? sum / cnt : (input[start] || 0);
      v = Math.max(-1, Math.min(1, v));
      res[i] = v < 0 ? v * 32768 : v * 32767;
    }
    return res;
  }

  function stopAudioRelay() {
    relayAudioSending = false;
    try { if (txProc) txProc.disconnect(); } catch (_e1) {}
    try { if (txSource) txSource.disconnect(); } catch (_e2) {}
    try { if (txSilent) txSilent.disconnect(); } catch (_e3) {}
    txProc = null;
    txSource = null;
    txSilent = null;
    if (txCtx) {
      try { txCtx.close(); } catch (_e4) {}
      txCtx = null;
    }
  }

  function stopVideoRelay() {
    relayVideoSending = false;
    if (frameTimer) {
      clearInterval(frameTimer);
      frameTimer = null;
    }
  }

  function stopRelay() {
    stopAudioRelay();
    stopVideoRelay();
    notifyState();
  }

  function startAudioRelay() {
    if (relayAudioSending || peerAudioOk) return;
    var Ctor = getAudioCtor();
    if (!Ctor || !localStream || localStream.getAudioTracks().length === 0) return;
    relayAudioSending = true;
    try {
      txCtx = new Ctor();
      if (txCtx.state === 'suspended' && txCtx.resume) txCtx.resume().catch(function () {});
      var audioOnly = new MediaStream(localStream.getAudioTracks());
      txSource = txCtx.createMediaStreamSource(audioOnly);
      txProc = txCtx.createScriptProcessor(2048, 1, 1);
      txSilent = txCtx.createGain();
      txSilent.gain.value = 0;
      var acc = [];
      txProc.onaudioprocess = function (ev) {
        if (!relayAudioSending || isMuted) {
          acc = [];
          return;
        }
        var ch = ev.inputBuffer.getChannelData(0);
        var pcm = downsampleToInt16(ch, txCtx.sampleRate || 48000, 16000);
        for (var i = 0; i < pcm.length; i += 1) acc.push(pcm[i]);
        if (acc.length >= 2560) {
          var batch = new Int16Array(acc);
          acc = [];
          post({ type: 'streamOut', kind: 'audio', sampleRate: 16000, data: int16ToBase64(batch) });
        }
      };
      txSource.connect(txProc);
      txProc.connect(txSilent);
      txSilent.connect(txCtx.destination);
    } catch (_e) {
      stopAudioRelay();
    }
  }

  function startVideoRelay() {
    if (relayVideoSending || peerVideoOk || callType !== 'VIDEO' || !frameCtx) return;
    relayVideoSending = true;
    frameTimer = setInterval(function () {
      if (!relayVideoSending || isCamOff || !localVideo || localVideo.readyState < 2 || localVideo.videoWidth <= 0) return;
      var maxDim = 240;
      var scale = Math.min(1, maxDim / Math.max(localVideo.videoWidth, localVideo.videoHeight));
      var w = Math.max(64, Math.round(localVideo.videoWidth * scale));
      var h = Math.max(64, Math.round(localVideo.videoHeight * scale));
      if (frameCanvas.width !== w) frameCanvas.width = w;
      if (frameCanvas.height !== h) frameCanvas.height = h;
      frameCtx.drawImage(localVideo, 0, 0, w, h);
      var dataUrl = frameCanvas.toDataURL('image/jpeg', 0.44);
      if (dataUrl && dataUrl.indexOf('data:image/') === 0) {
        post({ type: 'streamOut', kind: 'frame', data: dataUrl });
      }
    }, 180);
  }

  function syncRelaySenders() {
    if (!relayBooted) return;
    var needAudio = !peerAudioOk;
    var needVideo = callType === 'VIDEO' && !peerVideoOk && !isCamOff;
    if (needAudio && !relayAudioSending) startAudioRelay();
    else if (!needAudio && relayAudioSending) stopAudioRelay();
    if (needVideo && !relayVideoSending) startVideoRelay();
    else if (!needVideo && relayVideoSending) stopVideoRelay();
    notifyState();
  }

  function startRelay() {
    relayBooted = true;
    syncRelaySenders();
  }

  function playRelayPcm(b64, sampleRate) {
    if (rtcAudioConfirmed) return;
    var Ctor = getAudioCtor();
    if (!Ctor) return;
    if (!rxCtx) rxCtx = new Ctor();
    if (rxCtx.state === 'suspended' && rxCtx.resume) {
      rxCtx.resume().catch(function () { notifyState({ needAudioTap: true }); });
    }
    try {
      var floats = base64ToFloat32(b64);
      if (!floats.length) return;
      var rate = sampleRate > 0 ? sampleRate : 16000;
      var buf = rxCtx.createBuffer(1, floats.length, rate);
      buf.getChannelData(0).set(floats);
      var src = rxCtx.createBufferSource();
      src.buffer = buf;
      src.connect(rxCtx.destination);
      var now = rxCtx.currentTime;
      if (nextPlayTime < now || nextPlayTime - now > 0.35) {
        nextPlayTime = now + 0.05;
      }
      src.start(nextPlayTime);
      nextPlayTime += buf.duration;
    } catch (_e) {}
  }

  function resumeMediaPlayback() {
    if (rxCtx && rxCtx.state === 'suspended' && rxCtx.resume) {
      rxCtx.resume().catch(function () {});
    }
    if (remoteVideoStream && remoteVideo) {
      remoteVideo.muted = true;
      if (remoteVideo.srcObject !== remoteVideoStream) remoteVideo.srcObject = remoteVideoStream;
      if (remoteVideo.play) remoteVideo.play().catch(function () {});
    }
    if (remoteAudioStream && remoteAudio) {
      if (remoteAudio.srcObject !== remoteAudioStream) remoteAudio.srcObject = remoteAudioStream;
      if (remoteAudio.play) remoteAudio.play().catch(function () { notifyState({ needAudioTap: true }); });
    }
  }

  document.addEventListener('touchstart', resumeMediaPlayback, { passive: true });
  document.addEventListener('click', resumeMediaPlayback, { passive: true });

  async function flushIceQueue() {
    if (!pc || !pc.remoteDescription) return;
    var queued = pendingIce.splice(0, pendingIce.length);
    for (var i = 0; i < queued.length; i += 1) {
      try { await pc.addIceCandidate(new RTCIceCandidate(queued[i])); } catch (_e) {}
    }
  }

  async function sendOffer(targetId, iceRestart) {
    if (!pc) return;
    if (pc.signalingState !== 'stable') {
      try { await pc.setLocalDescription({ type: 'rollback' }); } catch (_e) {}
    }
    lastOfferSentAt = Date.now();
    var offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: callType === 'VIDEO',
      iceRestart: Boolean(iceRestart),
    });
    await pc.setLocalDescription(offer);
    post({
      type: 'signalOut',
      signalType: 'offer',
      targetUserId: targetId || undefined,
      data: offer,
    });
  }

  async function acceptOffer(fromUserId, sdp) {
    if (!pc) return;
    if (pc.signalingState !== 'stable') {
      try { await pc.setLocalDescription({ type: 'rollback' }); } catch (_e) {}
    }
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    var answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    clearReadyTimer();
    post({
      type: 'signalOut',
      signalType: 'answer',
      targetUserId: fromUserId,
      data: answer,
    });
    await flushIceQueue();
  }

  async function acquireMedia(type, face) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return null;
    var audioCfg = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (type === 'VIDEO') {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: face === 'back' ? 'environment' : 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 24, max: 30 },
          },
          audio: audioCfg,
        });
      } catch (_e1) {
        try {
          return await navigator.mediaDevices.getUserMedia({ video: true, audio: audioCfg });
        } catch (_e2) {
          return await navigator.mediaDevices.getUserMedia({ video: false, audio: audioCfg }).catch(function () { return null; });
        }
      }
    }
    return await navigator.mediaDevices.getUserMedia({ video: false, audio: audioCfg }).catch(function () { return null; });
  }

  async function pollMediaHealth() {
    if (!pc) return;
    if (remoteVideoStream && remoteVideo && remoteVideo.paused && remoteVideo.play) {
      remoteVideo.play().catch(function () {});
    }
    var vidReady = hasVerifiedRemoteRtcVideo();
    var vidActive = vidReady;
    var audActive = false;

    if (pc.getStats) {
      try {
        var stats = await pc.getStats();
        var framesNow = 0;
        var videoBytesNow = 0;
        var audioBytesNow = 0;
        stats.forEach(function (report) {
          if (report.type === 'inbound-rtp' && !report.isRemote) {
            if (report.kind === 'video' || report.mediaType === 'video') {
              framesNow += Number(report.framesDecoded || 0);
              videoBytesNow += Number(report.bytesReceived || 0);
            } else if (report.kind === 'audio' || report.mediaType === 'audio') {
              audioBytesNow += Number(report.bytesReceived || 0);
            }
          }
        });
        if (vidReady) {
          var videoAdvancing = framesNow > prevFramesDecoded || videoBytesNow > prevVideoBytes;
          var hasSomeVideoFlow = framesNow > 0 || videoBytesNow > 0;
          if (videoAdvancing) {
            staleVideoTicks = 0;
            vidActive = true;
          } else if (hasSomeVideoFlow && rtcState === 'connected' && staleVideoTicks < 5) {
            staleVideoTicks += 1;
            vidActive = true;
          } else {
            staleVideoTicks += 1;
            vidActive = !hasSomeVideoFlow ? false : staleVideoTicks < 5;
          }
          prevFramesDecoded = framesNow;
          prevVideoBytes = videoBytesNow;
        } else {
          staleVideoTicks += 1;
          vidActive = false;
        }
        if (audioBytesNow > prevAudioBytes) {
          staleAudioTicks = 0;
          audActive = true;
        } else if (audioBytesNow > 0 && rtcState === 'connected' && staleAudioTicks < 5) {
          staleAudioTicks += 1;
          audActive = true;
        } else {
          staleAudioTicks += 1;
          audActive = false;
        }
        prevAudioBytes = audioBytesNow;
      } catch (_e) {
        vidActive = vidReady;
      }
    }

    var stateChanged = (vidActive !== rtcVideoConfirmed) || (audActive !== rtcAudioConfirmed);
    rtcVideoConfirmed = vidActive;
    rtcAudioConfirmed = audActive;

    if (rtcVideoConfirmed && !lastSentVideoOk) {
      lastSentVideoOk = true;
      post({ type: 'signalOut', signalType: 'videoOk', targetUserId: readyFromUser || undefined, data: { active: true } });
    } else if (!rtcVideoConfirmed && lastSentVideoOk && staleVideoTicks >= 5) {
      lastSentVideoOk = false;
      post({ type: 'signalOut', signalType: 'videoOk', targetUserId: readyFromUser || undefined, data: { active: false } });
    }

    if (rtcAudioConfirmed && !lastSentAudioOk) {
      lastSentAudioOk = true;
      post({ type: 'signalOut', signalType: 'audioOk', targetUserId: readyFromUser || undefined, data: { active: true } });
    } else if (!rtcAudioConfirmed && lastSentAudioOk && staleAudioTicks >= 5) {
      lastSentAudioOk = false;
      post({ type: 'signalOut', signalType: 'audioOk', targetUserId: readyFromUser || undefined, data: { active: false } });
    }

    if (stateChanged || (vidReady && remoteRelay.style.display === 'block')) {
      notifyState();
    }
  }

  async function startSession(cfg) {
    cleanup();
    callType = cfg.callType || 'VIDEO';
    isCaller = Boolean(cfg.isCaller);
    facing = cfg.facing || 'front';
    isMuted = Boolean(cfg.muted);
    isCamOff = Boolean(cfg.camOff);
    iceServers = (Array.isArray(cfg.iceServers) && cfg.iceServers.length > 0) ? cfg.iceServers : DEFAULT_ICE_SERVERS;
    currentError = null;
    rtcState = 'connecting';
    notifyState();

    if (typeof RTCPeerConnection === 'undefined') {
      currentError = 'Live WebRTC unavailable — using stream relay';
      rtcState = 'failed';
      startRelay();
      return;
    }

    pc = new RTCPeerConnection({ iceServers: iceServers });
    pc.onicecandidate = function (ev) {
      if (ev.candidate) {
        post({
          type: 'signalOut',
          signalType: 'ice',
          targetUserId: readyFromUser || undefined,
          data: ev.candidate,
        });
      }
    };

    var syncConn = function () {
      if (!pc) return;
      var st = pc.connectionState;
      var ice = pc.iceConnectionState;
      if (st === 'connected' || ice === 'connected' || ice === 'completed') {
        rtcState = 'connected';
        if (relayBootTimer) { clearTimeout(relayBootTimer); relayBootTimer = null; }
        void pollMediaHealth();
        notifyState();
      } else if (st === 'failed' || ice === 'failed') {
        rtcState = 'failed';
        peerVideoOk = false;
        peerAudioOk = false;
        startRelay();
        if (isCaller && rtcReady) sendOffer(readyFromUser, true).catch(function () {});
        notifyState();
      } else if (st === 'disconnected' || ice === 'disconnected') {
        rtcState = 'reconnecting';
        notifyState();
        setTimeout(function () {
          if (pc && rtcState !== 'connected') startRelay();
        }, 1200);
      }
    };
    pc.onconnectionstatechange = syncConn;
    pc.oniceconnectionstatechange = syncConn;

    pc.ontrack = function (ev) {
      if (!remoteStream) remoteStream = new MediaStream();
      var tracks = [];
      if (ev.track) tracks.push(ev.track);
      if (ev.streams && ev.streams[0]) {
        var stTracks = ev.streams[0].getTracks();
        for (var i = 0; i < stTracks.length; i += 1) {
          if (tracks.indexOf(stTracks[i]) === -1) tracks.push(stTracks[i]);
        }
      }
      var addedVideo = false;
      var addedAudio = false;
      for (var k = 0; k < tracks.length; k += 1) {
        var tr = tracks[k];
        if (!remoteStream.getTracks().some(function (x) { return x.id === tr.id; })) {
          remoteStream.addTrack(tr);
        }
        if (tr.kind === 'video') {
          if (!remoteVideoStream) remoteVideoStream = new MediaStream();
          if (!remoteVideoStream.getTracks().some(function (x) { return x.id === tr.id; })) {
            remoteVideoStream.addTrack(tr);
            addedVideo = true;
          }
          tr.onunmute = function () {
            if (remoteVideo.play) remoteVideo.play().catch(function () {});
            void pollMediaHealth();
            notifyState();
          };
          tr.onmute = function () { notifyState(); };
          tr.onended = function () { notifyState(); };
        } else if (tr.kind === 'audio') {
          if (!remoteAudioStream) remoteAudioStream = new MediaStream();
          if (!remoteAudioStream.getTracks().some(function (x) { return x.id === tr.id; })) {
            remoteAudioStream.addTrack(tr);
            addedAudio = true;
          }
          tr.onunmute = function () {
            if (remoteAudio.play) remoteAudio.play().catch(function () { notifyState({ needAudioTap: true }); });
            void pollMediaHealth();
          };
        }
      }
      if (addedVideo && remoteVideo) {
        remoteVideo.muted = true;
        remoteVideo.srcObject = remoteVideoStream;
        if (remoteVideo.play) remoteVideo.play().catch(function () {});
      }
      if (addedAudio && remoteAudio) {
        remoteAudio.srcObject = remoteAudioStream;
        if (remoteAudio.play) {
          remoteAudio.play().catch(function () { notifyState({ needAudioTap: true }); });
        }
      }
      notifyState();
    };

    remoteVideo.onloadedmetadata = function () { void pollMediaHealth(); notifyState(); };
    remoteVideo.onloadeddata = function () { void pollMediaHealth(); notifyState(); };
    remoteVideo.onplaying = function () { void pollMediaHealth(); notifyState(); };
    remoteVideo.onresize = function () { void pollMediaHealth(); notifyState(); };

    var stream = await acquireMedia(callType, facing);
    if (!pc) {
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      return;
    }

    if (stream) {
      localStream = stream;
      localStream.getAudioTracks().forEach(function (t) { t.enabled = !isMuted; });
      localStream.getVideoTracks().forEach(function (t) { t.enabled = !isCamOff; });
      localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });

      if (hasLiveVideoTrack(localStream)) {
        localVideo.muted = true;
        localVideo.srcObject = localStream;
        if (localVideo.play) localVideo.play().catch(function () {});
      }
      if (callType === 'VIDEO' && !hasLiveVideoTrack(localStream)) {
        pc.addTransceiver('video', { direction: 'recvonly' });
        currentError = 'Camera permission denied — audio only';
      }
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
      if (callType === 'VIDEO') pc.addTransceiver('video', { direction: 'recvonly' });
      currentError = 'Camera/mic permission blocked — listening only';
    }

    rtcReady = true;
    notifyState();

    if (mediaCheckTimer) clearInterval(mediaCheckTimer);
    mediaCheckTimer = setInterval(function () {
      void pollMediaHealth();
    }, 600);

    if (relayBootTimer) clearTimeout(relayBootTimer);
    relayBootTimer = setTimeout(function () {
      if (pc) startRelay();
    }, 1200);

    if (isCaller) {
      try {
        if (pendingAnswer) {
          var ans = pendingAnswer;
          pendingAnswer = null;
          await pc.setRemoteDescription(new RTCSessionDescription(ans));
          await flushIceQueue();
        } else {
          await sendOffer(readyFromUser, false);
        }
      } catch (_e) {}
    } else {
      if (pendingOffer) {
        var q = pendingOffer;
        pendingOffer = null;
        readyFromUser = q.fromUserId;
        acceptOffer(q.fromUserId, q.sdp).catch(function () {});
      } else {
        var pingReady = function () {
          if (!pc || pc.remoteDescription) {
            clearReadyTimer();
            return;
          }
          post({ type: 'signalOut', signalType: 'ready', data: {} });
        };
        pingReady();
        var tries = 0;
        clearReadyTimer();
        readyTimer = setInterval(function () {
          tries += 1;
          if (tries >= 30 || !pc || pc.remoteDescription) {
            clearReadyTimer();
            return;
          }
          pingReady();
        }, 1400);
      }
    }
  }

  async function flipCamera(nextFacing) {
    facing = nextFacing || (facing === 'front' ? 'back' : 'front');
    if (!localStream || callType !== 'VIDEO' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notifyState();
      return;
    }
    try {
      var camStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facing === 'back' ? 'environment' : 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      });
      var newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = !isCamOff;
      var oldTracks = localStream.getVideoTracks();
      for (var i = 0; i < oldTracks.length; i += 1) {
        localStream.removeTrack(oldTracks[i]);
        oldTracks[i].stop();
      }
      localStream.addTrack(newTrack);
      if (pc) {
        var senders = pc.getSenders();
        for (var j = 0; j < senders.length; j += 1) {
          if (senders[j].track && senders[j].track.kind === 'video') {
            await senders[j].replaceTrack(newTrack);
            break;
          }
        }
      }
      localVideo.srcObject = new MediaStream(localStream.getTracks());
      if (localVideo.play) localVideo.play().catch(function () {});
      notifyState();
    } catch (_e) {}
  }

  function cleanup() {
    rtcReady = false;
    clearReadyTimer();
    if (relayBootTimer) {
      clearTimeout(relayBootTimer);
      relayBootTimer = null;
    }
    if (mediaCheckTimer) {
      clearInterval(mediaCheckTimer);
      mediaCheckTimer = null;
    }
    relayBooted = false;
    stopAudioRelay();
    stopVideoRelay();
    if (rxCtx) {
      try { rxCtx.close(); } catch (_e1) {}
      rxCtx = null;
    }
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try { pc.close(); } catch (_e2) {}
      pc = null;
    }
    if (localStream) {
      localStream.getTracks().forEach(function (t) { t.stop(); });
      localStream = null;
    }
    remoteStream = null;
    remoteVideoStream = null;
    remoteAudioStream = null;
    remoteVideo.srcObject = null;
    remoteAudio.srcObject = null;
    localVideo.srcObject = null;
    remoteRelay.removeAttribute('src');
    hasRelayVideo = false;
    rtcVideoConfirmed = false;
    rtcAudioConfirmed = false;
    peerVideoOk = false;
    peerAudioOk = false;
    lastSentVideoOk = false;
    lastSentAudioOk = false;
    prevFramesDecoded = 0;
    prevVideoBytes = 0;
    staleVideoTicks = 0;
    prevAudioBytes = 0;
    staleAudioTicks = 0;
    lastOfferSentAt = 0;
    pendingOffer = null;
    pendingAnswer = null;
    pendingIce = [];
    readyFromUser = null;
    rtcState = 'idle';
  }

  window.__ccHostMsg = function (msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'init') {
      void startSession(msg);
      return;
    }
    if (msg.type === 'layout') {
      if (typeof msg.topPipPx === 'number' && localVideo) {
        localVideo.style.top = Math.max(72, Math.round(msg.topPipPx)) + 'px';
      }
      return;
    }
    if (msg.type === 'cleanup') {
      cleanup();
      return;
    }
    if (msg.type === 'mute') {
      isMuted = Boolean(msg.muted);
      if (localStream) {
        localStream.getAudioTracks().forEach(function (t) { t.enabled = !isMuted; });
      }
      return;
    }
    if (msg.type === 'camOff') {
      isCamOff = Boolean(msg.camOff);
      if (localStream) {
        localStream.getVideoTracks().forEach(function (t) { t.enabled = !isCamOff; });
      }
      if (relayBooted) {
        post({ type: 'streamOut', kind: 'camOff', data: isCamOff ? '1' : '0' });
        syncRelaySenders();
      } else {
        notifyState();
      }
      return;
    }
    if (msg.type === 'flip') {
      void flipCamera(msg.facing);
      return;
    }
    if (msg.type === 'resumeAudio') {
      resumeMediaPlayback();
      return;
    }
    if (msg.type === 'stream') {
      if (!relayBooted) startRelay();
      if (msg.kind === 'audio' && msg.data) {
        playRelayPcm(msg.data, msg.sampleRate || 16000);
      } else if (msg.kind === 'frame' && msg.data && callType === 'VIDEO') {
        if (!hasVerifiedRemoteRtcVideo()) {
          remoteRelay.src = msg.data;
          if (!hasRelayVideo) {
            hasRelayVideo = true;
            notifyState();
          }
        }
      } else if (msg.kind === 'camOff' && callType === 'VIDEO') {
        if (msg.data === '1') {
          hasRelayVideo = false;
          remoteRelay.removeAttribute('src');
          notifyState();
        }
      }
      return;
    }
    if (msg.type === 'signal') {
      var stype = msg.signalType;
      var fromId = msg.fromUserId;
      if (stype === 'ready') {
        readyFromUser = fromId;
        if (pc && rtcReady && isCaller) {
          var alreadyAnswered = Boolean(pc.currentRemoteDescription);
          var offerFresh = pc.signalingState === 'have-local-offer' && (Date.now() - lastOfferSentAt) < 3000;
          if (!alreadyAnswered && !offerFresh) {
            void sendOffer(fromId, false).catch(function () {});
          }
        }
        return;
      }
      if (stype === 'videoOk') {
        peerVideoOk = Boolean(msg.data && msg.data.active);
        syncRelaySenders();
        return;
      }
      if (stype === 'audioOk') {
        peerAudioOk = Boolean(msg.data && msg.data.active);
        syncRelaySenders();
        return;
      }
      if (stype === 'offer') {
        readyFromUser = fromId;
        if (!pc || !rtcReady) {
          pendingOffer = { fromUserId: fromId, sdp: msg.data };
          return;
        }
        void acceptOffer(fromId, msg.data).catch(function () {});
        return;
      }
      if (stype === 'answer') {
        if (!pc || !rtcReady) {
          pendingAnswer = msg.data;
          return;
        }
        pc.setRemoteDescription(new RTCSessionDescription(msg.data))
          .then(function () { return flushIceQueue(); })
          .catch(function () {});
        return;
      }
      if (stype === 'ice') {
        if (!pc || !rtcReady || !pc.remoteDescription) {
          pendingIce.push(msg.data);
        } else {
          pc.addIceCandidate(new RTCIceCandidate(msg.data)).catch(function () {});
        }
      }
    }
  };

  post({ type: 'readyToBridge' });
})();
</script>
</body>
</html>`;
}
