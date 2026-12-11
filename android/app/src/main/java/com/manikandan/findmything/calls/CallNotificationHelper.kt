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
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import com.manikandan.findmything.MainActivity
import com.manikandan.findmything.R
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

object CallNotificationHelper {
    const val CHANNEL_DEFAULT = "default"
    const val CHANNEL_DEFAULT_V2 = "default_v2"
    const val CHANNEL_ALERTS_V3 = "alerts_v3"
    const val CHANNEL_INCOMING_CALLS = "calls_v3"
    const val CHANNEL_INCOMING_CALLS_V4 = "calls_v4"
    const val CHANNEL_ONGOING_CALLS = "ongoing_calls_v1"

    const val INCOMING_CALL_NOTIF_ID = 9901
    const val ONGOING_CALL_NOTIF_ID = 9902
    const val SUMMARY_ID_MESSAGES = 10001
    const val SUMMARY_ID_CALLS = 10002
    const val SUMMARY_ID_ALERTS = 10003

    const val GROUP_KEY_MESSAGES = "com.manikandan.findmything.GROUP_MESSAGES"
    const val GROUP_KEY_CALLS = "com.manikandan.findmything.GROUP_CALLS"
    const val GROUP_KEY_ALERTS = "com.manikandan.findmything.GROUP_ALERTS"

    const val PREFS_NAME = "findmything_call_prefs"
    const val PREFS_CHAT_MESSAGES = "findmything_chat_notif_msgs"
    const val KEY_API_URL = "api_url"
    const val KEY_AUTH_TOKEN = "auth_token"

    const val ACTION_DECLINE_CALL = "com.manikandan.findmything.ACTION_DECLINE_CALL"
    const val ACTION_HANGUP_CALL = "com.manikandan.findmything.ACTION_HANGUP_CALL"
    const val ACTION_INLINE_REPLY = "com.manikandan.findmything.ACTION_INLINE_REPLY"
    const val KEY_TEXT_REPLY = "key_text_reply"

    const val EXTRA_CONVERSATION_ID = "conversationId"
    const val EXTRA_CALL_REQUEST_ID = "callRequestId"
    const val EXTRA_CALLER_NAME = "callerName"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val networkExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var ringtonePlayer: MediaPlayer? = null

    @Volatile
    private var ringbackPlayer: MediaPlayer? = null

    @Volatile
    private var callAudioFocusRequest: AudioFocusRequest? = null

    @Volatile
    private var vibratorRef: Vibrator? = null

    @Volatile
    private var incomingCallWakeLock: PowerManager.WakeLock? = null

    @Volatile
    private var activeIncomingCallId: String? = null

    @Volatile
    private var lastAnsweredCallId: String? = null

    private val handledCallIds = java.util.Collections.synchronizedSet(HashSet<String>())
    private val recentNotifTimestamps = java.util.Collections.synchronizedMap(HashMap<String, Long>())
    private const val KEY_NOTIFIED_MISSED_IDS = "notified_missed_call_ids"

    data class AudioOutputOption(
        val route: String,
        val label: String,
        val active: Boolean
    )

    @Volatile
    private var selectedAudioRoute: String = "auto"

    @Volatile
    private var isAppInForeground: Boolean = false

    private data class PendingCallData(
        val callerName: String,
        val conversationId: String,
        val callRequestId: String,
        val callUrl: String,
        val createdAtMs: Long
    )

    @Volatile
    private var pendingForegroundCall: PendingCallData? = null

    private var autoStopRunnable: Runnable? = null

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        if (nm.getNotificationChannel(CHANNEL_DEFAULT) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_DEFAULT, "General Notifications", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(true)
                    enableLights(true)
                    lightColor = 0xFF1E3A8A.toInt()
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }

        if (nm.getNotificationChannel(CHANNEL_DEFAULT_V2) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_DEFAULT_V2, "Default Alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                    enableVibration(true)
                    enableLights(true)
                    lightColor = 0xFF1E3A8A.toInt()
                    setShowBadge(true)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            )
        }

        if (nm.getNotificationChannel(CHANNEL_ALERTS_V3) == null) {
            val defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val audioAttrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ALERTS_V3, "Messages & Match Alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "High-priority alerts and messages visible on lock screen"
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 250, 150, 250)
                    enableLights(true)
                    lightColor = 0xFF1E3A8A.toInt()
                    setSound(defaultSound, audioAttrs)
                    setShowBadge(true)
                    setBypassDnd(true)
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

        if (nm.getNotificationChannel(CHANNEL_INCOMING_CALLS_V4) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_INCOMING_CALLS_V4, "Incoming Calls (Lockscreen)", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Wakes screen for incoming FindMyThing voice calls"
                    setSound(null, null)
                    enableVibration(false)
                    enableLights(true)
                    lightColor = 0xFF10B981.toInt()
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

    @Suppress("DEPRECATION")
    private fun acquireWakeLock(context: Context, tag: String, timeoutMs: Long): PowerManager.WakeLock? {
        return try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                PowerManager.ACQUIRE_CAUSES_WAKEUP or
                PowerManager.ON_AFTER_RELEASE
            pm.newWakeLock(flags, "FindMyThing:$tag").apply {
                setReferenceCounted(false)
                acquire(timeoutMs)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun wakeScreenBriefly(context: Context, durationMs: Long = 6_000L) {
        try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isInteractive) {
                acquireWakeLock(context, "NotifWake", durationMs)
            }
        } catch (_: Exception) {
        }
    }

    @Synchronized
    private fun acquireCallWakeLock(context: Context) {
        releaseCallWakeLock()
        incomingCallWakeLock = acquireWakeLock(context, "IncomingCallWake", 45_000L)
    }

    @Synchronized
    private fun releaseCallWakeLock() {
        try {
            incomingCallWakeLock?.let { wl ->
                if (wl.isHeld) wl.release()
            }
        } catch (_: Exception) {
        } finally {
            incomingCallWakeLock = null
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

    private fun mutablePendingIntentFlags(): Int {
        return PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    }

    private fun createLaunchIntent(context: Context, urlPath: String): Intent {
        val clean = if (urlPath.startsWith("/")) urlPath else "/$urlPath"
        return Intent(Intent.ACTION_VIEW, Uri.parse("findmything://$clean".replace("///", "//")), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
    }

    fun markCallAnswered(callRequestId: String?) {
        if (!callRequestId.isNullOrBlank()) {
            lastAnsweredCallId = callRequestId
            handledCallIds.add(callRequestId)
            if (handledCallIds.size > 100) {
                handledCallIds.clear()
                handledCallIds.add(callRequestId)
            }
        }
        pendingForegroundCall = null
    }

    private fun isCallHandled(callRequestId: String?): Boolean {
        if (callRequestId.isNullOrBlank()) return false
        return lastAnsweredCallId == callRequestId || handledCallIds.contains(callRequestId)
    }

    fun setPendingIncomingCall(callerName: String, conversationId: String, callRequestId: String, callUrl: String) {
        if (isCallHandled(callRequestId)) return
        pendingForegroundCall = PendingCallData(
            callerName = callerName,
            conversationId = conversationId,
            callRequestId = callRequestId,
            callUrl = callUrl,
            createdAtMs = System.currentTimeMillis()
        )
    }

    fun clearPendingIncomingCall(context: Context, callRequestId: String? = null) {
        if (!callRequestId.isNullOrBlank()) {
            handledCallIds.add(callRequestId)
        }
        pendingForegroundCall = null
        dismissIncomingCall(context)
    }

    @Synchronized
    fun shouldNotifyMissedCall(context: Context, callRequestId: String?): Boolean {
        if (callRequestId.isNullOrBlank()) return true
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_NOTIFIED_MISSED_IDS, "") ?: ""
        val ids = raw.split(",").filter { it.isNotBlank() }.toMutableList()
        if (ids.contains(callRequestId)) return false
        ids.add(callRequestId)
        val trimmed = if (ids.size > 40) ids.takeLast(40) else ids
        prefs.edit().putString(KEY_NOTIFIED_MISSED_IDS, trimmed.joinToString(",")).apply()
        return true
    }

    fun setAppInForeground(context: Context, inForeground: Boolean) {
        isAppInForeground = inForeground
        if (inForeground) {
            // App came to foreground — cancel top push notification if not yet answered so only in-app UI rings
            stopLoopingRingtone()
            NotificationManagerCompat.from(context).cancel(INCOMING_CALL_NOTIF_ID)
            return
        }

        // App moved to background/closed while an unanswered incoming call is still ringing -> hand off to top notification
        val pending = pendingForegroundCall
        if (pending != null &&
            (System.currentTimeMillis() - pending.createdAtMs) < 62_000L &&
            !isCallHandled(pending.callRequestId)
        ) {
            showIncomingCall(
                context.applicationContext,
                pending.callerName,
                pending.conversationId,
                pending.callRequestId,
                pending.callUrl
            )
        }
    }

    fun handleIncomingCallFromFcm(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String,
        callUrl: String
    ) {
        if (isCallHandled(callRequestId)) {
            return
        }
        if (isAppInForeground) {
            // Suppress top push notification & native ringtone while app is open in foreground;
            // store it so closing/backgrounding before answering pops the top notification automatically.
            setPendingIncomingCall(callerName, conversationId, callRequestId, callUrl)
            return
        }
        showIncomingCall(context, callerName, conversationId, callRequestId, callUrl)
    }

    fun showIncomingCall(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String,
        callUrl: String
    ) {
        if (isCallHandled(callRequestId)) {
            return
        }
        ensureChannels(context)
        acquireCallWakeLock(context)
        val alreadyRingingSameCall = activeIncomingCallId == callRequestId && callRequestId.isNotBlank() && ringtonePlayer?.isPlaying == true
        activeIncomingCallId = callRequestId
        if (!alreadyRingingSameCall) {
            startLoopingRingtone(context)
        }

        if (!canPostNotifications(context)) return

        val openRingingPath = if (callUrl.isNotBlank()) callUrl else "/call/$conversationId?otherName=${Uri.encode(callerName)}&isInitiator=false&callRequestId=${Uri.encode(callRequestId)}"
        val answerSeparator = if (openRingingPath.contains("?")) "&" else "?"
        val answerPath = "${openRingingPath}${answerSeparator}autoAccept=true"

        val fullScreenIntent = createLaunchIntent(context, openRingingPath).apply {
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
            putExtra(EXTRA_CALL_REQUEST_ID, callRequestId)
        }
        val fullScreenPI = PendingIntent.getActivity(
            context,
            9101,
            fullScreenIntent,
            pendingIntentFlags()
        )
        val answerIntent = createLaunchIntent(context, answerPath).apply {
            putExtra("findmything_auto_answer", true)
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
            putExtra(EXTRA_CALL_REQUEST_ID, callRequestId)
        }
        val answerPI = PendingIntent.getActivity(
            context,
            9102,
            answerIntent,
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

        val displayName = callerName.ifBlank { "Incoming Call" }
        try {
            val person = buildCallerPerson(displayName)
            val callStyle = NotificationCompat.CallStyle
                .forIncomingCall(person, declinePI, answerPI)
                .setAnswerButtonColorHint(0xFF10B981.toInt())
                .setDeclineButtonColorHint(0xFFEF4444.toInt())

            val notification = NotificationCompat.Builder(context, CHANNEL_INCOMING_CALLS_V4)
                .setSmallIcon(com.manikandan.findmything.R.drawable.ic_stat_findmything)
                .setContentTitle(displayName)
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
        } catch (_: Exception) {
            try {
                val fallback = NotificationCompat.Builder(context, CHANNEL_INCOMING_CALLS_V4)
                    .setSmallIcon(com.manikandan.findmything.R.drawable.ic_stat_findmything)
                    .setContentTitle(displayName)
                    .setContentText("Incoming audio call")
                    .setSubText("FindMyThing")
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setContentIntent(fullScreenPI)
                    .setFullScreenIntent(fullScreenPI, true)
                    .addAction(0, "Decline", declinePI)
                    .addAction(0, "Answer", answerPI)
                    .build()

                NotificationManagerCompat.from(context).notify(INCOMING_CALL_NOTIF_ID, fallback)
            } catch (_: Exception) {
            }
        }
    }

    fun dismissIncomingCall(context: Context) {
        activeIncomingCallId = null
        pendingForegroundCall = null
        releaseCallWakeLock()
        stopLoopingRingtone()
        NotificationManagerCompat.from(context).cancel(INCOMING_CALL_NOTIF_ID)
    }

    fun buildOngoingCallNotification(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String
    ): android.app.Notification {
        ensureChannels(context)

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

        val displayName = callerName.ifBlank { "FindMyThing" }
        return NotificationCompat.Builder(context, CHANNEL_ONGOING_CALLS)
            .setSmallIcon(com.manikandan.findmything.R.drawable.ic_stat_findmything)
            .setContentTitle("Audio call • $displayName")
            .setContentText("Tap to return to call")
            .setSubText("Ongoing call")
            .setUsesChronometer(true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setColor(0xFF10B981.toInt())
            .setContentIntent(contentPI)
            .addAction(0, "Hang up", hangupPI)
            .build()
    }

    fun showOngoingCall(
        context: Context,
        callerName: String,
        conversationId: String,
        callRequestId: String
    ) {
        ensureChannels(context)
        dismissIncomingCall(context)

        val hasMicPermission = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (hasMicPermission) {
            try {
                val serviceIntent = Intent(context, CallForegroundService::class.java).apply {
                    putExtra(EXTRA_CALLER_NAME, callerName)
                    putExtra(EXTRA_CONVERSATION_ID, conversationId)
                    putExtra(EXTRA_CALL_REQUEST_ID, callRequestId)
                }
                ContextCompat.startForegroundService(context, serviceIntent)
                return
            } catch (_: Exception) {
            }
        }

        if (!canPostNotifications(context)) return
        try {
            val notification = buildOngoingCallNotification(context, callerName, conversationId, callRequestId)
            NotificationManagerCompat.from(context).notify(ONGOING_CALL_NOTIF_ID, notification)
        } catch (_: Exception) {
        }
    }

    fun dismissOngoingCall(context: Context) {
        try {
            context.stopService(Intent(context, CallForegroundService::class.java))
        } catch (_: Exception) {
        }
        NotificationManagerCompat.from(context).cancel(ONGOING_CALL_NOTIF_ID)
    }

    @Synchronized
    private fun shouldSkipDuplicateStandardNotification(key: String, windowMs: Long): Boolean {
        val now = System.currentTimeMillis()
        val prev = recentNotifTimestamps[key]
        if (prev != null && (now - prev) < windowMs) {
            return true
        }
        recentNotifTimestamps[key] = now
        if (recentNotifTimestamps.size > 120) {
            val cutoff = now - 120_000L
            val iter = recentNotifTimestamps.entries.iterator()
            while (iter.hasNext()) {
                if (iter.next().value < cutoff) {
                    iter.remove()
                }
            }
        }
        return false
    }

    private fun chatNotificationId(conversationId: String): Int {
        return 20000 + Math.abs(conversationId.hashCode() % 10000)
    }

    private fun extractConversationIdFromUrl(urlPath: String?): String {
        val raw = urlPath.orEmpty().trim()
        val idx = raw.indexOf("/chat/")
        if (idx < 0) return ""
        val after = raw.substring(idx + 6)
        return after.substringBefore("?").substringBefore("/").trim()
    }

    private data class StoredChatNotifMessage(
        val sender: String,
        val senderKey: String,
        val text: String,
        val ts: Long,
        val isSelf: Boolean
    )

    @Synchronized
    private fun appendChatNotifMessage(
        context: Context,
        conversationId: String,
        chatTitle: String,
        msg: StoredChatNotifMessage
    ): Pair<String, List<StoredChatNotifMessage>> {
        val prefs = context.getSharedPreferences(PREFS_CHAT_MESSAGES, Context.MODE_PRIVATE)
        val key = "conv_$conversationId"
        val existingRaw = prefs.getString(key, null)
        val obj = try {
            if (!existingRaw.isNullOrBlank()) JSONObject(existingRaw) else JSONObject()
        } catch (_: Exception) {
            JSONObject()
        }
        val resolvedTitle = chatTitle.ifBlank { obj.optString("title", "FindMyThing") }
        val arr = obj.optJSONArray("messages") ?: JSONArray()
        val list = ArrayList<StoredChatNotifMessage>()
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            list.add(
                StoredChatNotifMessage(
                    sender = item.optString("sender", resolvedTitle),
                    senderKey = item.optString("senderKey", conversationId),
                    text = item.optString("text", ""),
                    ts = item.optLong("ts", System.currentTimeMillis()),
                    isSelf = item.optBoolean("isSelf", false)
                )
            )
        }
        list.add(msg)
        val trimmed = if (list.size > 12) list.subList(list.size - 12, list.size) else list
        val nextArr = JSONArray()
        for (item in trimmed) {
            nextArr.put(
                JSONObject().apply {
                    put("sender", item.sender)
                    put("senderKey", item.senderKey)
                    put("text", item.text)
                    put("ts", item.ts)
                    put("isSelf", item.isSelf)
                }
            )
        }
        obj.put("title", resolvedTitle)
        obj.put("messages", nextArr)
        prefs.edit().putString(key, obj.toString()).apply()
        return Pair(resolvedTitle, trimmed)
    }

    private fun postGroupSummary(
        context: Context,
        channel: String,
        groupKey: String,
        summaryId: Int,
        summaryTitle: String,
        latestLine: String,
        category: String,
        launchPath: String
    ) {
        val lines = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                for (sbn in nm.activeNotifications) {
                    val notif = sbn.notification ?: continue
                    if (notif.group == groupKey && (notif.flags and android.app.Notification.FLAG_GROUP_SUMMARY) == 0) {
                        val t = notif.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
                        val b = notif.extras.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
                        val line = if (t.isNotBlank() && b.isNotBlank()) "$t: $b" else b.ifBlank { t }
                        if (line.isNotBlank()) lines.add(line)
                    }
                }
            } catch (_: Exception) {
            }
        }
        if (lines.isEmpty() && latestLine.isNotBlank()) {
            lines.add(latestLine)
        }

        val inboxStyle = NotificationCompat.InboxStyle()
            .setBigContentTitle(summaryTitle)
        for (line in lines.takeLast(6)) {
            inboxStyle.addLine(line)
        }
        val summarySub = if (lines.size > 1) "${lines.size} notifications" else summaryTitle
        inboxStyle.setSummaryText(summarySub)

        val tapPI = PendingIntent.getActivity(
            context,
            summaryId,
            createLaunchIntent(context, launchPath),
            pendingIntentFlags()
        )

        val summaryNotification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_findmything)
            .setContentTitle(summaryTitle)
            .setContentText(lines.lastOrNull() ?: summaryTitle)
            .setStyle(inboxStyle)
            .setGroup(groupKey)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setCategory(category)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(tapPI)
            .build()

        NotificationManagerCompat.from(context).notify(summaryId, summaryNotification)
    }

    private fun buildAndPostChatNotification(
        context: Context,
        conversationId: String,
        chatTitle: String,
        messages: List<StoredChatNotifMessage>,
        onlyAlertOnce: Boolean
    ) {
        val convNotifId = chatNotificationId(conversationId)
        val targetPath = "/chat/$conversationId"
        val tapPI = PendingIntent.getActivity(
            context,
            convNotifId,
            createLaunchIntent(context, targetPath),
            pendingIntentFlags()
        )

        val mePerson = Person.Builder()
            .setName("You")
            .setKey("me")
            .build()
        val style = NotificationCompat.MessagingStyle(mePerson)
            .setConversationTitle(chatTitle.ifBlank { "Chat" })

        for (item in messages) {
            val person = if (item.isSelf) {
                mePerson
            } else {
                Person.Builder()
                    .setName(item.sender.ifBlank { chatTitle.ifBlank { "Contact" } })
                    .setKey(item.senderKey.ifBlank { conversationId })
                    .setIcon(IconCompat.createWithBitmap(createMonogramBitmap(item.sender.ifBlank { chatTitle })))
                    .build()
            }
            style.addMessage(item.text, item.ts, person)
        }

        val remoteInput = RemoteInput.Builder(KEY_TEXT_REPLY)
            .setLabel("Reply")
            .build()
        val replyIntent = Intent(context, CallActionReceiver::class.java).apply {
            action = ACTION_INLINE_REPLY
            putExtra(EXTRA_CONVERSATION_ID, conversationId)
            putExtra(EXTRA_CALLER_NAME, chatTitle)
        }
        val replyPI = PendingIntent.getBroadcast(
            context,
            convNotifId + 50000,
            replyIntent,
            mutablePendingIntentFlags()
        )
        val replyAction = NotificationCompat.Action.Builder(
            R.drawable.ic_stat_findmything,
            "Reply",
            replyPI
        )
            .addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(true)
            .build()

        val lastMsg = messages.lastOrNull()
        val extras = android.os.Bundle().apply {
            putString("conversationId", conversationId)
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_ALERTS_V3)
            .setSmallIcon(R.drawable.ic_stat_findmything)
            .setContentTitle(chatTitle.ifBlank { "FindMyThing" })
            .setContentText(lastMsg?.text ?: "")
            .setStyle(style)
            .addAction(replyAction)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setGroup(GROUP_KEY_MESSAGES)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setOnlyAlertOnce(onlyAlertOnce)
            .addExtras(extras)
            .setContentIntent(tapPI)

        if (!onlyAlertOnce) {
            builder.setDefaults(NotificationCompat.DEFAULT_ALL)
        }

        NotificationManagerCompat.from(context).notify(convNotifId, builder.build())

        val summaryLine = "${chatTitle.ifBlank { "Chat" }}: ${lastMsg?.text.orEmpty()}"
        postGroupSummary(
            context = context,
            channel = CHANNEL_ALERTS_V3,
            groupKey = GROUP_KEY_MESSAGES,
            summaryId = SUMMARY_ID_MESSAGES,
            summaryTitle = "Messages",
            latestLine = summaryLine,
            category = NotificationCompat.CATEGORY_MESSAGE,
            launchPath = "/messages"
        )
    }

    fun showStandardNotification(
        context: Context,
        title: String,
        message: String,
        urlPath: String,
        requestedChannelId: String?,
        notifType: String? = null,
        dedupeKey: String? = null,
        conversationId: String? = null,
        senderName: String? = null,
        senderId: String? = null
    ) {
        ensureChannels(context)
        if (!canPostNotifications(context)) return

        val effectiveKey = if (!dedupeKey.isNullOrBlank()) {
            "id:$dedupeKey"
        } else {
            "sig:${notifType.orEmpty()}|$title|$message|$urlPath"
        }
        val dedupeWindowMs = if (!dedupeKey.isNullOrBlank()) 60_000L else 5_000L
        if (shouldSkipDuplicateStandardNotification(effectiveKey, dedupeWindowMs)) {
            return
        }

        wakeScreenBriefly(context, 6_000L)

        val resolvedConvId = conversationId?.takeIf { it.isNotBlank() } ?: extractConversationIdFromUrl(urlPath)
        if (notifType == "CHAT_MESSAGE" && resolvedConvId.isNotBlank()) {
            val chatTitle = senderName?.takeIf { it.isNotBlank() } ?: title.ifBlank { "FindMyThing" }
            val (resolvedTitle, history) = appendChatNotifMessage(
                context = context,
                conversationId = resolvedConvId,
                chatTitle = chatTitle,
                msg = StoredChatNotifMessage(
                    sender = chatTitle,
                    senderKey = senderId?.takeIf { it.isNotBlank() } ?: resolvedConvId,
                    text = message,
                    ts = System.currentTimeMillis(),
                    isSelf = false
                )
            )
            buildAndPostChatNotification(
                context = context,
                conversationId = resolvedConvId,
                chatTitle = resolvedTitle,
                messages = history,
                onlyAlertOnce = false
            )
            return
        }

        val isCallCategory = notifType == "MISSED_CALL" ||
            urlPath.startsWith("/calls") ||
            urlPath.startsWith("/call/")

        val groupKey = if (isCallCategory) GROUP_KEY_CALLS else GROUP_KEY_ALERTS
        val summaryId = if (isCallCategory) SUMMARY_ID_CALLS else SUMMARY_ID_ALERTS
        val summaryTitle = if (isCallCategory) "Calls" else "Alerts"
        val summaryLaunch = if (isCallCategory) "/calls" else "/notifications"
        val category = if (isCallCategory) NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_SOCIAL

        val channel = CHANNEL_ALERTS_V3
        val targetPath = if (urlPath.isNotBlank()) urlPath else summaryLaunch
        val notifId = (effectiveKey.hashCode() and 0x7FFFFFFF).coerceAtLeast(1000)

        val tapPI = PendingIntent.getActivity(
            context,
            notifId,
            createLaunchIntent(context, targetPath),
            pendingIntentFlags()
        )

        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_findmything)
            .setContentTitle(title.ifBlank { "FindMyThing" })
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(category)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setGroup(groupKey)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setContentIntent(tapPI)
            .build()

        NotificationManagerCompat.from(context).notify(effectiveKey, notifId, notification)

        val line = if (title.isNotBlank()) "$title: $message" else message
        postGroupSummary(
            context = context,
            channel = channel,
            groupKey = groupKey,
            summaryId = summaryId,
            summaryTitle = summaryTitle,
            latestLine = line,
            category = category,
            launchPath = summaryLaunch
        )
    }

    fun handleInlineReply(context: Context, intent: Intent, onComplete: () -> Unit) {
        val results = RemoteInput.getResultsFromIntent(intent)
        val replyText = results?.getCharSequence(KEY_TEXT_REPLY)?.toString()?.trim().orEmpty()
        val conversationId = intent.getStringExtra(EXTRA_CONVERSATION_ID).orEmpty().trim()
        val chatTitle = intent.getStringExtra(EXTRA_CALLER_NAME).orEmpty().trim().ifBlank { "Chat" }

        if (replyText.isBlank() || conversationId.isBlank()) {
            onComplete()
            return
        }

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val apiUrl = prefs.getString(KEY_API_URL, null)
        val token = prefs.getString(KEY_AUTH_TOKEN, null)

        if (apiUrl.isNullOrBlank() || token.isNullOrBlank()) {
            val (resolvedTitle, history) = appendChatNotifMessage(
                context = context,
                conversationId = conversationId,
                chatTitle = chatTitle,
                msg = StoredChatNotifMessage(
                    sender = "You",
                    senderKey = "me",
                    text = "Reply failed (open app to sign in)",
                    ts = System.currentTimeMillis(),
                    isSelf = true
                )
            )
            buildAndPostChatNotification(context, conversationId, resolvedTitle, history, onlyAlertOnce = true)
            onComplete()
            return
        }

        networkExecutor.execute {
            var success = false
            try {
                val url = URL("${apiUrl.trimEnd('/')}/conversations/${Uri.encode(conversationId)}/messages")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10000
                    readTimeout = 10000
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    doOutput = true
                }
                val body = JSONObject().put("content", replyText).toString()
                OutputStreamWriter(conn.outputStream).use { it.write(body) }
                val code = conn.responseCode
                conn.disconnect()
                success = code in 200..299
            } catch (_: Exception) {
                success = false
            }

            try {
                ensureChannels(context)
                if (canPostNotifications(context)) {
                    val displayMsg = if (success) replyText else "Failed to send: $replyText"
                    val (resolvedTitle, history) = appendChatNotifMessage(
                        context = context,
                        conversationId = conversationId,
                        chatTitle = chatTitle,
                        msg = StoredChatNotifMessage(
                            sender = "You",
                            senderKey = "me",
                            text = displayMsg,
                            ts = System.currentTimeMillis(),
                            isSelf = true
                        )
                    )
                    buildAndPostChatNotification(context, conversationId, resolvedTitle, history, onlyAlertOnce = true)
                }
            } catch (_: Exception) {
            } finally {
                onComplete()
            }
        }
    }

    @Synchronized
    fun dismissChatNotifications(context: Context, conversationId: String) {
        if (conversationId.isBlank()) return
        try {
            context.getSharedPreferences(PREFS_CHAT_MESSAGES, Context.MODE_PRIVATE)
                .edit()
                .remove("conv_$conversationId")
                .apply()
        } catch (_: Exception) {
        }

        val nmCompat = NotificationManagerCompat.from(context)
        nmCompat.cancel(chatNotificationId(conversationId))

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                var remainingMessageNotifs = 0
                for (sbn in nm.activeNotifications) {
                    val notif = sbn.notification ?: continue
                    val isSummary = (notif.flags and android.app.Notification.FLAG_GROUP_SUMMARY) != 0
                    if (isSummary) continue

                    val extraConv = notif.extras.getString("conversationId").orEmpty()
                    val tagMatches = sbn.tag?.contains(conversationId) == true
                    val matchesConv = extraConv == conversationId || sbn.id == chatNotificationId(conversationId) || tagMatches

                    if (matchesConv) {
                        if (sbn.tag != null) {
                            nm.cancel(sbn.tag, sbn.id)
                        } else {
                            nm.cancel(sbn.id)
                        }
                    } else if (notif.group == GROUP_KEY_MESSAGES) {
                        remainingMessageNotifs += 1
                    }
                }
                if (remainingMessageNotifs == 0) {
                    nmCompat.cancel(SUMMARY_ID_MESSAGES)
                }
            } catch (_: Exception) {
            }
        }
    }

    @Synchronized
    fun startInAppRingback(context: Context) {
        if (ringbackPlayer?.isPlaying == true) return
        stopInAppRingback()
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            val ringbackUri = Uri.parse("android.resource://${context.packageName}/${R.raw.ringback}")
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION_SIGNALLING)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val player = MediaPlayer()
            player.setDataSource(context, ringbackUri)
            player.setAudioAttributes(attrs)
            player.isLooping = true
            player.setVolume(0.75f, 0.75f)
            player.prepare()
            player.start()
            ringbackPlayer = player
        } catch (_: Exception) {
        }
    }

    @Synchronized
    fun stopInAppRingback() {
        try {
            ringbackPlayer?.let { p ->
                if (p.isPlaying) p.stop()
                p.release()
            }
        } catch (_: Exception) {
        } finally {
            ringbackPlayer = null
        }
    }

    @Synchronized
    fun startInAppRingtone(context: Context) {
        if (ringtonePlayer?.isPlaying == true) return
        startLoopingRingtone(context)
    }

    @Synchronized
    fun stopInAppRingtone() {
        stopLoopingRingtone()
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
        mainHandler.postDelayed(cancelTask, 60_000L)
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

    private fun isBluetoothType(type: Int): Boolean {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (type == AudioDeviceInfo.TYPE_BLE_HEADSET || type == AudioDeviceInfo.TYPE_HEARING_AID) return true
        }
        return false
    }

    private fun isWiredType(type: Int): Boolean {
        if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && type == AudioDeviceInfo.TYPE_USB_HEADSET) return true
        return false
    }

    fun getAudioOutputs(context: Context): List<AudioOutputOption> {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val options = mutableListOf<AudioOutputOption>()

        var btLabel: String? = null
        var wiredLabel: String? = null

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                for (dev in am.availableCommunicationDevices) {
                    if (isBluetoothType(dev.type) && btLabel == null) {
                        val name = dev.productName?.toString()?.trim()
                        btLabel = if (!name.isNullOrBlank()) name else "Bluetooth"
                    } else if (isWiredType(dev.type) && wiredLabel == null) {
                        val name = dev.productName?.toString()?.trim()
                        wiredLabel = if (!name.isNullOrBlank()) name else "Wired Headset"
                    }
                }
            }
            if (btLabel == null || wiredLabel == null) {
                for (dev in am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    if (btLabel == null && (isBluetoothType(dev.type) || dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)) {
                        val name = dev.productName?.toString()?.trim()
                        btLabel = if (!name.isNullOrBlank()) name else "Bluetooth"
                    } else if (wiredLabel == null && isWiredType(dev.type)) {
                        val name = dev.productName?.toString()?.trim()
                        wiredLabel = if (!name.isNullOrBlank()) name else "Wired Headset"
                    }
                }
            }
        } catch (_: Exception) {
        }

        val activeRoute = getCurrentActiveRoute(am, btLabel != null, wiredLabel != null)

        if (btLabel != null) {
            options.add(AudioOutputOption("bluetooth", btLabel, activeRoute == "bluetooth"))
        }
        if (wiredLabel != null) {
            options.add(AudioOutputOption("wired", wiredLabel, activeRoute == "wired"))
        }
        options.add(AudioOutputOption("earpiece", "Phone Earpiece", activeRoute == "earpiece"))
        options.add(AudioOutputOption("speaker", "Speaker", activeRoute == "speaker"))
        return options
    }

    private fun getCurrentActiveRoute(am: AudioManager, hasBt: Boolean, hasWired: Boolean): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val comm = am.communicationDevice
            if (comm != null) {
                if (isBluetoothType(comm.type)) return "bluetooth"
                if (isWiredType(comm.type)) return "wired"
                if (comm.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return "speaker"
                if (comm.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return "earpiece"
            }
        }
        @Suppress("DEPRECATION")
        if (am.isBluetoothScoOn && hasBt) return "bluetooth"
        @Suppress("DEPRECATION")
        if (am.isSpeakerphoneOn) return "speaker"
        if (selectedAudioRoute == "bluetooth" && hasBt) return "bluetooth"
        if (selectedAudioRoute == "wired" && hasWired) return "wired"
        return "earpiece"
    }

    private fun requestCallAudioFocus(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (callAudioFocusRequest == null) {
                    val attrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                    callAudioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .setAcceptsDelayedFocusGain(true)
                        .setOnAudioFocusChangeListener { }
                        .build()
                }
                callAudioFocusRequest?.let { am.requestAudioFocus(it) }
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(null, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            }
        } catch (_: Exception) {
        }
    }

    private fun abandonCallAudioFocus(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                callAudioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
                callAudioFocusRequest = null
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(null)
            }
        } catch (_: Exception) {
        }
    }

    fun setAudioOutputRoute(context: Context, route: String): String {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        var resolved = route.lowercase()
        try {
            requestCallAudioFocus(am)
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            am.isMicrophoneMute = false
            val outputs = getAudioOutputs(context)
            val hasBt = outputs.any { it.route == "bluetooth" }
            val hasWired = outputs.any { it.route == "wired" }

            if (resolved == "auto") {
                resolved = when {
                    hasBt -> "bluetooth"
                    hasWired -> "wired"
                    else -> "earpiece"
                }
            } else if (resolved == "bluetooth" && !hasBt) {
                resolved = if (hasWired) "wired" else "earpiece"
            } else if (resolved == "wired" && !hasWired) {
                resolved = if (hasBt) "bluetooth" else "earpiece"
            }

            selectedAudioRoute = resolved

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val devices = am.availableCommunicationDevices
                val targetDevice = when (resolved) {
                    "bluetooth" -> devices.firstOrNull { isBluetoothType(it.type) }
                    "wired" -> devices.firstOrNull { isWiredType(it.type) }
                    "speaker" -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                    else -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
                }
                if (targetDevice != null) {
                    am.setCommunicationDevice(targetDevice)
                } else {
                    am.clearCommunicationDevice()
                }
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = (resolved == "speaker")
            } else {
                @Suppress("DEPRECATION")
                when (resolved) {
                    "bluetooth" -> {
                        am.isSpeakerphoneOn = false
                        am.startBluetoothSco()
                        am.isBluetoothScoOn = true
                    }
                    "speaker" -> {
                        if (am.isBluetoothScoOn) {
                            am.isBluetoothScoOn = false
                            am.stopBluetoothSco()
                        }
                        am.isSpeakerphoneOn = true
                    }
                    else -> {
                        if (am.isBluetoothScoOn) {
                            am.isBluetoothScoOn = false
                            am.stopBluetoothSco()
                        }
                        am.isSpeakerphoneOn = false
                    }
                }
            }
        } catch (_: Exception) {
        }
        return resolved
    }

    fun resetAudioRouting(context: Context) {
        selectedAudioRoute = "auto"
        stopInAppRingback()
        stopLoopingRingtone()
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice()
            } else {
                @Suppress("DEPRECATION")
                if (am.isBluetoothScoOn) {
                    am.isBluetoothScoOn = false
                    am.stopBluetoothSco()
                }
            }
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
            am.isMicrophoneMute = false
            am.mode = AudioManager.MODE_NORMAL
            abandonCallAudioFocus(am)
        } catch (_: Exception) {
        }
    }

    fun setInCallSpeakerphone(context: Context, enabled: Boolean) {
        setAudioOutputRoute(context, if (enabled) "speaker" else "auto")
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
