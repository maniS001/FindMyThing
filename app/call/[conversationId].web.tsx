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
import { fetchIceConfiguration } from '../../utils/iceServers';
import soundEffects from '../../utils/soundEffects';

type CallState = 'connecting' | 'ringing' | 'active' | 'ended' | 'rejected';

export default function CallScreenWeb() {
    const { conversationId, otherName, isInitiator, incomingSdp, callRequestId, autoAccept, complaintId, complaintName, callRole } = useLocalSearchParams<{
        conversationId: string;
        otherName?: string;
        isInitiator?: string;
        incomingSdp?: string;
        callRequestId?: string;
        autoAccept?: string;
        complaintId?: string;
        complaintName?: string;
        callRole?: string;
    }>();
    const { colors } = useTheme();
    const { activeCall, setActiveCall, updateCall } = useCall();
    const router = useRouter();
    const initiator = isInitiator === 'true';

    const [displayName, setDisplayName] = useState(otherName || 'User');
    const [otherUserId, setOtherUserId] = useState<string | null>(null);
    const [profileModalVisible, setProfileModalVisible] = useState(false);
    const [callState, setCallState] = useState<CallState>(initiator ? 'connecting' : 'ringing');
    const [mediaConnected, setMediaConnected] = useState(false);
    const [audioBlocked, setAudioBlocked] = useState(false);
    const [muted, setMuted] = useState(false);
    const [speakerOn, setSpeakerOn] = useState(true);
    const mutedRef = useRef(false);
    mutedRef.current = muted;
    const speakerOnRef = useRef(true);
    speakerOnRef.current = speakerOn;

    const pcRef = useRef<RTCPeerConnection | null>(null);
    const localStreamRef = useRef<MediaStream | null>(null);
    const isExplicitlyEnded = useRef(false);
    const pendingOfferRef = useRef<any>(null);
    const pendingIceRef = useRef<any[]>([]);
    const addedRemoteIceKeysRef = useRef<Set<string>>(new Set());
    const localIceBufferRef = useRef<any[]>([]);
    const restartingIceRef = useRef(false);
    const activeCallReqIdRef = useRef<string | undefined>(callRequestId);
    const isAcceptingRef = useRef(false);
    const hasAcceptedRef = useRef(false);
    const hasNavigatedBackRef = useRef(false);
    const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const callStateRef = useRef<CallState>(callState);
    callStateRef.current = callState;

    const flushRemoteIceCandidates = useCallback(async (pc: RTCPeerConnection) => {
        if (!pc?.remoteDescription) return;
        const wsBuffered = chatService.consumeBufferedIce(conversationId);
        const queued = [...pendingIceRef.current, ...wsBuffered];
        pendingIceRef.current = [];
        for (const cand of queued) {
            if (!cand) continue;
            const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
            if (addedRemoteIceKeysRef.current.has(key)) continue;
            addedRemoteIceKeysRef.current.add(key);
            try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {}
        }
    }, [conversationId]);

    const fetchRestIceCandidates = useCallback(async (pc: RTCPeerConnection) => {
        const reqId = activeCallReqIdRef.current;
        if (!reqId || !pc?.remoteDescription) return;
        try {
            const tok = await AsyncStorage.getItem('token');
            if (!tok) return;
            const res = await fetch(`${API_URL}/calls/${reqId}/ice`, {
                headers: { Authorization: `Bearer ${tok}` },
            });
            if (!res.ok) return;
            const data = await res.json();
            const list = Array.isArray(data?.iceCandidates) ? data.iceCandidates : [];
            for (const cand of list) {
                if (!cand) continue;
                const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
                if (addedRemoteIceKeysRef.current.has(key)) continue;
                addedRemoteIceKeysRef.current.add(key);
                try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {}
            }
        } catch {}
    }, []);

    const postCandidateToRest = useCallback(async (reqId: string, cand: any) => {
        try {
            const tok = await AsyncStorage.getItem('token');
            if (!tok) return;
            await fetch(`${API_URL}/calls/${reqId}/ice`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
                body: JSON.stringify({ candidate: cand }),
            });
        } catch {}
    }, []);

    const ensureAudioPlayback = useCallback((stream?: MediaStream | null) => {
        if (typeof document === 'undefined') return;
        let audio = document.getElementById('findmything-call-audio') as HTMLAudioElement | null;
        if (!audio) {
            audio = document.createElement('audio');
            audio.id = 'findmything-call-audio';
            audio.autoplay = true;
            (audio as any).playsInline = true;
            document.body.appendChild(audio);
        }
        if (stream && audio.srcObject !== stream) {
            audio.srcObject = stream;
        }
        audio.muted = !speakerOnRef.current;
        audio.volume = speakerOnRef.current ? 1.0 : 0.0;
        audio.play()
            .then(() => setAudioBlocked(false))
            .catch(() => setAudioBlocked(true));
    }, []);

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
        const iceConfig = await fetchIceConfiguration();
        const pc = new RTCPeerConnection(iceConfig);
        pcRef.current = pc;
        addedRemoteIceKeysRef.current.clear();
        localIceBufferRef.current = [];
        restartingIceRef.current = false;
        webrtcSession.setSession(conversationId, { pc, localStream: null, callRequestId: activeCallReqIdRef.current });

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false,
            });
            localStreamRef.current = stream;
            webrtcSession.updateLocalStream(conversationId, stream);
            stream.getTracks().forEach(track => {
                track.enabled = !mutedRef.current;
                pc.addTrack(track, stream);
            });
        } catch (micErr) {
            console.warn('[WebRTC] Microphone access denied or unavailable:', micErr);
        }

        pc.onicecandidate = (e) => {
            if (e.candidate) {
                const candJson = e.candidate.toJSON();
                chatService.sendIceCandidate(conversationId, candJson);
                if (activeCallReqIdRef.current) {
                    postCandidateToRest(activeCallReqIdRef.current, candJson);
                } else if (localIceBufferRef.current.length < 25) {
                    localIceBufferRef.current.push(candJson);
                }
            }
        };

        const markConnected = () => {
            setMediaConnected(true);
            soundEffects.stopRingback();
            setCallState('active');
            updateCall({ status: 'active', mediaConnected: true });
        };

        pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
                markConnected();
            } else if (pc.iceConnectionState === 'failed' && initiator && !restartingIceRef.current && !isExplicitlyEnded.current) {
                restartingIceRef.current = true;
                (async () => {
                    try {
                        await fetchRestIceCandidates(pc);
                        const restartOffer = await pc.createOffer({ iceRestart: true });
                        await pc.setLocalDescription(restartOffer);
                        chatService.sendCallOffer(conversationId, restartOffer, complaintId);
                    } catch {}
                })();
            }
        };

        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'connected') {
                markConnected();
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
            const remoteStream = e.streams?.[0] || (e.track ? new MediaStream([e.track]) : null);
            if (remoteStream) {
                webrtcSession.updateRemoteStream(conversationId, remoteStream);
                remoteStream.getAudioTracks().forEach(t => { t.enabled = true; });
                ensureAudioPlayback(remoteStream);
            }
        };

        return pc;
    }, [conversationId, complaintId, initiator, postCandidateToRest, fetchRestIceCandidates, ensureAudioPlayback, updateCall, navigateOutOfCall]);

    const acceptCall = useCallback(async (incomingOffer: any, bufferedIce: any[] = []) => {
        const offerToUse = incomingOffer || pendingOfferRef.current;
        if (!offerToUse || hasAcceptedRef.current || isAcceptingRef.current) return;
        isAcceptingRef.current = true;
        soundEffects.stopAll();
        try {
            const pc = await setupPC();
            await pc.setRemoteDescription(new RTCSessionDescription(offerToUse));

            if (bufferedIce.length > 0) {
                pendingIceRef.current.push(...bufferedIce);
            }
            await flushRemoteIceCandidates(pc);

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
                for (const cand of localIceBufferRef.current) {
                    postCandidateToRest(reqId, cand);
                }
                localIceBufferRef.current = [];
            }
            setCallState('active');
            updateCall({ status: 'active' });
            ensureAudioPlayback(webrtcSession.getSession(conversationId)?.remoteStream);
            setTimeout(() => {
                if (pcRef.current === pc && !isExplicitlyEnded.current) {
                    flushRemoteIceCandidates(pc);
                    fetchRestIceCandidates(pc);
                }
            }, 900);
        } catch (err) {
            console.warn('[WebRTC Web] acceptCall error:', err);
        } finally {
            isAcceptingRef.current = false;
        }
    }, [conversationId, callRequestId, setupPC, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest, ensureAudioPlayback, updateCall]);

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
            setMediaConnected(Boolean(activeCall.mediaConnected));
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
            callRequestId: activeCallReqIdRef.current,
            complaintId,
            complaintName,
            callRole: callRole || (complaintId ? (initiator ? 'FOUNDER_TO_VICTIM' : 'VICTIM_TO_FOUNDER') : undefined),
            mediaConnected: false,
        });

        if (initiator) {
            soundEffects.startRingback();
            (async () => {
                const pc = await setupPC();
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                chatService.sendCallOffer(conversationId, offer, complaintId);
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
                            updateCall({
                                callRequestId: data.call.callRequestId,
                                ...(data.call.complaintId ? { complaintId: data.call.complaintId } : {}),
                                ...(data.call.complaintName ? { complaintName: data.call.complaintName } : {}),
                                ...(data.call.linkedItemId ? { linkedItemId: data.call.linkedItemId } : {}),
                                ...(data.call.callRole ? { callRole: data.call.callRole } : {}),
                            });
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
                    await flushRemoteIceCandidates(pc);
                    setTimeout(() => {
                        if (pcRef.current === pc && !isExplicitlyEnded.current) {
                            flushRemoteIceCandidates(pc);
                            fetchRestIceCandidates(pc);
                        }
                    }, 800);
                }
                setCallState('active');
                updateCall({ status: 'active' });
            } catch (err) {
                console.error('[WebRTC] setRemoteDescription error:', err);
            }
        };

        const handleIce = async (payload: WSPayload) => {
            if (payload.conversationId !== conversationId || !payload.candidate) return;
            const pc = pcRef.current;
            if (pc?.remoteDescription) {
                const c = payload.candidate;
                const key = `${c.candidate || ''}|${c.sdpMid || ''}|${c.sdpMLineIndex ?? ''}`;
                if (!addedRemoteIceKeysRef.current.has(key)) {
                    addedRemoteIceKeysRef.current.add(key);
                    try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch {}
                }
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
            if (payload.conversationId === conversationId && payload.callRequestId) {
                activeCallReqIdRef.current = payload.callRequestId;
                updateCall({
                    callRequestId: payload.callRequestId,
                    ...(payload.complaintId ? { complaintId: payload.complaintId } : {}),
                    ...(payload.complaintName ? { complaintName: payload.complaintName } : {}),
                    ...(payload.linkedItemId ? { linkedItemId: payload.linkedItemId } : {}),
                    ...(payload.callRole ? { callRole: payload.callRole } : {}),
                });
                for (const cand of localIceBufferRef.current) {
                    postCandidateToRest(payload.callRequestId, cand);
                }
                localIceBufferRef.current = [];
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
    }, [conversationId, initiator, acceptCall, updateCall, navigateOutOfCall, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest]);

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
            speakerOnRef.current = next;
            if (typeof document !== 'undefined') {
                const player = document.getElementById('findmything-call-audio') as HTMLAudioElement | null;
                if (player) {
                    player.muted = !next;
                    player.volume = next ? 1.0 : 0.0;
                    if (next) player.play().catch(() => {});
                }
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
        active: mediaConnected ? formatDuration(activeCall?.duration ?? 0) : 'Connecting audio...',
        ended: 'Call ended',
        rejected: 'Call declined',
    };

    return (
        <View style={[styles.container, { backgroundColor: '#0F172A' }]}>
            {audioBlocked && callState === 'active' && (
                <TouchableOpacity
                    style={{
                        marginHorizontal: 20,
                        marginTop: 8,
                        backgroundColor: '#F59E0B',
                        paddingVertical: 10,
                        paddingHorizontal: 14,
                        borderRadius: 12,
                        alignItems: 'center',
                    }}
                    onPress={() => ensureAudioPlayback(webrtcSession.getSession(conversationId)?.remoteStream)}
                >
                    <Text style={{ color: '#0F172A', fontWeight: '700', fontSize: 13 }}>
                        🔊 Tap here to enable browser call audio
                    </Text>
                </TouchableOpacity>
            )}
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
                    <ChevronDown size={24} color="#FFF" />
                </TouchableOpacity>
                <View style={styles.safeCallBadge}>
                    <View style={styles.safeDot} />
                    <Text style={styles.headerTitle}>Protected Audio Call</Text>
                </View>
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
        backgroundColor: 'rgba(255, 255, 255, 0.12)',
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.16)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    safeCallBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        backgroundColor: 'rgba(255, 255, 255, 0.10)',
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.14)',
        paddingHorizontal: 14,
        paddingVertical: 6,
        borderRadius: 9999,
    },
    safeDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: '#34D399',
    },
    headerTitle: {
        color: 'rgba(255, 255, 255, 0.9)',
        fontSize: 12,
        fontWeight: '600',
    },
    top: { alignItems: 'center', gap: 10, marginTop: 20 },
    avatar: {
        width: 104, height: 104, borderRadius: 52,
        backgroundColor: '#2563EB', justifyContent: 'center', alignItems: 'center',
        borderWidth: 4, borderColor: 'rgba(96, 165, 250, 0.35)',
        shadowColor: '#2563EB', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.55, shadowRadius: 22,
    },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 42 },
    name: { color: '#FFF', fontSize: 26, fontWeight: '700' },
    status: { color: 'rgba(255,255,255,0.75)', fontSize: 15 },
    profileTapHint: { color: 'rgba(255,255,255,0.52)', fontSize: 11, marginTop: -2 },
    controls: { alignItems: 'center', gap: 24, paddingHorizontal: 20, marginBottom: 32 },
    midRow: {
        flexDirection: 'row',
        gap: 16,
        backgroundColor: 'rgba(255,255,255,0.08)',
        borderRadius: 24,
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.12)',
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
    ctrlBtn: { width: 72, height: 72, borderRadius: 36, justifyContent: 'center', alignItems: 'center', gap: 2, paddingHorizontal: 5 },
    ctrlLabel: { color: '#FFF', fontSize: 9.5, fontWeight: '600', textAlign: 'center', maxWidth: 60 },
    ringerRow: { flexDirection: 'row', gap: 60 },
    bigBtn: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', gap: 4 },
    bigBtnLabel: { color: '#FFF', fontSize: 12, fontWeight: '600' },
});
