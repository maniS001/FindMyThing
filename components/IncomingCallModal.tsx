import React, { useEffect, useState, useCallback, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, AppState, Platform, DeviceEventEmitter } from 'react-native';
import { Phone, PhoneOff } from 'lucide-react-native';
import { usePathname, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../constants/api';
import chatService, { WSPayload } from '../services/chatService';
import { useCall } from '../contexts/CallContext';
import callNotificationBridge from '../utils/callNotificationBridge';
import soundEffects from '../utils/soundEffects';

export default function IncomingCallModal() {
    const router = useRouter();
    const pathname = usePathname();
    const { activeCall, setActiveCall } = useCall();
    const [incoming, setIncoming] = useState<(WSPayload & { iceCandidates?: any[] }) | null>(null);
    const [appState, setAppState] = useState<string>(Platform.OS === 'web' ? 'active' : AppState.currentState);
    const activeCallRef = useRef(activeCall);
    const pathnameRef = useRef(pathname);
    activeCallRef.current = activeCall;
    pathnameRef.current = pathname;

    useEffect(() => {
        activeCallRef.current = activeCall;
    }, [activeCall]);

    useEffect(() => {
        pathnameRef.current = pathname;
        if (pathname.startsWith('/call/')) {
            soundEffects.stopRingtone();
            setIncoming(null);
        }
    }, [pathname]);

    useEffect(() => {
        if (activeCall) {
            soundEffects.stopRingtone();
            setIncoming(null);
        }
    }, [activeCall]);

    // Ensure JS ringtone plays whenever the incoming popup is visible in foreground (including when returning from background)
    useEffect(() => {
        const isForeground = Platform.OS === 'web' || appState === 'active';
        if (incoming && isForeground && !activeCall && !pathname.startsWith('/call/')) {
            soundEffects.startRingtone();
        } else if (!incoming || !isForeground || activeCall || pathname.startsWith('/call/')) {
            soundEffects.stopRingtone();
        }
    }, [incoming, appState, activeCall, pathname]);

    const clearStaleIncoming = useCallback(() => {
        soundEffects.stopRingtone();
        callNotificationBridge.clearPendingIncomingCall();
        setIncoming(null);
    }, []);

    const checkPendingCalls = useCallback(async () => {
        try {
            // Don't pop modal if already inside a call screen or already has an active call
            if (activeCallRef.current || pathnameRef.current.startsWith('/call/')) {
                clearStaleIncoming();
                return;
            }
            const token = await AsyncStorage.getItem('token');
            if (!token) return;

            const res = await fetch(`${API_URL}/calls/pending`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) return;
            const data = await res.json();
            if (data?.call?.conversationId) {
                const callUrl = `/call/${data.call.conversationId}?otherName=${encodeURIComponent(data.call.senderName || 'User')}&isInitiator=false&callRequestId=${encodeURIComponent(data.call.callRequestId || '')}`;
                callNotificationBridge.setPendingIncomingCall(
                    data.call.senderName || 'User',
                    data.call.conversationId,
                    data.call.callRequestId || '',
                    callUrl
                );
                const isForeground = Platform.OS === 'web' || AppState.currentState === 'active';
                if (isForeground && !activeCallRef.current && !pathnameRef.current.startsWith('/call/')) {
                    soundEffects.startRingtone();
                }
                setIncoming((curr) => {
                    if (curr && curr.callRequestId === data.call.callRequestId) return curr;
                    return {
                        type: 'CALL_INCOMING',
                        conversationId: data.call.conversationId,
                        callRequestId: data.call.callRequestId,
                        senderId: data.call.senderId,
                        senderName: data.call.senderName,
                        sdp: data.call.sdp,
                        iceCandidates: data.call.iceCandidates || [],
                        complaintId: data.call.complaintId,
                        complaintName: data.call.complaintName,
                        linkedItemId: data.call.linkedItemId,
                        callRole: data.call.callRole,
                    };
                });
            } else {
                // No pending call on server (answered/declined/ended outside app) -> dismiss any stale popup
                clearStaleIncoming();
            }
        } catch {}
    }, [clearStaleIncoming]);

    useEffect(() => {
        const handleIncoming = (payload: WSPayload) => {
            if (payload.mutedCall) return;
            if (pathnameRef.current.startsWith(`/call/${payload.conversationId}`)) return;
            if (activeCallRef.current && (activeCallRef.current.status === 'active' || activeCallRef.current.status === 'connecting')) {
                return;
            }
            const callUrl = `/call/${payload.conversationId}?otherName=${encodeURIComponent(payload.senderName || 'User')}&isInitiator=false&callRequestId=${encodeURIComponent(payload.callRequestId || '')}`;
            callNotificationBridge.setPendingIncomingCall(
                payload.senderName || 'User',
                payload.conversationId || '',
                payload.callRequestId || '',
                callUrl
            );
            const isForeground = Platform.OS === 'web' || AppState.currentState === 'active';
            if (isForeground) {
                soundEffects.startRingtone();
            }
            setIncoming((curr) => {
                if (curr && curr.callRequestId && curr.callRequestId === payload.callRequestId) return curr;
                return payload;
            });
        };

        const handleCallerCancel = (payload: WSPayload) => {
            setIncoming(curr => {
                if (curr && curr.conversationId === payload.conversationId) {
                    soundEffects.stopRingtone();
                    callNotificationBridge.clearPendingIncomingCall();
                    return null;
                }
                return curr;
            });
        };

        chatService.on('CALL_INCOMING', handleIncoming);
        chatService.on('CALL_ENDED', handleCallerCancel);
        chatService.on('CALL_REJECTED', handleCallerCancel);

        // Also check pending calls when app opens or returns from background
        checkPendingCalls();

        let sub: any = null;
        let nativeActionSub: any = null;
        if (Platform.OS !== 'web') {
            sub = AppState.addEventListener('change', (state) => {
                setAppState(state);
                if (state === 'active') {
                    checkPendingCalls();
                } else {
                    // Stop JS ringtone cleanly when backgrounding so native notification handles ringing with no duplicate sound
                    soundEffects.stopRingtone();
                }
            });
            nativeActionSub = DeviceEventEmitter.addListener('FindMyThingCallAction', (ev: any) => {
                if (ev?.action === 'DECLINE' || ev?.action === 'HANGUP') {
                    clearStaleIncoming();
                }
            });
        }

        return () => {
            chatService.off('CALL_INCOMING', handleIncoming);
            chatService.off('CALL_ENDED', handleCallerCancel);
            chatService.off('CALL_REJECTED', handleCallerCancel);
            sub?.remove?.();
            nativeActionSub?.remove?.();
            soundEffects.stopRingtone();
        };
    }, [checkPendingCalls, clearStaleIncoming]);

    const accept = useCallback(() => {
        if (!incoming) return;
        soundEffects.stopRingtone();
        callNotificationBridge.markCallAnswered(incoming.callRequestId || '');
        callNotificationBridge.dismissIncomingCall();
        const { conversationId, senderName, sdp, callRequestId, complaintId, complaintName, linkedItemId, callRole } = incoming;
        const sdpStr = sdp ? JSON.stringify(sdp) : '';

        setActiveCall({
            conversationId: conversationId!,
            otherName: senderName || 'Unknown',
            isInitiator: false,
            status: 'connecting',
            duration: 0,
            muted: false,
            incomingSdp: sdpStr,
            callRequestId,
            complaintId,
            complaintName,
            linkedItemId,
            callRole,
        });

        setIncoming(null);
        (router as any).push({
            pathname: '/call/[conversationId]',
            params: {
                conversationId: conversationId!,
                otherName: senderName || 'Unknown',
                isInitiator: 'false',
                incomingSdp: sdpStr,
                callRequestId: callRequestId || '',
                ...(complaintId ? { complaintId } : {}),
                ...(complaintName ? { complaintName } : {}),
                ...(callRole ? { callRole } : {}),
                autoAccept: 'true',
            }
        });
    }, [incoming, router, setActiveCall]);

    const decline = useCallback(async () => {
        if (!incoming) return;
        soundEffects.stopRingtone();
        callNotificationBridge.clearPendingIncomingCall();
        chatService.rejectCall(incoming.conversationId!);
        if (incoming.callRequestId) {
            try {
                const token = await AsyncStorage.getItem('token');
                if (token) {
                    await fetch(`${API_URL}/calls/${incoming.callRequestId}/reject`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}` },
                    });
                }
            } catch {}
        }
        setIncoming(null);
    }, [incoming]);

    if (!incoming) return null;

    return (
        <Modal transparent animationType="slide" visible>
            <View style={styles.overlay} onTouchStart={Platform.OS === 'web' ? () => soundEffects.startRingtone() : undefined}>
                <View style={styles.card}>
                    <View style={styles.avatar}>
                        <Text style={styles.avatarText}>{(incoming.senderName || '?')[0].toUpperCase()}</Text>
                    </View>
                    <Text style={styles.callerName}>{incoming.senderName || 'Caller'}</Text>
                    <Text style={styles.subtitle}>
                        {incoming.complaintName ? `Regarding: ${incoming.complaintName}` : 'FindMyThing In-App Call'}
                    </Text>

                    <View style={styles.btns}>
                        <TouchableOpacity style={[styles.btn, styles.declineBtn]} onPress={decline}>
                            <PhoneOff size={32} color="#FFF" />
                            <Text style={styles.btnLabel}>Decline</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.btn, styles.acceptBtn]} onPress={accept}>
                            <Phone size={32} color="#FFF" />
                            <Text style={styles.btnLabel}>Accept</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.6)' },
    card: {
        backgroundColor: '#1a0533',
        borderTopLeftRadius: 32, borderTopRightRadius: 32,
        paddingTop: 32, paddingBottom: 56, paddingHorizontal: 40,
        alignItems: 'center', gap: 12,
    },
    avatar: {
        width: 80, height: 80, borderRadius: 40,
        backgroundColor: '#7C3AED', justifyContent: 'center', alignItems: 'center',
        shadowColor: '#7C3AED', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.8, shadowRadius: 20,
        marginBottom: 8,
    },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 36 },
    callerName: { color: '#FFF', fontSize: 26, fontWeight: '700' },
    subtitle: { color: 'rgba(255,255,255,0.6)', fontSize: 16, marginBottom: 16 },
    btns: { flexDirection: 'row', gap: 48, marginTop: 8 },
    btn: { width: 72, height: 72, borderRadius: 36, justifyContent: 'center', alignItems: 'center', gap: 4 },
    declineBtn: { backgroundColor: '#EF4444' },
    acceptBtn: { backgroundColor: '#10B981' },
    btnLabel: { color: '#FFF', fontSize: 12, fontWeight: '600' },
});
