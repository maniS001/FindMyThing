package com.manikandan.findmything.calls

import android.Manifest
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the Android microphone capture and WebRTC audio active when the user
 * switches out of FindMyThing or locks the screen during an active call.
 */
class CallForegroundService : Service() {

    private var cpuWakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        CallNotificationHelper.ensureChannels(this)
        val callerName = intent?.getStringExtra(CallNotificationHelper.EXTRA_CALLER_NAME) ?: "FindMyThing"
        val conversationId = intent?.getStringExtra(CallNotificationHelper.EXTRA_CONVERSATION_ID) ?: ""
        val callRequestId = intent?.getStringExtra(CallNotificationHelper.EXTRA_CALL_REQUEST_ID) ?: ""

        val notification = CallNotificationHelper.buildOngoingCallNotification(
            this,
            callerName,
            conversationId,
            callRequestId
        )

        val hasMicPermission = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMicPermission) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }

        try {
            ServiceCompat.startForeground(
                this,
                CallNotificationHelper.ONGOING_CALL_NOTIF_ID,
                notification,
                serviceType
            )
            acquireCpuWakeLock()
        } catch (_: Exception) {
            stopSelf()
        }

        return START_NOT_STICKY
    }

    private fun acquireCpuWakeLock() {
        try {
            if (cpuWakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            cpuWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FindMyThing:CallCpuLock").apply {
                setReferenceCounted(false)
                acquire(4 * 60 * 60 * 1000L)
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseCpuWakeLock() {
        try {
            cpuWakeLock?.let { wl ->
                if (wl.isHeld) wl.release()
            }
        } catch (_: Exception) {
        } finally {
            cpuWakeLock = null
        }
    }

    override fun onDestroy() {
        releaseCpuWakeLock()
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        super.onDestroy()
    }
}
