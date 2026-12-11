import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { DeviceEventEmitter, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL } from '../constants/api';
import chatService from '../services/chatService';
import webrtcSession from '../services/webrtcSession';
import callNotificationBridge from '../utils/callNotificationBridge';
import soundEffects from '../utils/soundEffects';

export interface ActiveCall {
    conversationId: string;
    otherName: string;
    isInitiator: boolean;
    status: 'connecting' | 'ringing' | 'active' | 'ended' | 'rejected';
    duration: number;
    muted: boolean;
    incomingSdp?: string;
    callRequestId?: string;
    complaintId?: string;
    complaintName?: string;
    linkedItemId?: string;
    callRole?: 'FOUNDER_TO_VICTIM' | 'VICTIM_TO_FOUNDER' | 'DIRECT' | string;
    mediaConnected?: boolean;
}

export interface PendingCallFeedback {
    conversationId: string;
    otherName: string;
    endedAt: number;
    callRequestId?: string;
    complaintId?: string;
    complaintName?: string;
    linkedItemId?: string;
    callRole?: string;
    isInitiator?: boolean;
}

interface CallContextType {
    activeCall: ActiveCall | null;
    setActiveCall: (call: ActiveCall | null) => void;
    updateCall: (partial: Partial<ActiveCall>) => void;
    endActiveCall: () => void;
    toggleMute: () => void;
    formatDuration: (seconds: number) => string;
    pendingCallFeedback: PendingCallFeedback | null;
    clearPendingCallFeedback: () => void;
}

const CallContext = createContext<CallContextType | undefined>(undefined);

export function CallProvider({ children }: { children: React.ReactNode }) {
    const [activeCall, setActiveCallState] = useState<ActiveCall | null>(null);
    const [pendingCallFeedback, setPendingCallFeedback] = useState<PendingCallFeedback | null>(null);
    const activeCallRef = useRef<ActiveCall | null>(null);
    const durationInterval = useRef<ReturnType<typeof setInterval> | null>(null);

    const setActiveCall = useCallback((call: ActiveCall | null) => {
        activeCallRef.current = call;
        setActiveCallState(call);
        if (!call) {
            callNotificationBridge.dismissOngoingCall();
        }
    }, []);

    // Live call duration timer & native Ongoing Call foreground microphone service
    useEffect(() => {
        if (activeCall && (activeCall.status === 'active' || activeCall.status === 'connecting')) {
            callNotificationBridge.showOngoingCall(
                activeCall.otherName,
                activeCall.conversationId,
                activeCall.callRequestId || ''
            );
        }
        if (activeCall && activeCall.status === 'active') {
            if (!durationInterval.current) {
                durationInterval.current = setInterval(() => {
                    setActiveCallState(prev => {
                        const next = prev ? { ...prev, duration: prev.duration + 1 } : null;
                        activeCallRef.current = next;
                        return next;
                    });
                }, 1000);
            }
        } else {
            if (activeCall && (activeCall.status === 'ended' || activeCall.status === 'rejected')) {
                callNotificationBridge.dismissOngoingCall();
                callNotificationBridge.dismissIncomingCall();
            }
            if (durationInterval.current) {
                clearInterval(durationInterval.current);
                durationInterval.current = null;
            }
        }
        return () => {
            if (durationInterval.current) {
                clearInterval(durationInterval.current);
                durationInterval.current = null;
            }
        };
    }, [activeCall?.status, activeCall?.conversationId, activeCall?.otherName, activeCall?.callRequestId]);

    const updateCall = useCallback((partial: Partial<ActiveCall>) => {
        setActiveCallState(prev => {
            if (!prev) return null;
            const merged = { ...prev, ...partial };
            if ((partial.status === 'ended' || partial.status === 'rejected') && prev.status !== 'ended' && prev.status !== 'rejected') {
                setPendingCallFeedback({
                    conversationId: merged.conversationId,
                    otherName: merged.otherName,
                    endedAt: Date.now(),
                    callRequestId: merged.callRequestId,
                    complaintId: merged.complaintId,
                    complaintName: merged.complaintName,
                    linkedItemId: merged.linkedItemId,
                    callRole: merged.callRole,
                    isInitiator: merged.isInitiator,
                });
            }
            activeCallRef.current = merged;
            return merged;
        });
    }, []);

    const endActiveCall = useCallback(() => {
        const current = activeCallRef.current;
        if (!current) return;
        chatService.endCall(current.conversationId);
        if (current.callRequestId) {
            AsyncStorage.getItem('token').then((token) => {
                if (token && current.callRequestId) {
                    fetch(`${API_URL}/calls/${current.callRequestId}/end`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}` },
                    }).catch(() => {});
                }
            }).catch(() => {});
        }
        soundEffects.stopAll();
        callNotificationBridge.dismissIncomingCall();
        callNotificationBridge.dismissOngoingCall();
        webrtcSession.endSession(current.conversationId);
        setPendingCallFeedback({
            conversationId: current.conversationId,
            otherName: current.otherName,
            endedAt: Date.now(),
            callRequestId: current.callRequestId,
            complaintId: current.complaintId,
            complaintName: current.complaintName,
            linkedItemId: current.linkedItemId,
            callRole: current.callRole,
            isInitiator: current.isInitiator,
        });
        setActiveCallState(prev => {
            const next = prev ? { ...prev, status: 'ended' as const } : null;
            activeCallRef.current = next;
            return next;
        });
        setTimeout(() => {
            activeCallRef.current = null;
            setActiveCallState(null);
        }, 1000);
    }, []);

    // Global listener for remote call ended / rejected & Android notification Hang-up button
    useEffect(() => {
        const handleEnded = (payload: any) => {
            const current = activeCallRef.current;
            if (current && payload.conversationId === current.conversationId) {
                soundEffects.stopAll();
                callNotificationBridge.dismissIncomingCall();
                callNotificationBridge.dismissOngoingCall();
                webrtcSession.endSession(payload.conversationId);
                setPendingCallFeedback({
                    conversationId: current.conversationId,
                    otherName: current.otherName,
                    endedAt: Date.now(),
                    callRequestId: current.callRequestId,
                    complaintId: current.complaintId,
                    complaintName: current.complaintName,
                    linkedItemId: current.linkedItemId,
                    callRole: current.callRole,
                    isInitiator: current.isInitiator,
                });
                setActiveCallState(prev => {
                    const next = prev ? { ...prev, status: 'ended' as const } : null;
                    activeCallRef.current = next;
                    return next;
                });
                setTimeout(() => {
                    activeCallRef.current = null;
                    setActiveCallState(null);
                }, 1500);
            }
        };
        const handleRejected = (payload: any) => {
            const current = activeCallRef.current;
            if (current && payload.conversationId === current.conversationId) {
                soundEffects.stopAll();
                callNotificationBridge.dismissIncomingCall();
                callNotificationBridge.dismissOngoingCall();
                webrtcSession.endSession(payload.conversationId);
                setPendingCallFeedback({
                    conversationId: current.conversationId,
                    otherName: current.otherName,
                    endedAt: Date.now(),
                    callRequestId: current.callRequestId,
                    complaintId: current.complaintId,
                    complaintName: current.complaintName,
                    linkedItemId: current.linkedItemId,
                    callRole: current.callRole,
                    isInitiator: current.isInitiator,
                });
                setActiveCallState(prev => {
                    const next = prev ? { ...prev, status: 'rejected' as const } : null;
                    activeCallRef.current = next;
                    return next;
                });
                setTimeout(() => {
                    activeCallRef.current = null;
                    setActiveCallState(null);
                }, 1500);
            }
        };

        chatService.on('CALL_ENDED', handleEnded);
        chatService.on('CALL_REJECTED', handleRejected);

        let nativeSub: any = null;
        if (Platform.OS === 'android') {
            nativeSub = DeviceEventEmitter.addListener('FindMyThingCallAction', (ev: any) => {
                if (ev?.action === 'HANGUP') {
                    endActiveCall();
                }
            });
        }

        return () => {
            chatService.off('CALL_ENDED', handleEnded);
            chatService.off('CALL_REJECTED', handleRejected);
            nativeSub?.remove?.();
        };
    }, [endActiveCall]);

    const clearPendingCallFeedback = useCallback(() => setPendingCallFeedback(null), []);

    const toggleMute = useCallback(() => {
        setActiveCallState(prev => {
            if (!prev) return null;
            const next = { ...prev, muted: !prev.muted };
            activeCallRef.current = next;
            const rec = webrtcSession.getSession(prev.conversationId);
            rec?.localStream?.getAudioTracks?.().forEach((t: any) => {
                t.enabled = !next.muted;
            });
            return next;
        });
    }, []);

    const formatDuration = useCallback((sec: number) => {
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }, []);

    const value = useMemo(() => ({
        activeCall,
        setActiveCall,
        updateCall,
        endActiveCall,
        toggleMute,
        formatDuration,
        pendingCallFeedback,
        clearPendingCallFeedback,
    }), [activeCall, setActiveCall, updateCall, endActiveCall, toggleMute, formatDuration, pendingCallFeedback, clearPendingCallFeedback]);

    return (
        <CallContext.Provider value={value}>
            {children}
        </CallContext.Provider>
    );
}

export function useCall() {
    const context = useContext(CallContext);
    if (!context) {
        throw new Error('useCall must be used within a CallProvider');
    }
    return context;
}
