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
                CallNotificationHelper.clearPendingIncomingCall(this)
                if (eventType == "CALL_ENDED") {
                    CallNotificationHelper.dismissOngoingCall(this)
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
            CallNotificationHelper.showStandardNotification(this, title, message, urlPath, channelId, eventType)
            return
        }

        super.onMessageReceived(remoteMessage)
    }
}
