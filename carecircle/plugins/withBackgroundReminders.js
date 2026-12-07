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

object ReminderStorage {
  const val PREFS_NAME = "cc_bg_reminders"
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
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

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
    val p = prefs(context)
    val prevToken = (p.getString(KEY_DEVICE_TOKEN, "") ?: "").trim()
    val nextToken = (deviceToken ?: "").trim()
    val tokenChanged = nextToken.isNotBlank() && nextToken != prevToken
    val editor = p.edit()
      .putString(KEY_API_BASE, apiBase.trim().trimEnd('/'))
      .putString(KEY_DEVICE_TOKEN, nextToken)
      .putBoolean(KEY_ENABLED, enabled)
      .putBoolean(KEY_TTS_ENABLED, ttsEnabled)
      .putString(KEY_LANG, if (lang == "te") "te" else "en")
      .putString(KEY_FAMILY_NAME, familyName ?: "")
      .putBoolean(KEY_HEART_SAFE, heartSafeMode)
      .putInt(KEY_SOUND_VOLUME, safeVol)
    if (tokenChanged) {
      // Clear stale cursor & dedupe cache when paired account/token rotates so new SOS alerts never skip.
      editor.putLong(KEY_LAST_EVENT_ID, 0L)
      editor.putString(KEY_DELIVERED, "[]")
    }
    editor.apply()
  }

  fun saveSoundSettings(context: Context, heartSafeMode: Boolean, soundVolume: Int) {
    prefs(context).edit()
      .putBoolean(KEY_HEART_SAFE, heartSafeMode)
      .putInt(KEY_SOUND_VOLUME, soundVolume.coerceIn(0, 100))
      .apply()
  }

  fun isEnabled(context: Context): Boolean {
    val p = prefs(context)
    return p.getBoolean(KEY_ENABLED, false) && !p.getString(KEY_DEVICE_TOKEN, "").isNullOrBlank() && !p.getString(KEY_API_BASE, "").isNullOrBlank()
  }

  fun disableOnRevoke(context: Context) {
    prefs(context).edit()
      .putBoolean(KEY_ENABLED, false)
      .putString(KEY_DEVICE_TOKEN, "")
      .apply()
  }

  fun getApiBase(context: Context): String = prefs(context).getString(KEY_API_BASE, "") ?: ""
  fun getDeviceToken(context: Context): String = prefs(context).getString(KEY_DEVICE_TOKEN, "") ?: ""
  fun isTtsEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_TTS_ENABLED, true)
  fun getLang(context: Context): String = prefs(context).getString(KEY_LANG, "en") ?: "en"
  fun getFamilyName(context: Context): String = prefs(context).getString(KEY_FAMILY_NAME, "") ?: ""
  fun isHeartSafeMode(context: Context): Boolean = prefs(context).getBoolean(KEY_HEART_SAFE, false)
  fun getSoundVolume(context: Context): Int = prefs(context).getInt(KEY_SOUND_VOLUME, 100).coerceIn(0, 100)
  fun isVibrateOnly(context: Context): Boolean = getSoundVolume(context) <= 0

  fun getLastEventId(context: Context): Long = prefs(context).getLong(KEY_LAST_EVENT_ID, 0L)
  fun setLastEventId(context: Context, eventId: Long, force: Boolean = false) {
    if (force || eventId > getLastEventId(context)) {
      prefs(context).edit().putLong(KEY_LAST_EVENT_ID, eventId).apply()
    }
  }

  fun getUpcomingJson(context: Context): String = prefs(context).getString(KEY_UPCOMING_JSON, "") ?: ""
  fun setUpcomingJson(context: Context, raw: String) {
    prefs(context).edit().putString(KEY_UPCOMING_JSON, raw).apply()
  }

  fun getAlarmCodes(context: Context): List<Int> {
    val raw = prefs(context).getString(KEY_ALARM_CODES, "[]") ?: "[]"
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
    prefs(context).edit().putString(KEY_ALARM_CODES, arr.toString()).apply()
  }

  fun markDeliveredIfNew(context: Context, key: String): Boolean {
    if (key.isBlank()) return true
    synchronized(lock) {
      val p = prefs(context)
      val raw = p.getString(KEY_DELIVERED, "[]") ?: "[]"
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
      p.edit().putString(KEY_DELIVERED, out.toString()).apply()
      return true
    }
  }

  fun markDeliveredOnly(context: Context, key: String) {
    markDeliveredIfNew(context, key)
  }
}
`;
}

function buildReminderNotifierKt(pkg) {
  return `package ${pkg}.reminders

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
import java.util.Locale

object ReminderNotifier {
  const val SOS_CHANNEL_ID = "cc_reminders_sos_alarm_v2"
  const val URGENT_CHANNEL_ID = "cc_reminders_urgent_v2"
  const val MESSAGE_CHANNEL_ID = "cc_reminders_messages_v2"
  const val VIBRATE_CHANNEL_ID = "cc_reminders_vibrate_v2"
  const val CALL_CHANNEL_ID = "cc_reminders_calls_v2"
  const val SERVICE_CHANNEL_ID = "cc_reminders_service"
  private val mainHandler = Handler(Looper.getMainLooper())
  private var ttsEngine: TextToSpeech? = null
  private var ttsReady = false
  private var pendingSpeechText: String? = null
  private var pendingSpeechLang: String = "en"
  private var pendingSpeechVol: Float = 1.0f
  private var pendingUseAlarmStream: Boolean = false
  private var alarmPlayer: MediaPlayer? = null
  private var alarmStopRunnable: Runnable? = null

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
      val soundUri = rawSoundUri(context, "cc_alert_tone", RingtoneManager.TYPE_ALARM)
      val audioAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      val urgent = NotificationChannel(
        URGENT_CHANNEL_ID,
        "CareCircle Urgent Medicine & Doctor Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Urgent voice & sound alerts for scheduled medicines, appointments, and check-ins"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 450L, 250L, 450L)
        setSound(soundUri, audioAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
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
        description = "Incoming audio & video call ring alerts when app is closed or logged out"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 500L, 250L, 500L)
        setSound(ringUri, ringAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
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
        description = "Family chat notifications even when CareCircle is closed or signed out"
        enableVibration(true)
        vibrationPattern = longArrayOf(0L, 220L, 120L, 220L)
        setSound(msgUri, msgAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      nm.createNotificationChannel(msgChannel)
    }
  }

  fun notificationIdFor(dedupeKey: String): Int {
    return (dedupeKey.hashCode() and 0x0fffffff) + 2000
  }

  fun showAndSpeak(
    context: Context,
    dedupeKey: String,
    title: String,
    body: String,
    spokenText: String,
    payloadJson: String?,
    forceSpeak: Boolean = false,
    channelKind: String = "urgent"
  ) {
    val appCtx = context.applicationContext
    if (!ReminderStorage.markDeliveredIfNew(appCtx, dedupeKey)) return

    ensureChannels(appCtx)
    val vibrateOnly = ReminderStorage.isVibrateOnly(appCtx)
    val volPct = ReminderStorage.getSoundVolume(appCtx)
    val heartSafe = ReminderStorage.isHeartSafeMode(appCtx)
    val scale = ((volPct / 100.0f) * if (heartSafe) 0.72f else 1.0f).coerceIn(0.05f, 1.0f)

    if (channelKind == "sos" || channelKind == "call" || channelKind == "urgent") {
      acquireBriefWakeLock(appCtx)
    }

    postNotification(appCtx, dedupeKey, title, body, vibrateOnly, channelKind)
    pulseVibrate(appCtx, gentle = vibrateOnly)

    if (!payloadJson.isNullOrBlank()) {
      BackgroundReminderModule.emitReminderEvent(payloadJson)
    }

    if (!vibrateOnly) {
      val audioVol = if (channelKind == "sos" || channelKind == "call") {
        (scale * 0.65f).coerceIn(0.12f, 0.9f)
      } else {
        (scale * 0.85f).coerceIn(0.15f, 1.0f)
      }
      startUrgentAlarmAudio(appCtx, channelKind, audioVol)
    }

    if (!vibrateOnly && (forceSpeak || ReminderStorage.isTtsEnabled(appCtx)) && spokenText.isNotBlank()) {
      acquireBriefWakeLock(appCtx)
      val useAlarmStream = (channelKind == "sos" || channelKind == "urgent")
      speakAloud(appCtx, spokenText, ReminderStorage.getLang(appCtx), scale, useAlarmStream)
    }
  }

  fun cancelNotification(context: Context, dedupeKey: String) {
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(notificationIdFor(dedupeKey))
    } catch (_: Throwable) {}
    if (dedupeKey.startsWith("sos:") || dedupeKey.startsWith("call:")) {
      stopUrgentAlarmAudio()
    }
  }

  private fun stopUrgentAlarmAudio() {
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

      val uri = when (channelKind) {
        "call" -> rawSoundUri(context, "cc_call_ring", RingtoneManager.TYPE_RINGTONE)
        "message" -> rawSoundUri(context, "cc_msg_tone", RingtoneManager.TYPE_NOTIFICATION)
        "urgent" -> rawSoundUri(context, "cc_alert_tone", RingtoneManager.TYPE_ALARM)
        else -> rawSoundUri(context, "cc_sos_alarm", RingtoneManager.TYPE_ALARM)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      } ?: return@post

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
          "call" -> 20_000L
          "sos" -> 15_000L
          else -> 6_000L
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
    channelKind: String
  ) {
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra("ccNotifKey", dedupeKey)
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
        else -> rawSoundUri(context, "cc_alert_tone", RingtoneManager.TYPE_ALARM)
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

      if (pi != null) builder.setContentIntent(pi)
      val notif = builder.build()
      if (!vibrateOnly && channelKind == "sos") {
        // Repeat the channel's alarm WAV at Android OS level until the user opens or dismisses the alert.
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

  private fun acquireBriefWakeLock(context: Context) {
    try {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CareCircle:ReminderVoice")
      wl.acquire(14_000L)
    } catch (_: Throwable) {}
  }

  private fun speakAloud(
    context: Context,
    text: String,
    lang: String,
    volumeScale: Float = 1.0f,
    useAlarmStream: Boolean = false
  ) {
    mainHandler.post {
      pendingSpeechText = text
      pendingSpeechLang = lang
      pendingSpeechVol = volumeScale
      pendingUseAlarmStream = useAlarmStream
      val existing = ttsEngine
      if (existing != null && ttsReady) {
        speakNow(existing, text, lang, volumeScale, useAlarmStream)
        return@post
      }
      if (existing == null) {
        ttsEngine = TextToSpeech(context.applicationContext) { status ->
          if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            val pText = pendingSpeechText
            val pLang = pendingSpeechLang
            val pVol = pendingSpeechVol
            val pAlarm = pendingUseAlarmStream
            if (!pText.isNullOrBlank()) {
              ttsEngine?.let { speakNow(it, pText, pLang, pVol, pAlarm) }
            }
          }
        }
      }
    }
  }

  private fun speakNow(
    engine: TextToSpeech,
    text: String,
    lang: String,
    volumeScale: Float = 1.0f,
    useAlarmStream: Boolean = false
  ) {
    try {
      val locale = if (lang == "te") Locale("te", "IN") else Locale("en", "IN")
      engine.language = locale
      engine.setSpeechRate(0.94f)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
        val params = Bundle().apply {
          putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volumeScale.coerceIn(0.05f, 1.0f))
          if (useAlarmStream) {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM)
          }
        }
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "cc-rem-" + System.currentTimeMillis())
      } else {
        @Suppress("DEPRECATION")
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null)
      }
    } catch (_: Throwable) {}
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

    // Clear previously scheduled alarms before applying updated 24h schedule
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
        if (triggerAt <= nowMs - 15_000L) continue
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
          if (payloadObj != null) putExtra("payloadJson", payloadObj.toString())
        }
        val pi = PendingIntent.getBroadcast(appCtx, reqCode, intent, pendingFlags(PendingIntent.FLAG_UPDATE_CURRENT))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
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
    if (!ReminderStorage.isEnabled(appCtx)) return
    val dedupeKey = intent.getStringExtra("dedupeKey") ?: return
    val title = intent.getStringExtra("title") ?: "CareCircle Reminder"
    val body = intent.getStringExtra("body") ?: ""
    val spoken = intent.getStringExtra("spokenText") ?: body
    val payloadJson = intent.getStringExtra("payloadJson")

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
          forceSpeak = ReminderStorage.isTtsEnabled(appCtx),
          channelKind = "urgent"
        )
        // Hold brief goAsync window so cold TextToSpeech + WAV playback do not freeze on a killed app.
        try {
          Thread.sleep(3_200L)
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
import java.util.concurrent.Executors

class ReminderWatchdogReceiver : BroadcastReceiver() {
  companion object {
    private val executor = Executors.newSingleThreadExecutor()
  }

  override fun onReceive(context: Context, intent: Intent?) {
    val appCtx = context.applicationContext
    if (!ReminderStorage.isEnabled(appCtx)) {
      ReminderWatchdogScheduler.cancel(appCtx)
      return
    }
    ReminderWatchdogScheduler.scheduleSoon(appCtx, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)

    val pending = goAsync()
    val startedAt = System.currentTimeMillis()
    executor.execute {
      try {
        val now = System.currentTimeMillis()
        if (!BackgroundReminderService.isRunning || (now - ReminderPoller.lastPollSuccessMs) > 12_000L) {
          val outcome = ReminderPoller.pollDueEvents(appCtx, timeoutMs = 4_500)
          if (now - ReminderPoller.lastUpcomingSyncMs >= 90_000L && ReminderStorage.isEnabled(appCtx)) {
            ReminderPoller.refreshUpcomingSchedules(appCtx, timeoutMs = 4_000)
          }
          if (!BackgroundReminderService.isRunning && ReminderStorage.isEnabled(appCtx)) {
            BackgroundReminderService.ensureStarted(appCtx)
          }
          if (outcome.hasUrgentAlert) {
            val elapsed = System.currentTimeMillis() - startedAt
            val holdMs = (6_500L - elapsed).coerceIn(0L, 2_800L)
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
          pending.finish()
        } catch (_: Throwable) {}
      }
    }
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

  private fun fetchJson(context: Context, path: String, timeoutMs: Int = 7_000): Pair<Int, String?> {
    val appCtx = context.applicationContext
    val base = ReminderStorage.getApiBase(appCtx)
    val token = ReminderStorage.getDeviceToken(appCtx)
    if (base.isBlank() || token.isBlank()) return Pair(0, null)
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
        ReminderStorage.disableOnRevoke(appCtx)
        ReminderWatchdogScheduler.cancel(appCtx)
        return Pair(code, null)
      }
      if (code !in 200..299) return Pair(code, null)
      val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
      Pair(code, body)
    } catch (_: Throwable) {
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
      return PollOutcome(ok = false, suggestedPollMs = DEFAULT_POLL_INTERVAL_MS, revoked = true)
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
      val type = ev.optString("type", "")
      when (type) {
        "alert:medicine" -> {
          val rem = ev.optJSONObject("reminder") ?: continue
          val occId = rem.optLong("occurrenceId", 0L)
          if (occId <= 0L) continue
          val medName = rem.optString("medicineName", "Medicine")
          val dosage = rem.optString("dosage", "")
          val timeLabel = rem.optString("timeLabel", "")
          val senior = rem.optString("seniorName", "")
          val seniorPart = if (senior.isNotBlank()) " for $senior" else ""
          val dosagePart = if (dosage.isNotBlank()) ", $dosage" else ""
          val spoken = "Medicine reminder$seniorPart. Time for $medName$dosagePart."
          val body = listOf(dosage, timeLabel, senior).filter { it.isNotBlank() }.joinToString(" · ")
          hasUrgentAlert = true
          ReminderNotifier.showAndSpeak(appCtx, "med:$occId", "Medicine Time · $medName", body, spoken, ev.toString())
        }
        "alert:appointment" -> {
          val appt = ev.optJSONObject("appointment") ?: continue
          val apptId = appt.optLong("appointmentId", 0L)
          val kind = appt.optString("remindKind", "DUE")
          val docName = appt.optString("doctorName", "Doctor")
          val timeLabel = appt.optString("timeLabel", "")
          val hospital = appt.optString("hospital", "")
          val reason = appt.optString("reason", "")
          val spoken = if (kind == "UPCOMING") {
            "Upcoming appointment reminder with $docName at $timeLabel. $reason"
          } else {
            "Appointment alert for $timeLabel with $docName. Please call the doctor now. $reason"
          }
          val body = listOf(timeLabel, hospital, reason).filter { it.isNotBlank() }.joinToString(" · ")
          hasUrgentAlert = true
          ReminderNotifier.showAndSpeak(appCtx, "appt:$apptId:$kind", "Doctor Appointment · $docName", body, spoken, ev.toString())
        }
        "alert:sos" -> {
          val sev = ev.optJSONObject("event") ?: continue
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
          hasUrgentAlert = true
          ReminderNotifier.showAndSpeak(
            appCtx,
            "sos:$sid",
            "Emergency SOS · $who",
            "$msg$locNote",
            spoken,
            ev.toString(),
            forceSpeak = true,
            channelKind = "sos"
          )
        }
        "alert:sos:location" -> {
          val sev = ev.optJSONObject("event") ?: continue
          val sid = sev.optLong("id", 0L)
          if (sid <= 0L) continue
          val who = sev.optString("triggeredByName", sev.optString("fullName", "Family member"))
          val locShared = sev.optBoolean("locationShared", false)
          val locAddr = sev.optString("locationAddress", "").trim()
          val hasCoords = locShared && sev.has("latitude") && !sev.isNull("latitude") && sev.has("longitude") && !sev.isNull("longitude")
          if (!hasCoords) continue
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
          val body = if (locAddr.isNotBlank()) "Live near $locAddr ($coordsStr)" else "Live GPS: $coordsStr"
          ReminderNotifier.showAndSpeak(appCtx, "sosloc:$sid:$placeKey", "Live SOS Location · $who", body, spoken, ev.toString(), forceSpeak = true)
        }
        "alert:medicine:updated" -> {
          val occId = ev.optLong("occurrenceId", 0L)
          if (occId > 0L) ReminderNotifier.cancelNotification(appCtx, "med:$occId")
        }
        "alert:appointment:updated" -> {
          val apptId = ev.optLong("appointmentId", 0L)
          if (apptId > 0L) {
            ReminderNotifier.cancelNotification(appCtx, "appt:$apptId:DUE")
            ReminderNotifier.cancelNotification(appCtx, "appt:$apptId:UPCOMING")
          }
        }
        "alert:sos:updated" -> {
          val sev = ev.optJSONObject("event")
          val sid = sev?.optLong("id", 0L) ?: 0L
          if (sid > 0L) ReminderNotifier.cancelNotification(appCtx, "sos:$sid")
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
          ReminderNotifier.showAndSpeak(appCtx, "handled:$alertId:$medStatus", "Update · $actorName", body, spoken, ev.toString())
        }
        "call:invite" -> {
          val call = ev.optJSONObject("call") ?: continue
          val callId = call.optLong("id", 0L)
          val callStatus = call.optString("status", "RINGING")
          if (callId <= 0L || callStatus != "RINGING") continue
          val callerName = call.optString("callerName", "Family member")
          val callType = call.optString("callType", "VIDEO")
          val kindLabel = if (callType == "VIDEO") "Video Call" else "Voice Call"
          val spoken = "Incoming $kindLabel from $callerName."
          hasUrgentAlert = true
          ReminderNotifier.showAndSpeak(
            appCtx,
            "call:$callId",
            "Incoming $kindLabel · $callerName",
            "$callerName is calling you on CareCircle",
            spoken,
            ev.toString(),
            forceSpeak = true,
            channelKind = "call"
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
          val msg = ev.optJSONObject("message") ?: continue
          val msgId = msg.optLong("id", 0L)
          if (msgId <= 0L) continue
          val senderName = msg.optString("senderName", "Family member")
          val msgKind = msg.optString("kind", "TEXT")
          val rawBody = msg.optString("body", "").trim()
          val isSystemSummary = rawBody.startsWith("🩺 Alert Handled by") ||
            rawBody.startsWith("🩺 Appointment Alert") ||
            rawBody.startsWith("🕒 Upcoming Appointment") ||
            rawBody.startsWith("📅 Appointment Scheduled") ||
            rawBody.startsWith("💸 Care Expense Added") ||
            rawBody.startsWith("📎 Medical Document Shared")
          if (isSystemSummary) continue
          val preview = when (msgKind) {
            "IMAGE" -> "Sent a photo"
            "VIDEO" -> "Sent a video"
            "AUDIO" -> "Sent a voice message"
            "DOCUMENT" -> msg.optString("mediaName", "").ifBlank { "Sent a document" }
            else -> rawBody.ifBlank { "New message" }
          }
          val spoken = "$senderName says: $preview"
          ReminderNotifier.showAndSpeak(
            appCtx,
            "chat:$msgId",
            "Message · $senderName",
            preview,
            spoken,
            ev.toString(),
            forceSpeak = false,
            channelKind = "message"
          )
        }
        "alert:voice_notice" -> {
          val noticeKind = ev.optString("noticeKind", "NOTICE")
          val eventIdVal = ev.optLong("eventId", System.currentTimeMillis())
          val nTitle = ev.optString("title", "CareCircle Alert")
          val nBody = ev.optString("body", "")
          val spoken = ev.optString("spokenText", nTitle)
          val isSafetyOrTask = (noticeKind == "CHECKIN_OVERDUE" || noticeKind == "TASK_DUE")
          if (isSafetyOrTask) hasUrgentAlert = true
          ReminderNotifier.showAndSpeak(
            appCtx,
            "notice:$noticeKind:$eventIdVal",
            nTitle,
            nBody,
            spoken,
            ev.toString(),
            forceSpeak = (noticeKind == "CHECKIN_OVERDUE")
          )
        }
      }
    }
    return PollOutcome(ok = true, suggestedPollMs = serverPollMs, revoked = false, hasUrgentAlert = hasUrgentAlert)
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
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import java.util.concurrent.ThreadLocalRandom

class BackgroundReminderService : Service() {
  companion object {
    private const val SERVICE_NOTIF_ID = 9042
    private const val MAX_BACKOFF_INTERVAL_MS = 30_000L
    private const val UPCOMING_SYNC_INTERVAL_MS = 90_000L

    @Volatile
    var isRunning: Boolean = false

    fun ensureStarted(context: Context) {
      val appCtx = context.applicationContext
      if (!ReminderStorage.isEnabled(appCtx)) {
        stopServiceCleanly(appCtx)
        return
      }
      ReminderWatchdogScheduler.scheduleSoon(appCtx, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)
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

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!ReminderStorage.isEnabled(this)) {
      stopSelf()
      return START_NOT_STICKY
    }

    ReminderNotifier.ensureChannels(this)
    val notif = buildServiceNotification()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(SERVICE_NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(SERVICE_NOTIF_ID, notif)
      }
    } catch (_: Throwable) {
      isRunning = false
      ReminderWatchdogScheduler.scheduleSoon(this, 6_000L)
      stopSelf()
      return START_NOT_STICKY
    }
    isRunning = true
    ReminderWatchdogScheduler.scheduleSoon(this, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)

    if (!active) {
      active = true
      workerThread = Thread {
        while (active && ReminderStorage.isEnabled(this)) {
          val now = System.currentTimeMillis()
          try {
            val outcome = ReminderPoller.pollDueEvents(this)
            if (outcome.revoked) {
              active = false
              break
            }
            if (outcome.ok) {
              failureStreak = 0
              nextPollDelayMs = outcome.suggestedPollMs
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
          }
          try {
            Thread.sleep(nextPollDelayMs)
          } catch (_: InterruptedException) {
            break
          }
        }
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
    if (ReminderStorage.isEnabled(applicationContext)) {
      ReminderWatchdogScheduler.scheduleSoon(applicationContext, 1_500L)
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    active = false
    isRunning = false
    workerThread?.interrupt()
    workerThread = null
    if (ReminderStorage.isEnabled(applicationContext)) {
      ReminderWatchdogScheduler.scheduleSoon(applicationContext, 3_000L)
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
import android.content.Context
import android.content.Intent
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

  init {
    sharedContext = reactContext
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
      ReminderWatchdogScheduler.scheduleSoon(appCtx, ReminderWatchdogScheduler.WATCHDOG_INTERVAL_MS)
      BackgroundReminderService.ensureStarted(appCtx)
      val cached = ReminderStorage.getUpcomingJson(appCtx)
      if (cached.isNotBlank()) {
        ReminderAlarmScheduler.syncFromUpcomingJson(appCtx, cached)
      }
    } else {
      ReminderWatchdogScheduler.cancel(appCtx)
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
    val map = Arguments.createMap().apply {
      putBoolean("supported", true)
      putBoolean("enabled", ReminderStorage.isEnabled(appCtx))
      putBoolean("hasToken", ReminderStorage.getDeviceToken(appCtx).isNotBlank())
      putBoolean("exactAlarmAllowed", exactAllowed)
      putBoolean("batteryOptimizationIgnored", batteryIgnored)
      putBoolean("notificationsEnabled", notifsEnabled)
      putDouble("lastEventId", ReminderStorage.getLastEventId(appCtx).toDouble())
      putBoolean("serviceRunning", BackgroundReminderService.isRunning)
    }
    promise.resolve(map)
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
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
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

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class BackgroundReminderPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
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
      'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
      'android.permission.SCHEDULE_EXACT_ALARM',
    ]) {
      AndroidConfig.Permissions.addPermission(cfg.modResults, perm);
    }

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const serviceName = `${pkg}.reminders.BackgroundReminderService`;
    const alarmReceiverName = `${pkg}.reminders.ReminderAlarmReceiver`;
    const watchdogReceiverName = `${pkg}.reminders.ReminderWatchdogReceiver`;
    const bootReceiverName = `${pkg}.reminders.ReminderBootReceiver`;

    app.service = (app.service || []).filter((s) => s.$?.['android:name'] !== serviceName);
    app.service.push({
      $: {
        'android:name': serviceName,
        'android:enabled': 'true',
        'android:exported': 'false',
        'android:stopWithTask': 'false',
        'android:foregroundServiceType': 'dataSync',
      },
    });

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
        },
      },
      {
        $: {
          'android:name': watchdogReceiverName,
          'android:enabled': 'true',
          'android:exported': 'false',
        },
      },
      {
        $: {
          'android:name': bootReceiverName,
          'android:enabled': 'true',
          'android:exported': 'true',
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
