import { NativeModules, Platform } from 'react-native';

const nativeModule = Platform.OS === 'android' ? NativeModules.CallNotificationModule : null;

export const callNotificationBridge = {
    showOngoingCall(callerName: string, conversationId: string, callRequestId = '') {
        try {
            nativeModule?.showOngoingCall?.(callerName || 'User', conversationId || '', callRequestId || '');
        } catch {}
    },
    dismissOngoingCall() {
        try {
            nativeModule?.dismissOngoingCall?.();
        } catch {}
    },
    dismissIncomingCall() {
        try {
            nativeModule?.dismissIncomingCall?.();
        } catch {}
    },
    markCallAnswered(callRequestId = '') {
        try {
            if (callRequestId) {
                nativeModule?.markCallAnswered?.(callRequestId);
            }
        } catch {}
    },
    setLockScreenCallMode(enabled: boolean) {
        try {
            nativeModule?.setLockScreenCallMode?.(Boolean(enabled));
        } catch {}
    },
    setSpeakerphoneOn(enabled: boolean): boolean {
        try {
            if (nativeModule?.setSpeakerphoneOn) {
                nativeModule.setSpeakerphoneOn(Boolean(enabled));
                return true;
            }
        } catch {}
        return false;
    },
    saveAuthContext(apiUrl: string, token: string) {
        try {
            nativeModule?.saveAuthContext?.(apiUrl, token);
        } catch {}
    },
    clearAuthContext() {
        try {
            nativeModule?.clearAuthContext?.();
        } catch {}
    },
    startSmsUserConsent() {
        try {
            nativeModule?.startSmsUserConsent?.();
        } catch {}
    },
    stopSmsUserConsent() {
        try {
            nativeModule?.stopSmsUserConsent?.();
        } catch {}
    },
};

export default callNotificationBridge;
