const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainActivity,
  withMainApplication,
} = require('expo/config-plugins');
const withBackgroundReminders = require('./withBackgroundReminders');

function buildVolumeHelperKt(pkg) {
  return `package ${pkg}.powersos

import android.content.Context
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.KeyEvent
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.function.Consumer

object VolumeSosHelper {
  const val PREFS_NAME = "cc_volume_sos"
  private const val HOLD_DURATION_MS = 1000L
  private const val COOLDOWN_MS = 12000L

  private val mainHandler = Handler(Looper.getMainLooper())
  private var activeKeyCode: Int? = null
  private var pendingRunnable: Runnable? = null
  private var lastTriggeredAt = 0L

  fun onKeyEvent(context: Context, event: KeyEvent) {
    val code = event.keyCode
    if (code != KeyEvent.KEYCODE_VOLUME_UP && code != KeyEvent.KEYCODE_VOLUME_DOWN) return

    when (event.action) {
      KeyEvent.ACTION_DOWN -> {
        if (event.repeatCount > 0 || activeKeyCode == code) return
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean("enabled", true)) return

        cancelPending()
        activeKeyCode = code
        val appCtx = context.applicationContext
        val runnable = Runnable {
          pendingRunnable = null
          val now = System.currentTimeMillis()
          if (now - lastTriggeredAt > COOLDOWN_MS) {
            lastTriggeredAt = now
            dispatchSos(appCtx)
          }
        }
        pendingRunnable = runnable
        mainHandler.postDelayed(runnable, HOLD_DURATION_MS)
      }
      KeyEvent.ACTION_UP -> {
        if (activeKeyCode == code) {
          cancelPending()
          activeKeyCode = null
        }
      }
    }
  }

  private fun cancelPending() {
    pendingRunnable?.let { mainHandler.removeCallbacks(it) }
    pendingRunnable = null
  }

  private fun vibratePulse(context: Context) {
    try {
      val v = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        v.vibrate(VibrationEffect.createOneShot(450L, VibrationEffect.DEFAULT_AMPLITUDE))
      } else {
        @Suppress("DEPRECATION")
        v.vibrate(450L)
      }
    } catch (_: Throwable) {}
  }

  private fun dispatchSos(context: Context) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val enabled = prefs.getBoolean("enabled", true)
    val apiBase = prefs.getString("apiBase", null)
    val token = prefs.getString("accessToken", null)
    val familyId = prefs.getInt("familyId", 0)
    if (!enabled || apiBase.isNullOrBlank() || token.isNullOrBlank() || familyId <= 0) return

    vibratePulse(context)
    PowerSosModule.emitTriggered("volume_hold")

    Thread {
      var conn: HttpURLConnection? = null
      try {
        val cleanBase = apiBase.trimEnd('/')
        val url = URL("$cleanBase/families/$familyId/emergency")
        conn = (url.openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 8000
          readTimeout = 8000
          doOutput = true
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("Content-Type", "application/json")
          setRequestProperty("Accept", "application/json")
        }
        val liveLoc = resolveLiveLocation(context)
        val liveAddr = if (liveLoc != null) resolveAddressName(context, liveLoc.latitude, liveLoc.longitude) else null
        val payload = JSONObject().apply {
          put("type", "SOS")
          put("message", "I need help! (Volume Button SOS)")
          if (liveLoc != null) {
            put("latitude", liveLoc.latitude)
            put("longitude", liveLoc.longitude)
            put("locationShared", true)
            if (!liveAddr.isNullOrBlank()) {
              put("locationAddress", liveAddr)
            }
          } else {
            put("locationShared", false)
          }
        }
        OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
          writer.write(payload.toString())
          writer.flush()
        }
        conn.responseCode
      } catch (_: Throwable) {
      } finally {
        conn?.disconnect()
      }
    }.start()
  }

  private fun isValidAndFresh(loc: Location?): Boolean {
    if (loc == null) return false
    if (kotlin.math.abs(loc.latitude) < 0.00001 && kotlin.math.abs(loc.longitude) < 0.00001) return false
    return kotlin.math.abs(System.currentTimeMillis() - loc.time) <= 25_000L
  }

  private fun resolveLiveLocation(context: Context): Location? {
    return try {
      val fineGranted = context.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
      val coarseGranted = context.checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
      if (!fineGranted && !coarseGranted) return null
      val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return null

      val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
        .filter { p -> try { lm.isProviderEnabled(p) } catch (_: Throwable) { false } }

      val resultRef = AtomicReference<Location?>(null)
      if (providers.isNotEmpty()) {
        val latch = CountDownLatch(1)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          val exec = Executors.newSingleThreadExecutor()
          val cancelSignals = ArrayList<CancellationSignal>()
          for (p in providers) {
            try {
              val cs = CancellationSignal()
              cancelSignals.add(cs)
              lm.getCurrentLocation(p, cs, exec, Consumer { loc ->
                if (loc != null && (kotlin.math.abs(loc.latitude) >= 0.00001 || kotlin.math.abs(loc.longitude) >= 0.00001)) {
                  if (resultRef.compareAndSet(null, loc)) {
                    latch.countDown()
                  }
                }
              })
            } catch (_: Throwable) {}
          }
          latch.await(3600L, TimeUnit.MILLISECONDS)
          cancelSignals.forEach { try { it.cancel() } catch (_: Throwable) {} }
          try { exec.shutdownNow() } catch (_: Throwable) {}
        } else {
          val listeners = ArrayList<LocationListener>()
          for (p in providers) {
            val listener = object : LocationListener {
              override fun onLocationChanged(loc: Location) {
                if (kotlin.math.abs(loc.latitude) >= 0.00001 || kotlin.math.abs(loc.longitude) >= 0.00001) {
                  if (resultRef.compareAndSet(null, loc)) {
                    latch.countDown()
                  }
                }
              }
              @Deprecated("Deprecated in Java")
              override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
              override fun onProviderEnabled(provider: String) {}
              override fun onProviderDisabled(provider: String) {}
            }
            listeners.add(listener)
            mainHandler.post {
              try {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(p, listener, Looper.getMainLooper())
              } catch (_: Throwable) {}
            }
          }
          latch.await(3600L, TimeUnit.MILLISECONDS)
          mainHandler.post {
            listeners.forEach { try { lm.removeUpdates(it) } catch (_: Throwable) {} }
          }
        }
      }

      val live = resultRef.get()
      if (live != null) return live

      // Only accept ultra-fresh cached position (<= 15s) if active lock timed out
      var freshLast: Location? = null
      for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
        try {
          val loc = lm.getLastKnownLocation(provider)
          if (isValidAndFresh(loc) && (freshLast == null || loc!!.time > freshLast.time)) {
            freshLast = loc
          }
        } catch (_: Throwable) {}
      }
      freshLast
    } catch (_: Throwable) {
      null
    }
  }

  private fun resolveAddressName(context: Context, lat: Double, lng: Double): String? {
    return try {
      if (!Geocoder.isPresent()) return null
      val geo = Geocoder(context, Locale.getDefault())
      @Suppress("DEPRECATION")
      val list = geo.getFromLocation(lat, lng, 1)
      val addr = list?.firstOrNull() ?: return null
      val parts = ArrayList<String>()
      for (cand in listOf(addr.subLocality, addr.thoroughfare, addr.locality, addr.subAdminArea, addr.adminArea)) {
        val clean = cand?.trim() ?: ""
        if (clean.isNotBlank() && parts.none { it.equals(clean, ignoreCase = true) }) {
          parts.add(clean)
        }
        if (parts.size >= 3) break
      }
      if (parts.isEmpty()) null else parts.joinToString(", ").take(240)
    } catch (_: Throwable) {
      null
    }
  }
}
`;
}

function buildModuleKt(pkg) {
  return `package ${pkg}.powersos

import android.content.Context
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

class PowerSosModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  companion object {
    @Volatile
    private var sharedContext: ReactApplicationContext? = null

    fun emitTriggered(reason: String) {
      val ctx = sharedContext ?: return
      try {
        if (ctx.hasActiveReactInstance()) {
          val params = Arguments.createMap().apply {
            putString("reason", reason)
          }
          ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("ccVolumeSosTriggered", params)
        }
      } catch (_: Throwable) {}
    }
  }

  init {
    sharedContext = reactContext
  }

  override fun getName(): String = "CareCirclePowerSos"

  @ReactMethod
  fun syncConfig(apiBase: String, accessToken: String?, familyId: Int, enabled: Boolean) {
    reactApplicationContext
      .getSharedPreferences(VolumeSosHelper.PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString("apiBase", apiBase)
      .putString("accessToken", accessToken ?: "")
      .putInt("familyId", familyId)
      .putBoolean("enabled", enabled)
      .apply()
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    val prefs = reactApplicationContext.getSharedPreferences(VolumeSosHelper.PREFS_NAME, Context.MODE_PRIVATE)
    val map = Arguments.createMap().apply {
      putBoolean("supported", true)
      putBoolean("enabled", prefs.getBoolean("enabled", true))
      putInt("familyId", prefs.getInt("familyId", 0))
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}
}
`;
}

function buildPackageKt(pkg) {
  return `package ${pkg}.powersos

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PowerSosPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(PowerSosModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;
}

function withVolumeSosManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    AndroidConfig.Permissions.addPermission(cfg.modResults, 'android.permission.VIBRATE');
    AndroidConfig.Permissions.addPermission(cfg.modResults, 'android.permission.ACCESS_FINE_LOCATION');
    AndroidConfig.Permissions.addPermission(cfg.modResults, 'android.permission.ACCESS_COARSE_LOCATION');
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$['android:usesCleartextTraffic'] = 'true';
    return cfg;
  });
}

function withVolumeSosFiles(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const pkg = cfg.android?.package || 'com.carecircle.app';
      const pkgPath = pkg.replace(/\./g, '/');
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'java', pkgPath, 'powersos');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'VolumeSosHelper.kt'), buildVolumeHelperKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'PowerSosModule.kt'), buildModuleKt(pkg), 'utf8');
      fs.writeFileSync(path.join(dir, 'PowerSosPackage.kt'), buildPackageKt(pkg), 'utf8');
      return cfg;
    },
  ]);
}

function withVolumeSosMainActivity(config) {
  return withMainActivity(config, (cfg) => {
    const pkg = cfg.android?.package || 'com.carecircle.app';
    let src = cfg.modResults.contents;
    const isKotlin = cfg.modResults.language === 'kt';

    if (!src.includes('VolumeSosHelper')) {
      const imports = isKotlin
        ? `import android.view.KeyEvent\nimport ${pkg}.powersos.VolumeSosHelper`
        : `import android.view.KeyEvent;\nimport ${pkg}.powersos.VolumeSosHelper;`;
      src = src.replace(/^(package [^\r\n]+[\r\n]+)/m, `$1\n${imports}\n`);

      if (isKotlin) {
        src = src.replace(
          /(class\s+MainActivity[^{]*\{)/,
          `$1\n  override fun dispatchKeyEvent(event: KeyEvent): Boolean {\n    VolumeSosHelper.onKeyEvent(applicationContext, event)\n    return super.dispatchKeyEvent(event)\n  }\n`
        );
      } else {
        src = src.replace(
          /(public\s+class\s+MainActivity[^{]*\{)/,
          `$1\n  @Override\n  public boolean dispatchKeyEvent(KeyEvent event) {\n    VolumeSosHelper.INSTANCE.onKeyEvent(getApplicationContext(), event);\n    return super.dispatchKeyEvent(event);\n  }\n`
        );
      }
      cfg.modResults.contents = src;
    }
    return cfg;
  });
}

function withVolumeSosMainApplication(config) {
  return withMainApplication(config, (cfg) => {
    const pkg = cfg.android?.package || 'com.carecircle.app';
    let src = cfg.modResults.contents;
    const isKotlin = cfg.modResults.language === 'kt';
    const importLine = isKotlin
      ? `import ${pkg}.powersos.PowerSosPackage`
      : `import ${pkg}.powersos.PowerSosPackage;`;

    if (!src.includes('PowerSosPackage')) {
      src = src.replace(/^(package [^\r\n]+[\r\n]+)/m, `$1\n${importLine}\n`);
      if (isKotlin) {
        if (src.includes('PackageList(this).packages.apply')) {
          src = src.replace(
            /(PackageList\(this\)\.packages\.apply\s*\{)/,
            `$1\n              add(PowerSosPackage())`
          );
        } else {
          src = src.replace(
            /(val packages\s*=\s*PackageList\(this\)\.packages[^\r\n]*)/,
            `$1\n      packages.add(PowerSosPackage())`
          );
        }
      } else {
        src = src.replace(
          /(List<ReactPackage> packages\s*=\s*new PackageList\(this\)\.getPackages\(\);)/,
          `$1\n      packages.add(new PowerSosPackage());`
        );
      }
      cfg.modResults.contents = src;
    }
    return cfg;
  });
}

module.exports = function withPowerSos(config) {
  config = withVolumeSosManifest(config);
  config = withVolumeSosFiles(config);
  config = withVolumeSosMainActivity(config);
  config = withVolumeSosMainApplication(config);
  config = withBackgroundReminders(config);
  return config;
};
