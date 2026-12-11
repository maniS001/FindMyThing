package com.manikandan.findmything.calls

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.manikandan.findmything.MainActivity

class CallNotificationModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "CallNotificationModule"

    @ReactMethod
    fun showOngoingCall(callerName: String, conversationId: String, callRequestId: String) {
        CallNotificationHelper.showOngoingCall(reactContext, callerName, conversationId, callRequestId)
    }

    @ReactMethod
    fun dismissOngoingCall() {
        CallNotificationHelper.dismissOngoingCall(reactContext)
    }

    @ReactMethod
    fun dismissIncomingCall() {
        CallNotificationHelper.dismissIncomingCall(reactContext)
    }

    @ReactMethod
    fun markCallAnswered(callRequestId: String) {
        CallNotificationHelper.markCallAnswered(callRequestId)
    }

    @ReactMethod
    fun setLockScreenCallMode(enabled: Boolean) {
        (reactContext.currentActivity as? MainActivity)?.applyLockScreenCallFlags(enabled)
    }

    @ReactMethod
    fun setSpeakerphoneOn(enabled: Boolean) {
        CallNotificationHelper.setInCallSpeakerphone(reactContext, enabled)
    }

    @ReactMethod
    fun getAudioOutputs(promise: Promise) {
        try {
            val list = CallNotificationHelper.getAudioOutputs(reactContext)
            val arr = Arguments.createArray()
            for (item in list) {
                val map = Arguments.createMap()
                map.putString("route", item.route)
                map.putString("label", item.label)
                map.putBoolean("active", item.active)
                arr.pushMap(map)
            }
            promise.resolve(arr)
        } catch (_: Exception) {
            promise.resolve(Arguments.createArray())
        }
    }

    @ReactMethod
    fun setAudioOutput(route: String, promise: Promise) {
        try {
            val resolved = CallNotificationHelper.setAudioOutputRoute(reactContext, route)
            promise.resolve(resolved)
        } catch (_: Exception) {
            promise.resolve("earpiece")
        }
    }

    @ReactMethod
    fun resetAudioRouting() {
        CallNotificationHelper.resetAudioRouting(reactContext)
    }

    @ReactMethod
    fun saveAuthContext(apiUrl: String, token: String) {
        CallNotificationHelper.saveAuthContext(reactContext, apiUrl, token)
    }

    @ReactMethod
    fun clearAuthContext() {
        CallNotificationHelper.clearAuthContext(reactContext)
    }

    @ReactMethod
    fun setAppInForeground(inForeground: Boolean) {
        CallNotificationHelper.setAppInForeground(reactContext, inForeground)
    }

    @ReactMethod
    fun setPendingIncomingCall(callerName: String, conversationId: String, callRequestId: String, callUrl: String) {
        CallNotificationHelper.setPendingIncomingCall(callerName, conversationId, callRequestId, callUrl)
    }

    @ReactMethod
    fun clearPendingIncomingCall() {
        CallNotificationHelper.clearPendingIncomingCall(reactContext)
    }

    @ReactMethod
    fun startInAppRingback() {
        CallNotificationHelper.startInAppRingback(reactContext)
    }

    @ReactMethod
    fun stopInAppRingback() {
        CallNotificationHelper.stopInAppRingback()
    }

    @ReactMethod
    fun startInAppRingtone() {
        CallNotificationHelper.startInAppRingtone(reactContext)
    }

    @ReactMethod
    fun stopInAppRingtone() {
        CallNotificationHelper.stopInAppRingtone()
    }

    @ReactMethod
    fun dismissChatNotifications(conversationId: String) {
        CallNotificationHelper.dismissChatNotifications(reactContext, conversationId)
    }
}
