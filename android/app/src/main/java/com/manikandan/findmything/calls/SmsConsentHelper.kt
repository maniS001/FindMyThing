package com.manikandan.findmything.calls

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status

/**
 * Listens via Google Play Services SMS User Consent API so users get a one-tap
 * in-app OTP prompt without requiring READ_SMS permission or opening Messages Spam.
 */
object SmsConsentHelper {
    private const val REQ_USER_CONSENT = 9871
    private val OTP_REGEX = Regex("\\b(\\d{6})\\b")

    private var activeReceiver: BroadcastReceiver? = null
    private var attachedContext: ReactApplicationContext? = null
    private var appContextRef: ReactApplicationContext? = null

    private val activityEventListener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQ_USER_CONSENT) return
            if (resultCode != Activity.RESULT_OK || data == null) return

            try {
                val message = data.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE) ?: return
                val code = OTP_REGEX.find(message)?.groupValues?.getOrNull(1) ?: return
                val reactCtx = appContextRef ?: return
                if (!reactCtx.hasActiveReactInstance()) return
                val params = Arguments.createMap().apply {
                    putString("code", code)
                    putString("message", message)
                }
                reactCtx
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("FindMyThingSmsOtpReceived", params)
            } catch (_: Throwable) {
            }
        }
    }

    fun start(reactContext: ReactApplicationContext) {
        try {
            appContextRef = reactContext
            if (attachedContext !== reactContext) {
                reactContext.addActivityEventListener(activityEventListener)
                attachedContext = reactContext
            }

            stop(reactContext)

            val receiver = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
                    stop(appContextRef ?: context)
                    try {
                        val extras = intent.extras ?: return
                        @Suppress("DEPRECATION")
                        val status = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            extras.getParcelable(SmsRetriever.EXTRA_STATUS, Status::class.java)
                        } else {
                            extras.getParcelable(SmsRetriever.EXTRA_STATUS)
                        }
                        if (status?.statusCode != CommonStatusCodes.SUCCESS) return

                        @Suppress("DEPRECATION")
                        val consentIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            extras.getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT, Intent::class.java)
                        } else {
                            extras.getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT)
                        } ?: return

                        val activity = appContextRef?.currentActivity ?: return
                        activity.runOnUiThread {
                            try {
                                if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                                if (consentIntent.resolveActivity(activity.packageManager) == null) return@runOnUiThread
                                activity.startActivityForResult(consentIntent, REQ_USER_CONSENT)
                            } catch (_: Throwable) {
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
            }

            val filter = IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                reactContext.registerReceiver(
                    receiver,
                    filter,
                    SmsRetriever.SEND_PERMISSION,
                    null,
                    Context.RECEIVER_EXPORTED
                )
            } else {
                reactContext.registerReceiver(receiver, filter, SmsRetriever.SEND_PERMISSION, null)
            }
            activeReceiver = receiver

            val clientContext: Context = reactContext.currentActivity ?: reactContext
            SmsRetriever.getClient(clientContext).startSmsUserConsent(null)
        } catch (_: Throwable) {
        }
    }

    fun stop(context: Context) {
        val receiver = activeReceiver ?: return
        activeReceiver = null
        try {
            context.unregisterReceiver(receiver)
        } catch (_: Throwable) {
        }
    }
}
