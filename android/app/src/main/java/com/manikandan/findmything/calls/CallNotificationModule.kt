package com.manikandan.findmything.calls

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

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
}
