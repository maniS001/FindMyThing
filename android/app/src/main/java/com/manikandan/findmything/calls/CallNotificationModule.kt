package com.manikandan.findmything.calls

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
}
