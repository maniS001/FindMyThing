import { NativeModules, Platform } from 'react-native';

export type AudioRouteType = 'auto' | 'bluetooth' | 'wired' | 'earpiece' | 'speaker';

export interface AudioOutputOption {
    route: 'bluetooth' | 'wired' | 'earpiece' | 'speaker';
    label: string;
    active: boolean;
}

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
    async getAudioOutputs(): Promise<AudioOutputOption[]> {
        try {
            if (nativeModule?.getAudioOutputs) {
                const list = await nativeModule.getAudioOutputs();
                return Array.isArray(list) ? list : [];
            }
        } catch {}
        return [];
    },
    async setAudioOutput(route: AudioRouteType): Promise<string> {
        try {
            if (nativeModule?.setAudioOutput) {
                return await nativeModule.setAudioOutput(route);
            }
        } catch {}
        return route === 'speaker' ? 'speaker' : 'earpiece';
    },
    resetAudioRouting() {
        try {
            nativeModule?.resetAudioRouting?.();
        } catch {}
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
    setAppInForeground(inForeground: boolean) {
        try {
            nativeModule?.setAppInForeground?.(Boolean(inForeground));
        } catch {}
    },
    setPendingIncomingCall(callerName: string, conversationId: string, callRequestId = '', callUrl = '') {
        try {
            nativeModule?.setPendingIncomingCall?.(
                callerName || 'User',
                conversationId || '',
                callRequestId || '',
                callUrl || ''
            );
        } catch {}
    },
    clearPendingIncomingCall() {
        try {
            nativeModule?.clearPendingIncomingCall?.();
        } catch {}
    },
    startInAppRingback(): boolean {
        try {
            if (nativeModule?.startInAppRingback) {
                nativeModule.startInAppRingback();
                return true;
            }
        } catch {}
        return false;
    },
    stopInAppRingback() {
        try {
            nativeModule?.stopInAppRingback?.();
        } catch {}
    },
    startInAppRingtone(): boolean {
        try {
            if (nativeModule?.startInAppRingtone) {
                nativeModule.startInAppRingtone();
                return true;
            }
        } catch {}
        return false;
    },
    stopInAppRingtone() {
        try {
            nativeModule?.stopInAppRingtone?.();
        } catch {}
    },
    dismissChatNotifications(conversationId: string) {
        try {
            if (conversationId) {
                nativeModule?.dismissChatNotifications?.(conversationId);
            }
        } catch {}
    },
};

export default callNotificationBridge;
