package com.manikandan.findmything.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.modules.core.DeviceEventManagerModule

class CallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val conversationId = intent.getStringExtra(CallNotificationHelper.EXTRA_CONVERSATION_ID) ?: ""
        val callRequestId = intent.getStringExtra(CallNotificationHelper.EXTRA_CALL_REQUEST_ID) ?: ""

        when (intent.action) {
            CallNotificationHelper.ACTION_DECLINE_CALL -> {
                CallNotificationHelper.markCallAnswered(callRequestId)
                CallNotificationHelper.clearPendingIncomingCall(context, callRequestId)
                CallNotificationHelper.notifyBackendCallAction(context, callRequestId, "reject")
                emitJsEvent(context, "DECLINE", conversationId, callRequestId)
            }
            CallNotificationHelper.ACTION_HANGUP_CALL -> {
                CallNotificationHelper.markCallAnswered(callRequestId)
                CallNotificationHelper.clearPendingIncomingCall(context, callRequestId)
                CallNotificationHelper.dismissOngoingCall(context)
                CallNotificationHelper.notifyBackendCallAction(context, callRequestId, "end")
                emitJsEvent(context, "HANGUP", conversationId, callRequestId)
            }
            CallNotificationHelper.ACTION_INLINE_REPLY -> {
                val pendingResult = goAsync()
                CallNotificationHelper.handleInlineReply(context, intent) {
                    try {
                        pendingResult.finish()
                    } catch (_: Exception) {
                    }
                }
            }
        }
    }

    private fun emitJsEvent(context: Context, action: String, conversationId: String, callRequestId: String) {
        try {
            val app = context.applicationContext as? ReactApplication ?: return
            @Suppress("DEPRECATION")
            val reactContext = app.reactHost?.currentReactContext
                ?: app.reactNativeHost.reactInstanceManager.currentReactContext
                ?: return
            val params = Arguments.createMap().apply {
                putString("action", action)
                putString("conversationId", conversationId)
                putString("callRequestId", callRequestId)
            }
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("FindMyThingCallAction", params)
        } catch (_: Exception) {
        }
    }
}
