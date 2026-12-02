package com.manikandan.findmything
import expo.modules.splashscreen.SplashScreenManager

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.manikandan.findmything.calls.CallNotificationHelper

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    // setTheme(R.style.AppTheme);
    // @generated begin expo-splashscreen - expo prebuild (DO NOT MODIFY) sync-f3ff59a738c56c9a6119210cb55f0b613eb8b6af
    SplashScreenManager.registerOnActivity(this)
    // @generated end expo-splashscreen
    super.onCreate(null)
    handleCallIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    setIntent(intent)
    handleCallIntent(intent)
    super.onNewIntent(intent)
  }

  private fun handleCallIntent(intent: Intent?) {
    val uriStr = intent?.dataString ?: ""
    val isCallRoute = uriStr.contains("/call/") || uriStr.contains("://call/")
    if (!isCallRoute) return

    applyLockScreenCallFlags(true)

    val autoAnswer = intent?.getBooleanExtra("findmything_auto_answer", false) == true ||
      uriStr.contains("autoAccept=true")
    val callRequestId = intent?.getStringExtra(CallNotificationHelper.EXTRA_CALL_REQUEST_ID)
      ?: intent?.data?.getQueryParameter("callRequestId")

    if (autoAnswer) {
      CallNotificationHelper.markCallAnswered(callRequestId)
      CallNotificationHelper.dismissIncomingCall(this)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        try {
          val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
          if (km.isKeyguardLocked) {
            km.requestDismissKeyguard(this, null)
          }
        } catch (_: Exception) {
        }
      }
    }
  }

  fun applyLockScreenCallFlags(enabled: Boolean) {
    runOnUiThread {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
          setShowWhenLocked(enabled)
          setTurnScreenOn(enabled)
        }
        @Suppress("DEPRECATION")
        val legacyFlags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
          WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
          WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (enabled) {
          window.addFlags(legacyFlags)
        } else {
          window.clearFlags(legacyFlags)
        }
      } catch (_: Exception) {
      }
    }
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
}
