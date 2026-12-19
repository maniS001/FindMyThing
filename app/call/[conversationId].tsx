import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Platform, PermissionsAndroid, Modal, AppState } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
    RTCPeerConnection, RTCSessionDescription, RTCIceCandidate,
    mediaDevices, MediaStream
} from 'react-native-webrtc';
import { Phone, PhoneOff, Mic, MicOff, Volume2, VolumeX, ChevronDown, Bluetooth, Headphones, Check, ShieldAlert, MessageCircle } from 'lucide-react-native';
import UserProfileModal from '../../components/UserProfileModal';
import { API_URL } from '../../constants/api';
import { useTheme } from '../../contexts/ThemeContext';
import { useCall } from '../../contexts/CallContext';
import chatService, { WSPayload } from '../../services/chatService';
import webrtcSession from '../../services/webrtcSession';
import callNotificationBridge, { AudioOutputOption, AudioRouteType } from '../../utils/callNotificationBridge';
import { fetchIceConfiguration } from '../../utils/iceServers';
import soundEffects from '../../utils/soundEffects';

type CallState = 'connecting' | 'ringing' | 'active' | 'ended' | 'rejected';

export default function CallScreen() {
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
    const [callState, setCallState] = useState<CallState>(initiator || autoAccept === 'true' ? 'connecting' : 'ringing');
    const [mediaConnected, setMediaConnected] = useState(false);
    const [muted, setMuted] = useState(false);
    const [audioRoute, setAudioRoute] = useState<'bluetooth' | 'wired' | 'earpiece' | 'speaker'>('earpiece');
    const [audioOutputs, setAudioOutputs] = useState<AudioOutputOption[]>([
        { route: 'earpiece', label: 'Phone Earpiece', active: true },
        { route: 'speaker', label: 'Speaker', active: false },
    ]);
    const [audioModalVisible, setAudioModalVisible] = useState(false);
    const manualAudioChoiceRef = useRef(false);
    const audioRouteRef = useRef<'bluetooth' | 'wired' | 'earpiece' | 'speaker'>('earpiece');
    const mutedRef = useRef(false);
    audioRouteRef.current = audioRoute;
    mutedRef.current = muted;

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

    const flushRemoteIceCandidates = useCallback(async (pc: any) => {
        if (!pc?.remoteDescription) return;
        const wsBuffered = chatService.consumeBufferedIce(conversationId);
        const queued = [...pendingIceRef.current, ...wsBuffered];
        pendingIceRef.current = [];
        for (const cand of queued) {
            if (!cand) continue;
            const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
            if (addedRemoteIceKeysRef.current.has(key)) continue;
            addedRemoteIceKeysRef.current.add(key);
            try {
                await pc.addIceCandidate(new RTCIceCandidate(cand) as any);
            } catch {}
        }
    }, [conversationId]);

    const fetchRestIceCandidates = useCallback(async (pc: any) => {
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
                try {
                    await pc.addIceCandidate(new RTCIceCandidate(cand) as any);
                } catch {}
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

    const navigateOutOfCall = useCallback((delayMs: number) => {
        if (hasNavigatedBackRef.current) return;
        if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        exitTimerRef.current = setTimeout(() => {
            exitTimerRef.current = null;
            if (hasNavigatedBackRef.current) return;
            hasNavigatedBackRef.current = true;
            callNotificationBridge.setLockScreenCallMode(false);
            setActiveCall(null);
            if (router.canGoBack()) {
                router.back();
            } else {
                router.replace('/');
            }
        }, delayMs);
    }, [router, setActiveCall]);

    const startCallerRinging = () => {
        soundEffects.startRingback();
    };
    const stopRinging = () => {
        soundEffects.stopAll();
    };

    const refreshAudioOutputs = useCallback(async () => {
        const list = await soundEffects.getAudioOutputs();
        if (list.length > 0) {
            setAudioOutputs(list);
            const activeItem = list.find(o => o.active);
            if (activeItem) {
                setAudioRoute(activeItem.route);
            }
            if (!manualAudioChoiceRef.current) {
                const bt = list.find(o => o.route === 'bluetooth');
                const wired = list.find(o => o.route === 'wired');
                if (bt && !bt.active) {
                    const resolved = await soundEffects.setAudioOutput('bluetooth');
                    setAudioRoute((resolved as any) || 'bluetooth');
                } else if (!bt && wired && !wired.active) {
                    const resolved = await soundEffects.setAudioOutput('wired');
                    setAudioRoute((resolved as any) || 'wired');
                }
            }
        }
    }, []);

    const setupPC = useCallback(async () => {
        if (Platform.OS === 'android') {
            try {
                await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
                if (Number(Platform.Version) >= 31 && (PermissionsAndroid.PERMISSIONS as any).BLUETOOTH_CONNECT) {
                    await PermissionsAndroid.request((PermissionsAndroid.PERMISSIONS as any).BLUETOOTH_CONNECT);
                }
            } catch {}
        }
        const [resolvedRoute, iceConfig] = await Promise.all([
            soundEffects.prepareForVoiceCall('auto'),
            fetchIceConfiguration(),
        ]);
        if (resolvedRoute === 'bluetooth' || resolvedRoute === 'wired' || resolvedRoute === 'speaker' || resolvedRoute === 'earpiece') {
            setAudioRoute(resolvedRoute);
        }
        refreshAudioOutputs();
        const pc = new RTCPeerConnection(iceConfig as any);
        pcRef.current = pc;
        addedRemoteIceKeysRef.current.clear();
        localIceBufferRef.current = [];
        restartingIceRef.current = false;
        webrtcSession.setSession(conversationId, { pc, localStream: null, callRequestId: activeCallReqIdRef.current });

        try {
            const stream: MediaStream = await mediaDevices.getUserMedia({ audio: true, video: false }) as MediaStream;
            localStreamRef.current = stream;
            webrtcSession.updateLocalStream(conversationId, stream);
            stream.getTracks().forEach((track: any) => {
                track.enabled = !mutedRef.current;
                pc.addTrack(track, stream);
            });
            // Ensure microphone foreground service starts right after RECORD_AUDIO is granted while still in foreground
            callNotificationBridge.showOngoingCall(
                displayName || otherName || 'User',
                conversationId,
                activeCallReqIdRef.current || ''
            );
        } catch (err) {
            console.warn('[WebRTC Native] Mic error:', err);
        }

        (pc as any).ontrack = (e: any) => {
            const remoteStream = e?.streams?.[0] || (e?.track ? new MediaStream([e.track]) : null);
            if (remoteStream) {
                webrtcSession.updateRemoteStream(conversationId, remoteStream);
                if (remoteStream.getAudioTracks) {
                    remoteStream.getAudioTracks().forEach((t: any) => {
                        t.enabled = true;
                    });
                }
            }
            if (e?.track) {
                e.track.enabled = true;
            }
        };

        pc.onicecandidate = (e: any) => {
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

        const handleConnectedAudio = () => {
            setMediaConnected(true);
            stopRinging();
            setCallState('active');
            updateCall({ status: 'active', mediaConnected: true });
            const targetRoute = manualAudioChoiceRef.current ? audioRouteRef.current : 'auto';
            soundEffects.setAudioOutput(targetRoute).then((resolved) => {
                if (resolved === 'bluetooth' || resolved === 'wired' || resolved === 'speaker' || resolved === 'earpiece') {
                    setAudioRoute(resolved);
                }
            }).catch(() => {});
            const rec = webrtcSession.getSession(conversationId);
            (rec?.localStream || localStreamRef.current)?.getAudioTracks?.().forEach((t: any) => {
                t.enabled = !mutedRef.current;
            });
            rec?.remoteStream?.getAudioTracks?.().forEach((t: any) => {
                t.enabled = true;
            });
        };

        (pc as any).oniceconnectionstatechange = () => {
            const iceState = (pc as any).iceConnectionState;
            if (iceState === 'connected' || iceState === 'completed') {
                handleConnectedAudio();
            } else if (iceState === 'failed' && initiator && !restartingIceRef.current && !isExplicitlyEnded.current) {
                restartingIceRef.current = true;
                (async () => {
                    try {
                        await fetchRestIceCandidates(pc);
                        const restartOffer = await (pc as any).createOffer({ iceRestart: true, offerToReceiveAudio: true });
                        await pc.setLocalDescription(restartOffer as any);
                        chatService.sendCallOffer(conversationId, restartOffer, complaintId);
                    } catch {}
                })();
            }
        };

        pc.onconnectionstatechange = () => {
            const state = (pc as any).connectionState;
            if (state === 'connected') {
                handleConnectedAudio();
            } else if (['disconnected', 'failed', 'closed'].includes(state)) {
                if (isExplicitlyEnded.current && !hasNavigatedBackRef.current && !exitTimerRef.current) {
                    cleanup(false);
                    setCallState('ended');
                    updateCall({ status: 'ended' });
                    navigateOutOfCall(1200);
                }
            }
        };

        return pc;
    }, [conversationId, complaintId, displayName, otherName, initiator, postCandidateToRest, fetchRestIceCandidates, refreshAudioOutputs, updateCall, navigateOutOfCall]);

    const acceptCall = useCallback(async (incomingOffer: any, bufferedIce: any[] = []) => {
        const offerToUse = incomingOffer || pendingOfferRef.current;
        if (!offerToUse) {
            console.warn('[WebRTC Native] No SDP offer available to accept');
            return;
        }
        if (hasAcceptedRef.current || isAcceptingRef.current) {
            return;
        }
        isAcceptingRef.current = true;
        callNotificationBridge.markCallAnswered(activeCallReqIdRef.current || callRequestId || '');
        callNotificationBridge.clearPendingIncomingCall();
        stopRinging();

        try {
            const pc = await setupPC();
            await pc.setRemoteDescription(new RTCSessionDescription(offerToUse) as any);

            if (bufferedIce.length > 0) {
                pendingIceRef.current.push(...bufferedIce);
            }
            await flushRemoteIceCandidates(pc);

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer as any);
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
                for (const localCand of localIceBufferRef.current) {
                    postCandidateToRest(reqId, localCand);
                }
                localIceBufferRef.current = [];
            }
            setCallState('active');
            updateCall({ status: 'active' });
            setTimeout(() => {
                if (pcRef.current === pc && !isExplicitlyEnded.current) {
                    flushRemoteIceCandidates(pc);
                    fetchRestIceCandidates(pc);
                }
            }, 900);
        } catch (err) {
            console.warn('[WebRTC Native] acceptCall error:', err);
        } finally {
            isAcceptingRef.current = false;
        }
    }, [conversationId, callRequestId, setupPC, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest, updateCall]);

    useEffect(() => {
        const existingSession = webrtcSession.getSession(conversationId);
        if (existingSession && activeCall?.conversationId === conversationId && (activeCall.status === 'active' || activeCall.status === 'connecting')) {
            pcRef.current = existingSession.pc;
            localStreamRef.current = existingSession.localStream;
            if (existingSession.callRequestId && !activeCallReqIdRef.current) {
                activeCallReqIdRef.current = existingSession.callRequestId;
            }
            setCallState(activeCall.status);
            setMediaConnected(Boolean(activeCall.mediaConnected));
            setMuted(activeCall.muted);
            return;
        }

        callNotificationBridge.setLockScreenCallMode(true);
        if (!initiator && autoAccept === 'true') {
            callNotificationBridge.markCallAnswered(callRequestId || '');
            callNotificationBridge.dismissIncomingCall();
        }

        setActiveCall({
            conversationId,
            otherName: displayName,
            isInitiator: initiator,
            status: initiator || autoAccept === 'true' ? 'connecting' : 'ringing',
            duration: 0,
            muted: false,
            incomingSdp,
            callRequestId: activeCallReqIdRef.current,
            complaintId,
            complaintName,
            callRole: callRole || (complaintId ? (initiator ? 'FOUNDER_TO_VICTIM' : 'VICTIM_TO_FOUNDER') : undefined),
            mediaConnected: false,
        });

        let cancelled = false;

        if (initiator) {
            (async () => {
                const pc = await setupPC();
                const offer = await pc.createOffer({ offerToReceiveAudio: true } as any);
                await pc.setLocalDescription(offer as any);
                chatService.sendCallOffer(conversationId, offer, complaintId);
                startCallerRinging();
            })();
        } else {
            const raw = incomingSdp || activeCall?.incomingSdp;
            if (raw) {
                try {
                    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                    pendingOfferRef.current = parsed;
                    acceptCall(parsed);
                } catch (e) {
                    console.error('[WebRTC Native] Failed to parse incoming SDP', e);
                }
            } else {
                // Launched from background / closed push notification — recover SDP & buffered ICE candidates
                (async () => {
                    try {
                        chatService.connect();
                        let token: string | null = null;
                        for (let attempt = 0; attempt < 4 && !token && !cancelled; attempt++) {
                            token = await AsyncStorage.getItem('token');
                            if (!token) await new Promise(r => setTimeout(r, 350));
                        }
                        if (!token || cancelled) return;

                        const reqIdParam = activeCallReqIdRef.current ? `?callRequestId=${encodeURIComponent(activeCallReqIdRef.current)}` : '';
                        let res: Response | null = null;
                        for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
                            try {
                                res = await fetch(`${API_URL}/calls/conversation/${conversationId}/pending${reqIdParam}`, {
                                    headers: { Authorization: `Bearer ${token}` },
                                });
                                if (res.ok) break;
                            } catch {}
                            if (attempt < 2) await new Promise(r => setTimeout(r, 600));
                        }
                        if (!res || !res.ok || cancelled) return;

                        const data = await res.json();
                        if (cancelled) return;

                        if (data?.call?.sdp) {
                            activeCallReqIdRef.current = data.call.callRequestId;
                            callNotificationBridge.dismissIncomingCall();
                            updateCall({
                                callRequestId: data.call.callRequestId,
                                ...(data.call.complaintId ? { complaintId: data.call.complaintId } : {}),
                                ...(data.call.complaintName ? { complaintName: data.call.complaintName } : {}),
                                ...(data.call.linkedItemId ? { linkedItemId: data.call.linkedItemId } : {}),
                                ...(data.call.callRole ? { callRole: data.call.callRole } : {}),
                                ...(data.call.senderName ? { otherName: data.call.senderName } : {}),
                            });
                            if (data.call.senderName) {
                                setDisplayName(data.call.senderName);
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
                        console.error('[WebRTC Native] Recovery from notification failed:', e);
                    }
                })();
            }
        }

        return () => {
            cancelled = true;
            if (exitTimerRef.current) {
                clearTimeout(exitTimerRef.current);
                exitTimerRef.current = null;
            }
            stopRinging();
            if (isExplicitlyEnded.current) {
                callNotificationBridge.setLockScreenCallMode(false);
                cleanup(true);
            }
        };
    }, []);

    // Keep mic & remote audio tracks enabled when transitioning to/from background
    useEffect(() => {
        if (Platform.OS === 'web') return;
        const sub = AppState.addEventListener('change', () => {
            const rec = webrtcSession.getSession(conversationId);
            const stream = rec?.localStream || localStreamRef.current;
            const shouldBeMuted = Boolean(activeCall?.muted);
            stream?.getAudioTracks?.().forEach((t: any) => {
                t.enabled = !shouldBeMuted;
            });
            rec?.remoteStream?.getAudioTracks?.().forEach((t: any) => {
                t.enabled = true;
            });
        });
        return () => sub.remove();
    }, [conversationId, activeCall?.muted]);

    useEffect(() => {
        if (!initiator && autoAccept === 'true' && pendingOfferRef.current && !hasAcceptedRef.current && !isAcceptingRef.current) {
            acceptCall(pendingOfferRef.current, pendingIceRef.current);
        }
    }, [autoAccept, initiator, acceptCall]);

    useEffect(() => {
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

        const handleAnswer = async (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            stopRinging();
            try {
                const pc = pcRef.current;
                if (pc && payload.sdp && pc.signalingState === 'have-local-offer') {
                    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp) as any);
                    await flushRemoteIceCandidates(pc);
                    setTimeout(() => {
                        if (pcRef.current === pc && !isExplicitlyEnded.current) {
                            flushRemoteIceCandidates(pc);
                            fetchRestIceCandidates(pc);
                        }
                    }, 800);
                }
            } catch (err) {
                console.warn('[WebRTC Native] setRemoteDescription error on answer:', err);
            }
            setCallState('active');
            updateCall({ status: 'active' });
        };

        const handleIce = async (payload: WSPayload) => {
            if (payload.conversationId !== conversationId || !payload.candidate) return;
            const pc = pcRef.current;
            if (pc?.remoteDescription) {
                const c = payload.candidate;
                const key = `${c.candidate || ''}|${c.sdpMid || ''}|${c.sdpMLineIndex ?? ''}`;
                if (!addedRemoteIceKeysRef.current.has(key)) {
                    addedRemoteIceKeysRef.current.add(key);
                    try { await pc.addIceCandidate(new RTCIceCandidate(c) as any); } catch {}
                }
            } else {
                pendingIceRef.current.push(payload.candidate);
            }
        };

        const handleEnded = (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            isExplicitlyEnded.current = true;
            stopRinging();
            cleanup(false);
            setCallState('ended');
            updateCall({ status: 'ended' });
            navigateOutOfCall(1000);
        };

        const handleRejected = (payload: WSPayload) => {
            if (payload.conversationId !== conversationId) return;
            isExplicitlyEnded.current = true;
            stopRinging();
            cleanup(false);
            setCallState('rejected');
            updateCall({ status: 'rejected' });
            navigateOutOfCall(1000);
        };

        chatService.on('CALL_OFFER_ACK', handleOfferAck);
        chatService.on('CALL_ANSWER', handleAnswer);
        chatService.on('ICE_CANDIDATE', handleIce);
        chatService.on('CALL_ENDED', handleEnded);
        chatService.on('CALL_REJECTED', handleRejected);

        return () => {
            chatService.off('CALL_OFFER_ACK', handleOfferAck);
            chatService.off('CALL_ANSWER', handleAnswer);
            chatService.off('ICE_CANDIDATE', handleIce);
            chatService.off('CALL_ENDED', handleEnded);
            chatService.off('CALL_REJECTED', handleRejected);
        };
    }, [conversationId, updateCall, navigateOutOfCall, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest]);

    const handleEndCall = useCallback(async () => {
        isExplicitlyEnded.current = true;
        callNotificationBridge.markCallAnswered(activeCallReqIdRef.current || '');
        callNotificationBridge.clearPendingIncomingCall();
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
        cleanup(true);
        setCallState('ended');
        updateCall({ status: 'ended' });
        navigateOutOfCall(800);
    }, [conversationId, updateCall, navigateOutOfCall, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest]);

    const handleRejectCall = useCallback(async () => {
        isExplicitlyEnded.current = true;
        callNotificationBridge.markCallAnswered(activeCallReqIdRef.current || '');
        callNotificationBridge.clearPendingIncomingCall();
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
        cleanup(true);
        setCallState('rejected');
        updateCall({ status: 'rejected' });
        navigateOutOfCall(800);
    }, [conversationId, updateCall, navigateOutOfCall, flushRemoteIceCandidates, fetchRestIceCandidates, postCandidateToRest]);

    useEffect(() => {
        if (!initiator || (callState !== 'connecting' && callState !== 'ringing')) return;
        const timeout = setTimeout(() => {
            if (!isExplicitlyEnded.current && callStateRef.current !== 'active') {
                console.log('[Call Native] 60s ring timeout reached without answer; ending call');
                handleEndCall();
            }
        }, 60000);
        return () => clearTimeout(timeout);
    }, [initiator, callState, handleEndCall]);

    const toggleMute = useCallback(() => {
        const stream = localStreamRef.current;
        if (stream) {
            stream.getAudioTracks().forEach((t: any) => { t.enabled = !t.enabled; });
        }
        setMuted(m => !m);
        updateCall({ muted: !muted });
    }, [muted, updateCall]);

    useEffect(() => {
        if (Platform.OS === 'web') return;
        if (callState !== 'connecting' && callState !== 'active') return;
        refreshAudioOutputs();
        const interval = setInterval(() => {
            refreshAudioOutputs();
        }, 2500);
        return () => clearInterval(interval);
    }, [callState, refreshAudioOutputs]);

    const handleSelectAudioOutput = useCallback(async (route: AudioRouteType) => {
        manualAudioChoiceRef.current = true;
        const resolved = await soundEffects.setAudioOutput(route);
        if (resolved === 'bluetooth' || resolved === 'wired' || resolved === 'speaker' || resolved === 'earpiece') {
            setAudioRoute(resolved);
        }
        await refreshAudioOutputs();
        setAudioModalVisible(false);
    }, [refreshAudioOutputs]);

    const toggleSpeaker = useCallback(async () => {
        await refreshAudioOutputs();
        setAudioModalVisible(true);
    }, [refreshAudioOutputs]);

    const cleanup = (_sendSignal: boolean) => {
        stopRinging();
        soundEffects.resetAudioRouting();
        callNotificationBridge.dismissIncomingCall();
        callNotificationBridge.dismissOngoingCall();
        webrtcSession.endSession(conversationId);
        localStreamRef.current = null;
        pcRef.current = null;
    };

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
        connecting: 'Calling... 📞',
        ringing: 'Incoming call... 🔔',
        active: mediaConnected ? formatDuration(activeCall?.duration ?? 0) : 'Connecting audio...',
        ended: 'Call ended',
        rejected: 'Call declined',
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: '#0B1120' }]}>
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
                {callState === 'connecting' && (
                    <Text style={styles.hint}>Waiting for {displayName} to answer...</Text>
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
                            style={[
                                styles.ctrlBtn,
                                {
                                    backgroundColor: audioRoute === 'bluetooth'
                                        ? '#2563EB'
                                        : audioRoute === 'speaker'
                                            ? colors.primary
                                            : audioRoute === 'wired'
                                                ? '#10B981'
                                                : 'rgba(255,255,255,0.15)',
                                },
                            ]}
                            onPress={toggleSpeaker}
                        >
                            {audioRoute === 'bluetooth' ? (
                                <Bluetooth size={22} color="#FFF" />
                            ) : audioRoute === 'wired' ? (
                                <Headphones size={22} color="#FFF" />
                            ) : audioRoute === 'speaker' ? (
                                <Volume2 size={22} color="#FFF" />
                            ) : (
                                <VolumeX size={22} color="#FFF" />
                            )}
                            <Text style={styles.ctrlLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                                {audioRoute === 'bluetooth'
                                    ? 'Bluetooth'
                                    : audioRoute === 'wired'
                                        ? 'Headset'
                                        : audioRoute === 'speaker'
                                            ? 'Speaker'
                                            : 'Audio'}
                            </Text>
                        </TouchableOpacity>
                    </View>
                )}

                {callState === 'ringing' ? (
                    <View style={styles.ringerRow}>
                        <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#10B981' }]} onPress={() => acceptCall(pendingOfferRef.current)}>
                            <Phone size={34} color="#FFF" />
                            <Text style={styles.bigBtnLabel}>Accept</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#EF4444' }]} onPress={handleRejectCall}>
                            <PhoneOff size={34} color="#FFF" />
                            <Text style={styles.bigBtnLabel}>Decline</Text>
                        </TouchableOpacity>
                    </View>
                ) : (callState === 'connecting' || callState === 'active') ? (
                    <TouchableOpacity style={[styles.bigBtn, { backgroundColor: '#EF4444' }]} onPress={handleEndCall}>
                        <PhoneOff size={34} color="#FFF" />
                        <Text style={styles.bigBtnLabel}>End Call</Text>
                    </TouchableOpacity>
                ) : (
                    <Text style={styles.endedText}>{stateLabels[callState]}</Text>
                )}
            </View>

            <Modal
                visible={audioModalVisible}
                transparent
                animationType="fade"
                onRequestClose={() => setAudioModalVisible(false)}
            >
                <TouchableOpacity
                    style={styles.audioModalOverlay}
                    activeOpacity={1}
                    onPress={() => setAudioModalVisible(false)}
                >
                    <View style={[styles.audioModalCard, { backgroundColor: '#1E293B', borderColor: 'rgba(255,255,255,0.14)' }]}>
                        <Text style={styles.audioModalTitle}>Audio Output</Text>
                        <Text style={styles.audioModalSub}>Choose where call sound should play</Text>
                        {audioOutputs.map((opt) => (
                            <TouchableOpacity
                                key={opt.route}
                                style={[
                                    styles.audioOptionRow,
                                    opt.route === audioRoute && { backgroundColor: 'rgba(37, 99, 235, 0.25)', borderColor: '#3B82F6' },
                                ]}
                                onPress={() => handleSelectAudioOutput(opt.route)}
                            >
                                {opt.route === 'bluetooth' ? (
                                    <Bluetooth size={20} color="#60A5FA" />
                                ) : opt.route === 'wired' ? (
                                    <Headphones size={20} color="#34D399" />
                                ) : opt.route === 'speaker' ? (
                                    <Volume2 size={20} color="#FBBF24" />
                                ) : (
                                    <Phone size={20} color="#E2E8F0" />
                                )}
                                <Text style={styles.audioOptionText}>{opt.label}</Text>
                                {opt.route === audioRoute && <Check size={18} color="#60A5FA" />}
                            </TouchableOpacity>
                        ))}
                    </View>
                </TouchableOpacity>
            </Modal>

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
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, justifyContent: 'space-between', paddingVertical: 20 },
    headerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 20,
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
    top: { alignItems: 'center', gap: 10, marginTop: 28 },
    avatar: {
        width: 104, height: 104, borderRadius: 52,
        backgroundColor: '#2563EB', justifyContent: 'center', alignItems: 'center',
        borderWidth: 4, borderColor: 'rgba(96, 165, 250, 0.35)',
        shadowColor: '#2563EB', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.55, shadowRadius: 22,
        elevation: 8,
    },
    avatarText: { color: '#FFF', fontWeight: 'bold', fontSize: 42 },
    name: { color: '#FFF', fontSize: 26, fontWeight: '700' },
    status: { color: 'rgba(255,255,255,0.75)', fontSize: 15, marginTop: 2 },
    profileTapHint: { color: 'rgba(255,255,255,0.52)', fontSize: 11, marginTop: -2 },
    hint: { color: 'rgba(255,255,255,0.48)', fontSize: 12.5 },
    controls: { alignItems: 'center', gap: 22, paddingHorizontal: 20, marginBottom: 32 },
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
    bigBtn: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', gap: 4, elevation: 8 },
    bigBtnLabel: { color: '#FFF', fontSize: 12, fontWeight: '600' },
    endedText: { color: '#FFF', fontSize: 18, marginTop: 20 },
    audioModalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.6)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
    },
    audioModalCard: {
        width: '100%',
        maxWidth: 340,
        borderRadius: 20,
        padding: 20,
        borderWidth: 1,
        gap: 10,
    },
    audioModalTitle: { color: '#FFF', fontSize: 18, fontWeight: '700' },
    audioModalSub: { color: 'rgba(255,255,255,0.65)', fontSize: 13, marginBottom: 6 },
    audioOptionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.1)',
    },
    audioOptionText: { flex: 1, color: '#FFF', fontSize: 15, fontWeight: '600' },
});
