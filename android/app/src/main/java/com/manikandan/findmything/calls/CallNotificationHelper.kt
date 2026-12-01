package com.manikandan.findmything.calls

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import com.manikandan.findmything.MainActivity
import com.manikandan.findmything.R
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object CallNotificationHelper {
    const val CHANNEL_DEFAULT = "default"
    const val CHANNEL_DEFAULT_V2 = "default_v2"
    const val CHANNEL_INCOMING_CALLS = "calls_v3"
    const val CHANNEL_ONGOING_CALLS = "ongoing_calls_v1"

    const val INCOMING_CALL_NOTIF_ID = 9901
    const val ONGOING_CALL_NOTIF_ID = 9902

    const val PREFS_NAME = "findmything_call_prefs"
    const val KEY_API_URL = "api_url"
    const val KEY_AUTH_TOKEN = "auth_token"

    const val ACTION_DECLINE_CALL = "com.manikandan.findmything.ACTION_DECLINE_CALL"
    const val ACTION_HANGUP_CALL = "com.manikandan.findmything.ACTION_HANGUP_CALL"

    const val EXTRA_CONVERSATION_ID = "conversationId"
    const val EXTRA_CALL_REQUEST_ID = "callRequestId"
    const val EXTRA_CALLER_NAME = "callerName"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val networkExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var ringtonePlayer: MediaPlayer? = null

    @Volatile
    private var vibratorRef: Vibrator? = null

    @Volatile
    private var activeIncomingCallId: String? = null

    private var autoStopRunnable: Runnable? = null

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        if (nm.getNotificationChannel(CHANNEL_DEFAULT) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_DEFAULT, "General Notifications", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }

        if (nm.getNotificationChannel(CHANNEL_DEFAULT_V2) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_DEFAULT_V2, "Default Alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(true)
                    setShowBadge(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }

        // Silent-audio high-priority channel because incoming ringing loops natively via MediaPlayer
        if (nm.getNotificationChannel(CHANNEL_INCOMING_CALLS) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_INCOMING_CALLS, "Incoming Voice Calls", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "High-priority full-screen incoming call notifications"
                    setSound(null, null)
                    enableVibration(false)
                    setBypassDnd(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }

        if (nm.getNotificationChannel(CHANNEL_ONGOING_CALLS) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ONGOING_CALLS, "Active Voice Call", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shows controls while a voice call is in progress"
                    setSound(null, null)
                    enableVibration(false)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }
    }

    private fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun createMonogramBitmap(name: String): Bitmap {
        val size = 128
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF6B7280.toInt() }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, bgPaint)

        val letter = name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "?"
        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFFFFFFFF.toInt()
            textSize = 58f
            textAlign = Paint.Align.CENTER
            isFakeBoldText = true
        }
        val bounds = Rect()
        textPaint.getTextBounds(letter, 0, letter.length, bounds)
        canvas.drawText(letter, size / 2f, size / 2f - bounds.exactCenterY(), textPaint)
        return bmp
    }

    private fun buildCallerPerson(callerName: String): Person {
        val clean = callerName.ifBlank { "FindMyThing User" }
        return Person.Builder()
            .setName(clean)
            .setIcon(IconCompat.createWithBitmap(createMonogramBitmap(clean)))
            .setImportant(true)
            .build()
    }

    private fun pendingIntentFlags(): Int {
        return PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    }

    private fun createLaunchIntent(context: Context, urlPath: String): Intent {
        val clean = if (urlPath.startsWith("/")) urlPath else "/$urlPath"
        return Intent(Intent.ACTION_VIEW, Uri.parse("findmything://$clean".replace("///", "//")), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
    }

    fun showIncomingCall(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String,
        callUrl: String
    ) {
        ensureChannels(context)
        val alreadyRingingSameCall = activeIncomingCallId == callRequestId && callRequestId.isNotBlank() && ringtonePlayer?.isPlaying == true
        activeIncomingCallId = callRequestId
        if (!alreadyRingingSameCall) {
            startLoopingRingtone(context)
        }

        if (!canPostNotifications(context)) return

        val openRingingPath = if (callUrl.isNotBlank()) callUrl else "/call/$conversationId?otherName=${Uri.encode(callerName)}&isInitiator=false&callRequestId=${Uri.encode(callRequestId)}"
        val answerSeparator = if (openRingingPath.contains("?")) "&" else "?"
        val answerPath = "${openRingingPath}${answerSeparator}autoAccept=true"

        val fullScreenPI = PendingIntent.getActivity(
            context,
            9101,
            createLaunchIntent(context, openRingingPath),
            pendingIntentFlags()
        )
        val answerPI = PendingIntent.getActivity(
            context,
            9102,
            createLaunchIntent(context, answerPath),
            pendingIntentFlags()
        )
        val declineIntent = Intent(context, CallActionReceiver::class.java).apply {
            action = ACTION_DECLINE_CALL
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
            putExtra(EXTRA_CALL_REQUEST_ID, callRequestId)
            putExtra(EXTRA_CALLER_NAME, callerName)
        }
        val declinePI = PendingIntent.getBroadcast(
            context,
            9103,
            declineIntent,
            pendingIntentFlags()
        )

        val person = buildCallerPerson(callerName)
        val callStyle = NotificationCompat.CallStyle
            .forIncomingCall(person, declinePI, answerPI)
            .setAnswerButtonColorHint(0xFF10B981.toInt())
            .setDeclineButtonColorHint(0xFFEF4444.toInt())

        val notification = NotificationCompat.Builder(context, CHANNEL_INCOMING_CALLS)
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle(callerName.ifBlank { "Incoming Call" })
            .setContentText("Audio call")
            .setSubText("FindMyThing")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(fullScreenPI)
            .setFullScreenIntent(fullScreenPI, true)
            .setStyle(callStyle)
            .build()

        NotificationManagerCompat.from(context).notify(INCOMING_CALL_NOTIF_ID, notification)
    }

    fun dismissIncomingCall(context: Context) {
        activeIncomingCallId = null
        stopLoopingRingtone()
        NotificationManagerCompat.from(context).cancel(INCOMING_CALL_NOTIF_ID)
    }

    fun showOngoingCall(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String
    ) {
        ensureChannels(context)
        dismissIncomingCall(context)
        if (!canPostNotifications(context)) return

        val returnPath = "/call/$conversationId?otherName=${Uri.encode(callerName)}&callRequestId=${Uri.encode(callRequestId)}"
        val contentPI = PendingIntent.getActivity(
            context,
            9201,
            createLaunchIntent(context, returnPath),
            pendingIntentFlags()
        )

        val hangupIntent = Intent(context, CallActionReceiver::class.java).apply {
            action = ACTION_HANGUP_CALL
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
            putExtra(EXTRA_CALL_REQUEST_ID, callRequestId)
            putExtra(EXTRA_CALLER_NAME, callerName)
        }
        val hangupPI = PendingIntent.getBroadcast(
            context,
            9202,
            hangupIntent,
            pendingIntentFlags()
        )

        val person = buildCallerPerson(callerName)
        val callStyle = NotificationCompat.CallStyle
            .forOngoingCall(person, hangupPI)
            .setDeclineButtonColorHint(0xFFEF4444.toInt())

        val notification = NotificationCompat.Builder(context, CHANNEL_ONGOING_CALLS)
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle("Audio call")
            .setContentText("Tap to return to call")
            .setSubText(callerName.ifBlank { "FindMyThing" })
            .setUsesChronometer(true)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setColorized(true)
            .setColor(0xFF2563EB.toInt())
            .setContentIntent(contentPI)
            .setStyle(callStyle)
            .build()

        NotificationManagerCompat.from(context).notify(ONGOING_CALL_NOTIF_ID, notification)
    }

    fun dismissOngoingCall(context: Context) {
        NotificationManagerCompat.from(context).cancel(ONGOING_CALL_NOTIF_ID)
    }

    fun showStandardNotification(
        context: Context,
        title: String,
        message: String,
        urlPath: String,
        requestedChannelId: String?
    ) {
        ensureChannels(context)
        if (!canPostNotifications(context)) return

        val channel = if (requestedChannelId == CHANNEL_DEFAULT) CHANNEL_DEFAULT else CHANNEL_DEFAULT_V2
        val targetPath = if (urlPath.isNotBlank()) urlPath else "/notifications"
        val notifId = (System.currentTimeMillis() % Int.MAX_VALUE).toInt().coerceAtLeast(1000)

        val tapPI = PendingIntent.getActivity(
            context,
            notifId,
            createLaunchIntent(context, targetPath),
            pendingIntentFlags()
        )

        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle(title.ifBlank { "FindMyThing" })
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setContentIntent(tapPI)
            .build()

        NotificationManagerCompat.from(context).notify(notifId, notification)
    }

    @Synchronized
    fun startLoopingRingtone(context: Context) {
        stopLoopingRingtone()

        try {
            val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val ringerMode = audioManager.ringerMode

            if (ringerMode != AudioManager.RINGER_MODE_SILENT) {
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                    vm.defaultVibrator
                } else {
                    @Suppress("DEPRECATION")
                    context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                }
                vibratorRef = vibrator
                val pattern = longArrayOf(0, 800, 600, 800)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0))
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(pattern, 0)
                }
            }

            if (ringerMode == AudioManager.RINGER_MODE_NORMAL) {
                val ringUri = Uri.parse("android.resource://${context.packageName}/${R.raw.ringtone}")
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()

                val player = MediaPlayer()
                try {
                    player.setDataSource(context, ringUri)
                } catch (_: Exception) {
                    val fallbackUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                    player.setDataSource(context, fallbackUri)
                }
                player.setAudioAttributes(attrs)
                player.isLooping = true
                player.prepare()
                player.start()
                ringtonePlayer = player
            }
        } catch (_: Exception) {
        }

        val cancelTask = Runnable { dismissIncomingCall(context.applicationContext) }
        autoStopRunnable = cancelTask
        mainHandler.postDelayed(cancelTask, 45_000L)
    }

    @Synchronized
    fun stopLoopingRingtone() {
        autoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        autoStopRunnable = null

        try {
            ringtonePlayer?.let { p ->
                if (p.isPlaying) p.stop()
                p.release()
            }
        } catch (_: Exception) {
        } finally {
            ringtonePlayer = null
        }

        try {
            vibratorRef?.cancel()
        } catch (_: Exception) {
        } finally {
            vibratorRef = null
        }
    }

    fun setInCallSpeakerphone(context: Context, enabled: Boolean) {
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = enabled
        } catch (_: Exception) {
        }
    }

    fun saveAuthContext(context: Context, apiUrl: String, token: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_API_URL, apiUrl)
            .putString(KEY_AUTH_TOKEN, token)
            .apply()
    }

    fun clearAuthContext(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_AUTH_TOKEN)
            .apply()
    }

    fun notifyBackendCallAction(context: Context, callRequestId: String, endpointSuffix: String) {
        if (callRequestId.isBlank()) return
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val apiUrl = prefs.getString(KEY_API_URL, null) ?: return
        val token = prefs.getString(KEY_AUTH_TOKEN, null) ?: return

        networkExecutor.execute {
            try {
                val url = URL("${apiUrl.trimEnd('/')}/calls/$callRequestId/$endpointSuffix")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 8000
                    readTimeout = 8000
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    doOutput = true
                }
                OutputStreamWriter(conn.outputStream).use { it.write("{}") }
                conn.responseCode
                conn.disconnect()
            } catch (_: Exception) {
            }
        }
    }
}
