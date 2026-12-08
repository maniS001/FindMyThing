package com.manikandan.findmything.calls

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject

class CallFirebaseMessagingService : ExpoFirebaseMessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        CallNotificationHelper.ensureChannels(this)

        val data = remoteMessage.data
        var payloadObj: JSONObject? = null
        val rawBody = data["body"]
        if (!rawBody.isNullOrBlank()) {
            payloadObj = try { JSONObject(rawBody) } catch (_: Exception) { null }
        }

        val eventType = data["findmythingType"]?.takeIf { it.isNotBlank() }
            ?: payloadObj?.optString("type", "")
            ?: ""

        when (eventType) {
            "INCOMING_CALL" -> {
                val conversationId = data["conversationId"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("conversationId", "") ?: ""
                val callRequestId = data["callRequestId"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("callRequestId", "") ?: ""
                val callerName = data["senderName"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("senderName", "")
                    ?: (data["title"] ?: "FindMyThing Call")
                val callUrl = data["url"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("url", "") ?: ""

                CallNotificationHelper.handleIncomingCallFromFcm(
                    this,
                    callerName,
                    conversationId,
                    callRequestId,
                    callUrl
                )
                return
            }

            "CALL_CANCELLED", "CALL_ENDED", "CALL_REJECTED" -> {
                val callRequestId = data["callRequestId"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("callRequestId", "") ?: ""
                CallNotificationHelper.clearPendingIncomingCall(this, callRequestId)
                if (eventType == "CALL_ENDED") {
                    CallNotificationHelper.dismissOngoingCall(this)
                }
                return
            }

            "MISSED_CALL" -> {
                val callRequestId = data["callRequestId"]?.takeIf { it.isNotBlank() }
                    ?: payloadObj?.optString("callRequestId", "") ?: ""
                CallNotificationHelper.clearPendingIncomingCall(this, callRequestId)
                if (CallNotificationHelper.shouldNotifyMissedCall(this, callRequestId)) {
                    val title = data["title"]?.takeIf { it.isNotBlank() } ?: "Missed Call"
                    val message = data["message"]?.takeIf { it.isNotBlank() }
                        ?: "Tap to view call history and call or message back."
                    CallNotificationHelper.showStandardNotification(
                        this,
                        title,
                        message,
                        "/calls",
                        CallNotificationHelper.CHANNEL_ALERTS_V3,
                        "MISSED_CALL",
                        if (callRequestId.isNotBlank()) "missed:$callRequestId" else null
                    )
                }
                if (callRequestId.isNotBlank()) {
                    CallNotificationHelper.notifyBackendCallAction(this, callRequestId, "mark-missed-alerted")
                }
                return
            }
        }

        // Direct FCM data-only alert sent via firebase-admin — display immediately even when killed
        if (data["findmythingDirect"] == "1") {
            val title = remoteMessage.notification?.title ?: data["title"] ?: "FindMyThing"
            val message = remoteMessage.notification?.body ?: data["message"] ?: ""
            val urlPath = data["url"]?.takeIf { it.isNotBlank() }
                ?: payloadObj?.optString("url", "")
                ?: "/notifications"
            val channelId = data["channelId"]
            val dedupeKey = data["dedupeKey"]?.takeIf { it.isNotBlank() }
                ?: remoteMessage.messageId
            val conversationId = data["conversationId"]?.takeIf { it.isNotBlank() }
                ?: payloadObj?.optString("conversationId", "")
            val senderName = data["senderName"]?.takeIf { it.isNotBlank() }
                ?: payloadObj?.optString("senderName", "")
            val senderId = data["senderId"]?.takeIf { it.isNotBlank() }
                ?: payloadObj?.optString("senderId", "")
            CallNotificationHelper.showStandardNotification(
                this,
                title,
                message,
                urlPath,
                channelId,
                eventType,
                dedupeKey,
                conversationId,
                senderName,
                senderId
            )
            return
        }

        super.onMessageReceived(remoteMessage)
    }
}
