const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('expo/config-plugins');

function buildReminderStorageKt(pkg) {
  return `package ${pkg}.reminders

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object ReminderStorage {
  const val PREFS_NAME = "cc_bg_reminders"
  private const val CONFIG_FILE = "cc_bg_reminders.json"
  private const val STATUS_FILE = "cc_bg_status.json"
  private const val KEY_API_BASE = "apiBase"
  private const val KEY_DEVICE_TOKEN = "deviceToken"
  private const val KEY_ENABLED = "enabled"
  private const val KEY_TTS_ENABLED = "ttsEnabled"
  private const val KEY_LANG = "lang"
  private const val KEY_FAMILY_NAME = "familyName"
  private const val KEY_HEART_SAFE = "heartSafeMode"
  private const val KEY_SOUND_VOLUME = "soundVolume"
  private const val KEY_LAST_EVENT_ID = "lastEventId"
  private const val KEY_UPCOMING_JSON = "upcomingJson"
  private const val KEY_DELIVERED = "deliveredKeys"
  private const val KEY_ALARM_CODES = "alarmCodes"
  private val lock = Any()

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun readConfigLocked(context: Context): JSONObject {
    val appCtx = context.applicationContext
    val file = File(appCtx.filesDir, CONFIG_FILE)
    if (file.exists()) {
      try {
        val raw = file.readText(Charsets.UTF_8)
        if (raw.isNotBlank()) return JSONObject(raw)
      } catch (_: Throwable) {}
    }
    // Migrate once from SharedPreferences if present
    val p = prefs(appCtx)
    val obj = JSONObject()
    if (p.contains(KEY_API_BASE) || p.contains(KEY_DEVICE_TOKEN)) {
      obj.put(KEY_API_BASE, p.getString(KEY_API_BASE, "") ?: "")
      obj.put(KEY_DEVICE_TOKEN, p.getString(KEY_DEVICE_TOKEN, "") ?: "")
      obj.put(KEY_ENABLED, p.getBoolean(KEY_ENABLED, false))
      obj.put(KEY_TTS_ENABLED, p.getBoolean(KEY_TTS_ENABLED, true))
      obj.put(KEY_LANG, p.getString(KEY_LANG, "en") ?: "en")
      obj.put(KEY_FAMILY_NAME, p.getString(KEY_FAMILY_NAME, "") ?: "")
      obj.put(KEY_HEART_SAFE, p.getBoolean(KEY_HEART_SAFE, false))
      obj.put(KEY_SOUND_VOLUME, p.getInt(KEY_SOUND_VOLUME, 100))
      obj.put(KEY_LAST_EVENT_ID, p.getLong(KEY_LAST_EVENT_ID, 0L))
      obj.put(KEY_UPCOMING_JSON, p.getString(KEY_UPCOMING_JSON, "") ?: "")
      writeJsonFileAtomic(file, obj)
    }
    return obj
  }

  private fun writeJsonFileAtomic(file: File, obj: JSONObject) {
    try {
      val tmp = File(file.parentFile, file.name + ".tmp")
      tmp.writeText(obj.toString(), Charsets.UTF_8)
      if (!tmp.renameTo(file)) {
        file.writeText(obj.toString(), Charsets.UTF_8)
        tmp.delete()
      }
    } catch (_: Throwable) {}
  }

  private fun readStatusLocked(context: Context): JSONObject {
    val file = File(context.applicationContext.filesDir, STATUS_FILE)
    if (!file.exists()) return JSONObject()
    return try {
      val raw = file.readText(Charsets.UTF_8)
      if (raw.isNotBlank()) JSONObject(raw) else JSONObject()
    } catch (_: Throwable) {
      JSONObject()
    }
  }

  private fun writeStatusLocked(context: Context, obj: JSONObject) {
    val file = File(context.applicationContext.filesDir, STATUS_FILE)
    writeJsonFileAtomic(file, obj)
  }

  fun saveConfig(
    context: Context,
    apiBase: String,
    deviceToken: String?,
    enabled: Boolean,
    ttsEnabled: Boolean,
    lang: String,
    familyName: String?,
    heartSafeMode: Boolean,
    soundVolume: Int
  ) {
    val safeVol = soundVolume.coerceIn(0, 100)
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      val prevToken = cfg.optString(KEY_DEVICE_TOKEN, "").trim()
      val nextToken = (deviceToken ?: "").trim()
      val tokenChanged = nextToken.isNotBlank() && nextToken != prevToken

      cfg.put(KEY_API_BASE, apiBase.trim().trimEnd('/'))
      cfg.put(KEY_DEVICE_TOKEN, nextToken)
      cfg.put(KEY_ENABLED, enabled)
      cfg.put(KEY_TTS_ENABLED, ttsEnabled)
      cfg.put(KEY_LANG, if (lang == "te") "te" else "en")
      cfg.put(KEY_FAMILY_NAME, familyName ?: "")
      cfg.put(KEY_HEART_SAFE, heartSafeMode)
      cfg.put(KEY_SOUND_VOLUME, safeVol)
      if (tokenChanged) {
        cfg.put(KEY_LAST_EVENT_ID, 0L)
        cfg.put(KEY_DELIVERED, "[]")
      }
      writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)

      if (tokenChanged) {
        val st = readStatusLocked(context)
        st.put("authFailStreak", 0)
        writeStatusLocked(context, st)
      }
    }
  }

  fun saveSoundSettings(context: Context, heartSafeMode: Boolean, soundVolume: Int) {
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      cfg.put(KEY_HEART_SAFE, heartSafeMode)
      cfg.put(KEY_SOUND_VOLUME, soundVolume.coerceIn(0, 100))
      writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
    }
  }

  fun isEnabled(context: Context): Boolean {
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      return cfg.optBoolean(KEY_ENABLED, false) &&
        cfg.optString(KEY_DEVICE_TOKEN, "").isNotBlank() &&
        cfg.optString(KEY_API_BASE, "").isNotBlank()
    }
  }

  fun recordAuthFailureAndCheckRevoke(context: Context): Boolean {
    synchronized(lock) {
      val st = readStatusLocked(context)
      val streak = st.optInt("authFailStreak", 0) + 1
      st.put("authFailStreak", streak)
      st.put("lastPollCode", 401)
      st.put("lastPollError", "Device token rejected (HTTP 401, attempt $streak)")
      st.put("lastPollAtMs", System.currentTimeMillis())
      writeStatusLocked(context, st)
      if (streak >= 3) {
        val cfg = readConfigLocked(context)
        cfg.put(KEY_ENABLED, false)
        cfg.put(KEY_DEVICE_TOKEN, "")
        writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
        return true
      }
      return false
    }
  }

  fun recordPollStatus(context: Context, code: Int, errMsg: String = "") {
    synchronized(lock) {
      val st = readStatusLocked(context)
      st.put("lastPollAtMs", System.currentTimeMillis())
      st.put("lastPollCode", code)
      st.put("lastPollError", errMsg)
      if (code in 200..299) {
        st.put("authFailStreak", 0)
      }
      writeStatusLocked(context, st)
    }
  }

  fun touchServiceHeartbeat(context: Context) {
    synchronized(lock) {
      val st = readStatusLocked(context)
      st.put("serviceHeartbeatMs", System.currentTimeMillis())
      writeStatusLocked(context, st)
    }
  }

  fun isServiceRecentlyAlive(context: Context, windowMs: Long = 18_000L): Boolean {
    synchronized(lock) {
      val st = readStatusLocked(context)
      val hb = st.optLong("serviceHeartbeatMs", 0L)
      return hb > 0L && (System.currentTimeMillis() - hb) <= windowMs
    }
  }

  fun getStatusSnapshot(context: Context): JSONObject {
    synchronized(lock) {
      return readStatusLocked(context)
    }
  }

  fun getApiBase(context: Context): String = synchronized(lock) { readConfigLocked(context).optString(KEY_API_BASE, "") }
  fun getDeviceToken(context: Context): String = synchronized(lock) { readConfigLocked(context).optString(KEY_DEVICE_TOKEN, "") }
  fun isTtsEnabled(context: Context): Boolean = synchronized(lock) { readConfigLocked(context).optBoolean(KEY_TTS_ENABLED, true) }
  fun getLang(context: Context): String = synchronized(lock) { readConfigLocked(context).optString(KEY_LANG, "en") }
  fun getFamilyName(context: Context): String = synchronized(lock) { readConfigLocked(context).optString(KEY_FAMILY_NAME, "") }
  fun isHeartSafeMode(context: Context): Boolean = synchronized(lock) { readConfigLocked(context).optBoolean(KEY_HEART_SAFE, false) }
  fun getSoundVolume(context: Context): Int = synchronized(lock) { readConfigLocked(context).optInt(KEY_SOUND_VOLUME, 100).coerceIn(0, 100) }
  fun isVibrateOnly(context: Context): Boolean = getSoundVolume(context) <= 0

  fun getLastEventId(context: Context): Long = synchronized(lock) { readConfigLocked(context).optLong(KEY_LAST_EVENT_ID, 0L) }
  fun setLastEventId(context: Context, eventId: Long, force: Boolean = false) {
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      if (force || eventId > cfg.optLong(KEY_LAST_EVENT_ID, 0L)) {
        cfg.put(KEY_LAST_EVENT_ID, eventId)
        writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
      }
    }
  }

  fun getUpcomingJson(context: Context): String = synchronized(lock) { readConfigLocked(context).optString(KEY_UPCOMING_JSON, "") }
  fun setUpcomingJson(context: Context, raw: String) {
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      cfg.put(KEY_UPCOMING_JSON, raw)
      writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
    }
  }

  fun getAlarmCodes(context: Context): List<Int> {
    val raw = synchronized(lock) { readConfigLocked(context).optString(KEY_ALARM_CODES, "[]") }
    return try {
      val arr = JSONArray(raw)
      val list = ArrayList<Int>(arr.length())
      for (i in 0 until arr.length()) list.add(arr.optInt(i))
      list
    } catch (_: Throwable) {
      emptyList()
    }
  }

  fun setAlarmCodes(context: Context, codes: List<Int>) {
    val arr = JSONArray()
    codes.forEach { arr.put(it) }
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      cfg.put(KEY_ALARM_CODES, arr.toString())
      writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
    }
  }

  fun markDeliveredIfNew(context: Context, key: String): Boolean {
    if (key.isBlank()) return true
    synchronized(lock) {
      val cfg = readConfigLocked(context)
      val raw = cfg.optString(KEY_DELIVERED, "[]")
      val list = ArrayList<String>()
      try {
        val arr = JSONArray(raw)
        for (i in 0 until arr.length()) {
          val item = arr.optString(i)
          if (item.isNotBlank()) list.add(item)
        }
      } catch (_: Throwable) {}

      if (list.contains(key)) return false
      list.add(key)
      while (list.size > 140) list.removeAt(0)

      val out = JSONArray()
      list.forEach { out.put(it) }
      cfg.put(KEY_DELIVERED, out.toString())
      writeJsonFileAtomic(File(context.applicationContext.filesDir, CONFIG_FILE), cfg)
      return true
    }
  }

  fun markDeliveredOnly(context: Context, key: String) {
    markDeliveredIfNew(context, key)
  }

  fun setAppForeground(context: Context, isFg: Boolean) {
    synchronized(lock) {
      val st = readStatusLocked(context)
      st.put("appFgActive", isFg)
      st.put("appFgAtMs", if (isFg) System.currentTimeMillis() else 0L)
      writeStatusLocked(context, st)
    }
  }

  fun isAppForegroundRecent(context: Context, windowMs: Long = 14_000L): Boolean {
    synchronized(lock) {
      val st = readStatusLocked(context)
      if (!st.optBoolean("appFgActive", false)) return false
      val at = st.optLong("appFgAtMs", 0L)
      return at > 0L && (System.currentTimeMillis() - at) <= windowMs
    }
  }

  fun setPendingLaunchPayload(context: Context, payloadJson: String?) {
    if (payloadJson.isNullOrBlank()) return
    synchronized(lock) {
      val st = readStatusLocked(context)
      st.put("pendingLaunchPayload", payloadJson)
      st.put("pendingLaunchAtMs", System.currentTimeMillis())
      writeStatusLocked(context, st)
    }
  }

  fun consumePendingLaunchPayload(context: Context): String? {
    synchronized(lock) {
      val st = readStatusLocked(context)
      val payload = st.optString("pendingLaunchPayload", "")
      val at = st.optLong("pendingLaunchAtMs", 0L)
      if (payload.isNotBlank()) {
        st.remove("pendingLaunchPayload")
        st.remove("pendingLaunchAtMs")
        writeStatusLocked(context, st)
        if (at <= 0L || (System.currentTimeMillis() - at) <= 180_000L) {
          return payload
        }
      }
      return null
    }
  }
}
`;
}

function buildReminderNotifierKt(pkg) {
  return `package ${pkg}.reminders

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

object ReminderNotifier {
  const val SOS_CHANNEL_ID = "cc_reminders_sos_alarm_v3"
  const val URGENT_CHANNEL_ID = "cc_reminders_urgent_v4"
  const val MESSAGE_CHANNEL_ID = "cc_reminders_messages_v3"
  const val VIBRATE_CHANNEL_ID = "cc_reminders_vibrate_v2"
  const val CALL_CHANNEL_ID = "cc_reminders_calls_v3"
  const val SERVICE_CHANNEL_ID = "cc_reminders_service"
  private val mainHandler = Handler(Looper.getMainLooper())
  private var ttsEngine: TextToSpeech? = null
  private var ttsReady = false
  private var pendingSpeechText: String? = null
  private var pendingSpeechFallback: String? = null
  private var pendingSpeechLang: String = "en"
  private var pendingSpeechVol: Float = 1.0f
  private var pendingUseAlarmStream: Boolean = false
  private var activeUtteranceId: String? = null
  private var activeUtteranceFallback: String? = null
  private var activeUtteranceVol: Float = 1.0f
  private var activeUtteranceUseAlarm: Boolean = false
  private var alarmPlayer: MediaPlayer? = null
  private var alarmTargetVolume: Float = 0.85f
  private var alarmStopRunnable: Runnable? = null
  private var speechTimerRunnable1: Runnable? = null
  private var speechTimerRunnable2: Runnable? = null
  private var duckRestoreRunnable: Runnable? = null

  private fun rawSoundUri(context: Context, rawName: String, fallbackType: Int): Uri? {
    try {
      val resId = context.resources.getIdentifier(rawName, "raw", context.packageName)
      if (resId != 0) {
        return Uri.parse("android.resource://" + context.packageName + "/" + resId)
      }
    } catch (_: Throwable) {}
    return RingtoneManager.getDefaultUri(fallbackType)
      ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
  }

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    if (nm.getNotificationChannel(SERVICE_CHANNEL_ID) == null) {
      val svcChannel = NotificationChannel(
        SERVICE_CHANNEL_ID,
        "CareCircle Background Reminders",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Keeps medicine, call, SOS & message alerts active even when closed or logged out"
        setShowBadge(false)
      }
      nm.createNotificationChannel(svcChannel)
    }

    if (nm.getNotificationChannel(SOS_CHANNEL_ID) == null) {
      val sosUri = rawSoundUri(context, "cc_sos_alarm", RingtoneManager.TYPE_ALARM)
      val sosAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      val sosChannel = NotificationChannel(
        SOS_CHANNEL_ID,
        "CareCircle Emergency SOS Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Critical Emergency SOS siren & voice alerts even when closed or signed out"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 650L, 220L, 650L, 220L, 650L)
        setSound(sosUri, sosAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true)
      }
      nm.createNotificationChannel(sosChannel)
    }

    if (nm.getNotificationChannel(URGENT_CHANNEL_ID) == null) {
      val urgent = NotificationChannel(
        URGENT_CHANNEL_ID,
        "CareCircle Urgent Medicine & Doctor Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Urgent voice & sound alerts for scheduled medicines, appointments, and check-ins"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 450L, 250L, 450L)
        // Notification sound is played cleanly by ReminderNotifier chime -> duck -> dynamic TTS with zero audio overlap
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true)
      }
      nm.createNotificationChannel(urgent)
    }

    if (nm.getNotificationChannel(CALL_CHANNEL_ID) == null) {
      val ringUri = rawSoundUri(context, "cc_call_ring", RingtoneManager.TYPE_RINGTONE)
      val ringAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      val callChannel = NotificationChannel(
        CALL_CHANNEL_ID,
        "CareCircle Incoming Calls",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Incoming audio & video call ring alerts when app is closed or screen is off"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 500L, 250L, 500L)
        setSound(ringUri, ringAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true)
      }
      nm.createNotificationChannel(callChannel)
    }

    if (nm.getNotificationChannel(VIBRATE_CHANNEL_ID) == null) {
      val vibChannel = NotificationChannel(
        VIBRATE_CHANNEL_ID,
        "CareCircle Heart-Safe Vibrate Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Silent gentle vibration-only alerts for heart-safe mode"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 240L, 180L, 240L)
        setSound(null, null)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(vibChannel)
    }

    if (nm.getNotificationChannel(MESSAGE_CHANNEL_ID) == null) {
      val msgUri = rawSoundUri(context, "cc_msg_tone", RingtoneManager.TYPE_NOTIFICATION)
      val msgAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      val msgChannel = NotificationChannel(
        MESSAGE_CHANNEL_ID,
        "CareCircle Family Chat Messages",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Family chat notifications even when CareCircle is closed or screen is off"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 220L, 120L, 220L)
        setSound(msgUri, msgAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true)
      }
      nm.createNotificationChannel(msgChannel)
    }
  }

  fun notificationIdFor(dedupeKey: String): Int {
    return (dedupeKey.hashCode() and 0x0fffffff) + 2000
  }

  @Suppress("DEPRECATION")
  private fun isScreenUnlockedAndInteractive(context: Context): Boolean {
    try {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val interactive = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
        pm.isInteractive
      } else {
        pm.isScreenOn
      }
      if (!interactive) return false
      val km = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
      return !km.isKeyguardLocked
    } catch (_: Throwable) {
      return false
    }
  }

  fun showAndSpeak(
    context: Context,
    dedupeKey: String,
    title: String,
    body: String,
    spokenText: String,
    payloadJson: String?,
    forceSpeak: Boolean = false,
    channelKind: String = "urgent",
    fallbackSpeech: String? = null,
    isTest: Boolean = false
  ) {
    val appCtx = context.applicationContext
    if (!ReminderStorage.markDeliveredIfNew(appCtx, dedupeKey)) return

    ensureChannels(appCtx)
    val vibrateOnly = ReminderStorage.isVibrateOnly(appCtx)
    val volPct = ReminderStorage.getSoundVolume(appCtx)
    val heartSafe = ReminderStorage.isHeartSafeMode(appCtx)
    val scale = ((volPct / 100.0f) * if (heartSafe) 0.72f else 1.0f).coerceIn(0.05f, 1.0f)

    if (!payloadJson.isNullOrBlank()) {
      BackgroundReminderModule.emitReminderEvent(payloadJson)
      try {
        val relay = Intent(appCtx.packageName + ".REMINDER_EVENT").apply {
          setPackage(appCtx.packageName)
          putExtra("payloadJson", payloadJson)
        }
        appCtx.sendBroadcast(relay)
      } catch (_: Throwable) {}
    }

    val fgActive = !isTest && isScreenUnlockedAndInteractive(appCtx) && ReminderStorage.isAppForegroundRecent(appCtx)
    if (fgActive) {
      // App is visibly open & unlocked: React Native RealtimeProvider plays sound + TTS cleanly without dual-process voice collision
      return
    }

    val wlDuration = if (channelKind == "message") 10_000L else 22_000L
    acquireBriefWakeLock(appCtx, wlDuration)

    val willSpeak = !vibrateOnly && (forceSpeak || ReminderStorage.isTtsEnabled(appCtx)) && spokenText.isNotBlank()
    if (willSpeak) {
      // Pre-warm TTS immediately while notification & opening chime start
      ensureTtsInitialized(appCtx)
    }

    postNotification(appCtx, dedupeKey, title, body, vibrateOnly, channelKind, payloadJson)
    pulseVibrate(appCtx, gentle = vibrateOnly)

    if (!vibrateOnly && channelKind != "message") {
      val audioVol = if (channelKind == "sos" || channelKind == "call") {
        (scale * 0.72f).coerceIn(0.15f, 0.95f)
      } else {
        (scale * 0.90f).coerceIn(0.20f, 1.0f)
      }
      startUrgentAlarmAudio(appCtx, channelKind, audioVol)
    }

    if (willSpeak) {
      val useAlarmStream = (channelKind == "sos" || channelKind == "urgent" || channelKind == "call")
      val firstDelayMs = when (channelKind) {
        "sos" -> 1_050L
        "call" -> 1_150L
        "urgent" -> 1_150L
        "message" -> 600L
        else -> 900L
      }
      scheduleSpeechSequence(appCtx, spokenText, fallbackSpeech, ReminderStorage.getLang(appCtx), scale, useAlarmStream, firstDelayMs, channelKind)
    }
  }

  fun cancelNotification(context: Context, dedupeKey: String) {
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(notificationIdFor(dedupeKey))
    } catch (_: Throwable) {}
    if (
      dedupeKey.startsWith("sos:") ||
      dedupeKey.startsWith("call:") ||
      dedupeKey.startsWith("med:") ||
      dedupeKey.startsWith("appt:") ||
      dedupeKey.startsWith("notice:") ||
      dedupeKey.startsWith("task:")
    ) {
      clearScheduledSpeech()
      stopUrgentAlarmAudio()
    }
  }

  private fun clearScheduledSpeech() {
    mainHandler.post {
      speechTimerRunnable1?.let { mainHandler.removeCallbacks(it) }
      speechTimerRunnable2?.let { mainHandler.removeCallbacks(it) }
      duckRestoreRunnable?.let { mainHandler.removeCallbacks(it) }
      speechTimerRunnable1 = null
      speechTimerRunnable2 = null
      duckRestoreRunnable = null
      pendingSpeechText = null
      pendingSpeechFallback = null
      activeUtteranceId = null
      activeUtteranceFallback = null
      try {
        ttsEngine?.stop()
      } catch (_: Throwable) {}
      setAlarmDucked(false)
    }
  }

  private fun setAlarmDucked(ducked: Boolean) {
    try {
      val mp = alarmPlayer ?: return
      val target = if (ducked) minOf(0.06f, alarmTargetVolume * 0.10f) else alarmTargetVolume
      mp.setVolume(target, target)
    } catch (_: Throwable) {}
  }

  private fun stopUrgentAlarmAudio() {
    mainHandler.post {
      alarmStopRunnable?.let { mainHandler.removeCallbacks(it) }
      alarmStopRunnable = null
      duckRestoreRunnable?.let { mainHandler.removeCallbacks(it) }
      duckRestoreRunnable = null
      alarmPlayer?.let { player ->
        try {
          if (player.isPlaying) player.stop()
        } catch (_: Throwable) {}
        try {
          player.release()
        } catch (_: Throwable) {}
      }
      alarmPlayer = null
    }
  }

  private fun startUrgentAlarmAudio(context: Context, channelKind: String, volume: Float) {
    mainHandler.post {
      alarmStopRunnable?.let { mainHandler.removeCallbacks(it) }
      alarmStopRunnable = null
      alarmPlayer?.let { player ->
        try {
          if (player.isPlaying) player.stop()
        } catch (_: Throwable) {}
        try {
          player.release()
        } catch (_: Throwable) {}
      }
      alarmPlayer = null
      alarmTargetVolume = volume

      val uri = when (channelKind) {
        "call" -> rawSoundUri(context, "cc_call_ring", RingtoneManager.TYPE_RINGTONE)
        "message" -> rawSoundUri(context, "cc_msg_tone", RingtoneManager.TYPE_NOTIFICATION)
        "urgent" -> rawSoundUri(context, "cc_alert_tone", RingtoneManager.TYPE_ALARM)
        else -> rawSoundUri(context, "cc_sos_alarm", RingtoneManager.TYPE_ALARM)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      } ?: return@post

      try {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        @Suppress("DEPRECATION")
        am.requestAudioFocus(null, if (channelKind == "message") AudioManager.STREAM_NOTIFICATION else AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
      } catch (_: Throwable) {}

      try {
        val usage = when (channelKind) {
          "call" -> AudioAttributes.USAGE_NOTIFICATION_RINGTONE
          "message" -> AudioAttributes.USAGE_NOTIFICATION
          else -> AudioAttributes.USAGE_ALARM
        }
        val shouldLoop = (channelKind == "sos" || channelKind == "call")
        val mp = MediaPlayer().apply {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            setAudioAttributes(
              AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            )
          }
          setDataSource(context.applicationContext, uri)
          isLooping = shouldLoop
          if (!shouldLoop) {
            setOnCompletionListener { player ->
              try { player.release() } catch (_: Throwable) {}
              if (alarmPlayer === player) alarmPlayer = null
            }
          }
          prepare()
          setVolume(volume, volume)
          start()
        }
        alarmPlayer = mp
        val durationMs = when (channelKind) {
          "call" -> 28_000L
          "sos" -> 18_000L
          "urgent" -> 3_000L
          else -> 3_000L
        }
        val stopTask = Runnable { stopUrgentAlarmAudio() }
        alarmStopRunnable = stopTask
        mainHandler.postDelayed(stopTask, durationMs)
      } catch (_: Throwable) {
        alarmPlayer = null
      }
    }
  }

  private fun postNotification(
    context: Context,
    dedupeKey: String,
    title: String,
    body: String,
    vibrateOnly: Boolean,
    channelKind: String,
    payloadJson: String? = null
  ) {
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra("ccNotifKey", dedupeKey)
        if (!payloadJson.isNullOrBlank()) putExtra("ccPayloadJson", payloadJson)
      }
      val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val pi = if (launchIntent != null) {
        PendingIntent.getActivity(context, notificationIdFor(dedupeKey), launchIntent, pendingFlags)
      } else null

      val soundUri = when {
        vibrateOnly -> null
        channelKind == "sos" -> rawSoundUri(context, "cc_sos_alarm", RingtoneManager.TYPE_ALARM)
        channelKind == "call" -> rawSoundUri(context, "cc_call_ring", RingtoneManager.TYPE_RINGTONE)
        channelKind == "message" -> rawSoundUri(context, "cc_msg_tone", RingtoneManager.TYPE_NOTIFICATION)
        else -> null
      }

      val channelId = when {
        vibrateOnly -> VIBRATE_CHANNEL_ID
        channelKind == "sos" -> SOS_CHANNEL_ID
        channelKind == "call" -> CALL_CHANNEL_ID
        channelKind == "message" -> MESSAGE_CHANNEL_ID
        else -> URGENT_CHANNEL_ID
      }

      val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(context, channelId)
      } else {
        @Suppress("DEPRECATION")
        val legacy = Notification.Builder(context).setPriority(
          if (channelKind == "sos" || channelKind == "call") Notification.PRIORITY_MAX else Notification.PRIORITY_HIGH
        )
        if (soundUri != null) {
          @Suppress("DEPRECATION")
          legacy.setSound(soundUri)
        } else {
          @Suppress("DEPRECATION")
          legacy.setSound(null)
        }
        legacy
      }

      val iconRes = context.applicationInfo.icon
      val category = when (channelKind) {
        "call" -> Notification.CATEGORY_CALL
        "message" -> Notification.CATEGORY_MESSAGE
        else -> Notification.CATEGORY_ALARM
      }
      builder
        .setSmallIcon(if (iconRes != 0) iconRes else android.R.drawable.ic_lock_idle_alarm)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(Notification.BigTextStyle().bigText(body))
        .setAutoCancel(true)
        .setCategory(category)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
        builder.setVisibility(Notification.VISIBILITY_PUBLIC)
      }

      if (pi != null) {
        builder.setContentIntent(pi)
        if (channelKind == "call" || channelKind == "sos") {
          try {
            builder.setFullScreenIntent(pi, true)
          } catch (_: Throwable) {}
        }
      }
      val notif = builder.build()
      if (!vibrateOnly && (channelKind == "sos" || channelKind == "call")) {
        notif.flags = notif.flags or Notification.FLAG_INSISTENT
      }
      nm.notify(notificationIdFor(dedupeKey), notif)
    } catch (_: Throwable) {}
  }

  private fun pulseVibrate(context: Context, gentle: Boolean = false) {
    try {
      val v = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      }
      val pattern = if (gentle) longArrayOf(0L, 240L, 180L, 240L) else longArrayOf(0L, 420L, 200L, 420L)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        v.vibrate(VibrationEffect.createWaveform(pattern, -1))
      } else {
        @Suppress("DEPRECATION")
        v.vibrate(pattern, -1)
      }
    } catch (_: Throwable) {}
  }

  private fun acquireBriefWakeLock(context: Context, durationMs: Long = 22_000L) {
    try {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CareCircle:ReminderVoice")
      wl.setReferenceCounted(false)
      wl.acquire(durationMs)
    } catch (_: Throwable) {}
  }

  private fun ensureTtsInitialized(context: Context) {
    mainHandler.post {
      if (ttsEngine != null) return@post
      val engineRef = arrayOfNulls<TextToSpeech>(1)
      val engine = TextToSpeech(context.applicationContext) { status ->
        mainHandler.post {
          if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            try {
              engineRef[0]?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {
                  mainHandler.post { setAlarmDucked(true) }
                }

                override fun onDone(utteranceId: String?) {
                  mainHandler.post {
                    if (utteranceId == activeUtteranceId) {
                      activeUtteranceId = null
                      activeUtteranceFallback = null
                      setAlarmDucked(false)
                    }
                  }
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                  handleTtsError(utteranceId)
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                  handleTtsError(utteranceId)
                }
              })
            } catch (_: Throwable) {}
            val pText = pendingSpeechText
            val pFallback = pendingSpeechFallback
            val pLang = pendingSpeechLang
            val pVol = pendingSpeechVol
            val pAlarm = pendingUseAlarmStream
            pendingSpeechText = null
            pendingSpeechFallback = null
            if (!pText.isNullOrBlank()) {
              ttsEngine?.let { speakNow(it, pText, pFallback, pLang, pVol, pAlarm) }
            }
          }
        }
      }
      engineRef[0] = engine
      ttsEngine = engine
    }
  }

  private fun handleTtsError(utteranceId: String?) {
    mainHandler.post {
      val fallback = activeUtteranceFallback
      val eng = ttsEngine
      if (utteranceId == activeUtteranceId && !fallback.isNullOrBlank() && eng != null && ttsReady) {
        val vol = activeUtteranceVol
        val useAlarm = activeUtteranceUseAlarm
        activeUtteranceFallback = null
        speakNow(eng, fallback, null, "en", vol, useAlarm)
      } else {
        if (utteranceId == activeUtteranceId) {
          activeUtteranceId = null
          activeUtteranceFallback = null
        }
        setAlarmDucked(false)
      }
    }
  }

  private fun scheduleSpeechSequence(
    context: Context,
    text: String,
    fallbackText: String?,
    lang: String,
    volumeScale: Float,
    useAlarmStream: Boolean,
    firstDelayMs: Long,
    channelKind: String
  ) {
    mainHandler.post {
      speechTimerRunnable1?.let { mainHandler.removeCallbacks(it) }
      speechTimerRunnable2?.let { mainHandler.removeCallbacks(it) }
      speechTimerRunnable1 = Runnable {
        speakAloud(context, text, fallbackText, lang, volumeScale, useAlarmStream)
      }
      mainHandler.postDelayed(speechTimerRunnable1!!, firstDelayMs)

      if (channelKind == "sos" || channelKind == "urgent" || channelKind == "call") {
        val repeatDelay = when (channelKind) {
          "call" -> 9_000L
          "sos" -> 8_200L
          else -> 7_800L
        }
        speechTimerRunnable2 = Runnable {
          if (channelKind == "urgent" && !ReminderStorage.isVibrateOnly(context)) {
            startUrgentAlarmAudio(context, "urgent", volumeScale.coerceIn(0.20f, 1.0f))
          }
          val speakRepeatDelay = if (channelKind == "urgent") 1_050L else 0L
          if (speakRepeatDelay > 0L) {
            mainHandler.postDelayed({
              speakAloud(context, text, fallbackText, lang, volumeScale, useAlarmStream)
            }, speakRepeatDelay)
          } else {
            speakAloud(context, text, fallbackText, lang, volumeScale, useAlarmStream)
          }
        }
        mainHandler.postDelayed(speechTimerRunnable2!!, repeatDelay)
      }
    }
  }

  private fun speakAloud(
    context: Context,
    text: String,
    fallbackText: String?,
    lang: String,
    volumeScale: Float = 1.0f,
    useAlarmStream: Boolean = false
  ) {
    mainHandler.post {
      val existing = ttsEngine
      if (existing != null && ttsReady) {
        speakNow(existing, text, fallbackText, lang, volumeScale, useAlarmStream)
        return@post
      }
      pendingSpeechText = text
      pendingSpeechFallback = fallbackText
      pendingSpeechLang = lang
      pendingSpeechVol = volumeScale
      pendingUseAlarmStream = useAlarmStream
      ensureTtsInitialized(context)
    }
  }

  private fun resolveTtsPayload(
    engine: TextToSpeech,
    text: String,
    fallbackText: String?,
    lang: String
  ): Pair<String, Locale> {
    val hasTeluguScript = text.any { it.code in 0x0C00..0x0C7F }
    if (lang == "te" && hasTeluguScript) {
      val teCandidates = listOf(Locale("te", "IN"), Locale("te"))
      for (loc in teCandidates) {
        val avail = try { engine.isLanguageAvailable(loc) } catch (_: Throwable) { TextToSpeech.LANG_NOT_SUPPORTED }
        if (avail >= TextToSpeech.LANG_AVAILABLE) {
          return Pair(text, loc)
        }
      }
    }
    val englishOrText = if (hasTeluguScript && !fallbackText.isNullOrBlank()) fallbackText.trim() else text
    val enCandidates = listOf(Locale("en", "IN"), Locale.US, Locale.ENGLISH, Locale.getDefault())
    for (loc in enCandidates) {
      val avail = try { engine.isLanguageAvailable(loc) } catch (_: Throwable) { TextToSpeech.LANG_NOT_SUPPORTED }
      if (avail >= TextToSpeech.LANG_AVAILABLE) {
        return Pair(englishOrText, loc)
      }
    }
    return Pair(englishOrText, Locale.US)
  }

  private fun speakNow(
    engine: TextToSpeech,
    text: String,
    fallbackText: String?,
    lang: String,
    volumeScale: Float = 1.0f,
    useAlarmStream: Boolean = false
  ) {
    try {
      setAlarmDucked(true)
      duckRestoreRunnable?.let { mainHandler.removeCallbacks(it) }
      val duckFailsafe = Runnable { setAlarmDucked(false) }
      duckRestoreRunnable = duckFailsafe
      mainHandler.postDelayed(duckFailsafe, 6_200L)

      val (chosenText, chosenLocale) = resolveTtsPayload(engine, text, fallbackText, lang)
      try {
        engine.language = chosenLocale
      } catch (_: Throwable) {}
      engine.setSpeechRate(0.94f)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
        try {
          engine.setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(if (useAlarmStream) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()
          )
        } catch (_: Throwable) {}
        val utteranceId = "cc-rem-" + System.currentTimeMillis()
        activeUtteranceId = utteranceId
        activeUtteranceFallback = if (!fallbackText.isNullOrBlank() && chosenText != fallbackText.trim()) fallbackText.trim() else null
        activeUtteranceVol = volumeScale
        activeUtteranceUseAlarm = useAlarmStream
        val params = Bundle().apply {
          putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volumeScale.coerceIn(0.25f, 1.0f))
          if (useAlarmStream) {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM)
          }
        }
        engine.speak(chosenText, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
      } else {
        @Suppress("DEPRECATION")
        engine.speak(chosenText, TextToSpeech.QUEUE_FLUSH, null)
      }
    } catch (_: Throwable) {
      setAlarmDucked(false)
    }
  }
}
`;
}

function buildAlarmSchedulerKt(pkg) {
  return `package ${pkg}.reminders

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

object ReminderAlarmScheduler {
  fun syncFromUpcomingJson(context: Context, upcomingJson: String) {
    val appCtx = context.applicationContext
    val am = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    for (code in ReminderStorage.getAlarmCodes(appCtx)) {
      val cancelIntent = Intent(appCtx, ReminderAlarmReceiver::class.java)
      val pi = PendingIntent.getBroadcast(appCtx, code, cancelIntent, pendingFlags(PendingIntent.FLAG_NO_CREATE))
      if (pi != null) {
        am.cancel(pi)
        pi.cancel()
      }
    }

    if (!ReminderStorage.isEnabled(appCtx) || upcomingJson.isBlank()) {
      ReminderStorage.setAlarmCodes(appCtx, emptyList())
      return
    }

    val nextCodes = ArrayList<Int>()
    try {
      val root = JSONObject(upcomingJson)
      val items = root.optJSONArray("items") ?: return
      val nowMs = System.currentTimeMillis()
      val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.canScheduleExactAlarms() else true

      for (i in 0 until minOf(items.length(), 45)) {
        val obj = items.optJSONObject(i) ?: continue
        val triggerAt = obj.optLong("triggerAtUtcMs", 0L)
        if (triggerAt <= nowMs - 120_000L) continue
        val fireAt = maxOf(triggerAt, nowMs + 500L)
        val dedupeKey = obj.optString("dedupeKey", "item-$i")
        val title = obj.optString("title", "CareCircle Reminder")
        val body = obj.optString("body", "")
        val spoken = obj.optString("spokenText", body)
        val payloadObj = obj.optJSONObject("payload")
        val reqCode = (dedupeKey.hashCode() and 0x0fffffff) + 100

        val intent = Intent(appCtx, ReminderAlarmReceiver::class.java).apply {
          putExtra("dedupeKey", dedupeKey)
          putExtra("title", title)
          putExtra("body", body)
          putExtra("spokenText", spoken)
          putExtra("channelKind", "urgent")
          putExtra("forceSpeak", true)
          if (payloadObj != null) putExtra("payloadJson", payloadObj.toString())
        }
        val pi = PendingIntent.getBroadcast(appCtx, reqCode, intent, pendingFlags(PendingIntent.FLAG_UPDATE_CURRENT))
        val showIntent = appCtx.packageManager.getLaunchIntentForPackage(appCtx.packageName) ?: intent
        val showPi = PendingIntent.getActivity(appCtx, reqCode + 50_000, showIntent, pendingFlags(PendingIntent.FLAG_UPDATE_CURRENT))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && canExact) {
          // AlarmClock wakes deep Doze at the exact scheduled second even when phone screen is off
          am.setAlarmClock(AlarmManager.AlarmClockInfo(fireAt, showPi), pi)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          if (canExact) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
          } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
          }
        } else {
          am.setExact(AlarmManager.RTC_WAKEUP, fireAt, pi)
        }
        nextCodes.add(reqCode)
      }
    } catch (_: Throwable) {}

    ReminderStorage.setAlarmCodes(appCtx, nextCodes)
  }

  private fun pendingFlags(base: Int): Int {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      base or PendingIntent.FLAG_IMMUTABLE
    } else base
  }
}
`;
}

function buildAlarmReceiverKt(pkg) {
  return `package ${pkg}.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.util.concurrent.Executors

class ReminderAlarmReceiver : BroadcastReceiver() {
  companion object {
    private val executor = Executors.newSingleThreadExecutor()
  }

  override fun onReceive(context: Context, intent: Intent) {
    val appCtx = context.applicationContext
    val isTest = intent.getBooleanExtra("isTest", false)
    if (!isTest && !ReminderStorage.isEnabled(appCtx)) return
    val dedupeKey = intent.getStringExtra("dedupeKey") ?: return
    val title = intent.getStringExtra("title") ?: "CareCircle Reminder"
    val body = intent.getStringExtra("body") ?: ""
    val spoken = intent.getStringExtra("spokenText") ?: body
    val payloadJson = intent.getStringExtra("payloadJson")
    val channelKind = intent.getStringExtra("channelKind") ?: "urgent"
    val forceSpeak = intent.getBooleanExtra("forceSpeak", ReminderStorage.isTtsEnabled(appCtx))

    val pending = goAsync()
    executor.execute {
      try {
        ReminderNotifier.showAndSpeak(
          appCtx,
          dedupeKey,
          title,
          body,
          spoken,
          payloadJson,
          forceSpeak = forceSpeak,
          channelKind = channelKind,
          isTest = isTest
        )
        try {
          Thread.sleep(7_200L)
        } catch (_: InterruptedException) {}
      } catch (_: Throwable) {
      } finally {
        try {
          pending.finish()
        } catch (_: Throwable) {}
      }
    }
  }
}
`;
}

function buildBootReceiverKt(pkg) {
  return `package ${pkg}.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReminderBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val appCtx = context.applicationContext
    if (!ReminderStorage.isEnabled(appCtx)) return
    val cached = ReminderStorage.getUpcomingJson(appCtx)
    if (cached.isNotBlank()) {
      ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, cached)
    }
    ReminderWatchdogScheduler.scheduleSoon(appCtx, 2_500L)
    ReminderJobService.scheduleSoon(appCtx, 4_000L)
    BackgroundReminderService.ensureStarted(appCtx)
  }
}
`;
}

function buildWatchdogSchedulerKt(pkg) {
  return `package ${pkg}.reminders

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

object ReminderWatchdogScheduler {
  private const val WATCHDOG_REQ_CODE = 9043
  const val WATCHDOG_INTERVAL_MS = 22_000L

  fun scheduleSoon(context: Context, delayMs: Long = WATCHDOG_INTERVAL_MS) {
    val appCtx = context.applicationContext
    if (!ReminderStorage.isEnabled(appCtx)) {
      cancel(appCtx)
      return
    }
    try {
      val am = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val intent = Intent(appCtx, ReminderWatchdogReceiver::class.java)
      val pi = PendingIntent.getBroadcast(
        appCtx,
        WATCHDOG_REQ_CODE,
        intent,
        pendingFlags(PendingIntent.FLAG_UPDATE_CURRENT)
      )
      val fireAt = System.currentTimeMillis() + delayMs.coerceAtLeast(1_200L)
      val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.canScheduleExactAlarms() else true
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        if (canExact) {
          am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
        } else {
          am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
        }
      } else {
        am.setExact(AlarmManager.RTC_WAKEUP, fireAt, pi)
      }
    } catch (_: Throwable) {}
  }

  fun cancel(context: Context) {
    val appCtx = context.applicationContext
    try {
      val am = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val intent = Intent(appCtx, ReminderWatchdogReceiver::class.java)
      val pi = PendingIntent.getBroadcast(
        appCtx,
        WATCHDOG_REQ_CODE,
        intent,
        pendingFlags(PendingIntent.FLAG_NO_CREATE)
      )
      if (pi != null) {
        am.cancel(pi)
        pi.cancel()
      }
    } catch (_: Throwable) {}
  }

  private fun pendingFlags(base: Int): Int {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      base or PendingIntent.FLAG_IMMUTABLE
    } else base
  }
}
`;
}

function buildWatchdogReceiverKt(pkg) {
  return `package ${pkg}.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import java.util.concurrent.Executors

class ReminderWatchdogReceiver : BroadcastReceiver() {
  companion object {
    private val executor = Executors.newSingleThreadExecutor()
  }

  override fun onReceive(context: Context, intent: Intent?) {
    val appCtx = context.applicationContext
    if (!ReminderStorage.isEnabled(appCtx)) {
      ReminderWatchdogScheduler.cancel(appCtx)
      ReminderJobService.cancel(appCtx)
      return
    }
    ReminderWatchdogScheduler.scheduleSoon(appCtx, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)
    ReminderJobService.scheduleSoon(appCtx, 25_000L)

    val pending = goAsync()
    val startedAt = System.currentTimeMillis()
    val wl = try {
      val pm = appCtx.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CareCircle:WatchdogPoll").apply {
        setReferenceCounted(false)
        acquire(9_500L)
      }
    } catch (_: Throwable) {
      null
    }
    executor.execute {
      try {
        val now = System.currentTimeMillis()
        if (!BackgroundReminderService.isRunning || !BackgroundReminderService.isWsConnected || !ReminderStorage.isServiceRecentlyAlive(appCtx, 12_000L) || (now - ReminderPoller.lastPollSuccessMs) > 10_000L) {
          val outcome = ReminderPoller.pollDueEvents(appCtx, timeoutMs = 4_500)
          if (now - ReminderPoller.lastUpcomingSyncMs >= 45_000L && ReminderStorage.isEnabled(appCtx)) {
            ReminderPoller.refreshUpcomingSchedules(appCtx, timeoutMs = 4_000)
          }
          if (!BackgroundReminderService.isRunning && ReminderStorage.isEnabled(appCtx)) {
            BackgroundReminderService.ensureStarted(appCtx)
          }
          if (outcome.hasUrgentAlert) {
            val elapsed = System.currentTimeMillis() - startedAt
            val holdMs = (8_000L - elapsed).coerceIn(0L, 6_000L)
            if (holdMs > 0L) {
              try {
                Thread.sleep(holdMs)
              } catch (_: InterruptedException) {}
            }
          }
        }
      } catch (_: Throwable) {
      } finally {
        try {
          if (wl != null && wl.isHeld) wl.release()
        } catch (_: Throwable) {}
        try {
          pending.finish()
        } catch (_: Throwable) {}
      }
    }
  }
}
`;
}

function buildJobServiceKt(pkg) {
  return `package ${pkg}.reminders

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import java.util.concurrent.Executors

class ReminderJobService : JobService() {
  companion object {
    private const val JOB_ID = 9044
    private val executor = Executors.newSingleThreadExecutor()

    fun scheduleSoon(context: Context, delayMs: Long = 20_000L) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return
      val appCtx = context.applicationContext
      if (!ReminderStorage.isEnabled(appCtx)) {
        cancel(appCtx)
        return
      }
      try {
        val js = appCtx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        val minLatency = delayMs.coerceAtLeast(5_000L)
        val info = JobInfo.Builder(JOB_ID, ComponentName(appCtx, ReminderJobService::class.java))
          .setMinimumLatency(minLatency)
          .setOverrideDeadline(minLatency + 25_000L)
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .setPersisted(true)
          .build()
        js.schedule(info)
      } catch (_: Throwable) {}
    }

    fun cancel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return
      try {
        val js = context.applicationContext.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
        js.cancel(JOB_ID)
      } catch (_: Throwable) {}
    }
  }

  override fun onStartJob(params: JobParameters?): Boolean {
    val appCtx = applicationContext
    if (!ReminderStorage.isEnabled(appCtx)) {
      cancel(appCtx)
      return false
    }
    executor.execute {
      val startedAt = System.currentTimeMillis()
      try {
        val outcome = ReminderPoller.pollDueEvents(appCtx, timeoutMs = 5_000)
        if (!BackgroundReminderService.isRunning && ReminderStorage.isEnabled(appCtx)) {
          BackgroundReminderService.ensureStarted(appCtx)
        }
        if (outcome.hasUrgentAlert) {
          val elapsed = System.currentTimeMillis() - startedAt
          val holdMs = (7_500L - elapsed).coerceIn(0L, 5_500L)
          if (holdMs > 0L) {
            try {
              Thread.sleep(holdMs)
            } catch (_: InterruptedException) {}
          }
        }
        if (ReminderStorage.isEnabled(appCtx)) {
          scheduleSoon(appCtx, 25_000L)
        }
      } catch (_: Throwable) {
      } finally {
        try {
          jobFinished(params, false)
        } catch (_: Throwable) {}
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters?): Boolean {
    return ReminderStorage.isEnabled(applicationContext)
  }
}
`;
}

function buildPollerKt(pkg) {
  return `package ${pkg}.reminders

import android.content.Context
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors

data class PollOutcome(
  val ok: Boolean,
  val suggestedPollMs: Long,
  val revoked: Boolean,
  val hasUrgentAlert: Boolean = false
)

object ReminderPoller {
  const val DEFAULT_POLL_INTERVAL_MS = 4_000L
  const val MIN_POLL_INTERVAL_MS = 3_000L

  @Volatile
  var lastPollSuccessMs: Long = 0L

  @Volatile
  var lastUpcomingSyncMs: Long = 0L

  private val ackExecutor = Executors.newSingleThreadExecutor()
  private val syncExecutor = Executors.newSingleThreadExecutor()

  fun ackEventPublic(context: Context, eventId: Long) {
    ackEventAsync(context, eventId)
  }

  private fun ackEventAsync(context: Context, eventId: Long) {
    if (eventId <= 0L) return
    val appCtx = context.applicationContext
    ackExecutor.execute {
      var conn: HttpURLConnection? = null
      try {
        val base = ReminderStorage.getApiBase(appCtx)
        val token = ReminderStorage.getDeviceToken(appCtx)
        if (base.isBlank() || token.isBlank()) return@execute
        conn = (URL("$base/devices/reminders/ack").openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          doOutput = true
          connectTimeout = 4_000
          readTimeout = 4_000
          setRequestProperty("Content-Type", "application/json")
          setRequestProperty("X-Device-Token", token)
        }
        conn.outputStream.use { os ->
          val payloadBytes = JSONObject().put("eventId", eventId).toString().toByteArray(Charsets.UTF_8)
          os.write(payloadBytes)
        }
        conn.responseCode
      } catch (_: Throwable) {
      } finally {
        conn?.disconnect()
      }
    }
  }

  private fun fetchJson(context: Context, path: String, timeoutMs: Int = 7_000): Pair<Int, String?> {
    val appCtx = context.applicationContext
    val base = ReminderStorage.getApiBase(appCtx)
    val token = ReminderStorage.getDeviceToken(appCtx)
    if (base.isBlank() || token.isBlank()) {
      ReminderStorage.recordPollStatus(appCtx, 0, "Missing API base or device token")
      return Pair(0, null)
    }
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL("$base$path").openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = timeoutMs
        readTimeout = timeoutMs
        setRequestProperty("Accept", "application/json")
        setRequestProperty("X-Device-Token", token)
      }
      val code = conn.responseCode
      if (code == 401 || code == 403) {
        val revokedNow = ReminderStorage.recordAuthFailureAndCheckRevoke(appCtx)
        if (revokedNow) {
          ReminderWatchdogScheduler.cancel(appCtx)
          ReminderJobService.cancel(appCtx)
        }
        return Pair(code, null)
      }
      if (code !in 200..299) {
        ReminderStorage.recordPollStatus(appCtx, code, "HTTP $code")
        return Pair(code, null)
      }
      val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
      ReminderStorage.recordPollStatus(appCtx, code, "")
      Pair(code, body)
    } catch (t: Throwable) {
      ReminderStorage.recordPollStatus(appCtx, 0, t.message ?: t.javaClass.simpleName)
      Pair(0, null)
    } finally {
      conn?.disconnect()
    }
  }

  fun pollDueEvents(context: Context, timeoutMs: Int = 7_000): PollOutcome {
    val appCtx = context.applicationContext
    val afterId = ReminderStorage.getLastEventId(appCtx)
    val (code, raw) = fetchJson(appCtx, "/devices/reminders/poll?afterId=$afterId", timeoutMs)
    if (code == 401 || code == 403) {
      return PollOutcome(ok = false, suggestedPollMs = DEFAULT_POLL_INTERVAL_MS, revoked = !ReminderStorage.isEnabled(appCtx))
    }
    if (code !in 200..299 || raw.isNullOrBlank()) {
      return PollOutcome(ok = false, suggestedPollMs = DEFAULT_POLL_INTERVAL_MS, revoked = false)
    }

    lastPollSuccessMs = System.currentTimeMillis()
    val json = JSONObject(raw)
    val serverPollMs = json.optLong("pollIntervalMs", DEFAULT_POLL_INTERVAL_MS).coerceIn(MIN_POLL_INTERVAL_MS, 20_000L)
    val latestId = json.optLong("latestEventId", afterId)
    if (latestId > afterId) {
      ReminderStorage.setLastEventId(appCtx, latestId)
    } else if (latestId > 0L && latestId < afterId) {
      ReminderStorage.setLastEventId(appCtx, latestId, force = true)
    }

    if (json.has("soundVolume") || json.has("heartSafeMode")) {
      val hSafe = json.optBoolean("heartSafeMode", ReminderStorage.isHeartSafeMode(appCtx))
      val sVol = if (json.has("soundVolume")) json.optInt("soundVolume", 100) else ReminderStorage.getSoundVolume(appCtx)
      ReminderStorage.saveSoundSettings(appCtx, hSafe, sVol)
    }

    val events = json.optJSONArray("events") ?: return PollOutcome(ok = true, suggestedPollMs = serverPollMs, revoked = false)
    var hasUrgentAlert = false
    for (i in 0 until events.length()) {
      val ev = events.optJSONObject(i) ?: continue
      val evId = ev.optLong("eventId", 0L)
      if (handleRealtimeEvent(appCtx, ev)) {
        hasUrgentAlert = true
      }
      if (evId > 0L) {
        ackEventAsync(appCtx, evId)
      }
    }
    return PollOutcome(ok = true, suggestedPollMs = serverPollMs, revoked = false, hasUrgentAlert = hasUrgentAlert)
  }

  fun handleRealtimeEvent(appCtx: Context, ev: JSONObject): Boolean {
    var hasUrgentAlert = false
    val type = ev.optString("type", "")
    when (type) {
      "schedule:sync" -> {
        BackgroundReminderModule.emitReminderEvent(ev.toString())
        syncExecutor.execute {
          refreshUpcomingSchedules(appCtx, timeoutMs = 5_000)
        }
      }
      "alert:medicine" -> {
        val rem = ev.optJSONObject("reminder") ?: return false
        val occId = rem.optLong("occurrenceId", 0L)
        if (occId <= 0L) return false
        val medName = rem.optString("medicineName", "Medicine")
        val dosage = rem.optString("dosage", "")
        val instructions = rem.optString("instructions", "").trim()
        val foodNote = rem.optString("foodNote", "")
        val timeLabel = rem.optString("timeLabel", "")
        val senior = rem.optString("seniorName", "")
        val seniorPart = if (senior.isNotBlank()) " for $senior" else ""
        val dosagePart = if (dosage.isNotBlank()) ", $dosage" else ""
        val foodEn = when (foodNote) {
          "BEFORE_FOOD" -> ", before food"
          "AFTER_FOOD" -> ", after food"
          "WITH_FOOD" -> ", with food"
          else -> ""
        }
        val instrPart = if (instructions.isNotBlank()) " $instructions" else ""
        val enSpoken = "Medicine reminder$seniorPart. Time for $medName$dosagePart$foodEn.$instrPart"
        val foodTe = when (foodNote) {
          "BEFORE_FOOD" -> ", ఆహారానికి ముందు"
          "AFTER_FOOD" -> ", ఆహారం తర్వాత"
          "WITH_FOOD" -> ", ఆహారంతో"
          else -> ""
        }
        val seniorTe = if (senior.isNotBlank()) "$senior కోసం " else ""
        val teSpoken = seniorTe + "మందు రిమైండర్. $medName$dosagePart$foodTe వేసుకోవాల్సిన సమయం అయింది.$instrPart"
        val spoken = if (ReminderStorage.getLang(appCtx) == "te") teSpoken else enSpoken
        val body = listOf(dosage, timeLabel, senior).filter { it.isNotBlank() }.joinToString(" · ")
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(
          appCtx,
          "med:$occId",
          "Medicine Time · $medName",
          body,
          spoken,
          ev.toString(),
          forceSpeak = true,
          channelKind = "urgent",
          fallbackSpeech = enSpoken
        )
      }
      "alert:appointment" -> {
        val appt = ev.optJSONObject("appointment") ?: return false
        val apptId = appt.optLong("appointmentId", 0L)
        val kind = appt.optString("remindKind", "DUE")
        val docName = appt.optString("doctorName", "Doctor")
        val timeLabel = appt.optString("timeLabel", "")
        val hospital = appt.optString("hospital", "")
        val reason = appt.optString("reason", "")
        val enSpoken = if (kind == "UPCOMING") {
          "Upcoming appointment reminder with $docName at $timeLabel. $reason"
        } else {
          "Appointment alert for $timeLabel with $docName. Please call the doctor now. $reason"
        }
        val teSpoken = if (kind == "UPCOMING") {
          "రాబోయే డాక్టర్ అపాయింట్‌మెంట్. $timeLabel గంటలకు $docName గారితో ఉంది. $reason"
        } else {
          "$timeLabel డాక్టర్ అపాయింట్‌మెంట్ సమయం అయింది. దయచేసి $docName గారికి కాల్ చేయండి. $reason"
        }
        val spoken = if (ReminderStorage.getLang(appCtx) == "te") teSpoken else enSpoken
        val body = listOf(timeLabel, hospital, reason).filter { it.isNotBlank() }.joinToString(" · ")
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(
          appCtx,
          "appt:$apptId:$kind",
          "Doctor Appointment · $docName",
          body,
          spoken,
          ev.toString(),
          forceSpeak = true,
          channelKind = "urgent",
          fallbackSpeech = enSpoken
        )
      }
      "alert:sos" -> {
        val sev = ev.optJSONObject("event") ?: return false
        val sid = sev.optLong("id", 0L)
        val who = sev.optString("triggeredByName", sev.optString("fullName", "Family member"))
        val msg = sev.optString("message", "Emergency SOS Alert!")
        val locShared = sev.optBoolean("locationShared", false)
        val locAddr = sev.optString("locationAddress", "").trim()
        val hasCoords = locShared && sev.has("latitude") && !sev.isNull("latitude") && sev.has("longitude") && !sev.isNull("longitude")
        val lat = if (hasCoords) sev.optDouble("latitude", 0.0) else 0.0
        val lng = if (hasCoords) sev.optDouble("longitude", 0.0) else 0.0
        val coordsStr = if (hasCoords) String.format(Locale.US, "%.4f, %.4f", lat, lng) else ""
        val locNote = when {
          locAddr.isNotBlank() && hasCoords -> " · Live: $locAddr ($coordsStr)"
          hasCoords -> " · Live GPS: $coordsStr"
          else -> ""
        }
        val spoken = buildSosLocationSpeech(
          ReminderStorage.getLang(appCtx),
          who,
          locAddr,
          hasCoords,
          coordsStr,
          msg,
          isUpdate = false
        )
        val enFallback = buildSosLocationSpeech("en", who, locAddr, hasCoords, coordsStr, msg, isUpdate = false)
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(
          appCtx,
          "sos:$sid",
          "Emergency SOS · $who",
          "$msg$locNote",
          spoken,
          ev.toString(),
          forceSpeak = true,
          channelKind = "sos",
          fallbackSpeech = enFallback
        )
      }
      "alert:sos:location" -> {
        val sev = ev.optJSONObject("event") ?: return false
        val sid = sev.optLong("id", 0L)
        if (sid <= 0L) return false
        val who = sev.optString("triggeredByName", sev.optString("fullName", "Family member"))
        val locShared = sev.optBoolean("locationShared", false)
        val locAddr = sev.optString("locationAddress", "").trim()
        val hasCoords = locShared && sev.has("latitude") && !sev.isNull("latitude") && sev.has("longitude") && !sev.isNull("longitude")
        if (!hasCoords) return false
        val lat = sev.optDouble("latitude", 0.0)
        val lng = sev.optDouble("longitude", 0.0)
        val coordsStr = String.format(Locale.US, "%.4f, %.4f", lat, lng)
        val placeKey = if (locAddr.isNotBlank()) locAddr else coordsStr
        val spoken = buildSosLocationSpeech(
          ReminderStorage.getLang(appCtx),
          who,
          locAddr,
          hasCoords = true,
          coordsStr = coordsStr,
          msg = "",
          isUpdate = true
        )
        val enFallback = buildSosLocationSpeech("en", who, locAddr, hasCoords = true, coordsStr = coordsStr, msg = "", isUpdate = true)
        val body = if (locAddr.isNotBlank()) "Live near $locAddr ($coordsStr)" else "Live GPS: $coordsStr"
        ReminderNotifier.showAndSpeak(appCtx, "sosloc:$sid:$placeKey", "Live SOS Location · $who", body, spoken, ev.toString(), forceSpeak = true, channelKind = "urgent", fallbackSpeech = enFallback)
      }
      "alert:medicine:updated" -> {
        val occId = ev.optLong("occurrenceId", 0L)
        if (occId > 0L) ReminderNotifier.cancelNotification(appCtx, "med:$occId")
        BackgroundReminderModule.emitReminderEvent(ev.toString())
      }
      "alert:appointment:updated" -> {
        val apptId = ev.optLong("appointmentId", 0L)
        if (apptId > 0L) {
          ReminderNotifier.cancelNotification(appCtx, "appt:$apptId:DUE")
          ReminderNotifier.cancelNotification(appCtx, "appt:$apptId:UPCOMING")
        }
        BackgroundReminderModule.emitReminderEvent(ev.toString())
      }
      "alert:sos:updated" -> {
        val sev = ev.optJSONObject("event")
        val sid = sev?.optLong("id", 0L) ?: 0L
        if (sid > 0L) ReminderNotifier.cancelNotification(appCtx, "sos:$sid")
        BackgroundReminderModule.emitReminderEvent(ev.toString())
      }
      "alert:handled" -> {
        val alertId = ev.optLong("alertId", 0L)
        val occId = ev.optLong("occurrenceId", 0L)
        if (occId > 0L) ReminderNotifier.cancelNotification(appCtx, "med:$occId")
        val actorName = ev.optString("actorName", "Family member")
        val medName = ev.optString("medicineName", "Medicine")
        val seniorName = ev.optString("seniorName", "")
        val medStatus = ev.optString("medicineStatus", "CONFIRMED")
        val outcomeWord = when (medStatus) {
          "CONFIRMED" -> "confirmed taken"
          "UNCONFIRMED" -> "marked unconfirmed"
          else -> "marked for follow-up"
        }
        val seniorBit = if (seniorName.isNotBlank()) " for $seniorName" else ""
        val spoken = "Update from $actorName. $medName$seniorBit was $outcomeWord."
        val body = "$medName$seniorBit · $outcomeWord"
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(appCtx, "handled:$alertId:$medStatus", "Update · $actorName", body, spoken, ev.toString(), forceSpeak = true, channelKind = "urgent", fallbackSpeech = spoken)
      }
      "call:invite" -> {
        val call = ev.optJSONObject("call") ?: return false
        val callId = call.optLong("id", 0L)
        val callStatus = call.optString("status", "RINGING")
        if (callId <= 0L || callStatus != "RINGING") return false
        val callerName = call.optString("callerName", "Family member")
        val callType = call.optString("callType", "VIDEO")
        val kindLabel = if (callType == "VIDEO") "Video Call" else "Voice Call"
        val enSpoken = "Incoming $kindLabel from $callerName."
        val teKind = if (callType == "VIDEO") "వీడియో కాల్" else "వాయిస్ కాల్"
        val spoken = if (ReminderStorage.getLang(appCtx) == "te") "$callerName నుండి $teKind వస్తోంది." else enSpoken
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(
          appCtx,
          "call:$callId",
          "Incoming $kindLabel · $callerName",
          "$callerName is calling you on CareCircle",
          spoken,
          ev.toString(),
          forceSpeak = true,
          channelKind = "call",
          fallbackSpeech = enSpoken
        )
      }
      "call:status" -> {
        val call = ev.optJSONObject("call")
        val callId = call?.optLong("id", 0L) ?: 0L
        val callStatus = call?.optString("status", "") ?: ""
        if (callId > 0L && callStatus != "RINGING") {
          ReminderNotifier.cancelNotification(appCtx, "call:$callId")
          BackgroundReminderModule.emitReminderEvent(ev.toString())
        }
      }
      "chat:message" -> {
        val msg = ev.optJSONObject("message") ?: return false
        val msgId = msg.optLong("id", 0L)
        if (msgId <= 0L) return false
        val senderName = msg.optString("senderName", "Family member")
        val msgKind = msg.optString("kind", "TEXT")
        val rawBody = msg.optString("body", "").trim()
        val isSystemSummary = rawBody.startsWith("🩺 Alert Handled by") ||
          rawBody.startsWith("🩺 Appointment Alert") ||
          rawBody.startsWith("🕒 Upcoming Appointment") ||
          rawBody.startsWith("📅 Appointment Scheduled") ||
          rawBody.startsWith("💸 Care Expense Added") ||
          rawBody.startsWith("📎 Medical Document Shared")
        if (isSystemSummary) return false
        val preview = when (msgKind) {
          "IMAGE" -> "Sent a photo"
          "VIDEO" -> "Sent a video"
          "AUDIO" -> "Sent a voice message"
          "DOCUMENT" -> msg.optString("mediaName", "").ifBlank { "Sent a document" }
          else -> rawBody.ifBlank { "New message" }
        }
        val spoken = "$senderName says: $preview"
        hasUrgentAlert = true
        ReminderNotifier.showAndSpeak(
          appCtx,
          "chat:$msgId",
          "Message · $senderName",
          preview,
          spoken,
          ev.toString(),
          forceSpeak = false,
          channelKind = "message",
          fallbackSpeech = spoken
        )
      }
      "alert:voice_notice" -> {
        val noticeKind = ev.optString("noticeKind", "NOTICE")
        val eventIdVal = ev.optLong("eventId", System.currentTimeMillis())
        val taskIdVal = ev.optLong("taskId", 0L)
        val dedupeKey = if (noticeKind == "TASK_DUE" && taskIdVal > 0L) "task:$taskIdVal" else "notice:$noticeKind:$eventIdVal"
        val nTitle = ev.optString("title", "CareCircle Alert")
        val nBody = ev.optString("body", "")
        val spoken = ev.optString("spokenText", nTitle)
        val isSafetyOrTask = (noticeKind == "CHECKIN_OVERDUE" || noticeKind == "CHECKIN_DUE" || noticeKind == "TASK_DUE")
        if (isSafetyOrTask) hasUrgentAlert = true
        val shouldForceSpeak = (isSafetyOrTask || noticeKind == "TASK_ASSIGNED" || noticeKind == "APPOINTMENT_CREATED")
        ReminderNotifier.showAndSpeak(
          appCtx,
          dedupeKey,
          nTitle,
          nBody,
          spoken,
          ev.toString(),
          forceSpeak = shouldForceSpeak,
          channelKind = if (isSafetyOrTask) "urgent" else "message",
          fallbackSpeech = spoken
        )
      }
    }
    return hasUrgentAlert
  }

  private fun buildSosLocationSpeech(
    lang: String,
    who: String,
    locAddr: String,
    hasCoords: Boolean,
    coordsStr: String,
    msg: String,
    isUpdate: Boolean
  ): String {
    if (lang == "te") {
      if (isUpdate) {
        val place = when {
          locAddr.isNotBlank() -> locAddr
          coordsStr.isNotBlank() -> coordsStr
          else -> "కొత్త ప్రదేశం"
        }
        return "$who యొక్క లైవ్ లొకేషన్ అప్‌డేట్. ఇప్పుడు $place వద్ద ఉన్నారు."
      }
      if (locAddr.isNotBlank()) {
        return "$who నుండి ఎమర్జెన్సీ ఎస్ ఓ ఎస్ అలర్ట్! లైవ్ లొకేషన్ $locAddr వద్ద ఉంది. వెంటనే కేర్ సర్కిల్ లో సహాయం చేయండి. $msg"
      }
      if (hasCoords) {
        return "$who నుండి ఎమర్జెన్సీ ఎస్ ఓ ఎస్ అలర్ట్! రియల్ టైమ్ జీపీఎస్ లొకేషన్ షేర్ చేయబడింది. $msg"
      }
      return "$who నుండి ఎమర్జెన్సీ ఎస్ ఓ ఎస్ అలర్ట్! $msg"
    }

    if (isUpdate) {
      val place = when {
        locAddr.isNotBlank() -> locAddr
        coordsStr.isNotBlank() -> coordsStr
        else -> "new live location"
      }
      return "Live SOS location update for $who. Currently near $place."
    }
    if (locAddr.isNotBlank()) {
      return "Emergency SOS alert from $who! Live location near $locAddr. Please check CareCircle immediately. $msg"
    }
    if (hasCoords) {
      return "Emergency SOS alert from $who! Real-time GPS coordinates $coordsStr shared. $msg"
    }
    return "Emergency SOS from $who. $msg"
  }

  fun refreshUpcomingSchedules(context: Context, timeoutMs: Int = 7_000) {
    val appCtx = context.applicationContext
    lastUpcomingSyncMs = System.currentTimeMillis()
    val (_, raw) = fetchJson(appCtx, "/devices/reminders/upcoming", timeoutMs)
    if (raw.isNullOrBlank()) return
    ReminderStorage.setUpcomingJson(appCtx, raw)
    ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, raw)
  }
}
`;
}

function buildServiceKt(pkg) {
  return `package ${pkg}.reminders

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.TimeUnit

class BackgroundReminderService : Service() {
  companion object {
    private const val SERVICE_NOTIF_ID = 9042
    private const val MAX_BACKOFF_INTERVAL_MS = 30_000L
    private const val UPCOMING_SYNC_INTERVAL_MS = 45_000L

    @Volatile
    var isRunning: Boolean = false

    @Volatile
    var isWsConnected: Boolean = false

    fun ensureStarted(context: Context) {
      val appCtx = context.applicationContext
      if (!ReminderStorage.isEnabled(appCtx)) {
        stopServiceCleanly(appCtx)
        return
      }
      ReminderWatchdogScheduler.scheduleSoon(appCtx, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)
      ReminderJobService.scheduleSoon(appCtx, 25_000L)
      val intent = Intent(appCtx, BackgroundReminderService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          appCtx.startForegroundService(intent)
        } else {
          appCtx.startService(intent)
        }
      } catch (_: Throwable) {}
    }

    fun stopServiceCleanly(context: Context) {
      val appCtx = context.applicationContext
      ReminderWatchdogScheduler.cancel(appCtx)
      ReminderJobService.cancel(appCtx)
      try {
        appCtx.stopService(Intent(appCtx, BackgroundReminderService::class.java))
      } catch (_: Throwable) {}
    }
  }

  @Volatile
  private var active = false
  private var workerThread: Thread? = null
  @Volatile
  private var nextPollDelayMs = ReminderPoller.DEFAULT_POLL_INTERVAL_MS
  @Volatile
  private var failureStreak = 0
  private val wsExecutor = Executors.newSingleThreadExecutor()
  private val wsClient by lazy {
    OkHttpClient.Builder()
      .pingInterval(18, TimeUnit.SECONDS)
      .connectTimeout(8, TimeUnit.SECONDS)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }
  @Volatile
  private var activeWs: WebSocket? = null
  @Volatile
  private var activeWsTarget: String? = null
  @Volatile
  private var wsConnecting: Boolean = false
  @Volatile
  private var wsBackoffMs: Long = 2_000L
  @Volatile
  private var nextWsAttemptAtMs: Long = 0L
  private var sysReceiverRegistered = false

  private val sysStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val action = intent?.action ?: return
      if (action == Intent.ACTION_SCREEN_OFF) {
        ReminderStorage.setAppForeground(applicationContext, false)
        ReminderWatchdogScheduler.scheduleSoon(applicationContext, 15_000L)
      }
      if (
        action == Intent.ACTION_SCREEN_OFF ||
        action == Intent.ACTION_SCREEN_ON ||
        action == Intent.ACTION_USER_PRESENT ||
        action == ConnectivityManager.CONNECTIVITY_ACTION
      ) {
        nextWsAttemptAtMs = 0L
        ensureWebSocketConnected()
        wsExecutor.execute {
          if (ReminderStorage.isEnabled(applicationContext)) {
            ReminderPoller.pollDueEvents(applicationContext, timeoutMs = 4_500)
          }
        }
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    try {
      val filter = IntentFilter().apply {
        addAction(Intent.ACTION_SCREEN_OFF)
        addAction(Intent.ACTION_SCREEN_ON)
        addAction(Intent.ACTION_USER_PRESENT)
        @Suppress("DEPRECATION")
        addAction(ConnectivityManager.CONNECTIVITY_ACTION)
      }
      if (Build.VERSION.SDK_INT >= 33) {
        registerReceiver(sysStateReceiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        registerReceiver(sysStateReceiver, filter)
      }
      sysReceiverRegistered = true
    } catch (_: Throwable) {}
  }

  private fun buildDeviceWsUrl(apiBase: String, deviceToken: String): String? {
    val origin = apiBase.trim().replace(Regex("/api/v1/?$"), "").trimEnd('/')
    if (origin.isBlank() || deviceToken.isBlank()) return null
    val wsOrigin = when {
      origin.startsWith("https://", ignoreCase = true) -> "wss://" + origin.substring(8)
      origin.startsWith("http://", ignoreCase = true) -> "ws://" + origin.substring(7)
      else -> "wss://" + origin
    }
    return wsOrigin + "/ws?deviceToken=" + URLEncoder.encode(deviceToken, "UTF-8")
  }

  private fun ensureWebSocketConnected() {
    if (!active || !ReminderStorage.isEnabled(this)) {
      closeWebSocket()
      return
    }
    val base = ReminderStorage.getApiBase(this)
    val token = ReminderStorage.getDeviceToken(this)
    val targetUrl = buildDeviceWsUrl(base, token) ?: return
    val now = System.currentTimeMillis()
    if (activeWs != null && activeWsTarget == targetUrl) return
    if (wsConnecting) return
    if (now < nextWsAttemptAtMs) return

    if (activeWs != null && activeWsTarget != targetUrl) {
      closeWebSocket()
    }

    wsConnecting = true
    try {
      val req = Request.Builder().url(targetUrl).build()
      val ws = wsClient.newWebSocket(req, object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          wsConnecting = false
          activeWs = webSocket
          activeWsTarget = targetUrl
          isWsConnected = true
          wsBackoffMs = 2_000L
          ReminderStorage.touchServiceHeartbeat(applicationContext)
          wsExecutor.execute {
            if (ReminderStorage.isEnabled(applicationContext)) {
              ReminderPoller.pollDueEvents(applicationContext, timeoutMs = 5_000)
              ReminderPoller.refreshUpcomingSchedules(applicationContext, timeoutMs = 5_000)
            }
          }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
          val wl = try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CareCircle:WsFrame").apply {
              setReferenceCounted(false)
              acquire(22_000L)
            }
          } catch (_: Throwable) {
            null
          }
          wsExecutor.execute {
            var keepWakeLock = false
            try {
              ReminderPoller.lastPollSuccessMs = System.currentTimeMillis()
              ReminderStorage.touchServiceHeartbeat(applicationContext)
              val obj = JSONObject(text)
              val msgType = obj.optString("type", "")
              val evId = obj.optLong("eventId", 0L)
              if (evId > 0L) {
                ReminderStorage.setLastEventId(applicationContext, evId)
                ReminderPoller.ackEventPublic(applicationContext, evId)
              }
              val isUrgent = ReminderPoller.handleRealtimeEvent(applicationContext, obj)
              keepWakeLock = isUrgent || msgType == "call:invite" || msgType == "chat:message" || msgType.startsWith("alert:")
            } catch (_: Throwable) {
            } finally {
              try {
                if (wl != null && wl.isHeld && !keepWakeLock) {
                  wl.release()
                }
              } catch (_: Throwable) {}
            }
          }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
          if (activeWs === webSocket) {
            activeWs = null
            activeWsTarget = null
          }
          wsConnecting = false
          isWsConnected = false
          scheduleWsReconnect()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          if (activeWs === webSocket) {
            activeWs = null
            activeWsTarget = null
          }
          wsConnecting = false
          isWsConnected = false
          scheduleWsReconnect()
        }
      })
      activeWs = ws
      activeWsTarget = targetUrl
    } catch (_: Throwable) {
      wsConnecting = false
      isWsConnected = false
      scheduleWsReconnect()
    }
  }

  private fun scheduleWsReconnect() {
    nextWsAttemptAtMs = System.currentTimeMillis() + wsBackoffMs
    wsBackoffMs = (wsBackoffMs * 2L).coerceAtMost(15_000L)
  }

  private fun closeWebSocket() {
    try {
      activeWs?.close(1000, "Service stopped")
    } catch (_: Throwable) {}
    activeWs = null
    activeWsTarget = null
    wsConnecting = false
    isWsConnected = false
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!ReminderStorage.isEnabled(this)) {
      stopSelf()
      return START_NOT_STICKY
    }

    ReminderNotifier.ensureChannels(this)
    val notif = buildServiceNotification()
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(SERVICE_NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
      } else {
        startForeground(SERVICE_NOTIF_ID, notif)
      }
    } catch (_: Throwable) {
      isRunning = false
      ReminderWatchdogScheduler.scheduleSoon(this, 6_000L)
      ReminderJobService.scheduleSoon(this, 10_000L)
      stopSelf()
      return START_NOT_STICKY
    }
    isRunning = true
    ReminderStorage.touchServiceHeartbeat(this)
    ReminderWatchdogScheduler.scheduleSoon(this, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)
    ReminderJobService.scheduleSoon(this, 25_000L)
    ensureWebSocketConnected()

    if (!active) {
      active = true
      workerThread = Thread {
        while (active && ReminderStorage.isEnabled(this)) {
          val now = System.currentTimeMillis()
          ReminderStorage.touchServiceHeartbeat(this)
          ensureWebSocketConnected()
          var pollWl: PowerManager.WakeLock? = null
          try {
            pollWl = try {
              val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
              pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CareCircle:ServicePoll").apply {
                setReferenceCounted(false)
                acquire(6_500L)
              }
            } catch (_: Throwable) {
              null
            }
            val outcome = ReminderPoller.pollDueEvents(this)
            if (outcome.revoked) {
              active = false
              break
            }
            if (outcome.ok) {
              failureStreak = 0
              nextPollDelayMs = if (isWsConnected) 18_000L else outcome.suggestedPollMs
            } else {
              failureStreak = (failureStreak + 1).coerceAtMost(4)
              val backoff = (ReminderPoller.DEFAULT_POLL_INTERVAL_MS shl failureStreak.coerceAtMost(3)).coerceAtMost(MAX_BACKOFF_INTERVAL_MS)
              val jitter = ThreadLocalRandom.current().nextLong(200L, 1_500L)
              nextPollDelayMs = (backoff + jitter).coerceAtMost(MAX_BACKOFF_INTERVAL_MS)
            }
            if (now - ReminderPoller.lastUpcomingSyncMs >= UPCOMING_SYNC_INTERVAL_MS) {
              ReminderPoller.refreshUpcomingSchedules(this)
            }
          } catch (_: Throwable) {
            failureStreak = (failureStreak + 1).coerceAtMost(4)
            nextPollDelayMs = (ReminderPoller.DEFAULT_POLL_INTERVAL_MS shl failureStreak.coerceAtMost(3)).coerceAtMost(MAX_BACKOFF_INTERVAL_MS)
          } finally {
            try {
              if (pollWl != null && pollWl.isHeld) pollWl.release()
            } catch (_: Throwable) {}
          }
          try {
            Thread.sleep(nextPollDelayMs)
          } catch (_: InterruptedException) {
            break
          }
        }
        closeWebSocket()
        isRunning = false
        stopSelf()
      }.apply {
        name = "CareCircleBgReminderPoll"
        isDaemon = true
        start()
      }
    }

    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    ReminderStorage.setAppForeground(applicationContext, false)
    if (ReminderStorage.isEnabled(applicationContext)) {
      ReminderWatchdogScheduler.scheduleSoon(applicationContext, 900L)
      ReminderJobService.scheduleSoon(applicationContext, 3_000L)
      BackgroundReminderService.ensureStarted(applicationContext)
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    active = false
    isRunning = false
    closeWebSocket()
    workerThread?.interrupt()
    workerThread = null
    if (sysReceiverRegistered) {
      sysReceiverRegistered = false
      try {
        unregisterReceiver(sysStateReceiver)
      } catch (_: Throwable) {}
    }
    if (ReminderStorage.isEnabled(applicationContext)) {
      ReminderWatchdogScheduler.scheduleSoon(applicationContext, 1_500L)
      ReminderJobService.scheduleSoon(applicationContext, 3_500L)
    }
    super.onDestroy()
  }

  private fun buildServiceNotification(): Notification {
    val fam = ReminderStorage.getFamilyName(this)
    val subtitle = if (fam.isNotBlank()) {
      "Active for $fam · rings even while closed or signed out"
    } else {
      "SOS, call & medicine alerts active even when closed"
    }
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val pFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val pi = launchIntent?.let { PendingIntent.getActivity(this, SERVICE_NOTIF_ID, it, pFlags) }

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, ReminderNotifier.SERVICE_CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
    }
    val iconRes = applicationInfo.icon
    builder
      .setSmallIcon(if (iconRes != 0) iconRes else android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle("CareCircle Reminders")
      .setContentText(subtitle)
      .setOngoing(true)
    if (pi != null) builder.setContentIntent(pi)
    return builder.build()
  }
}
`;
}

function buildModuleKt(pkg) {
  return `package ${pkg}.reminders

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

class BackgroundReminderModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  companion object {
    @Volatile
    private var sharedContext: ReactApplicationContext? = null

    fun emitReminderEvent(payloadJson: String) {
      val ctx = sharedContext ?: return
      try {
        if (ctx.hasActiveReactInstance()) {
          val map = Arguments.createMap().apply {
            putString("payloadJson", payloadJson)
          }
          ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("ccBackgroundReminderEvent", map)
        }
      } catch (_: Throwable) {}
    }
  }

  private val relayReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val payload = intent?.getStringExtra("payloadJson") ?: return
      emitReminderEvent(payload)
    }
  }

  init {
    sharedContext = reactContext
    try {
      val filter = IntentFilter(reactContext.packageName + ".REMINDER_EVENT")
      if (Build.VERSION.SDK_INT >= 33) {
        reactContext.registerReceiver(relayReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        reactContext.registerReceiver(relayReceiver, filter)
      }
    } catch (_: Throwable) {}
  }

  override fun invalidate() {
    try {
      reactApplicationContext.unregisterReceiver(relayReceiver)
    } catch (_: Throwable) {}
    super.invalidate()
  }

  override fun getName(): String = "CareCircleReminders"

  @ReactMethod
  fun syncConfig(
    apiBase: String,
    deviceToken: String?,
    enabled: Boolean,
    ttsEnabled: Boolean,
    lang: String,
    familyName: String?,
    heartSafeMode: Boolean,
    soundVolume: Int
  ) {
    val appCtx = reactApplicationContext.applicationContext
    ReminderStorage.saveConfig(appCtx, apiBase, deviceToken, enabled, ttsEnabled, lang, familyName, heartSafeMode, soundVolume)
    if (ReminderStorage.isEnabled(appCtx)) {
      ReminderWatchdogScheduler.scheduleSoon(appCtx, 5_000L)
      ReminderJobService.scheduleSoon(appCtx, 15_000L)
      BackgroundReminderService.ensureStarted(appCtx)
      val cached = ReminderStorage.getUpcomingJson(appCtx)
      if (cached.isNotBlank()) {
        ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, cached)
      }
    } else {
      ReminderWatchdogScheduler.cancel(appCtx)
      ReminderJobService.cancel(appCtx)
      ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, "")
      BackgroundReminderService.stopServiceCleanly(appCtx)
    }
  }

  @ReactMethod
  fun syncUpcomingJson(upcomingJson: String) {
    val appCtx = reactApplicationContext.applicationContext
    ReminderStorage.setUpcomingJson(appCtx, upcomingJson)
    ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, upcomingJson)
  }

  @ReactMethod
  fun markDelivered(dedupeKey: String) {
    ReminderStorage.markDeliveredOnly(reactApplicationContext.applicationContext, dedupeKey)
  }

  @ReactMethod
  fun cancelReminderNotification(dedupeKey: String) {
    ReminderNotifier.cancelNotification(reactApplicationContext.applicationContext, dedupeKey)
  }

  @ReactMethod
  fun triggerClosedAppTest(promise: Promise) {
    val appCtx = reactApplicationContext.applicationContext
    try {
      val am = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val reqCode = 9099
      val dedupe = "sos:test-" + System.currentTimeMillis()
      val intent = Intent(appCtx, ReminderAlarmReceiver::class.java).apply {
        putExtra("isTest", true)
        putExtra("dedupeKey", dedupe)
        putExtra("title", "CareCircle Closed-App SOS Test")
        putExtra("body", "Closed-app SOS alarm and voice test succeeded!")
        putExtra("spokenText", "CareCircle test alert. Your phone rings loudly even when CareCircle is closed.")
        putExtra("channelKind", "sos")
        putExtra("forceSpeak", true)
      }
      val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val pi = PendingIntent.getBroadcast(appCtx, reqCode, intent, flags)
      val fireAt = System.currentTimeMillis() + 5_000L
      val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.canScheduleExactAlarms() else true
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        if (canExact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
      } else {
        am.setExact(AlarmManager.RTC_WAKEUP, fireAt, pi)
      }
      promise.resolve(true)
    } catch (t: Throwable) {
      promise.reject("TEST_ALARM_ERR", t.message)
    }
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    val appCtx = reactApplicationContext.applicationContext
    val am = appCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val pm = appCtx.getSystemService(Context.POWER_SERVICE) as PowerManager
    val exactAllowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) am.canScheduleExactAlarms() else true
    val batteryIgnored = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      pm.isIgnoringBatteryOptimizations(appCtx.packageName)
    } else true
    val notifsEnabled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      nm.areNotificationsEnabled()
    } else true
    val snap = ReminderStorage.getStatusSnapshot(appCtx)
    val map = Arguments.createMap().apply {
      putBoolean("supported", true)
      putBoolean("enabled", ReminderStorage.isEnabled(appCtx))
      putBoolean("hasToken", ReminderStorage.getDeviceToken(appCtx).isNotBlank())
      putString("apiBase", ReminderStorage.getApiBase(appCtx))
      putBoolean("exactAlarmAllowed", exactAllowed)
      putBoolean("batteryOptimizationIgnored", batteryIgnored)
      putBoolean("notificationsEnabled", notifsEnabled)
      val fullScreenAllowed = if (Build.VERSION.SDK_INT >= 34) {
        try { nm.canUseFullScreenIntent() } catch (_: Throwable) { true }
      } else true
      putBoolean("fullScreenIntentAllowed", fullScreenAllowed)
      putBoolean("wsConnected", BackgroundReminderService.isWsConnected)
      putDouble("lastEventId", ReminderStorage.getLastEventId(appCtx).toDouble())
      putBoolean("serviceRunning", BackgroundReminderService.isRunning || ReminderStorage.isServiceRecentlyAlive(appCtx))
      putDouble("lastPollAtMs", snap.optLong("lastPollAtMs", 0L).toDouble())
      putInt("lastPollCode", snap.optInt("lastPollCode", 0))
      putString("lastPollError", snap.optString("lastPollError", ""))
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun setAppForeground(isFg: Boolean) {
    ReminderStorage.setAppForeground(reactApplicationContext.applicationContext, isFg)
  }

  @ReactMethod
  fun consumePendingLaunchPayload(promise: Promise) {
    try {
      promise.resolve(ReminderStorage.consumePendingLaunchPayload(reactApplicationContext.applicationContext))
    } catch (_: Throwable) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun openExactAlarmSettings() {
    val appCtx = reactApplicationContext.applicationContext
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
          data = Uri.parse("package:" + appCtx.packageName)
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:" + appCtx.packageName)
        }
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      appCtx.startActivity(intent)
    } catch (_: Throwable) {
      openAppDetailsFallback(appCtx)
    }
  }

  @ReactMethod
  fun openBatterySettings() {
    val appCtx = reactApplicationContext.applicationContext
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
          data = Uri.parse("package:" + appCtx.packageName)
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:" + appCtx.packageName)
        }
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      appCtx.startActivity(intent)
    } catch (_: Throwable) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          val fallbackList = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          appCtx.startActivity(fallbackList)
          return
        }
      } catch (_: Throwable) {}
      openAppDetailsFallback(appCtx)
    }
  }

  @ReactMethod
  fun openFullScreenIntentSettings() {
    val appCtx = reactApplicationContext.applicationContext
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
          data = Uri.parse("package:" + appCtx.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        appCtx.startActivity(intent)
        return
      }
    } catch (_: Throwable) {}
    openAppNotificationSettings()
  }

  @ReactMethod
  fun openAppNotificationSettings() {
    val appCtx = reactApplicationContext.applicationContext
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, appCtx.packageName)
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:" + appCtx.packageName)
        }
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      appCtx.startActivity(intent)
    } catch (_: Throwable) {
      openAppDetailsFallback(appCtx)
    }
  }

  @ReactMethod
  fun openAutostartSettings() {
    val appCtx = reactApplicationContext.applicationContext
    val candidates = listOf(
      ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
      ComponentName("com.letv.android.letvsafe", "com.letv.android.letvsafe.AutobootManageActivity"),
      ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
      ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
      ComponentName("com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"),
      ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
      ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
      ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
      ComponentName("com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"),
      ComponentName("com.asus.mobilemanager", "com.asus.mobilemanager.entry.FunctionActivity")
    )
    for (comp in candidates) {
      try {
        val intent = Intent().apply {
          component = comp
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val list = appCtx.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
        if (list.isNotEmpty()) {
          appCtx.startActivity(intent)
          return
        }
      } catch (_: Throwable) {}
    }
    openAppDetailsFallback(appCtx)
  }

  private fun openAppDetailsFallback(appCtx: Context) {
    try {
      val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:" + appCtx.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      appCtx.startActivity(fallback)
    } catch (_: Throwable) {}
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}
}
`;
}

function buildPackageKt(pkg) {
  return `package ${pkg}.reminders

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class BackgroundReminderPackage : ReactPackage {
  companion object {
    @Volatile
    private var lifecycleRegistered = false
  }

  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    if (!lifecycleRegistered) {
      lifecycleRegistered = true
      val app = reactContext.applicationContext as? Application
      app?.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            try {
              activity.setShowWhenLocked(true)
              activity.setTurnScreenOn(true)
            } catch (_: Throwable) {}
          }
          val extra = activity.intent?.getStringExtra("ccPayloadJson")
          if (!extra.isNullOrBlank()) {
            activity.intent?.removeExtra("ccPayloadJson")
            ReminderStorage.setPendingLaunchPayload(activity.applicationContext, extra)
            BackgroundReminderModule.emitReminderEvent(extra)
          }
        }

        override fun onActivityStarted(activity: Activity) {}

        override fun onActivityResumed(activity: Activity) {
          ReminderStorage.setAppForeground(activity.applicationContext, true)
          val extra = activity.intent?.getStringExtra("ccPayloadJson")
          if (!extra.isNullOrBlank()) {
            activity.intent?.removeExtra("ccPayloadJson")
            ReminderStorage.setPendingLaunchPayload(activity.applicationContext, extra)
            BackgroundReminderModule.emitReminderEvent(extra)
          }
        }

        override fun onActivityPaused(activity: Activity) {
          ReminderStorage.setAppForeground(activity.applicationContext, false)
        }

        override fun onActivityStopped(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {
          ReminderStorage.setAppForeground(activity.applicationContext, false)
        }
      })
    }
    return listOf(BackgroundReminderModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;
}

function withReminderManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const pkg = cfg.android?.package || 'com.carecircle.app';
    for (const perm of [
      'android.permission.RECEIVE_BOOT_COMPLETED',
      'android.permission.WAKE_LOCK',
      'android.permission.VIBRATE',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING',
      'android.permission.SCHEDULE_EXACT_ALARM',
      'android.permission.USE_FULL_SCREEN_INTENT',
      'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    ]) {
      AndroidConfig.Permissions.addPermission(cfg.modResults, perm);
    }

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    for (const act of app.activity || []) {
      const name = String(act.$?.['android:name'] || '');
      if (name === '.MainActivity' || name.endsWith('.MainActivity')) {
        act.$['android:showWhenLocked'] = 'true';
        act.$['android:turnScreenOn'] = 'true';
      }
    }

    const serviceName = `${pkg}.reminders.BackgroundReminderService`;
    const jobServiceName = `${pkg}.reminders.ReminderJobService`;
    const alarmReceiverName = `${pkg}.reminders.ReminderAlarmReceiver`;
    const watchdogReceiverName = `${pkg}.reminders.ReminderWatchdogReceiver`;
    const bootReceiverName = `${pkg}.reminders.ReminderBootReceiver`;

    app.service = (app.service || []).filter(
      (s) => s.$?.['android:name'] !== serviceName && s.$?.['android:name'] !== jobServiceName,
    );
    app.service.push(
      {
        $: {
          'android:name': serviceName,
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:stopWithTask': 'false',
          'android:process': ':reminders',
          'android:foregroundServiceType': 'remoteMessaging',
        },
      },
      {
        $: {
          'android:name': jobServiceName,
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:permission': 'android.permission.BIND_JOB_SERVICE',
          'android:process': ':reminders',
        },
      },
    );

    app.receiver = (app.receiver || []).filter(
      (r) =>
        r.$?.['android:name'] !== alarmReceiverName &&
        r.$?.['android:name'] !== watchdogReceiverName &&
        r.$?.['android:name'] !== bootReceiverName,
    );
    app.receiver.push(
      {
        $: {
          'android:name': alarmReceiverName,
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:process': ':reminders',
        },
      },
      {
        $: {
          'android:name': watchdogReceiverName,
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:process': ':reminders',
        },
      },
      {
        $: {
          'android:name': bootReceiverName,
          'android:enabled': 'true',
          'android:exported': 'true',
          'android:process': ':reminders',
        },
        'intent-filter': [
          {
            action: [
              { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
              { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
            ],
          },
        ],
      },
    );

    return cfg;
  });
}

function withReminderFiles(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const pkg = cfg.android?.package || 'com.carecircle.app';
      const pkgPath = pkg.replace(/\./g, '/');
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'java', pkgPath, 'reminders');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ReminderStorage.kt'), buildReminderStorageKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderNotifier.kt'), buildReminderNotifierKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderWatchdogScheduler.kt'), buildWatchdogSchedulerKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderWatchdogReceiver.kt'), buildWatchdogReceiverKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderJobService.kt'), buildJobServiceKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderPoller.kt'), buildPollerKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderAlarmScheduler.kt'), buildAlarmSchedulerKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderAlarmReceiver.kt'), buildAlarmReceiverKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'ReminderBootReceiver.kt'), buildBootReceiverKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'BackgroundReminderService.kt'), buildServiceKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'BackgroundReminderModule.kt'), buildModuleKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'BackgroundReminderPackage.kt'), buildPackageKt(pkg), 'utf8');

      // Copy bundled siren & ringtone WAVs into Android res/raw so OS alarm channels sound even when React JS is killed.
      const rawDir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'raw');
      fs.mkdirSync(rawDir, { recursive: true });
      const soundCopies = [
        ['sos.wav', 'cc_sos_alarm.wav'],
        ['call.wav', 'cc_call_ring.wav'],
        ['alert.wav', 'cc_alert_tone.wav'],
        ['message.wav', 'cc_msg_tone.wav'],
      ];
      for (const [srcFile, destFile] of soundCopies) {
        const srcPath = path.join(cfg.modRequest.projectRoot, 'assets', 'sounds', srcFile);
        if (fs.existsSync(srcPath)) {
          fs.copyFileSync(srcPath, path.join(rawDir, destFile));
        }
      }
      return cfg;
    },
  ]);
}

function withReminderMainApplication(config) {
  return withMainApplication(config, (cfg) => {
    const pkg = cfg.android?.package || 'com.carecircle.app';
    let src = cfg.modResults.contents;
    const isKotlin = cfg.modResults.language === 'kt';
    const importLine = isKotlin
      ? `import ${pkg}.reminders.BackgroundReminderPackage`
      : `import ${pkg}.reminders.BackgroundReminderPackage;`;

    if (!src.includes('BackgroundReminderPackage')) {
      src = src.replace(/^(package [^\r\n]+[\r\n]+)/m, `$1\n${importLine}\n`);
      if (isKotlin) {
        if (src.includes('PackageList(this).packages.apply')) {
          src = src.replace(
            /(PackageList\(this\)\.packages\.apply\s*\{)/,
            `$1\n              add(BackgroundReminderPackage())`,
          );
        } else {
          src = src.replace(
            /(val packages\s*=\s*PackageList\(this\)\.packages[^\r\n]*)/,
            `$1\n      packages.add(BackgroundReminderPackage())`,
          );
        }
      } else {
        src = src.replace(
          /(List<ReactPackage> packages\s*=\s*new PackageList\(this\)\.getPackages\(\);)/,
          `$1\n      packages.add(new BackgroundReminderPackage());`,
        );
      }
      cfg.modResults.contents = src;
    }
    return cfg;
  });
}

module.exports = function withBackgroundReminders(config) {
  config = withReminderManifest(config);
  config = withReminderFiles(config);
  config = withReminderMainApplication(config);
  return config;
};
