// Web version of the call screen — uses browser's built-in WebRTC APIs
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Phone, PhoneOff, Mic, MicOff, Volume2, VolumeX, ChevronDown, ShieldAlert, MessageCircle } from 'lucide-react-native';
import UserProfileModal from '../../components/UserProfileModal';
import { API_URL } from '../../constants/api';
import { useTheme } from '../../contexts/ThemeContext';
import { useCall } from '../../contexts/CallContext';
import chatService, { WSPayload } from '../../services/chatService';
import webrtcSession from '../../services/webrtcSession';
import soundEffects from '../../utils/soundEffects';

const ICE_SERVERS = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ]
};

type CallState = 'connecting' | 'ringing' | 'active' | 'ended' | 'rejected';

export default function CallScreenWeb() {
    const { conversationId, otherName, isInitiator, incomingSdp, callRequestId, autoAccept } = useLocalSearchParams<{
        conversationId: string;
        otherName?: string;
        isInitiator?: string;
        incomingSdp?: string;
        callRequestId?: string;
        autoAccept?: string;
    }>();
    const { colors } = useTheme();
    const { activeCall, setActiveCall, updateCall } = useCall();
    const router = useRouter();
    const initiator = isInitiator === 'true';

    const [displayName, setDisplayName] = useState(otherName || 'User');
    const [otherUserId, setOtherUserId] = useState<string | null>(null);
    const [profileModalVisible, setProfileModalVisible] = useState(false);
    const [callState, setCallState] = useState<CallState>(initiator ? 'connecting' : 'ringing');
    const [muted, setMuted] = useState(false);
    const [speakerOn, setSpeakerOn] = useState(true);

    const pcRef = useRef<RTCPeerConnection | null>(null);
    const localStreamRef = useRef<MediaStream | null>(null);
    const isExplicitlyEnded = useRef(false);
    const pendingOfferRef = useRef<any>(null);
    const pendingIceRef = useRef<any[]>([]);
    const activeCallReqIdRef = useRef<string | undefined>(callRequestId);
    const isAcceptingRef = useRef(false);
    const hasAcceptedRef = useRef(false);
    const hasNavigatedBackRef = useRef(false);
    const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const callStateRef = useRef<CallState>(callState);
    callStateRef.current = callState;

    const navigateOutOfCall = useCallback((delayMs: number) => {
        if (hasNavigatedBackRef.current) return;
        if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        exitTimerRef.current = setTimeout(() => {
            exitTimerRef.current = null;
            if (hasNavigatedBackRef.current) return;
            hasNavigatedBackRef.current = true;
            setActiveCall(null);
            if (router.canGoBack()) {
                router.back();
            } else {
                router.replace('/');
            }
        }, delayMs);
    }, [router, setActiveCall]);

    const cleanupWebRTC = () => {
        soundEffects.stopAll();
        webrtcSession.endSession(conversationId);
        localStreamRef.current = null;
        pcRef.current = null;
    };

    const setupPC = useCallback(async () => {
        const pc = new RTCPeerConnection(ICE_SERVERS);
        pcRef.current = pc;
        webrtcSession.setSession(conversationId, { pc, localStream: null, callRequestId: activeCallReqIdRef.current });

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            localStreamRef.current = stream;
            webrtcSession.updateLocalStream(conversationId, stream);
            stream.getTracks().forEach(track => pc.addTrack(track, stream));
        } catch (micErr) {
            console.warn('[WebRTC] Microphone access denied or unavailable:', micErr);
        }

        pc.onicecandidate = (e) => {
            if (e.candidate) {
                chatService.sendIceCandidate(conversationId, e.candidate.toJSON());
            }
        };

        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'connected') {
                soundEffects.stopRingback();
                setCallState('active');
                updateCall({ status: 'active' });
            } else if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) {
                if (isExplicitlyEnded.current && !hasNavigatedBackRef.current && !exitTimerRef.current) {
                    cleanupWebRTC();
                    setCallState('ended');
                    updateCall({ status: 'ended' });
                    navigateOutOfCall(1200);
                }
            }
        };

        pc.ontrack = (e) => {
            if (e.streams?.[0]) {
                webrtcSession.updateRemoteStream(conversationId, e.streams[0]);
            }
            if (typeof document !== 'undefined') {
                let audio = document.getElementById('findmything-call-audio') as HTMLAudioElement;
                if (!audio) {
                    audio = document.createElement('audio');
                    audio.id = 'findmything-call-audio';
                    audio.autoplay = true;
                    (audio as any).playsInline = true;
                    document.body.appendChild(audio);
                }
                audio.srcObject = e.streams[0];
                audio.play().catch(err => console.warn('[WebRTC audio play autoplay policy]', err));
            }
        };

        return pc;
    }, [conversationId, updateCall]);

    const acceptCall = useCallback(async (incomingOffer: any, bufferedIce: any[] = []) => {
        const offerToUse = incomingOffer || pendingOfferRef.current;
        if (!offerToUse || hasAcceptedRef.current || isAcceptingRef.current) return;
        isAcceptingRef.current = true;
        soundEffects.stopAll();
        try {
            const pc = await setupPC();
            await pc.setRemoteDescription(new RTCSessionDescription(offerToUse));

            const earlyWsIce = chatService.consumeBufferedIce(conversationId);
            const iceList = [...(bufferedIce.length > 0 ? bufferedIce : pendingIceRef.current), ...earlyWsIce];
            for (const cand of iceList) {
                try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {}
            }

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            hasAcceptedRef.current = true;
            chatService.sendCallAnswer(conversationId, answer);
            const reqId = activeCallReqIdRef.current || callRequestId;
            if (reqId) {
                AsyncStorage.getItem('token').then((tok) => {
                    if (tok) {
                        fetch(`${API_URL}/calls/${reqId}/accept`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
                            body: JSON.stringify({ sdp: answer }),
                        }).catch(() => {});
                    }
                }).catch(() => {});
            }
            setCallState('active');
            updateCall({ status: 'active' });
        } catch (err) {
            console.warn('[WebRTC Web] acceptCall error:', err);
        } finally {
            isAcceptingRef.current = false;
        }
    }, [conversationId, callRequestId, setupPC, updateCall]);

    useEffect(() => {
        const existingSession = webrtcSession.getSession(conversationId);
        if (existingSession && activeCall?.conversationId === conversationId && (activeCall.status === 'active' || activeCall.status === 'connecting')) {
            pcRef.current = existingSession.pc;
            localStreamRef.current = existingSession.localStream;
            if (existingSession.remoteStream && typeof document !== 'undefined') {
                let audio = document.getElementById('findmything-call-audio') as HTMLAudioElement;
                if (!audio) {
                    audio = document.createElement('audio');
                    audio.id = 'findmything-call-audio';
                    audio.autoplay = true;
                    (audio as any).playsInline = true;
                    document.body.appendChild(audio);
                }
                if (audio.srcObject !== existingSession.remoteStream) {
                    audio.srcObject = existingSession.remoteStream;
                }
                audio.play().catch(() => {});
            }
            setCallState(activeCall.status);
            setMuted(activeCall.muted);
            return;
        }

        setActiveCall({
            conversationId,
            otherName: displayName,
            isInitiator: initiator,
            status: initiator ? 'connecting' : 'ringing',
            duration: 0,
            muted: false,
            incomingSdp,
        });

        if (initiator) {
            soundEffects.startRingback();
            (async () => {
                const pc = await setupPC();
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                chatService.sendCallOffer(conversationId, offer);
            })();
        } else {
            const raw = incomingSdp || activeCall?.incomingSdp;
            if (raw) {
                try {
                    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                    pendingOfferRef.current = parsed;
                    acceptCall(parsed);
                } catch (e) {
                    console.error('[WebRTC] Could not parse incoming SDP', e);
                }
            } else {
                (async () => {
                    try {
                        chatService.connect();
                        let token: string | null = null;
                        for (let attempt = 0; attempt < 3 && !token; attempt++) {
                            token = await AsyncStorage.getItem('token');
                            if (!token) await new Promise(r => setTimeout(r, 300));
                        }
                        if (!token) return;
                        const reqIdParam = activeCallReqIdRef.current ? `?callRequestId=${encodeURIComponent(activeCallReqIdRef.current)}` : '';
                        const res = await fetch(`${API_URL}/calls/conversation/${conversationId}/pending${reqIdParam}`, {
                            headers: { Authorization: `Bearer ${token}` },
                        });
                        if (!res.ok) return;
                        const data = await res.json();
                        if (data?.call?.sdp) {
                            activeCallReqIdRef.current = data.call.callRequestId;
                            if (data.call.senderName) {
                                setDisplayName(data.call.senderName);
                                updateCall({ otherName: data.call.senderName });
                            }
                            pendingOfferRef.current = data.call.sdp;
                            pendingIceRef.current = data.call.iceCandidates || [];
                            if (autoAccept === 'true') {
                                acceptCall(data.call.sdp, data.call.iceCandidates || []);
                            } else {
                                setCallState('ringing');
                                soundEffects.startRingtone();
                            }
                        } else if (!hasAcceptedRef.current && !isAcceptingRef.current && !webrtcSession.getSession(conversationId) && callStateRef.current !== 'active') {
                            setCallState('ended');
                            updateCall({ status: 'ended' });
                            navigateOutOfCall(1500);
                        }
                    } catch (e) {
                        console.error('[WebRTC Web] Recovery failed:', e);
                    }
                })();
            }
        }

        return () => {
            if (exitTimerRef.current) {
                clearTimeout(exitTimerRef.current);
                exitTimerRef.current = null;
            }
            soundEffects.stopAll();
            if (isExplicitlyEnded.current) {
                cleanupWebRTC();
            }
        };
    }, []);

    useEffect(() => {
        const handleAnswer = async (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            soundEffects.stopRingback();
            try {
                const pc = pcRef.current;
                if (pc && payload.sdp && pc.signalingState === 'have-local-offer') {
                    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
                }
                setCallState('active');
                updateCall({ status: 'active' });
            } catch (err) {
                console.error('[WebRTC] setRemoteDescription error:', err);
            }
        };

        const handleIce = async (payload: WSPayload) => {
            if (payload.conversationId !== conversationId || !payload.candidate) return;
            if (pcRef.current?.remoteDescription) {
                try { await pcRef.current.addIceCandidate(new RTCIceCandidate(payload.candidate)); } catch {}
            } else {
                pendingIceRef.current.push(payload.candidate);
            }
        };

        const handleEnded = (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            isExplicitlyEnded.current = true;
            soundEffects.stopAll();
            cleanupWebRTC();
            setCallState('ended');
            updateCall({ status: 'ended' });
            navigateOutOfCall(1000);
        };

        const handleRejected = (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            isExplicitlyEnded.current = true;
            soundEffects.stopAll();
            cleanupWebRTC();
            setCallState('rejected');
            updateCall({ status: 'rejected' });
            navigateOutOfCall(1000);
        };

        const handleIncoming = (payload: WSPayload) => {
            if (payload.conversationId !== conversationId || initiator) return;
            if (payload.sdp) {
                pendingOfferRef.current = payload.sdp;
                acceptCall(payload.sdp);
            }
        };

        const handleOfferAck = (payload: WSPayload) => {
            if (payload.conversationId === conversationId && payload.callRequestId && !activeCallReqIdRef.current) {
                activeCallReqIdRef.current = payload.callRequestId;
                updateCall({ callRequestId: payload.callRequestId });
            }
        };

        chatService.on('CALL_OFFER_ACK', handleOfferAck);
        chatService.on('CALL_ANSWER', handleAnswer);
        chatService.on('ICE_CANDIDATE', handleIce);
        chatService.on('CALL_ENDED', handleEnded);
        chatService.on('CALL_REJECTED', handleRejected);
        chatService.on('CALL_INCOMING', handleIncoming);

        return () => {
            chatService.off('CALL_OFFER_ACK', handleOfferAck);
            chatService.off('CALL_ANSWER', handleAnswer);
            chatService.off('ICE_CANDIDATE', handleIce);
            chatService.off('CALL_ENDED', handleEnded);
            chatService.off('CALL_REJECTED', handleRejected);
            chatService.off('CALL_INCOMING', handleIncoming);
        };
    }, [conversationId, initiator, acceptCall, updateCall, navigateOutOfCall]);

    const handleEndCall = useCallback(async () => {
        isExplicitlyEnded.current = true;
        soundEffects.stopAll();
        chatService.endCall(conversationId);
        if (activeCallReqIdRef.current) {
            try {
                const token = await AsyncStorage.getItem('token');
                if (token) {
                    await fetch(`${API_URL}/calls/${activeCallReqIdRef.current}/end`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}` },
                    });
                }
            } catch {}
        }
        cleanupWebRTC();
        setCallState('ended');
        updateCall({ status: 'ended' });
        navigateOutOfCall(800);
    }, [conversationId, updateCall, navigateOutOfCall]);

    useEffect(() => {
        if (!initiator || (callState !== 'connecting' && callState !== 'ringing')) return;
        const timeout = setTimeout(() => {
            if (!isExplicitlyEnded.current && callStateRef.current !== 'active') {
                console.log('[Call Web] 60s ring timeout reached without answer; ending call');
                handleEndCall();
            }
        }, 60000);
        return () => clearTimeout(timeout);
    }, [initiator, callState, handleEndCall]);

    const handleRejectCall = useCallback(async () => {
        isExplicitlyEnded.current = true;
        soundEffects.stopAll();
        chatService.rejectCall(conversationId);
        if (activeCallReqIdRef.current) {
            try {
                const token = await AsyncStorage.getItem('token');
                if (token) {
                    await fetch(`${API_URL}/calls/${activeCallReqIdRef.current}/reject`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}` },
                    });
                }
            } catch {}
        }
        cleanupWebRTC();
        setCallState('rejected');
        updateCall({ status: 'rejected' });
        navigateOutOfCall(800);
    }, [conversationId, updateCall, navigateOutOfCall]);

    const toggleMute = useCallback(() => {
        localStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = !t.enabled; });
        setMuted(m => !m);
        updateCall({ muted: !muted });
    }, [muted, updateCall]);

    const toggleSpeaker = useCallback(() => {
        setSpeakerOn(s => {
            const next = !s;
            if (typeof document !== 'undefined') {
                const player = document.getElementById('findmything-call-audio') as HTMLAudioElement;
                if (player) player.volume = next ? 1.0 : 0.4;
            }
            return next;
        });
    }, []);

    useEffect(() => {
        if (!conversationId) return;
        let cancelled = false;
        AsyncStorage.getItem('token')
            .then((tok) => {
                if (!tok || cancelled) return null;
                return fetch(`${API_URL}/conversations/${conversationId}`, {
                    headers: { Authorization: `Bearer ${tok}` },
                });
            })
            .then((res) => (res && res.ok ? res.json() : null))
            .then((meta) => {
                if (cancelled || !meta) return;
                if (meta.otherUserId) setOtherUserId(meta.otherUserId);
                if (meta.otherName && (!otherName || otherName === 'User')) {
                    setDisplayName(meta.otherName);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [conversationId, otherName]);

    const formatDuration = (s: number) =>
        `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;

    const stateLabels: Record<CallState, string> = {
        connecting: 'Calling...',
        ringing: 'Incoming call...',
        active: formatDuration(activeCall?.duration ?? 0),
        ended: 'Call ended',
        rejected: 'Call declined',
    };

    return (
        <View style={[styles.container, { backgroundColor: '#0F172A' }]}>
            <View style={styles.headerBar}>
                <TouchableOpacity
                    style={styles.minimizeBtn}
                    onPress={() => {
                        if (router.canGoBack()) {
                            router.back();
                        } else {
                            router.replace('/');
                        }
                    }}
                    activeOpacity={0.7}
                >
                    <ChevronDown size={28} color="#FFF" />
                </TouchableOpacity>
                <Text style={styles.headerTitle}>In-App Audio Call</Text>
                {otherUserId ? (
                    <TouchableOpacity
                        style={styles.minimizeBtn}
                        onPress={() => setProfileModalVisible(true)}
                        activeOpacity={0.7}
                    >
                        <ShieldAlert size={20} color="#FBBF24" />
                    </TouchableOpacity>
                ) : (
                    <View style={{ width: 40 }} />
                )}
            </View>

            <TouchableOpacity
                style={styles.top}
                activeOpacity={otherUserId ? 0.8 : 1}
                onPress={() => {
                    if (otherUserId) setProfileModalVisible(true);
                }}
            >
                <View style={styles.avatar}>
                    <Text style={styles.avatarText}>{(displayName || '?')[0].toUpperCase()}</Text>
                </View>
                <Text style={styles.name}>{displayName}</Text>
                <Text style={[styles.status, callState === 'active' && { color: '#10B981', fontWeight: '700' }]}>
                    {stateLabels[callState]}
                </Text>
                {otherUserId && (
                    <Text style={styles.profileTapHint}>Tap profile to mute, report or block</Text>
                )}
            </TouchableOpacity>

            <View style={styles.controls}>
                {(callState === 'connecting' || callState === 'active') && (
                    <View style={styles.midRow}>
                        <TouchableOpacity
                            style={[styles.ctrlBtn, { backgroundColor: muted ? '#EF4444' : 'rgba(255,255,255,0.15)' }]}
                            onPress={toggleMute}
                        >
                            {muted ? <MicOff size={22} color="#FFF" /> : <Mic size={22} color="#FFF" />}
                            <Text style={styles.ctrlLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                                {muted ? 'Unmute' : 'Mute'}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.ctrlBtn, { backgroundColor: 'rgba(255,255,255,0.15)' }]}
                            onPress={() => {
                                (router as any).replace({
                                    pathname: '/chat/[conversationId]',
                                    params: { conversationId, otherName: displayName || otherName || 'User' },
                                });
                            }}
                        >
                            <MessageCircle size={22} color="#FFF" />
                            <Text style={styles.ctrlLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                                Message
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.ctrlBtn, { backgroundColor: speakerOn ? colors.primary : 'rgba(255,255,255,0.15)' }]}
                            onPress={toggleSpeaker}
                        >
                            {speakerOn ? <Volume2 size={22} color="#FFF" /> : <VolumeX size={22} color="#FFF" />}
                            <Text style={styles.ctrlLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                                {speakerOn ? 'Speaker' : 'Speaker Off'}
                            </Text>
                        </TouchableOpacity>
                    </View>
                )}

                {callState === 'ringing' ? (
                    <View style={styles.ringerRow}>
                        <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#10B981' }]} onPress={() => acceptCall(pendingOfferRef.current)}>
                            <Phone size={32} color="#FFF" />
                            <Text style={styles.bigBtnLabel}>Accept</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#EF4444' }]} onPress={handleRejectCall}>
                            <PhoneOff size={32} color="#FFF" />
                            <Text style={styles.bigBtnLabel}>Decline</Text>
                        </TouchableOpacity>
                    </View>
                ) : (callState === 'connecting' || callState === 'active') ? (
                    <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#EF4444' }]} onPress={handleEndCall}>
                        <PhoneOff size={32} color="#FFF" />
                        <Text style={styles.bigBtnLabel}>End Call</Text>
                    </TouchableOpacity>
                ) : (
                    <Text style={{ color: '#FFF', fontSize: 18, marginTop: 20 }}>{stateLabels[callState]}</Text>
                )}
            </View>

            <UserProfileModal
                visible={profileModalVisible}
                userId={otherUserId}
                fallbackName={displayName}
                conversationId={conversationId}
                contextType="CALL"
                onClose={() => setProfileModalVisible(false)}
                onStatusChange={(st) => {
                    if (st.isBlockedByMe) {
                        handleEndCall();
                    }
                }}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, justifyContent: 'space-between', paddingVertical: 40, minHeight: '100vh' as any },
    headerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 20,
        paddingTop: 10,
    },
    minimizeBtn: {
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: 'rgba(255, 255, 255, 0.15)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    headerTitle: {
        color: 'rgba(255, 255, 255, 0.7)',
        fontSize: 14,
        fontWeight: '600',
    },
    top: { alignItems: 'center', gap: 14, marginTop: 20 },
    avatar: {
        width: 108, height: 108, borderRadius: 54,
        backgroundColor: '#2563EB', justifyContent: 'center', alignItems: 'center',
        shadowColor: '#2563EB', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.6, shadowRadius: 20,
    },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 48 },
    name: { color: '#FFF', fontSize: 26, fontWeight: '700' },
    status: { color: 'rgba(255,255,255,0.7)', fontSize: 18 },
    profileTapHint: { color: 'rgba(255,255,255,0.5)', fontSize: 12, marginTop: -4 },
    controls: { alignItems: 'center', gap: 32, paddingHorizontal: 24, marginBottom: 40 },
    midRow: { flexDirection: 'row', gap: 22 },
    ctrlBtn: { width: 72, height: 72, borderRadius: 36, justifyContent: 'center', alignItems: 'center', gap: 2, paddingHorizontal: 5 },
    ctrlLabel: { color: '#FFF', fontSize: 9.5, fontWeight: '600', textAlign: 'center', maxWidth: 60 },
    ringerRow: { flexDirection: 'row', gap: 60 },
    bigBtn: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', gap: 4 },
    bigBtnLabel: { color: '#FFF', fontSize: 12, fontWeight: '600' },
});
